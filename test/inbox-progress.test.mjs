// 使用正式看板、收件箱和定位逻辑。只用合成回执，不启动工具。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { build } from 'esbuild'
import { board } from '../runtime/collaboration.cjs'

const output = await build({
  stdin: { resolveDir: path.resolve(import.meta.dirname, '../src'), contents: `
    export { InboxPanel } from './desk'
    export * from './task-queue'
    export { createElement } from 'react'
    export { renderToStaticMarkup } from 'react-dom/server'` },
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', write: false,
  loader: { '.svg': 'dataurl', '.css': 'empty' }, define: { __CORVIX_VERSION__: '"测试"' },
})
const ui = {}
vm.runInThisContext('(function(module,require){' + output.outputFiles[0].text + '\n})')(ui, createRequire(import.meta.url))
const { InboxPanel, taskQueue, inboxTarget, matchesInbox, createElement, renderToStaticMarkup } = ui.exports

function sample(flow = false) {
  const people = ['dev', 'qa', 'arch'].map((role, i) => ({ id: role, role, title: ['开发', '测试', '架构'][i] }))
  const plan = { version: 1, title: '研发', nodes: [
    { id: 'build', kind: 'step', roles: ['dev'], title: '开发', needs: [] },
    { id: 'check', kind: 'parallel', roles: ['qa','arch'], title: '复验', needs: ['build'] },
    { id: 'end', kind: 'approval', roles: [], title: '验收', needs: ['check'] },
  ], approvals: [], resets: [] }
  const version = { version: 1, hash: 'current' }
  const parent = { id: 'task', title: '导出', rev: 1, versions: [version], operations: [], team: { people, at: 1, limit: 1, flow: flow ? plan : undefined } }
  const tasks = [parent]
  const add = (role, state, extra = {}) => {
    const seq = tasks.length
    const kind = role === 'dev' ? 'dev' : 'check'
    const node = flow ? (role === 'dev' ? 'build' : 'check') : undefined
    const turnInfo = { ...version, seq, role, node, kind, round: 1, ...extra }
    const op = { id: 'op'+seq, turnInfo, generation: seq, approved: 1, consumed: 1, phase: state }
    const task = { id: 'child'+seq, rev: 1, parentTeam: parent.id, operations: [] }
    tasks.push(task)
    if (['通过','交付','提问','返工'].includes(state)) {
      op.phase = '正常退出'
      turnInfo.verdict = state
      if (state === '交付') turnInfo.delivered = version
      task.operations.push(op)
    } else if (state === '批准失效') {
      delete op.consumed
      task.operations.push(op)
    } else {
      if (state === '等批准') Object.assign(op, { phase: '执行中', pending: { id: 'p' } })
      task.op = op
    }
    return task
  }
  add('dev','交付')
  const data = () => ({ tasks, teams: [{ id: parent.id, ...board(parent, tasks) }] })
  function show(blocked = false) {
    const q = taskQueue(data())
    assert.equal(q.incomplete, false)
    const html = renderToStaticMarkup(createElement(InboxPanel, { queue: q, blocked }))
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    return { text, html, target: inboxTarget(q, parent.id), count: q.items.size }
  }
  return { parent, plan, add, show, data }
}

for (const flow of [false,true]) {
  const name = flow ? '工作流' : '普通协作'
  for (const first of ['qa','arch']) test(name + ' · 两岗中断，先核实 ' + first + '，旧入口失效且不重复计数', () => {
    const { add, show, data } = sample(flow)
    const a = add(first, '重启待核实')
    const b = add(first === 'qa' ? 'arch' : 'qa', '失联 · 只读')
    const initial = show()
    assert.equal(initial.count, 1)
    assert.equal(initial.target.task, a.id)
    assert.match(initial.text, /2 个岗位待核实/)
    assert.match(initial.text, first === 'qa' ? /测试 先核实 架构 待核实/ : /架构 先核实 测试 待核实/)
    assert.ok(matchesInbox({ ...data(), selected: a.id }, initial.target))
    a.operations.push({ ...a.op, phase: '已核实退出 · 原结果未知' })
    delete a.op
    a.rev++
    const next = show()
    assert.equal(next.count, 1)
    assert.equal(next.target.task, b.id)
    assert.match(next.text, /1 个岗位待核实.*结果未知.*核实结果/)
    assert.equal(matchesInbox({ ...data(), selected: a.id }, initial.target), false)
    b.operations.push({ ...b.op, phase: '已核实退出 · 原结果未知' })
    delete b.op
    b.rev++
    const last = show()
    assert.equal(last.target.direct, false)
    assert.doesNotMatch(last.text, /岗位待核实|先核实|核实结果/)
    assert.equal(last.text.match(/结果未知/g)?.length, 2)
  })
  test(name + ' · 混合结论、审批优先与断连只读', () => {
    const { add, show } = sample(flow)
    const qa = add('qa','提问')
    const arch = add('arch','重启待核实')
    assert.match(show().text, /测试 有提问 架构 核实结果/)
    const locked = show(true)
    assert.doesNotMatch(locked.text, /先核实|核实结果|去审批/)
    assert.match(locked.html, /<section>.*<button disabled=""/)
    qa.operations[0].turnInfo.verdict = '通过'
    assert.match(show().text, /测试 已通过 架构 核实结果/)
    const fresh = add('qa','等批准')
    assert.equal(show().target.task, fresh.id)
    assert.match(show().text, /待批准.*测试 去审批 架构 待核实/)
    fresh.op.phase = '重启待核实'
    assert.equal(show().target.task, arch.id)
    assert.match(show().text, /2 个岗位待核实.*架构 先核实/)
  })
  test(name + ' · 同角色按本轮最后有效回执，不混入咨询、旧轮次或未消费的批准', () => {
    const { add, show, parent } = sample(flow)
    add('qa','通过')
    add('qa','提问')
    add('qa','通过',{ round: 0 })
    add('qa','通过',{ kind: 'ask' })
    add('qa','批准失效')
    add('arch','执行中')
    assert.match(show().text, /测试 有提问 架构 进行中/)
    parent.versions.push({hash:'changed'})
    assert.doesNotMatch(show().text, /已通过|有提问/)
  })
  test(name + ' · 同版已通过，历史和已关闭的任务不展示为当前进度', () => {
    const { add, show, parent } = sample(flow)
    add('qa','通过')
    add('arch','通过')
    assert.match(show().text, /测试 已通过 架构 已通过/)
    parent.team.closed = { accepted:true, version:1, hash:'current' }
    assert.doesNotMatch(show().html, /inbox-review/)
  })
}
test('工作流 · 同角色的前置节点不能补全下一节点的复验结果', () => {
  const { add, show, plan } = sample(true)
  plan.nodes.unshift({ id: 'pre', title: '评估', roles:['qa'], kind:'step', needs:[] })
  plan.nodes[1].needs = ['pre']
  add('qa','通过',{ node: 'pre' })
  add('arch','重启待核实')
  assert.doesNotMatch(show().text, /已通过/)
  assert.deepEqual(show().target.people,['架构'])
})
