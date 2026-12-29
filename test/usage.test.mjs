// 缓存命中率和金额：标准价折算、服务报的实际扣费、缺数据时不猜。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { setup } from './helpers/agent.mjs'
import { say } from './helpers/chat.mjs'
import { harness, makeRepo, until } from './helpers/harness.mjs'

const { AS_OF, LONG, billed, listPrice, meter, settle, threadUsage } = createRequire(import.meta.url)('../runtime/usage.cjs')
const out = await build({ entryPoints: [path.resolve(import.meta.dirname, '../src/usage.ts')], bundle: true, format: 'esm', write: false, platform: 'neutral' })
const ui = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'))
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' ≠ ' + b)
const OR = 'https://openrouter.ai/api/v1/chat/completions'

test('标准价折算：命中、写入、普通输入分开计价；超过 27.2 万输入整次按长上下文价', () => {
  const step = (input, cached = 0, written = 0, output = 0) => ({ input, cached, written, output })
  near(listPrice('gpt-6.3-astra', step(24502, 0, 0, 32)), 0.197296)
  near(listPrice('gpt-6.3-astra', step(12000, 4000, 7000, 10)), 0.08)
  near(listPrice('openai/gpt-6.2-sol', step(1000)), 0.002)
  near(listPrice('gpt-6.3-astra', step(LONG)), 2.176)
  near(listPrice('gpt-6.3-astra', step(LONG + 1)), 4.352016)
  near(listPrice('gpt-6.3-astra', step(300000, 100000, 50000, 1000)), (150000 * 16 + 100000 * 0.8 + 50000 * 20 + 60000) / 1e6)
  // 5.6 以前写入缓存不另收费；只有一档价格的不加价；没有缓存价的按输入价。
  near(listPrice('gpt-5.5', step(1000, 0, 1000)), 0.005)
  near(listPrice('gpt-5.3-codex', step(LONG + 1)), ((LONG + 1) * 1.75) / 1e6)
  near(listPrice('gpt-5.5-pro', { input: 100, cached: null, written: null, output: 0 }), 0.003)
})

test('缺少折算需要的数就不报金额：缓存拆分、写入、分不清档位、拆分比总量还大', () => {
  const u = { input: 1000, cached: 0, written: 0, output: 0 }
  assert.equal(listPrice('gpt-6.3-astra', { ...u, cached: null }), null)
  assert.equal(listPrice('gpt-6.3-astra', { ...u, written: undefined }), null)
  near(listPrice('gpt-5.4', { ...u, written: undefined }), 0.0025)
  assert.equal(listPrice('gpt-6.3-astra', u, null), null)
  near(listPrice('gpt-5.1', u, null), 0.00125)
  assert.equal(listPrice('gpt-6.3-astra', { ...u, cached: 600, written: 600 }), null)
})

test('价格表里没有的模型不猜，名字像内置属性的也不会误命中', () => {
  for (const id of ['', undefined, null, 'fake', 'constructor', '__proto__', 'toString', 'gpt-6.3', 'GPT-6.3-Astra', 'x/openai/gpt-6.3-astra', 'gpt-6.3-astra-law']) assert.equal(listPrice(id, { input: 1, cached: 0, written: 0, output: 1 }), null, String(id))
  for (const bad of [{ input: null, output: 1 }, { input: 1 }, { input: -1, output: 1 }, { input: NaN, output: 1 }, { input: '5', output: 1 }]) assert.equal(listPrice('gpt-6.3-astra', { cached: 0, written: 0, ...bad }), null)
})

test('服务报的费用只认 OpenRouter；用自己的上游 Key 时是估算，缺上游那部分就不写', () => {
  assert.deepEqual(billed({ cost: 0.0012 }, OR), { usd: 0.0012, source: 'billed' })
  assert.deepEqual(billed({ cost: 0 }, OR), { usd: 0, source: 'billed' })
  for (const url of ['https://openrouter.ai.evil.example/v1', 'https://evilopenrouter.ai/v1', 'https://openrouter.ai@evil.example/v1', 'https://api.deepseek.com/v1', 'http://127.0.0.1:9/v1', '不是地址', undefined]) assert.equal(billed({ cost: 5 }, url), null, String(url))
  for (const cost of [null, undefined, -1, NaN, Infinity, '0.1']) assert.equal(billed({ cost }, OR), null)
  assert.deepEqual(billed({ cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: 0.02 } }, OR), { usd: 0.021, source: 'byok' })
  assert.equal(billed({ cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: null } }, OR), null)
})

const run = (...list) => {
  const m = meter()
  for (const [u, model = 'deepseek/x', guess] of list) m.chat(u, { url: OR, model, guess })
  return { ...m.total(), limit: m.tokens }
}
const reply = (more = {}) => ({ prompt_tokens: 1000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 400 }, cost: 0.001, ...more })

test('一轮多次请求：都有才汇总，缺一次就整项留空；几种来源混着时按最不确定的写', () => {
  assert.deepEqual(run([reply()], [reply({ prompt_tokens_details: { cached_tokens: 0 } })]), { input: 2000, cached: 400, output: 20, reasoning: null, requests: 2, model: 'deepseek/x', usd: 0.002, priced: 'billed', limit: 2020 })
  // DeepSeek 官方接口的字段名。
  assert.equal(run([{ prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 64 }]).cached, 64)
  assert.equal(run([reply()], [reply({ prompt_tokens_details: undefined })]).cached, null)
  assert.equal(run([reply()], [reply({ cost: undefined })]).usd, undefined)
  const both = run([reply()], [reply({ cost: undefined, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } }), 'openai/gpt-6.2-sol'])
  assert.deepEqual([both.priced, both.asOf, both.models], ['list', AS_OF, ['deepseek/x', 'openai/gpt-6.2-sol']])
  assert.deepEqual(meter().total(), { input: 0, cached: null, output: 0, reasoning: null, requests: 0 })
})

test('换过模型又换回来，按顺序列出；一轮里有几种来源时都保留', () => {
  const m = meter()
  for (const x of ['A', 'A', 'B', 'A']) m.add({ input: 1, cached: 0, written: 0, output: 1 }, { models: [x] })
  assert.deepEqual([m.total().models, m.total().model], [['A', 'B', 'A'], 'A'])
  const both = run([reply()], [reply({ cost: undefined, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } }), 'openai/gpt-6.2-sol'])
  assert.deepEqual(both.sources, ['billed', 'list'])
  for (const x of ['几种来源', '标准价', '实际扣费']) assert.ok(ui.money(both).title.includes(x), x)
  assert.equal(ui.money(both).text.startsWith('等值 '), true)
})

test('没报的数不当成实测：估算只用于上限和“约”，不算命中率和金额；明确的 0 照常', () => {
  const half = run([{ completion_tokens: 30, prompt_tokens_details: { cached_tokens: 100 } }, 'gpt-6.2-sol', { input: 200, output: 5 }])
  assert.deepEqual([half.input, half.output, half.cached, half.usd, half.estimated, half.limit], [200, 30, null, undefined, true, 230])
  assert.equal(ui.hitRate([half]), null)
  // 复核没有估算：缺的就是未知，不写成 0。
  const review = run([{ completion_tokens: 1 }])
  assert.deepEqual([review.input, review.output, review.estimated], [null, 1, undefined])
  assert.equal(ui.tokens(review.input), '未知')
  assert.equal(ui.tokens(1234, true), '约 1,234')
  const zero = run([{ prompt_tokens: 0, completion_tokens: 0, prompt_tokens_details: { cached_tokens: 0 }, cost: 0 }])
  assert.deepEqual([zero.input, zero.cached, zero.usd], [0, 0, 0])
  // 已明确报费的，缺缓存拆分也保留金额。
  assert.equal(run([reply({ prompt_tokens_details: undefined })]).usd, 0.001)
  // 请求发出去了但没收到用量。
  const m = meter()
  m.chat(reply(), { url: OR, model: 'x' })
  m.miss()
  assert.deepEqual([m.total().input, m.total().estimated, m.total().cached, m.total().usd, m.tokens], [1000, true, null, undefined, 1010])
})

test('Codex 单个任务：没指定模型不猜；合计超过长上下文的线时按短档估算并标明', () => {
  const usage = { input: LONG, cached: 0, written: 0, output: 0, reasoning: 0 }
  assert.deepEqual(settle(usage, { name: 'codex', model: 'gpt-6.3-astra' }), { ...usage, model: 'gpt-6.3-astra', usd: 2.176, priced: 'list', asOf: AS_OF })
  const over = settle({ ...usage, input: LONG + 1 }, { name: 'codex', model: 'gpt-6.3-astra' })
  assert.equal(over.rough, true)
  near(over.usd, 2.176008)
  assert.match(ui.money(over).text, /^等值约 \$2\.18$/)
  assert.match(ui.money(over).title, /按短上下文档估算，实际可能更高/)
  assert.equal(settle({ ...usage, input: LONG + 1 }, { name: 'codex', model: 'gpt-5.3-codex' }).rough, undefined, '只有一档价格的不用估')
  assert.deepEqual(settle(usage, { name: 'codex', model: 'x' }), { ...usage, model: 'x' })
  for (const tool of [{ name: 'codex', model: '' }, undefined, { name: 'agent', model: 'gpt-6.2-sol' }, { name: 'claude', model: 'gpt-6.2-sol' }]) assert.equal(settle(usage, tool), usage)
})

test('显示：命中率和金额的写法', () => {
  assert.equal(ui.hitRate([{ input: 24502, cached: 0, output: 1 }]), '0%')
  assert.equal(ui.hitRate([{ input: 1000, cached: 3, output: 1 }]), '不到 1%')
  assert.equal(ui.hitRate([{ input: 1000, cached: 999, output: 1 }]), '99%')
  assert.equal(ui.hitRate([{ input: 1000, cached: 1000, output: 1 }]), '100%')
  assert.equal(ui.hitRate([{ input: 100, cached: 50, output: 1 }, { input: 900, cached: null, output: 1 }, undefined]), '50%', '没报缓存的不算进去')
  assert.equal(ui.hitRate([{ input: 100, cached: null, output: 1 }, { input: 0, cached: 0, output: 1 }]), null)
  assert.deepEqual([0, 0.00001, 0.0012345, 0.0456, 0.197296, 12.3456].map(ui.dollars), ['$0', '不到 $0.0001', '$0.0012', '$0.046', '$0.20', '$12.35'])
  const list = { input: 1, output: 1, usd: 0.2, priced: 'list', asOf: '2026-12-22', model: 'gpt-6.3-astra' }
  assert.equal(ui.money({ input: 1, output: 1 }), null)
  assert.match(ui.money(list).title, /^gpt-6\.3-astra 按 OpenAI 公布的标准价折算（2026-12-22 核对，写入缓存按 30 分钟档），不是实际扣费/)
  assert.match(ui.money({ ...list, models: ['gpt-6.3-astra', 'gpt-6.2-sol'] }).title, /^gpt-6\.3-astra、gpt-6\.2-sol 按/)
  assert.equal(ui.money({ input: 1, output: 1, usd: 0.01, priced: 'billed' }).text, '扣费 $0.01')
  const byok = ui.money({ input: 1, output: 1, usd: 0.01, priced: 'byok' })
  assert.equal(byok.text, '估算 $0.01')
  assert.match(byok.title, /以那边的账单为准/)
})

test('合计用量按输入和输出分别判断，每一轮都有数才能相加', () => {
  const done = { consumed: 1, ended: 2 }
  const run = (input, output, more) => ({ ...done, usage: { input, output, ...more } })
  const skip = [null, undefined, {}, { consumed: 1 }, { ended: 2 }, run(0, 0, { requests: 0 })]
  assert.equal(ui.totalTokens(skip), null)
  assert.deepEqual(ui.totalTokens([...skip, run(0, 0)]), { input: 0, output: 0, estimated: false })
  assert.deepEqual(ui.totalTokens([run(null, 4), run(3, 0)]), { input: null, output: 4, estimated: false })
  assert.deepEqual(ui.totalTokens([run(5, 7), run(3, null)]), { input: 8, output: null, estimated: false })
  assert.deepEqual(ui.totalTokens([run(5, 7), done]), { input: null, output: null, estimated: false })
  // 旧记录没有派发时间，在途记录已有用量，两者的已报数字都保留。
  assert.deepEqual(ui.totalTokens([{ usage: { input: 3, output: 1 } }, { consumed: 1, usage: { input: 2, output: 4, estimated: true } }]),
    { input: 5, output: 5, estimated: true })
})

test('合计：已知金额不看 token 数；发出去过却算不出的单独说明，没发出去的不算', () => {
  const done = { consumed: 1, ended: 2 }
  const paid = (usd, more = {}) => ({ ...done, usage: { input: null, output: null, usd, priced: 'billed', ...more } })
  const sum = (...list) => ui.totalMoney(list)
  assert.equal(sum(paid(0.071, { input: 100, output: 1 }), { ...done }, paid(0.02)).text, '扣费 $0.091，另有 1 轮未知')
  assert.equal(sum(paid(0), paid(0.01)).text, '扣费 $0.01', '明确的零费用不算未知')
  // 还在运行、被拒绝、授权失效、没发过请求的都不算一轮。
  assert.equal(sum(paid(0.01), { consumed: 1 }, { ended: 2 }, {}, undefined, { ...done, usage: { input: 0, output: 0, requests: 0 } }).text, '扣费 $0.01')
  assert.equal(sum({ consumed: 1 }, undefined), null)
  assert.equal(sum({ ...done, usage: { input: 5, output: 1 } }).text, '金额未知')
  const mixed = sum(paid(0.2, { priced: 'list', asOf: AS_OF }), paid(0.01), paid(0.02, { priced: 'byok' }))
  assert.equal(mixed.text, '等值 $0.23')
  for (const x of ['几种来源', '标准价', '实际扣费', '自己的 Key']) assert.ok(mixed.title.includes(x), x)
  assert.equal(sum(paid(0.01), paid(0.02, { priced: 'byok' })).text, '估算 $0.03')
})

test('Codex 对话：用它报的实际模型折算；重复通知不重复计，接续会话只算本轮，改派后按新模型', async (t) => {
  const h = harness(t, { vars: { FAKE_CODEX_APP: 'model:gpt-6.3-astra' } })
  const w = h.launch()
  await w.ready()
  const repo = makeRepo(t)
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  const one = (40 * 8 + 60 * 0.4 + 10 * 40) / 1e6
  const seen = async (text) => {
    await say(w, text)
    return w.task().operations.at(-1).usage
  }
  const first = await seen('你好，重复通知')
  assert.deepEqual({ ...first, usd: 0 }, { input: 100, cached: 60, output: 10, reasoning: 2, requests: 1, model: 'gpt-6.3-astra', usd: 0, priced: 'list', asOf: AS_OF })
  near(first.usd, one)
  const second = await seen('再来')
  assert.deepEqual([second.input, second.cached], [100, 60])
  near(second.usd, one)
  // 改派之后，改派前的旧通知再来一次，也不会按新模型重算。
  const moved = await seen('改派，旧通知重放')
  assert.deepEqual([moved.input, moved.cached, moved.models], [200, 120, ['gpt-6.3-astra', 'gpt-6.2-sol']])
  near(moved.usd, one + (40 * 2 + 60 * 0.1 + 10 * 10) / 1e6)
  // 累计 100、200、100、200：后两条是旧通知。
  const late = await seen('迟到')
  assert.deepEqual([late.input, late.output, late.cached, late.requests], [200, 20, 120, 2])
  near(late.usd, 2 * one)
  // 变小而且没见过：分不清，数保留，命中率和金额不当成确定值。
  const reset = await seen('重置')
  assert.deepEqual([reset.input, reset.cached, reset.usd], [100, null, undefined])
  const wrote = await seen('写入缓存')
  assert.deepEqual([wrote.input, wrote.cached], [12000, 4000])
  near(wrote.usd, 0.08)
  // 改派前漏了一条：总数对，但那一条该按哪个模型算不知道，不报金额。
  const lost = await seen('改派，漏一条')
  assert.deepEqual([lost.input, lost.cached, lost.usd], [300, 180, undefined])
  assert.deepEqual(lost.models, ['gpt-6.3-astra', 'gpt-6.2-sol'])
  // 接续会话时漏了首条，但历史累计已知，合起来照样算对。
  const skip = await seen('首条缺失')
  assert.deepEqual([skip.input, skip.output], [200, 20])
  near(skip.usd, 2 * one)
  // 接续时本轮的通知先到、还漏了第一条，历史累计最后才到：以上一轮的末值为起点重算。
  await seen('下次历史晚到')
  const behind = await seen('首条缺失')
  assert.deepEqual([behind.input, behind.output, behind.cached, behind.estimated], [200, 20, 120, undefined])
  near(behind.usd, 2 * one)
  // 漏了一条通知，两次合起来过了长上下文的线，分不清各是多少：不报金额。
  const gap = await seen('漏通知')
  assert.deepEqual([gap.input, gap.cached, gap.usd], [300100, 180, undefined])
})

// 每次请求：输入 100、命中 60、写入 0、输出 10。n 是累计了几次。
const at = (n) => ({ inputTokens: 100 * n, cachedInputTokens: 60 * n, cacheWriteInputTokens: 0, outputTokens: 10 * n, reasoningOutputTokens: 0 })
const got = (n) => ({ total: at(n), last: at(1) })
const A = { model: 'gpt-6.3-astra' }
const B = { model: 'gpt-6.2-sol' }
const [a, b] = [0.000744, 0.000186]
for (const [name, args, input, usd, more = {}] of [
  ['接续：本轮先到且漏了第一条，历史后到', { events: [A, got(6)], history: [{ turn: 'p', total: at(4) }], previous: 'p' }, 200, 2 * a],
  ['接续：较早的历史先到，上一轮的后到', { events: [A, got(3)], history: [{ turn: 'x', total: at(1) }, { turn: 'p', total: at(2) }], previous: 'p' }, 100, a],
  ['接续：同一条历史重复', { events: [A, got(3)], history: [{ turn: 'p', total: at(2) }, { turn: 'p', total: at(2) }], previous: 'p' }, 100, a],
  ['接续：不知道上一轮编号，但倒推正好对上历史', { events: [A, got(3)], history: [{ turn: 'x', total: at(2) }] }, 100, a],
  ['接续：没有历史通知，只能倒推', { events: [A, got(3)] }, 100, undefined, { estimated: true, cached: null }],
  ['接续：只收到更早的历史，中间差一次说不清', { events: [A, got(4)], history: [{ turn: 'x', total: at(2) }], previous: 'p' }, 100, undefined, { estimated: true, cached: null }],
  ['接续：上一轮还没有用量', { events: [A, got(1)] }, 100, a],
  ['新会话：本轮通知乱序，中间那条最后到', { events: [A, got(1), got(3), got(2)], fresh: true }, 300, 3 * a, { estimated: undefined }],
  ['接续后改派：历史晚到不影响各按各的价', { events: [A, got(3), B, got(4)], history: [{ turn: 'p', total: at(2) }], previous: 'p' }, 200, a + b, { models: [A.model, B.model] }],
  ['漏了改派前的一条：只留 token 数', { events: [A, got(1), B, got(3)], fresh: true }, 300, undefined, { models: [A.model, B.model] }],
  ['漏了中间那个模型的：换回来也照实列', { events: [A, got(1), B, A, got(3)], fresh: true }, 300, undefined, { models: [A.model, B.model, A.model], model: A.model }],
  ['有改派时乱序到达：分不清属于哪个模型', { events: [A, got(1), B, got(3), got(2)], fresh: true }, 300, undefined, { models: [A.model, B.model], cached: 180 }],
  ['上一轮的末值比本轮还大：不可信', { events: [A, got(2)], history: [{ turn: 'p', total: at(5) }], previous: 'p' }, 100, undefined, { estimated: true }],
  ['旧版没有写入缓存这一项', { events: [A, { total: { ...at(1), cacheWriteInputTokens: undefined }, last: { ...at(1), cacheWriteInputTokens: undefined } }], fresh: true }, 100, undefined, { cached: 60, estimated: undefined }],
  ['没有写入数，但这个模型写入不另收费', { events: [{ model: 'gpt-5.3-codex' }, { total: { ...at(1), cacheWriteInputTokens: undefined }, last: { ...at(1), cacheWriteInputTokens: undefined } }], fresh: true }, 100, 0.0002205, { cached: 60 }],
  ['没有思考数，不影响别的', { events: [A, { total: { ...at(1), reasoningOutputTokens: undefined }, last: { ...at(1), reasoningOutputTokens: undefined } }], fresh: true }, 100, a, { cached: 60, reasoning: null }],
])
  test('Codex 一轮用量 · ' + name, () => {
    const u = threadUsage(args)
    assert.equal(u.input, input)
    assert.equal(u.output, input / 10)
    if (usd === undefined) assert.equal(u.usd, undefined)
    else near(u.usd, usd)
    for (const [k, v] of Object.entries(more)) assert.deepEqual(u[k], v, k)
  })

test('Codex 一轮用量 · 没有通知就没有用量', () => assert.equal(threadUsage({ events: [A] }), null))

test('Codex 新会话漏了第一条通知：从零算起，不当成旧会话的用量', async (t) => {
  const h = harness(t, { vars: { FAKE_CODEX_APP: 'model:gpt-6.3-astra' } })
  const w = h.launch()
  await w.ready()
  const repo = makeRepo(t)
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '首条缺失')
  const u = w.task().operations.at(-1).usage
  assert.deepEqual([u.input, u.output, u.cached], [200, 20, 120])
  near(u.usd, 0.001488)
})

for (const [name, second, want] of [
  ['网关错误', { status: 504, text: 'gateway' }, { cached: null, usd: undefined, requests: 2, estimated: true }],
  ['明确拒绝', { status: 429, text: 'slow down' }, { cached: 60, requests: 1, estimated: undefined }],
])
  test('第二次请求返回' + name + '：' + (want.requests === 2 ? '不把第一次的用量当成整轮' : '没有执行，第一次的照算'), async (t) => {
    const usage = { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 0 } }
    let n = 0
    const { w, mock } = await setup(t, [{ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_dir', arguments: '{"path":"."}' } }] }], {
      wrap: (serve) => (body) => {
        const r = serve(body)
        if (!JSON.parse(body).tools?.some((x) => x.function.name === 'finish')) return r
        return ++n === 1 ? { ...r, text: JSON.stringify({ ...JSON.parse(r.text), usage }) } : second
      },
    })
    await w.command('preview', { item: 'implement' })
    await w.command('approve')
    await until(() => w.task().operations.some((o) => o.ended))
    assert.equal(n, 2, '不为了统计重发请求')
    const u = w.task().operations.at(-1).usage
    assert.equal(u.input, 100)
    for (const [k, v] of Object.entries(want)) assert.equal(u[k], v, k)
    assert.ok(mock.requests.length >= n)
  })

test('模型服务：缓存命中数进记录；回环地址报的 cost 不当成实际扣费', async (t) => {
  const usage = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 30 }, cost: 9 }
  const { w } = await setup(t, [{ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'finish', arguments: '{"summary":"好了"}' } }] }], {
    wrap: (serve) => (body) => {
      const r = serve(body)
      return { ...r, text: JSON.stringify({ ...JSON.parse(r.text), usage }) }
    },
  })
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await until(() => w.task().operations.some((o) => o.ended))
  const u = w.task().operations.at(-1).usage
  assert.deepEqual([u.input, u.cached, u.output, u.model, u.usd], [100, 30, 20, 'agent-m', undefined])
})

test('Agent Teams · 合成并发用量需要逐会话回执，缺项不当作零或账单', () => {
  // 假设每个会话 2,000 个输入和 500 个输出 token，刻意不假定收费标准及并行折扣。
  const turn = () => ({ consumed: 1, ended: 2, usage: settle({ input: 2000, output: 500 }, {name:'claude',model:'sonnet'}) })
  for (const [members, total] of [[0,2500],[2,7500],[4,12500]]) {
    const receipts = Array.from({length:1 + members},turn)
    const usage = ui.totalTokens(receipts)
    assert.equal(usage.input + usage.output,total)
    assert.equal(ui.totalMoney(receipts).text,'金额未知')
  }
  const missing = [turn(),{consumed:1,ended:2}]
  assert.deepEqual(ui.totalTokens(missing),{input:null,output:null,estimated:false})
  assert.equal(ui.totalMoney(missing).text,'金额未知')
})
