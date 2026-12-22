// A3 · 复核与返工链路。复核服务用回环地址上的模拟服务，Codex 用替身。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { KEY, chatReply, harness, implement, makeRepo, mockReview, newTask, until } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const { unescapeAll } = require('../runtime/redact.cjs')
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

test('解析：六个字段齐全且编号唯一才算完成；任何一条不合格整份标为未能解析，不补、不猜', () => {
  assert.equal(review.parse(200, chatReply(JSON.stringify(FINDINGS))).findings.length, 2)
  const fenced = review.parse(200, chatReply('```json\n' + JSON.stringify(FINDINGS) + '\n```'))
  assert.equal(fenced.status, 'done')
  const empty = review.parse(200, chatReply('{"findings":[]}'))
  assert.deepEqual([empty.status, empty.findings], ['done', []])
  const prose = review.parse(200, chatReply('我觉得代码不错，没有大问题。'))
  assert.deepEqual([prose.status, prose.raw], ['unparsed', '我觉得代码不错，没有大问题。'])
  assert.equal(review.parse(200, 'not json').status, 'unparsed')
  assert.equal(review.parse(502, 'bad gateway').status, 'failed')

  const good = FINDINGS.findings[0]
  const bad = (patch, label) => {
    const list = [{ ...good, ...patch }]
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete list[0][k]
    assert.equal(review.findings(JSON.stringify({ findings: list })), null, label)
  }
  // R 复核反例：只有标题的残缺记录。
  assert.equal(review.parse(200, chatReply('{"findings":[{"title":"only"}]}')).status, 'unparsed')
  bad({ id: undefined }, '缺编号')
  bad({ id: '1x' }, '编号格式不对')
  bad({ file: undefined }, '缺文件')
  bad({ file: '' }, '文件为空')
  bad({ line: undefined }, '缺 line 字段')
  bad({ line: 0 }, '行号为 0')
  bad({ severity: 'critical' }, '严重度不合法')
  bad({ detail: '' }, '说明为空')
  bad({ title: '   ' }, '标题为空')
  assert.equal(review.findings(JSON.stringify([good])), null, '必须是 {findings: [...]} 对象')
  // 明确的 null 行号可以接受。
  assert.equal(review.findings(JSON.stringify({ findings: [{ ...good, line: null }] })).length, 1)
  // R 复核反例：同一次复核里编号重复（F3-2 / X / X），整份不合格，不能拿来返工。
  const dup = { findings: ['F3-2', 'X', 'X'].map((id, i) => ({ ...good, id, title: 'item' + i })) }
  assert.equal(review.findings(JSON.stringify(dup)), null)
})

test('截断：只在完整字符边界截，不超过 120 KB，正文是原文的有效前缀', () => {
  const task = { goal: 'g', conditions: [{ id: 'C1', text: 'c' }] }
  // R 复核反例：122879 个 ASCII 字节后跟一个三字节字符，上限正好落在字符中间。
  const one = 'a'.repeat(review.MAX_MATERIAL - 1) + '字' + 'tail'
  const cut = review.build({ task, snap: { layers: [{ layer: '未暂存', file: 'a', text: one }], untracked: [] }, files: ['a'], model: 'm' })
  assert.equal(cut.files[0].sent, review.MAX_MATERIAL - 1)
  assert.ok(!JSON.parse(cut.body).messages[1].content.includes('\uFFFD'))
  // 多文件共用预算，含四字节字符。
  const emoji = '😀'.repeat(20000)
  const multi = review.build({
    task,
    snap: {
      layers: [
        { layer: '未暂存', file: 'x', text: 'x'.repeat(100 * 1024) },
        { layer: '未暂存', file: 'y', text: emoji },
        { layer: '未暂存', file: 'z', text: 'never' },
      ],
      untracked: [],
    },
    files: ['x', 'y', 'z'],
    model: 'm',
  })
  const sent = multi.files.reduce((n, f) => n + f.sent, 0)
  assert.ok(sent <= review.MAX_MATERIAL)
  assert.equal(multi.files[1].sent % 4, 0, '四字节字符不能被切开')
  assert.ok(emoji.startsWith(review.prefix(emoji, multi.files[1].sent)))
  assert.deepEqual([multi.files[2].sent, multi.files[2].omitted], [0, true])
  assert.ok(!multi.body.includes('\uFFFD'))
  assert.equal(multi.totalBytes, Buffer.byteLength(multi.body))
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
  assert.deepEqual([r.usage.input, r.usage.output, r.usage.cached, r.usage.usd], [1200, 80, null, undefined], '服务没报缓存和费用，就不写')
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

test('重复批准只发一次：回复返回前、返回后重发同一批准都被拒绝；正文与预览逐字节一致', async (t) => {
  // 回复由测试放行，两条拒绝路径的先后次序不再取决于调度。
  let release
  const gate = new Promise((r) => (release = r))
  const { mock, h, w } = await setup(t, async () => {
    await gate
    return { text: chatReply(JSON.stringify(FINDINGS)) }
  })
  // Codex 收到的提示词包含目标和每一条验收条件（替身记录了真实 stdin）。
  const first = h.calls().find((c) => c.args[0] === 'exec')
  for (const text of ['在仓库根目录新建 notes.txt', 'notes.txt 存在', '不改动 orders.csv'])
    assert.ok(first.prompt.includes(text), text)

  const n = w.task().versions.length
  fs.appendFileSync(path.join(w.task().repo.workspace, 'notes.txt'), '备注："加急,周五"\\n\t\\\\路径\n第二行\n')
  // 等后台扫描记下新版本；手动刷新会和它抢，偶尔被当成过期请求拒绝。
  await until(() => w.task().versions.length > n)
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  const { id: previewId, body } = w.task().preview
  assert.ok(body.includes('加急'))
  await w.command('approve')
  await until(() => !w.task().preview && w.task().reviews?.[0]?.status === 'sending')
  await until(() => mock.requests.length === 1)
  const rev = w.task().rev
  const again = { op: previewId, rev }

  // 回复返回前：修订号仍对得上，走到许可检查，预览已被第一次批准消耗。
  await w.command('approve', again, /许可已失效/)
  assert.equal(mock.requests.length, 1)

  // 回复返回后：结果写入使修订号前进，先被修订检查拦下。
  release()
  await until(() => w.task().reviews?.[0]?.status === 'done')
  assert.ok(w.task().rev > rev)
  await w.command('approve', again, /版本或状态已变化/)

  await new Promise((r) => setTimeout(r, 300))
  assert.equal(mock.requests.length, 1)
  // 用收到的原始字节比对，不经字符串转换。
  assert.equal(Buffer.compare(mock.requests[0].raw, Buffer.from(body)), 0)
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

// 数据目录下的每个文件（含 SQLite 的 -wal、-shm）都不含密钥。
// 逐个文件检查：字面不能出现密钥，把文件里所有 \uXXXX 转义（任意层）解开后也不能出现。
// 这样等于把每个 JSON 文件按格式解析、包括嵌套在字符串里的 JSON 也解析后再比较。
function assertNoKey(root, key, skip = []) {
  const files = fs
    .readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !skip.some((d) => path.join(e.parentPath, e.name).startsWith(d + path.sep)))
  for (const e of files) {
    const file = path.join(e.parentPath, e.name)
    const bytes = fs.readFileSync(file)
    assert.ok(!bytes.includes(key), '字面 · ' + file)
    assert.ok(!unescapeAll(bytes.toString('latin1')).includes(key) && !unescapeAll(bytes.toString('utf8')).includes(key), '转义 · ' + file)
  }
  return files.map((e) => e.name)
}

test('R 复核反例：正常回复里回显密钥，任务库、WAL、留档、投影和返工提示词都不含明文', async (t) => {
  const key = 'sk-echo-' + randomUUID()
  const echoed = { findings: [{ ...FINDINGS.findings[0], detail: '服务回显了 ' + key + ' 这个值' }] }
  const mock = await mockReview(t, () => ({ text: chatReply(JSON.stringify(echoed)) }))
  const repo = makeRepo(t)
  const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: mock.base, CORVIX_REVIEW_API_KEY: key, CORVIX_REVIEW_MODEL: 'm' } })
  const w = h.launch()
  await newTask(w, repo)
  await implement(w)
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status === 'done')
  const r = w.task().reviews[0]
  assert.equal(r.findings[0].detail, '服务回显了 *** 这个值')
  assert.equal(mock.requests[0].headers.authorization, 'Bearer ' + key)
  assert.ok(!JSON.stringify(w.data).includes(key), 'IPC 投影')
  await w.command('preview', { item: 'rework', review: r.id, findings: ['F1'] })
  assert.ok(w.task().preview.prompt.includes('***') && !w.task().preview.prompt.includes(key), '返工提示词')
  await w.command('reject')
  const names = assertNoKey(h.root, key)
  assert.ok(names.includes('state.db'))
})

// 服务把密钥的首字符写成 \\uXXXX：原始文本里找不到明文，解码之后才出现。
const escapeFirst = (text, key) => text.replace(key, '\\u' + key.charCodeAt(0).toString(16).padStart(4, '0') + key.slice(1))

for (const [name, reply] of [
  // 外层转义：choices[0].message.content 这一层解码后出现明文。
  ['外层 JSON', (key, echoed) => ({ text: escapeFirst(chatReply(JSON.stringify(echoed)), key) })],
  // 内层转义：content 里的问题列表解码后才出现明文。
  ['问题列表 JSON', (key, echoed) => ({ text: chatReply(escapeFirst(JSON.stringify(echoed), key)) })],
  // 错误回复里的转义。
  ['错误回复', (key) => ({ status: 500, text: escapeFirst(JSON.stringify({ error: { message: 'bad key ' + key } }), key) })],
  // 不是问题列表的回复：原文留档也要遮蔽。
  ['未能解析的回复', (key) => ({ text: escapeFirst(chatReply('我看了代码，' + key + ' 看起来没问题'), key) })],
]) {
  test('R 复审反例：' + name + '用转义写出密钥，解码后任务库、WAL、留档、投影和返工提示词都不含明文', async (t) => {
    const key = 'sk-esc-' + randomUUID()
    const echoed = { findings: [{ ...FINDINGS.findings[0], detail: '服务回显了 ' + key + ' 这个值' }] }
    const mock = await mockReview(t, () => reply(key, echoed))
    assert.ok(!mock.requests.length)
    const repo = makeRepo(t)
    const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: mock.base, CORVIX_REVIEW_API_KEY: key, CORVIX_REVIEW_MODEL: 'm' } })
    const w = h.launch()
    await newTask(w, repo)
    await implement(w)
    await w.command('preview', { item: 'review', files: ['notes.txt'] })
    await w.command('approve')
    await until(() => w.task().reviews?.[0]?.status !== 'sending')
    assert.equal(mock.requests.length, 1)
    // 证明反例成立：模拟服务发出的原始字节里没有明文，不能靠字面替换挡住。
    assert.ok(!reply(key, echoed).text.includes(key))
    const r = w.task().reviews[0]
    assert.ok(!JSON.stringify(w.data).includes(key), 'IPC 投影')
    if (r.status === 'done') {
      assert.equal(r.findings[0].detail, '服务回显了 *** 这个值')
      await w.command('preview', { item: 'rework', review: r.id, findings: ['F1'] })
      assert.ok(w.task().preview.prompt.includes('***') && !w.task().preview.prompt.includes(key), '返工提示词')
      await w.command('reject')
    } else assert.ok(JSON.stringify(r).includes('***'), r.status)
    const names = assertNoKey(h.root, key)
    assert.ok(names.includes('state.db') && names.includes('response.json'))
    // 按数据格式读回留档：外层 JSON 解析后，content 里的问题列表再解析一次，都不能还原出密钥。
    const archived = fs.readFileSync(path.join(h.root, 'runs', 'review-' + r.id, 'response.json'), 'utf8')
    const outer = JSON.parse(archived)
    const content = outer?.choices?.[0]?.message?.content
    let inner = content
    try {
      inner = JSON.parse(content)
    } catch {}
    assert.ok(!JSON.stringify(outer).includes(key) && !JSON.stringify(inner ?? '').includes(key), '留档读回')
    for (const f of inner?.findings ?? []) assert.ok(!f.detail.includes(key), '留档里的问题')
  })
}

test('工作树里出现复核密钥：快照正文、Codex 日志、事件和最后一条消息在运行中和结束后都不含明文；版本照常变化；拒绝外发', async (t) => {
  const mock = await mockReview(t, () => ({ text: chatReply(JSON.stringify(FINDINGS)) }))
  const repo = makeRepo(t)
  // 替身把 secret.txt 的内容写进输出（含首字符转义的一行）、错误输出和最终回答，然后停留 2 秒才退出。
  // 文件内容直接以密钥开头，所以转义的正是密钥本身的首字符。
  const h = harness(t, { env: env(mock.base), vars: { FAKE_CODEX_ECHO: 'secret.txt', FAKE_CODEX_LINGER: '2000' } })
  const w = h.launch()
  await newTask(w, repo)
  const workspace = w.task().repo.workspace
  fs.writeFileSync(path.join(workspace, 'secret.txt'), KEY + '\n')
  await w.command('refresh')
  const before = w.task().versions.length
  const shown0 = JSON.stringify(w.task().versions.at(-1))
  assert.ok(shown0.includes('***') && !shown0.includes(KEY), '刷新后快照正文已遮蔽')
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  // 运行中：等到转义那一行已经写进日志，再扫描一次。
  await until(() => w.task().events.some((e) => e.title.startsWith('转义 ')))
  assert.ok(w.task().op, '此时 Codex 仍在运行')
  assertNoKey(h.root, KEY, [workspace])
  await until(() => !w.task().op)
  assert.ok(w.task().versions.length > before, '版本照常变化')
  const latest = w.task().versions.at(-1)
  assert.ok(!JSON.stringify(latest).includes(KEY), '快照正文已遮蔽')
  fs.appendFileSync(path.join(workspace, 'secret.txt'), KEY + '-2\n')
  await w.command('refresh')
  assert.notEqual(w.task().versions.at(-1).hash, latest.hash)
  const events = w.task().events.map((e) => e.title).join('\n')
  assert.ok(events.includes('读到 ***') && events.includes('转义 ***'), events)
  const op = w.task().operations.at(-1)
  assert.equal(op.lastMessage, '最后一条 ***')
  assert.ok(!JSON.stringify(w.data).includes(KEY), 'IPC 投影')
  await w.command('preview', { item: 'review', files: ['secret.txt'] }, /出现了已保存的密钥/)
  assert.equal(mock.requests.length, 0)
  const names = assertNoKey(h.root, KEY, [workspace])
  assert.ok(['state.db', 'stdout.jsonl', 'stderr.log'].every((n) => names.includes(n)), names.join(','))
  assert.ok(!names.includes('last.txt'))
  // 按格式读回原始日志：每行解析后都不含密钥。
  const runDir = path.join(h.root, 'runs', op.id)
  for (const line of fs.readFileSync(path.join(runDir, 'stdout.jsonl'), 'utf8').trim().split('\n'))
    assert.ok(!JSON.stringify(JSON.parse(line)).includes(KEY) && !JSON.parse(line)?.item?.text?.includes(KEY), line)
})

test('请求在途时代码被改：迟到的结果只属于旧版本，不能用来返工', async (t) => {
  let release
  const gate = new Promise((r) => (release = r))
  const { mock, w } = await setup(t, () => gate.then(() => ({ text: chatReply(JSON.stringify(FINDINGS)) })))
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('approve')
  await until(() => mock.requests.length === 1)
  const before = w.task().versions.length
  fs.appendFileSync(path.join(w.task().repo.workspace, 'notes.txt'), '在途期间的外部修改\n')
  await until(() => w.task().versions.length > before)
  release()
  await until(() => w.task().reviews[0].status === 'done')
  const r = w.task().reviews[0]
  assert.equal(r.stale, true)
  assert.equal(w.task().state, '待复核')
  await w.command('preview', { item: 'rework', review: r.id, findings: ['F1'] }, /属于旧版本/)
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
