// 测试用 Codex app-server 替身。消息格式照 2026-12-22 用 codex-cli 0.179.0 真实录制的写，只实现 Corvix 用到的部分。
// 会话存在记录文件旁边，跨进程保留，用来验证“重启后接着聊”。行为由消息内容决定：
//   记住X / 是什么   会话记忆        写 文件 内容    改工作树（只读沙箱下被拒）
//   越界            申请沙箱外执行    慢             开始一条慢命令，等插话或中断
//   失败            这一轮失败        表单           发出 Corvix 不支持的请求
// FAKE_CODEX_APP = reviewer（审批人被改写）| wide（沙箱被放宽）| lost（会话接不上）| crash（开始一轮后退出）
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { randomUUID } from 'node:crypto'

export function serve(record) {
  const mode = process.env.FAKE_CODEX_APP || ''
  const file = path.join(path.dirname(process.env.FAKE_CODEX_RECORD), 'threads.json')
  const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {})
  const store = (t) => fs.writeFileSync(file, JSON.stringify({ ...load(), [t.id]: t }))
  const out = (m) => process.stdout.write(JSON.stringify(m) + '\n')
  const waiting = new Map()
  let thread, turn
  const ask = (method, params) =>
    new Promise((ok) => {
      const id = 'srv-' + randomUUID().slice(0, 6)
      waiting.set(id, ok)
      out({ id, method, params: { threadId: thread.id, turnId: turn.id, ...params } })
    })
  const item = (type, extra) => ({ id: 'item-' + randomUUID().slice(0, 8), type, ...extra })
  const started = (i) => out({ method: 'item/started', params: { threadId: thread.id, turnId: turn.id, item: i } })
  const completed = (i) => out({ method: 'item/completed', params: { threadId: thread.id, turnId: turn.id, item: i } })
  const say = (text, phase = 'final_answer') => completed(item('agentMessage', { text, phase }))
  const usage = () => {
    const last = { totalTokens: 110, inputTokens: 100, cachedInputTokens: 60, cacheWriteInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 2 }
    thread.total = Object.fromEntries(Object.entries(last).map(([k, v]) => [k, (thread.total?.[k] ?? 0) + v]))
    out({ method: 'thread/tokenUsage/updated', params: { threadId: thread.id, turnId: turn.id, tokenUsage: { total: thread.total, last, modelContextWindow: 1000 } } })
  }
  const end = (status, error = null) => {
    store(thread)
    out({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: turn.id, status, error, items: [] } } })
    turn = null
  }
  const command = async (cmd, run, status = 'completed') => {
    const i = item('commandExecution', { command: "/bin/zsh -lc '" + cmd + "'", cwd: process.cwd(), status: 'inProgress', aggregatedOutput: null, exitCode: null })
    started(i)
    const r = await run(i)
    if (r) completed({ ...i, status, exitCode: 0, ...r })
  }
  async function run(p) {
    const text = p.input.map((x) => x.text).join('\n')
    const line = text.split('用户现在说：').at(-1)
    thread.seen = [...(thread.seen ?? []), text]
    const write = p.sandboxPolicy.type === 'workspaceWrite'
    if (mode === 'crash') process.exit(9)
    const hit = /记住(\S+)/.exec(line)
    if (hit) thread.memory = hit[1]
    usage()
    if (/失败/.test(line)) {
      out({ method: 'error', params: { threadId: thread.id, turnId: turn.id, willRetry: true, error: { message: '连接断开' } } })
      return end('failed', { message: '额度用完了' })
    }
    const w = /写 (\S+) (\S+)/.exec(line)
    if (w) {
      if (!write) await command('echo ' + w[2] + ' > ' + w[1], () => ({ status: 'failed', exitCode: 1, aggregatedOutput: 'Command denied by sandbox' }))
      else {
        const i = item('fileChange', { status: 'inProgress', changes: [{ path: path.join(process.cwd(), w[1]), kind: { type: 'add' }, diff: w[2] + '\n' }] })
        started(i)
        fs.writeFileSync(path.join(process.cwd(), w[1]), w[2] + '\n')
        completed({ ...i, status: 'completed' })
      }
    }
    if (/越界/.test(line)) {
      const target = path.join(path.dirname(process.env.FAKE_CODEX_RECORD), 'outside.txt')
      await command('touch ' + target, async (i) => {
        const r = await ask('item/commandExecution/requestApproval', { itemId: i.id, kind: 'command', command: i.command, cwd: i.cwd, reason: '在工作区之外', startedAtMs: 0, environmentId: null })
        if (r.decision !== 'accept') return { status: 'declined', exitCode: null }
        fs.writeFileSync(target, '')
        return { aggregatedOutput: '' }
      })
    }
    if (/表单/.test(line)) {
      const a = await ask('mcpServer/elicitation/request', { message: 'x' })
      const b = await ask('item/permissions/requestApproval', { permissions: {} })
      thread.refused = [a.action, b === undefined ? 'error' : b]
    }
    if (/慢/.test(line)) {
      say('我先跑一条慢命令', 'commentary')
      await command('sleep 60', () => new Promise(() => {}))
    }
    say(/是什么/.test(line) ? '你让我记住的是 ' + (thread.memory ?? '（没有）') : '好了')
    end('completed')
  }
  readline.createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l)
    const ok = (result) => out({ id: m.id, result })
    if (m.id != null && !m.method) return waiting.get(m.id)?.(m.result)
    if (m.method) record({ rpc: m.method, params: m.params })
    const opened = (p) => ({
      thread: { id: thread.id },
      model: 'fake',
      cwd: p.cwd,
      approvalPolicy: p.approvalPolicy,
      approvalsReviewer: mode === 'reviewer' ? 'auto_review' : p.approvalsReviewer,
      sandbox: { type: mode === 'wide' ? 'dangerFullAccess' : p.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite', networkAccess: false },
    })
    if (m.method === 'initialize') return ok({ userAgent: 'fake' })
    if (m.method === 'thread/start') {
      thread = { id: 'thread-' + randomUUID() }
      store(thread)
      return ok(opened(m.params))
    }
    if (m.method === 'thread/resume') {
      thread = load()[m.params.threadId]
      if (!thread || mode === 'lost') return out({ id: m.id, error: { code: -32600, message: 'no rollout found' } })
      ok(opened(m.params))
      if (thread.total) out({ method: 'thread/tokenUsage/updated', params: { threadId: thread.id, turnId: 'old', tokenUsage: { total: thread.total, last: thread.total, modelContextWindow: 1000 } } })
      return
    }
    if (m.method === 'turn/start') {
      turn = { id: 'turn-' + randomUUID() }
      ok({ turn: { id: turn.id, status: 'inProgress', items: [], error: null } })
      return void run(m.params)
    }
    if (m.method === 'turn/steer') {
      if (!turn || m.params.expectedTurnId !== turn.id) return out({ id: m.id, error: { code: -32600, message: 'no active turn' } })
      ok({ turnId: turn.id })
      thread.seen.push(m.params.input[0].text)
      if (/不用等/.test(m.params.input[0].text)) {
        say('那就不等了')
        end('completed')
      }
      return
    }
    if (m.method === 'turn/interrupt') {
      ok({})
      if (turn) end('interrupted')
    }
  })
  process.stdin.on('end', () => process.exit(0))
}
