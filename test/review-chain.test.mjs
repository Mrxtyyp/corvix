// A3 · 复核与返工链路。复核服务用回环地址上的模拟服务，Codex 用替身。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { KEY, chatReply, harness, implement, makeRepo, mockReview, newTask, until } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const review = require('../runtime/review.cjs')

const FINDINGS = {
  findings: [
    { id: 'F1', file: 'notes.txt', line: 1, severity: 'blocker', title: '默认导出多了一列', detail: '不勾选时应保持旧模板' },
    { id: 'F2', file: 'notes.txt', line: null, severity: 'minor', title: '命名可以更清楚', detail: '建议改名' },
  ],
}
const env = (base) => ({ CORVIX_REVIEW_BASE_URL: base, CORVIX_REVIEW_API_KEY: KEY, CORVIX_REVIEW_MODEL: 'review-model' })

// ---------- 单元：配置、请求体、解析 ----------

test('复核配置：缺变量时说明原因；只允许 https 或本机回环上的 http', () => {
  assert.match(review.config({}).reason, /未配置复核服务/)
  const ok = review.config(env('https://gateway.example.com/v1/'))
  assert.equal(ok.url, 'https://gateway.example.com/v1/chat/completions')
  assert.equal(review.config(env('http://127.0.0.1:8080/v1')).ok, true)
  assert.equal(review.config(env('http://localhost:11434/v1')).ok, true)
  assert.match(review.config(env('http://gateway.example.com/v1')).reason, /https/)
  assert.match(review.config(env('https://user:pw@gateway.example.com/v1')).reason, /用户名或密码/)
  assert.match(review.config(env('not a url')).reason, /无效/)
})

test('请求体：只含所选文件，同样输入得到同样字节，超过 120 KB 截断并标明', () => {
  const task = { goal: '目标', conditions: [{ id: 'C1', text: '条件一' }] }
  const snap = {
    layers: [
      { layer: '未暂存', file: 'a.txt', text: 'diff --git a/a.txt b/a.txt\n+a\n' },
      { layer: '未暂存', file: 'secret.env', text: 'diff --git a/secret.env b/secret.env\n+TOKEN=x\n' },
    ],
    untracked: [{ file: 'b.txt', text: 'diff --git a/b.txt b/b.txt\n+b\n' }],
  }
  const one = review.build({ task, snap, files: ['a.txt', 'b.txt'], model: 'm' })
  const two = review.build({ task, snap, files: ['a.txt', 'b.txt'], model: 'm' })
  assert.equal(one.body, two.body)
  assert.ok(!one.body.includes('TOKEN=x'), '未选的文件不能进入请求')
  assert.deepEqual(one.files.map((f) => [f.path, f.layer]), [['a.txt', '未暂存'], ['b.txt', '新文件']])
  assert.deepEqual(review.build({ task, snap, files: ['nope'], model: 'm' }).missing, ['nope'])
  const big = { layers: [{ layer: '未暂存', file: 'big.txt', text: 'x'.repeat(200 * 1024) }], untracked: [] }
  const cut = review.build({ task, snap: big, files: ['big.txt'], model: 'm' })
  assert.equal(cut.truncated, true)
  assert.equal(cut.files[0].sent, review.MAX_MATERIAL)
})

test('解析：结构完整才算完成；结构不对整体标为未能解析，不补、不猜', () => {
  assert.equal(review.parse(200, chatReply(JSON.stringify(FINDINGS))).findings.length, 2)
  const fenced = review.parse(200, chatReply('```json\n' + JSON.stringify(FINDINGS) + '\n```'))
  assert.equal(fenced.status, 'done')
  const empty = review.parse(200, chatReply('{"findings":[]}'))
  assert.deepEqual([empty.status, empty.findings], ['done', []])
  const prose = review.parse(200, chatReply('我觉得代码不错，没有大问题。'))
  assert.deepEqual([prose.status, prose.raw], ['unparsed', '我觉得代码不错，没有大问题。'])
  assert.equal(review.parse(200, chatReply('{"findings":[{"detail":"缺标题"}]}')).status, 'unparsed')
  assert.equal(review.parse(200, 'not json').status, 'unparsed')
  assert.equal(review.parse(502, 'bad gateway').status, 'failed')
  // 缺编号或编号重复时只补编号，不改问题内容。
  const ids = review.findings(JSON.stringify([{ title: 'a' }, { id: 'X', title: 'b' }, { id: 'X', title: 'c' }]))
  assert.deepEqual(ids.map((f) => f.id), ['F1', 'X', 'F3-2'])
  assert.equal(review.findings(JSON.stringify([{ title: 'a', severity: 'critical' }]))[0].severity, 'unrated')
})

// ---------- 集成：调度器 + 模拟复核服务 + Codex 替身 ----------

async function setup(t, respond = () => ({ text: chatReply(JSON.stringify(FINDINGS)) })) {
  const mock = await mockReview(t, respond)
  const repo = makeRepo(t)
  const h = harness(t, { env: env(mock.base) })
  const w = h.launch()
  await newTask(w, repo)
  await implement(w)
  return { mock, repo, h, w }
}

test('完整链路：预览 → 发送 → 问题列表 → 勾选返工 → 旧复核过期 → 待复验', async (t) => {
  const { mock, h, w } = await setup(t)
  assert.equal(w.task().state, '待复核')

  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  const p = w.task().preview
  assert.equal(p.kind, 'review')
  assert.equal(p.url, mock.base + '/chat/completions')
  assert.equal(p.model, 'review-model')
  assert.equal(p.cost, '未知')
  assert.deepEqual(p.files.map((f) => [f.path, f.layer]), [['notes.txt', '新文件']])
  assert.equal(p.totalBytes, Buffer.byteLength(p.body))
  assert.ok(!p.body.includes(KEY))
  assert.equal(mock.requests.length, 0, '预览阶段不能发请求')

  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status === 'done')
  const r = w.task().reviews[0]
  // 发出去的就是预览的：逐字节一致；密钥只出现在请求头里。
  assert.equal(mock.requests.length, 1)
  assert.equal(mock.requests[0].body, p.body)
  assert.equal(mock.requests[0].headers.authorization, 'Bearer ' + KEY)
  assert.equal(mock.requests[0].url, '/v1/chat/completions')
  assert.deepEqual(r.findings.map((f) => f.id), ['F1', 'F2'])
  assert.deepEqual(r.usage, { input: 1200, output: 80 })
  assert.equal(r.stale, false)
  assert.equal(w.task().state, '待返工')

  // 只勾选 F1 发回 Codex。
  const op = await implement(w, 'rework', { review: r.id, findings: ['F1'] })
  assert.equal(op.kind, 'rework')
  assert.equal(op.phase, '正常退出')
  const rework = h.calls().filter((c) => c.args[0] === 'exec').at(-1)
  assert.match(rework.prompt, /默认导出多了一列/)
  assert.ok(!rework.prompt.includes('命名可以更清楚'), '未勾选的问题不能发给 Codex')
  assert.ok(!rework.env.some((k) => k.startsWith('CORVIX_')))

  // 返工改了代码：旧复核属于旧版本，任务进入待复验，旧复核不能再用来返工。
  const after = w.task()
  assert.equal(after.reviews[0].stale, true)
  assert.equal(after.state, '待复验')
  await w.command('preview', { item: 'rework', review: r.id, findings: ['F2'] }, /属于旧版本/)

  // 密钥不落盘：数据目录下的每个文件都不含密钥。
  const files = fs.readdirSync(h.root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  assert.ok(files.length > 5)
  for (const e of files) {
    const file = path.join(e.parentPath, e.name)
    assert.ok(!fs.readFileSync(file).includes(KEY), file)
  }
  assert.equal(fs.readFileSync(path.join(h.root, 'runs', 'review-' + r.id, 'request.json'), 'utf8'), p.body)
})

test('重复批准只发一次；含中文、引号、反斜杠和换行的正文与预览逐字节一致', async (t) => {
  const { mock, h, w } = await setup(t)
  // Codex 收到的提示词包含目标和每一条验收条件（替身记录了真实 stdin）。
  const first = h.calls().find((c) => c.args[0] === 'exec')
  for (const text of ['在仓库根目录新建 notes.txt', 'notes.txt 存在', '不改动 orders.csv'])
    assert.ok(first.prompt.includes(text), text)

  fs.appendFileSync(path.join(w.task().repo.workspace, 'notes.txt'), '备注："加急,周五"\\n\t\\\\路径\n第二行\n')
  await w.command('refresh')
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  const body = w.task().preview.body
  assert.ok(body.includes('加急'))
  await w.command('approve')
  await w.command('approve', {}, /许可已失效/)
  await until(() => w.task().reviews?.[0]?.status === 'done')
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(mock.requests.length, 1)
  assert.equal(Buffer.compare(Buffer.from(mock.requests[0].body), Buffer.from(body)), 0)
})

test('取消预览：模拟服务收不到任何请求', async (t) => {
  const { mock, w } = await setup(t)
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('reject')
  assert.equal(w.task().preview, undefined)
  const rejected = w.task().operations.at(-1)
  assert.deepEqual([rejected.kind, rejected.phase], ['review', '拒绝'])
  assert.equal(rejected.body, undefined, '历史里不保留请求正文')
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(mock.requests.length, 0)
})

test('预览后代码变了：批准被拒绝，不发请求', async (t) => {
  const { mock, w } = await setup(t)
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  fs.appendFileSync(path.join(w.task().repo.workspace, 'notes.txt'), '预览之后的改动\n')
  await w.command('approve', {}, /已变化|许可已失效/)
  assert.equal(mock.requests.length, 0)
})

test('回复不是问题列表：标为未能解析并保留原文，不生成问题', async (t) => {
  const { w } = await setup(t, () => ({ text: chatReply('整体不错，建议再看看边界情况。') }))
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status !== 'sending')
  const r = w.task().reviews[0]
  assert.equal(r.status, 'unparsed')
  assert.equal(r.raw, '整体不错，建议再看看边界情况。')
  assert.equal(r.findings, undefined)
  await w.command('preview', { item: 'rework', review: r.id, findings: ['F1'] }, /找不到可用的复核结果/)
})

test('服务返回错误：标为失败，错误信息里没有密钥', async (t) => {
  const { h, w } = await setup(t, () => ({ status: 401, text: '{"error":"invalid key ' + KEY + '"}' }))
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status !== 'sending')
  const r = w.task().reviews[0]
  assert.equal(r.status, 'failed')
  assert.match(r.error, /^HTTP 401/)
  assert.ok(!r.error.includes(KEY))
  // 服务把密钥回显在响应里时，留档的响应也已抹掉。
  const saved = fs.readFileSync(path.join(h.root, 'runs', 'review-' + r.id, 'response.json'), 'utf8')
  assert.ok(saved.includes('***') && !saved.includes(KEY))
})

test('复核在途时调度器崩溃：重启后标为结果未知，并说明可能已计费', async (t) => {
  const { mock, h, w } = await setup(t, () => null)
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('approve')
  await until(() => mock.requests.length === 1)
  assert.equal(w.task().state, '复核中')
  await w.command('preview', { item: 'implement' }, /复核请求还在进行中/)
  w.child.kill('SIGKILL')
  await until(() => w.child.exitCode !== null || w.child.signalCode !== null)

  const again = h.launch()
  await again.ready()
  const r = again.task().reviews[0]
  assert.equal(r.status, 'unknown')
  assert.match(r.error, /可能已发送并计费/)
  assert.notEqual(again.task().state, '复核中')
})

test('缺少复核配置或所选文件不在差异里：拒绝预览', async (t) => {
  const repo = makeRepo(t)
  const h = harness(t)
  const w = h.launch()
  await newTask(w, repo)
  await implement(w)
  await w.command('preview', { item: 'review', files: ['notes.txt'] }, /未配置复核服务/)

  const { w: w2 } = await setup(t)
  await w2.command('preview', { item: 'review', files: ['orders.csv'] }, /不在当前差异里/)
  await w2.command('preview', { item: 'review', files: [] }, /至少选择一个文件/)
})
