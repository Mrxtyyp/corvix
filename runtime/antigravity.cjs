// Antigravity 首版只支持项目中的文本讨论。ACP 和工具进程都以临时空目录为工作区。
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { windows, findTool, executable } = require('./platform.cjs')
const codex = require('./codex.cjs')
const { connect, AcpError } = require('./acp.cjs')

function locate(env, explicit) {
  if (explicit) return path.isAbsolute(explicit) && executable(explicit) ? explicit : null
  const home = env.CORVIX_USER_HOME
  const local = home && path.join(home, '.local', 'bin', windows ? 'agy.exe' : 'agy')
  return findTool('agy', env.CORVIX_USER_PATH) || (local && executable(local) ? local : null)
}

// 绑定实际程序而非仅绑定配置栏。自动路径变化、链接改向、更新二进制均须重新连接。
function identity(file) {
  try {
    const real = fs.realpathSync.native(file)
    const s = fs.statSync(real, { bigint: true })
    if (!executable(real)) return
    return createHash('sha256').update([file, real, s.dev, s.ino, s.size, s.mtimeNs].join('\0')).digest('hex')
  } catch { return }
}

function environment(source) {
  const env = codex.env(source)
  delete env.CODEX_HOME
  return env
}
// 不能无限等 close。外层包装器先退出时，下层进程仍可能占住管道。
async function dispose(child, closed, client, interrupted) {
  const wait = async ms => {
    let timer
    try {
      return await Promise.race([closed, new Promise(resolve => { timer = setTimeout(() => resolve(false), ms) })])
    } finally { clearTimeout(timer) }
  }
  const groupAlive = () => {
    if (!child.pid || windows) return false
    try { process.kill(-child.pid, 0); return true } catch (e) { return e.code !== 'ESRCH' }
  }
  // 只向本次 detached 创建的组或持有的 Job 句柄发信号，不使用持久化的旧 PID。
  const terminate = signal => {
    if (windows) child.kill(signal)
    else if (child.pid) {
      try { process.kill(-child.pid, signal) } catch (e) { if (e.code !== 'ESRCH') throw e }
    }
  }
  await client.close()
  if (!interrupted && await wait(750) && !groupAlive()) return
  terminate('SIGTERM')
  if (!await wait(450) || groupAlive()) terminate('SIGKILL')
  if (!await wait(1000)) {
    child.stdout.destroy()
    child.stdin.destroy()
    child.unref()
    throw new AcpError('无法确认 ACP 进程退出，请核实')
  }
  for (let i = 0; i < 20 && groupAlive(); i++) await new Promise(resolve => setTimeout(resolve, 40))
  if (groupAlive()) throw new AcpError('仍有 ACP 子进程，请核实')
}

async function run({ bin, fingerprint, env, model, text }, hooks = {}) {
  if (!fingerprint || identity(bin) !== fingerprint) throw new AcpError('工具已更换，请重新连接 Antigravity')
  const parent = windows ? (env.TEMP || path.join(env.HOME, 'AppData','Local','Temp')) : '/private/tmp'
  const cwd = fs.mkdtempSync(path.join(parent, 'corvix-acp-'))
  let client, child, closed, finished = false
  try {
    const args = ['acp', '--sandbox', '--include-default-customizations=false', '--disable-telemetry']
    const start = windows ? require('./windows-host.cjs').run : spawn
    child = start(bin, args, { cwd, env, detached: !windows, windowsHide: true, stdio: ['pipe','pipe','ignore'] })
    closed = new Promise(resolve => child.once('close', () => resolve(true)))
    client = connect(child, hooks)
    hooks.started?.(child.pid, client.cancel)
    const catalog = await client.open(cwd)
    const result = model ? await client.prompt(model, catalog, text, hooks.submitted) : catalog.ids
    finished = true
    return result
  } finally {
    try {
      if (client) await dispose(child, closed, client, !finished)
    } finally {
      // 不处理父目录，清理失败不改变模型调用的已知结果。
      try { fs.rmSync(cwd, { recursive: true, force: true }) } catch { hooks.cleanupFailed?.() }
    }
  }
}

module.exports = { locate, identity, environment, run }
