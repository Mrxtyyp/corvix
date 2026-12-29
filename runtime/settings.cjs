// 设置：开发执行者和独立复核者各自的接入方式，以及模型服务配置。
// 只保存非敏感字段（settings.json，0600）。API Key 只在钥匙串里，这里只记“绑定在哪个条目、绑定时的主机”。
// 每次输入新密钥都用一个新条目（keyRef），配置写盘成功后才切换并删除旧条目；读取时主机对不上就不给密钥。
// 设置里选的复核者优先；没选时才用启动命令里的环境变量 CORVIX_REVIEW_*。
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')

const FILE = 'settings.json'
const TOOLS = ['codex', 'claude', 'agy', 'dsh']
const acpTool = name => name === 'agy' || name === 'dsh'
// 一个服务最多配多少个模型。
const MAX_MODELS = 20
// 旧配置保留原文件。加载时仅使用新版工作台，下一次正常保存再更新标记。
const THEMES = ['light']
const DEFAULTS = { version: 1, theme: 'light', executor: { kind: 'cli', tool: 'codex', cliId: 'codex' }, reviewer: null, profiles: [], cliCatalog: TOOLS.map((tool) => ({ id: tool, tool, models: [] })), trash: [], rev: { executor: null, reviewer: null } }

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
  // 认不全的内容：留一份原样副本备查。
  const keepCopy = () => {
    try {
      fs.writeFileSync(file + '.broken', raw, { mode: 0o600 })
    } catch {}
  }
  try {
    const parsed = JSON.parse(raw)
    // 本程序写出的文件一定有这些字段；缺了就说明不是完整的设置，不能当成“没选过”。
    if (parsed?.version !== DEFAULTS.version || !Array.isArray(parsed.profiles)) throw Error('设置内容不完整')
    if (!('executor' in parsed) || !('reviewer' in parsed)) keepCopy()
    return normalize(parsed)
  } catch {
    keepCopy()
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
      // 画布与对话共享连接，媒体模型不会进入对话模型候选列表。
      imageModel: text(p.imageModel, 200) || undefined,
      videoModel: text(p.videoModel, 200) || undefined,
      // 主机一律由地址推出，不信任文件里记的 host（防止手改文件绕过绑定主机核对）。
      host: hostOf(p.baseUrl),
      keyRef: /^p-[a-f0-9]{8}-k-[a-f0-9]{8}$/.test(p.keyRef) && p.keyRef.startsWith(p.id + '-k-') ? p.keyRef : undefined,
      keyHost: text(p.keyHost, 255) || undefined,
      check: p.check && typeof p.check === 'object' ? pickCheck(p.check) : undefined,
      // 同一个服务的其他模型，各有各的检测结果。model 是默认的那个。
      extra: (Array.isArray(p.extra) ? p.extra : [])
        .map((x) => ({ model: text(x?.model, 200), check: x?.check && typeof x.check === 'object' ? pickCheck(x.check) : undefined }))
        .filter((x, i, all) => x.model && x.model !== text(p.model, 200) && all.findIndex((y) => y.model === x.model) === i)
        .slice(0, MAX_MODELS - 1),
    }))
  // 旧版把路径放在角色中。首次加载时按工具、路径归集；同一工具有两个不同路径时分别保留。
  if (Array.isArray(raw?.cliCatalog)) {
    const entries = raw.cliCatalog.filter((c) => TOOLS.includes(c?.tool) && (c.id === c.tool || (!acpTool(c.tool) && c.id === c.tool + '-alt')))
    s.cliCatalog = entries.filter((c, i) => entries.findIndex((v) => v.id === c.id) === i).map((c) => ({
      id: c.id, tool: c.tool,
      ...((acpTool(c.tool) || c.tool === 'claude') && /^[a-f0-9]{64}$/.test(c.fingerprint) && /^[a-f0-9]{16}$/.test(c.link) ? { fingerprint: c.fingerprint, link: c.link } : {}),
      ...(c.disabled === true ? { disabled: true } : {}),
      ...(c.openInCli === true && (c.tool === 'codex' || (c.tool === 'claude' && /^[a-f0-9]{16}$/.test(c.link) && /^[a-f0-9]{64}$/.test(c.account))) ? {openInCli:true} : {}),
      ...(c.tool === 'claude' && /^[a-f0-9]{64}$/.test(c.account) ? { account: c.account } : {}),
      ...(c.path ? { path: text(c.path, 1024) } : {}),
      models: [...new Set((Array.isArray(c.models) ? c.models : []).map((m) => text(m, 200)).filter(Boolean))].slice(0, MAX_MODELS),
    }))
  } else {
    for (const tool of TOOLS) {
      if (acpTool(tool)) continue // 旧版没有 ACP，不从旧执行或复核字段导入程序。
      const previous = [raw?.executor, raw?.reviewer].filter((r) => r?.kind === 'cli' && r.tool === tool && !r.cliId)
      const paths = [...new Set(previous.map((r) => r.path || ''))]
      for (const [index, bin] of paths.entries()) {
        const c = { id: index ? tool + '-alt' : tool, tool, models: [...new Set(previous.filter((r) => (r.path || '') === bin).map((r) => text(r.model, 200)).filter(Boolean))] }
        if (bin && typeof bin === 'string' && path.isAbsolute(bin)) c.path = bin
        if (index) s.cliCatalog.push(c)
        else s.cliCatalog[TOOLS.indexOf(tool)] = c
      }
    }
  }
  // 删除失败、等待重试的旧密钥条目名（非敏感）。
  s.trash = [...new Set((Array.isArray(raw?.trash) ? raw.trash : []).filter((r) => /^p-[a-f0-9]{8}-k-[a-f0-9]{8}$/.test(r)))].slice(0, 100)
  // 只有明确写着 null 才是“没选复核者”；字段缺失或认不出来都算失效。执行者必须有一个，不能为空。
  // 在路径还没被编辑时一次绑定两个旧角色。之后即使主备路径短暂相同，也按编号独立更新。
  const restore = (v) => {
    if (v?.kind === 'cli' && v.cliId === undefined) {
      const matches = s.cliCatalog.filter((c) => c.tool === v.tool && (c.path || '') === (v.path || ''))
      if (matches.length !== 1) return { ...INVALID }
      v = { kind: 'cli', tool: v.tool, cliId: matches[0].id, ...(v.model ? { model: v.model } : {}) }
    }
    // 停用只影响可用性。恢复旧引用时仍须验证工具、路径和模型，不能把角色永久写成失效。
    return role(v, s.profiles, s.cliCatalog, true) ?? { ...INVALID }
  }
  s.executor = restore(raw?.executor)
  s.reviewer = raw?.reviewer === null ? null : restore(raw?.reviewer)
  // 损坏的引用保持失效，补回基础项仅供用户重新选择。
  for (const tool of TOOLS) if (!s.cliCatalog.some((c) => c.id === tool)) s.cliCatalog.push({ id: tool, tool, models: [] })
  for (const k of ['executor', 'reviewer']) s.rev[k] = /^[a-f0-9]{16}$/.test(raw?.rev?.[k]) ? raw.rev[k] : null
  return s
}

// 新配置只持有 CLI 编号与模型名。执行前从目录解析，不能让请求指定可执行文件。
function disabledCli(s, r) {
  if (r?.kind !== 'cli') return false
  // 早期对话只保存了路径，主备路径相同时不能自动借用另一个入口。
  const entries = s.cliCatalog.filter(c => c.tool === r.tool)
  if (r.cliId) return entries.some(c => c.id === r.cliId && c.disabled)
  const matches = entries.filter(c => (c.path || '') === (r.path || ''))
  return (matches.length ? matches : entries).some(c => c.disabled)
}
function resolveCli(s, r, restore = false) {
  if (!restore && disabledCli(s, r)) return { kind: 'invalid', disabled: true, tool: r.tool }
  if (r?.kind !== 'cli') return r
  // 没有编号的旧对话不能在目录改动后继续执行已经脱管的路径，也不能自动改用新路径。
  const c = s.cliCatalog.find(x => x.tool === r.tool && (r.cliId ? x.id === r.cliId : (x.path || '') === (r.path || '')))
  if (!c || (c.path && !path.isAbsolute(c.path)) || (r.model && !c.models.includes(r.model))) return INVALID
  return { ...r, cliId: c.id, path: c.path }
}

function role(v, profiles, cliCatalog = [], restore = false, chat = false) {
  if (!v || typeof v !== 'object') return null
  if (v.kind === 'cli' && TOOLS.includes(v.tool)) {
    // ACP 只用于普通项目对话。Claude 的聊天授权独立于已有执行和复核权限。
    if (acpTool(v.tool) && (!chat || v.cliId !== v.tool || !v.model)) return null
    if (chat && v.tool !== 'codex' && (Object.hasOwn(v, 'path') ||
        !cliCatalog.some(c => c.id === v.cliId && c.tool === v.tool && c.link))) return null
    const out = { kind: 'cli', tool: v.tool }
    if (typeof v.cliId !== 'string' || !v.cliId) return null
    out.cliId = v.cliId
    if (v.model !== undefined) {
      if (typeof v.model !== 'string' || !v.model.trim() || v.model.length > 200) return null
      out.model = v.model.trim()
    }
    return resolveCli({ cliCatalog }, out, restore).kind === 'cli' ? out : null
  }
  if (v.kind === 'api') {
    const p = profiles.find((x) => x.id === v.profile)
    // 没写模型就用这个服务的默认模型；写了但已经不在列表里，算失效，不悄悄换成别的。
    if (p?.model && v.model === undefined) return { kind: 'api', profile: p.id }
    if (p && modelsOf(p).some((x) => x.model === v.model)) return { kind: 'api', profile: p.id, model: v.model }
  }
  return null
}

const modelsOf = (p) => p.model ? [{ model: p.model, check: p.check }, ...(p.extra ?? [])] : []
// 所选的模型服务、模型和它的检测结果。
function resolve(s, r) {
  const p = r?.kind === 'api' ? s.profiles.find((x) => x.id === r.profile) : null
  const hit = p && modelsOf(p).find((x) => x.model === (r.model ?? p.model))
  return hit ? { p, model: hit.model, check: hit.check } : null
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

// 某个角色实际生效的配置：选了什么，以及所选服务的地址、模型和密钥条目名（都不是密钥）。
function signature(s, k) {
  const r = resolveCli(s, s[k])
  const x = resolve(s, r)
  return JSON.stringify([r ?? null, x ? [x.p.baseUrl, x.model, x.p.keyRef ?? null, x.p.keyHost ?? null] : null])
}
const newRev = () => randomBytes(8).toString('hex')
const newId = () => 'p-' + randomBytes(4).toString('hex')
const newKeyRef = (id) => id + '-k-' + randomBytes(4).toString('hex')

module.exports = { FILE, acpTool, TOOLS, THEMES, MAX_MODELS, modelsOf, resolve, resolveCli, disabledCli, DEFAULTS, load, save, normalize, role, signature, newRev, newId, newKeyRef }
