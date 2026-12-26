// 价格表逐个模型核对（#65）：期望值按每百万 tokens 的美元单价手工写在这里，不从 runtime/usage.cjs 读取，改价时两边要一起核对。
// 固定用量：输入 100,000，其中命中 20,000、写入 10,000，输出 5,000。普通输入因此是 70,000。
// 期望 = (70,000 × 输入价 + 20,000 × 缓存价 + 10,000 × 写入价 + 5,000 × 输出价) ÷ 1,000,000。
// 长上下文：输入 300,000，拆分和输出不变，普通输入 270,000；分档的模型输入各项 ×2、输出 ×1.5。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const { AS_OF, LONG, listPrice, meter } = createRequire(import.meta.url)('../runtime/usage.cjs')
const out = await build({ entryPoints: [path.resolve(import.meta.dirname, '../src/usage.ts')], bundle: true, format: 'esm', write: false, platform: 'neutral' })
const ui = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'))
const near = (a, b, why) => assert.ok(typeof a === 'number' && Math.abs(a - b) < 1e-9, `${why}：${a} ≠ ${b}`)
const OR = 'https://openrouter.ai/api/v1/chat/completions'
const USE = { input: 100000, cached: 20000, written: 10000, output: 5000 }

// [模型, 输入价, 缓存价, 写入价, 输出价, 是否分长短档]。没有缓存折扣、写入不另收费的，按输入价。
const TABLE = [
  ['gpt-6.3-astra', 8, 0.4, 10, 40, true],
  ['gpt-6.2-astra', 8, 0.4, 10, 40, true],
  ['gpt-6-astra', 10, 1, 12.5, 50, true],
  ['gpt-6.2-sol', 2, 0.1, 2.5, 10, true],
  ['gpt-6.1-sol', 2, 0.1, 2.5, 10, true],
  ['gpt-6-sol', 2, 0.2, 2.5, 10, true],
  ['gpt-6.1-terra', 1, 0.05, 1.25, 5, true],
  ['gpt-6-luna', 0.1, 0.01, 0.125, 0.5, true],
  ['gpt-5.6-sol', 5, 0.5, 6.25, 30, true],
  ['gpt-5.6-terra', 2, 0.2, 2.5, 12, true],
  ['gpt-5.6-luna', 0.2, 0.02, 0.25, 1.2, true],
  ['gpt-5.5', 5, 0.5, 5, 30, true],
  ['gpt-5.5-pro', 30, 30, 30, 180, true],
  ['gpt-5.4', 2.5, 0.25, 2.5, 15, true],
  ['gpt-5.4-pro', 30, 30, 30, 180, true],
  ['gpt-5.4-mini', 0.75, 0.075, 0.75, 4.5, false],
  ['gpt-5.4-nano', 0.2, 0.02, 0.2, 1.25, false],
  ['gpt-5.3-codex', 1.75, 0.175, 1.75, 14, false],
  ['gpt-5.2', 1.75, 0.175, 1.75, 14, false],
  ['gpt-5.2-pro', 21, 21, 21, 168, false],
  ['gpt-5.1', 1.25, 0.125, 1.25, 10, false],
]
for (const [model, input, cached, written, output, tiers] of TABLE)
  test('价格表 · ' + model + '：四项分开计价，长上下文按规则加价', () => {
    near(listPrice(model, USE), (70000 * input + 20000 * cached + 10000 * written + 5000 * output) / 1e6, '短档')
    const [x, y] = tiers ? [2, 1.5] : [1, 1]
    near(listPrice(model, { ...USE, input: 300000 }), ((270000 * input + 20000 * cached + 10000 * written) * x + 5000 * output * y) / 1e6, '长档')
    // 正好在线上仍是短档，多一个 token 才加价。
    near(listPrice(model, { input: LONG, cached: 0, written: 0, output: 0 }), (LONG * input) / 1e6, '线上')
    near(listPrice(model, { input: LONG + 1, cached: 0, written: 0, output: 0 }), ((LONG + 1) * input * x) / 1e6, '过线')
  })

// 一轮里的多次请求。list 是没有报费、按标准价折算的；paid 是 OpenRouter 报了实际扣费的。
const list = (model, more = {}) => [{ prompt_tokens: 100000, completion_tokens: 5000, prompt_tokens_details: { cached_tokens: 20000, cache_write_tokens: 10000 }, ...more }, model]
const paid = (cost, more = {}) => [{ prompt_tokens: 100000, completion_tokens: 5000, prompt_tokens_details: { cached_tokens: 20000 }, cost, ...more }, 'deepseek/x']
const round = (requests, missed = 0) => {
  const m = meter()
  for (const [usage, model] of requests) m.chat(usage, { url: OR, model })
  for (let i = 0; i < missed; i++) m.miss()
  return m.total()
}
const SOL = 0.217 // (70,000×2 + 20,000×0.1 + 10,000×2.5 + 5,000×10) ÷ 1e6
const CODEX = 0.2135 // (70,000×1.75 + 20,000×0.175 + 10,000×1.75 + 5,000×14) ÷ 1e6

for (const [name, requests, missed, want] of [
  ['两个模型各按各的价', [list('gpt-6.2-sol'), list('gpt-5.3-codex')], 0, { usd: SOL + CODEX, priced: 'list', text: /^等值 / }],
  ['同一模型三次请求，合计过线但单次没过，不加价', [list('gpt-6.2-sol'), list('gpt-6.2-sol'), list('gpt-6.2-sol')], 0, { usd: SOL * 3, priced: 'list', text: /^等值 / }],
  ['只有实际扣费', [paid(0.01), paid(0.02)], 0, { usd: 0.03, priced: 'billed', text: /^扣费 / }],
  ['实际扣费和折算混着：不能写成扣费', [paid(0.01), list('gpt-6.2-sol')], 0, { usd: 0.01 + SOL, priced: 'list', sources: ['billed', 'list'], text: /^等值 / }],
  ['其中一个模型没有单价', [list('gpt-6.2-sol'), list('acme/none')], 0, {}],
  ['其中一次没报写入缓存，而这个模型写入另收费', [list('gpt-6.2-sol', { prompt_tokens_details: { cached_tokens: 20000 } })], 0, {}],
  ['其中一次没有返回用量', [paid(0.01), [undefined, 'deepseek/x']], 0, {}],
  ['其中一次发出后没有收到回复', [paid(0.01)], 1, {}],
])
  test('一轮的金额 · ' + name, () => {
    const u = round(requests, missed)
    if (want.usd === undefined) {
      assert.equal(u.usd, undefined, '算不出就留空，不拿一部分冒充全部')
      assert.equal(ui.money(u), null)
      assert.equal(ui.totalMoney([{ consumed: 1, ended: 2, usage: u }]).text, '金额未知')
      return
    }
    near(u.usd, want.usd, name)
    assert.equal(u.priced, want.priced)
    assert.deepEqual(u.sources, want.sources)
    assert.equal(u.asOf, want.priced === 'list' ? AS_OF : undefined, '只有折算的才带核对日期')
    assert.match(ui.money(u).text, want.text)
  })

test('跨核价日保留各轮日期，区分等值、实际扣费与官方积分', () => {
  const usage = round([list('openai/gpt-6.2-sol'), paid(0.01)])
  const old = { ...usage, asOf: '2026-12-22' }
  const total = ui.totalMoney([{ usage: old }, { usage }, { usage: { ...old, asOf: undefined } }])
  for (const part of ['2026-12-22', AS_OF, '日期未知', '标准价', '实际扣费', '积分流水']) {
    assert.ok(total.title.includes(part), part)
  }
  assert.match(ui.money(usage).title, /积分流水/)
  assert.match(ui.totalMoney([{ consumed: 1, ended: 2 }]).title, /积分流水/)
})

test('一轮换模型跨长档，缺单价或缺用量时不能只计前半轮', () => {
  const first = list('openai/gpt-6.2-sol', { prompt_tokens: 300000 })
  const long = (270000 * 4 + 20000 * 0.2 + 10000 * 5 + 5000 * 15) / 1e6
  const usage = round([first, list('gpt-5.3-codex')])
  near(usage.usd, long + CODEX, '按请求分档')
  assert.equal(ui.hitRate([usage]), '10%')
  assert.deepEqual(usage.models, ['openai/gpt-6.2-sol', 'gpt-5.3-codex'])
  for (const second of [list('unknown'), [undefined, 'gpt-5.3-codex']]) {
    assert.equal(ui.money(round([first, second])), null)
  }
})
