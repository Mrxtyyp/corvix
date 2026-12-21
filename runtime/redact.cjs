// 密钥遮蔽的公用规则，复核请求、调度器和 Codex 包装进程共用。
// 只做字面替换不够：外部程序可以用 \uXXXX 写出同一个值（可能转义多层），解析后就还原成明文。
// 所以每段文本都按“字面”和“把所有 \uXXXX 解开之后”两种形式检查，发现能还原出密钥就整段按解开后的形式遮蔽。

// 把任意层数的 \uXXXX 转义解开（\\\\u0073 也算），最多解 4 轮。只用于检查和遮蔽，不改变正常文本。
function unescapeAll(text) {
  let cur = String(text)
  for (let i = 0; i < 4; i++) {
    const next = cur.replace(/\\+u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    if (next === cur) break
    cur = next
  }
  return cur
}

// 文本里是否能读出任一密钥：字面出现，或解开转义后出现。
function exposes(text, keys) {
  const s = String(text ?? '')
  const plain = unescapeAll(s)
  return keys.some((k) => k && (s.includes(k) || plain.includes(k)))
}

// 生成遮蔽函数。没有可能泄露的文本原样返回；能读出密钥的，解开转义后再替换成 ***。
function scrubber(keys) {
  const list = keys.filter(Boolean)
  const literal = (s) => list.reduce((acc, k) => acc.replaceAll(k, '***'), s)
  return (text) => {
    const s = literal(String(text ?? ''))
    return list.length && exposes(s, list) ? literal(unescapeAll(s)) : s
  }
}

// 对解析出来的 JSON 结构逐个字符串遮蔽（含对象的键）。字符串本身若是一段 JSON，也解析进去处理后再编码回去。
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
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [scrub(k), deepScrub(v, scrub, depth)]))
  return value
}

// 一行可能是 JSON 的文本：能解析就逐层遮蔽后重新编码，不能解析就按普通文本遮蔽。
function scrubLine(line, scrub) {
  try {
    return JSON.stringify(deepScrub(JSON.parse(line), scrub))
  } catch {
    return scrub(line)
  }
}

module.exports = { unescapeAll, exposes, scrubber, deepScrub, scrubLine }
