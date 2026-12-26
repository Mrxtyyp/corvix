import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { summarize, csv, sample } from '../dev/usage-report.mjs'

const row = {
  task: 'one', id: '1', ended: Date.parse('2026-12-24T23:59:59.999Z'), role: 'writer', model: 'a',
  input: 120, output: 20, cached: 30, source: 'billed', nanoUSD: 100000001,
}

test('跨任务按日期、岗位、模型合并，命中不重复加入输入，三种单位独立', () => {
  const [g] = summarize([row, { ...row, task: 'two', source: 'list', nanoUSD: 5 },
    { ...row, id: '2', source: 'points', points: 3 }, { ...row, id: '3', nanoUSD: 200000002 }])
  assert.deepEqual([g.tasks, g.requests, g.input, g.cached, g.output], [2, 4, 480, 120, 80])
  assert.deepEqual([g.billed, g.estimate, g.points, g.unknown], ['0.300000003', '0.000000005', 3, 0])
  assert.equal(g.sources, 'billed+list+points')
})

test('UTC 午夜分日，身份键按任务隔离，乱序不影响输出', () => {
  const records = [row, { ...row, task: 'two', ended: row.ended + 1 }, { ...row, id: '2', role: 'reviewer' },
    { ...row, id: '3', model: 'b' }]
  assert.deepEqual(summarize(records).map(g => g.day), ['2026-12-24', '2026-12-24', '2026-12-24', '2026-12-25'])
  assert.equal(csv(records), csv([...records].reverse()))
})

test('相同记录只计一次，冲突和缺失身份或时间的记录停止导出', () => {
  assert.deepEqual(summarize([row, { ...row, prompt: 'ignored' }]), summarize([row]))
  assert.throws(() => summarize([row, { ...row, input: 1 }]), /冲突/)
  for (const patch of [{ id: '' }, { task: null }, { ended: NaN }, { ended: null }]) {
    assert.throws(() => csv([{ ...row, ...patch }]))
  }
})

test('零、缺失、无效命中及来源不明分开处理，每条最多计一次未知', () => {
  const [zero] = summarize([{ ...row, input: 0, cached: 0, output: 0, nanoUSD: 0 }])
  assert.deepEqual([zero.billed, zero.estimate, zero.points, zero.unknown], ['0.000000000', null, null, 0])
  const [g] = summarize([row, { ...row, id: '2', input: null, output: undefined, nanoUSD: null },
    { ...row, id: '3', cached: 150, source: 'byok', nanoUSD: 4 }, { ...row, id: '4', source: 'other' }])
  assert.deepEqual([g.input, g.cached, g.output, g.unknown], [null, null, null, 3])
  assert.deepEqual([g.billed, g.estimate], ['0.100000001', '0.000000004'])
  assert.equal(summarize([{ ...row, source: 'points' }])[0].unknown, 1)
})

test('白名单不输出原始标识、路径、凭据、提示词或电子表格公式', () => {
  const unsafe = '=FAKE("demo"),\r\n@DEMO'
  const records = [{ ...row, task: unsafe, id: unsafe, role: unsafe, model: '/demo/private', source: unsafe,
    directory: '/demo/private', key: 'fake-secret', prompt: unsafe, note: unsafe, asOf: unsafe }]
  assert.doesNotMatch(csv(records), /FAKE|DEMO|private|secret|[=@+\-]FAKE/)
  assert.match(csv(records), /其他岗位,其他模型/)
  assert.equal(csv(records).trim().split('\n').length, 2)
})

test('美元用整数累加保留九位小数，计数超过安全整数时停止', () => {
  const big = { ...row, nanoUSD: Number.MAX_SAFE_INTEGER }
  const [g] = summarize([big, { ...big, id: '2' }])
  assert.equal(g.billed, '18014398.509481982')
  assert.throws(() => summarize([row, { ...row, id: '2', input: Number.MAX_SAFE_INTEGER }]), /安全整数/)
})

test('离线样例与仓库中的 CSV 一致', () => {
  const file = readFileSync(new URL('../dev/usage-report.csv', import.meta.url), 'utf8')
  assert.equal(csv(sample), file)
})
