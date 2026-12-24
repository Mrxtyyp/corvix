import assert from 'node:assert/strict'
import test from 'node:test'
import '../dev/handoff/core.js'

const { create, developer, reviewer } = globalThis.CorvixHandoff

function deliver(session, from, to) {
  const shown = session.preview()
  assert.equal(shown.from, from)
  assert.equal(shown.to, to)
  assert.equal(shown.bytes, Buffer.byteLength(shown.body))
  const ticket = session.prepare()
  assert.deepEqual(ticket, shown)
  assert.equal(session.prepare(), null)
  assert.equal(session.confirm(ticket), true)
  assert.equal(session.confirm(ticket), false)
  assert.equal(session.state().records.at(-1).body, shown.body)
  return shown.body
}

test('全部首轮组合仅传递勾选项，复核模板不能补回遗漏内容', () => {
  const original = create().state().rows
  for (let mask = 0; mask < 2 ** original.length; mask++) {
    const session = create()
    original.forEach((_, i) => session.select(i, Boolean(mask & (1 << i))))
    if (!mask) {
      assert.equal(session.preview(), null)
      assert.equal(session.prepare(), null)
      assert.equal(session.confirm(null), false)
      continue
    }
    const body = deliver(session, developer, reviewer)
    assert.equal(session.state().phase, 'received')
    assert.equal(session.prepare(), null)
    assert.equal(session.startReturn(), true)
    assert.equal(session.startReturn(), false)
    assert.equal(session.prepare(), null)
    const rows = session.state().rows
    rows.forEach((row, i) => {
      assert.equal(row.checked, false)
      session.select(i, true)
    })
    const reply = session.preview().body
    original.forEach((row, i) => {
      const value = row.path ?? row.text
      const expected = Boolean(mask & (1 << i))
      assert.equal(body.includes(value), expected)
      assert.equal(JSON.stringify(rows).includes(value), expected)
      assert.equal(reply.includes(value), expected)
    })
  }
})

test('交回独立选择、确认和收件，记录顺序固定', () => {
  const session = create()
  assert.equal(session.startReturn(), false)
  const first = deliver(session, developer, reviewer)
  session.startReturn()
  session.select(0, true)
  const cancelled = session.prepare()
  assert.equal(session.cancel(cancelled), true)
  assert.equal(session.confirm(cancelled), false)
  assert.equal(session.state().records.length, 1)
  const reply = deliver(session, reviewer, developer)
  assert.ok(!reply.includes('CSV'))
  assert.ok(!reply.includes('src/'))
  assert.equal(session.state().phase, 'done')
  assert.equal(session.prepare(), null)
  assert.deepEqual(session.state().records.map(record => record.body), [first, reply])
  session.reset()
  assert.deepEqual(session.state(), create().state())
})

test('取消、重置、变更版本或勾选后再还原均不复活旧凭证', () => {
  for (const invalidate of [
    (s, old) => s.cancel(old),
    s => s.reset(),
    s => s.changeVersion(),
    s => { s.select(0, false); s.select(0, true) },
  ]) {
    const session = create()
    const old = session.prepare()
    invalidate(session, old)
    const current = session.prepare()
    assert.ok(current)
    assert.equal(session.confirm(old), false)
    assert.equal(session.cancel(old), false)
    assert.equal(session.confirm({ ...current }), false)
    assert.deepEqual(session.state().records, [])
    assert.equal(session.confirm(current), true)
  }
})

test('交回时版本变化不影响已有收件，旧确认失效且不得替代新确认', () => {
  const session = create()
  const sent = deliver(session, developer, reviewer)
  session.startReturn()
  session.select(0, true)
  const old = session.prepare()
  assert.equal(session.changeVersion(), true)
  const current = session.prepare()
  assert.notEqual(current.version, old.version)
  assert.equal(session.confirm(old), false)
  assert.deepEqual(session.state().records.map(x => x.body), [sent])
  assert.equal(session.confirm(current), true)
  assert.deepEqual(session.state().records.map(x => x.body), [sent, current.body])
  assert.equal(session.changeVersion(), false)
})

test('未知输入、篡改快照和跨实例凭证不能改变白名单载荷', () => {
  const session = create()
  const extra = { thread: 'private', token: 'dummy', write: true, content: 'hidden' }
  const before = session.preview()
  const copy = session.state()
  Object.assign(copy.rows[0], extra, { text: 'injected' })
  copy.records.push(extra)
  for (const key of [-1, 99, '0', extra, NaN]) assert.equal(session.select(key, true), false)
  assert.equal(session.select(2, extra), false)
  const ticket = session.prepare(extra)
  assert.deepEqual(ticket, before)
  assert.deepEqual(Object.keys(ticket).sort(), ['body', 'bytes', 'from', 'to', 'version'])
  assert.throws(() => Object.assign(ticket, extra), TypeError)
  assert.equal(session.confirm({ ...ticket, ...extra }), false)
  assert.equal(session.confirm(create().prepare()), false)
  assert.equal(session.confirm(ticket, extra), true)
  assert.deepEqual(session.state().records, [before])
})
