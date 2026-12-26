// 只在本测试进程内分别推进挂钟和经过时间，不改系统时间或实际等待限额。
import assert from 'node:assert/strict'
import test from 'node:test'
import { until } from './helpers/harness.mjs'

test('轮询等待 · 校时快进一分钟不会让下一次就绪的条件提前超时', async t => {
  let wall = 100000, polls = 0
  t.mock.method(Date, 'now', () => wall)
  await until(() => {
    wall += 60000
    return ++polls === 2
  })
  assert.equal(polls, 2)
})

test('轮询等待 · 校时回退不能延长默认等待，显式上限同样有效', async t => {
  let wall = 100000, elapsed = 0
  t.mock.method(Date, 'now', () => wall)
  t.mock.method(performance, 'now', () => elapsed)
  for (const ms of [undefined, 9000, 10000, 20000]) {
    let polls = 0
    const check = () => {
      wall -= 60000
      elapsed += ++polls === 1 ? (ms ?? 15000) - 1 : 1
      return polls >= 3
    }
    await assert.rejects(until(check, ms), { code: 'ERR_ASSERTION', message: '超时 ' + check })
    assert.equal(polls, 2)
  }
})

test('轮询等待 · 先检查条件，原样抛出检查中的异常', async () => {
  await until(() => true, 0)
  const error = Error('检查失败')
  await assert.rejects(until(() => { throw error }, 0), e => e === error)
})
