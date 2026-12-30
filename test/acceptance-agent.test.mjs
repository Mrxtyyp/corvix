// 对应 docs/product/acceptance.md 的首版场景。工作树、调度器、补丁和检查命令都走实际流程。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { addition, base, check as checkExport } from '../runtime/orders.cjs'
import { call, decideOn, service, toolResults, waitPending } from './helpers/agent.mjs'
import { chatReply, git, harness, implement, KEY, makeRepo, mockReview, until } from './helpers/harness.mjs'

const file = 'orders.cjs'
const task = {
  item: 'repo', title: '可选备注列', goal: '开启备注选项时增加一列，保持旧模板',
  conditions: ['默认导出及显式关闭均与旧模板一致', '开启时保留空值、逗号、引号和单元格内换行'],
}
const patch = mode => call('propose_patch', {
  summary: '修改导出逻辑', files: [{ path: file, action: 'modify', content: base + addition(mode) }],
})
// 从测试包加载检查器，工作树里的内容只作为待检查文本。
const checker = fileURLToPath(new URL('../runtime/orders.cjs', import.meta.url))
const check = (...items) => call('run_command', {
  cmd: process.execPath, args: ['-e', `
    const source = require('node:fs').readFileSync('orders.cjs', 'utf8')
    const { check } = require(process.argv[1])
    for (const item of process.argv.slice(2)) {
      const result = check(source, item)
      console.log(item, result.passed ? 'ok' : 'failed')
      if (!result.passed) process.exitCode = 1
    }`, checker, ...items], purpose: '核对 ' + items.join('、'),
})

function offline(t) {
  const h = harness(t, { env: { CORVIX_CODEX_PATH: '/missing/test-cli', CORVIX_USER_PATH: '/usr/bin:/bin' } })
  return { h, w: h.launch() }
}

async function openOrders(t, w) {
  const repo = makeRepo(t)
  fs.writeFileSync(path.join(repo, file), base)
  git(repo, 'add', '--', file)
  git(repo, 'commit', '-qm', '旧版订单样例')
  await w.ready()
  await w.command('open-repo', { path: repo })
  await w.command('new', { ...task, path: repo })
  const workspace = w.task().repo.workspace
  return { repo, workspace, read: () => fs.readFileSync(path.join(workspace, file), 'utf8') }
}

async function orders(t, script, { h, w } = offline(t)) {
  const sample = await openOrders(t, w)
  const mock = await mockReview(t, service([...script, call('finish', { summary: '样例结束' })]))
  await w.command('settings', { action: 'save-profile', profile: { baseUrl: mock.base, model: 'mock' }, key: 'sk-test-' + randomUUID() })
  const id = w.data.settings.profiles[0].id
  await w.command('settings', { action: 'check-profile', profile: id, confirm: true })
  await until(() => w.data.settings.profiles[0].check?.tools)
  await w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'api', profile: id } })
  await w.command('preview', { item: 'implement' })
  assert.equal(w.task().preview.tool.name, 'agent')
  await w.command('approve')
  return { w, h, mock, ...sample }
}

async function verifyExport(w, read, expected) {
  for (const [index, item] of ['C1', 'C2'].entries()) {
    const { passed } = checkExport(read(), item)
    assert.equal(passed, expected[index], item)
    await w.command('manual', {
      item, verdict: passed ? 'pass' : 'fail', reference: '订单样例检查器 ' + item,
      note: task.conditions[index] + (passed ? '，与预期相同' : '，与预期不同'),
    })
  }
}

test('首版 T01 · 只用本机 CLI 替身，核对订单差异和两项实测，再验收且不自动提交', async t => {
  const h = harness(t, { vars: { FAKE_CODEX_SCENARIO: 'orders' } })
  const w = h.launch()
  const { repo, workspace, read } = await openOrders(t, w)
  assert.equal(w.data.settings.profiles.length, 0)
  const run = await implement(w)
  assert.equal(run.phase, '正常退出')
  assert.equal(h.calls().filter(c => c.args[0] === 'exec').length, 1)
  assert.equal(read(), base + addition())
  assert.equal(w.task().versions.at(-1).diff[0].text, git(workspace, 'diff') + '\n')
  await verifyExport(w, read, [true, true])
  await w.command('accept')
  assert.equal(w.task().state, '已验收')
  assert.equal(git(workspace, 'status', '--porcelain'), 'M orders.cjs')
  assert.equal(git(workspace, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'HEAD'))
  assert.equal(git(repo, 'status', '--porcelain'), '')
})

test('首版 T02 · 拒绝错误补丁后只批准新方案，实际检查默认模板和四类备注边界', async t => {
  const { w, h, mock, repo, workspace, read } = await orders(t, [
    call('read_file', { path: file }), patch('bad-default'), patch(), check('C1', 'C2'),
  ])
  await waitPending(w, 'patch')
  const first = w.task().op.pending
  assert.match(first.files[0].diff, /module.exports = \(\) => withNotes/)
  await decideOn(w, 'reject')
  await waitPending(w, 'patch')
  assert.notEqual(w.task().op.pending.id, first.id)
  assert.equal(read(), base)
  assert.equal(git(workspace, 'status', '--porcelain'), '')
  assert.ok(toolResults(mock).some(x => JSON.parse(x).rejected === true))
  await decideOn(w, 'approve')
  await waitPending(w, 'command')
  assert.equal(read(), base + addition())
  assert.deepEqual(w.task().op.pending.args.slice(-2), ['C1', 'C2'])
  await decideOn(w, 'approve')
  await until(() => !w.task().op)
  const decisions = w.task().operations.at(-1).decisions
  assert.deepEqual(decisions.map(d => [d.kind, d.approved]), [['patch', false], ['patch', true], ['command', true]])
  assert.equal(decisions[2].results[0].code, 0)
  assert.ok(toolResults(mock).some(x => JSON.parse(x).stdout === 'C1 ok\nC2 ok\n'))
  assert.equal(git(workspace, 'status', '--porcelain'), 'M orders.cjs')
  assert.equal(git(workspace, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'HEAD'))
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.equal(h.calls().length, 0)
})

test('首版 T03 · 只交回默认模板问题，返工后重新实测，两版证据分别留存', async t => {
  const findings = [
    { id: 'F1', file, line: 1, severity: 'blocker', title: '默认模板不兼容', detail: '未开启选项时多了备注' },
    { id: 'F2', file, line: null, severity: 'minor', title: '命名建议', detail: '可以改个函数名' },
  ]
  const mock = await mockReview(t, () => ({ text: chatReply(JSON.stringify({ findings })) }))
  const h = harness(t, {
    vars: { FAKE_CODEX_SCENARIO: 'orders-rework' },
    env: { CORVIX_REVIEW_BASE_URL: mock.base, CORVIX_REVIEW_API_KEY: KEY, CORVIX_REVIEW_MODEL: 'mock' },
  })
  const w = h.launch()
  const { read } = await openOrders(t, w)
  await implement(w)
  assert.equal(read(), base + addition('bad-default'))
  await verifyExport(w, read, [false, true])
  assert.equal(w.task().state, '检查失败')
  const first = w.task().versions.length
  await w.command('preview', { item: 'review', files: [file] })
  await w.command('approve')
  await until(() => w.task().reviews[0]?.status === 'done')
  const review = w.task().reviews[0]
  assert.equal(review.version, first)
  assert.equal(mock.requests.length, 1)
  assert.deepEqual(review.findings.map(f => f.id), ['F1', 'F2'])
  await implement(w, 'rework', { review: review.id, findings: ['F1'] })
  const calls = h.calls().filter(c => c.args[0] === 'exec')
  assert.equal(calls.length, 2)
  const prompt = calls[1].prompt
  for (const text of [file, findings[0].title, findings[0].detail, ...task.conditions]) assert.ok(prompt.includes(text), text)
  for (const text of [findings[1].title, findings[1].detail]) assert.ok(!prompt.includes(text), text)
  assert.equal(read(), base + addition())
  assert.equal(w.task().reviews[0].stale, true)
  assert.deepEqual(w.task().results.map(r => r.status), ['待验证', '待验证'])
  await w.command('accept', {}, /验收条件已变化/)
  const last = w.task().versions.length
  assert.ok(last > first)
  await verifyExport(w, read, [true, true])
  await w.command('accept')
  assert.equal(w.task().state, '已验收')
  assert.deepEqual(w.task().evidence.map(e => [e.version, e.passed]), [[first, false], [first, true], [last, true], [last, true]])
  assert.deepEqual(w.task().decisions.at(-1).results.flatMap(r => r.list.map(e => e.version)), [last, last])
})

test('首版 T04 · 源仓库有改动时拒建，干净样例的预览被外部编辑后不能覆盖', async t => {
  const ctx = offline(t)
  const { w } = ctx
  await w.ready()
  const other = makeRepo(t)
  const csv = path.join(other, 'orders.csv')
  fs.appendFileSync(csv, 'A002,2\n')
  git(other, 'add', '--', 'orders.csv')
  const before = git(other, 'worktree', 'list', '--porcelain')
  const index = git(other, 'ls-files', '--stage')
  await w.command('open-repo', { path: other })
  await w.command('new', { ...task, path: other }, /请先提交.*移走改动/)
  assert.equal(git(other, 'worktree', 'list', '--porcelain'), before)
  assert.equal(git(other, 'ls-files', '--stage'), index)
  assert.equal(fs.readFileSync(csv, 'utf8'), 'id,qty\nA001,1\nA002,2\n')

  const { repo, workspace, read } = await orders(t, [patch()], ctx)
  await waitPending(w, 'patch')
  const external = base + '// 外部编辑\n'
  fs.writeFileSync(path.join(workspace, file), external)
  await decideOn(w, 'approve')
  await waitPending(w, 'conflict')
  assert.equal(w.task().op.pending.results[0].status, 'not-written')
  await decideOn(w, 'reject')
  await until(() => !w.task().op)
  assert.equal(read(), external)
  assert.equal(git(repo, 'status', '--porcelain'), '')
})

test('首版 T09 · 拒绝、失败和只重跑一项的记录分开，局部通过不能结束验收', async t => {
  const { w, mock } = await orders(t, [check('C2'), check('C1', 'C2'), check('C1')])
  for (const decision of ['reject', 'approve', 'approve']) {
    await waitPending(w, 'command')
    await decideOn(w, decision)
  }
  await until(() => !w.task().op)
  const decisions = w.task().operations.at(-1).decisions
  assert.deepEqual(decisions.map(d => [d.approved, d.results?.[0].code]), [[false, undefined], [true, 1], [true, 0]])
  const outcomes = w.task().events.map(e => e.title).filter(s => /^命令未获批准|^命令结束/.test(s))
  assert.equal(outcomes.length, 3)
  assert.equal(outcomes[0], '命令未获批准，未运行')
  assert.match(outcomes[1], /^命令结束 · 退出码 1 · /)
  assert.match(outcomes[2], /^命令结束 · 退出码 0 · /)
  const results = toolResults(mock).map(x => JSON.parse(x))
  assert.ok(results.some(r => r.rejected && r.status === '未运行'))
  assert.ok(results.some(r => r.stdout === 'C1 ok\nC2 failed\n'))
  assert.ok(results.some(r => r.stdout === 'C1 ok\n'))
  assert.equal(w.task().passed, false)
  await w.command('manual', { item: 'C2', verdict: 'fail', reference: '完整检查', note: '没有备注列' })
  await w.command('manual', { item: 'C1', verdict: 'pass', reference: '单项复跑', note: '旧版模板一致' })
  assert.deepEqual(w.task().results.map(x => x.status), ['通过', '不通过'])
  assert.equal(w.task().state, '检查失败')
  await w.command('accept', {}, /验收条件已变化/)
  assert.equal(w.task().decisions.length, 0)
  // 点错了可以在同一版本上补测更正：以最后一次为准，之前的记录保留。
  await w.command('manual', { item: 'C2', verdict: 'pass', reference: '再次打开', note: '备注列在最后一列' })
  assert.equal(w.task().state, '待验收')
  await w.command('manual', { item: 'C2', verdict: 'fail', reference: '第三次打开', note: '备注列是空的' })
  assert.equal(w.task().state, '检查失败')
  await w.command('accept', {}, /验收条件已变化/)
  assert.deepEqual(w.task().evidence.filter(e => e.item === 'C2').map(e => e.passed), [false, true, false])
  assert.equal(w.task().versions.length, 1)
})
