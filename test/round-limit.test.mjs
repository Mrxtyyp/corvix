// 返工次数用完后还有出路：追加一轮，或由负责人写明理由不采纳误报。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { board, run, setup, task, team } from './helpers/team.mjs'

for (const workflow of [false, true]) {
  const kind = workflow ? '工作流 · ' : '普通协作 · '
  test(kind + '返工次数用完：追加一轮后能继续返工', async (t) => {
    const { w, seen } = await setup(t, { workflow, limit: 0, verdicts: ['返工', '通过'] })
    await run(w)
    await run(w)
    assert.deepEqual([board(w).status, board(w).stage, board(w).capped], ['待审批', 'limit', true])
    assert.equal(board(w).disputed.length, 1)
    const sent = seen.length
    await team(w, 'extend', {}, /明确确认/)
    await team(w, 'extend', { confirm: true })
    assert.equal(seen.length, sent, '追加本身不派发')
    await team(w, 'extend', { confirm: true }, /没有用完/)
    if (workflow) {
      await team(w, 'restart-flow', { confirm: true, text: '补一处' })
      await run(w)
    } else await run(w, { text: '补一处' })
    assert.equal(board(w).round, 2)
    await run(w)
    assert.equal(board(w).turns.at(-1).verdict, '通过')
  })

  test(kind + '返工次数用完：写明理由不采纳误报，再由负责人验收', async (t) => {
    const { h, w, seen } = await setup(t, { workflow, limit: 0, verdicts: ['返工'] })
    await run(w)
    await run(w)
    const sent = seen.length
    await team(w, 'overrule', { confirm: true }, /理由/)
    await team(w, 'overrule', { text: '核对过' }, /明确确认/)
    await team(w, 'overrule', { confirm: true, text: '已核对，顺序没有变' })
    assert.equal(seen.length, sent)
    assert.equal(board(w).status, '待审批')
    assert.notEqual(board(w).stage, 'limit')
    const turn = board(w).turns.at(-1)
    assert.deepEqual([turn.verdict, turn.overruled], ['返工', '已核对，顺序没有变'], '原结论保留')
    await team(w, 'overrule', { confirm: true, text: '再来' }, /没有可以不采纳/)
    await w.close()
    const next = h.launch()
    await next.ready()
    if (workflow) await team(next, 'confirm-node', { confirm: true, node: board(next).gate })
    else await team(next, 'accept')
    assert.equal(board(next).status, '已完成')
  })
}

test('不采纳只对那一次结论有效：追加一轮后复验再要求返工，仍要处理', async (t) => {
  const { w } = await setup(t, { limit: 0, verdicts: ['返工', '返工'] })
  await run(w)
  await run(w)
  await team(w, 'overrule', { confirm: true, text: '不成立' })
  assert.equal(board(w).stage, 'accept')
  assert.match(board(w).label, /未采纳/)
  assert.equal(board(w).capped, true)
  await team(w, 'extend', { confirm: true })
  await run(w, { text: '还是改一下' }, 'return')
  await run(w)
  assert.equal(board(w).stage, 'limit')
  assert.equal(board(w).disputed.length, 1)
  assert.notEqual(board(w).disputed[0], task(w).team.overrules[0].turns[0])
})

test('工作流 · 还没开始就有外部改动、上限又是 0：也能追加一轮', async (t) => {
  const { w, dir } = await setup(t, { workflow: true, limit: 0 })
  fs.writeFileSync(path.join(dir, 'other.md'), '外部改动')
  await w.command('refresh')
  assert.deepEqual([board(w).stage, board(w).capped, board(w).disputed], ['limit', true, undefined])
  await team(w, 'extend', { confirm: true })
  await team(w, 'restart-flow', { confirm: true, text: '按现状重来' })
  assert.equal(board(w).next.length, 1)
})

test('版本漂移不是复验结论：到上限只能追加一轮，不能不采纳', async (t) => {
  const { w, dir } = await setup(t, { limit: 0 })
  await run(w)
  fs.appendFileSync(path.join(dir, 'export.md'), '外部改动')
  await w.command('refresh')
  assert.equal(board(w).stage, 'limit')
  assert.equal(board(w).disputed, undefined)
  await team(w, 'overrule', { confirm: true, text: '没事' }, /没有可以不采纳/)
  await team(w, 'extend', { confirm: true })
  assert.equal(board(w).stage, 'repair')
})
