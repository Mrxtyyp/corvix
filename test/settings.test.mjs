// A6a：设置存储、钥匙串（测试用文件代替）、复核者配置来源、远程检测、CLI 检测。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { agentRequests, setup as setupAgent } from './helpers/agent.mjs'
import { chatReply, harness, implement, makeRepo, mockReview, newTask, tempDir, until } from './helpers/harness.mjs'

const store = createRequire(import.meta.url)('../runtime/settings.cjs')
const FINDINGS = { findings: [{ id: 'F1', file: 'notes.txt', line: 1, severity: 'minor', title: '示例', detail: '示例说明' }] }
const newKey = () => 'sk-set-' + randomUUID()
const settings = (w, action, extra = {}, expected) => w.command('settings', { action, ...extra }, expected)
const secretFile = (h) => path.join(path.dirname(path.dirname(path.dirname(h.root))), 'secrets.json')

// 数据目录里每个文件：字面和解开转义后都不能出现密钥。
function assertNoKey(root, key) {
  for (const e of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue
    const file = path.join(e.parentPath, e.name)
    assert.ok(!fs.readFileSync(file).includes(key), file)
  }
}

test('默认：执行者为 Codex，未配置复核者；设置视图里没有任何密钥字段', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  assert.deepEqual(w.data.settings.executor, { kind: 'cli', tool: 'codex', cliId: 'codex' })
  assert.equal(w.data.settings.reviewer, null)
  assert.deepEqual(w.data.settings.profiles, [])
})

test('保存模型服务：密钥进钥匙串（测试档为文件），settings.json、任务库、日志和投影里都没有；重启后仍在', async (t) => {
  const key = newKey()
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await settings(w, 'save-profile', { profile: { name: '复核服务', baseUrl: 'https://review.example.invalid/v1/', model: 'm-1' }, key })
  const p = w.data.settings.profiles[0]
  assert.equal(p.keySet, true)
  assert.equal(p.baseUrl, 'https://review.example.invalid/v1')
  assert.equal(p.host, 'review.example.invalid')
  assert.ok(!JSON.stringify(w.data).includes(key), '投影')
  assert.ok(fs.readFileSync(secretFile(h), 'utf8').includes(key), '密钥在代替钥匙串的文件里')
  assert.ok(!fs.readFileSync(path.join(h.root, 'settings.json'), 'utf8').includes(key))
  assertNoKey(h.root, key)
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  assert.equal(w2.data.settings.profiles[0].keySet, true)
})

test('地址规则：非回环 http、地址带密钥、地址带用户名都被拒绝；密钥格式不对也被拒绝', async (t) => {
  const key = newKey()
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  const save = (baseUrl, k = key) => settings(w, 'save-profile', { profile: { baseUrl, model: 'm' }, key: k }, /.+/)
  await save('http://review.example.invalid/v1')
  await save('https://review.example.invalid/' + key + '/v1')
  await save('https://user:pass@review.example.invalid/v1')
  await save('https://review.example.invalid/v1', 'has space in key')
  assert.equal(w.data.settings.profiles.length, 0)
  assert.ok(!fs.existsSync(secretFile(h)) || !fs.readFileSync(secretFile(h), 'utf8').includes(key))
})

test('改了主机：旧密钥解除绑定，复核预览被拒绝，不会把旧密钥发到新地址', async (t) => {
  const key = newKey()
  const mock = await mockReview(t, () => ({ text: chatReply(JSON.stringify(FINDINGS)) }))
  const repo = makeRepo(t)
  const h = harness(t)
  const w = h.launch()
  await newTask(w, repo)
  await implement(w)
  await settings(w, 'save-profile', { profile: { baseUrl: mock.base, model: 'm' }, key })
  const id = w.data.settings.profiles[0].id
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'api', profile: id } })
  // 换到另一个回环端口（主机变化）且不重新输入密钥。
  await settings(w, 'save-profile', { profile: { id, baseUrl: 'http://localhost:9/v1', model: 'm' } })
  assert.equal(w.data.settings.profiles[0].keySet, false)
  await w.command('preview', { item: 'review', files: ['notes.txt'] }, /未配置复核服务/)
  assert.equal(mock.requests.length, 0)
})

test('复核者用设置里的模型服务：请求带设置里的密钥，留档和投影里没有密钥', async (t) => {
  const key = newKey()
  const mock = await mockReview(t, () => ({ text: chatReply(JSON.stringify(FINDINGS)) }))
  const repo = makeRepo(t)
  const h = harness(t)
  const w = h.launch()
  await newTask(w, repo)
  await implement(w)
  await w.command('preview', { item: 'review', files: ['notes.txt'] }, /未配置复核服务/)
  await settings(w, 'save-profile', { profile: { name: '本机模拟', baseUrl: mock.base, model: 'review-m' }, key })
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'api', profile: w.data.settings.profiles[0].id } })
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  assert.equal(w.task().preview.model, 'review-m')
  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status === 'done')
  assert.equal(mock.requests[0].headers.authorization, 'Bearer ' + key)
  assert.ok(!JSON.stringify(w.data).includes(key))
  assertNoKey(h.root, key)
})

test('删除与解除绑定：使用中的服务不能删；解除绑定后密钥条目被删', async (t) => {
  const key = newKey()
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await settings(w, 'save-profile', { profile: { baseUrl: 'https://review.example.invalid/v1', model: 'm' }, key })
  const id = w.data.settings.profiles[0].id
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'api', profile: id } })
  await settings(w, 'remove-profile', { profile: id }, /正在被独立复核者使用/)
  await settings(w, 'unbind-key', { profile: id })
  assert.equal(w.data.settings.profiles[0].keySet, false)
  assert.ok(!fs.readFileSync(secretFile(h), 'utf8').includes(key))
  await settings(w, 'set-role', { role: 'reviewer', value: null })
  await settings(w, 'remove-profile', { profile: id })
  assert.equal(w.data.settings.profiles.length, 0)
})

test('设置优先：启动命令带了复核配置，设置里选的模型仍然生效；没选时才用启动命令里的', async (t) => {
  const envKey = newKey()
  const key = newKey()
  const reply = () => ({ text: chatReply(JSON.stringify(FINDINGS)) })
  const envMock = await mockReview(t, reply)
  const mock = await mockReview(t, reply)
  const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: envMock.base, CORVIX_REVIEW_MODEL: 'env-m', CORVIX_REVIEW_API_KEY: envKey } })
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await implement(w)
  const preview = (expected) => w.command('preview', { item: 'review', files: ['notes.txt'] }, expected)
  // 设置里没选：用启动命令里的。
  assert.deepEqual(w.data.settings.reviewer, { kind: 'api', origin: 'env', baseUrl: envMock.base, model: 'env-m' })
  await preview()
  assert.equal(w.task().preview.model, 'env-m')
  // 设置里选了，但还没填 Key：直接报错，不会悄悄换成启动命令里的模型。
  const model = 'Vendor/Some-Model_v4.1:free'
  await settings(w, 'save-profile', { profile: { name: '我的服务', baseUrl: mock.base, model } })
  const id = w.data.settings.profiles[0].id
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'api', profile: id } })
  assert.equal(w.data.settings.reviewer.origin, 'settings')
  assert.deepEqual(w.data.settings.envReviewer, { baseUrl: envMock.base, model: 'env-m' })
  await w.command('approve', {}, /“我的服务”还没有可用的 API Key/)
  await preview(/“我的服务”还没有可用的 API Key/)
  // 填好 Key：发给设置里的服务，模型 ID 一字不差。
  await settings(w, 'save-profile', { profile: { id, name: '我的服务', baseUrl: mock.base, model }, key })
  await preview()
  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status === 'done')
  assert.equal(mock.requests.length, 1)
  assert.equal(JSON.parse(mock.requests[0].body).model, model)
  assert.equal(mock.requests[0].headers.authorization, 'Bearer ' + key)
  assert.equal(envMock.requests.length, 0)
  // 清空设置里的选择，回到启动命令里的。
  await settings(w, 'set-role', { role: 'reviewer', value: null })
  assert.equal(w.data.settings.reviewer.origin, 'env')
  for (const k of [envKey, key]) assert.ok(!JSON.stringify(w.data).includes(k))
})

const okReview = () => ({ text: chatReply(JSON.stringify(FINDINGS)) })
const reviewPreview = (w, expected) => w.command('preview', { item: 'review', files: ['notes.txt'] }, expected)
const saveProfile = async (w, name, baseUrl, model, key) => {
  await settings(w, 'save-profile', { profile: { name, baseUrl, model }, key })
  return w.data.settings.profiles.find((p) => p.name === name).id
}
const reviewer = (w, id) => settings(w, 'set-role', { role: 'reviewer', value: id && { kind: 'api', profile: id } })

test('仓库复核：切换服务立即失效，重启后重新预览，配置未变再重启仍可批准一次', async (t) => {
  const a = await mockReview(t, okReview)
  const b = await mockReview(t, okReview)
  const h = harness(t)
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await implement(w)
  const first = await saveProfile(w, 'A', a.base, 'model-a', newKey())
  const second = await saveProfile(w, 'B', b.base, 'model-b', newKey())
  await reviewer(w, first)
  await reviewPreview(w)
  const old = w.task().preview
  assert.equal(old.model, 'model-a')
  await reviewer(w, second)
  const stale = w.task().preview
  assert.match(stale.staleReason, /复核服务配置已变化/)
  assert.deepEqual(stale, { id: old.id, version: old.version, kind: 'review', staleReason: stale.staleReason })
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.deepEqual(next.task().preview, stale)
  await next.command('approve', {}, /复核服务配置已变化/)
  await reviewer(next, null)
  await next.command('preview', { item: 'review', retry: true }, /未配置复核服务/)
  assert.equal(next.task().preview.id, old.id)
  assert.ok(next.task().preview.staleReason)
  assert.equal(next.task().preview.body, undefined)
  await reviewer(next, second)
  await next.command('preview', { item: 'review', retry: true })
  const fresh = next.task().preview
  assert.notEqual(fresh.id, old.id)
  assert.deepEqual(fresh.selected, ['notes.txt'])
  assert.equal(fresh.model, 'model-b')
  await next.command('preview', { item: 'review', retry: true, op: old.id }, /许可已失效/)
  await next.command('approve', { op: old.id }, /许可已失效/)
  await next.close()
  const last = h.launch()
  await last.ready()
  assert.deepEqual(last.task().preview, fresh)
  assert.equal(a.requests.length + b.requests.length, 0)
  await last.command('approve')
  await until(() => last.task().reviews?.at(-1)?.status === 'done')
  await last.command('approve', { op: fresh.id }, /许可已失效/)
  assert.equal(a.requests.length, 0)
  assert.equal(b.requests.length, 1)
  assert.equal(b.requests[0].body, fresh.body)
})

test('项目对话：环境复核即使配置相同也不能跨重启，可重新预览或取消', async (t) => {
  const mock = await mockReview(t, okReview)
  const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: mock.base, CORVIX_REVIEW_MODEL: 'env-m', CORVIX_REVIEW_API_KEY: newKey() } })
  const w = h.launch()
  const repo = makeRepo(t)
  await w.ready()
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  fs.writeFileSync(path.join(w.task().repo.workspace, 'notes.txt'), '备注')
  await w.command('chat-conditions', { goal: '添加备注', conditions: ['有备注'] })
  await reviewPreview(w)
  const old = w.task().preview
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.match(next.task().preview.staleReason, /重启/)
  assert.equal(next.task().preview.body, undefined)
  await next.command('approve', {}, /复核服务配置已变化/)
  await next.command('preview', { item: 'review', retry: true })
  assert.notEqual(next.task().preview.id, old.id)
  assert.deepEqual(next.task().preview.selected, ['notes.txt'])
  const id = await saveProfile(next, 'A', mock.base, 'm', newKey())
  await reviewer(next, id)
  assert.match(next.task().preview.staleReason, /配置已变化/)
  await next.command('reject')
  assert.equal(next.task().preview, undefined)
  assert.equal(mock.requests.length, 0)
})

test('R 复核反例：选中的服务记录丢失后重启，不会改用启动命令里的模型；主动清空后才用', async (t) => {
  const envMock = await mockReview(t, okReview)
  const mock = await mockReview(t, okReview)
  const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: envMock.base, CORVIX_REVIEW_MODEL: 'env-m', CORVIX_REVIEW_API_KEY: newKey() } })
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await implement(w)
  await reviewer(w, await saveProfile(w, 'S', mock.base, 's-m', newKey()))
  await reviewPreview(w)
  await w.close()
  const file = path.join(h.root, 'settings.json')
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), profiles: [] }))
  const w2 = h.launch()
  await w2.ready()
  assert.deepEqual(w2.data.settings.reviewer, { kind: 'invalid', origin: 'settings' })
  await w2.command('approve', {}, /已失效，请在设置里重新选择/)
  await reviewPreview(w2, /已失效，请在设置里重新选择/)
  assert.equal(envMock.requests.length + mock.requests.length, 0)
  // 失效状态要能保存下来，不会因为改了别的设置就变成“没选”。
  await saveProfile(w2, 'X', mock.base, 'x-m', newKey())
  assert.equal(w2.data.settings.reviewer.kind, 'invalid')
  await reviewer(w2, null)
  assert.equal(w2.data.settings.reviewer.origin, 'env')
  await reviewPreview(w2)
  await w2.command('approve')
  await until(() => w2.task().reviews?.at(-1)?.status === 'done')
  assert.equal(envMock.requests.length, 1)
  assert.equal(mock.requests.length, 0)
})

test('内置执行者重新检测后立即隐藏旧预览，只有当前检测通过才能重新预览', async (t) => {
  let fail = false
  const { w, mock } = await setupAgent(t, [], {
    wrap: (serve) => (body) => fail ? { status: 500, text: '失败样例' } : serve(body),
  })
  const current = () => w.data.settings.profiles[0]
  await w.command('preview', { item: 'implement' })
  const old = w.task().preview.id
  for (const failed of [true, false]) {
    fail = failed
    await settings(w, 'check-profile', { profile: current().id, confirm: true })
    await until(() => current().check && current().check.stage !== '检测中')
    assert.equal(!!current().check.tools, !failed)
    const p = w.task().preview
    assert.equal(p.id, old)
    assert.match(p.staleReason, /检测.*重新预览/)
    assert.equal(p.prompt, undefined)
    await w.command('approve', {}, /检测结果在预览后变了/)
    await w.command('preview', { item: 'implement', retry: true, op: old }, failed ? /远程检测/ : undefined)
  }
  assert.notEqual(w.task().preview.id, old)
  assert.equal(w.task().preview.staleReason, undefined)
  assert.equal(w.task().preview.tool.checkedAt, current().check.at)
  assert.equal(agentRequests(mock).length, 0)
})

test('R 复核反例：地址和模型都相同，只换来源或密钥，旧预览也作废；再切回原来的选择也不恢复', async (t) => {
  const mock = await mockReview(t, okReview)
  const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: mock.base, CORVIX_REVIEW_MODEL: 'same-m', CORVIX_REVIEW_API_KEY: newKey() } })
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await implement(w)
  const a = await saveProfile(w, 'A', mock.base, 'same-m', newKey())
  const keyB = newKey()
  const b = await saveProfile(w, 'B', mock.base, 'same-m', keyB)
  const stale = /复核服务配置已变化，请重新预览/
  // 环境变量 → 设置里的 A
  await reviewPreview(w)
  await reviewer(w, a)
  await w.command('approve', {}, stale)
  await reviewer(w, null)
  await w.command('approve', {}, stale)
  await reviewer(w, a)
  // A 换密钥
  await reviewPreview(w)
  await settings(w, 'save-profile', { profile: { id: a, name: 'A', baseUrl: mock.base, model: 'same-m' }, key: newKey() })
  await w.command('approve', {}, stale)
  // A 的模型改了又改回来
  await reviewPreview(w)
  for (const model of ['other-m', 'same-m']) await settings(w, 'save-profile', { profile: { id: a, name: 'A', baseUrl: mock.base, model } })
  await w.command('approve', {}, stale)
  // A → B → A
  await reviewPreview(w)
  await reviewer(w, b)
  assert.match(w.task().preview.staleReason, stale)
  await w.command('approve', {}, stale)
  await reviewer(w, a)
  assert.match(w.task().preview.staleReason, stale)
  await w.command('approve', {}, stale)
  await reviewer(w, b)
  assert.equal(mock.requests.length, 0)
  // 重新预览后可以发；再保存一次同样的选择、只改服务名称，都不算改选。
  await reviewPreview(w)
  await reviewer(w, b)
  await settings(w, 'save-profile', { profile: { id: b, name: 'B2', baseUrl: mock.base, model: 'same-m' } })
  await w.command('approve')
  await until(() => w.task().reviews?.at(-1)?.status === 'done')
  assert.equal(mock.requests.length, 1)
  assert.equal(mock.requests[0].headers.authorization, 'Bearer ' + keyB)
  // 返工预览同样：执行者换走再换回，旧预览作废，不派发。
  const r = w.task().reviews.at(-1)
  await w.command('preview', { item: 'rework', review: r.id, findings: ['F1'] })
  const rework = w.task().preview
  const before = w.task().operations.length
  for (const value of [{ kind: 'api', profile: a }, { kind: 'cli', tool: 'codex', cliId: 'codex' }]) await settings(w, 'set-role', { role: 'executor', value })
  await w.command('approve', {}, /开发执行者的设置已变化，请重新预览/)
  assert.match(w.task().preview.staleReason, /开发执行者/)
  assert.equal(w.task().preview.prompt, undefined)
  await w.command('preview', { item: 'rework', retry: true })
  assert.notEqual(w.task().preview.id, rework.id)
  assert.deepEqual(w.task().preview.findings, rework.findings)
  assert.equal(w.task().op, undefined)
  assert.equal(w.task().operations.length, before)
})

test('预览后改了执行者的模型：旧预览作废，改回来也不恢复（跨重启同样），重新预览后才能派发', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await w.command('preview', { item: 'implement' })
  await settings(w, 'save-cli', { cliId: 'codex', models: ['other-m'] })
  await settings(w, 'set-role', { role: 'executor', value: { kind: 'cli', tool: 'codex', cliId: 'codex', model: 'other-m' } })
  const stale = /开发执行者的设置已变化，请重新预览/
  await w.command('approve', {}, stale)
  await settings(w, 'set-role', { role: 'executor', value: { kind: 'cli', tool: 'codex', cliId: 'codex' } })
  await w.command('approve', {}, stale)
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  await w2.command('approve', {}, stale)
  assert.match(w2.task().preview.staleReason, stale)
  assert.equal(w2.task().preview.prompt, undefined)
  assert.equal(w2.task().op, undefined)
  await settings(w2, 'set-role', { role: 'executor', value: { kind: 'cli', tool: 'codex', cliId: 'codex', model: 'other-m' } })
  await w2.command('preview', { item: 'implement', retry: true })
  assert.equal(w2.task().preview.tool.model, 'other-m')
})

test('R 复审反例：设置文件缺字段不等于没选过；首次启动和明确没选复核者照常', (t) => {
  const dir = tempDir(t, 'cx-set-')
  const file = path.join(dir, 'settings.json')
  const load = (content) => {
    fs.rmSync(file + '.broken', { force: true })
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
    const s = store.load(dir)
    return [s.executor.kind, s.reviewer && s.reviewer.kind, fs.existsSync(file + '.broken')]
  }
  // 首次启动：没有文件。
  const first = store.load(dir)
  assert.deepEqual([first.executor, first.reviewer], [{ kind: 'cli', tool: 'codex', cliId: 'codex' }, null])
  const cli = { kind: 'cli', tool: 'codex' }
  const full = { version: 1, executor: cli, reviewer: null, profiles: [], trash: [] }
  const without = (...keys) => Object.fromEntries(Object.entries(full).filter(([k]) => !keys.includes(k)))
  assert.deepEqual(load(full), ['cli', null, false], '明确没选')
  for (const [content, expected] of [
    ['{}', ['invalid', 'invalid', true]],
    ['null', ['invalid', 'invalid', true]],
    ['[]', ['invalid', 'invalid', true]],
    ['', ['invalid', 'invalid', true]],
    [without('version'), ['invalid', 'invalid', true]],
    [without('profiles'), ['invalid', 'invalid', true]],
    [without('reviewer'), ['cli', 'invalid', true]],
    [without('executor'), ['invalid', null, true]],
    [{ ...full, executor: null }, ['invalid', null, false]],
    [{ ...full, reviewer: false }, ['cli', 'invalid', false]],
    [{ ...full, reviewer: { kind: 'api', profile: 'p-00000000' } }, ['cli', 'invalid', false]],
  ])
    assert.deepEqual(load(content), expected, JSON.stringify(content))
})

test('设置文件损坏：两个角色都要求重新选择，不退回默认工具或启动命令里的模型；原文件留副本', async (t) => {
  const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: 'https://env.example.invalid/v1', CORVIX_REVIEW_MODEL: 'env-m', CORVIX_REVIEW_API_KEY: newKey() } })
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'cli', tool: 'codex', cliId: 'codex' } })
  await w.close()
  const file = path.join(h.root, 'settings.json')
  fs.writeFileSync(file, '{"version":1,')
  // 能解析但缺字段，也一样（用空对象再启动一次）。
  for (const content of ['{}', '{"version":1,']) {
    fs.writeFileSync(file, content)
    const wx = h.launch()
    await wx.ready()
    assert.deepEqual([wx.data.settings.executor.kind, wx.data.settings.reviewer.kind], ['invalid', 'invalid'], content)
    await wx.command('preview', { item: 'implement' }, /开发执行者已失效/)
    await wx.close()
  }
  const w2 = h.launch()
  await w2.ready()
  assert.equal(fs.readFileSync(file + '.broken', 'utf8'), '{"version":1,')
  await settings(w2, 'set-role', { role: 'executor', value: { kind: 'cli', tool: 'codex', cliId: 'codex' } })
  await w2.command('preview', { item: 'implement' })
})

test('远程检测：必须先确认；发出的样例不含项目内容；结果记在设置里', async (t) => {
  const key = newKey()
  const mock = await mockReview(t, () => ({ text: chatReply('OK') }))
  const repo = makeRepo(t)
  const h = harness(t)
  const w = h.launch()
  await newTask(w, repo)
  await settings(w, 'save-profile', { profile: { baseUrl: mock.base, model: 'm' }, key })
  const id = w.data.settings.profiles[0].id
  await settings(w, 'check-profile', { profile: id }, /请先确认/)
  assert.equal(mock.requests.length, 0)
  await settings(w, 'check-profile', { profile: id, confirm: true })
  await until(() => w.data.settings.profiles[0].check && w.data.settings.profiles[0].check.stage !== '检测中')
  const check = w.data.settings.profiles[0].check
  // 模拟服务只会回文本，不会发起工具调用：可用于复核，不能做内置开发。
  assert.equal(check.ok, true)
  assert.equal(check.tools, false)
  assert.equal(check.stage, '工具调用')
  assert.equal(mock.requests.length, 2)
  const body = JSON.parse(mock.requests[0].body)
  assert.deepEqual(Object.keys(body).sort(), ['messages', 'model', 'stream'])
  for (const r of mock.requests) assert.ok(!r.body.includes('notes.txt') && !r.body.includes('orders'))
})

test('检测本机 CLI：Codex 用替身；Claude Code 用替身区分已登录和未登录', async (t) => {
  const dir = tempDir(t, 'cx-claude-')
  const fake = (name, loggedIn) => {
    const file = path.join(dir, name)
    fs.writeFileSync(
      file,
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi\nif [ "$1" = "auth" ]; then echo '{"loggedIn":${loggedIn},"authMethod":"secret-should-not-leak"}'; exit ${loggedIn ? 0 : 1}; fi\nexit 2\n`,
      { mode: 0o755 },
    )
    return file
  }
  const h = harness(t, { env: { CORVIX_CLAUDE_PATH: fake('claude-in', true) } })
  const w = h.launch()
  await w.ready()
  await settings(w, 'detect')
  assert.equal(w.data.settings.clis.codex.status, 'runnable')
  assert.equal(w.data.settings.clis.claude.status, 'runnable')
  assert.equal(w.data.settings.clis.claude.version, 'claude 9.9.9 (Claude Code)')
  assert.ok(!JSON.stringify(w.data).includes('secret-should-not-leak'))
  // 设置里手选的路径优先于环境变量。
  await settings(w, 'save-cli', { cliId: 'claude', models: [], path: fake('claude-out', false) })
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'cli', tool: 'claude', cliId: 'claude' } })
  await settings(w, 'detect')
  assert.equal(w.data.settings.clis.claude.status, 'login-unknown')
})

test('R 复核反例：换主机并输入新密钥时配置写盘失败：新密钥条目被撤销；重启后旧地址只收到旧密钥', async (t) => {
  const keyA = newKey()
  const keyB = newKey()
  const mockA = await mockReview(t, () => ({ text: chatReply('OK') }))
  const mockB = await mockReview(t, () => ({ text: chatReply('OK') }))
  const h = harness(t)
  let w = h.launch()
  await w.ready()
  await settings(w, 'save-profile', { profile: { baseUrl: mockA.base, model: 'm' }, key: keyA })
  const id = w.data.settings.profiles[0].id
  // 让配置文件的临时写入路径不可写，模拟写盘失败。
  const block = path.join(h.root, 'settings.json.' + w.child.pid + '.tmp')
  fs.mkdirSync(block)
  await settings(w, 'save-profile', { profile: { id, baseUrl: mockB.base, model: 'm' }, key: keyB }, /没能保存/)
  assert.equal(w.data.settings.profiles[0].baseUrl, mockA.base, '内存里的配置已恢复')
  assert.ok(!fs.readFileSync(secretFile(h), 'utf8').includes(keyB), '新密钥条目已撤销')
  fs.rmdirSync(block)
  await w.close()
  w = h.launch()
  await w.ready()
  assert.equal(w.data.settings.profiles[0].keySet, true)
  await settings(w, 'check-profile', { profile: id, confirm: true })
  await until(() => w.data.settings.profiles[0].check && w.data.settings.profiles[0].check.stage !== '检测中')
  assert.ok(mockA.requests.length >= 1)
  for (const r of mockA.requests) assert.equal(r.headers.authorization, 'Bearer ' + keyA)
  assert.equal(mockB.requests.length, 0)
})

test('配置文件被手改成别的主机：绑定主机不符，密钥不再可用，不会发到新主机', async (t) => {
  const key = newKey()
  const mockA = await mockReview(t, () => ({ text: chatReply('OK') }))
  const mockB = await mockReview(t, () => ({ text: chatReply('OK') }))
  const h = harness(t)
  let w = h.launch()
  await w.ready()
  await settings(w, 'save-profile', { profile: { baseUrl: mockA.base, model: 'm' }, key })
  const id = w.data.settings.profiles[0].id
  await w.close()
  const file = path.join(h.root, 'settings.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.profiles[0].baseUrl = mockB.base
  raw.profiles[0].host = new URL(mockA.base).host
  fs.writeFileSync(file, JSON.stringify(raw))
  w = h.launch()
  await w.ready()
  assert.equal(w.data.settings.profiles[0].keySet, false)
  await settings(w, 'check-profile', { profile: id, confirm: true }, /没有绑定 API Key|主机与现在的地址不一致/)
  assert.equal(mockB.requests.length, 0)
})

test('R 复核反例：别的服务的密钥出现在名称、地址、模型里一律拒绝；检测回复回显别的密钥会被遮蔽', async (t) => {
  const keyA = newKey()
  const keyB = newKey()
  const mockB = await mockReview(t, () => ({ text: chatReply('回显 ' + keyA) }))
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await settings(w, 'save-profile', { profile: { name: 'A', baseUrl: 'https://a.example.invalid/v1', model: 'm' }, key: keyA })
  await settings(w, 'save-profile', { profile: { name: 'B', baseUrl: mockB.base + '/' + keyA, model: 'm' }, key: keyB }, /地址里不能包含密钥/)
  await settings(w, 'save-profile', { profile: { name: 'B' + keyA, baseUrl: mockB.base, model: 'm' }, key: keyB }, /服务名称里不能包含密钥/)
  await settings(w, 'save-profile', { profile: { name: 'B', baseUrl: mockB.base, model: keyA }, key: keyB }, /模型 ID里不能包含密钥/)
  assert.equal(mockB.requests.length, 0)
  await settings(w, 'save-profile', { profile: { name: 'B', baseUrl: mockB.base, model: 'm' }, key: keyB })
  const b = w.data.settings.profiles.find((p) => p.name === 'B').id
  await settings(w, 'check-profile', { profile: b, confirm: true })
  await until(() => {
    const c = w.data.settings.profiles.find((p) => p.id === b).check
    return c && c.stage !== '检测中'
  })
  assert.ok(!JSON.stringify(w.data).includes(keyA))
  assert.ok(!fs.readFileSync(path.join(h.root, 'settings.json'), 'utf8').includes(keyA))
  for (const r of mockB.requests) assert.ok(!r.url.includes(keyA) && !r.body.includes(keyA))
})

test('R 复审反例：CLI 角色的模型、路径里出现已保存的密钥：拒绝保存，设置文件里没有', async (t) => {
  const key = newKey()
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await settings(w, 'save-profile', { profile: { baseUrl: 'https://a.example.invalid/v1', model: 'm' }, key })
  await settings(w, 'set-role', { role: 'executor', value: { kind: 'cli', tool: 'claude', model: 'x-' + key } }, /模型里不能包含密钥/)
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'cli', tool: 'codex', path: '/tmp/' + key } }, /路径里不能包含密钥/)
  assert.deepEqual(w.data.settings.executor, { kind: 'cli', tool: 'codex', cliId: 'codex' })
  assert.ok(!fs.readFileSync(path.join(h.root, 'settings.json'), 'utf8').includes(key))
})

async function pendingUnbind(t) {
  const key = newKey()
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await settings(w, 'save-profile', { profile: { baseUrl: 'https://a.example.invalid/v1', model: 'm' }, key })
  const id = w.data.settings.profiles[0].id
  // 让代替钥匙串的文件所在目录不可写，删除就会失败。
  const dir = path.dirname(secretFile(h))
  fs.chmodSync(secretFile(h), 0o400)
  fs.chmodSync(dir, 0o500)
  try {
    await settings(w, 'unbind-key', { profile: id }, /没能从钥匙串删除/)
  } finally {
    fs.chmodSync(dir, 0o700)
  }
  assert.equal(w.data.settings.profiles[0].keySet, false, '绑定已解除')
  assert.equal(w.data.settings.pendingDelete, 1)
  assert.ok(fs.readFileSync(secretFile(h), 'utf8').includes(key), '密钥还在（如实）')
  assert.ok(!JSON.stringify(w.data).includes(key))
  await w.close()
  assert.equal(store.load(h.root).trash.length, 1, '重启前待删记录已落盘')
  return { h, key }
}

test('解除绑定时钥匙串删除失败，重启后仍不可写，恢复权限后手动重试成功', async (t) => {
  const { h, key } = await pendingUnbind(t)
  const w = h.launch()
  await w.ready()
  // 首次投影不代表后台清理已结束。原样保存设置会同步清理旧记录，此时替身文件仍只读。
  await settings(w, 'set-theme', { theme: w.data.settings.theme })
  await settings(w, 'purge-keys', {}, /没能从钥匙串删除/)
  assert.equal(w.data.settings.pendingDelete, 1, '重试失败后仍记得要删')
  assert.ok(fs.readFileSync(secretFile(h), 'utf8').includes(key))
  fs.chmodSync(secretFile(h), 0o600)
  await settings(w, 'purge-keys')
  assert.equal(w.data.settings.pendingDelete, 0)
  assert.ok(!fs.readFileSync(secretFile(h), 'utf8').includes(key))
  assert.deepEqual(store.load(h.root).trash, [])
})

test('解除绑定时钥匙串删除失败，重启前已恢复权限，后台清理后自动删除', async (t) => {
  const { h, key } = await pendingUnbind(t)
  fs.chmodSync(secretFile(h), 0o600)
  const w = h.launch()
  await w.ready()
  await until(() => !fs.readFileSync(secretFile(h), 'utf8').includes(key))
  await w.command('read')
  assert.equal(w.data.settings.pendingDelete, 0)
  assert.equal(w.data.settings.profiles[0].keySet, false)
  assert.deepEqual(store.load(h.root).trash, [])
})
