// 本机编程 CLI 的查找与检测：Codex、Claude Code。
// 只读检测：运行 --version 和登录状态命令，不发起任何会话。环境沿用 codex.env（用户真实 HOME 和 PATH）。
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const codex = require('./codex.cjs')

const NAMES = { codex: 'Codex', claude: 'Claude Code' }

function executable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

function locateClaude(env, explicit) {
  const own = explicit || env.CORVIX_CLAUDE_PATH
  if (own) return path.isAbsolute(own) && executable(own) ? own : null
  const dirs = (env.CORVIX_USER_PATH || '').split(':').filter((d) => path.isAbsolute(d))
  return dirs.map((d) => path.join(d, 'claude')).find(executable) ?? null
}

function detectClaude(env, explicit) {
  const bin = locateClaude(env, explicit)
  if (!bin) return { tool: 'claude', status: 'missing', at: Date.now() }
  const run = (args) =>
    spawnSync(bin, args, { encoding: 'utf8', timeout: 15000, env: codex.env(env), stdio: ['ignore', 'pipe', 'pipe'] })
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
  const r = codex.detect(explicit ? { ...env, CORVIX_CODEX_PATH: explicit } : env)
  return { tool: 'codex', ...r }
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

module.exports = { NAMES, CLAUDE_MIN, detect, locateClaude, versionAtLeast }
