// 独立复核：把用户选中的差异整理成一次请求，发给 OpenAI Chat Completions 兼容端点，再把回复解析成问题列表。
// 请求体在预览时就生成，批准后原样发送；发送前会重新生成一遍，与预览逐字节比对。
// 密钥只在发送那一刻从环境变量读取，不写进任务记录、日志或请求留档。
const { createHash } = require('node:crypto')
const http = require('node:http')
const https = require('node:https')
const { isIP } = require('node:net')
const { meter } = require('./usage.cjs')
const { scrubber, deepScrub, exposes } = require('./redact.cjs')
const { route } = require('./proxy.cjs')

const sha = (data) => createHash('sha256').update(data).digest('hex')
const MAX_MATERIAL = 120 * 1024
const SEVERITIES = ['blocker', 'major', 'minor']
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const PROXY_KEYS = ['https_proxy', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY']
const proxyEnv = (env = process.env) => Object.fromEntries(PROXY_KEYS.filter((key) => Object.hasOwn(env, key)).map((key) => [key, env[key]]))
const timedOut = (error) => error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError'

// 复核请求只读取调用方显式传入的代理环境，不把代理设置扩散到画布、媒体或本机 CLI。
// 代理账号由 route 以不可枚举字段返回，手工建立 CONNECT 隧道后不进入请求记录或错误文本。
function proxyRequest(url, init, choice) {
  const target = new URL(url)
  const proxy = new URL(choice.proxy)
  const proxyClient = proxy.protocol === 'https:' ? https : http
  const proxyHost = proxy.hostname.replace(/^\[|\]$/g, '')
  const targetHost = target.hostname.replace(/^\[|\]$/g, '')
  const targetFamily = isIP(targetHost)
  const targetAuthority = targetFamily === 6 ? '[' + targetHost + ']' : targetHost
  const headers = { ...(init.headers ?? {}), connection: 'close' }
  const signal = init.signal
  return new Promise((resolve, reject) => {
    let settled = false
    let tunnel
    const fail = (error) => {
      if (settled) return
      settled = true
      tunnel?.destroy()
      reject(error)
    }
    const connect = proxyClient.request({
      hostname: proxyHost,
      port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: targetAuthority + ':' + (target.port || 443),
      headers: {
        host: targetAuthority + ':' + (target.port || 443),
        ...(choice.authorization ? { 'proxy-authorization': choice.authorization } : {}),
      },
      agent: false,
      signal,
    })
    connect.on('response', (res) => {
      res.resume()
      fail(Object.assign(Error('代理返回 HTTP ' + res.statusCode), { status: res.statusCode }))
    })
    connect.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        return fail(Object.assign(Error('代理返回 HTTP ' + res.statusCode), { status: res.statusCode }))
      }
      tunnel = socket
      tunnel.on('error', fail)
      const request = https.request({
        hostname: targetHost,
        port: target.port || 443,
        method: init.method ?? 'GET',
        path: target.pathname + target.search,
        headers,
        socket: tunnel,
        agent: false,
        ...(targetFamily ? {} : { servername: targetHost }),
        signal,
      }, async (response) => {
        try {
          const chunks = []
          for await (const chunk of response) chunks.push(chunk)
          if (settled) return
          settled = true
          tunnel.destroy()
          resolve({ status: response.statusCode, text: async () => Buffer.concat(chunks).toString('utf8') })
        } catch (error) {
          fail(error)
        }
      })
      request.on('error', fail)
      request.end(init.body)
    })
    connect.on('error', fail)
    connect.end()
  })
}

async function request(url, init, env = process.env) {
  const choice = route(url, env)
  if (choice.mode === 'error') throw Object.assign(Error(choice.reason), { proxy: true })
  if (choice.mode === 'direct') return fetch(url, init)
  return proxyRequest(url, init, choice)
}

const SYSTEM = [
  '你是一名独立的代码复核者。只根据用户提供的需求、验收条件和代码差异做判断，不要假设看不到的代码，也不要替作者辩护。',
  '用中文写。只输出一个 JSON 对象，不要输出任何其他内容。格式：',
  '{"findings":[{"id":"F1","file":"相对路径","line":行号或null,"severity":"blocker|major|minor","title":"一句话说明问题","detail":"问题依据和修改建议"}]}',
  '每条问题的六个字段都必须给出：id 依次用 F1、F2……且不能重复；file 写问题所在文件的相对路径；line 不确定时写 null；detail 不能为空。',
  'blocker 表示不满足验收条件或会造成错误结果；major 表示明显缺陷；minor 表示改进建议。',
  '没有发现问题就返回 {"findings":[]}。',
].join('\n')

// 统一的敏感信息处理：服务返回的任何文本，在解析、展示、落盘和交给返工之前，先把密钥抹成 ***。
// 规则见 redact.cjs：字面和解开 \uXXXX 转义后的形式都要检查。
function redactor(env) {
  return scrubber([env.CORVIX_REVIEW_API_KEY])
}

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
  // 地址会显示在预览里、写进复核记录，所以不能夹带密钥。
  if (url.href.includes(env.CORVIX_REVIEW_API_KEY) || decodeURIComponent(url.href).includes(env.CORVIX_REVIEW_API_KEY))
    return { ok: false, reason: '复核服务地址里不能包含密钥' }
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

// 按 UTF-8 字节截取原文的有效前缀：只在完整字符的边界上截，不切坏多字节字符，也不超过上限。
function prefix(text, limit) {
  const buf = Buffer.from(text)
  if (buf.length <= limit) return text
  let end = limit
  // buf[end] 是第一个不保留的字节；若它是续字节（10xxxxxx），说明边界落在某个字符中间，往前退到字符起点。
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString('utf8')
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
      text = prefix(m.text, Math.max(budget, 0))
      truncated = true
    }
    const sent = Buffer.byteLength(text)
    budget -= sent
    summary.push({ path: m.path, layer: m.layer, bytes, sent, omitted: sent === 0 || undefined })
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

const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max
// 严格校验：必须是 {"findings":[...]}，每条问题六个字段齐全、类型正确、编号唯一。
// 任何一条不合格，整份结果都标为“未能解析”并保留（已脱敏的）原文：不补字段、不改编号、不生成可选问题。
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
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.findings)) return null
  const list = parsed.findings
  if (list.length > 50) return null
  const seen = new Set()
  const out = []
  for (const f of list) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) return null
    if (typeof f.id !== 'string' || !/^[A-Za-z][\w-]{0,19}$/.test(f.id) || seen.has(f.id)) return null
    if (!text(f.file, 300) || !text(f.title, 1000) || !text(f.detail, 5000)) return null
    if (!SEVERITIES.includes(f.severity)) return null
    if (!Object.hasOwn(f, 'line') || !(f.line === null || (Number.isSafeInteger(f.line) && f.line > 0))) return null
    seen.add(f.id)
    out.push({ id: f.id, file: f.file, line: f.line, severity: f.severity, title: f.title.trim(), detail: f.detail })
  }
  return out
}

// 待发正文里出现密钥时拒绝发送（例如用户选中的文件里恰好写着同一个密钥）。
function containsKey(text, env = process.env) {
  return exposes(text, [env.CORVIX_REVIEW_API_KEY])
}

// 解析服务回复。整段 JSON 逐层遮蔽（content 里嵌套的问题列表 JSON 也解析进去处理），返回值里的问题、原文、错误和留档都只来自遮蔽后的数据。
// responseText 是要写进留档的内容：遮蔽后的结构重新编码。遮蔽后仍能读出密钥的（例如藏在无法解析的转义里），整份不留档，只留说明。
const WITHHELD = JSON.stringify({ withheld: '回复中含无法安全保留的内容，未留档' })
function parse(status, text, redact = (s) => String(s), keys = [], from = {}) {
  let json
  try {
    json = deepScrub(JSON.parse(text), redact)
  } catch {
    json = undefined
  }
  let responseText = json === undefined ? redact(text) : JSON.stringify(json)
  if (exposes(responseText, keys)) responseText = WITHHELD
  if (status < 200 || status >= 300) return { status: 'failed', error: `HTTP ${status} · ${clip(responseText, 300)}`, responseText }
  if (json === undefined) return { status: 'unparsed', raw: clip(responseText), responseText }
  const u = json?.usage
  let usage = null
  if (u) {
    const m = meter()
    m.chat(u, from)
    usage = m.total()
  }
  const content = json?.choices?.[0]?.message?.content
  if (typeof content !== 'string') return { status: 'unparsed', raw: clip(responseText), usage, responseText }
  const list = findings(content)
  return list
    ? { status: 'done', findings: deepScrub(list, redact), usage, responseText }
    : { status: 'unparsed', raw: clip(redact(content)), usage, responseText }
}

// 非流式、不重试。
async function send({ url, body, model, env = process.env, timeout = 120000 }) {
  const key = env.CORVIX_REVIEW_API_KEY
  const redact = redactor(env)
  try {
    const res = await request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    }, env)
    return parse(res.status, redact(await res.text()), redact, [key], { url, model })
  } catch (e) {
    const reason = timedOut(e) ? '超时' : e.cause?.code || e.code || e.message
    return { status: 'failed', error: '请求未完成 · ' + redact(reason) }
  }
}

// 检测用的单次请求。发送前对最终正文检查全部已保存的密钥：服务可能在上一条回复里回显了别的服务的密钥，不能再带出去。
// 响应头和正文放在同一段里等，正文迟迟不来也算超时，不会误报成格式错误。返回 { error, message } 或 { status, text }，text 是原文，展示前必须遮蔽。
async function probeRequest({ url, key, keys, payload, timeout, signal, env = process.env }) {
  if (signal?.aborted) return { error: 'aborted', message: '检测已中断' }
  const body = JSON.stringify(payload)
  if (exposes(body, keys())) return { error: 'exposed', message: '服务的回复里出现了已保存的密钥，已停止检测，没有继续发送' }
  try {
    const res = await request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
    }, env)
    return { status: res.status, text: await res.text() }
  } catch (e) {
    if (timedOut(e)) return { error: 'timeout', message: `超过 ${Math.round(timeout / 1000)} 秒没有完成，请求可能已经送达并计费` }
    return { error: e.proxy ? 'proxy' : 'network', message: String(e.cause?.code || e.code || e.message) }
  }
}

// 远程检测：发一条不含任何项目内容的固定样例，看服务能否鉴权、能否按 Chat Completions 返回文本。
// 只在用户确认目标和可能费用后调用。返回 { ok, stage, message }，message 已遮蔽且有长度上限。
// 请求里不设输出上限，和真实请求保持一致：会先思考再作答的模型，上限太小时只剩思考、没有正文，会被误判成不可用；
// 有的服务还不接受 max_tokens 这个字段。
// known 是取得全部已保存密钥的函数。检测期间用户可能新增或更换密钥，所以每次发送和展示前都现取；
// 检测中见过的旧密钥也继续检查，不因为换掉就放行。
function liveKeys(key, known) {
  const seen = new Set()
  return () => {
    for (const k of [key, ...(known?.() ?? [])]) if (k) seen.add(k)
    return [...seen]
  }
}
async function probe({ url, model, key, known, timeout = 60000, signal, env = process.env }) {
  const keys = liveKeys(key, known)
  const redact = (x) => scrubber(keys())(x)
  const r = await probeRequest({ url, key, keys, timeout, signal, env, payload: { model, stream: false, messages: [{ role: 'user', content: '只回复两个字母：OK' }] } })
  if (r.error) return { ok: false, stage: r.error === 'exposed' ? '安全检查' : '连接', message: clip(redact(r.message), 300) }
  const text = redact(r.text)
  if (r.status === 401 || r.status === 403) return { ok: false, stage: '鉴权', message: `HTTP ${r.status} · ${clip(text, 240)}` }
  if (r.status < 200 || r.status >= 300) return { ok: false, stage: '响应', message: `HTTP ${r.status} · ${clip(text, 240)}` }
  let choice
  try {
    choice = deepScrub(JSON.parse(r.text), redact)?.choices?.[0]
  } catch {}
  if (!choice?.message || typeof choice.message !== 'object')
    return { ok: false, stage: '格式', message: '返回的不是 Chat Completions 格式：' + clip(text.trim(), 200) }
  const content = choice.message.content
  if (typeof content !== 'string' || !content.trim())
    return { ok: false, stage: '文本响应', message: '服务已响应，但回复里没有正文（结束原因：' + clip(choice.finish_reason ?? '未说明', 40) + '）' }
  return { ok: true, stage: '文本响应', message: '收到回复：' + clip(content, 60) }
}

// 把模型上一轮的消息放回对话。会思考的模型要求在多轮工具调用里原样带回思考内容，否则会中断思路，有的服务直接报错。
// 只带回服务自己返回过的字段：没返回就不加，不认识这些字段的服务不受影响。
const REASONING = ['reasoning', 'reasoning_content', 'reasoning_details']
function assistantTurn(msg) {
  const turn = { role: 'assistant', content: msg.content ?? null }
  if (msg.tool_calls) turn.tool_calls = msg.tool_calls
  for (const k of REASONING) if (msg[k] != null) turn[k] = msg[k]
  return turn
}

// 工具调用检测（F06）：第一步看模型能否发起工具调用，第二步看能否接收工具结果并继续回答。
// 样例只有一个虚构的 echo_number 工具，不含项目内容。
async function probeTools({ url, model, key, known, timeout = 60000, signal, env = process.env }) {
  const keys = liveKeys(key, known)
  const redact = (x) => scrubber(keys())(x)
  keys()
  const tool = {
    type: 'function',
    function: { name: 'echo_number', description: '原样返回一个整数', parameters: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'] } },
  }
  const ask = async (messages, stage) => {
    const fail = (message, at = stage) => ({ fail: { ok: false, tools: false, stage: at, message } })
    const r = await probeRequest({ url, key, keys, timeout, signal, env, payload: { model, stream: false, tools: [tool], tool_choice: 'auto', messages } })
    if (r.error === 'exposed') return fail(r.message, '安全检查')
    if (r.error) return fail('连接失败 · ' + clip(redact(r.message), 200))
    if (r.status < 200 || r.status >= 300) return fail(`HTTP ${r.status} · ${clip(redact(r.text), 200)}`)
    try {
      // 保留原文，思考内容要原样带回；带回之前由 probeRequest 检查密钥。
      return { msg: JSON.parse(r.text)?.choices?.[0]?.message }
    } catch {
      return fail('返回的不是 JSON')
    }
  }
  const first = [{ role: 'user', content: '请调用 echo_number 工具，参数 n 为 7。' }]
  const a = await ask(first, '工具调用')
  if (a.fail) return a.fail
  const call = a.msg?.tool_calls?.[0]
  if (call?.function?.name !== 'echo_number') return { ok: true, tools: false, stage: '工具调用', message: '模型没有发起工具调用：只能用于复核，不能做内置开发' }
  // 严格核对：要有调用编号，参数要是合法 JSON 且就是样例里的 n = 7。
  let callArgs = null
  try {
    callArgs = JSON.parse(call.function.arguments ?? '')
  } catch {}
  if (typeof call.id !== 'string' || !call.id || call.type !== 'function' || callArgs?.n !== 7)
    return { ok: true, tools: false, stage: '工具调用', message: '工具调用格式不完整（缺调用编号、类型不对或参数不对）：只能用于复核' }
  const b = await ask([...first, assistantTurn(a.msg), { role: 'tool', tool_call_id: call.id, content: '{"n":7}' }], '工具结果回传')
  if (b.fail) return b.fail
  if (typeof b.msg?.content !== 'string' || !b.msg.content.trim() || b.msg?.tool_calls?.length)
    return { ok: true, tools: false, stage: '工具结果回传', message: '模型没有在收到工具结果后给出有效回答：只能用于复核' }
  return { ok: true, tools: true, stage: '工具结果回传', message: '支持工具调用和结果回传，可以用于内置开发' }
}

module.exports = {
  probe,
  probeTools,
  assistantTurn,
  config,
  materials,
  build,
  findings,
  parse,
  send,
  sha,
  prefix,
  redactor,
  proxyEnv,
  containsKey,
  MAX_MATERIAL,
}
