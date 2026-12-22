// 内置智能体的运行进程（PRD 第 4 节）。由调度器以独立进程组启动，命令行带操作编号。
// 标准输入：第一行是配置；之后每行是用户对待批准请求（补丁、命令、冲突、超限）的决定。
// 标准输出：逐行 JSON —— started / event / pending（等待决定）/ outcome（补丁或命令结果）/ group（命令进程组）/
//   checkpoint（工作树可能变了，请调度器刷新版本）/ done。
// 读取类工具直接执行；补丁和命令必须等到对应的批准才执行，每次批准只对这一个请求有效。
// 停止信号、调度器断开（标准输入关闭）走同一套取消：不再发请求、结束等待、结束命令进程组并核实。
// 密钥只在内存里用于请求头和遮蔽；每次出站前检查请求正文里没有任何已知密钥。
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { randomUUID } = require('node:crypto')
const tools = require('./agent-tools.cjs')
const { scrubber, exposes } = require('./redact.cjs')
const { assistantTurn } = require('./review.cjs')

const [op, role] = process.argv.slice(2)
const print = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
process.stdout.on('error', () => {})

const SYSTEM = [
  '你是在本地 Git 工作树里完成开发任务的智能体。只能通过提供的工具查看和修改代码：',
  '- list_dir、read_file、search 只读，用来了解代码；',
  '- propose_patch 提出文件改动（给出每个文件的完整新内容），用户批准后才会写入，拒绝时不要重复提交同样的改动；',
  '- run_command 提出要运行的检查命令（argv 形式，不经过 shell），用户批准后才会运行；',
  '- 完成时调用 finish，简要说明改了什么、怎么验证的、还有什么没做。',
  '不要提交、推送或切换分支。不要读取或输出任何密钥。用中文说明。',
].join('\n')

const TOOL_DEFS = [
  fn('list_dir', '列出工作树里一个目录的内容', { path: { type: 'string', description: '相对路径，默认 .' } }, []),
  fn('read_file', '读取工作树里的文本文件（可指定行范围）', { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, ['path']),
  fn('search', '在工作树里按文本搜索', { query: { type: 'string' }, path: { type: 'string' } }, ['query']),
  fn(
    'propose_patch',
    '提出文件改动，等待用户批准后写入',
    {
      summary: { type: 'string', description: '这次改动的目的' },
      files: {
        type: 'array',
        items: {
          type: 'object',
          properties: { path: { type: 'string' }, action: { type: 'string', enum: ['create', 'modify', 'delete'] }, content: { type: 'string' } },
          required: ['path', 'action'],
        },
      },
    },
    ['summary', 'files'],
  ),
  fn(
    'run_command',
    '提出要运行的检查命令，等待用户批准后在工作树里运行',
    { cmd: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, purpose: { type: 'string' } },
    ['cmd', 'purpose'],
  ),
  fn('finish', '结束任务并给出总结', { summary: { type: 'string' } }, ['summary']),
]

function fn(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
}

main().catch((e) => {
  print({ event: { type: 'error', text: '内置智能体出错 · ' + e.message } })
  print({ done: { code: 1, signal: null, sessionId: '', lastMessage: '', stopped: false, failed: true } })
  process.exitCode = 1
})

async function main() {
  if (role !== 'worker' || !/^[a-f0-9-]{36}$/.test(op ?? '')) throw Error('启动参数无效')
  const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const first = await lines.next()
  const cfg = JSON.parse(first.value)
  const { workspace, prompt, url, model, key, runDir, home, userPath, secrets = [], refuse } = cfg
  // 三项上限：轮数、token 总量、总时长。总时长从开始（或上次“继续”）算起，请求、命令、等待批准都计入；
  // 到达上限后的暂停不计时。requestMs 是单次请求的上限，与总时长分开。
  const limits = { turns: 40, tokens: 500000, wallMs: 30 * 60 * 1000, requestMs: 180000, ...(cfg.limits || {}) }
  if (fs.realpathSync.native(process.cwd()) !== fs.realpathSync.native(workspace)) throw Error('工作目录与任务工作树不符')
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  // 运行期间用户可能新增或更换密钥，调度器会补发；只增不减，换掉的旧密钥也继续遮蔽。
  const known = [key, ...secrets].filter(Boolean)
  const learn = (list) => {
    for (const k of list) if (typeof k === 'string' && k && !known.includes(k)) known.push(k)
  }
  const hide = (text) => scrubber(known)(text)
  const log = fs.openSync(path.join(runDir, 'agent.jsonl'), 'a', 0o600)
  const record = (x) => fs.writeSync(log, hide(JSON.stringify(x)) + '\n')
  const sessionId = 'agent-' + randomUUID()
  const say = (type, text, extra = {}) => print({ event: { type, text: hide(text).slice(0, 2000), ...extra } })
  let lastMessage = ''
  let stopping = false
  const finish = (code, failed, reason) => {
    print({ done: { code, signal: stopping ? 'SIGTERM' : null, sessionId, lastMessage: hide(lastMessage).slice(0, 4000), stopped: stopping, failed: !!failed, reason } })
    process.exitCode = stopping ? 143 : (code ?? 1)
    process.exit()
  }

  // ---- 取消：停止信号、调度器断开、命令进程组未能确认退出，统一走这里 ----
  let waiter = null
  let commandGroup = null
  const controller = new AbortController()
  const cancel = (why) => {
    if (stopping) return
    stopping = true
    say('stop', why + '：内置智能体不再发起新请求')
    controller.abort()
    waiter?.()
    if (commandGroup) tools.killGroup(commandGroup)
  }
  process.on('SIGTERM', () => cancel('已收到停止请求'))

  // ---- 用户决定：按请求编号对应，每个编号只用一次 ----
  const decisions = new Map()
  ;(async () => {
    for await (const line of { [Symbol.asyncIterator]: () => lines }) {
      let m
      try {
        m = JSON.parse(line)
      } catch {
        continue
      }
      if (Array.isArray(m?.secrets)) learn(m.secrets)
      if (m?.decision?.id) {
        decisions.set(m.decision.id, !!m.decision.approved)
        waiter?.()
      }
    }
    cancel('调度器已断开')
  })()
  // 等待某个请求的决定；waitMs 到期返回 expired（没有决定，既不是批准也不是拒绝）。
  const decide = async (id, waitMs) => {
    let expired = false
    const timer = waitMs != null ? setTimeout(() => ((expired = true), waiter?.()), Math.max(0, waitMs)) : null
    while (!decisions.has(id) && !stopping && !expired) await new Promise((r) => (waiter = r))
    if (timer) clearTimeout(timer)
    if (stopping) return { approved: false, stopped: true }
    if (!decisions.has(id)) return { approved: false, expired: true }
    return { approved: decisions.get(id) }
  }

  const usage = { input: 0, output: 0 }
  let deadline = Date.now() + limits.wallMs
  let tokenBudget = limits.tokens
  let turnBudget = limits.turns
  let finished = false
  let failure = null
  let turns = 0

  // 到达上限：暂停，等用户决定。继续 = 再给一份同样的额度；停止 = 结束本次运行。
  // 只有用户明确选择继续才返回 true；在那之前不会再发任何请求，也不会执行任何未批准的动作。
  const holdAtLimit = async (reason, note) => {
    say('error', reason + '，已暂停，等你决定是否继续' + (note ? '。' + note : ''))
    const id = randomUUID()
    print({ pending: { id, kind: 'limit', reason, note, turns, tokens: usage.input + usage.output } })
    const d = await decide(id)
    if (!d.approved) {
      if (!stopping) failure = reason + '，你选择了停止'
      return false
    }
    turnBudget = turns + limits.turns
    tokenBudget = usage.input + usage.output + limits.tokens
    deadline = Date.now() + limits.wallMs
    say('session', '已继续，再给一份同样的额度')
    return true
  }
  // 需要用户逐次决定的请求（补丁、命令、冲突）。等待期间总时长到期：不当作拒绝，也不告诉模型，
  // 先按上限暂停；用户继续后，用新编号把同一个请求重新提出来。返回 { id, approved }，或 { halted }。
  const ask = async (info, what) => {
    for (;;) {
      const id = randomUUID()
      print({ pending: { id, ...info } })
      const d = await decide(id, deadline - Date.now())
      if (d.stopped) return { halted: true }
      // 批准到得太晚（总时长已到）也不执行，和没人决定一样先暂停。
      const late = d.expired || (d.approved && Date.now() >= deadline)
      if (!late) return { id, approved: d.approved }
      print({ outcome: { id, results: [{ status: 'not-run', reason: '决定时本次运行的总时长已到，没有执行' }] } })
      if (!(await holdAtLimit('达到时长上限', what))) return { halted: true }
    }
  }

  print({ started: process.pid })
  if (refuse) {
    say('error', '没有发出任何请求 · ' + refuse)
    return finish(1, true, refuse)
  }
  say('session', '内置智能体会话 ' + sessionId + ' · ' + model, { sessionId })
  const messages = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: prompt },
  ]

  const limitReason = () =>
    turns >= turnBudget
      ? `已用 ${turns} 轮，达到轮数上限`
      : usage.input + usage.output >= tokenBudget
        ? `已用 ${usage.input + usage.output} tokens，达到 token 上限`
        : Date.now() >= deadline
          ? '达到时长上限'
          : ''
  const UNSURE = '有一次请求没收到完整回复，服务端可能已经处理并计费'

  while (!stopping && !finished && !failure) {
    const reason = limitReason()
    if (reason && !(await holdAtLimit(reason))) break
    if (stopping) break
    turns++
    const outgoing = JSON.stringify({ model, messages, tools: TOOL_DEFS, tool_choice: 'auto', stream: false })
    // 出站前最后一道检查：请求正文里出现任何已知密钥就停止，不发送。
    if (exposes(outgoing, known)) {
      failure = '待发请求里出现了已知密钥，已停止，没有发送'
      break
    }
    // 响应头和正文放在同一段里等：无论停在哪个阶段，都能分清是主动停止、总时长到期、单次超时还是连接出错。
    const budget = AbortSignal.timeout(Math.max(1, deadline - Date.now()))
    const single = AbortSignal.timeout(limits.requestMs)
    let res
    let text
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: outgoing,
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, budget, single]),
      })
      text = hide(await res.text())
    } catch (e) {
      // 请求可能已经发出：结果一律记为未确认，不自动重发。
      record({ turn: turns, unconfirmed: true })
      if (stopping) {
        say('error', '停止时' + UNSURE)
        break
      }
      if (budget.aborted) {
        // 继续是用户的明确决定，才会重新发送同样的内容。
        if (!(await holdAtLimit('达到时长上限', UNSURE + '；继续会重新发送这次请求'))) break
        continue
      }
      const code = String(e.cause?.code || e.code || e.message)
      const neverSent = !res && ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)
      failure = single.aborted
        ? `单次请求超过 ${Math.round(limits.requestMs / 1000)} 秒没有完成，已停止。${UNSURE}`
        : '请求模型服务失败 · ' + code + (neverSent ? '' : '。' + UNSURE)
      break
    }
    if (stopping) break
    if (res.status < 200 || res.status >= 300) {
      failure = `模型服务返回 HTTP ${res.status} · ${text.slice(0, 240)}`
      break
    }
    let body
    try {
      body = JSON.parse(text)
    } catch {
      failure = '模型服务返回的不是 JSON'
      break
    }
    usage.input += body.usage?.prompt_tokens ?? 0
    usage.output += body.usage?.completion_tokens ?? 0
    const msg = body.choices?.[0]?.message
    if (!msg) {
      failure = '模型服务返回里没有消息'
      break
    }
    messages.push(assistantTurn(msg))
    record({ turn: turns, assistant: msg })
    if (msg.content) {
      lastMessage = msg.content
      say('message', msg.content)
    }
    // 输出被服务截断时，正文和工具参数都可能不完整：不执行工具，也不当成“已经做完”。
    if (body.choices[0].finish_reason === 'length') {
      failure = '模型的输出达到服务的长度上限，回复不完整，已停止'
      break
    }
    if (!msg.tool_calls?.length) {
      finished = true
      break
    }
    for (const call of msg.tool_calls) {
      if (stopping || failure) break
      let argsIn = {}
      try {
        argsIn = JSON.parse(call.function?.arguments || '{}')
      } catch {}
      const result = await runTool(call.function?.name, argsIn)
      const content = hide(JSON.stringify(result)).slice(0, 64 * 1024)
      messages.push({ role: 'tool', tool_call_id: call.id, content })
      record({ turn: turns, tool: call.function?.name, result: content.slice(0, 4000) })
      if (call.function?.name === 'finish') {
        finished = true
        lastMessage = String(argsIn.summary ?? lastMessage)
        say('message', lastMessage, { final: true })
      }
    }
  }

  say('usage', `本轮结束 · 输入 ${usage.input} · 输出 ${usage.output} tokens · 费用未知，按服务计费`, {
    usage: { input: usage.input, cached: null, output: usage.output, reasoning: null },
  })
  if (failure && !stopping) say('error', failure)
  return finish(stopping ? null : failure ? 1 : 0, !!failure, failure)

  async function runTool(name, a) {
    if (name === 'list_dir') {
      say('command', '查看目录 · ' + (a.path || '.'))
      return tools.listDir(workspace, a.path || '.')
    }
    if (name === 'read_file') {
      say('command', '读取文件 · ' + a.path)
      return tools.readFile(workspace, a.path, a.start_line, a.end_line)
    }
    if (name === 'search') {
      say('command', '搜索 · ' + a.query)
      return tools.search(workspace, a.query, a.path || '.')
    }
    if (name === 'finish') return { ok: true }
    if (name === 'propose_patch') {
      const p = tools.planPatch(workspace, a.files)
      if (p.error) {
        say('error', '补丁无效 · ' + p.error)
        return { error: p.error }
      }
      const files = p.plan.map((f) => ({ path: f.path, action: f.action, bytes: f.bytes, diff: hide(f.diff) }))
      // 遮蔽改变了差异内容时，界面看到的就不是将写入的内容：拒绝这个补丁。
      if (p.plan.some((f, i) => files[i].diff !== f.diff)) return { error: '补丁内容里出现了已知密钥，已拒绝' }
      say('file-change', '提出补丁，等待批准 · ' + p.plan.map((f) => f.action + ' ' + f.path).join('、'))
      const d = await ask({ kind: 'patch', summary: hide(String(a.summary ?? '')).slice(0, 500), files }, '这个补丁还没有得到批准，没有写入')
      if (d.halted) return { halted: true }
      if (!d.approved) {
        say('stop', '补丁未获批准，工作区未改动')
        return { rejected: true, note: '用户拒绝了这个补丁，工作区未改动' }
      }
      const done = tools.applyPatch(workspace, p.plan)
      print({ outcome: { id: d.id, results: done.results } })
      print({ checkpoint: true })
      say('file-change', '补丁结果 · ' + done.results.map((r) => r.path + ' ' + r.status).join('、'))
      if (done.stopped) {
        // 部分失败：暂停，等用户决定。继续 = 把结果告诉模型；停止 = 结束本次运行。
        const next = await ask({ kind: 'conflict', results: done.results }, '补丁只写入了一部分，还在等你决定怎么处理')
        if (!next.halted && !next.approved) failure = '补丁部分未写入，你选择了停止'
      }
      return done
    }
    if (name === 'run_command') {
      if (typeof a.cmd !== 'string' || !a.cmd || a.cmd.length > 300) return { error: '命令无效' }
      if (a.args != null && !Array.isArray(a.args)) return { error: 'args 必须是字符串数组' }
      const args = (a.args ?? []).map(String)
      if (args.length > tools.LIMITS.args) return { error: `参数有 ${args.length} 个，超过 ${tools.LIMITS.args} 个，请拆分` }
      if ([a.cmd, ...args].some((x) => x.length > 2000)) return { error: '单个参数过长' }
      say('command', '提出命令，等待批准 · ' + [a.cmd, ...args].join(' '))
      const d = await ask(
        {
          kind: 'command',
          cmd: hide(a.cmd),
          args: args.map(hide),
          cwd: fs.realpathSync.native(workspace),
          timeoutMs: tools.LIMITS.timeout,
          purpose: hide(String(a.purpose ?? '')).slice(0, 300),
        },
        '这条命令还没有得到批准，没有运行',
      )
      if (d.halted) return { halted: true }
      if (!d.approved) {
        say('stop', '命令未获批准，未运行')
        return { rejected: true, status: '未运行', note: '用户拒绝了这条命令' }
      }
      const r = await tools.runCommand(workspace, { cmd: a.cmd, args }, {
        path: userPath,
        home,
        redact: hide,
        deadline,
        onStart: (pid) => {
          commandGroup = pid
          print({ group: pid })
        },
      })
      commandGroup = null
      print({ outcome: { id: d.id, results: [{ code: r.code, signal: r.signal ?? null, timedOut: !!r.timedOut, ...(r.notStarted ? { status: 'not-run', reason: r.error } : r.note ? { reason: r.note } : {}), groupGone: r.groupGone, startedAt: r.startedAt, endedAt: r.endedAt }] } })
      print({ checkpoint: true })
      say('command', r.notStarted ? r.error : `命令结束 · 退出码 ${r.code ?? '无'}${r.timedOut ? (r.note ? '（总时长已到，已终止）' : '（超时）') : ''} · ${Math.round((r.durationMs ?? 0) / 100) / 10} 秒 · ${[a.cmd, ...args].join(' ')}`)
      if (!r.groupGone) {
        // 命令的进程组没能确认全部退出：停止本次运行，交给调度器按“状态未知”处理。
        failure = '命令的进程组没能确认全部退出，已停止，请人工核实'
        cancel('命令进程组未能确认退出')
      }
      return r
    }
    return { error: '未知工具：' + name }
  }
}
