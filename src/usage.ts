// 用量的显示：缓存命中率和金额。折算在 runtime/usage.cjs，这里只负责汇总和写法。
type Source = 'billed' | 'byok' | 'list'
export type Usage = {
  // null：服务没报
  input: number | null
  output: number | null
  cached?: number | null
  // 有的请求没报用量，数里含估算
  estimated?: boolean
  // 发过几次请求；旧记录没有
  requests?: number
  // 实际用的模型；一轮里换过就在 models 里按顺序列出
  model?: string
  models?: string[]
  // 美元。来源见 runtime/usage.cjs
  usd?: number
  priced?: Source
  // 一轮里有几种来源时全部列出
  sources?: Source[]
  // 标准价的核对日期
  asOf?: string
  // 分不清长短上下文，按短档估算
  rough?: boolean
}
// 一次运行里和用量、金额有关的部分
type Run = { usage?: Usage | null; consumed?: number; ended?: number } | null | undefined

// 各自累计输入和输出，任一轮缺数时只将对应的合计标为未知。未发请求或尚在等首份用量的轮次不计。
export function totalTokens(runs: Run[]) {
  let input: number | null = 0
  let output: number | null = 0
  let estimated = false
  let any = false
  for (const run of runs) {
    const u = run?.usage
    if (u?.requests === 0 || (!u && !(run?.consumed && run.ended))) continue
    any = true
    input = input == null || u?.input == null ? null : input + u.input
    output = output == null || u?.output == null ? null : output + u.output
    estimated ||= !!u?.estimated
  }
  return any ? { input, output, estimated } : null
}

// 输入里有多少命中缓存。没报缓存的不参与计算，一个都没报就是 null。
export function hitRate(list: (Usage | null | undefined)[]): string | null {
  const known = list.filter((u): u is Usage => u?.cached != null && !!u.input)
  if (!known.length) return null
  const [hit, input] = known.reduce((a, u) => [a[0] + u.cached!, a[1] + u.input!], [0, 0])
  const rate = (hit / input) * 100
  return rate > 0 && rate < 1 ? '不到 1%' : (rate < 100 ? Math.min(99, Math.round(rate)) : 100) + '%'
}
export const tokens = (n: number | null | undefined, estimated = false) => (n == null ? '未知' : (estimated ? '约 ' : '') + n.toLocaleString())
export function dollars(usd: number): string {
  if (usd === 0) return '$0'
  if (usd < 0.0001) return '不到 $0.0001'
  return '$' + (usd >= 0.1 ? usd.toFixed(2) : String(Number(usd.toPrecision(2))))
}
export type Money = { text: string; title: string }
const listed = (dates: string[]) => '按 OpenAI 公布的标准价折算（' + dates.join('、') + ' 核对，写入缓存按 30 分钟档），不是实际扣费。订阅费用以账单为准'
const POINTS = 'Corvix 官方模型按请求计分，扣分请查积分流水，美元金额不含积分'
const ROUGH = '其中有的只知道整轮合计，按短上下文档估算，实际可能更高'
const BILLED = 'OpenRouter 报的实际扣费'
const BYOK = 'OpenRouter 报的扣费加上游费用的估算合计。上游用的是你自己的 Key，以那边的账单为准'
const from = (list: Usage[]) => new Set(list.flatMap((u) => u.sources ?? [u.priced ?? 'list']))
const label = (list: Usage[]) => (from(list).has('list') ? '等值' : from(list).has('byok') ? '估算' : '扣费') + (list.some((u) => u.rough) ? '约 ' : ' ')
// 列出用到的每种来源。
function explain(list: Usage[]): string[] {
  const kinds = from(list)
  const dates = new Set(list.filter((u) => from([u]).has('list')).map((u) => u.asOf ?? '日期未知'))
  const parts = [dates.size > 0 && listed([...dates]), list.some((u) => u.rough) && ROUGH, kinds.has('byok') && BYOK, kinds.has('billed') && BILLED].filter((x): x is string => !!x)
  return kinds.size > 1 ? ['合计里有几种来源：' + parts[0], ...parts.slice(1)] : parts
}
// 一轮的金额。算不出就是 null。
export function money(u?: Usage | null): Money | null {
  if (u?.usd == null) return null
  const who = u.priced === 'list' && ([...new Set(u.models)].join('、') || u.model)
  return { text: label([u]) + dollars(u.usd), title: (who ? who + ' ' : '') + [...explain([u]), POINTS].join('。') }
}
// 几轮加在一起。发出去过、已经结束、却算不出金额的轮数单独说明，不当成零；没发出去的不算。
export function totalMoney(runs: Run[]): Money | null {
  const known = runs.flatMap((o) => (o?.usage?.usd != null ? [o.usage] : []))
  const missing = runs.filter((o) => o?.consumed && o.ended && o.usage?.usd == null && o.usage?.requests !== 0).length
  if (!known.length && !missing) return null
  const why = '没有金额的原因：这一轮是旧版本记录的，或者服务没报全用量、价格表里没有这个模型'
  if (!known.length) return { text: '金额未知', title: why + '。' + POINTS }
  const sum = known.reduce((n, u) => n + u.usd!, 0)
  return { text: label(known) + dollars(sum) + (missing ? '，另有 ' + missing + ' 轮未知' : ''), title: [...explain(known), ...(missing ? [why] : []), POINTS].join('。') }
}
