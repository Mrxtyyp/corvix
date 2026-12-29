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
async function run({ bin, fingerprint, env, model, text }, hooks = {}) {
  if (!fingerprint || identity(bin) !== fingerprint) throw new AcpError('工具已更换，请重新连接 Antigravity')
  const parent = windows ? (env.TEMP || path.join(env.HOME, 'AppData','Local','Temp')) : '/private/tmp'
  const cwd = fs.mkdtempSync(path.join(parent, 'corvix-acp-'))
  let client, child, closed
  try {
    const args = ['acp', '--sandbox', '--include-default-customizations=false', '--disable-telemetry']
    child = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ['pipe','pipe','ignore'] })
    closed = new Promise(resolve => child.once('close', resolve))
    client = connect(child, hooks)
    hooks.started?.(child.pid, client.cancel)
    const catalog = await client.open(cwd)
    if (!model) return catalog.ids
    return await client.prompt(model, catalog, text, hooks.submitted)
  } finally {
    if (client) {
      await client.close()
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
      await closed
      clearTimeout(timer)
    }
    // 不处理父目录，清理失败不改变模型调用的已知结果。
    try { fs.rmSync(cwd, { recursive: true, force: true }) } catch { hooks.cleanupFailed?.() }
  }
}

module.exports = { locate, identity, environment, run }
