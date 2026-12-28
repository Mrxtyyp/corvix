// 只向本机回环替身发送虚构需求。验证建议许可不等同于执行、读文件或创建协作。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { openChat } from './helpers/chat.mjs'
import { until } from './helpers/harness.mjs'

async function setup(t, answer = () => ({ content: '1. 验证列顺序\n2. 验证空值' })) {
  const env = await openChat(t, answer)
  const { w, profile, h } = env
  const add = { name: '规划助手', prompt: '以验收为先', access: 'read', executor: { kind: 'api', profile, model: 'chat-m' } }
  await w.command('agent-profile', { action: 'save', profile: add })
  const agent = w.data.agents[0]
  const source = { agentId: agent.id, agentRev: agent.rev, scope: randomUUID(), goal: '新增备注列', mode: 'suggest' }
  const preview = async (data = {}) => {
    await w.command('plan-advice', { ...source, ...data, action: 'preview' })
    return w.data.advice
  }
  const approve = (id, data = {}, error) => w.command('plan-advice', { ...source, action: 'approve', preview: id, confirm: true, ...data }, error)
  return { ...env, add, agent, source, preview, approve, file: path.join(h.root, 'plan-advice.pending') }
}

test('预览与取消不发请求，重复确认只消费一次，建议不直接创建协作或附带项目', async t => {
  const { w, key, seen, preview, approve, source, file, repo } = await setup(t)
  const first = await preview()
  assert.equal(first.status, 'preview')
  assert.equal(first.billing, '自备 API')
  assert.ok(first.host.startsWith('127.0.0.1:'))
  assert.ok(!JSON.stringify(first).includes(key) && !first.body.includes(repo))
  assert.equal(JSON.parse(first.body).messages[1].content, source.goal)
  await w.command('plan-advice', { action: 'cancel', preview: first.id, scope: source.scope })
  await approve(first.id, {}, /失效/)
  assert.equal(seen.length, 0)
  const second = await preview()
  await approve(second.id)
  await approve(second.id, {}, /先核实|失效/)
  await until(() => w.data.advice?.status === 'ready')
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0], JSON.parse(second.body))
  assert.equal(seen[0].tools, undefined)
  assert.match(w.data.advice.summary, /验证列顺序/)
  assert.equal(w.data.teams.length, 0)
  assert.equal(w.data.tasks.length, 1)
  assert.equal(existsSync(file), false)
})

test('讨论和建议分开授权，换人、改稿、失效预览与含密钥的需求均不能发送', async t => {
  const { w, key, seen, source, preview, approve, add, agent } = await setup(t)
  const before = await preview({ mode: 'discuss' })
  assert.match(before.body, /仅讨论/)
  await approve(before.id, {}, /需求或接收方/)
  const second = await preview()
  await approve(second.id, { goal: '修改过的需求' }, /需求或接收方/)
  const third = await preview()
  await w.command('agent-profile', { action: 'save', agentId: agent.id, agentRev: agent.rev, profile: { ...add, prompt: '新职责' } })
  assert.equal(w.data.advice.status, 'expired')
  await approve(third.id, {}, /失效/)
  await w.command('plan-advice', { ...source, agentRev: w.data.agents[0].rev, goal: key, action: 'preview' }, /敏感|无效/)
  assert.equal(seen.length, 0)
})

test('重启后拒绝旧许可，已发未回只保留编号，核实前不重发', async t => {
  const { w, seen, h, source, preview, approve, file } = await setup(t, () => new Promise(() => {}))
  const p = await preview()
  await approve(p.id)
  await until(() => seen.length === 1)
  assert.equal(readFileSync(file, 'utf8'), p.id)
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(next.data.advice.status, 'unknown')
  await next.command('plan-advice', { ...source, action: 'preview' }, /先核实/)
  await next.command('plan-advice', { action: 'acknowledge', preview: randomUUID(), confirm: true }, /已变化/)
  await next.command('plan-advice', { action: 'acknowledge', preview: p.id, confirm: true })
  await next.command('plan-advice', { ...source, action: 'approve', preview: p.id, confirm: true }, /失效/)
  assert.equal(seen.length, 1)
  assert.equal(existsSync(file), false)
})

test('工具请求不能进入计划，保留待核实', async t => {
  const { w, preview, approve, seen, file } = await setup(t, () => ({ content: '1. 不可用', tool_calls: [{ id: 't', type: 'function', function: { name: 'write', arguments: '{}' } }] }))
  const p = await preview()
  await approve(p.id)
  await until(() => w.data.advice?.status === 'unknown')
  assert.equal(seen.length, 1)
  assert.equal(w.data.advice.summary, undefined)
  assert.ok(existsSync(file))
  assert.equal(w.data.teams.length, 0)
})

test('编辑器在预览回执前关闭只取消对应来源，迟到的取消也不能清除别的预览', async t => {
  const { w, source, seen, preview, approve } = await setup(t)
  const p = await preview()
  assert.match(p.baseUrl, /^http:\/\/127\.0\.0\.1:/)
  await w.command('plan-advice', { action: 'cancel', scope: randomUUID() })
  assert.equal(w.data.advice.id, p.id)
  await w.command('plan-advice', { action: 'cancel', scope: source.scope })
  assert.equal(w.data.advice, undefined)
  await approve(p.id, {}, /失效/)
  assert.equal(seen.length, 0)
})
