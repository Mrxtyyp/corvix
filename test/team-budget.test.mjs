import assert from 'node:assert/strict'
import test from 'node:test'
import { createDemo } from '../dev/team-budget.mjs'

test('分配、使用、部分撤销和离队后，剩余与已用合计仍为 100', () => {
  const { apply, view } = createDemo()
  apply('管理', '分配', '甲', 60, 1)
  apply('甲', '使用', '甲', 20, 2)
  apply('管理', '撤销', '甲', 10, 3)
  apply('管理', '分配', '乙', 50, 4)
  apply('管理', '离队', '甲', 0, 5)
  const { pool, balances, rows } = view('审计')
  assert.deepEqual([pool, balances], [30, { 乙: 50 }])
  assert.deepEqual(rows.map(row => row.amount), [60, 20, 10, 50, 30])
  assert.deepEqual(apply('管理', '离队', '甲', 0, 5), rows[4])
  assert.throws(() => view('甲'))
  assert.throws(() => apply('甲', '使用', '甲', 20, 2))
  assert.throws(() => apply('管理', '分配', '甲', 10, 6))
  assert.deepEqual(view('管理'), { pool, balances, rows })
})

test('相同请求只记一次，编号冲突不能改金额、换成员或换操作', () => {
  const { apply, view } = createDemo()
  apply('管理', '分配', '甲', 10, 1)
  apply('甲', '使用', '甲', 10, 2)
  const before = view('审计')
  assert.deepEqual(apply('甲', '使用', '甲', 10, 2), before.rows[1])
  assert.throws(() => apply('甲', '使用', '甲', 9, 2), /冲突/)
  assert.throws(() => apply('管理', '分配', '乙', 10, 1), /冲突/)
  assert.throws(() => apply('管理', '撤销', '甲', 10, 1), /冲突/)
  assert.deepEqual(view('审计'), before)
})

test('余额不足、非法数量和越权操作都不改变明细', () => {
  const { apply, view } = createDemo()
  apply('管理', '分配', '甲', 90, 1)
  const before = view('管理')
  for (const amount of [0, -1, 1.5, Infinity, NaN, '1', 91]) {
    assert.throws(() => apply('甲', '使用', '甲', amount, 2))
  }
  assert.throws(() => apply('管理', '分配', '乙', 11, 2))
  assert.throws(() => apply('管理', '撤销', '甲', 91, 2))
  assert.throws(() => apply('管理', '使用', '甲', 1, 2))
  assert.throws(() => apply('审计', '分配', '乙', 1, 2))
  assert.throws(() => apply('甲', '分配', '甲', 1, 2))
  assert.throws(() => apply('乙', '使用', '甲', 1, 2))
  assert.throws(() => apply('乙', '离队', '甲', 0, 2))
  assert.throws(() => view('访客'))
  assert.deepEqual(view('管理'), before)
})

test('成员只见个人明细，不能从返回值改账或查看团队余额', () => {
  const { apply, view } = createDemo()
  const row = apply('管理', '分配', '甲', 20, 1)
  apply('管理', '分配', '乙', 10, 2)
  const expected = { balance: 20, rows: [{ id: 1, actor: '管理', action: '分配', member: '甲', amount: 20 }] }
  assert.deepEqual(view('甲'), expected)
  row.amount = 0
  view('甲').rows[0].amount = 0
  assert.deepEqual(view('甲'), expected)
})
