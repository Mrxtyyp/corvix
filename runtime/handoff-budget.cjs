const LIMIT = 72000
const SEP = '\n\n'
const SHORT = '（略）'
const OMIT = '（对话较长，部分记录已省略。优先保留最近的完整上下文，较早的部分只保留用户说过的话。）'
const RECENT = '（以下是最近的完整记录）'
const RETRY = '最后这一轮没有完成，请接着完成用户最后的要求。'
const join = (parts) => parts.filter(Boolean).join(SEP)

// 输入只含可转交的文字。每轮用户消息（含技能）和回复（含操作说明）各自不可拆分。
// texts 与外来段一一对应，空串表示整段省略。重试需求若可能被裁剪或摘要，则单独交给调用方。
function budgetHandoffs(groups, protectLastUser = groups.at(-1)?.retry) {
  const units = groups.flatMap(({ turns }, index) =>
    turns.map(({ user, answer }) => {
      const label = user ? '【用户】' + user : ''
      return { index, user: label, original: user, answer, full: join([label, answer]) }
    }),
  )
  const headers = groups.map((g) => g.header)
  const render = (parts, i) => join([headers[i], ...parts, groups[i].retry && RETRY])
  const overhead = groups.map((g, i) => render([], i).length)
  const size = () => units.reduce((n, u) => n + (u.full ? SEP.length + u.full.length : 0), overhead.reduce((a, b) => a + b, 0))
  let request
  // 摘要只保留最后两条用户消息。工具中断后每个外来段也会占一个位置，
  // 即便交接没超限，原生历史仍有可能触发摘要。
  const last = protectLastUser && units.findLast((u) => u.user)
  if (last && (last.index < groups.length - 2 || size() > LIMIT)) {
    request = last.original
    last.user = ''
    last.full = last.answer
  }
  const kept = groups.map(() => [])
  if (size() <= LIMIT) {
    for (const u of units) kept[u.index].push(u.full)
    return { texts: kept.map(render), request }
  }

  // 先给最短提示留位，避免说明文字挤掉最近的完整轮次。
  let left = LIMIT - SHORT.length - SEP.length
  if (groups.at(-1).retry) {
    const i = groups.length - 1
    // 保留最近操作的优先级高于段头。只在缩短段头能腾出空间时才替换。
    const latest = units.at(-1)
    const needed = latest?.index === i && latest.full ? SEP.length + latest.full.length : 0
    const brief = '（重试）'
    const savesLatest = overhead[i] + needed > left && join([brief, RETRY]).length + needed <= left
    if (overhead[i] > left || savesLatest) headers[i] = brief
    left -= render([], i).length
  }
  let recent = true
  let boundary
  let mixed = false
  for (const { index, user, full } of units.reverse()) {
    if (!full) continue
    const parts = kept[index]
    let cost = SEP.length + (parts.length || groups[index].retry ? 0 : overhead[index])
    if (cost + full.length > left) recent = false
    const text = recent ? full : user
    if (!recent && boundary && !mixed) cost += RECENT.length + SEP.length
    if (!text || cost + text.length > left) continue
    left -= cost + text.length
    parts.push(text)
    if (recent) boundary = { parts, at: parts.length }
    else if (boundary) mixed = true
  }
  // 同一段里可能同时有早期用户消息和完整轮次。
  if (mixed) boundary.parts.splice(boundary.at, 0, RECENT)
  const texts = kept.map((parts, i) => parts.length || groups[i].retry ? render(parts.reverse(), i) : '')
  const first = texts.findIndex(Boolean)
  if (first < 0) texts[texts.length - 1] = OMIT
  else texts[first] = join([left >= OMIT.length - SHORT.length ? OMIT : SHORT, texts[first]])
  return { texts, request }
}

module.exports = { budgetHandoffs }
