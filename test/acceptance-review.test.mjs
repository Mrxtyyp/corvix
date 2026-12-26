// 首版验收场景 T06、T07。只使用本机回环端口，测试凭据每次重新生成。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import review from '../runtime/review.cjs'
import { call, chat } from './helpers/agent.mjs'
import { chatReply, harness, makeRepo, mockReview, newTask, until } from './helpers/harness.mjs'

const empty = () => ({ text: chatReply('{"findings":[]}') })
const settings = (w, action, extra) => w.command('settings', { action, ...extra })
const preview = w => w.command('preview', { item: 'review', files: ['notes.txt'] })

async function sample(t) {
  const h = harness(t)
  const w = h.launch()
  await newTask(w, makeRepo(t))
  const dir = w.task().repo.workspace
  fs.writeFileSync(path.join(dir, 'notes.txt'), '选中的备注样例\n')
  fs.writeFileSync(path.join(dir, 'extra.txt'), '不随请求发出\n')
  await w.command('refresh')
  return { h, w }
}

test('首版 T06 · 工具结果回传失败后只能复核，鉴权、限流和超时分别报告', async t => {
  let mode = 'tools'
  const mock = await mockReview(t, body => {
    if (mode === 'timeout') return null
    if (mode === 'review') return empty()
    if (mode !== 'tools') return { status: mode, text: '模拟拒绝' }
    const req = JSON.parse(body)
    if (!req.tools) return { text: chatReply('OK') }
    if (req.messages.some(m => m.role === 'tool')) return { text: chatReply('') }
    return { text: chat(call('echo_number', { n: 7 })) }
  })
  const { h, w } = await sample(t)
  const key = 'sk-sample-' + randomUUID()
  await settings(w, 'save-profile', { profile: { name: '本机样例', baseUrl: mock.base, model: 'local' }, key })
  const profile = w.data.settings.profiles[0].id
  const check = () => w.data.settings.profiles[0].check
  for (const role of ['executor','reviewer']) await settings(w, 'set-role', { role, value: { kind: 'api', profile } })
  const probe = async () => {
    await settings(w, 'check-profile', { profile, confirm: true })
    await until(() => check() && check().stage !== '检测中')
    await w.command('preview', { item: 'implement' }, /支持工具调用/)
    assert.ok(!w.task().op)
  }
  await probe()
  assert.deepEqual([check().ok, check().tools, check().stage], [true, false, '工具结果回传'])
  assert.equal(mock.requests.length, 3)
  assert.ok(mock.requests.every(r => !r.body.includes('选中的备注样例')))
  mode = 'review'
  await preview(w)
  await w.command('approve')
  await until(() => w.task().reviews.at(-1)?.status === 'done')
  assert.equal(mock.requests.length, 4)
  assert.ok(!JSON.parse(mock.requests[3].body).tools)
  for (const [status, stage] of [[401, '鉴权'], [429, '响应']]) {
    mode = status
    const before = mock.requests.length
    await probe()
    assert.equal(check().ok, false)
    assert.equal(check().stage, stage)
    assert.ok(check().message.includes('HTTP ' + status))
    assert.equal(mock.requests.length, before + 1)
  }
  // 直接缩短检测函数的等待时间，避免每轮回归都等一分钟。
  mode = 'timeout'
  const result = await review.probe({ url: mock.base + '/chat/completions', key, model: 'local', timeout: 1000, env: {} })
  assert.equal(result.stage, '连接')
  assert.equal(result.ok, false)
  assert.match(result.message, /可能已经送达并计费/)
  assert.equal(mock.requests.length, 7)
  assert.equal(h.calls().filter(c => c.args[0] === 'exec').length, 0)
  assert.equal(w.task().operations.filter(op => op.kind === 'implement').length, 0)
})

test('首版 T07 · 更换接收地址、取消复核后，重新批准只发所选文件，留档不含凭据', async t => {
  const old = await mockReview(t, empty)
  const next = await mockReview(t, empty)
  const { h, w } = await sample(t)
  const oldKey = 'sk-old-' + randomUUID(), newKey = 'sk-new-' + randomUUID()
  const save = (baseUrl, key, id) => settings(w, 'save-profile', { profile: { id, baseUrl, model: 'review' }, key })
  await save(old.base, oldKey)
  const profile = w.data.settings.profiles[0].id
  await settings(w, 'set-role', { role: 'reviewer', value: { kind: 'api', profile } })
  await save(next.base, undefined, profile)
  assert.equal(w.data.settings.profiles[0].keySet, false)
  await w.command('preview', { item: 'review', files: ['notes.txt'] }, /未配置复核服务/)
  await save(next.base, newKey, profile)
  await preview(w)
  const cancelled = w.task().preview.id
  await w.command('reject')
  assert.equal(old.requests.length + next.requests.length, 0)
  await preview(w)
  const chosen = w.task().preview
  assert.notEqual(chosen.id, cancelled)
  assert.equal(chosen.url, next.base + '/chat/completions')
  assert.deepEqual(chosen.files.map(f => f.path), ['notes.txt'])
  assert.match(chosen.body, /选中的备注样例/)
  assert.doesNotMatch(chosen.body, /不随请求发出|extra\.txt/)
  await w.command('approve', { op: cancelled }, /许可已失效/)
  await w.command('approve')
  await until(() => w.task().reviews.at(-1)?.status === 'done')
  assert.equal(old.requests.length, 0)
  assert.equal(next.requests.length, 1)
  const sent = next.requests[0]
  assert.ok(sent.headers.authorization === 'Bearer ' + newKey)
  assert.ok(sent.raw.equals(Buffer.from(chosen.body)))
  for (const key of [oldKey, newKey]) {
    assert.ok(!sent.body.includes(key))
    assert.ok(!JSON.stringify(w.data).includes(key))
  }
  await w.close()
  const entries = fs.readdirSync(h.root, { recursive: true, withFileTypes: true })
  for (const e of entries.filter(e => e.isFile())) {
    const bytes = fs.readFileSync(path.join(e.parentPath, e.name))
    assert.ok(!bytes.includes(oldKey) && !bytes.includes(newKey), '测试数据目录中出现了凭据')
  }
})
