// 本机工具发现。ACP 工具只探测版本，连接和模型读取由用户显式触发。
// 只读检测：运行 --version 和登录状态命令，不发起任何会话。环境沿用 codex.env（用户真实 HOME 和 PATH）。
const { spawnSync, execFile } = require('node:child_process')
const codex = require('./codex.cjs')

const terminal = require('./terminal-chat.cjs')
const NAMES = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity', dsh: 'DeepSeek Harness' }

function locateClaude(env, explicit) {
  return terminal.locate(env, explicit, 'claude')
}

function detectClaude(env, explicit) {
  const bin = locateClaude(env, explicit)
  if (!bin) return { tool: 'claude', status: 'missing', at: Date.now() }
  const run = (args) =>
    spawnSync(bin, args, { windowsHide:true, encoding: 'utf8', timeout: 15000, env: codex.env(env), stdio: ['ignore', 'pipe', 'pipe'] })
  const v = run(['--version'])
  if (v.status !== 0) return { tool: 'claude', status: 'missing', path: bin, reason: '无法运行', at: Date.now() }
  const version = 'claude ' + v.stdout.trim().split('\n')[0].slice(0, 60)
  // 只读取 loggedIn 一个字段，其余（账号信息）不保留。
  let loggedIn = false
  try {
    loggedIn = JSON.parse(run(['auth', 'status', '--json']).stdout).loggedIn === true
  } catch {}
  return { tool: 'claude', status: loggedIn ? 'runnable' : 'login-unknown', path: bin, version, at: Date.now() }
}

// tool：codex | claude；explicit：设置里手动选的路径（可选）。
function detect(tool, env = process.env, explicit) {
  if (tool === 'claude') return detectClaude(env, explicit)
  if (tool !== 'codex') return { tool, status: 'missing', at: Date.now() }
  const r = codex.detect(explicit ? { ...env, CORVIX_CODEX_PATH: explicit } : env)
  return { tool: 'codex', ...r }
}

// 列表检测不阻塞调度器，防止一个慢工具拖住其他任务的停止和审批。只检测已启用的目录项。
async function inspect(c, env) {
  const claude = c.tool === 'claude'
  const bin = terminal.isText(c.tool) ? terminal.locate(env, c.path, c.tool) : codex.locate(c.path ? { ...env, CORVIX_CODEX_PATH: c.path } : env)
  const result = { tool: c.tool, status: 'missing', at: Date.now() }
  if (!bin) return result
  const run = args => new Promise(resolve => {
    let invocation
    try {
      invocation = terminal.launch(bin, c.tool, c.tool === 'codex' ? codex.env(env) : terminal.environment(env), args)
    } catch {
      // 仅当前工具的安装目录损坏，其余工具仍可完成探测。
      return resolve(null)
    }
    const child = execFile(invocation.file || bin, invocation.args, { windowsHide: true, env: invocation.env, timeout: 10000,
      killSignal: 'SIGKILL', maxBuffer: 65536 }, (error, stdout) => resolve(error ? null : stdout))
    child.stdin?.end()
  })
  result.path = bin
  const v = await run(['--version'])
  if (v === null) return { ...result, reason: '无法运行' }
  result.version = (claude ? 'claude ' : '') + v.trim().split('\n')[0].slice(0, claude ? 60 : 80)
  // 不在刷新列表时登录、联网取模型或建立会话。
  if (c.tool === 'dsh' && !/^\d+\.\d+\.\d+[-.\w]*$/.test(result.version)) return { ...result, reason: '无法运行' }
  if (c.tool === 'agy' || c.tool === 'dsh') return { ...result, status: 'login-unknown' }
  const reply = await run(claude ? ['auth', 'status', '--json'] : ['login', 'status'])
  let ok = reply !== null
  if (claude && ok) {
    try { ok = JSON.parse(reply)?.loggedIn === true } catch { ok = false }
  }
  return { ...result, status: ok ? 'runnable' : 'login-unknown' }
}

// 版本比较：从 “claude 2.1.351 (Claude Code)” 这类文字里取 x.y.z。取不到按不满足处理。
function versionAtLeast(text, min) {
  const m = String(text ?? '').match(/(\d+)\.(\d+)\.(\d+)/)
  if (!m) return false
  const a = m.slice(1).map(Number)
  const b = min.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}
// Claude Code 执行者用到的 --permission-prompts 需要 2.1.259 及以上（官方 CLI 参考）。
const CLAUDE_MIN = '2.1.259'

module.exports = { NAMES, CLAUDE_MIN, detect, inspect, locateClaude, versionAtLeast }
