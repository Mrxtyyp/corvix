// 密钥遮蔽的公用规则，复核请求、调度器和 Codex 包装进程共用。
// 只做字面替换不够：外部程序可以用 \uXXXX 写出同一个值（可能转义多层），解析后就还原成明文。
// 引号、反斜杠和斜杠也会被转义，每多嵌套一层就再翻倍。所以按 JSON 的规则一层一层解开，每一层都检查。

// 把任意层数的 \uXXXX 转义解开（\\\\u0073 也算），最多解 4 轮。只用于检查和遮蔽，不改变正常文本。
function unescapeAll(text) {
  let cur = String(text)
  // 只从一串反斜杠的开头匹配，避免长串反斜杠让耗时按平方增长。
  for (let i = 0; i < 4; i++) {
    const next = cur.replace(/(?<!\\)\\+u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    if (next === cur) break
    cur = next
  }
  return cur
}

// 按 JSON 字符串的规则解开一层转义。从左到右逐个读，`\\` 先还原成一个反斜杠，不会和后面的字符错配。
// 只还原可能出现在密钥里的字符；\n、\t 这类控制字符不会出现在密钥里，原样留着。
const decodeLayer = (s) => s.replace(/\\(?:u([0-9a-fA-F]{4})|(["\\/]))/g, (_, hex, ch) => (hex ? String.fromCharCode(parseInt(hex, 16)) : ch))
const MAX_LAYERS = 24
// 逐层解开，返回每一层的文本。24 层还解不完的，视为无法核实。
function layers(text) {
  const forms = [text]
  for (let i = 0; i < MAX_LAYERS; i++) {
    const next = decodeLayer(forms.at(-1))
    if (next === forms.at(-1)) return { forms, settled: true }
    forms.push(next)
  }
  return { forms, settled: false }
}
// 全部解开后再去掉反斜杠，只比较剩下的字符。用来兜住不规范的混合转义；太短的不比，免得误伤。
const core = (forms) => forms.at(-1).replaceAll('\\', '')
// 密钥去掉反斜杠后的写法：和原值只差几个反斜杠，出现了同样算泄漏。没有反斜杠的密钥返回 null。
function bare(key) {
  if (!key.includes('\\')) return null
  const own = core(layers(key).forms)
  return own.length >= 8 ? own : null
}

// 文本里是否能读出任一密钥：任何一层里字面出现，或去掉反斜杠后仍然一致。无法核实时也算，宁可停下。
function exposes(text, keys) {
  const s = String(text ?? '')
  const list = keys.filter(Boolean)
  if (!list.length) return false
  if (list.some((k) => s.includes(k) || (bare(k) && s.includes(bare(k))))) return true
  if (!s.includes('\\')) return false
  const { forms, settled } = layers(s)
  if (!settled) return true
  const rest = core(forms)
  return list.some((k) => {
    if (forms.some((f) => f.includes(k))) return true
    const own = core(layers(k).forms)
    return own.length >= 8 && rest.includes(own)
  })
}

// 生成遮蔽函数。没有可能泄露的文本原样返回；能读出密钥的，解到能认出的那一层再替换成 ***；始终对不上位置的，整段换成 ***。
// 返回前一律用 exposes 再核一遍（含去掉反斜杠的写法），不把“解码后对不上”当成已经遮蔽。
function scrubber(keys) {
  const list = keys.filter(Boolean)
  const forms = list.flatMap((k) => (bare(k) ? [k, bare(k)] : [k]))
  const literal = (s) => forms.reduce((acc, k) => acc.replaceAll(k, '***'), s)
  return (text) => {
    let cur = literal(String(text ?? ''))
    if (!exposes(cur, list)) return cur
    const light = literal(unescapeAll(cur))
    if (!exposes(light, list)) return light
    for (let i = 0; i < MAX_LAYERS; i++) {
      cur = literal(decodeLayer(cur))
      if (!exposes(cur, list)) return cur
    }
    return '***'
  }
}

// 事后清理专用。已有的文字可能被截断过（标题只取前 40 字、日志只留开头一段），密钥只剩一大截，按整串比对认不出来。
// 所以除了整串，还处理正好落在开头或结尾、不短于 EDGE 个字符的半截密钥。
const EDGE = 12
function traces(text, keys) {
  const s = String(text ?? '')
  return exposes(s, keys) || keys.some((k) => k && k.length > EDGE && (s.includes(k.slice(0, EDGE)) || s.includes(k.slice(-EDGE))))
}
function cleaner(keys) {
  const scrub = scrubber(keys)
  const list = keys.filter((k) => k && k.length > EDGE)
  return (text) => {
    let s = scrub(text)
    for (const k of list)
      for (let n = k.length - 1; n >= EDGE; n--) {
        const [head, tail] = [k.slice(0, n), k.slice(-n)]
        for (const end of ['', '…']) if (s.endsWith(head + end)) s = s.slice(0, s.length - n - end.length) + '***'
        for (const start of ['', '…']) if (s.startsWith(start + tail)) s = '***' + s.slice(n + start.length)
      }
    return s
  }
}

// 看起来就是普通字段名的键（纯字母和下划线）不当成密钥：有人拿 generation 这样的词当密钥时，不能把结构改坏。
const isField = (k) => /^[A-Za-z_]{1,32}$/.test(k)
// 对解析出来的 JSON 结构逐个字符串遮蔽（含对象里不像字段名的键）。字符串本身若是一段 JSON，也解析进去处理后再编码回去。
function deepScrub(value, scrub, depth = 0) {
  if (typeof value === 'string') {
    if (depth < 4 && /^\s*[[{]/.test(value)) {
      try {
        return JSON.stringify(deepScrub(JSON.parse(value), scrub, depth + 1))
      } catch {}
    }
    return scrub(value)
  }
  if (Array.isArray(value)) return value.map((v) => deepScrub(v, scrub, depth))
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [isField(k) ? k : scrub(k), deepScrub(v, scrub, depth)]))
  return value
}

// 我们自己的记录（任务正文、对话）只遮蔽放文字内容的字段。字段名、编号、版本、代次、状态、路径和协议关联信息一律不动，
// 否则占用、版本和工具调用的配对会对不上。
const TEXT_FIELDS = new Set(
  ('title goal text issue detail raw error note reference actual expected prompt lastMessage body step summary reason purpose cmd args diff patch ' +
    'content arguments reasoning reasoning_content refusal message').split(' '),
)
function scrubFields(value, scrub, inText = false) {
  if (typeof value === 'string') return inText ? deepScrub(value, scrub) : value
  if (Array.isArray(value)) return value.map((v) => scrubFields(v, scrub, inText))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubFields(v, scrub, TEXT_FIELDS.has(k))]))
  return value
}
// 去掉文字内容之后的结构，用来核对清理前后没有动到别的东西。
function skeleton(value, inText = false) {
  if (typeof value === 'string') return inText ? '' : value
  if (Array.isArray(value)) return value.map((v) => skeleton(v, inText))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, skeleton(v, TEXT_FIELDS.has(k))]))
  return value
}
// 不能改写的字段（路径、编号等）里还有几处能读出密钥。
function residue(value, keys, inText = false) {
  if (typeof value === 'string') return !inText && exposes(value, keys) ? 1 : 0
  if (Array.isArray(value)) return value.reduce((n, v) => n + residue(v, keys, inText), 0)
  if (value && typeof value === 'object') return Object.entries(value).reduce((n, [k, v]) => n + residue(v, keys, TEXT_FIELDS.has(k)), 0)
  return 0
}

// 一行可能是 JSON 的文本：能解析就逐层遮蔽后重新编码，不能解析就按普通文本遮蔽。
function scrubLine(line, scrub) {
  try {
    return JSON.stringify(deepScrub(JSON.parse(line), scrub))
  } catch {
    return scrub(line)
  }
}

module.exports = { unescapeAll, exposes, scrubber, traces, cleaner, deepScrub, scrubFields, skeleton, residue, scrubLine }
