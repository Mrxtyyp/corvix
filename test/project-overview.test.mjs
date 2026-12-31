// 使用工作台的真实待办分类和定位签名。用合成的岗位回执验证计数，不启动任何工具。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'

const out = await build({
  stdin: { resolveDir: path.resolve(import.meta.dirname, '../src'), contents: `
    export * from './project-overview'
    export * from './task-queue'` },
  bundle: true, format: 'esm', platform: 'node', write: false,
})
const { projectOverview, taskQueue, inboxTarget, matchesInbox } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'))

function task(id, source = '/Users/demo/商城', changes = {}) {
  const people = ['dev','qa','arch'].map(role => ({ id:role, role, title:role }))
  const parent = { id, type:'repo', title:'导出', repo:{source}, versions:[{hash:'a'}], operations:[], team:{at:1,people} }
  const view = { id, rev:'1', round:1, status:'待开始', stage:'dev', roles:['dev'], turns:[], ...changes }
  const tasks = [parent]
  function active(role, phase, pending=false) {
    const child = id + '-' + role
    const op = { id:'op-'+child, generation:2, phase, pending:pending ? {id:'approval'} : undefined }
    tasks.push({ id:child, parentTeam:id, type:'repo', operations:[], op })
    view.turns.push({ id:op.id, task:child, role, phase, active:true, pending, round:1, version:1 })
  }
  return { tasks, parent, view, active }
}
const data = (...rows) => ({ tasks:rows.flatMap(r=>r.tasks), teams:rows.map(r=>r.view) })
const overview = (...rows) => projectOverview(taskQueue(data(...rows)))
const ids = list => list.map(v=>v.id)

test('同一项目同一任务只计一次，平行岗位和重复摘要不会放大数字', () => {
  const a = task('a',undefined,{status:'执行中',stage:'check'})
  a.active('qa','执行中')
  a.active('arch','执行中')
  const b = task('b')
  const result = overview(a,b,a)
  assert.equal(result.length,1)
  assert.deepEqual(ids(result[0].执行中),['a'])
  assert.deepEqual(ids(result[0].待处理),['b'])
  assert.deepEqual(result[0].异常,[])
})

test('各项目异常中待核实优先，两组各自保持队列顺序，审批仍优先于核实', () => {
  const failed = (id, source) => task(id,source,{status:'失败',stage:''})
  function unknown(id, source) {
    const row = task(id,source,{status:'待审批',stage:''})
    row.active('qa','执行结果未知')
    return row
  }
  const other = '/Users/demo/仓库'
  const approval = unknown('approval')
  approval.active('arch','等待操作审批',true)
  const queue = taskQueue(data(
    failed('f2'), failed('other-f',other), unknown('other-u',other),
    unknown('u2'), task('dispatch'), failed('f1'), approval,
    task('retry',undefined,{status:'失败',stage:'retry'}), unknown('u1'),
  ))
  assert.equal(queue.items.get('u2').label,'待核实')
  assert.equal(queue.items.get('retry').label,'待核实')
  assert.equal(queue.items.get('f2')?.label,undefined)
  assert.equal(queue.items.get('approval').label,'待批准')
  const rows = projectOverview(queue)
  assert.deepEqual(rows.map(row=>ids(row.异常)),[['u2','retry','u1','f2','f1'],['other-u','other-f']])
  assert.deepEqual(ids(rows[0].待处理),['approval','dispatch'])
  assert.equal(inboxTarget(queue,'approval').task,'approval-arch')
})

test('审批与待核实同时出现先定位审批，核实后重新归类，旧回执不能带走新任务', () => {
  const a = task('a',undefined,{status:'待审批',stage:''})
  a.active('qa','执行结果未知')
  a.active('arch','等待操作审批',true)
  const first = taskQueue(data(a))
  assert.deepEqual(ids(projectOverview(first)[0].待处理),['a'])
  const target = inboxTarget(first,'a')
  assert.equal(target.task,'a-arch')
  a.view.turns.pop()
  const after = taskQueue(data(a))
  assert.deepEqual(ids(projectOverview(after)[0].异常),['a'])
  assert.equal(inboxTarget(after,'a').task,'a-qa')
  assert.equal(matchesInbox({...data(a),selected:'a-arch'},target),false)
  a.view.turns = []
  a.view.stage = 'accept'
  assert.deepEqual(ids(overview(a)[0].待处理),['a'])
})

test('已结束项目不占行，主动终止不算异常，验收后版本变化仍需核对', () => {
  const stopped = task('stop',undefined,{status:'失败',stage:''})
  stopped.parent.team.closed = {accepted:false}
  const ok = task('ok',undefined,{status:'已完成'})
  const closed = task('closed',undefined,{status:'已关闭'})
  assert.deepEqual(overview(ok,closed,stopped),[])
  const drift = task('changed',undefined,{status:'失败',stage:'',label:'验收后版本变化'})
  drift.parent.team.closed = {accepted:true}
  assert.deepEqual(ids(overview(ok,closed,stopped,drift)[0].异常),['changed'])
})

test('同名目录按源项目隔离，Windows 斜杠、长名称、缺少来源以及重新排序', () => {
  const a=task('a','/Users/demo/甲/orders')
  const b=task('b','D:\\用户\\乙\\orders')
  const c=task('c','D:/用户/乙/orders/')
  const d=task('d','/Users/demo/agent-spaces/mock')
  const e=task('e','')
  const f=task('f','/work/'+'长'.repeat(150))
  const find = rows => Object.fromEntries(rows.flatMap(row=>row.待处理.map(t=>[t.id,row.name])))
  const rows = overview(a,b,c,d,e,f)
  const labels = find(rows)
  assert.notEqual(labels.a,labels.b)
  assert.equal(labels.b,labels.c)
  assert.equal(labels.d,'独立空间')
  assert.equal(labels.e,'独立空间')
  assert.equal(labels.f.length,150)
  assert.doesNotMatch(JSON.stringify(labels), /Users|demo|甲|乙|mock|用户|work/)
  assert.deepEqual(find(overview(f,e,d,c,b,a)),labels)
})

test('工作流的人工关卡、混合失败中的提问按原待办分类，未确认的中断只计入异常', () => {
  const flow = task('flow',undefined,{status:'待审批', stage:'', gate:'end', rows:[{id:'verify',status:'done'},{id:'end',status:'approval'}]})
  flow.parent.team.flow = {version:1,title:'核对',nodes:[
    {id:'verify',kind:'step',roles:['qa'],needs:[],title:'核对'},
    {id:'end',kind:'approval',roles:[],needs:['verify'],title:'确认'},
  ],approvals:[],resets:[]}
  const ask = task('ask',undefined,{stage:'',status:'失败',next:[{node:'verify',role:'qa',retry:true}]})
  ask.parent.operations.push({id:'op'})
  ask.view.turns.push({id:'op',task:'ask',node:'verify',role:'qa',round:1,phase:'正常退出',verdict:'提问'})
  const failed = task('fail',undefined,{stage:'retry',status:'失败'})
  const q=taskQueue(data(flow,ask,failed))
  assert.equal(q.incomplete,false)
  assert.equal(q.items.get('ask').label,'待答复')
  const [row]=projectOverview(q)
  assert.deepEqual(ids(row.待处理).sort(),['ask','flow'])
  assert.deepEqual(ids(row.异常),['fail'])
})

test('空队列、孤立摘要、操作缺失都不会变成可点击数字', () => {
  const t = task('broken')
  t.view.turns.push({id:'unknown',task:'removed',active:true})
  assert.deepEqual(overview(),[])
  assert.deepEqual(overview(t),[])
  assert.deepEqual(projectOverview(taskQueue({teams:[t.view],tasks:[]})),[])
})

test('以源目录身份区分项目，工作树、同名和新建时间不影响归属；审批先于派发', () => {
  const one = task('a')
  const two = task('b',undefined,{status:'待审批',stage:''})
  const three = task('c')
  for (const row of [one,two,three]) {
    row.parent.repo.workspace = '/tmp/'+row.parent.id
    row.parent.repo.sourceId = row === three ? 'other' : 'active'
  }
  two.active('qa','等待审批',true)
  const rows=overview(one,two,three)
  assert.equal(rows.length,2)
  assert.deepEqual(ids(rows[0].待处理),['b','a'])
  assert.deepEqual(ids(rows[1].待处理),['c'])
  assert.notEqual(rows[0].name,rows[1].name)
  assert.ok(rows.every(row=>!row.name.includes('active') && !row.name.includes('other')))
})
