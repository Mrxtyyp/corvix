// 设置：开发执行者和独立复核者各自的接入方式，以及模型服务配置。
// 只保存非敏感字段（settings.json，0600）。API Key 只在钥匙串里，这里只记“绑定在哪个条目、绑定时的主机”。
// 每次输入新密钥都用一个新条目（keyRef），配置写盘成功后才切换并删除旧条目；读取时主机对不上就不给密钥。
// 环境变量 CORVIX_REVIEW_* 齐全时优先，设置页把复核者显示为“由环境变量提供”。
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

function load(root) {
  try {
    return normalize(JSON.parse(fs.readFileSync(path.join(root, FILE), 'utf8')))
  } catch {
    return structuredClone(DEFAULTS)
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
  s.executor = role(raw?.executor, s.profiles) ?? structuredClone(DEFAULTS.executor)
  s.reviewer = role(raw?.reviewer, s.profiles)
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
