import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { build } from 'esbuild'

const out = await build({ entryPoints: [path.join(import.meta.dirname, '../src/reply-draft.ts')], format: 'esm', write: false })
const { replyKey, partialReply, readReply, writeReply, trackApprovedReply, clearCompletedReplies } =
  await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'))

const task = {
  id: 'A', versions: [{ hash: 'v1' }],
  team: { people: ['dev', 'qa', 'arch'].map(role => ({ role, id: role, version: '1' })) },
}
const question = role => ({
  id: 'q-' + role, task: role, role, kind: role === 'dev' ? 'dev' : 'check',
  round: 1, version: 1, hash: 'v1', phase: '正常退出', verdict: '提问',
})
const view = { id: 'A', stage: 'reply', round: 1, roles: ['dev'], turns: [question('dev')] }
const check = { ...view, stage: 'check', roles: ['qa', 'arch'], turns: [question('qa'), question('arch')] }

test('切页和切任务恢复原文，咨询、跳过的派发和预览取消不改变正式问题', () => {
  const key = replyKey(task, view, '')
  const text = '  第一行\n第二行  '
  writeReply(key, text)
  const other = replyKey({ ...task, id: 'B' }, { ...view, id: 'B' }, '')
  writeReply(other, '另一个任务')
  const turns = [...view.turns, { ...question('dev'), id: 'ask', kind: 'ask' },
    { ...question('dev'), id: 'skip', skipped: true }]
  for (const preview of [{ id: 'preview' }, undefined]) {
    const restored = replyKey(structuredClone(task), { ...view, rev: 'changed', turns, preview }, '')
    assert.deepEqual(readReply(restored), { text })
  }
  assert.equal(readReply(other).text, '另一个任务')
  writeReply(key, '')
  assert.equal(readReply(key), undefined)
})

test('轮次、版本号、哈希、提问、岗位和独立咨询分别隔离', () => {
  const keys = [
    replyKey(task, check, ''),
    replyKey(task, { ...check, round: 2, turns: check.turns.map(t => ({ ...t, round: 2 })) }, ''),
    replyKey({ ...task, versions: [...task.versions, ...task.versions] }, check, ''),
    replyKey({ ...task, versions: [{ hash: 'v2' }] }, check, ''),
    replyKey(task, { ...check, turns: [...check.turns, { ...question('qa'), id: 'next' }] }, ''),
    replyKey(task, { ...check, roles: ['qa'] }, ''),
    replyKey(task, check, 'qa'), replyKey(task, check, 'arch'),
    replyKey({ ...task, team: { people: task.team.people.map(p => ({ ...p, version: '2' })) } }, check, ''),
  ]
  assert.ok(keys.every(Boolean))
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(replyKey(task, { ...check, roles: ['arch', 'qa'] }, ''), keys[0])
  assert.notEqual(replyKey(task, { ...check, turns: [] }, ''), keys[0], '初次补充与答复分开保留')
  assert.equal(replyKey({ ...task, team: { ...task.team, flow: {} } }, view, ''), undefined)
})

function batch(source, to = '') {
  const kind = to ? 'ask' : source.stage === 'reply' ? 'dev' : 'check'
  const packets = (to ? [to] : source.roles).map(role => ({ role, text: role + '答复' }))
  const before = { ...source, preview: { kind, round: 1, packets } }
  const added = packets.map(p => ({ ...p, kind, id: 'new-' + p.role, task: kind === 'dev' ? 'A' : 'child-' + p.role,
    round: 1, version: 1, hash: 'v1', active: true, phase: '已批准' }))
  const approved = { ...source, turns: [...source.turns, ...added] }
  const finished = (turn = {}, op = {}) => {
    const tasks = new Map()
    const turns = added.map((t, i) => {
      tasks.set(t.task, { operations: [{ id: t.id, consumed: 10, ended: 20, phase: '正常退出',
        exit: 0, toolExit: 0, ...(i === 0 ? op : {}) }] })
      return { ...t, active: false, phase: '正常退出', summary: '已回复', verdict: kind === 'dev' ? '交付' : kind === 'check' ? '通过' : undefined, ...(i === 0 ? turn : {}) }
    })
    return [{ ...source, turns: [...source.turns, ...turns] }, tasks]
  }
  const key = replyKey(task, source, to)
  writeReply(key, '原文')
  const draft = readReply(key)
  const track = receipt => trackApprovedReply(task, before, to, draft, receipt)
  return { key, track, approved, finished }
}

test('批准未执行、授权失效、部分失败、中断和证据不足均保留，跨页回来全部完成才清稿', () => {
  const { key, track, approved, finished } = batch(check)
  track(approved)
  assert.equal(clearCompletedReplies(approved, new Map()), false)
  assert.equal(clearCompletedReplies({ ...check, id: 'B' }, new Map()), false)
  assert.equal(readReply(replyKey(structuredClone(task), structuredClone(check), '')).text, '原文')
  for (const change of [{ active: true }, { skipped: true }, { phase: '已停止' }, { summary: '' },
    { id: 'another' }, { task: 'other' }, { round: 2 }, { hash: 'v2' }, { role: 'dev' }]) {
    assert.equal(clearCompletedReplies(...finished(change)), false)
  }
  for (const change of [{ consumed: undefined }, { ended: undefined }, { exit: 1 }, { toolExit: 1 },
    { stopping: true }, { phase: '非零退出' }, { id: 'another' }]) {
    assert.equal(clearCompletedReplies(...finished({}, change)), false)
  }
  assert.equal(readReply(key).text, '原文')
  assert.equal(clearCompletedReplies(...finished()), true)
  assert.equal(readReply(key), undefined)
})

test('切页期间授权失效，未消费的批准归档后仍能回到原问题续写', () => {
  const { key, track, approved } = batch(view)
  track(approved)
  const skipped = { ...approved.turns.at(-1), active: false, skipped: true, phase: '授权失效' }
  const returned = { ...view, turns: [...view.turns, skipped] }
  const tasks = new Map([['A', { operations: [{ id: skipped.id, ended: 20, phase: skipped.phase }] }]])
  assert.equal(clearCompletedReplies(returned, tasks), false)
  const restored = replyKey(task, returned, '')
  assert.equal(restored, key)
  assert.equal(readReply(restored).text, '原文')
})

test('批准回执不匹配或缺岗，即使后来收到成功记录也不清稿', () => {
  const { key, track, approved, finished } = batch(check)
  for (const receipt of [undefined, check, { ...approved, id: 'B' },
    { ...approved, turns: approved.turns.slice(0, -1) },
    ...[{ skipped: true }, { text: '其他' }, { hash: 'v2' }, { round: 2 }, { role: 'dev' }, { id: 'q-qa' }]
      .map(change => ({ ...approved, turns: [...approved.turns.slice(0, -1), { ...approved.turns.at(-1), ...change }] }))]) {
    track(receipt)
    assert.equal(clearCompletedReplies(...finished()), false)
    assert.equal(readReply(key).text, '原文')
  }
})

test('批准或完成回执迟到都不能删除之后重写的同文草稿', () => {
  for (const lateApproval of [true, false]) {
    const { key, track, approved, finished } = batch(check)
    if (!lateApproval) track(approved)
    writeReply(key, '原文')
    if (lateApproval) track(approved)
    assert.equal(clearCompletedReplies(...finished()), false)
    assert.equal(readReply(key).text, '原文')
  }
})

test('同岗位咨询成功只清咨询，开发答复完成再清正式稿', () => {
  const dev = batch(view)
  const ask = batch(view, 'dev')
  ask.track(ask.approved)
  assert.equal(clearCompletedReplies(...ask.finished()), true)
  assert.equal(readReply(ask.key), undefined)
  assert.equal(readReply(dev.key).text, '原文')
  dev.track(dev.approved)
  assert.equal(clearCompletedReplies(...dev.finished()), true)
  assert.equal(readReply(dev.key), undefined)
})

test('正式答复有摘要却没有有效结论时，原文还在并可在重试页编辑', () => {
  for (const source of [view, check]) {
    for (const delta of [{ verdict: undefined }, { verdict: '错误标记' }, { verdict: undefined, phase: '已停止' }]) {
      const { key, track, approved, finished } = batch(source)
      track(approved)
      const [after, tasks] = finished(delta)
      after.stage = source === view ? 'retry' : 'check'
      assert.equal(clearCompletedReplies(after, tasks), false)
      const retry = { ...after, roles: source === view ? ['dev'] : ['qa'] }
      if (source === view) assert.equal(replyKey(task, retry, ''), key)
      else {
        assert.notEqual(replyKey(task, retry, ''), key, '不能将双岗草稿直接发给单岗')
        assert.equal(partialReply(task, retry), '原文')
        assert.equal(partialReply({ ...task, versions: [{ hash: 'changed' }] }, retry), undefined)
      }
      assert.equal(readReply(key)?.text, '原文')
    }
  }
})

test('工作流节点和接收方独立，失联不清，正式答复匹配才清', () => {
  const flowTask = { ...task, team: { ...task.team, flow: { nodes: [] } } }
  const wf = { ...view, stage: '', write: true, next: [{ node: 'build', role: 'dev', retry: true }],
    turns: [{ ...question('dev'), node: 'build' }] }
  const key = replyKey(flowTask, wf, '')
  assert.ok(key)
  writeReply(key, '补充节点')
  assert.notEqual(replyKey(flowTask, { ...wf, next: [{ node: 'review', role: 'qa' }] }, ''), key)
  assert.notEqual(replyKey(flowTask, { ...wf, round: 2 }, ''), key)
  assert.notEqual(replyKey(flowTask, { ...wf, turns: [{ ...wf.turns[0], id: 'new' }] }, ''), key)
  const before = { ...wf, preview: { round: 1, kind: 'dev', packets: [{ node: 'build', role: 'dev', text: '正文' }] } }
  const turn = { ...wf.turns[0], id: 'run', task: 'A', text: '正文', active: true, verdict: undefined, phase: '已批准' }
  const after = { ...wf, next: [], turns: [...wf.turns, turn] }
  trackApprovedReply(flowTask, before, '', readReply(key), after)
  assert.equal(clearCompletedReplies(after, new Map()), false)
  const tasks = new Map([['A', { operations: [{ id: 'run', consumed: 1, ended: 2, phase: '正常退出', exit: 0, toolExit: 0 }] }]])
  Object.assign(turn, { active: false, phase: '正常退出', summary: '已答复' })
  assert.equal(clearCompletedReplies(after, tasks), false)
  assert.equal(readReply(replyKey(flowTask, { ...wf, turns: after.turns }, '')).text, '补充节点')
  turn.verdict = '交付'
  assert.equal(clearCompletedReplies(after, tasks), true)
  assert.equal(readReply(key), undefined)
})

test('提问与中断混合的复验按整组岗位隔离，换轮或换人不能带入', () => {
  const mixed = { ...check, turns: [check.turns[0], { ...check.turns[1], phase: '已停止', verdict: undefined }] }
  const key = replyKey(task, mixed, '')
  assert.ok(key)
  writeReply(key, '同步核对')
  assert.equal(readReply(replyKey(task, structuredClone(mixed), '')).text, '同步核对')
  assert.notEqual(key, replyKey(task, { ...mixed, roles: ['qa'] }, ''))
  assert.notEqual(key, replyKey(task, { ...mixed, round: 2 }, ''))
  assert.notEqual(key, replyKey(task, mixed, 'qa'))
  writeReply(key, '')
})

test('新提问与同伴中断同时出现，原稿只可查看，不能带入新问题', () => {
  const { key, track, approved, finished } = batch(check)
  track(approved)
  const [after, tasks] = finished({ verdict: '提问' })
  Object.assign(after.turns.at(-1), { phase: '已停止', verdict: undefined })
  assert.equal(clearCompletedReplies(after, tasks), false)
  assert.notEqual(replyKey(task, after, ''), key)
  assert.equal(partialReply(task, after), '原文')
  assert.equal(partialReply(task, { ...after, round: 2 }), undefined)
  writeReply(key, '')
})
