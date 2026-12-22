// A6a：设置存储、钥匙串（测试用文件代替）、复核者配置来源、远程检测、CLI 检测。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { chatReply, harness, implement, makeRepo, mockReview, newTask, tempDir, until } from './helpers/harness.mjs'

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
  assert.deepEqual(w.data.settings.executor, { kind: 'cli', tool: 'codex' })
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

test('环境变量齐全时复核者由环境变量提供，设置页只读', async (t) => {
  const key = newKey()
  const h = harness(t, {
    env: { CORVIX_REVIEW_BASE_URL: 'https://env.example.invalid/v1', CORVIX_REVIEW_MODEL: 'env-m', CORVIX_REVIEW_API_KEY: key },
  })
  const w = h.launch()
  await w.ready()
  assert.deepEqual(w.data.settings.reviewer, { kind: 'api', origin: 'env', baseUrl: 'https://env.example.invalid/v1', model: 'env-m' })
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'cli', tool: 'claude' } }, /环境变量/)
  assert.ok(!JSON.stringify(w.data).includes(key))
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
  await until(() => w.data.settings.profiles[0].check?.stage === '文本响应')
  assert.equal(w.data.settings.profiles[0].check.ok, true)
  assert.equal(mock.requests.length, 1)
  const body = JSON.parse(mock.requests[0].body)
  assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'stream'])
  assert.ok(!mock.requests[0].body.includes('notes.txt') && !mock.requests[0].body.includes('orders'))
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
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'cli', tool: 'claude', path: fake('claude-out', false) } })
  await settings(w, 'detect')
  assert.equal(w.data.settings.clis.claude.status, 'login-unknown')
})
