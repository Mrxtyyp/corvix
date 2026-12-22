// 内置智能体的运行进程（PRD 第 4 节）。由调度器以独立进程组启动，命令行带操作编号。
// 标准输入：第一行是配置（工作树、提示词、服务地址、模型、密钥等）；之后每行是用户对补丁、命令的批准或拒绝。
// 标准输出：逐行 JSON —— started / event / pending（等待批准）/ done。
// 读取类工具直接执行；补丁和命令必须等到对应的批准才执行，每次批准只对这一个请求有效。
// 密钥只在内存里用于请求头和遮蔽，所有回传给模型和写进日志的内容都先遮蔽。
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { randomUUID } = require('node:crypto')
const tools = require('./agent-tools.cjs')
const { scrubber, exposes } = require('./redact.cjs')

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
  const limits = { turns: 40, wallMs: 30 * 60 * 1000, ...(cfg.limits || {}) }
  if (fs.realpathSync.native(process.cwd()) !== fs.realpathSync.native(workspace)) throw Error('工作目录与任务工作树不符')
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const hide = scrubber([key, ...secrets])
  const log = fs.openSync(path.join(runDir, 'agent.jsonl'), 'a', 0o600)
  const record = (x) => fs.writeSync(log, hide(JSON.stringify(x)) + '\n')
  const sessionId = 'agent-' + randomUUID()
  const say = (type, text, extra = {}) => print({ event: { type, text: hide(text).slice(0, 2000), ...extra } })

  // 停止：中断在途请求和命令，不再发新请求。
  let stopping = false
  let waiter = null
  const controller = new AbortController()
  let running = null
  process.on('SIGTERM', () => {
    if (stopping) return
    stopping = true
    say('stop', '已收到停止请求，内置智能体不再发起新请求')
    controller.abort()
    // 正在等批准的也立刻结束等待，按拒绝处理。
    waiter?.()
    if (running) {
      try {
        process.kill(-running, 'SIGTERM')
      } catch {}
    }
  })

  // 等待用户对某个待批准请求的决定。
  const decisions = new Map()
  ;(async () => {
    for await (const line of { [Symbol.asyncIterator]: () => lines }) {
      let m
      try {
        m = JSON.parse(line)
      } catch {
        continue
      }
      if (m?.decision?.id) {
        decisions.set(m.decision.id, !!m.decision.approved)
        waiter?.()
      }
    }
    // 调度器断开（标准输入关闭）：不再等批准，按停止处理，避免一直挂着。
    if (!stopping) {
      stopping = true
      controller.abort()
      waiter?.()
    }
  })()
  const decide = async (id) => {
    while (!decisions.has(id) && !stopping) await new Promise((r) => (waiter = r))
    return stopping ? false : decisions.get(id)
  }

  print({ started: process.pid })
  if (refuse) {
    say('error', '没有发出任何请求 · ' + refuse)
    print({ done: { code: 1, signal: null, sessionId: '', lastMessage: '', stopped: false, failed: true } })
    process.exitCode = 1
    return process.exit()
  }
  say('session', '内置智能体会话 ' + sessionId + ' · ' + model, { sessionId })
  const messages = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: prompt },
  ]
  const usage = { input: 0, output: 0 }
  const deadline = Date.now() + limits.wallMs
  let lastMessage = ''
  let finished = false
  let failure = null

  for (let turn = 1; turn <= limits.turns && !stopping && !finished; turn++) {
    if (Date.now() > deadline) {
      failure = '超过时长上限，已暂停。可以“继续实施”开一个新会话接着做'
      break
    }
    const outgoing = JSON.stringify({ model, messages, tools: TOOL_DEFS, tool_choice: 'auto', stream: false })
    // 出站前最后一道检查：请求正文里出现任何已知密钥就停止，不发送。
    if (exposes(outgoing, [key, ...secrets])) {
      failure = '待发请求里出现了已知密钥，已停止，没有发送'
      break
    }
    let res
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: outgoing,
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]),
      })
    } catch (e) {
      if (stopping) break
      failure = '请求模型服务失败 · ' + (e.name === 'TimeoutError' ? '超时' : e.cause?.code || e.code || e.message)
      break
    }
    const text = hide(await res.text().catch(() => ''))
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
    messages.push({ role: 'assistant', content: msg.content ?? null, ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}) })
    record({ turn, assistant: msg })
    if (msg.content) {
      lastMessage = msg.content
      say('message', msg.content)
    }
    if (!msg.tool_calls?.length) {
      finished = true
      break
    }
    for (const call of msg.tool_calls) {
      if (stopping) break
      let argsIn = {}
      try {
        argsIn = JSON.parse(call.function?.arguments || '{}')
      } catch {}
      const result = await runTool(call.function?.name, argsIn)
      const content = hide(JSON.stringify(result)).slice(0, 64 * 1024)
      messages.push({ role: 'tool', tool_call_id: call.id, content })
      record({ turn, tool: call.function?.name, result: content.slice(0, 4000) })
      if (call.function?.name === 'finish') {
        finished = true
        lastMessage = String(argsIn.summary ?? lastMessage)
        say('message', lastMessage, { final: true })
      }
    }
    if (turn === limits.turns && !finished) failure = '达到轮数上限，已暂停。可以“继续实施”开一个新会话接着做'
  }

  say('usage', `本轮结束 · 输入 ${usage.input} · 输出 ${usage.output} tokens · 费用未知，按服务计费`, { usage: { input: usage.input, cached: null, output: usage.output, reasoning: null } })
  if (failure && !stopping) say('error', failure)
  print({ done: { code: stopping ? null : failure ? 1 : 0, signal: stopping ? 'SIGTERM' : null, sessionId, lastMessage: hide(lastMessage).slice(0, 4000), stopped: stopping } })
  process.exitCode = stopping ? 143 : failure ? 1 : 0
  process.exit()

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
      const id = randomUUID()
      print({
        pending: {
          id,
          kind: 'patch',
          summary: hide(String(a.summary ?? '')).slice(0, 500),
          files: p.plan.map((f) => ({ path: f.path, action: f.action, bytes: f.bytes, diff: hide(f.diff).slice(0, 20000) })),
        },
      })
      say('file-change', '提出补丁，等待批准 · ' + p.plan.map((f) => f.action + ' ' + f.path).join('、'))
      if (!(await decide(id))) {
        say('stop', '补丁未获批准，工作区未改动')
        return { rejected: true, note: '用户拒绝了这个补丁，工作区未改动' }
      }
      const done = tools.applyPatch(workspace, p.plan)
      say('file-change', '补丁结果 · ' + done.results.map((r) => r.path + ' ' + r.status).join('、'))
      return done
    }
    if (name === 'run_command') {
      const args = Array.isArray(a.args) ? a.args.map(String).slice(0, 50) : []
      if (typeof a.cmd !== 'string' || !a.cmd || a.cmd.length > 300) return { error: '命令无效' }
      const id = randomUUID()
      print({ pending: { id, kind: 'command', cmd: hide(a.cmd), args: args.map(hide), cwd: '任务工作树', purpose: hide(String(a.purpose ?? '')).slice(0, 300) } })
      say('command', '提出命令，等待批准 · ' + [a.cmd, ...args].join(' '))
      if (!(await decide(id))) {
        say('stop', '命令未获批准，未运行')
        return { rejected: true, status: '未运行', note: '用户拒绝了这条命令' }
      }
      const r = await tools.runCommand(workspace, { cmd: a.cmd, args }, {
        path: userPath,
        home,
        redact: hide,
        onStart: (pid) => (running = pid),
      })
      running = null
      say('command', `命令结束 · 退出码 ${r.code ?? '无'}${r.timedOut ? '（超时）' : ''} · ${[a.cmd, ...args].join(' ')}`)
      return r
    }
    return { error: '未知工具：' + name }
  }
}
