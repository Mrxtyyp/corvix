// 用量和金额：统一各家返回的字段，折算成美元。
// 金额有两种来源，界面上分开写：
//   billed  服务自己报的实际扣费。目前只认 OpenRouter，它的 usage.cost 明确是从账户扣的美元。
//   list    按 OpenAI 公布的标准价折算的等值。Codex 用的是订阅，这不是账单。
// 价格表里没有的模型不猜，金额为空。

// 每百万 tokens 的美元标准价：[输入, 命中缓存的输入, 输出]。没有缓存价的，缓存部分按输入价算。
// 来源 https://developers.openai.com/api/docs/pricing 的 Standard 一栏，2026-12-22 核对。改价后连同日期一起更新。
const AS_OF = '2026-12-22'
const PRICES = {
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
  'gpt-5.5': [5, 0.5, 30],
  'gpt-5.5-pro': [30, null, 180],
  'gpt-5.4': [2.5, 0.25, 15],
  'gpt-5.4-pro': [30, null, 180],
}
// 只有一档价格的模型，没有长上下文加价。
const FLAT = {
  'gpt-5.4-mini': [0.75, 0.075, 4.5],
  'gpt-5.4-nano': [0.2, 0.02, 1.25],
  'gpt-5.3-codex': [1.75, 0.175, 14],
  'gpt-5.2': [1.75, 0.175, 14],
  'gpt-5.2-pro': [21, null, 168],
  'gpt-5.1': [1.25, 0.125, 10],
}
// 单次请求的输入超过这个数，整次请求按长上下文价：输入和缓存两倍，输出一倍半。
const LONG = 272000

const count = (x) => (Number.isFinite(x) && x >= 0 ? x : null)

// 一次请求按标准价折算；模型不在表里返回 null。size：这次请求的输入总量，用来判断是不是长上下文。
function listPrice(model, { input, cached, output }, size = input) {
  const id = String(model ?? '').replace(/^openai\//, '')
  const price = Object.hasOwn(PRICES, id) ? PRICES[id] : Object.hasOwn(FLAT, id) ? FLAT[id] : null
  if (!price || count(input) === null || count(output) === null) return null
  const hit = Math.min(count(cached) ?? 0, input)
  const long = Object.hasOwn(PRICES, id) && size > LONG
  const [x, y] = long ? [2, 1.5] : [1, 1]
  return ((input - hit) * price[0] * x + hit * (price[1] ?? price[0]) * x + output * price[2] * y) / 1e6
}

const isOpenRouter = (url) => {
  try {
    return /(^|\.)openrouter\.ai$/.test(new URL(url).hostname)
  } catch {
    return false
  }
}
// 服务报的实际扣费。用自己的上游 Key 时，cost 只是 OpenRouter 的手续费，要加上游收的那部分。
function billed(u, url) {
  if (!isOpenRouter(url)) return null
  const cost = count(u?.cost)
  if (cost === null || !u.is_byok) return cost
  const upstream = count(u.cost_details?.upstream_inference_cost)
  return upstream === null ? null : cost + upstream
}

// 把一轮里的多次请求加起来。任何一次缺缓存数或算不出金额，这一轮的对应项就是空，不拿一部分冒充全部。
function meter() {
  const sum = { input: 0, cached: 0, output: 0, reasoning: 0, usd: 0 }
  const known = { cached: true, reasoning: true, usd: true }
  let model = ''
  let priced = ''
  let n = 0
  const add = (key, value) => {
    if (count(value) === null) known[key] = false
    else sum[key] += value
  }
  return {
    // step：{ input, cached, output, reasoning }；usd 有值就是实际扣费，没有就按标准价折算。
    add(step, { model: id = '', usd = null, size } = {}) {
      n++
      model = String(id).slice(0, 200)
      sum.input += count(step.input) ?? 0
      sum.output += count(step.output) ?? 0
      add('cached', step.cached)
      add('reasoning', step.reasoning)
      add('usd', usd ?? (step.guess ? null : listPrice(id, step, size)))
      // 混着两种来源时按“等值”写，不说成实际扣费。
      priced = usd === null || priced === 'list' ? 'list' : 'billed'
    },
    // chat completions 的一次回复。没报用量的用估算值计数，金额不估。
    chat(u, { url, model: id, guess = {} }) {
      const input = count(u?.prompt_tokens)
      const output = count(u?.completion_tokens)
      this.add(
        {
          input: input ?? guess.input ?? 0,
          cached: count(u?.prompt_tokens_details?.cached_tokens) ?? count(u?.prompt_cache_hit_tokens),
          output: output ?? guess.output ?? 0,
          reasoning: count(u?.completion_tokens_details?.reasoning_tokens),
          guess: input === null || output === null,
        },
        { model: id, usd: billed(u, url) },
      )
    },
    get tokens() {
      return sum.input + sum.output
    },
    total() {
      const usd = n && known.usd ? sum.usd : null
      return {
        input: sum.input,
        cached: n && known.cached ? Math.min(sum.cached, sum.input) : null,
        output: sum.output,
        reasoning: n && known.reasoning ? sum.reasoning : null,
        ...(model ? { model } : {}),
        ...(usd === null ? {} : { usd, priced, ...(priced === 'list' ? { asOf: AS_OF } : {}) }),
      }
    },
  }
}

// Codex 单个任务只报整轮合计，也不说用了哪个模型：设置里指定过模型才折算，长短上下文分不清，按标准档算。
function settle(usage, tool) {
  if (!usage || tool?.name === 'agent' || tool?.name === 'claude' || !tool?.model) return usage
  const usd = listPrice(tool.model, usage, 0)
  return usd === null ? { ...usage, model: tool.model } : { ...usage, model: tool.model, usd, priced: 'list', asOf: AS_OF }
}

module.exports = { AS_OF, LONG, listPrice, billed, meter, settle }
