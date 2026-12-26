// 官方对话模型的本地对账（#60）：真实账号模块和调度器，对照替身收到的请求、模拟账本与界面显示。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import { chat as reply } from './helpers/agent.mjs'
import { call, items, openChat, say } from './helpers/chat.mjs'
import { until } from './helpers/harness.mjs'
import { OFFER, official } from './helpers/official.mjs'

const out = await build({ entryPoints: [path.resolve(import.meta.dirname, '../src/usage.ts')], bundle: true, format: 'esm', write: false, platform: 'neutral' })
const ui = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'))
const piece = (content, finish_reason = null, rest = {}) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }], ...rest }) + '\n\n'
const plain = (content) => ({ text: reply({ content }) })
const streamed = (content) => ({ sse: [piece(content), piece('', 'stop', { usage: { prompt_tokens: 90, completion_tokens: 6 } }), 'data: [DONE]\n\n'] })
const probing = (b) => (!b.tools ? plain('OK') : !b.tools.some((x) => x.function.name === 'echo_number') ? null : b.messages.some((m) => m.role === 'tool') ? plain('收到 7') : { text: reply(call('echo_number', { n: 7 })) })

// 先有一个个人服务的对话，再添加官方模型并切换过去。
async function bench(t, answer, { env, credits } = {}) {
  const own = await openChat(t, () => ({ content: '个人服务的回答' }), { env })
  const { w } = own
  const o = await official(t, { credits, answer: (b, n) => probing(b) ?? o.next(b, n) })
  o.next = answer
  const { account, id } = await o.add(w)
  assert.deepEqual(o.count(), { sent: 0, charged: 0, credits: credits ?? 100 }, '添加模型不调用、不扣分')
  const use = async (profile) => {
    await own.use(profile)
    if (!w.data.chatTarget.granted) await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  }
  // 一轮里替身多收到几次、多扣几笔，客户端记了几次。
  const round = async (text) => {
    const before = o.count()
    await say(w, text)
    const now = o.count()
    const op = w.task().operations.at(-1)
    return { sent: now.sent - before.sent, charged: now.charged - before.charged, points: before.credits - now.credits, recorded: op.usage?.requests ?? 0, op, notes: items(w, 'note').map((x) => x.text).join('|') }
  }
  const counts = ({ sent, charged, points, recorded }) => [sent, charged, points, recorded]
  return { own, w, o, id, account, use, round, counts }
}

test('远程检测、普通回答和多轮工具调用：每次请求扣一笔，客户端记录的次数相同', async (t) => {
  let step = 0
  const b = await bench(t, () => [plain('一次收完'), streamed('逐字回答'), { text: reply(call('list_dir', {})) }, { text: reply(call('read_file', { path: 'orders.csv' })) }, streamed('看完了')][step++])
  const { w, o, id, own } = b
  await own.check(id)
  assert.equal(w.data.settings.profiles.find((p) => p.id === id).check.ok, true)
  assert.deepEqual(o.count(), { sent: 3, charged: 3, credits: 85 }, '远程检测最多三次，与添加时的说明一致')
  await b.use(id)
  assert.deepEqual(b.counts(await b.round('你好')), [1, 1, 5, 1])
  assert.equal(items(w, 'assistant').at(-1).text, '一次收完')
  assert.deepEqual(b.counts(await b.round('再说一次')), [1, 1, 5, 1])
  const tools = await b.round('看看文件')
  assert.deepEqual(b.counts(tools), [3, 3, 15, 3])
  // 价格表里没有官方模型：不拿 token 折算成金额，也不写成零。
  assert.equal(ui.money(tools.op.usage), null)
  assert.equal(ui.totalMoney([tools.op]).text, '金额未知')
  assert.ok(o.ledger.every((x) => x.status === 'done'))
  assert.equal((await b.account('status')).user.credits, 60)
})

test('流式中断和超时：只发一次、标明可能已计费，不自动重发；用户重试才是新的一笔', async (t) => {
  let step = 0
  const b = await bench(t, () => [{ sse: [piece('说到一半')], drop: true }, null, { status: 502, text: '{"error":"上游状态未知，请先核对积分记录"}' }, plain('重试成功')][step++], { env: { CORVIX_AGENT_LIMITS: JSON.stringify({ requestMs: 600 }) } })
  const { w, o, id } = b
  await b.own.check(id)
  await b.use(id)
  const cut = await b.round('一')
  assert.deepEqual(b.counts(cut), [1, 1, 5, 1])
  assert.match(cut.notes, /可能已经处理并计费/)
  assert.deepEqual([items(w, 'assistant').at(-1).text, items(w, 'assistant').at(-1).tone], ['说到一半', 'partial'])
  const late = await b.round('二')
  assert.deepEqual(b.counts(late), [1, 1, 5, 1])
  assert.match(late.notes, /没有完成，已停止。有一次请求没收到完整回复，服务端可能已经处理并计费/)
  const lost = await b.round('三')
  assert.deepEqual(b.counts(lost), [1, 1, 5, 1])
  assert.match(lost.notes, /HTTP 502 · .*请先核对积分记录/)
  for (const x of [cut, late, lost]) {
    assert.equal(x.op.usage.estimated, true)
    assert.equal(ui.totalMoney([x.op]).text, '金额未知')
  }
  assert.deepEqual(o.ledger.slice(-3).map((x) => x.status), ['pending', 'pending', 'pending'])
  const sent = o.count().sent
  await new Promise((r) => setTimeout(r, 800))
  assert.equal(o.count().sent, sent, '等待期间没有补发')
  assert.deepEqual(b.counts(await b.round('四')), [1, 1, 5, 1])
  assert.equal(o.ledger.at(-1).status, 'done')
})

test('余额不足：拒绝的请求不算发生费用；工具调用中途不足就停下，个人服务照常且不经过官方入口', async (t) => {
  const b = await bench(t, () => ({ text: reply(call('list_dir', {})) }), { credits: 4 * OFFER.points })
  const { w, o, id, own } = b
  await own.check(id)
  await b.use(id)
  const mid = await b.round('看看文件')
  // 第一次受理，第二次因余额不足被拒绝：收到两次，只扣一笔。
  assert.deepEqual(b.counts(mid), [2, 1, 5, 1])
  assert.match(mid.notes, /HTTP 409 · .*余额不足/)
  const none = await b.round('再试')
  assert.deepEqual(b.counts(none), [1, 0, 0, 0])
  assert.equal(ui.totalMoney([none.op]), null)
  assert.equal(o.state.credits, 0)

  const before = o.count()
  const n = own.seen.length
  await b.use(own.profile)
  await say(w, '换回自己的服务')
  assert.equal(items(w, 'assistant').at(-1).text, '个人服务的回答')
  assert.equal(own.seen.length, n + 1)
  assert.deepEqual(o.count(), before)
  // 两边各用各的 Key，官方授权不会发给个人服务，反过来也一样。
  assert.ok(o.requests.every((r) => o.keys.has(r.bearer)))
  assert.ok(own.mock.requests.every((r) => r.headers.authorization === 'Bearer ' + own.key))
  await until(() => !w.task().op)
  assert.ok(![...o.keys].some((k) => JSON.stringify(w.data).includes(k)))
})
