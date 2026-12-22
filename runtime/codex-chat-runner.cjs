// Codex 的多轮对话（A8b）。由调度器以独立进程组启动，每轮一个进程：启动 codex app-server，接上或新建会话，发一条消息，等这一轮结束。
// 标准输入：第一行是配置；之后每行是用户的决定、插话或新保存的密钥。标准输入关闭等于调度器断开，按停止处理。
// 标准输出：逐行 JSON —— started / event / turn（对话记录）/ seen（核实过上一轮在会话里）/ delivered（这一轮已受理）/
//   settled（Codex 报告这一轮结束，会话已保存）/ live（正在输出的文字，只供显示）/ pending（等待决定）/ withdrawn（步骤已结束，撤回等待）/ checkpoint / done。
// 收到的每条消息都核对属于哪个会话、哪一轮：不是当前这一轮的，通知忽略，审批拒绝。
// 权限按每一轮指定：只读讨论用只读沙箱、从不升级；允许改代码用工作树可写沙箱、断网，要越出沙箱时才来问用户。
// 审批一律由用户本人决定：协议的默认值可能是“自动审查”，所以每次都显式指定 user，并核对返回值。
// 接口在 2026-12-22 用 codex-cli 0.179.0 实测过；它标着“实验性”，升级 Codex 后要重新核对。
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { scrubber, scrubLine, intact } = require('./redact.cjs')
const { conversationText } = require('./codex.cjs')
const { holdBack } = require('./stream.cjs')
const { LONG, meter } = require('./usage.cjs')

const [op, role] = process.argv.slice(2)
const print = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
process.stdout.on('error', () => {})

// 用不到的通知：账户信息、逐字增量、MCP 和 hooks 的启动状态。不订阅，也就不会进日志。
const QUIET = [
  'account/updated',
  'account/rateLimits/updated',
  'mcpServer/startupStatus/updated',
  'skills/changed',
  'remoteControl/status/changed',
  'item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'item/fileChange/patchUpdated',
  'turn/diff/updated',
  'hook/started',
  'hook/completed',
]
const CMD_MAX = 8000
// 累计用量里逐项核对的数
const COUNTED = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningOutputTokens']

main().catch((e) => {
  print({ event: { type: 'error', text: 'Codex 对话出错 · ' + e.message } })
  process.exitCode = 1
  process.stdout.write(JSON.stringify({ done: { code: 1, signal: null, sessionId: '', stopped: false, failed: true } }) + '\n', () => process.exit())
})

async function main() {
  if (role !== 'worker' || !/^[a-f0-9-]{36}$/.test(op ?? '')) throw Error('启动参数无效')
  const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const cfg = JSON.parse((await lines.next()).value)
  const { workspace, bin, env, runDir, access, thread, rows, all, unsure, echo, instructions, model = '', secrets = [] } = cfg
  if (fs.realpathSync.native(process.cwd()) !== workspace) throw Error('工作目录与任务工作树不符')
  const known = [...secrets]
  const hide = (s) => scrubber(known)(s)
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 })
  const raw = fs.openSync(path.join(runDir, 'stdout.jsonl'), 'a', 0o600)
  const errors = fs.openSync(path.join(runDir, 'stderr.log'), 'a', 0o600)
  const say = (type, s, extra = {}) => print({ event: { type, text: hide(s).slice(0, 2000), ...extra } })
  const row = (kind, body, id = randomUUID()) => print({ turn: { id, kind, body } })

  // ---- 与 app-server 通信 ----
  const child = spawn(bin, ['app-server'], { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] })
  let gone = null
  const closed = new Promise((r) => {
    child.on('error', (e) => r((gone = { error: '无法启动 Codex · ' + (e.code || e.message) })))
    child.on('close', (code, signal) => r((gone ??= { code, signal, error: 'Codex 提前退出 · ' + (signal ?? '退出码 ' + code) })))
  })
  child.stdin.on('error', () => {})
  if (child.pid) print({ started: child.pid })
  readline.createInterface({ input: child.stderr }).on('line', (l) => fs.writeSync(errors, hide(l) + '\n'))
  let seq = 0
  const waiting = new Map()
  const send = (m) => {
    if (!gone) child.stdin.write(JSON.stringify(m) + '\n')
  }
  // now：应答到达时立刻同步执行。后面的通知可能和应答在同一批里到达，靠它保证编号和记录顺序正确。
  const ask = (method, params, now) =>
    Promise.race([
      new Promise((ok, no) => {
        waiting.set(++seq, { ok, no, now })
        send({ id: seq, method, params })
      }),
      closed.then((x) => Promise.reject(Error(x.error))),
    ])

  let threadId = ''
  let turnId = ''
  let over = false
  let stopping = false
  let finishTurn
  const finished = new Promise((r) => (finishTurn = r))
  const items = new Map()
  // 正在输出的回复：编号和随后入库的那条相同，界面据此替换。
  const writing = new Map()
  let shownAt = 0
  const usage = { from: null, now: null }
  // 金额按每次请求折算；actual 是 Codex 说它实际在用的模型，中途可能改派。
  const spent = meter()
  let actual = ''
  // 见过的累计数。通知可能重复、迟到或漏掉，只认比已确认的更大的。
  const seen = []
  // 上次确认之后用过的模型
  let since = new Set()
  const tally = (total, last) => {
    const base = usage.now ?? usage.from
    const step = minus(total, base)
    const parts = COUNTED.map((k) => step[k]).filter((x) => x !== undefined)
    if (parts.every((x) => x === 0)) return
    if (!parts.every((x) => x >= 0)) {
      // 变小了：见过的就是迟到的旧通知，忽略；没见过的分不清是重置还是迟到，这一轮的命中率和金额不当成确定值。
      if (!seen.some((x) => COUNTED.every((k) => x[k] === total[k]))) spent.doubt()
      return
    }
    // 增加的部分和最近一次对不上，说明漏了通知，里面不止一次请求：
    // 合起来都没到长上下文的线、模型也没换过，折算不受影响；否则分不清哪些按哪个价，只留 token 数。
    const single = COUNTED.every((k) => step[k] === last[k])
    const size = single || step.inputTokens <= LONG ? step.inputTokens : null
    const models = single ? [actual] : [...since]
    spent.add({ input: step.inputTokens, cached: step.cachedInputTokens, written: step.cacheWriteInputTokens, output: step.outputTokens, reasoning: step.reasoningOutputTokens }, { models, size })
    usage.now = total
    seen.push(total)
    since = new Set([actual])
  }
  let lastError = ''

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    // 逐字增量不进日志，完整的回复随后会有一条。
    if (!line.includes('"item/agentMessage/delta"')) fs.writeSync(raw, scrubLine(line, hide) + '\n')
    let m
    try {
      m = JSON.parse(line)
    } catch {
      return say('error', '收到无法识别的输出 · ' + line.slice(0, 200))
    }
    if (m.method) {
      // 开始一轮的回执还没到，就收到了某一轮的消息：先存着，知道本轮编号后再核对。
      if (starting && !turnId && turnOf(m)) return void held.push(m)
      return receive(m)
    }
    if (m.id != null) {
      const w = waiting.get(m.id)
      waiting.delete(m.id)
      if (!m.error) w?.now?.(m.result)
      return m.error ? w?.no(Error(String(m.error.message ?? JSON.stringify(m.error)))) : w?.ok(m.result)
    }
  })
  let starting = false
  const held = []
  const turnOf = (m) => m.params?.turnId ?? m.params?.turn?.id
  const mine = (p) => !!threadId && !!turnId && p.threadId === threadId && (p.turnId ?? p.turn?.id) === turnId
  const receive = (m) => (m.id != null ? void onRequest(m) : onNotice(m))

  // ---- 停止：先请 Codex 中断这一轮，等不到再结束进程，最后才动整个进程组 ----
  const cancel = (why) => {
    if (stopping) return
    stopping = true
    say('stop', why + '，正在中断 Codex')
    answer?.({ approved: false, stopped: true })
    if (turnId) ask('turn/interrupt', { threadId, turnId }).catch(() => {})
    setTimeout(() => child.kill('SIGTERM'), turnId ? 5000 : 0).unref()
    setTimeout(() => {
      try {
        process.kill(-process.pid, 'SIGTERM')
      } catch {}
    }, 9000).unref()
  }
  process.on('SIGTERM', () => cancel('已收到停止请求'))

  // ---- 用户的决定和插话 ----
  let answer = null
  let asking = null
  let queue = Promise.resolve()
  const early = []
  const steer = async (u) => {
    if (!turnId) return early.push(u)
    try {
      await ask('turn/steer', { threadId, expectedTurnId: turnId, input: input(u.text) }, () => row('user', { role: 'user', content: hide(u.text) }, u.id))
    } catch {
      // 这一轮刚好结束：不重发，由调度器退回给用户。
    }
  }
  ;(async () => {
    for await (const line of { [Symbol.asyncIterator]: () => lines }) {
      let m
      try {
        m = JSON.parse(line)
      } catch {
        continue
      }
      if (Array.isArray(m?.secrets)) for (const k of m.secrets) if (typeof k === 'string' && k && !known.includes(k)) known.push(k)
      if (typeof m?.user?.text === 'string') steer(m.user)
      if (m?.decision?.id && m.decision.id === asking) answer?.({ approved: !!m.decision.approved })
    }
    cancel('调度器已断开')
  })()
  // 一次只问一个，前一个有了决定再问下一个。审批只在对应的步骤还在进行时有效：
  // 排到它时先核对，等待期间步骤或这一轮结束就撤回，拿到决定后再核对一次，迟到的批准不会放行。
  let askedItem = null
  const active = (itemId) => !stopping && !over && items.has(itemId)
  const withdraw = (itemId) => {
    if (!asking || (itemId != null && askedItem !== itemId)) return
    print({ withdrawn: asking })
    answer?.({ approved: false })
  }
  const approve = (info, itemId) =>
    (queue = queue.then(async () => {
      if (access !== 'write' || !active(itemId)) return false
      asking = randomUUID()
      askedItem = itemId
      const wait = new Promise((r) => (answer = r))
      print({ pending: { id: asking, ...info } })
      const d = await wait
      answer = asking = askedItem = null
      return d.approved && active(itemId)
    }))

  async function onRequest(m) {
    const p = m.params ?? {}
    const reply = (result) => send({ id: m.id, result })
    // 审批必须属于当前会话、当前这一轮，并且对应一个正在进行的步骤。
    const approvals = { 'item/commandExecution/requestApproval': 'commandExecution', 'item/fileChange/requestApproval': 'fileChange' }
    if (approvals[m.method] && !(mine(p) && items.get(p.itemId)?.type === approvals[m.method])) {
      say('error', '收到一个不属于当前这一轮的审批请求，已自动拒绝')
      return reply({ decision: 'decline' })
    }
    if (m.method === 'item/commandExecution/requestApproval') {
      // 审批时显示 Codex 给出的原文，不做任何改写。界面必须能完整显示要执行的命令，显示不全或含密钥就不让批准。
      const cmd = String(p.command ?? '')
      if (!cmd || cmd.length > CMD_MAX || !intact(cmd, known)) {
        say('error', '已自动拒绝一次沙箱外执行：' + (!cmd ? '没有给出命令' : !intact(cmd, known) ? '命令里出现了已知密钥' : '命令过长，无法完整显示'))
        return reply({ decision: 'decline' })
      }
      const net = p.networkApprovalContext ? hide(JSON.stringify(p.networkApprovalContext)).slice(0, 300) : undefined
      // 等待期间可能新保存了密钥：放行前再核对一次。
      return reply({ decision: (await approve({ kind: 'escalate', cmd, cwd: p.cwd ?? workspace, reason: hide(String(p.reason ?? '')).slice(0, 1000), note: net }, p.itemId)) && intact(cmd, known) ? 'accept' : 'decline' })
    }
    if (m.method === 'item/fileChange/requestApproval') {
      const files = (items.get(p.itemId)?.changes ?? []).map((c) => ({ path: c.path, action: ACTION[c.kind?.type] ?? 'modify', bytes: Buffer.byteLength(c.diff ?? ''), diff: c.diff ?? '' }))
      if (!files.length || files.some((f) => f.diff.length > 20000) || !intact(files, known)) {
        say('error', '已自动拒绝一次沙箱外写入：改动内容无法完整显示')
        return reply({ decision: 'decline' })
      }
      return reply({ decision: (await approve({ kind: 'escalate', files, reason: hide(String(p.reason ?? '')).slice(0, 1000) }, p.itemId)) && intact(files, known) ? 'accept' : 'decline' })
    }
    // 其余请求一律不放行：MCP 表单、额外权限、旧版审批、交互提问。
    say('session', 'Codex 请求了 Corvix 不支持的操作，已拒绝 · ' + m.method)
    if (m.method === 'mcpServer/elicitation/request') return reply({ action: 'decline', content: null, _meta: null })
    if (m.method === 'execCommandApproval' || m.method === 'applyPatchApproval') return reply({ decision: { denied: { rejection: 'Corvix 不支持这种审批' } } })
    send({ id: m.id, error: { code: -32601, message: 'Corvix 不支持 ' + m.method } })
  }

  function onNotice(m) {
    const p = m.params ?? {}
    if (m.method === 'thread/tokenUsage/updated') {
      if (p.threadId !== threadId) return
      const { total, last } = p.tokenUsage
      // 接续会话时会收到一次历史累计，是之前几轮的，不算进这一轮，只当起点。它可能在这一轮开始之后才到。
      if (!turnId || p.turnId !== turnId) {
        if (!usage.now && (!usage.from || COUNTED.every((k) => !(total[k] < usage.from[k])))) usage.from = total
        seen.push(total)
      } else {
        if (!usage.from) {
          // 接续的会话没先告诉我们历史累计：只能倒推，前面有没有漏掉的请求不知道。
          usage.from = minus(total, last)
          if (COUNTED.some((k) => usage.from[k])) spent.doubt()
        }
        tally(total, last)
      }
      return
    }
    if (!mine(p)) return
    if (m.method === 'item/agentMessage/delta') {
      const w = writing.get(p.itemId) ?? { id: randomUUID(), text: '' }
      writing.set(p.itemId, w)
      w.text += String(p.delta ?? '')
      if (Date.now() - shownAt < 120) return
      shownAt = Date.now()
      return print({ live: { id: w.id, text: hide(holdBack(w.text, known)).slice(-20000), thinking: false } })
    }
    if (m.method === 'model/rerouted' && p.toModel) since.add((actual = String(p.toModel)))
    if (m.method === 'item/started') {
      items.set(p.item.id, p.item)
      if (p.item.type === 'commandExecution') say('command', '执行命令 · ' + plain(p.item.command))
      else if (p.item.type === 'fileChange') say('command', '修改文件')
      else if (p.item.type === 'reasoning') say('command', '思考中')
    }
    if (m.method === 'item/completed') {
      items.delete(p.item.id)
      withdraw(p.item.id)
      complete(p.item)
    }
    if (m.method === 'error') {
      lastError = String(p.error?.message ?? '')
      if (p.willRetry) say('command', 'Codex 正在重试 · ' + lastError)
    }
    if (m.method === 'turn/completed') {
      over = true
      withdraw()
      print({ settled: true })
      finishTurn(p.turn)
    }
  }
  function complete(i, status = i.status) {
    if (i.type === 'agentMessage') {
      if (i.text?.trim()) row('assistant', { role: 'assistant', content: hide(i.text) }, writing.get(i.id)?.id)
      writing.delete(i.id)
    }
    else if (i.type === 'commandExecution') {
      row('step', { name: 'command', title: hide(plain(i.command)).slice(0, 2000), status, exit: i.exitCode ?? null, text: hide(String(i.aggregatedOutput ?? '')).slice(-8000) })
      if (access === 'write') print({ checkpoint: true })
    } else if (i.type === 'fileChange') {
      const files = (i.changes ?? []).map((c) => ({ path: hide(path.relative(workspace, path.resolve(workspace, c.path))), action: ACTION[c.kind?.type] ?? 'modify' }))
      row('step', { name: 'file', title: files.map((f) => f.path).join('、').slice(0, 1000), status, files: files.slice(0, 50), text: hide((i.changes ?? []).map((c) => c.path + '\n' + c.diff).join('\n')).slice(0, 8000) })
      print({ checkpoint: true })
    } else if (i.type === 'mcpToolCall') row('step', { name: 'other', title: 'MCP · ' + i.server + ' / ' + i.tool, status, text: '' })
    else if (i.type === 'webSearch') row('step', { name: 'other', title: hide('搜索网页 · ' + (i.query ?? '')).slice(0, 300), status: 'completed', text: '' })
    else if (i.type === 'contextCompaction') say('session', '对话较长，Codex 已压缩较早的内容')
  }

  // ---- 这一轮 ----
  const input = (s) => [{ type: 'text', text: s, text_elements: [] }]
  const write = access === 'write'
  const common = { cwd: workspace, sandbox: write ? 'workspace-write' : 'read-only', approvalPolicy: write ? 'on-request' : 'never', approvalsReviewer: 'user', developerInstructions: instructions, ...(model ? { model } : {}) }
  // 管理策略可能改写我们的要求。审批人不是用户，或返回的范围比要求的宽（联网、工作树以外可写），就不发消息。
  // 按真实目录判断归属：含上级目录段、经符号链接指到外面、或解析不了的，都不算在工作树内。
  const inside = (p) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) return false
    try {
      const real = fs.realpathSync.native(p)
      return real === workspace || real.startsWith(workspace + path.sep)
    } catch {
      return false
    }
  }
  const check = (o) => {
    actual = String(o.model ?? '')
    since = new Set([actual])
    if (o.approvalsReviewer !== 'user') throw Error('Codex 没有接受“由用户审批”，已停止，没有发送消息')
    const box = o.sandbox ?? {}
    const ok = box.networkAccess === false && (box.type === 'readOnly' || (write && box.type === 'workspaceWrite' && Array.isArray(box.writableRoots) && box.writableRoots.every(inside)))
    if (!ok) throw Error('Codex 返回的沙箱与要求不符（' + [box.type, box.networkAccess === false ? '' : '可联网或未说明', ...(box.writableRoots ?? []).filter((p) => !inside(p))].filter(Boolean).join('，') + '），已停止，没有发送消息')
  }
  // 某一轮有没有存进会话。查不了时返回 null，由调用方按“无法核实”处理。
  const persisted = async (id) => {
    if (!id) return null
    try {
      const l = await ask('thread/turns/list', { threadId, limit: 50 })
      if (!Array.isArray(l.data)) return null
      const t = l.data.find((x) => x.id === id)
      if (t) return (t.items ?? []).some((i) => i.type === 'userMessage')
      return l.nextCursor ? null : false
    } catch (e) {
      if (gone || stopping) throw e
      return null
    }
  }
  let result = null
  let failure = ''
  try {
    await ask('initialize', { clientInfo: { name: 'corvix', title: 'Corvix', version: '0.1' }, capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: QUIET } })
    send({ method: 'initialized' })
    let opened = null
    let message = null
    let reason = ''
    if (thread) {
      try {
        // 接上的必须就是原来那个会话，返回别的编号时不向它发任何消息。
        opened = await ask('thread/resume', { threadId: thread, excludeTurns: true, ...common }, (r) => (threadId = r.thread?.id === thread ? thread : ''))
      } catch (e) {
        if (gone || stopping) throw e
        reason = '原来的 Codex 会话接不上了 · ' + e.message
      }
      if (opened) {
        if (!threadId) throw Error('Codex 返回了另一个会话，已停止，没有发送消息')
        check(opened)
        // 上一轮中途断开，不知道那条消息有没有存进会话：按轮次编号查一下，只补确实缺的。
        const had = unsure ? await persisted(unsure.turn) : false
        if (unsure && had === null) {
          opened = null
          reason = '没法确认上一条消息有没有存进原来的 Codex 会话'
        } else {
          let left = rows
          if (had) {
            print({ seen: true })
            left = rows.filter((r) => r.seq > unsure.seq && !(r.kind === 'assistant' && r.op === unsure.op))
          } else if (unsure) say('session', '上一条消息没有存进 Codex 会话，这次一起补上。中途断开时插过的话也可能会再带一次')
          message = conversationText(left.filter((r) => !(r.kind === 'assistant' && r.op === echo)), !!unsure)
        }
      }
    }
    if (!opened) {
      if (reason) say('session', reason + '。已新开会话，并带上之前的对话')
      threadId = ''
      // 新会话从零开始，漏掉第一条通知也能算对。
      usage.from = Object.fromEntries(COUNTED.map((k) => [k, 0]))
      usage.now = null
      seen.length = 0
      opened = await ask('thread/start', common, (r) => (threadId = r.thread?.id ?? ''))
      if (!threadId) throw Error('Codex 没有返回会话编号，没有发送消息')
      check(opened)
      message = conversationText(all, !!unsure)
    }
    say('session', 'Codex 会话 ' + threadId, { sessionId: threadId })
    if (stopping) throw Error('已停止，没有发送消息')
    starting = true
    await ask(
      'turn/start',
      {
        threadId,
        input: input(message),
        cwd: workspace,
        approvalPolicy: common.approvalPolicy,
        approvalsReviewer: 'user',
        sandboxPolicy: write ? { type: 'workspaceWrite', writableRoots: [workspace], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } : { type: 'readOnly', networkAccess: false },
        ...(model ? { model } : {}),
      },
      (r) => {
        turnId = r.turn.id
        print({ delivered: true, turnId })
        for (const m of held.splice(0)) receive(m)
      },
    )
    if (stopping) ask('turn/interrupt', { threadId, turnId }).catch(() => {})
    for (const u of early.splice(0)) steer(u)
    result = await Promise.race([finished, closed.then((x) => Promise.reject(Error(x.error)))])
    if (result.status === 'failed') failure = String(result.error?.message || lastError || '原因未知')
  } catch (e) {
    failure = e.message
  }
  // 中断时还没做完的步骤，没有完成通知，补记为“已中断”。
  for (const i of items.values()) if (['commandExecution', 'fileChange'].includes(i.type)) complete(i, 'interrupted')
  if (usage.now) say('usage', '本轮用量', { usage: spent.total() })
  if (failure && !stopping) say('error', 'Codex 本轮失败 · ' + failure)
  // 关闭输入，Codex 会自行退出；3 秒内没退出再发停止信号。
  if (!gone) child.stdin.end()
  const slow = setTimeout(() => child.kill('SIGTERM'), 3000)
  await closed
  clearTimeout(slow)
  const code = stopping ? null : failure ? 1 : 0
  process.exitCode = stopping ? 143 : code
  process.stdout.write(JSON.stringify({ done: { code, signal: stopping ? 'SIGTERM' : null, sessionId: threadId, stopped: stopping, failed: !!failure, reason: hide(failure) } }) + '\n', () => process.exit())
}

const ACTION = { add: 'create', delete: 'delete', update: 'modify' }
const minus = (a, b) => Object.fromEntries(Object.keys(a).map((k) => [k, a[k] - (b?.[k] ?? 0)]))
// Codex 用登录 shell 包了一层，界面上只显示里面的命令。解不开的原样显示。
function plain(command) {
  const s = String(command ?? '')
  const m = /^\/bin\/(?:zsh|bash|sh) -lc (?:'([^']*)'|"((?:[^"\\]|\\.)*)")$/s.exec(s)
  if (!m) return s
  return m[1] ?? m[2].replace(/\\(["\\$`])/g, '$1')
}
