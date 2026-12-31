import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = await readFile(new URL('../src/task-inbox.ts', import.meta.url), 'utf8')
const { inboxItem, pendingQuestions } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`)

const task = { id: 'parent', team: {} }
const view = { id: task.id, status: '待审批', label: '', stage: '', round: 2, turns: [] }
const retry = { node: 'build', role: 'dev', retry: true }
const question = { node: 'build', role: 'dev', round: 2, active: false, phase: '正常退出', verdict: '提问' }
const preview = { id: 'preview', kind: 'dev', round: 2, packets: [] }

function classify(fields) {
  return inboxItem({ ...view, ...fields }, task)
}

test('活动批准优先于其他岗位待核实，历史批准不生效', () => {
  const pending = { active: true, pending: true, phase: '等待操作审批' }
  const unknown = { active: true, phase: '执行结果未知' }
  assert.deepEqual(classify({ turns: [unknown, pending] }), { label: '待批准', priority: 0 })
  assert.equal(classify({ turns: [{ ...pending, active: false }] }), null)
})

test('仅活动记录的未知、失联和待核实进入待核实', () => {
  for (const phase of ['执行结果未知', '进程失联', '结果待核实']) {
    assert.deepEqual(classify({ turns: [{ active: true, phase }] }), { label: '待核实', priority: 1 })
    assert.equal(classify({ turns: [{ active: false, phase }] }), null)
  }
})

test('传统失败重试和缺少有效记录的失败重试待核实，无可用操作的失败不列出', () => {
  const status = '失败'
  const expected = { label: '待核实', priority: 1 }
  assert.deepEqual(classify({ status, stage: 'retry' }), expected)
  assert.deepEqual(classify({ status, next: [retry], turns: [] }), expected)
  for (const label of ['进度待核实', '工作树待核实']) {
    assert.equal(classify({ status, label, back: false, next: [] }), null)
  }
})

test('返工次数用完时列入待我处理，由负责人决定', () => {
  const view = { status: '待审批', stage: 'limit', capped: true, back: false, next: [], label: '岗位要求返工 · 已到返工上限' }
  assert.deepEqual(classify({ ...view, rows: [{ id: 'n1', status: 'rework', pending: [] }] }), { label: '待决定', priority: 3 })
  assert.deepEqual(classify({ ...view, label: '有问题待返工 · 已到返工上限' }), { label: '待决定', priority: 3 })
})

test('看板失败时，重试项均正常退出并提问则待答复，非重试项不参与判断', () => {
  const failed = { status: '失败', next: [retry] }
  const expected = { label: '待答复', priority: 2 }
  assert.deepEqual(classify({ ...failed, turns: [question] }), expected)
  const next = [retry, { ...retry, role: 'qa' }, { node: 'audit', role: 'arch', retry: false }]
  const turns = [
    { ...question, verdict: undefined },
    question,
    { ...question, role: 'qa' },
    { ...question, skipped: true, phase: '已停止' },
    { ...question, node: 'other', verdict: '通过' },
    { ...question, round: 1, verdict: '通过' },
  ]
  assert.deepEqual(classify({ ...failed, next, turns }), expected)
})

test('写入后允许同轮续答时，只有明确提问才待答复，停止或核实退出均待核实', () => {
  const partial = { write: true, next: [retry], status: '待审批', back: false }
  assert.deepEqual(classify({ ...partial, turns: [question] }), { label: '待答复', priority: 2 })
  for (const phase of ['已停止', '已核实退出 · 原结果未知', '正常退出']) {
    const turns = [{ ...question, phase, verdict: undefined }]
    assert.deepEqual(classify({ ...partial, turns }), { label: '待核实', priority: 1 })
  }
})

test('失败重试同时包含提问和待核实的岗位时，无论顺序都优先待核实', () => {
  const other = { ...retry, role: 'qa' }
  const turns = [question, { ...question, role: 'qa', verdict: undefined }]
  for (const next of [[retry, other], [other, retry]]) {
    assert.deepEqual(classify({ status: '失败', next, turns }), { label: '待核实', priority: 1 })
  }
})

test('失败重试只认同节点、同岗、本轮最后有效记录的正常退出和明确提问', () => {
  for (const turns of [
    [{ ...question, node: 'other' }],
    [{ ...question, role: 'qa' }],
    [{ ...question, round: 1 }],
    [{ ...question, skipped: true }],
    [question, { ...question, phase: '异常退出' }],
    [question, { ...question, phase: '失联' }],
    [question, { ...question, phase: undefined }],
    [question, { ...question, verdict: undefined }],
  ]) {
    assert.deepEqual(classify({ status: '失败', next: [retry], turns }), { label: '待核实', priority: 1 })
  }
})

test('传统 reply 和工作流本轮同节点同岗最后一次有效提问均待答复', () => {
  const expected = { label: '待答复', priority: 2 }
  assert.deepEqual(classify({ stage: 'reply', preview }), expected)
  const turns = [
    question,
    { ...question, verdict: '通过', skipped: true },
    { ...question, verdict: '通过', node: 'other' },
    { ...question, verdict: '通过', role: 'qa' },
  ]
  assert.deepEqual(classify({ next: [{ ...retry, role: 'qa' }, retry], turns, back: true }), expected)
})

test('非重试、其他节点或岗位、跨轮、跳过、已有后续有效记录均不沿用提问', () => {
  const dispatch = { label: '待派发', priority: 5 }
  assert.deepEqual(classify({ next: [{ ...retry, retry: false }], turns: [question] }), dispatch)
  for (const turns of [
    [{ ...question, node: 'other' }],
    [{ ...question, role: 'qa' }],
    [{ ...question, round: 1 }],
    [{ ...question, skipped: true }],
    [question, { ...question, verdict: undefined }],
  ]) {
    assert.deepEqual(classify({ next: [retry], turns }), dispatch)
  }
  assert.equal(classify({ turns: [question] }), null)
})

test('传统 repair 或允许回退且明确返工、版本变化才待返工', () => {
  const expected = { label: '待返工', priority: 3 }
  const rows = [{ id: 'review', status: 'rework', pending: [] }]
  assert.deepEqual(classify({ stage: 'repair', preview }), expected)
  assert.deepEqual(classify({ back: true, rows }), expected)
  assert.deepEqual(classify({ back: true, label: '岗位要求返工' }), expected)
  assert.deepEqual(classify({ back: true, label: '工作树版本已变化，请重新核实' }), expected)
  assert.equal(classify({ back: false, rows }), null)
  assert.equal(classify({ back: true }), null)
})

test('传统 accept 和最后一个人工确认点待验收，允许回退不改变分类', () => {
  const expected = { label: '待验收', priority: 4 }
  assert.deepEqual(classify({ stage: 'accept' }), expected)
  const rows = [
    { id: 'build', status: 'done', pending: [] },
    { id: 'review', status: 'approval', pending: [] },
  ]
  assert.deepEqual(classify({ gate: 'review', rows, back: true, preview }), expected)
})

test('gate 之外还有未完成节点时待确认，包括被阻塞的后续节点和其他确认点', () => {
  for (const status of ['blocked', 'ready', 'running', 'approval', 'retry', 'rework']) {
    const rows = [
      { id: 'review', status: 'approval', pending: [] },
      { id: 'other', status, pending: [] },
    ]
    assert.deepEqual(classify({ gate: 'review', rows, preview }), { label: '待确认', priority: 4 })
  }
})

test('流程中的后续节点尚未出现在看板时，不把当前 gate 当成最终验收', () => {
  const nodes = [{ id: 'build' }, { id: 'review' }, { id: 'release' }]
  const parent = { ...task, team: { flow: { nodes } } }
  const rows = [
    { id: 'build', status: 'done', pending: [] },
    { id: 'review', status: 'approval', pending: [] },
  ]
  assert.deepEqual(inboxItem({ ...view, gate: 'review', rows }, parent), { label: '待确认', priority: 4 })
  const finalRows = [
    { id: 'build', status: 'done', pending: [] },
    { id: 'review', status: 'done', pending: [] },
    { id: 'release', status: 'approval', pending: [] },
  ]
  assert.deepEqual(inboxItem({ ...view, gate: 'release', rows: finalRows }, parent), { label: '待验收', priority: 4 })
})

test('待确认的外发预览、开发、复验或非空派发列表归入待派发', () => {
  const workflow = { next: [{ ...retry, retry: false }], back: true }
  for (const fields of [{ preview }, { stage: 'dev' }, { stage: 'check' }, workflow]) {
    assert.deepEqual(classify(fields), { label: '待派发', priority: 5 })
  }
})

test('已关闭、已完成、未到操作节点和普通执行中均排除', () => {
  for (const accepted of [true, false]) {
    assert.equal(inboxItem({ ...view, preview }, { ...task, team: { closed: { accepted } } }), null)
  }
  assert.equal(classify({ status: '已完成', stage: 'accept' }), null)
  assert.equal(classify({ status: '已关闭', preview }), null)
  assert.equal(classify({ next: [], rows: [{ id: 'review', status: 'blocked', pending: [] }] }), null)
  assert.equal(classify({ status: '执行中', preview }), null)
  assert.equal(classify({ status: '执行中', turns: [{ active: true, phase: '等待进程组退出' }] }), null)
})

test('不读取标题或正文，不修改输入，只返回分类和优先级', () => {
  const parent = Object.freeze({
    ...task,
    get title() { assert.fail('读取了标题') },
    get goal() { assert.fail('读取了目标') },
  })
  const turn = Object.freeze({
    ...question,
    get text() { assert.fail('读取了正文') },
    get summary() { assert.fail('读取了摘要') },
  })
  const board = Object.freeze({
    ...view,
    turns: Object.freeze([turn]),
    next: Object.freeze([Object.freeze({ ...retry })]),
  })
  assert.deepEqual(inboxItem(board, parent), { label: '待答复', priority: 2 })
  const outbound = { ...preview, get packets() { assert.fail('读取了外发内容') } }
  assert.deepEqual(inboxItem({ ...view, preview: outbound }, parent), { label: '待派发', priority: 5 })
})

const check = { kind: 'check', role: 'qa', round: 2, phase: '正常退出', active: false }
const checking = { stage: 'check', roles: ['qa', 'arch'] }

test('普通复验按本次接收岗位区分首次派发、提问和缺失结论，混合时先核实', () => {
  const ask = { ...check, verdict: '提问' }
  const failed = { ...check, role: 'arch', phase: '异常退出' }
  const verify = { label: '待核实', priority: 1 }
  const answer = { label: '待答复', priority: 2 }
  const send = { label: '待派发', priority: 5 }
  assert.deepEqual(classify({ ...checking, turns: [] }), send)
  assert.deepEqual(classify({ ...checking, turns: [check] }), verify)
  assert.deepEqual(classify({ ...checking, turns: [ask, failed] }), verify)
  assert.deepEqual(classify({ ...checking, turns: [failed, ask] }), verify)
  assert.deepEqual(classify({ ...checking, turns: [ask, { ...ask, role: 'arch' }] }), answer)
  // 若投影缺失另一岗的结果，不能断言两岗都只需要答复。
  assert.deepEqual(classify({ ...checking, turns: [ask] }), verify)
  assert.deepEqual(classify({ ...checking, roles: ['qa'], turns: [failed, ask], preview }), answer)
  // 另一个岗位的批准未消费时，调度器先补首次派发，不能沿用已执行岗位的状态。
  assert.deepEqual(classify({ ...checking, roles: ['arch'], turns: [ask, { ...failed, skipped: true }] }), send)
})

test('普通复验只认同轮最后一次已消费复验，忽略咨询、旧轮、已跳过和流程节点', () => {
  const ask = { ...check, verdict: '提问' }
  const noResult = { ...check, phase: '已停止' }
  const ignored = [{ ...check, kind: 'ask' }, { ...check, round: 1 }, { ...check, skipped: true }, { ...check, node: 'approval' }]
  const current = turns => classify({ ...checking, roles: ['qa'], turns })
  assert.equal(current(ignored).label, '待派发')
  assert.equal(current([noResult, ask, ...ignored]).label, '待答复')
  assert.equal(current([ask, noResult, ...ignored]).label, '待核实')
  assert.equal(current([{ ...ask, phase: '异常退出' }]).label, '待核实')
  assert.equal(current([{ ...ask, active: true, pending: true }]).label, '待批准')
  assert.equal(current([{ ...ask, active: true }]), null)
  assert.equal(classify({ ...checking, stage: 'accept', turns: [noResult] }).label, '待验收')
})

test('普通续答保留本轮最新开发提问原记录，缺摘要仍可跳转', () => {
  const dev = Object.freeze({ ...question, node: undefined, kind: 'dev', id: 'current' })
  const turns = Object.freeze([
    { ...dev, id: 'previous' }, dev, { ...dev, kind: 'ask' }, { ...dev, skipped: true },
    { ...dev, round: 1 }, { ...dev, node: 'build' }, { ...dev, role: 'qa' }, { ...dev, kind: 'check' },
  ])
  const result = pendingQuestions({ ...view, stage: 'reply', turns })
  assert.equal(result.length, 1)
  assert.equal(result[0], dev)
  assert.deepEqual(pendingQuestions({ ...view, next: [], stage: 'reply', turns }), [dev])
})

test('普通复验按本批岗位顺序提取，忽略未选岗位、咨询和节点记录', () => {
  const qa = { ...check, verdict: '提问' }
  const arch = { ...qa, role: 'arch' }
  const turns = [arch, qa, { ...qa, role: 'dev' }, { ...qa, kind: 'ask' }, { ...arch, node: 'audit' }]
  assert.deepEqual(pendingQuestions({ ...view, ...checking, turns }), [qa, arch])
  assert.deepEqual(pendingQuestions({ ...view, ...checking, roles: ['arch'], turns }), [arch])
})

test('工作流只按重试目标顺序提取同节点同岗的正式提问', () => {
  const build = { ...question, kind: 'dev' }
  const audit = { ...question, node: 'audit', role: 'qa', kind: 'check' }
  const next = [retry, { ...retry, node: 'audit', role: 'qa' }, { ...retry, node: 'other', retry: false }]
  const turns = [
    audit, build, { ...build, node: 'other' }, { ...audit, role: 'arch' },
    { ...build, kind: 'ask' }, { ...audit, skipped: true }, { ...build, round: 1 },
  ]
  assert.deepEqual(pendingQuestions({ ...view, next, turns }), [build, audit])
})

test('最新正式记录仍活动、异常退出或不再提问时，不回退到旧提问', () => {
  const dev = { ...question, node: undefined, kind: 'dev' }
  const build = { ...question, kind: 'dev' }
  for (const change of [{ active: true }, { phase: '异常退出' }, { verdict: '交付' }, { verdict: undefined }]) {
    assert.deepEqual(pendingQuestions({ ...view, stage: 'reply', turns: [dev, { ...dev, ...change }] }), [])
    assert.deepEqual(pendingQuestions({ ...view, next: [retry], turns: [build, { ...build, ...change }] }), [])
  }
})
