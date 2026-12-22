// 流式接收 Chat Completions（SSE），拼成和非流式一样的结构，后面的处理不用区分两种方式。
// 规则依据 2026-12-22 查到的 OpenRouter 和 DeepSeek 官方文档：
// - 以冒号开头的行是保活注释，忽略；data: [DONE] 表示结束；
// - 工具调用按 index 累加，第一块带编号和名称，后面只有参数；
// - reasoning_details 按到达顺序拼接，同一条的文字接在一起；
// - 用量在最后一块；中途出错时顶层有 error，结束原因是 error。
const MAX_BYTES = 16 * 1024 * 1024
const TEXTS = ['reasoning', 'reasoning_content']

function accumulator() {
  const calls = []
  const texts = {}
  let details = null
  let content = ''
  const out = { finish: null, usage: null, error: null, done: false }
  function detail(d) {
    details ??= []
    const last = details.at(-1)
    const field = d.type === 'reasoning.text' ? 'text' : d.type === 'reasoning.summary' ? 'summary' : null
    // 同一条思考的后续片段：文字接上，签名和编号以后到的为准。加密内容不拆不并，原样保留。
    if (field && last?.type === d.type && last.index != null && last.index === d.index) {
      const merged = { ...last, [field]: (last[field] ?? '') + (d[field] ?? '') }
      for (const [k, v] of Object.entries(d)) if (k !== field && v != null) merged[k] = v
      details[details.length - 1] = merged
    } else details.push({ ...d })
  }
  function add(chunk) {
    if (chunk.error) out.error = chunk.error
    if (chunk.usage) out.usage = chunk.usage
    const choice = chunk.choices?.[0]
    if (!choice) return
    if (choice.finish_reason) out.finish = choice.finish_reason
    const d = choice.delta ?? {}
    if (typeof d.content === 'string') content += d.content
    for (const k of TEXTS) if (typeof d[k] === 'string') texts[k] = (texts[k] ?? '') + d[k]
    for (const x of Array.isArray(d.reasoning_details) ? d.reasoning_details : []) if (x && typeof x === 'object') detail(x)
    for (const c of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
      const i = Number.isSafeInteger(c.index) ? c.index : calls.length
      const { index, function: fn, ...rest } = c
      calls[i] ??= { function: { name: '', arguments: '' } }
      for (const [k, v] of Object.entries(rest)) if (v != null && v !== '') calls[i][k] = v
      if (fn?.name) calls[i].function.name += fn.name
      if (typeof fn?.arguments === 'string') calls[i].function.arguments += fn.arguments
    }
  }
  function body() {
    const list = calls.filter(Boolean)
    const message = { role: 'assistant', content: content || (list.length ? null : ''), ...texts }
    if (details) message.reasoning_details = details
    if (list.length) message.tool_calls = list.map((c) => ({ id: c.id, type: c.type ?? 'function', ...c }))
    return { choices: [{ index: 0, message, finish_reason: out.finish }], usage: out.usage }
  }
  return { add, body, out, content: () => content, thinking: () => !content && (!!details || TEXTS.some((k) => texts[k])) }
}

// 读完整个流。on.chunk 在每次收到数据时调用（用来重置等待时间）；on.update 在内容有变化时调用。
// acc 由调用方创建：中途断开时，已经收到的部分仍在里面。
async function read(stream, acc, on = {}) {
  const decoder = new TextDecoder()
  let rest = ''
  let data = []
  let bytes = 0
  const flush = () => {
    if (!data.length) return
    const text = data.join('\n')
    data = []
    if (text.trim() === '[DONE]') return void (acc.out.done = true)
    let chunk
    try {
      chunk = JSON.parse(text)
    } catch {
      throw Object.assign(Error('流式回复里有不是 JSON 的内容'), { code: 'BAD_STREAM' })
    }
    acc.add(chunk)
    on.update?.()
  }
  const line = (l) => {
    if (l.endsWith('\r')) l = l.slice(0, -1)
    if (l === '') return flush()
    if (l.startsWith('data:')) data.push(l.slice(l[5] === ' ' ? 6 : 5))
  }
  for await (const part of stream) {
    on.chunk?.()
    bytes += part.length
    if (bytes > MAX_BYTES) throw Object.assign(Error('回复超过 16 MB，已停止接收'), { code: 'TOO_LARGE' })
    const pieces = (rest + decoder.decode(part, { stream: true })).split('\n')
    rest = pieces.pop()
    for (const l of pieces) line(l)
    if (acc.out.done) break
  }
  if (rest) line(rest)
  flush()
}

// 正在输出的文字末尾可能刚好是某个密钥的开头：先扣住，等后面的字到了再决定遮不遮。
function holdBack(text, keys) {
  let cut = 0
  for (const k of keys) for (let n = Math.min(k.length - 1, text.length); n >= 4 && n > cut; n--) if (text.endsWith(k.slice(0, n))) cut = n
  return cut ? text.slice(0, -cut) : text
}

// 错误说明是不是在说“不支持流式”。先看出错的参数名，再看错误正文里“流式”和“不支持”是否说的是同一件事。
// 只是提到 stream（例如把请求参数原样抄回来）不算。
const FIELD = /^stream(_options)?(\.|$)/
const WORD = 'stream(?:ing|_options)?\\b'
const NO = '(?:not (?:currently )?(?:support(?:ed)?|available|allowed|enabled|implemented|permitted)|unsupported|unknown|unrecogni[sz]ed|unexpected|disabled|不支持|未开启)'
const GAP = '[^.,;:。，；：{}\\n]{0,40}'
const SAYS = new RegExp(`\\b${WORD}(?:["'\`]?\\s*[=:]\\s*true)?${GAP}${NO}|${NO}(?:${GAP}|[^.,;。，；{}\\n]{0,24}:\\s*["'\`]?)\\b${WORD}(?!["'\`]?\\s*[=:])`, 'i')
function refused(text) {
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return SAYS.test(String(text).slice(0, 4000))
  }
  const err = body?.error ?? body
  if (typeof err?.param === 'string' && err.param) return FIELD.test(err.param)
  // 有的服务按字段列出问题：[{ loc: ['body', 'stream_options'], msg }]。
  const list = [err?.detail, body?.detail].find(Array.isArray)
  if (list) return list.some((d) => Array.isArray(d?.loc) && d.loc.some((x) => FIELD.test(String(x))))
  return [err, err?.message, err?.detail, body?.message, body?.detail].some((m) => typeof m === 'string' && SAYS.test(m.slice(0, 4000)))
}

module.exports = { accumulator, read, holdBack, refused }
