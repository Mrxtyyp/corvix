// 设置：开发执行者和独立复核者各自的接入方式，以及模型服务配置。
// 只保存非敏感字段（settings.json，0600）。API Key 只在钥匙串里，这里只记“绑定在哪个条目、绑定时的主机”。
// 每次输入新密钥都用一个新条目（keyRef），配置写盘成功后才切换并删除旧条目；读取时主机对不上就不给密钥。
// 设置里选的复核者优先；没选时才用启动命令里的环境变量 CORVIX_REVIEW_*。
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')

const FILE = 'settings.json'
const TOOLS = ['codex', 'claude']
const DEFAULTS = { version: 1, executor: { kind: 'cli', tool: 'codex' }, reviewer: null, profiles: [], trash: [] }

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const hostOf = (u) => {
  try {
    return new URL(String(u)).host
  } catch {
    return ''
  }
}

// 原来选过、但现在认不出来（引用的服务没了、内容损坏）。和“没选”分开：不能悄悄换成默认工具或环境变量里的模型。
const INVALID = { kind: 'invalid' }

function load(root) {
  const file = path.join(root, FILE)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (e) {
    // 只有文件还没建才是“从没设置过”。
    if (e.code === 'ENOENT') return structuredClone(DEFAULTS)
    return { ...structuredClone(DEFAULTS), executor: { ...INVALID }, reviewer: { ...INVALID } }
  }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('设置内容无效')
    return normalize(parsed)
  } catch {
    // 内容损坏：留一份原样副本备查，两个角色都要求重新选择。
    try {
      fs.writeFileSync(file + '.broken', raw, { mode: 0o600 })
    } catch {}
    return { ...structuredClone(DEFAULTS), executor: { ...INVALID }, reviewer: { ...INVALID } }
  }
}

function save(root, s) {
  const file = path.join(root, FILE)
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(normalize(s), null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

// 读入时逐项校验，不认识的字段一律丢弃，避免把别的内容（例如误填的密钥）带进来。
function normalize(raw) {
  const s = structuredClone(DEFAULTS)
  const profiles = Array.isArray(raw?.profiles) ? raw.profiles : []
  s.profiles = profiles
    .filter((p) => /^p-[a-f0-9]{8}$/.test(p?.id))
    .slice(0, 20)
    .map((p) => ({
      id: p.id,
      name: text(p.name, 60) || '模型服务',
      baseUrl: text(p.baseUrl, 500),
      model: text(p.model, 200),
      // 主机一律由地址推出，不信任文件里记的 host（防止手改文件绕过绑定主机核对）。
      host: hostOf(p.baseUrl),
      keyRef: /^p-[a-f0-9]{8}-k-[a-f0-9]{8}$/.test(p.keyRef) && p.keyRef.startsWith(p.id + '-k-') ? p.keyRef : undefined,
      keyHost: text(p.keyHost, 255) || undefined,
      check: p.check && typeof p.check === 'object' ? pickCheck(p.check) : undefined,
    }))
  // 删除失败、等待重试的旧密钥条目名（非敏感）。
  s.trash = [...new Set((Array.isArray(raw?.trash) ? raw.trash : []).filter((r) => /^p-[a-f0-9]{8}-k-[a-f0-9]{8}$/.test(r)))].slice(0, 100)
  s.executor = raw?.executor == null ? structuredClone(DEFAULTS.executor) : (role(raw.executor, s.profiles) ?? { ...INVALID })
  s.reviewer = raw?.reviewer == null ? null : (role(raw.reviewer, s.profiles) ?? { ...INVALID })
  return s
}

function role(v, profiles) {
  if (!v || typeof v !== 'object') return null
  if (v.kind === 'cli' && TOOLS.includes(v.tool)) {
    const out = { kind: 'cli', tool: v.tool }
    if (text(v.path, 1024) && path.isAbsolute(v.path)) out.path = text(v.path, 1024)
    if (text(v.model, 200)) out.model = text(v.model, 200)
    return out
  }
  if (v.kind === 'api' && profiles.some((p) => p.id === v.profile)) return { kind: 'api', profile: v.profile }
  return null
}

function pickCheck(c) {
  return {
    ok: !!c.ok,
    tools: !!c.tools,
    at: Number(c.at) || 0,
    stage: text(c.stage, 40),
    message: text(c.message, 300),
  }
}

const newId = () => 'p-' + randomBytes(4).toString('hex')
const newKeyRef = (id) => id + '-k-' + randomBytes(4).toString('hex')

module.exports = { FILE, TOOLS, DEFAULTS, load, save, normalize, role, newId, newKeyRef }
