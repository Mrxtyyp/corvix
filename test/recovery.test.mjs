import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import state from '../runtime/state.cjs'
import { KEY, alive, harness, mockReview, until } from './helpers/harness.mjs'
import { openChat, idle } from './helpers/chat.mjs'
import { call, chat } from './helpers/agent.mjs'

// 控制服务端回复的时机，按实际收到的请求核对检测次数，不依赖界面按钮状态。
async function fixture(t, holdAt = 1) {
  const gate = Promise.withResolvers()
  const http = await mockReview(t, async (raw, count) => {
    const b = JSON.parse(raw)
    if (count === holdAt) await gate.promise
    const message = !b.tools ? { content: 'OK' } : b.messages.some(m => m.role === 'tool') ? { content: '7' } : call('echo_number', { n: 7 })
    return { text: chat(message) }
  })
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  const save = (id, models, key) => w.command('settings', { action: 'save-profile', profile: { id, name: '本机', baseUrl: http.base, models }, key })
  await save(undefined, ['one', 'two'], KEY)
  const service = () => w.data.settings.profiles[0]
  const check = (model, expected) => w.command('settings', { action: 'check-profile', profile: service().id, model, confirm: true }, expected)
  await check('one')
  await until(() => http.requests.length === holdAt)
  return { w, h, http, release: gate.resolve, check, service, save }
}

test('同一模型并发只允许一轮，其他模型可单独检测', async t => {
  const { w, http, release, check, service } = await fixture(t)
  try {
    await check('one', /正在检测/)
    await check('two')
    await until(() => service().extra[0].check?.ok)
    assert.equal(http.requests.length, 4)
  } finally { release() }
  await until(() => service().check.ok)
  assert.deepEqual(http.requests.map(r => JSON.parse(r.body).model), ['one', 'two', 'two', 'two', 'one', 'one'])
  await w.close()
})

for (const step of [1, 2]) test('检测第 ' + step + ' 个请求时断开，重启不续发且可重新确认', async t => {
  const { w, h, http, release, service } = await fixture(t, step)
  const id = service().id
  const ending = w.close()
  try {
    await until(() => w.child.exitCode !== null, 3000)
  } finally { release(); await ending }
  const v = h.launch()
  await v.ready()
  const p = () => v.data.settings.profiles[0]
  assert.equal(p().check.stage, '结果未知')
  assert.equal(p().check.ok, false)
  assert.equal(http.requests.length, step)
  await v.command('settings', { action: 'check-profile', profile: id, confirm: true })
  await until(() => p().check.ok)
  assert.equal(http.requests.length, step + 3)
})

test('变更凭据后旧检测不能继续发工具请求，不能覆盖新结果', async t => {
  const { http, release, check, save, service, w } = await fixture(t)
  try {
    await save(service().id, ['one', 'two'], KEY + '-changed')
    await check('one')
    await until(() => service().check?.ok)
  } finally { release() }
  await w.close()
  assert.equal(http.requests.length, 4)
})

test('新检测完成后迟到的确认不重放，换凭据后旧确认不可用', async t => {
  const { w, http, release, service, save } = await fixture(t)
  release()
  await until(() => service().check?.ok)
  const { id, checkBind } = service()
  assert.ok(checkBind)
  const req = { action: 'check-profile', profile: id, model: 'one', confirm: true, checkBind, checkedAt: null }
  await w.command('settings', { ...req, checkedAt: service().check.at, checkBind: undefined }, /重新确认/)
  await w.command('settings', req, /重新确认/)
  await save(id, ['one'], KEY + '-changed')
  await w.command('settings', req, /重新确认/)
  assert.equal(http.requests.length, 3)
})

test('重试只发原轮，未送达的插话重开可找回，转存后才清除', async t => {
  const { w, h, seen } = await openChat(t, (_, i) => i === 1 ? new Promise(() => {}) : { content: '收到' })
  await w.command('chat-send', { text: '原请求' })
  await until(() => seen.length === 1)
  await w.command('chat-send', { text: '保留退回文字' })
  await w.command('stop')
  await idle(w)
  const returned = w.task().chat.unsent
  assert.equal(returned.text, '保留退回文字')
  await w.command('chat-send', { retry: true, bind: w.data.chatTarget.bind })
  await idle(w)
  assert.equal(seen.length, 2)
  assert.doesNotMatch(JSON.stringify(seen[1]), /保留退回文字/)
  assert.deepEqual(w.task().chat.unsent, returned)
  await w.close()
  const v = h.launch()
  await v.ready()
  await v.command('select', { task: w.task().id, history: 0 })
  assert.deepEqual(v.task().chat.unsent, returned)
  await v.command('next-turn', { action: 'add', returned: returned.id, text: returned.text, queueRev: 0 })
  assert.equal(v.task().chat.unsent, undefined)
  assert.equal(seen.length, 2)
})

test('核实后再次中断，失效的批准不得覆盖真正发出过的未知轮次', async t => {
  const { w, h, seen } = await openChat(t, (_, i) => i === 1 ? new Promise(() => {}) : { content: '完成' })
  await w.command('chat-send', { text: '原轮' })
  await until(() => seen.length === 1)
  await w.command('chat-send', { text: '未送达的补充' })
  const { id, op } = w.task()
  await w.close()
  await until(() => !alive(op.pid))
  const reopen = async () => {
    const v = h.launch()
    await v.ready()
    await v.command('select', { task: id, history: 0 })
    return v
  }
  const v = await reopen()
  await v.command('verify')
  await idle(v)
  assert.equal(v.data.chat.retryUnknown, op.id)
  await v.close()
  // 构造重试刚批准、尚未登记派发时退出的本机快照，交给正常恢复逻辑使这笔批准过期。
  const store = state.open(h.root)
  try {
    const task = store.get(id)
    task.op = { id: randomUUID(), kind: 'chat', phase: '已批准', tool: op.tool, approved: Date.now(),
      version: op.version, criteria: op.criteria, hash: op.hash }
    store.save(task, null, 'acquire')
  } finally { store.db.close() }
  const again = await reopen()
  assert.equal(again.task().operations.at(-1).phase, '批准失效')
  assert.equal(again.data.chat.retryUnknown, op.id)
  const target = again.data.chatTarget
  await again.command('chat-send', { retry: true, bind: target.bind }, /重新确认/)
  assert.equal(seen.length, 1)
  await again.command('chat-send', { retry: true, retryOf: op.id, bind: target.bind, model: target.model, confirm: true })
  await idle(again)
  assert.equal(seen.length, 2)
  assert.doesNotMatch(JSON.stringify(seen[1]), /未送达的补充/)
  const returned = again.task().chat.unsent
  assert.equal(returned.text, '未送达的补充')
  await again.command('chat-send', { text: returned.text, returned: 'old' }, /退回的插话已变化/)
  await again.command('chat-send', { text: returned.text, returned: returned.id, bind: target.bind })
  await idle(again)
  assert.equal(seen.length, 3)
  assert.equal(again.task().chat.unsent, undefined)
})
