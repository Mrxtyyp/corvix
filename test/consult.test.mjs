// 使用真实调度器、临时项目和回环服务。只统计业务请求，检测探针由 openChat 单独处理。
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { openChat, say } from './helpers/chat.mjs'
import { until, makeRepo } from './helpers/harness.mjs'

const question = '订单备注为空时应如何处理？'
const record = w => w.data.chat.items.findLast(x => x.consult)?.consult
const done = w => until(() => record(w)?.items.every(x => x.status !== 'sending'))
const approve = (w, preview, error) => w.command('consult', { action: 'approve', preview, confirm: true }, error)

async function setup(t, answer = () => ({ content: '1. 检查空值' })) {
  const ctx = await openChat(t, answer)
  const { w, profile, repo } = ctx
  const add = async (name, extra = {}) => {
    await w.command('agent-profile', { action: 'save', profile: {
      name, prompt: name + '专属说明', access: 'read', executor: { kind: 'api', profile, model: 'chat-m' }, ...extra,
    } })
    const { id, rev } = w.data.agents.at(-1)
    return { id, rev }
  }
  const agents = [await add('测试岗', { directory: repo }), await add('架构岗')]
  const prepare = async (extra = {}, error) => {
    await w.command('consult', { action: 'prepare', agents, text: question, ...extra }, error)
    return w.data.consult
  }
  return { ...ctx, add, agents, prepare }
}

test('逐岗预览，取消零发送，双击确认只外发一次，回复只在原会话显示且不进入模型历史', async t => {
  // 固定两个回执的到达时刻，分别测试预览已消费和旧版本请求，不能靠机器快慢选中某一条保护。
  const gate = Promise.withResolvers()
  const { w, seen, repo, key, prepare } = await setup(t, async b => {
    if (b.tools) return { content: '回答后来问题' }
    await gate.promise
    return { content: '1. 验证空值\n[通过]' }
  })
  const first = await prepare()
  assert.equal(first.packets.length, 2)
  assert.equal(first.packets[0].billing, '自备 API')
  assert.ok(first.packets.every(p => p.detail.includes('127.0.0.1:')))
  await w.command('consult', { action: 'cancel', preview: first.id })
  await approve(w, first.id, /失效/)
  assert.equal(seen.length, 0)
  const draft = await prepare()
  await w.command('consult', { action: 'approve', preview: draft.id, confirm: false }, /失效/)
  await approve(w, draft.id)
  const sendingRev = w.task().rev
  try {
    await until(() => seen.length === 2)
    await approve(w, draft.id, /^咨询预览已失效，请重新核对$/)
    assert.equal(w.task().rev, sendingRev)
  } finally { gate.resolve() }
  await done(w)
  assert.ok(w.task().rev > sendingRev)
  await w.command('consult', { action:'approve', preview:draft.id, confirm:true, rev:sendingRev }, /^对话或版本已变化，请重新预览$/)
  await approve(w, draft.id, /^咨询预览已失效，请重新核对$/)
  assert.equal(w.task().consults.length, 1)
  assert.equal(seen.length, 2)
  for (const packet of draft.packets) {
    const b = JSON.parse(packet.body)
    assert.ok(seen.some(r => JSON.stringify(r) === packet.body))
    assert.equal(b.tools, undefined)
    assert.equal(b.messages.length, 2)
    assert.equal(b.messages[1].content, question)
    assert.ok(b.messages[0].content.includes(packet.title + '专属说明'))
    assert.ok(!packet.body.includes(repo) && !packet.body.includes(key))
    assert.ok(!packet.body.includes(packet.title === '测试岗' ? '架构岗' : '测试岗'))
  }
  const batch = record(w)
  assert.ok(batch.items.every(i => i.status === 'ready' && i.summary.includes('[通过]') && i.usage.input > 0))
  assert.ok(!JSON.stringify(w.task().consults).includes(question))
  assert.equal(w.data.teams.length, 0)
  assert.equal(w.task().operations.length, 0)
  await say(w, '下一个独立问题')
  assert.doesNotMatch(JSON.stringify(seen.at(-1)), /专属说明|验证空值|订单备注为空/)
})

test('迟到与非顺序回复按岗位归位，只能补问失败岗位，已成功的回复保留', async t => {
  const gate = Promise.withResolvers()
  let count = 0
  const { w, seen, prepare, agents } = await setup(t, b => {
    if (b.messages[0].content.includes('架构岗')) return gate.promise
    return ++count === 1 ? { status: 429, text: 'busy' } : { content: '1. 已完成补问' }
  })
  const p = await prepare()
  try {
    await approve(w, p.id)
    await until(() => record(w)?.items[0].status === 'failed')
    assert.equal(record(w).items[1].status, 'sending')
    await prepare({}, /先等待/)
  } finally { gate.resolve({ content: '1. 保留架构结果' }) }
  await done(w)
  const [bad, good] = record(w).items
  const retry = item => ({ batch: p.id, attempt: item.id, agentId: item.agentId })
  await prepare({ retry: retry(good) }, /无需补问/)
  const p2 = await prepare({ retry: retry(bad), text: '篡改', agents: [agents[1]] })
  assert.equal(p2.packets.length, 1)
  assert.equal(p2.text, question)
  await approve(w, p2.id)
  await done(w)
  assert.equal(seen.length, 3)
  assert.equal(seen.filter(r => r.messages[0].content.includes('架构岗')).length, 1)
  assert.equal(record(w).items.at(-1).status, 'ready')
  assert.deepEqual(record(w).items[1], good)
  await prepare({ retry: retry(bad) }, /无需补问/)
})

test('重启保留未知占用，核实前不能重发，旧预览与旧核实编号均无效', async t => {
  const { w, seen, h, prepare, agents } = await setup(t, b => b.messages[0].content.includes('架构岗') ? new Promise(() => {}) : { content: '1. 已核对' })
  const p = await prepare()
  await approve(w, p.id)
  await until(() => seen.length === 2 && record(w)?.items[0].status === 'ready')
  const task = w.data.selected
  await w.close()
  const next = h.launch()
  await next.ready()
  await next.command('select', { task, history: 0 })
  assert.deepEqual(record(next).items.map(x => x.status), ['ready', 'unknown'])
  const item = record(next).items[1]
  const retry = { batch: p.id, agentId: item.agentId, attempt: item.id }
  await approve(next, p.id, /失效/)
  await next.command('consult', { action: 'prepare', agents, text: question }, /核实/)
  await next.command('consult', { action: 'prepare', retry }, /核实/)
  await next.command('consult', { action: 'acknowledge', ...retry, confirm: true, attempt: randomUUID() }, /变化/)
  await next.command('consult', { action: 'acknowledge', ...retry, confirm: true })
  await next.command('consult', { action: 'prepare', retry })
  assert.equal(next.data.consult.packets.length, 1)
  assert.equal(seen.length, 2)
})

test('拒绝重复、跨项目、停用和敏感内容，版本和接收方变化均阻断旧确认', async t => {
  const { w, agents, add, seen, prepare, key } = await setup(t)
  await prepare({ agents: [agents[0], agents[0]] }, /不同岗位/)
  await prepare({ agents: [await add('其他岗', { directory: makeRepo(t) })] }, /其他项目/)
  await prepare({ text: key }, /敏感/)
  const first = await prepare()
  writeFileSync(path.join(w.task().repo.workspace, 'other.txt'), 'new')
  await approve(w, first.id, /变化/)
  const p = await prepare()
  await w.command('agent-profile', { action: 'toggle', agentId: agents[0].id, agentRev: agents[0].rev, enabled: false })
  assert.equal(w.data.consult, undefined)
  await approve(w, p.id, /失效/)
  await prepare({ agents: [{ id: agents[0].id, rev: agents[0].rev + 1 }] }, /启用/)
  assert.equal(seen.length, 0)
})

test('切换原会话与历史后不能复用预览，未核实的在途咨询也不能直接停用岗位', async t => {
  const gate = Promise.withResolvers()
  const { w, seen, prepare, agents } = await setup(t, () => gate.promise)
  const p = await prepare()
  const task = w.data.selected
  await w.command('select', { task, history: 1 })
  assert.equal(w.data.consult, undefined)
  await prepare({}, /切换|不可用/)
  await w.command('select', { task, history: 0 })
  await approve(w, p.id, /失效/)
  assert.equal(seen.length, 0)
  try {
    const next = await prepare()
    await approve(w, next.id)
    await until(() => seen.length === 2)
    await w.command('agent-profile', { action: 'toggle', agentId: agents[0].id, agentRev: agents[0].rev, enabled: false }, /咨询/)
  } finally { gate.resolve({content:'1. 已回复'}) }
  await done(w)
  assert.equal(w.task().title, '岗位咨询 · 测试岗、架构岗')
  assert.ok(!w.task().title.includes(question))
})

test('失败后可修复岗位再补问，锁定当前配置且只能投递到原岗位', async t => {
  const { w, prepare, agents, seen, repo, profile } = await setup(t, (_, n) => n === 1 ? {status:401,text:'unauthorized'} : {content:'1. 已恢复'})
  const p = await prepare({ agents:[agents[0]] })
  await approve(w, p.id)
  await done(w)
  const item = record(w).items[0]
  const retry = { batch:p.id, attempt:item.id, agentId:item.agentId }
  const current = () => w.data.agents.find(a => a.id === item.agentId)
  const edit = params => w.command('agent-profile', { agentId:item.agentId, agentRev:current().rev, ...params })
  await edit({ action:'toggle', enabled:false })
  await prepare({ retry }, /停用/)
  await edit({ action:'toggle', enabled:true })
  const reenabled = await prepare({ retry })
  assert.equal(reenabled.changed,true)
  assert.equal(reenabled.packets[0].agentRev,current().rev)
  await edit({ action:'save', profile:{ name:'新测试岗位', prompt:'只核对备注列', directory:repo, access:'read',
    executor:{kind:'api',profile,model:'chat-m'} } })
  assert.equal(w.data.consult,undefined)
  await approve(w,reenabled.id,/失效/)
  assert.equal(seen.length,1)
  const next = await prepare({ retry, agents:[agents[1]], text:'不能覆盖原文' })
  assert.ok(next.changed)
  assert.equal(next.packets.length,1)
  assert.equal(next.packets[0].agentId,item.agentId)
  assert.match(next.packets[0].body,/只核对备注列/)
  assert.equal(next.text,question)
  await approve(w,next.id)
  await done(w)
  assert.equal(seen.length,2)
  assert.deepEqual(JSON.parse(next.packets[0].body),seen[1])
  assert.deepEqual(record(w).items.map(i=>i.status),['failed','ready'])
})
