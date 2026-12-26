// 首版验收场景 T05、T08。只使用测试调度器、虚构仓库和回环服务。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { alive, chatReply, git, harness, implement, KEY, makeRepo, mockReview, newTask, until } from './helpers/harness.mjs'

test('首版 T05 · 写入后调度器中断，重启后核实原进程和工作树才可重新申请', async t => {
  const h = harness(t, { vars: { FAKE_CODEX_LINGER: '60000' } })
  const dispatched = () => h.calls().filter(c => c.args[0] === 'exec').length
  const first = h.launch()
  const repo = makeRepo(t)
  await newTask(first, repo)
  const file = path.join(first.task().repo.workspace, 'notes.txt')
  await first.command('preview', { item: 'implement' })
  await first.command('approve')
  await until(() => first.task().op?.child && fs.existsSync(file))
  const { id, pid, child } = first.task().op
  assert.ok(Number.isSafeInteger(pid) && pid > 1 && Number.isSafeInteger(child) && child > 1)
  assert.equal(dispatched(), 1)
  first.child.kill('SIGKILL')
  await until(() => first.child.signalCode !== null)

  const next = h.launch()
  await next.ready()
  assert.ok(alive(pid) && alive(child))
  assert.equal(next.task().op.id, id)
  assert.equal(next.task().op.phase, '失联 · 只读')
  await next.command('verify')
  assert.ok(next.task().locked)
  await next.command('preview', { item: 'implement' }, /工作树已有占用/)
  assert.equal(dispatched(), 1)
  // 只结束这个样例独有的进程组。退出本身不释放持久占用。
  process.kill(-pid, 'SIGTERM')
  await until(() => !alive(pid) && !alive(child) && !alive(-pid), 20000)
  await next.command('preview', { item: 'implement' }, /工作树已有占用/)
  assert.equal(fs.readFileSync(file, 'utf8'), 'hello\n')
  await next.command('verify')
  assert.equal(next.task().operations.at(-1).phase, '已核实退出 · 原结果未知')
  assert.equal(next.task().locked, false)
  assert.equal(next.task().versions.at(-1).untracked[0].file, 'notes.txt')
  await next.command('preview', { item: 'implement' })
  assert.notEqual(next.task().preview.id, id)
  await next.command('reject')
  assert.equal(dispatched(), 1)
  assert.equal(git(repo, 'status', '--porcelain'), '')
})

async function changedDuringReview(t) {
  const { promise, resolve } = Promise.withResolvers()
  t.after(() => resolve())
  let replied = false
  const mock = await mockReview(t, async () => {
    await promise
    replied = true
    return { text: chatReply('{"findings":[]}') }
  })
  const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: mock.base, CORVIX_REVIEW_API_KEY: KEY, CORVIX_REVIEW_MODEL: 'mock' } })
  const repo = makeRepo(t)
  fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n')
  git(repo, 'add', '--', 'package-lock.json')
  git(repo, 'commit', '-qm', '锁文件样例')
  const w = h.launch()
  await newTask(w, repo)
  await implement(w)
  const dir = w.task().repo.workspace
  const version = w.task().versions.length
  assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'hello\n')
  assert.equal(fs.readFileSync(path.join(dir, 'orders.csv'), 'utf8'), 'id,qty\nA001,1\n')
  for (const [item, note] of [['C1', '已读取新建文件'], ['C2', '订单样例没有改动']]) {
    await w.command('manual', { item, verdict: 'pass', reference: '工作树检查', note })
  }
  assert.equal(w.task().passed, true)
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('approve')
  await until(() => mock.requests.length === 1)
  for (const [file, content] of [['notes.txt', '外部编辑\n'], ['more.csv', 'id,qty\n'], ['package-lock.json', '\n']]) {
    const n = w.task().versions.length
    fs.appendFileSync(path.join(dir, file), content)
    await w.command('refresh')
    assert.ok(w.task().versions.length > n, file)
    assert.equal(w.task().passed, false)
    assert.ok(w.task().results.every(r => r.status === '待验证'))
    await w.command('accept', {}, /验收条件已变化/)
  }
  assert.equal(w.task().reviews[0].status, 'sending')
  const reply = async () => {
    resolve()
    await until(() => replied)
  }
  return { mock, h, w, version, reply }
}

test('首版 T08 · 文件修改、新增、锁文件变更后，迟到的复核与历史核实不能解锁验收', async t => {
  const { mock, h, w, version, reply } = await changedDuringReview(t)
  await reply()
  await until(() => w.task().reviews[0]?.status === 'done')
  assert.equal(w.task().reviews[0].stale, true)
  const latest = w.task().versions.at(-1).hash
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(next.task().versions.at(-1).hash, latest)
  assert.equal(next.task().reviews[0].version, version)
  assert.equal(next.task().reviews[0].stale, true)
  assert.deepEqual(next.task().evidence.map(e => e.version), [version, version])
  assert.equal(next.task().state, '已过期 · 需重验')
  await next.command('accept', {}, /验收条件已变化/)
  assert.equal(mock.requests.length, 1)
})

test('首版 T08 · 先重启再让旧服务回复，结果保持未知，不重发也不能验收', async t => {
  const { mock, h, w, version, reply } = await changedDuringReview(t)
  const id = w.task().reviews[0].id
  w.child.kill('SIGKILL')
  await until(() => w.child.signalCode !== null)
  const next = h.launch()
  await next.ready()
  assert.equal(next.task().reviews[0].status, 'unknown')
  await reply()
  await next.command('refresh')
  const reviews = next.task().reviews
  assert.deepEqual(reviews.map(r => [r.id, r.version, r.status, r.stale]), [[id, version, 'unknown', true]])
  assert.match(reviews[0].error, /可能已发送并计费/)
  assert.deepEqual(next.task().evidence.map(e => e.version), [version, version])
  assert.ok(next.task().results.every(r => r.status === '待验证'))
  assert.equal(next.task().passed, false)
  await next.command('accept', {}, /验收条件已变化/)
  assert.equal(mock.requests.length, 1)
})
