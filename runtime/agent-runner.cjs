// 内置智能体的运行进程（PRD 第 4 节）。由调度器以独立进程组启动，命令行带操作编号。
// 标准输入：第一行是配置；之后每行是用户对待批准请求（补丁、命令、冲突、超限）的决定。
// 标准输出：逐行 JSON —— started / event / pending（等待决定）/ outcome（补丁或命令结果）/ group（命令进程组）/
//   checkpoint（工作树可能变了，请调度器刷新版本）/ live（项目对话正在输出的文字，只供显示，不入库）/ done。
// 读取类工具直接执行；补丁和命令必须等到对应的批准才执行，每次批准只对这一个请求有效。
// 停止信号、调度器断开（标准输入关闭）走同一套取消：不再发请求、结束等待、结束命令进程组并核实。
// 项目对话（配置里带 chat）：带着历史继续聊。每条新消息都以 turn 输出，由调度器存进任务库；运行中的插话从标准输入送来。
// 密钥只在内存里用于请求头和遮蔽；每次出站前检查请求正文里没有任何已知密钥。
const fs = require('node:fs')
const path = require('node:path')
const { createLines } = require('./lines.cjs')
const { randomUUID } = require('node:crypto')
const tools = require('./agent-tools.cjs')
const { scrubber, scrubFields, rowText, scrubLine, intact, exposes } = require('./redact.cjs')
const { assistantTurn } = require('./review.cjs')
const { PROMPT: PLAN_PROMPT } = require('./plan.cjs')
const stream = require('./stream.cjs')
const { meter, neverSent, unsureStatus } = require('./usage.cjs')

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

// 项目对话的系统提示。只读讨论时不提供补丁和命令工具。
const chatSystem = (access, plain, commands) =>
  [
    plain
      ? '你在和用户就一个本地文件夹对话，帮用户看懂内容、理清思路。它不是 Git 仓库，这个对话只能看，不能修改任何文件。'
      : '你在和用户就一个本地 Git 项目对话，帮用户弄清需求、定下计划、一步步完成较大的改动。你在 Corvix 建的独立工作树里工作，不影响用户自己的工作区。',
    '- 先看代码再下结论。需求不清楚就直接提问，不要猜。',
    ...(plain ? [] : [PLAN_PROMPT]),
    '- list_dir、read_file、search 只读，用来了解代码。较早的工具结果可能已省略，需要时重新读取。',
    ...(access === 'write'
      ? [
          '- propose_patch 提出文件改动（给出每个文件的完整新内容），用户批准后才会写入，拒绝时先问清原因，不要重复提交同样的改动。',
          commands === false ? '- 岗位禁止运行命令，只能提出补丁。' : '- run_command 提出要运行的检查命令（argv 形式，不经过 shell），用户批准后才会运行。',
        ]
      : [plain ? '- 需要改文件时，告诉用户先在这个文件夹里建 Git 仓库并提交一次，再重新打开。' : '- 现在是只读讨论，不能改文件，也不能运行命令。需要动手时，请用户在输入框旁边切换到“允许改代码”。']),
    '- 不需要再调用工具时，直接回复用户，这一轮就结束了。',
    '不要提交、推送或切换分支。不要读取或输出任何密钥。用中文回复。',
  ].join('\n')
const READ_TOOLS = ['list_dir', 'read_file', 'search']
const WRITE_TOOLS = ['propose_patch', 'run_command']

const TOOL_DEFS = [
  fn('list_dir', '列出工作树里一个目录的内容', { path: { type: 'string', description: '相对路径，默认 .' } }, []),
  fn('read_file', '读取工作树里的文本文件（可指定行范围）。结果里有 truncated 时没有给全，按 note 继续读', { path: { type: 'string' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, ['path']),
  fn('search', '在工作树里按文本搜索。path 可以是目录或单个文件', { query: { type: 'string' }, path: { type: 'string' } }, ['query']),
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

// 只有用过带附件的技能时才提供。只能读，范围是技能自己的文件夹。
const SKILL_TOOL = fn('read_skill_file', '读取用户选用的技能附带的文件（只读）', { skill: { type: 'string', description: '技能名称' }, path: { type: 'string', description: '技能文件夹里的相对路径' }, start_line: { type: 'integer' }, end_line: { type: 'integer' } }, ['skill', 'path'])

// 每个调用都要有唯一的编号、类型和工具名，历史里也不能有同样的编号。
function validCalls(calls, messages) {
  if (!Array.isArray(calls)) return false
  const seen = new Set(messages.flatMap((m) => (m.tool_calls ?? []).map((c) => c.id)))
  return calls.every((c) => {
    const ok = typeof c?.id === 'string' && c.id.trim() && !seen.has(c.id) && (c.type == null || c.type === 'function') && typeof c.function?.name === 'string' && c.function.name
    seen.add(c?.id)
    return ok
  })
}
function isJson(text) {
  if (text == null || text === '') return true
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

function fn(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
}

main().catch((e) => {
  print({ event: { type: 'error', text: '内置智能体出错 · ' + e.message } })
  process.exitCode = 1
  // 标准输入还开着，不主动退出进程就会一直留着，任务也就一直停在“执行中”。
  process.stdout.write(JSON.stringify({ done: { code: 1, signal: null, sessionId: '', lastMessage: '', stopped: false, failed: true } }) + '\n', () => process.exit())
})

async function main() {
  if (role !== 'worker' || !/^[a-f0-9-]{36}$/.test(op ?? '')) throw Error('启动参数无效')
  const lines = createLines(process.stdin)[Symbol.asyncIterator]()
  const first = await lines.next()
  const cfg = JSON.parse(first.value)
  const { workspace, prompt, url, model, key, runDir, home, userPath, secrets = [], refuse, chat, skills = [] } = cfg
  // 三项上限：轮数、token 总量、总时长。总时长从开始（或上次“继续”）算起，请求、命令、等待批准都计入；
  // 到达上限后的暂停不计时。requestMs 是单次请求的上限，与总时长分开。
  // context：项目对话单次请求的上下文预算（估算的 token 数），超过就先压缩较早的内容。
  let messages = []
  const limits = { turns: 40, tokens: 500000, wallMs: 30 * 60 * 1000, requestMs: 180000, context: 100000, ...(cfg.limits || {}) }
  if (fs.realpathSync.native(process.cwd()) !== fs.realpathSync.native(workspace)) throw Error('工作目录与任务工作树不符')
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 })
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  // 运行期间用户可能新增或更换密钥，调度器会补发；只增不减，换掉的旧密钥也继续遮蔽。
  const known = [key, ...secrets].filter(Boolean)
  const learn = (list) => {
    const fresh = list.filter((k) => typeof k === 'string' && k && !known.includes(k))
    if (!fresh.length) return
    known.push(...fresh)
    // 之前作为普通文字进了对话的，也在内存里遮住，后面的请求才能接着发。
    for (const m of messages) {
      const next = scrubFields(m, hide, rowText)
      for (const k of Object.keys(m)) if (!(k in next)) delete m[k]
      Object.assign(m, next)
    }
  }
  const hide = (text) => scrubber(known)(text)
  const log = fs.openSync(path.join(runDir, 'agent.jsonl'), 'a', 0o600)
  const record = (x) => fs.writeSync(log, scrubLine(JSON.stringify(x), hide) + '\n')
  const sessionId = 'agent-' + randomUUID()
  const say = (type, text, extra = {}) => print({ event: { type, text: hide(text).slice(0, 2000), ...extra } })
  let lastMessage = ''
  let stopping = false
  const finish = (code, failed, reason) => {
    process.exitCode = stopping ? 143 : (code ?? 1)
    // 等这一行真正写出去再退出：前面可能有较长的对话内容还在管道里。
    const done = { code, signal: stopping ? 'SIGTERM' : null, sessionId, lastMessage: hide(lastMessage).slice(0, 4000), stopped: stopping, failed: !!failed, reason }
    process.stdout.write(JSON.stringify({ done }) + '\n', () => process.exit())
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
  // 运行中的插话，排队等下一次请求前加进对话。
  const queued = []
  ;(async () => {
    for await (const line of { [Symbol.asyncIterator]: () => lines }) {
      let m
      try {
        m = JSON.parse(line)
      } catch {
        continue
      }
      if (Array.isArray(m?.secrets)) learn(m.secrets)
      if (chat && typeof m?.user?.text === 'string') queued.push(m.user)
      if (m?.skill?.id) {
        replies.set(m.skill.id, m.skill.reply)
        waiter?.()
      }
      if (m?.decision?.id) {
        decisions.set(m.decision.id, !!m.decision.approved)
        waiter?.()
      }
    }
    cancel('调度器已断开')
  })()
  // ---- 读技能附件：由调度器核对授权后给出内容，这里不直接碰技能文件夹 ----
  const replies = new Map()
  const skillFile = async (a) => {
    const id = randomUUID()
    let expired = false
    const timer = setTimeout(() => ((expired = true), waiter?.()), 15000)
    print({ skill: { id, label: a.skill, path: a.path, start: a.start_line, end: a.end_line } })
    while (!replies.has(id) && !stopping && !expired) await new Promise((r) => (waiter = r))
    clearTimeout(timer)
    return replies.get(id) ?? { error: '没有读到技能文件' }
  }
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

  const usage = meter()
  let deadline = Date.now() + limits.wallMs
  let tokenBudget = limits.tokens
  let turnBudget = limits.turns
  let finished = false
  let failure = null
  const omitted = new Set()
  let turns = 0

  // 到达上限：暂停，等用户决定。继续 = 再给一份同样的额度；停止 = 结束本次运行。
  // 只有用户明确选择继续才返回 true；在那之前不会再发任何请求，也不会执行任何未批准的动作。
  const holdAtLimit = async (reason, note) => {
    say('error', reason + '，已暂停，等你决定是否继续' + (note ? '。' + note : ''))
    const id = randomUUID()
    print({ pending: { id, kind: 'limit', reason, note, turns, tokens: usage.tokens } })
    const d = await decide(id)
    if (!d.approved) {
      if (!stopping) failure = reason + '，你选择了停止'
      return false
    }
    turnBudget = turns + limits.turns
    tokenBudget = usage.tokens + limits.tokens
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
  messages = chat
    ? [{ role: 'system', content: chatSystem(chat.access, chat.plain, chat.commands) + (chat.instructions ?? '') }, ...chat.history.map((h) => h.message)]
    : [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: prompt },
      ]
  const allowed = chat ? [...READ_TOOLS, ...(chat.access === 'write' ? WRITE_TOOLS.filter((x) => x !== 'run_command' || chat.commands !== false) : [])] : TOOL_DEFS.map((d) => d.function.name)
  if (skills.length) allowed.push('read_skill_file')
  const toolDefs = [...TOOL_DEFS, SKILL_TOOL].filter((d) => allowed.includes(d.function.name))
  // 对话消息的编号：历史的由调度器给出，新消息在这里生成。整理摘要时用它标明从哪一条开始保留原文。
  const ids = new Map(chat ? chat.history.map((h) => [h.message, h.id]) : [])
  const push = (kind, message, id = randomUUID()) => {
    messages.push(message)
    if (!chat) return
    ids.set(message, id)
    print({ turn: { id, kind, body: message } })
  }
  // 正在输出的文字：最多每 120 毫秒发一次，遮蔽后再发。编号和随后入库的那条相同，界面据此替换。
  let streaming = !!chat && chat.stream !== false
  let shownAt = 0
  const show = (id, acc) => {
    if (Date.now() - shownAt < 120) return
    shownAt = Date.now()
    print({ live: { id, text: hide(stream.holdBack(acc.content(), known)).slice(-20000), thinking: acc.thinking() } })
  }
  // 没说完的回复：末尾可能停在密钥中间，按逐字显示时同样的办法扣掉那几个字。
  const tail = (content) => hide(stream.holdBack(content, known))
  const partial = (content) => {
    const safe = tail(content)
    if (chat && safe.trim()) print({ turn: { id: randomUUID(), kind: 'partial', body: { role: 'assistant', content: safe } } })
  }
  const takeQueued = () => {
    for (const q of queued.splice(0)) push('user', { role: 'user', content: hide(q.text) }, q.id)
  }

  const limitReason = () =>
    turns >= turnBudget
      ? `已用 ${turns} 轮，达到轮数上限`
      : usage.tokens >= tokenBudget
        ? `已用 ${usage.tokens} tokens，达到 token 上限`
        : Date.now() >= deadline
          ? '达到时长上限'
          : ''
  const UNSURE = '有一次请求没收到完整回复，服务端可能已经处理并计费'

  while (!stopping && !finished && !failure) {
    const reason = limitReason()
    if (reason && !(await holdAtLimit(reason))) break
    if (stopping) break
    if (chat) {
      takeQueued()
      await compact()
      if (stopping) break
    }
    turns++
    // 项目对话用流式接收，边收边显示；单个任务照旧一次收完。
    const live = streaming ? { stream: true, stream_options: { include_usage: true } } : { stream: false }
    const outgoing = JSON.stringify({ model, messages: messages.map(slim), tools: toolDefs, tool_choice: 'auto', ...live })
    // 出站前最后一道检查：请求正文里出现任何已知密钥就停止，不发送。
    if (exposes(outgoing, known)) {
      failure = '待发请求里出现了已知密钥，已停止，没有发送'
      break
    }
    // 响应头和正文放在同一段里等：无论停在哪个阶段，都能分清是主动停止、总时长到期、单次超时还是连接出错。
    const budget = AbortSignal.timeout(Math.max(1, deadline - Date.now()))
    // 单次等待：流式时每收到一段就重新计时，只管“多久没有动静”；总时长仍受 budget 限制。
    const wait = new AbortController()
    const single = wait.signal
    let timer = setTimeout(() => wait.abort(), limits.requestMs)
    const touch = () => {
      clearTimeout(timer)
      timer = setTimeout(() => wait.abort(), limits.requestMs)
    }
    const acc = stream.accumulator()
    const id = randomUUID()
    let res
    let text
    let body = null
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body: outgoing,
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, budget, single]),
      })
      if (streaming && res.ok && /text\/event-stream/i.test(res.headers.get('content-type') ?? '')) {
        await stream.read(res.body, acc, { chunk: touch, update: () => show(id, acc) })
        body = acc.body()
      } else text = await res.text()
    } catch (e) {
      // 断在半路：已经收到的正文留给用户看，标为不完整。
      if (acc.content()) partial(acc.content())
      // 请求可能已经发出：结果一律记为未确认，不自动重发。
      record({ turn: turns, unconfirmed: true })
      const code = String(e.cause?.code || e.code || e.message)
      const unsent = !res && neverSent(e)
      if (!unsent) usage.miss()
      if (stopping) {
        say('error', '停止时' + UNSURE)
        break
      }
      if (budget.aborted) {
        // 继续是用户的明确决定，才会重新发送同样的内容。
        if (!(await holdAtLimit('达到时长上限', UNSURE + '；继续会重新发送这次请求'))) break
        continue
      }
      if (['BAD_STREAM', 'TOO_LARGE'].includes(e.code)) {
        failure = e.message + '。' + UNSURE
        break
      }
      failure = single.aborted
        ? `${acc.content() || acc.thinking() ? '服务超过' : '单次请求超过'} ${Math.round(limits.requestMs / 1000)} 秒没有${acc.content() || acc.thinking() ? '新内容' : '完成'}，已停止。${UNSURE}`
        : '请求模型服务失败 · ' + code + (unsent ? '' : '。' + UNSURE)
      break
    }
    clearTimeout(timer)
    if (stopping) {
      usage.miss()
      break
    }
    // 有的服务不支持流式：只有它明确说不支持流式参数，才改用普通方式再发一次，这个对话之后都用普通方式。
    // 别的错误（例如上下文太长）照原样报告，不重发。
    if (streaming && [400, 404, 405, 415, 422, 501].includes(res.status) && stream.refused(text)) {
      streaming = false
      record({ turn: turns, status: res.status, plain: true })
      continue
    }
    if (res.status < 200 || res.status >= 300) {
      if (unsureStatus(res.status)) usage.miss()
      failure = `模型服务返回 HTTP ${res.status} · ${hide(text).slice(0, 240)}`
      break
    }
    if (body) {
      const { error, finish } = acc.out
      if (error || finish === 'error' || !finish) {
        if (acc.content()) partial(acc.content())
        if (acc.out.usage) usage.chat(acc.out.usage, { url, model, guess: {} })
        else usage.miss()
        failure = error ? '模型服务中途报错 · ' + hide(String(error.message ?? JSON.stringify(error))).slice(0, 240) : '回复没有正常结束就断开了。' + UNSURE
        break
      }
    } else
      try {
        body = JSON.parse(text)
      } catch {
        failure = '模型服务返回的不是 JSON'
        usage.miss()
        break
      }
    if (chat && !streaming && chat.stream !== false) {
      chat.stream = false
      print({ plain: true })
    }
    // 服务没给用量时按字节估算，token 上限才不会失效。
    usage.chat(body.usage, { url, model, guess: { input: estimate(messages), output: Math.ceil(Buffer.byteLength(JSON.stringify(body.choices?.[0]?.message ?? '')) / 3) } })
    // 先解析，再遮蔽正文；字段名和调用编号不动。原文不进日志，也不展示。
    const raw = body.choices?.[0]?.message
    const msg = scrubFields(raw, hide, rowText)
    // 参数里有已知密钥的调用不执行：遮蔽后的参数已经不是模型的原意，不能拿去给用户批准。
    const tainted = new Set((Array.isArray(msg?.tool_calls) ? msg.tool_calls : []).filter((c, i) => c?.function?.arguments !== raw.tool_calls[i]?.function?.arguments).map((c) => c?.id))
    if (!msg) {
      failure = '模型服务返回里没有消息'
      break
    }
    // 工具调用缺编号、编号重复或格式不对：结果没法和调用配对，带回去会让后面的每一次请求都失败。整组不执行，也不进历史。
    const cut = body.choices[0].finish_reason === 'length'
    if (cut && typeof msg.content === 'string') msg.content = tail(msg.content)
    if (!cut && msg.tool_calls?.length && !validCalls(msg.tool_calls, messages)) {
      record({ turn: turns, assistant: msg, rejected: true })
      if (msg.content) partial(msg.content)
      failure = '模型返回的工具调用不完整（缺编号、编号重复或格式不对），没有执行'
      break
    }
    // 参数不是合法 JSON 的工具调用不能原样带回，有的服务会因此拒绝后面的每一次请求。改成空参数，并在结果里说明。
    const broken = new Set()
    for (const call of msg.tool_calls ?? [])
      if (!isJson(call.function?.arguments)) {
        broken.add(call.id)
        call.function = { ...call.function, arguments: '{}' }
      }
    record({ turn: turns, assistant: msg })
    // 被截断的回复：工具调用不完整，不进对话历史；正文单独记为“不完整”，不当成完整答复。
    if (!cut) push('assistant', assistantTurn(msg), id)
    else if (msg.content) partial(msg.content)
    if (msg.content) {
      lastMessage = msg.content
      say('message', msg.content)
    }
    // 输出被服务截断时，正文和工具参数都可能不完整：不执行工具，也不当成“已经做完”。
    if (cut) {
      failure = '模型的输出达到服务的长度上限，回复不完整，已停止'
      break
    }
    if (!msg.tool_calls?.length) {
      // 回复期间用户又插了话：接着聊，不结束这一轮。
      if (queued.length) continue
      finished = true
      break
    }
    for (const call of msg.tool_calls) {
      if (stopping || failure) break
      let argsIn = {}
      try {
        argsIn = JSON.parse(call.function?.arguments || '{}')
      } catch {}
      // null、数字、数组也是合法 JSON，但不是工具参数。
      const usable = !!argsIn && typeof argsIn === 'object' && !Array.isArray(argsIn)
      if (!usable) argsIn = {}
      const result = tainted.has(call.id)
        ? { error: '参数里出现了已知密钥，已拒绝，没有执行。不要在参数里写入密钥' }
        : broken.has(call.id)
        ? { error: '工具参数不是合法的 JSON，没有执行，请重新调用' }
        : !usable
        ? { error: '工具参数必须是 JSON 对象，没有执行，请重新调用' }
        : await runTool(call.function?.name, argsIn)
      const content = tools.pack(result, hide)
      push('tool', { role: 'tool', tool_call_id: call.id, content })
      record({ turn: turns, tool: call.function?.name, result: content.slice(0, 4000) })
      if (call.function?.name === 'finish') {
        finished = true
        lastMessage = String(argsIn.summary ?? lastMessage)
        say('message', lastMessage, { final: true })
      }
    }
  }

  const used = usage.total()
  say('usage', `本轮结束 · 输入 ${used.input} · 输出 ${used.output} tokens`, { usage: used })
  if (failure && !stopping) say('error', failure)
  return finish(stopping ? null : failure ? 1 : 0, !!failure, failure)

  // ---- 上下文预算（只用于项目对话）：先省略较早的工具结果，仍超出时把较早的对话整理成摘要。原文都留在任务库里。 ----
  function slim(m) {
    return omitted.has(m) ? { ...m, content: '{"omitted":true,"note":"较早的工具结果已省略，需要时请重新读取"}' } : m
  }
  function estimate(list) {
    // 粗略估算：平均 3 个字节算 1 个 token，偏保守。
    return Math.ceil(list.reduce((n, m) => n + Buffer.byteLength(JSON.stringify(slim(m))), 0) / 3)
  }
  async function compact() {
    if (estimate(messages) <= limits.context) return
    // 一次压到预算的六成，避免每轮都改动前文。最近 6 个工具结果始终保留。
    const goal = limits.context * 0.6
    const results = messages.filter((m) => m.role === 'tool').slice(0, -6)
    for (const m of results) {
      if (estimate(messages) <= goal) return
      omitted.add(m)
    }
    if (estimate(messages) <= limits.context) return
    // 从倒数第二条用户消息开始保留原文，之前的整理成摘要。
    const users = messages.filter((m) => m.role === 'user')
    const keep = users.at(-2)
    const at = keep ? messages.indexOf(keep) : -1
    if (at <= 2 || !ids.get(keep)) return
    const older = messages.slice(1, at).map((m) => `【${{ user: '用户', assistant: '助手', tool: '工具结果' }[m.role]}】` + clipText(slim(m))).join('\n')
    say('session', '对话较长，正在把较早的部分整理成摘要')
    const summary = await summarize(older.slice(-limits.context * 2))
    if (!summary) return say('error', '摘要没有整理成功，这次按原样发送')
    const text = '之前对话的摘要（原文已省略）：\n' + summary
    print({ turn: { id: randomUUID(), kind: 'summary', body: { text: summary, before: ids.get(keep) } } })
    messages.splice(1, at - 1, { role: 'user', content: text })
  }
  function clipText(m) {
    const calls = (m.tool_calls ?? []).map((c) => c.function?.name + ' ' + String(c.function?.arguments ?? '').slice(0, 300)).join('；')
    return (String(m.content ?? '').slice(0, 4000) + (calls ? '（调用 ' + calls + '）' : '')).trim()
  }
  async function summarize(older) {
    const body = JSON.stringify({
      model,
      stream: false,
      messages: [
        { role: 'system', content: '把下面这段开发对话整理成给接手者看的摘要，用中文，不超过 1500 字。写清：用户的目标和约束、已经定下的决定、改过哪些文件、验证结果、没做完的事和未决问题。只写对话里有的内容。' },
        { role: 'user', content: older },
      ],
    })
    if (exposes(body, known)) return null
    turns++
    let res
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
        body,
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(limits.requestMs, Math.max(1, deadline - Date.now())))]),
      })
      const text = await res.text()
      if (!res.ok) {
        if (unsureStatus(res.status)) usage.miss()
        return null
      }
      const json = JSON.parse(text)
      usage.chat(json.usage, { url, model, guess: {} })
      const out = json.choices?.[0]?.message?.content
      return typeof out === 'string' && out.trim() ? hide(out.trim()).slice(0, 12000) : null
    } catch (e) {
      record({ turn: turns, unconfirmed: true, summary: true })
      if (res || !neverSent(e)) usage.miss()
      return null
    }
  }

  function late(what) {
    say('error', what + '里出现了刚保存的密钥，没有执行')
    return { error: what + '里出现了已知密钥，没有执行。不要在内容里写入密钥' }
  }
  // 读取类工具不改动任何东西，目录没有权限之类的错误告诉模型就行，不必让整次运行失败。
  // 补丁和命令不这样兜底：出了意外不知道做到哪一步，由 main 的收尾如实报告失败。
  function reading(read) {
    try {
      return read()
    } catch (e) {
      return { error: '无法读取 · ' + (e.code || e.message) }
    }
  }
  async function runTool(name, a) {
    if (name === 'run_command' && chat?.commands === false) return { error: '岗位禁止运行命令' }
    if (!allowed.includes(name)) return { error: WRITE_TOOLS.includes(name) ? '现在是只读讨论，不能改文件或运行命令。请用户切换到“允许改代码”' : '未知工具：' + name }
    if (name === 'list_dir') {
      say('command', '查看目录 · ' + (a.path || '.'))
      return reading(() => tools.listDir(workspace, a.path || '.'))
    }
    if (name === 'read_file') {
      say('command', '读取文件 · ' + a.path)
      return reading(() => tools.readFile(workspace, a.path, a.start_line, a.end_line))
    }
    if (name === 'search') {
      say('command', '搜索 · ' + a.query)
      return reading(() => tools.search(workspace, a.query, a.path || '.'))
    }
    if (name === 'read_skill_file') {
      say('command', '读取技能文件 · ' + a.skill + '/' + a.path)
      const r = await skillFile(a)
      return r.error ? r : { skill: a.skill, ...r }
    }
    if (name === 'finish') return { ok: true }
    if (name === 'propose_patch') {
      const p = tools.planPatch(workspace, a.files)
      if (p.error) {
        say('error', '补丁无效 · ' + p.error)
        return { error: p.error }
      }
      const files = p.plan.map((f) => ({ path: f.path, action: f.action, bytes: f.bytes, diff: f.diff }))
      // 界面会遮住的内容，用户看不到将要写入什么：拒绝这个补丁。
      if (!intact(files, known)) return { error: '补丁内容里出现了已知密钥，已拒绝' }
      say('file-change', '提出补丁，等待批准 · ' + p.plan.map((f) => f.action + ' ' + f.path).join('、'))
      const d = await ask({ kind: 'patch', summary: hide(String(a.summary ?? '')).slice(0, 500), files }, '这个补丁还没有得到批准，没有写入')
      if (d.halted) return { halted: true }
      if (!d.approved) {
        say('stop', '补丁未获批准，工作区未改动')
        return { rejected: true, note: '用户拒绝了这个补丁，工作区未改动' }
      }
      // 等待批准期间可能新保存了密钥：真正写入前按原计划再核对一次。
      if (!intact(files, known)) return late('补丁')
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
      if (!intact([a.cmd, ...args], known)) return { error: '命令里出现了已知密钥，已拒绝' }
      say('command', '提出命令，等待批准 · ' + [a.cmd, ...args].join(' '))
      const d = await ask(
        {
          kind: 'command',
          cmd: a.cmd,
          args,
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
      if (!intact([a.cmd, ...args], known)) return late('命令')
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
      say('command', r.notStarted ? r.error : `命令结束 · 退出码 ${r.code ?? '无'}${r.timedOut ? (/总时长/.test(r.note) ? '（总时长已到，已终止）' : '（超时）') : ''} · ${Math.round((r.durationMs ?? 0) / 100) / 10} 秒 · ${[a.cmd, ...args].join(' ')}`)
      if (r.detached) say('error', r.note)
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
