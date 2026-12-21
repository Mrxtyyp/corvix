// 独立复核：把用户选中的差异整理成一次请求，发给 OpenAI Chat Completions 兼容端点，再把回复解析成问题列表。
// 请求体在预览时就生成，批准后原样发送；发送前会重新生成一遍，与预览逐字节比对。
// 密钥只在发送那一刻从环境变量读取，不写进任务记录、日志或请求留档。
const { createHash } = require('node:crypto')

const sha = (data) => createHash('sha256').update(data).digest('hex')
const MAX_MATERIAL = 120 * 1024
const SEVERITIES = ['blocker', 'major', 'minor']
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

const SYSTEM = [
  '你是一名独立的代码复核者。只根据用户提供的需求、验收条件和代码差异做判断，不要假设看不到的代码，也不要替作者辩护。',
  '用中文写。只输出一个 JSON 对象，不要输出任何其他内容。格式：',
  '{"findings":[{"id":"F1","file":"相对路径","line":行号或null,"severity":"blocker|major|minor","title":"一句话说明问题","detail":"问题依据和修改建议"}]}',
  'blocker 表示不满足验收条件或会造成错误结果；major 表示明显缺陷；minor 表示改进建议。',
  '没有发现问题就返回 {"findings":[]}。',
].join('\n')

// 读取复核配置。地址只允许 https，或者本机回环地址上的 http（本地模型和测试用）。
function config(env = process.env) {
  const base = env.CORVIX_REVIEW_BASE_URL
  const model = env.CORVIX_REVIEW_MODEL
  if (!base || !model || !env.CORVIX_REVIEW_API_KEY)
    return { ok: false, reason: '未配置复核服务：需要设置 CORVIX_REVIEW_BASE_URL、CORVIX_REVIEW_API_KEY、CORVIX_REVIEW_MODEL' }
  let url
  try {
    url = new URL(base.replace(/\/+$/, '') + '/chat/completions')
  } catch {
    return { ok: false, reason: '复核服务地址无效' }
  }
  if (url.username || url.password) return { ok: false, reason: '复核服务地址里不能带用户名或密码' }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname)))
    return { ok: false, reason: '复核服务地址必须是 https，或本机回环地址上的 http' }
  return { ok: true, url: url.href, host: url.host, model: String(model).slice(0, 200) }
}

// 可选的复核材料：已跟踪文件的各层差异，加上有正文的新文件。
function materials(snap) {
  const list = snap.layers.map((l) => ({ path: l.file, layer: l.layer, text: l.text }))
  for (const u of snap.untracked) if (u.text) list.push({ path: u.file, layer: '新文件', text: u.text })
  return list
}

// 生成请求。同样的输入一定得到同样的字节，便于批准后核对“发出去的就是预览的”。
function build({ task, snap, files, model }) {
  const wanted = new Set(files)
  const chosen = materials(snap).filter((m) => wanted.has(m.path))
  let budget = MAX_MATERIAL
  let truncated = false
  const parts = []
  const summary = []
  for (const m of chosen) {
    const bytes = Buffer.byteLength(m.text)
    let text = m.text
    if (bytes > budget) {
      text = Buffer.from(m.text).subarray(0, Math.max(budget, 0)).toString('utf8')
      truncated = true
    }
    budget -= Buffer.byteLength(text)
    summary.push({ path: m.path, layer: m.layer, bytes, sent: Buffer.byteLength(text) })
    if (text) parts.push(`### ${m.layer} · ${m.path}\n\`\`\`diff\n${text}\n\`\`\``)
  }
  const user = [
    '## 需求',
    task.goal,
    '',
    '## 验收条件',
    ...task.conditions.map((c) => `${c.id}. ${c.text}`),
    '',
    `## 代码差异（${summary.length} 个文件${truncated ? '，超过 120 KB 的部分已截断' : ''}）`,
    ...parts,
  ].join('\n')
  const body = JSON.stringify({
    model,
    stream: false,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: user },
    ],
  })
  return { body, bodySha: sha(body), files: summary, missing: files.filter((f) => !chosen.some((m) => m.path === f)), truncated, totalBytes: Buffer.byteLength(body) }
}

const clip = (text, n = 4000) => {
  const s = String(text ?? '')
  return s.length > n ? s.slice(0, n) + '…' : s
}

// 只接受结构完整的问题列表。结构不对就整体标为“未能解析”并保留原文，不猜、不补问题。
function findings(content) {
  let s = String(content ?? '').trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) s = fence[1].trim()
  let parsed
  try {
    parsed = JSON.parse(s)
  } catch {
    return null
  }
  const list = Array.isArray(parsed) ? parsed : parsed?.findings
  if (!Array.isArray(list) || list.length > 50) return null
  const seen = new Set()
  const out = []
  for (const [i, f] of list.entries()) {
    if (!f || typeof f !== 'object' || typeof f.title !== 'string' || !f.title.trim()) return null
    let id = typeof f.id === 'string' && /^[\w-]{1,20}$/.test(f.id) ? f.id : 'F' + (i + 1)
    if (seen.has(id)) id = 'F' + (i + 1) + '-' + i
    seen.add(id)
    out.push({
      id,
      file: typeof f.file === 'string' && f.file ? clip(f.file, 300) : null,
      line: Number.isSafeInteger(f.line) && f.line > 0 ? f.line : null,
      severity: SEVERITIES.includes(f.severity) ? f.severity : 'unrated',
      title: clip(f.title.trim(), 300),
      detail: clip(typeof f.detail === 'string' ? f.detail : '', 3000),
    })
  }
  return out
}

function parse(status, text) {
  if (status < 200 || status >= 300) return { status: 'failed', error: `HTTP ${status} · ${clip(text, 300)}` }
  let json
  try {
    json = JSON.parse(text)
  } catch {
    return { status: 'unparsed', raw: clip(text) }
  }
  const u = json?.usage
  const usage = u ? { input: u.prompt_tokens ?? null, output: u.completion_tokens ?? null } : null
  const content = json?.choices?.[0]?.message?.content
  if (typeof content !== 'string') return { status: 'unparsed', raw: clip(text), usage }
  const list = findings(content)
  return list ? { status: 'done', findings: list, usage } : { status: 'unparsed', raw: clip(content), usage }
}

// 非流式、不重试。任何错误信息里都抹掉密钥。
async function send({ url, body, env = process.env, timeout = 120000 }) {
  const key = env.CORVIX_REVIEW_API_KEY
  const redact = (s) => (key ? String(s).replaceAll(key, '***') : String(s))
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    })
    const text = await res.text()
    const result = parse(res.status, text)
    if (result.error) result.error = redact(result.error)
    if (result.raw) result.raw = redact(result.raw)
    return { ...result, responseText: redact(text) }
  } catch (e) {
    const reason = e.name === 'TimeoutError' ? '超时' : e.cause?.code || e.code || e.message
    return { status: 'failed', error: '请求未完成 · ' + redact(reason) }
  }
}

module.exports = { config, materials, build, findings, parse, send, sha, MAX_MATERIAL }
