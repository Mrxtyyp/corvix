// 每轮独立进程。任何收尾路径都不自行重试，不向 IPC 透传原始协议帧或服务端错误。
const { randomUUID } = require('node:crypto')
const readline = require('node:readline')
const { scrubber } = require('./redact.cjs')
const { holdBack } = require('./stream.cjs')
const { errorMessage } = require('./acp.cjs')
const terminal = require('./terminal-chat.cjs')

const output = obj => process.stdout.write(JSON.stringify(obj) + '\n')
const lines = readline.createInterface({ input: process.stdin })
let cancel, stopped = false, submitted = false, started = false
let secrets = []
const stop = () => { stopped = true; cancel?.() }
process.on('SIGTERM', stop)
process.stdout.on('error', stop)
lines.once('close', () => {
  stop()
  if (!started) finish(1)
})

async function execute(cfg) {
  const id = randomUUID()
  let denied = false, tool = false, last = 0
  const hide = text => scrubber(secrets)(text)
  secrets = cfg.secrets
  if (process.argv[3] !== 'worker' || (!cfg.model && cfg.tool !== 'claude') || !cfg.text) throw Error('invalid input')
  const reply = await terminal.run(cfg, {
    started(pid, interrupt) {
      cancel = interrupt
      if (pid) output({ started: pid, ...(process.platform === 'win32' ? {} : { group: pid }) })
      if (stopped) interrupt()
    },
    submitted() {
      submitted = true
      output({ delivered: true, turnId: id })
    },
    onText(text) {
      if (Date.now() - last < 65) return
      last = Date.now()
      output({ live: { id, text: hide(holdBack(text, secrets)).slice(-20000), thinking: false } })
    },
    onTool() {
      if (!tool) output({ event: { type: 'command', text: '正在处理工具事件' } })
      tool = true
    },
    onDenied() {
      if (!denied) output({ event: { type: 'notice', text: '仅文字对话，已拒绝工具权限请求。' } })
      denied = true
    },
    cleanupFailed() { output({ event: { type: 'notice', text: '工具临时目录未能清理。' } }) },
  })
  if (!reply.cancelled) output({ turn: { id, kind: 'assistant', body: { role: 'assistant', content: hide(reply.text) } } })
  output({ settled: true })
  finish(reply.cancelled ? 143 : 0)
}

function finish(code) {
  process.exitCode = code
  process.stdout.write(JSON.stringify({ done: { code, stopped, failed: !!code, submitted } }) + '\n', () => process.exit(code))
}
lines.on('line', line => {
  let input
  try { input = JSON.parse(line) } catch { return stop() }
  if (started) {
    if (input.stop) stop()
    if (Array.isArray(input.secrets)) secrets.push(...input.secrets)
    return
  }
  started = true
  execute(input).catch(error => {
    output({ error: errorMessage(error) + (submitted ? '。请先核实用量，不会自动重发。' : '。未发送消息。') })
    finish(1)
  })
})
