import assert from 'node:assert/strict'
import test from 'node:test'
import { addition, base, check } from '../runtime/orders.cjs'

const plain = '订单号,数量\nA001,1\nA002,2\nA003,3\n'
const notes = '订单号,数量,备注\nA001,1,\nA002,2,"加急,周五"\nA003,3,"请写""易碎""\n轻放"\n'

test('未修改的订单只能通过默认模板检查', () => {
  assert.equal(check(base, 'C1').passed, true)
  const result = check(base, 'C2')
  assert.equal(result.passed, false)
  assert.deepEqual(result.actual, [plain])
})

test('可选备注保留空值、逗号、双引号与单元格内换行', () => {
  const source = base + addition()
  const c1 = check(source, 'C1')
  const c2 = check(source, 'C2')
  assert.equal(c1.passed && c2.passed, true)
  assert.deepEqual(c1.actual, [plain, plain])
  assert.deepEqual(c2.actual, [notes])
  assert.deepEqual([...c1.actual, ...c2.actual].map((text) => Buffer.byteLength(text)), [38, 38, 88])
})

test('拒绝执行未知代码', () => {
  assert.throws(() => check(base + '\n', 'C1'), /拒绝运行未知代码/)
})
