// 由调度器以独立进程组启动。只做三件事：启动执行者 CLI（Codex 或 Claude Code）、逐行转发并留存输出、把停止信号转给它。
// 命令行里带操作编号，调度器停止前靠它核对进程身份。
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { spawn } = require('node:child_process')
const { normalize, execArgs } = require('./codex.cjs')
const claude = require('./claude.cjs')
const { scrubber, scrubLine } = require('./redact.cjs')

const [op, role] = process.argv.slice(2)
const print = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
process.stdout.on('error', () => {})

main().catch((e) => {
  print({ error: e.message })
  process.exitCode = 2
})

async function main() {
  if (role !== 'worker' || !/^[a-f0-9-]{36}$/.test(op ?? '')) throw Error('启动参数无效')
  let input = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) input += chunk
  const { workspace, prompt, bin, runDir, env, secrets = [], tool = 'codex', model = '' } = JSON.parse(input)
  if (!['codex', 'claude'].includes(tool)) throw Error('不支持的执行者')
  // 已知密钥只留在本进程内存里用于遮蔽，不进入 Codex 的环境变量。
  // 原始日志逐行解码后遮蔽再编码，事件、错误输出和最后一条消息写出前都先遮蔽（字面和转义形式都查）。
  const hide = scrubber(secrets)
  if (fs.realpathSync.native(process.cwd()) !== workspace) throw Error('工作目录与任务工作树不符')
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 })
  const raw = fs.openSync(path.join(runDir, 'stdout.jsonl'), 'a', 0o600)
  const errors = fs.openSync(path.join(runDir, 'stderr.log'), 'a', 0o600)

  const argv = tool === 'claude' ? claude.args({ model }) : execArgs({ workspace, model })
  const child = spawn(bin, argv, {
    windowsHide: true,
    cwd: workspace,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stopping = false
  let sessionId = ''
  let closed = false
  // 最后一条消息取自已遮蔽的事件流：优先最终回答，没有就用最后一条消息。
  let lastMessage = ''
  let lastFinal = false
  child.on('error', (e) => {
    print({ event: { type: 'error', text: '无法启动 Codex · ' + (e.code || e.message) } })
    // 启动失败时不一定还有 close 事件，补一条结束回执，避免调度器一直等。
    setTimeout(() => {
      if (closed) return
      closed = true
      print({ done: { code: null, signal: null, sessionId, lastMessage, stopped: stopping, failed: true } })
      process.exitCode = 127
    }, 1000).unref()
  })
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  if (child.pid) print({ started: child.pid })

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const safe = scrubLine(line, hide)
    fs.writeSync(raw, safe + '\n')
    const events = tool === 'claude' ? claude.normalize(safe) : [normalize(safe)]
    for (const event of events) {
      if (!event) continue
      if (event.text) event.text = hide(event.text)
      if (event.type === 'message' && (event.final || !lastFinal)) {
        lastMessage = event.text.slice(0, 4000)
        lastFinal = !!event.final
      }
      if (event.sessionId) sessionId = event.sessionId
      print({ event })
    }
  })
  readline.createInterface({ input: child.stderr }).on('line', (line) => fs.writeSync(errors, hide(line) + '\n'))

  // 先只停 Codex 本身。8 秒后它若还没退出，再向本进程组发一次 SIGTERM。不发 SIGKILL：结果交给调度器核实。
  process.on('SIGTERM', () => {
    if (stopping) return
    stopping = true
    print({ event: { type: 'stop', text: '已把停止信号转给 Codex' } })
    try {
      if (child.pid) process.kill(child.pid, 'SIGTERM')
    } catch {}
    setTimeout(() => {
      try {
        process.kill(-process.pid, 'SIGTERM')
      } catch {}
    }, 8000).unref()
  })

  child.on('close', (code, signal) => {
    if (closed) return
    closed = true
    print({ done: { code, signal, sessionId, lastMessage, stopped: stopping } })
    // 退出码如实反映 Codex 的结果：被信号终止记 143，自己退出就用它的退出码。
    process.exitCode = code ?? (signal ? 143 : 1)
  })
}
