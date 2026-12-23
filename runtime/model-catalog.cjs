// 目录请求不发送项目或对话内容，不跟随重定向，也不把服务端错误正文带回界面。
const { requireThat: guard } = require('./repository.cjs')
const { root } = require('./media-api.cjs')
const { exposes } = require('./redact.cjs')

async function list(req, { profile, known }) {
  guard(req.confirm === true, '请先确认模型目录的接收方')
  guard(typeof req.baseUrl === 'string' && req.baseUrl.length <= 500 && !/[?#]/.test(req.baseUrl), '请检查 Base URL')
  const base = root(req.baseUrl)
  let key = req.key
  if (!key && req.profile) {
    const p = profile(req.profile)
    guard(p?.ok && root(p.base) === base, '服务地址已变化，不能沿用原密钥读取目录')
    key = p.key
  }
  guard(!key || (typeof key === 'string' && /^[!-~]{8,512}$/.test(key)), '请检查 API Key 格式')
  const secrets = [...known(), key].filter(Boolean)
  guard(!exposes(base, secrets), '地址不能包含密钥')
  try {
    guard(!exposes(decodeURIComponent(base), secrets), '地址不能包含密钥')
  } catch (e) {
    if (e instanceof URIError) throw Error('地址编码无效', { cause: e })
    throw e
  }
  let res
  try {
    res = await fetch(base + '/models', { redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { accept: 'application/json', ...(key ? { authorization: 'Bearer ' + key } : {}) } })
  } catch (cause) {
    throw Error('目录请求未完成，请检查地址、网络或跳转设置', { cause })
  }
  guard(res.ok, '读取模型目录失败 · HTTP ' + res.status)
  let json
  try {
    const parts = []
    let size = 0
    for await (const part of res.body) {
      guard((size += part.length) <= 8 * 1024 * 1024, '目录内容过大')
      parts.push(part)
    }
    json = JSON.parse(Buffer.concat(parts).toString('utf8'))
  } catch (cause) {
    throw Error('目录内容过大或格式不正确，请手动填写模型 ID', { cause })
  }
  const ids = new Set()
  for (const item of Array.isArray(json?.data) ? json.data : []) {
    const id = item?.id
    const modes = item?.architecture?.output_modalities ?? item?.output_modalities
    if (Array.isArray(modes) && !modes.includes('text')) continue
    if (typeof id === 'string' && id.length <= 200 && id.trim() && !/[\r\n\0]/.test(id) && !exposes(id, secrets)) ids.add(id.trim())
    if (ids.size >= 3000) break
  }
  guard(ids.size, '服务没有返回对话模型，可手动填写模型 ID')
  return [...ids].sort()
}
module.exports = { list }
