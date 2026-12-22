// 缓存命中率和金额：标准价折算、服务报的实际扣费、缺数据时不猜。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { setup } from './helpers/agent.mjs'
import { say } from './helpers/chat.mjs'
import { harness, makeRepo, until } from './helpers/harness.mjs'

const { AS_OF, LONG, billed, listPrice, meter, settle } = createRequire(import.meta.url)('../runtime/usage.cjs')
const out = await build({ entryPoints: [path.resolve(import.meta.dirname, '../src/usage.ts')], bundle: true, format: 'esm', write: false, platform: 'neutral' })
const ui = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'))
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, a + ' ≠ ' + b)
const OR = 'https://openrouter.ai/api/v1/chat/completions'

test('标准价折算：缓存部分按缓存价，超过 27.2 万输入整次按长上下文价', () => {
  near(listPrice('gpt-6.3-astra', { input: 24502, cached: 0, output: 32 }), 0.197296)
  near(listPrice('gpt-6.3-astra', { input: 1e5, cached: 9e4, output: 1000 }), (1e4 * 8 + 9e4 * 0.4 + 1000 * 40) / 1e6)
  near(listPrice('openai/gpt-6.2-sol', { input: 1000, cached: null, output: 0 }), 0.002)
  near(listPrice('gpt-6.3-astra', { input: LONG, cached: 0, output: 1000 }), (LONG * 8 + 40000) / 1e6)
  near(listPrice('gpt-6.3-astra', { input: LONG + 1, cached: 1000, output: 1000 }), ((LONG - 999) * 16 + 1000 * 0.8 + 60000) / 1e6)
  // 没有长上下文档的模型不加价；没有缓存价的按输入价。
  near(listPrice('gpt-5.3-codex', { input: LONG + 1, cached: 0, output: 0 }), ((LONG + 1) * 1.75) / 1e6)
  near(listPrice('gpt-5.5-pro', { input: 100, cached: 100, output: 0 }), 0.003)
  // 缓存数比输入还大时，不会算出负数。
  near(listPrice('gpt-6.3-astra', { input: 100, cached: 900, output: 0 }), 0.00004)
})

test('价格表里没有的模型不猜，名字像内置属性的也不会误命中', () => {
  for (const id of ['', undefined, null, 'fake', 'constructor', '__proto__', 'toString', 'gpt-6.3', 'GPT-6.3-Astra', 'x/openai/gpt-6.3-astra', 'gpt-6.3-astra-law']) assert.equal(listPrice(id, { input: 1, cached: 0, output: 1 }), null, String(id))
  for (const bad of [{ input: null, output: 1 }, { input: 1 }, { input: -1, output: 1 }, { input: NaN, output: 1 }, { input: '5', output: 1 }]) assert.equal(listPrice('gpt-6.3-astra', bad), null)
})

test('实际扣费只认 OpenRouter；用自己的上游 Key 时加上上游那部分，缺了就不写', () => {
  assert.equal(billed({ cost: 0.0012 }, OR), 0.0012)
  assert.equal(billed({ cost: 0 }, OR), 0)
  for (const url of ['https://openrouter.ai.evil.example/v1', 'https://evilopenrouter.ai/v1', 'https://api.deepseek.com/v1', 'http://127.0.0.1:9/v1', '不是地址', undefined]) assert.equal(billed({ cost: 5 }, url), null, String(url))
  for (const cost of [null, undefined, -1, NaN, Infinity, '0.1']) assert.equal(billed({ cost }, OR), null)
  near(billed({ cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: 0.02 } }, OR), 0.021)
  assert.equal(billed({ cost: 0.001, is_byok: true, cost_details: { upstream_inference_cost: null } }, OR), null)
})

test('一轮多次请求：都有才汇总，缺一次就整项留空；两种来源混着时写成等值', () => {
  const run = (...list) => {
    const m = meter()
    for (const [u, model = 'deepseek/x', url = OR] of list) m.chat(u, { url, model, guess: { input: 50, output: 5 } })
    return m.total()
  }
  const u = (more = {}) => ({ prompt_tokens: 1000, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 400 }, cost: 0.001, ...more })
  assert.deepEqual(run([u()], [u({ prompt_tokens_details: { cached_tokens: 0 } })]), { input: 2000, cached: 400, output: 20, reasoning: null, model: 'deepseek/x', usd: 0.002, priced: 'billed' })
  // DeepSeek 官方接口的字段名。
  assert.equal(run([{ prompt_tokens: 100, completion_tokens: 1, prompt_cache_hit_tokens: 64 }]).cached, 64)
  assert.equal(run([u()], [u({ prompt_tokens_details: undefined })]).cached, null)
  assert.equal(run([u()], [u({ cost: undefined })]).usd, undefined)
  // 没报用量的按估算计数，但不折算金额。
  const guessed = run([undefined, 'gpt-6.2-sol'])
  assert.deepEqual([guessed.input, guessed.output, guessed.cached, guessed.usd], [50, 5, null, undefined])
  const both = run([u()], [u({ cost: undefined }), 'openai/gpt-6.2-sol'])
  assert.deepEqual([both.priced, both.asOf], ['list', AS_OF])
  assert.deepEqual(meter().total(), { input: 0, cached: null, output: 0, reasoning: null })
})

test('Codex 单个任务：设置里指定过模型才折算，没指定不猜', () => {
  const usage = { input: 1e6, cached: 0, output: 0, reasoning: 0 }
  assert.deepEqual(settle(usage, { name: 'codex', model: 'gpt-6.2-sol' }), { ...usage, model: 'gpt-6.2-sol', usd: 2, priced: 'list', asOf: AS_OF })
  assert.deepEqual(settle(usage, { name: 'codex', model: 'x' }), { ...usage, model: 'x' })
  for (const tool of [{ name: 'codex', model: '' }, undefined, { name: 'agent', model: 'gpt-6.2-sol' }, { name: 'claude', model: 'gpt-6.2-sol' }]) assert.equal(settle(usage, tool), usage)
})

test('显示：命中率、金额写法、几轮合计', () => {
  assert.equal(ui.hitRate([{ input: 24502, cached: 0, output: 1 }]), '0%')
  assert.equal(ui.hitRate([{ input: 1000, cached: 3, output: 1 }]), '不到 1%')
  assert.equal(ui.hitRate([{ input: 1000, cached: 999, output: 1 }]), '99%')
  assert.equal(ui.hitRate([{ input: 1000, cached: 1000, output: 1 }]), '100%')
  assert.equal(ui.hitRate([{ input: 100, cached: 50, output: 1 }, { input: 900, cached: null, output: 1 }, undefined]), '50%', '没报缓存的不算进去')
  assert.equal(ui.hitRate([{ input: 100, cached: null, output: 1 }, { input: 0, cached: 0, output: 1 }]), null)
  assert.deepEqual([0, 0.00001, 0.0012345, 0.0456, 0.197296, 12.3456].map(ui.dollars), ['$0', '不到 $0.0001', '$0.0012', '$0.046', '$0.20', '$12.35'])
  const list = { input: 1, output: 1, usd: 0.2, priced: 'list', asOf: '2026-12-22', model: 'gpt-6.3-astra' }
  const paid = { input: 1, output: 1, usd: 0.01, priced: 'billed' }
  const old = { input: 1, output: 1, cached: null }
  assert.equal(ui.money(old), null)
  assert.equal(ui.money(paid).text, '扣费 $0.01')
  assert.match(ui.money(list).title, /^gpt-6\.3-astra 按 OpenAI 公布的标准价折算（2026-12-22 核对），不是实际扣费/)
  assert.equal(ui.totalMoney([paid, paid]).text, '扣费 $0.02')
  assert.equal(ui.totalMoney([list, paid, old, undefined]).text, '等值 $0.21，另有 1 轮未知')
  assert.equal(ui.totalMoney([old]).text, '金额未知')
  assert.equal(ui.totalMoney([undefined, { input: 0, output: 0 }]), null)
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
  assert.deepEqual({ ...first, usd: 0 }, { input: 100, cached: 60, output: 10, reasoning: 2, model: 'gpt-6.3-astra', usd: 0, priced: 'list', asOf: AS_OF })
  near(first.usd, one)
  const second = await seen('再来')
  assert.deepEqual([second.input, second.cached], [100, 60])
  near(second.usd, one)
  const moved = await seen('改派')
  assert.deepEqual([moved.input, moved.model], [200, 'gpt-6.2-sol'])
  near(moved.usd, one + (40 * 2 + 60 * 0.1 + 10 * 10) / 1e6)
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
