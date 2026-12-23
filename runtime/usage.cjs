// 用量和金额：统一各家返回的字段，折算成美元。
// 金额的来源，界面上分开写：
//   billed  服务自己报的实际扣费。目前只认 OpenRouter，它的 usage.cost 明确是从账户扣的美元。
//   byok    用自己的上游 Key 走 OpenRouter：手续费加它估算的上游费用，上游实际怎么收不知道。
//   list    按 OpenAI 公布的标准价折算的等值。Codex 用的是订阅，这不是账单。
// 缺少折算需要的数、或者价格表里没有的模型，都不猜，金额为空。

// 每百万 tokens 的美元标准价：[输入, 命中缓存的输入, 输出]。缓存价为空表示没有折扣。
// 来源 https://developers.openai.com/api/docs/pricing 的 Standard 一栏，2026-12-22 核对。改价后连同日期一起更新。
const AS_OF = '2026-12-22'
// 5.6 及以后：写入缓存另外收费；长上下文加价。
const CURRENT = {
  'gpt-6.3-astra': [8, 0.4, 40],
  'gpt-6.2-astra': [8, 0.4, 40],
  'gpt-6-astra': [10, 1, 50],
  'gpt-6.2-sol': [2, 0.1, 10],
  'gpt-6.1-sol': [2, 0.1, 10],
  'gpt-6-sol': [2, 0.2, 10],
  'gpt-6.1-terra': [1, 0.05, 5],
  'gpt-6-luna': [0.1, 0.01, 0.5],
  'gpt-5.6-sol': [5, 0.5, 30],
  'gpt-5.6-terra': [2, 0.2, 12],
  'gpt-5.6-luna': [0.2, 0.02, 1.2],
}
// 长上下文加价，写入缓存不另收费。
const TIERED = {
  'gpt-5.5': [5, 0.5, 30],
  'gpt-5.5-pro': [30, null, 180],
  'gpt-5.4': [2.5, 0.25, 15],
  'gpt-5.4-pro': [30, null, 180],
}
// 只有一档价格。
const FLAT = {
  'gpt-5.4-mini': [0.75, 0.075, 4.5],
  'gpt-5.4-nano': [0.2, 0.02, 1.25],
  'gpt-5.3-codex': [1.75, 0.175, 14],
  'gpt-5.2': [1.75, 0.175, 14],
  'gpt-5.2-pro': [21, null, 168],
  'gpt-5.1': [1.25, 0.125, 10],
}
// 单次请求的输入超过这个数，整次按长上下文价：输入、缓存、写入两倍，输出一倍半。
const LONG = 272000
// 写入缓存按输入价的倍数收。30 分钟档是默认值，Corvix 不会要求 12 小时档。
const WRITE = 1.25

const count = (x) => (Number.isFinite(x) && x >= 0 ? x : null)

function find(model) {
  const id = String(model ?? '').replace(/^openai\//, '')
  for (const table of [CURRENT, TIERED, FLAT]) if (Object.hasOwn(table, id)) return { price: table[id], writes: table === CURRENT, tiers: table !== FLAT }
  return null
}

// 一次请求按标准价折算。written 是写入缓存的部分，和 cached 一样都算在 input 里面。
// size：用来判断长上下文的单次输入量；null 表示分不清是几次请求，这时分档的模型不折算。
function listPrice(model, { input, cached, written, output }, size = input) {
  const m = find(model)
  if (!m || count(input) === null || count(output) === null) return null
  const [base, discount, out] = m.price
  if ((discount !== null && count(cached) === null) || (m.writes && count(written) === null)) return null
  const hit = count(cached) ?? 0
  const put = count(written) ?? 0
  if (hit + put > input) return null
  if (m.tiers && size === null) return null
  const [x, y] = m.tiers && size > LONG ? [2, 1.5] : [1, 1]
  return ((input - hit - put) * base * x + hit * (discount ?? base) * x + put * base * (m.writes ? WRITE : 1) * x + output * out * y) / 1e6
}

const isOpenRouter = (url) => {
  try {
    return /(^|\.)openrouter\.ai$/.test(new URL(url).hostname)
  } catch {
    return false
  }
}
// 服务报的费用：{ usd, source }，没有就是 null。
function billed(u, url) {
  const cost = isOpenRouter(url) ? count(u?.cost) : null
  if (cost === null) return null
  if (!u.is_byok) return { usd: cost, source: 'billed' }
  const upstream = count(u.cost_details?.upstream_inference_cost)
  return upstream === null ? null : { usd: cost + upstream, source: 'byok' }
}

// 把一轮里的多次请求加起来。任何一次缺某个数，这一轮的那一项就不当成确定值，不拿一部分冒充全部。
function meter() {
  const KEYS = ['input', 'cached', 'output', 'reasoning', 'usd']
  const sum = Object.fromEntries(KEYS.map((k) => [k, 0]))
  const known = Object.fromEntries(KEYS.map((k) => [k, true]))
  const models = []
  const sources = new Set()
  let requests = 0
  let guessed = false
  // 只用来判断 token 上限：没报用量的按估算算，和展示的数分开。
  let limit = 0
  const add = (key, value) => {
    if (count(value) === null) known[key] = false
    else sum[key] += value
  }
  // 数不完整：命中率和金额不当成确定值，token 数标成“约”。
  const unsure = () => {
    guessed = true
    known.cached = known.reasoning = known.usd = false
  }
  return {
    // step：{ input, cached, written, output, reasoning }，没报的是 null。paid 是服务报的费用，没有就按标准价折算。
    // list：这一份用量涉及的模型；不止一个就分不清各占多少，不折算。listed：模型顺序另外记过，这里不再记。
    add(step, { models: list = [''], paid = null, size, listed = false } = {}) {
      requests++
      const ids = list.map((x) => String(x).slice(0, 200))
      if (!listed) this.name(ids)
      limit += (count(step.input) ?? 0) + (count(step.output) ?? 0)
      add('input', step.input)
      add('output', step.output)
      // 没有输入总量，或者命中的比输入还多，都算不出比例。
      add('cached', count(step.input) !== null && step.cached <= step.input ? step.cached : null)
      add('reasoning', step.reasoning)
      add('usd', paid ? paid.usd : new Set(ids).size === 1 ? listPrice(ids[0], step, size) : null)
      sources.add(paid ? paid.source : 'list')
    },
    // 记下用过的模型，相邻重复的合并。
    name(ids) {
      for (const id of ids) if (id && models.at(-1) !== id) models.push(id)
    },
    // chat completions 的一次回复。guess：没报用量时的估算，只有内置智能体给。
    chat(u, { url, model, guess = null }) {
      const input = count(u?.prompt_tokens)
      const output = count(u?.completion_tokens)
      const step = {
        input,
        cached: count(u?.prompt_tokens_details?.cached_tokens) ?? count(u?.prompt_cache_hit_tokens),
        written: count(u?.prompt_tokens_details?.cache_write_tokens),
        output,
        reasoning: count(u?.completion_tokens_details?.reasoning_tokens),
      }
      this.add(step, { models: [model], paid: billed(u, url) })
      if (!guess || (input !== null && output !== null)) return
      // 展示时补上估算值，并标明是估算。
      guessed = true
      for (const [key, value] of [['input', input], ['output', output]])
        if (value === null) {
          sum[key] += guess[key] ?? 0
          limit += guess[key] ?? 0
          known[key] = true
        }
    },
    // 请求可能已经发出，但没收到用量：数和金额都不完整。
    miss() {
      requests++
      unsure()
    },
    // 收到的累计数对不上。
    doubt: unsure,
    get tokens() {
      return limit
    },
    total() {
      const value = (key) => (requests && known[key] ? sum[key] : null)
      const usd = value('usd')
      const priced = ['list', 'byok', 'billed'].find((x) => sources.has(x))
      return {
        input: requests ? value('input') : 0,
        cached: value('cached'),
        output: requests ? value('output') : 0,
        reasoning: value('reasoning'),
        requests,
        ...(guessed ? { estimated: true } : {}),
        ...(models.length ? { model: models.at(-1) } : {}),
        ...(models.length > 1 ? { models } : {}),
        ...(usd === null ? {} : { usd, priced, ...(sources.size > 1 ? { sources: [...sources] } : {}), ...(priced === 'list' ? { asOf: AS_OF } : {}) }),
      }
    },
  }
}

// Codex 对话一轮的用量。它只通知会话的累计数，可能重复、迟到、漏掉或乱序，所以整轮收完再算。
//   events    按到达顺序：{ total, last } 是本轮的累计和最近一次请求，{ model } 是开始时的模型和之后的改派
//   history   别的轮次的累计 { turn, total }，接续会话时会收到
//   previous  这个会话上一轮的编号，用来确认哪条历史累计才是本轮的起点
//   fresh     新开的会话，从零开始
// 对不上的地方不猜：token 数标成“约”，命中率和金额留空。
const PARTS = ['inputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'outputTokens', 'reasoningOutputTokens']
// 通知里没有的项保持没有，不拿它算出 NaN：缺思考数或写入数时，别的数照样能确定。
const minus = (a, b) => Object.fromEntries(PARTS.map((k) => [k, a[k] === undefined ? undefined : a[k] - (b[k] ?? 0)]))
const same = (a, b) => PARTS.every((k) => (a[k] ?? 0) === (b[k] ?? 0))
const covers = (a, b) => PARTS.every((k) => (a[k] ?? 0) >= (b[k] ?? 0))
const size = (x) => x.inputTokens + x.outputTokens
function threadUsage({ events, history = [], previous = '', fresh = false }) {
  // 每个累计数只留第一次到达的那条，记下当时已经出现过哪些模型。
  const models = []
  const marks = []
  for (const e of events) {
    if (e.model !== undefined) models.push(e.model)
    else if (!marks.some((x) => same(x.total, e.total))) marks.push({ ...e, at: marks.length, upto: models.length })
  }
  if (!marks.length) return null
  // 累计数只增不减，从小到大就是真实顺序，与到达顺序无关。
  marks.sort((a, b) => size(a.total) - size(b.total))
  const m = meter()
  // 起点：新会话是零；接续的会话以上一轮的末值为准，没有就从第一条倒推。
  const zero = Object.fromEntries(PARTS.map((k) => [k, 0]))
  const back = minus(marks[0].total, marks[0].last)
  const confirmed = history.filter((x) => previous && x.turn === previous).sort((a, b) => size(b.total) - size(a.total))[0]?.total
  let base = fresh ? zero : (confirmed ?? back)
  // 倒推出来的起点，只有正好是零或等于某条历史累计，才能确定前面没有漏掉请求。
  if (!fresh && base === back && !same(back, zero) && !history.some((x) => same(x.total, back))) m.doubt()
  if (!covers(marks[0].total, base)) {
    base = back
    m.doubt()
  }
  // 界面上的模型顺序照实际改派来，和每一步怎么折算无关。
  m.name(models.map((x) => String(x).slice(0, 200)))
  const only = new Set(models).size === 1
  let before = -1
  let used = 0
  for (const x of marks) {
    const step = minus(x.total, base)
    // 每一步都应该不小于它自己报的最近一次请求，否则中间重置过或者数不对。
    if (!covers(x.total, base) || !covers(step, x.last)) m.doubt()
    const single = same(step, x.last)
    const inOrder = x.at > before
    // 只有一次请求、又按顺序到达的，用当时的模型；否则可能跨了几个模型，全部列出，由 meter 判断能不能折算。
    const ids = only ? [models[0]] : single && inOrder ? [models[x.upto - 1]] : inOrder ? models.slice(Math.max(0, used - 1), x.upto) : models
    // 漏了通知时一步里不止一次请求：合起来没到长上下文的线就不影响折算，否则分不清档位。
    m.add(
      { input: step.inputTokens, cached: step.cachedInputTokens, written: step.cacheWriteInputTokens, output: step.outputTokens, reasoning: step.reasoningOutputTokens },
      { listed: true, models: ids, size: single || step.inputTokens <= LONG ? step.inputTokens : null },
    )
    base = x.total
    before = Math.max(before, x.at)
    used = Math.max(used, x.upto)
  }
  return m.total()
}

// Codex 单个任务只报整轮合计，也不说用了哪个模型：设置里指定过模型才折算。
// 合计没超过长上下文的线，每次请求就都没超过；超过了分不清，按短档估算并标明，实际可能更高。
function settle(usage, tool) {
  if (!usage || tool?.name === 'agent' || tool?.name === 'claude' || !tool?.model) return usage
  const known = { ...usage, model: tool.model }
  const rough = !!find(tool.model)?.tiers && usage.input > LONG
  const usd = listPrice(tool.model, usage, rough ? 0 : undefined)
  return usd === null ? known : { ...known, usd, priced: 'list', asOf: AS_OF, ...(rough ? { rough: true } : {}) }
}

// 出错的回复要不要当成“可能已经执行并收费”：网关类错误（5xx）和 408 不知道上游做没做；其余 4xx 是明确拒绝。
const unsureStatus = (status) => status >= 500 || status === 408
// 连接都没建立起来，请求肯定没发出去。
const neverSent = (e) => ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(String(e?.cause?.code || e?.code))

module.exports = { unsureStatus, neverSent, threadUsage, AS_OF, LONG, listPrice, billed, meter, settle }
