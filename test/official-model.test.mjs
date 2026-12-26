// 官方模型安装：真实调度器配合模拟账号，覆盖岗位占用、解除引用后重试和正常安装，不访问官网。
import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { openChat, say, items } from './helpers/chat.mjs'
const { createAccount } = createRequire(import.meta.url)('../runtime/account.cjs')

const site = 'https://account.example.test'
const profile = { name: 'Corvix 官方 · 8', baseUrl: site + '/v1' }
const models = [{ id: 'example/old', points: 5 }, { id: 'example/new', points: 8 }]
const secret = () => randomUUID().replaceAll('-', '') + 'abcdefghijk'

// 账号接口只在内存里应答；安装请求与 main.cjs 发给调度器的内容一致。
async function official(w) {
  const saved = new Map(), keys = [], revoked = []
  const token = secret()
  const request = async (url, opts) => {
    const send = (v) => new Response(JSON.stringify(v))
    if (url.endsWith('/login')) return send({ token })
    if (url.endsWith('/me')) return send({ id: 8, name: 'test', credits: 50, models })
    if (url.endsWith('/model-key')) { keys.push(secret()); return send({ key: keys.at(-1) }) }
    if (url.endsWith('/revoke-model')) { revoked.push(JSON.parse(opts.body).hash); return send({ ok: true }) }
    throw Error('unexpected ' + url)
  }
  const install = async (next, key) => {
    const prior = w.data.settings.profiles.find((p) => p.name === next.name && p.baseUrl === next.baseUrl)
    const r = await w.command('settings', { action: 'save-profile', official: true, profile: { ...next, id: prior?.id }, key }, /^/)
    if (r.error) throw Object.assign(Error('未收到模型配置成功的回执'), { refusal: r.refused ? r.error : undefined })
  }
  const vault = { get: (k) => saved.get(k), set: (k, v) => saved.set(k, v), remove: (k) => saved.delete(k) }
  const account = createAccount({ root: '/isolated', site, vault, request, openExternal() {}, install })
  await account('login', { login: 'test-user', password: 'test-passphrase' })
  return { keys, revoked, add: (i) => account('install', { uid: 8, ...models[i] }) }
}
const role = (w, name, value) => w.command('settings', { action: 'set-role', role: name, value })
const saveAgent = (w, executor, old) => w.command('agent-profile', { action: 'save', ...(old && { agentId: old.id, agentRev: old.rev }), profile: { name: '架构师', description: '', prompt: '核对依赖', access: 'read', executor } })
const added = (w) => w.data.settings.profiles.find((p) => p.name === profile.name)

test('旧官方模型被岗位占用时列出使用者并保持原样，解除引用后可重试', async (t) => {
  const { w, profile: own } = await openChat(t, () => ({ content: '记住了' }))
  await say(w, '历史消息')
  const history = JSON.stringify(items(w))
  const { add, keys, revoked } = await official(w)
  assert.equal((await add(0)).installed, true)
  const api = (model) => ({ kind: 'api', profile: added(w).id, model })
  const other = { kind: 'api', profile: own, model: 'chat-m' }
  await role(w, 'reviewer', api('example/old'))
  await saveAgent(w, api('example/old'))
  const before = JSON.stringify([w.data.settings, w.data.agents])

  const both = await add(1)
  assert.match(both.error, /没有添加 example\/new/)
  assert.match(both.error, /独立复核者、智能体“架构师”使用/)
  assert.match(both.error, /“模型与工具”和“智能体中心”/)
  assert.match(both.error, /历史对话没有改动.*授权已撤销/)
  assert.ok(!keys.some((k) => JSON.stringify(both).includes(k)))
  assert.equal(revoked.length, 1)
  assert.equal(JSON.stringify([w.data.settings, w.data.agents]), before)

  // 只剩智能体引用时，也不能悄悄替换掉它的模型。
  await role(w, 'reviewer', null)
  const agent = await add(1)
  assert.match(agent.error, /正在被智能体“架构师”使用。请到“智能体中心”/)
  assert.equal(added(w).model, 'example/old')
  assert.equal(revoked.length, 2)

  await saveAgent(w, other, w.data.agents[0])
  assert.equal((await add(1)).installed, true)
  assert.equal(added(w).model, 'example/new')
  assert.equal(revoked.length, 2)
  assert.equal(w.data.settings.profiles.length, 2)
  assert.deepEqual(w.data.agents[0].executor, other)
  // 原对话仍用自己的服务，历史没有变化，还能继续。
  assert.equal(JSON.stringify(items(w)), history)
  await say(w, '继续')
  assert.equal(items(w, 'assistant').length, 2)
})

test('没有写明模型的执行者按默认模型算占用；重新添加同一模型不受影响', async (t) => {
  const { w, profile: own } = await openChat(t, () => ({ content: '好' }))
  const { add, revoked } = await official(w)
  await add(0)
  await role(w, 'executor', { kind: 'api', profile: added(w).id })
  assert.match((await add(1)).error, /正在被开发执行者使用。请到“模型与工具”改用/)
  assert.equal(added(w).model, 'example/old')
  assert.equal((await add(0)).installed, true)
  assert.equal(revoked.length, 1)
  await role(w, 'executor', { kind: 'api', profile: own })
  assert.equal((await add(1)).installed, true)
})
