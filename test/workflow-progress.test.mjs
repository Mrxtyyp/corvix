import test from 'node:test'
import assert from 'node:assert/strict'
import { progress } from '../runtime/workflow-progress.cjs'

const node = (id, roles, needs = []) => ({
  id, title: id, roles, needs, kind: roles.length > 1 ? 'parallel' : roles.length ? 'step' : 'approval'
})
const turn = (node, role, changes = {}) => ({
  node, role, seq: 1, round: 2, kind: 'check', active: false, skipped: false,
  phase: '正常退出', verdict: '通过', ...changes
})
const state = (id, status, pending = []) => ({ id, status, pending })
const review = node('review', ['arch', 'dev', 'qa'])
const sign = node('sign', [], ['review'])
const check = (role, changes) => turn('review', role, changes)
const reviewState = (...turns) => progress([review, sign], turns, [], 2)[0]

test('乱序汇合等待所有前置，历史结论和批准不能越过阻塞，多出口独立确认', t => {
  t.diagnostic(process.version)
  const nodes = [node('end', [], ['join']), node('join', ['qa'], ['review', 'plan']),
    sign, review, node('plan', ['analyst'])]
  const turns = [...review.roles.map(role => check(role)), turn('join', 'qa')]
  const approvals = [{ node: 'end', round: 2 }, { node: 'sign', round: 1 }]
  const before = structuredClone([nodes, turns, approvals])
  assert.deepEqual(progress(nodes, turns, approvals, 2), [
    state('end', 'blocked'), state('join', 'blocked'), state('sign', 'approval'),
    state('review', 'done'), state('plan', 'ready', ['analyst'])
  ])
  assert.deepEqual([nodes, turns, approvals], before)
  assert.deepEqual(progress(nodes, [...turns, turn('plan', 'analyst')], approvals, 2), [
    state('end', 'done'), state('join', 'done'), state('sign', 'approval'),
    state('review', 'done'), state('plan', 'done')
  ])
})

test('换轮忽略旧活动、结论及批准，未消费授权不算派发', () => {
  const nodes = [node('gate', []), node('audit', ['qa'], ['gate']), node('end', [], ['audit'])]
  const turns = [turn('audit', 'qa', { round: 1 }), turn('audit', 'qa', { round: 1, seq: 2, active: true }),
    turn('audit', 'qa', { skipped: true })]
  assert.deepEqual(progress(nodes, turns, [{ node: 'gate', round: 1 }], 2), [
    state('gate', 'approval'), state('audit', 'blocked'), state('end', 'blocked')
  ])
  assert.deepEqual(progress(nodes, turns, [{ node: 'gate', round: 2 }], 2)[1], state('audit', 'ready', ['qa']))
  assert.deepEqual(reviewState(), state('review', 'ready', ['arch', 'dev', 'qa']))
})

test('同岗按最大有效 seq 取值，部分成功后只按原序补发未成功岗位', () => {
  assert.deepEqual(reviewState(check('dev')), state('review', 'retry', ['arch', 'qa']))
  assert.deepEqual(reviewState(
    check('qa', { seq: 3, verdict: '提问' }), check('qa'),
    check('arch', { seq: 2 }), check('arch', { verdict: '返工' }),
    check('arch', { seq: 4, skipped: true, verdict: '提问' }),
    check('dev', { kind: 'dev', verdict: '交付', delivered: { hash: 'h', version: 1 } })
  ), state('review', 'retry', ['dev', 'qa']))
})

test('活动岗优先于正式返工，异常退出和开发回执均不能触发返工', () => {
  const rework = check('dev', { verdict: '返工' })
  assert.deepEqual(reviewState(rework, check('qa', { active: true })), state('review', 'running'))
  assert.deepEqual(reviewState(rework), state('review', 'rework'))
  for (const changes of [{ phase: '已停止', verdict: '返工' }, { kind: 'dev', verdict: '返工' },
    { phase: '异常退出' }, { verdict: undefined }, { kind: 'dev' }, { verdict: '提问' }]) {
    assert.deepEqual(reviewState(check('qa', changes), check('dev'), check('arch')),
      state('review', 'retry', ['qa']))
  }
})

test('单岗开发只接受正常退出的正式开发交付和有效凭据', () => {
  const nodes = [node('build', ['dev']), node('end', [], ['build'])]
  const delivered = { hash: 'h', version: 1 }
  const build = changes => progress(nodes, [
    turn('build', 'dev', { kind: 'dev', verdict: '交付', delivered, ...changes })
  ], [], 2)[0]
  assert.deepEqual(build({}), state('build', 'done'))
  for (const changes of [{ delivered: undefined }, { delivered: {} }, { delivered: { ...delivered, hash: '  ' } },
    { delivered: { ...delivered, version: 0 } }, { delivered: { ...delivered, version: 1.5 } },
    { phase: '异常退出' }, { kind: 'check' }, { kind: 'check', verdict: '通过' }, { verdict: '提问' }]) {
    assert.deepEqual(build(changes), state('build', 'retry', ['dev']))
  }
})
