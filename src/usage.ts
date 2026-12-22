// 用量的显示：缓存命中率和金额。折算在 runtime/usage.cjs，这里只负责汇总和写法。
export type Usage = {
  input: number | null
  output: number | null
  // null 或没有：服务没报
  cached?: number | null
  // 实际用的模型
  model?: string
  // 美元。billed 是服务报的实际扣费，list 是按标准价折算的等值
  usd?: number
  priced?: 'billed' | 'list'
  // 标准价的核对日期
  asOf?: string
}

// 输入里有多少命中缓存。没报缓存的不参与计算，一个都没报就是 null。
export function hitRate(list: (Usage | null | undefined)[]): string | null {
  const known = list.filter((u): u is Usage => u?.cached != null && !!u.input)
  if (!known.length) return null
  const [hit, input] = known.reduce((a, u) => [a[0] + u.cached!, a[1] + u.input!], [0, 0])
  const rate = (hit / input) * 100
  return rate > 0 && rate < 1 ? '不到 1%' : (rate < 100 ? Math.min(99, Math.round(rate)) : 100) + '%'
}
export function dollars(usd: number): string {
  if (usd === 0) return '$0'
  if (usd < 0.0001) return '不到 $0.0001'
  return '$' + (usd >= 0.1 ? usd.toFixed(2) : String(Number(usd.toPrecision(2))))
}
const SOURCE = {
  billed: 'OpenRouter 报的实际扣费',
  list: (asOf?: string) => '按 OpenAI 公布的标准价折算（' + (asOf ?? '日期未知') + ' 核对），不是实际扣费。用订阅登录的 Codex 不按次收费',
}
export type Money = { text: string; title: string }
// 一轮的金额。算不出就是 null。
export function money(u?: Usage | null): Money | null {
  if (u?.usd == null) return null
  return u.priced === 'billed' ? { text: '扣费 ' + dollars(u.usd), title: SOURCE.billed } : { text: '等值 ' + dollars(u.usd), title: (u.model ? u.model + ' ' : '') + SOURCE.list(u.asOf) }
}
// 几轮加在一起。算不出的轮数单独说明，不当成零。
export function totalMoney(list: (Usage | null | undefined)[]): Money | null {
  const used = list.filter((u): u is Usage => !!u && !!(u.input || u.output))
  if (!used.length) return null
  const known = used.filter((u) => u.usd != null)
  const missing = used.length - known.length
  const why = '没有金额的原因：这一轮是旧版本记录的，或者服务没报费用、价格表里也没有这个模型'
  if (!known.length) return { text: '金额未知', title: why }
  const sum = known.reduce((n, u) => n + u.usd!, 0)
  const listed = known.find((u) => u.priced !== 'billed')
  const both = listed && known.some((u) => u.priced === 'billed')
  return {
    text: (listed ? '等值 ' : '扣费 ') + dollars(sum) + (missing ? '，另有 ' + missing + ' 轮未知' : ''),
    title: [listed ? SOURCE.list(listed.asOf) : SOURCE.billed, both ? '其中一部分是 ' + SOURCE.billed : '', missing ? why : ''].filter(Boolean).join('。'),
  }
}
