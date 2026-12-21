// 由调度器以独立进程组启动。只做三件事：启动 Codex、逐行转发并留存输出、把停止信号转给 Codex。
// 命令行里带操作编号，调度器停止前靠它核对进程身份。
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { spawn } = require('node:child_process')
const { normalize, execArgs } = require('./codex.cjs')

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
  const { workspace, prompt, bin, runDir, env, secrets = [] } = JSON.parse(input)
  // 已知密钥只留在本进程内存里用于遮蔽，不进入 Codex 的环境变量。原始日志、事件和最后一条消息写出前都先遮蔽。
  const hide = (text) => secrets.reduce((s, k) => (k ? s.replaceAll(k, '***') : s), String(text ?? ''))
  if (fs.realpathSync.native(process.cwd()) !== workspace) throw Error('工作目录与任务工作树不符')
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 })
  const last = path.join(runDir, 'last.txt')
  const raw = fs.openSync(path.join(runDir, 'stdout.jsonl'), 'a', 0o600)
  const errors = fs.openSync(path.join(runDir, 'stderr.log'), 'a', 0o600)

  const child = spawn(bin, execArgs({ workspace, last }), {
    cwd: workspace,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stopping = false
  let sessionId = ''
  let closed = false
  child.on('error', (e) => {
    print({ event: { type: 'error', text: '无法启动 Codex · ' + (e.code || e.message) } })
    // 启动失败时不一定还有 close 事件，补一条结束回执，避免调度器一直等。
    setTimeout(() => {
      if (closed) return
      closed = true
      print({ done: { code: null, signal: null, sessionId, lastMessage: '', stopped: stopping, failed: true } })
      process.exitCode = 127
    }, 1000).unref()
  })
  child.stdin.on('error', () => {})
  child.stdin.end(prompt)
  if (child.pid) print({ started: child.pid })

  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    fs.writeSync(raw, hide(line) + '\n')
    // 先遮蔽原文，再解析；解析会解码 JSON 转义，所以解码后的文本再遮蔽一次。
    const event = normalize(hide(line))
    if (event?.text) event.text = hide(event.text)
    if (event?.sessionId) sessionId = event.sessionId
    if (event) print({ event })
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
    let lastMessage = ''
    try {
      const full = fs.readFileSync(last, 'utf8')
      // Codex 自己写的最后一条消息文件，也改写为遮蔽后的内容。
      if (secrets.length && hide(full) !== full) fs.writeFileSync(last, hide(full))
      lastMessage = hide(full).slice(0, 4000)
    } catch {}
    print({ done: { code, signal, sessionId, lastMessage, stopped: stopping } })
    // 退出码如实反映 Codex 的结果：被信号终止记 143，自己退出就用它的退出码。
    process.exitCode = code ?? (signal ? 143 : 1)
  })
}
