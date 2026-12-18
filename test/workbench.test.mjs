import { fork, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import test from 'node:test'

// 每次只用新建的临时目录，避免读取开发档或用户已有的仓库。
test('核对工作树保护、重复批准、证据失效与历史只读', async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(tmpdir()), 'test-runtime-'))
  fs.mkdirSync(root + '/samples')
  const scheduler = path.resolve(import.meta.dirname, '../runtime/scheduler.cjs')
  const child = fork(scheduler, [], {
    cwd: root,
    execArgv: [],
    env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' },
  })
  const pending = new Map()
  let data
  child.on('message', (m) => {
    data = m.data
    if (m.id) {
      pending.get(m.id)?.(m.error)
      pending.delete(m.id)
    } else assert.equal(m.error, undefined)
  })
  function t() {
    return data?.tasks.find((x) => x.id === data.selected)
  }
  const req = (type, extra = {}) => ({
    type,
    id: randomUUID(),
    protocol: 1,
    task: t()?.id,
    epoch: data.epoch,
    op: t()?.op?.id || t()?.preview?.id,
    rev: t()?.rev,
    version: t()?.versions.length,
    ...extra,
  })
  function send(msg) {
    return new Promise((resolve) => {
      pending.set(msg.id, resolve)
      child.send(msg)
    })
  }
  async function ok(type, extra) {
    const err = await send(req(type, extra))
    assert.equal(err, undefined)
  }
  function git(...args) {
    return execFileSync('/usr/bin/git', args, {
      cwd: repo(),
      env: {
        HOME: root,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_ALLOW_PROTOCOL: '',
      },
    }).toString()
  }
  function repo() {
    return root + '/samples/' + t().id
  }
  async function until(fn) {
    for (let i = 0; i < 150; i++) {
      if (fn()) return
      assert.equal(child.exitCode, null)
      await sleep(80)
    }
    throw Error('等待样例调度器超时')
  }
  async function run(item) {
    await ok('preview', { item })
    await ok('approve')
    await until(() => !t().op)
  }
  try {
    await until(() => data)
    assert.ok(fs.existsSync(root + '/state.db'))
    for (const layer of ['已暂存', '未暂存', '未跟踪', '缺基线', '身份替换']) {
      await ok('new', { item: 'order' })
      const p = repo(),
        f = p + (layer === '未跟踪' ? '/other.txt' : '/orders.cjs')
      if (layer === '缺基线') fs.renameSync(p + '/.git/refs/heads/main', p + '/.git/refs/heads/saved')
      else if (layer === '身份替换') {
        fs.renameSync(p, p + '-old')
        fs.mkdirSync(p)
      } else {
        fs.appendFileSync(f, 'test')
        if (layer === '已暂存') git('add', '--', 'orders.cjs')
      }
      const before = layer === '身份替换' ? [] : [fs.readFileSync(f), fs.readFileSync(p + '/.git/index')]
      await ok('refresh')
      assert.equal(t().state, '只读')
      assert.ok(await send(req('preview', { item: 'write' })))
      if (before.length) assert.deepEqual(before, [fs.readFileSync(f), fs.readFileSync(p + '/.git/index')])
      if (layer.startsWith('已') || layer.startsWith('未')) {
        const row = t().versions.at(-1).diff[0]
        assert.equal(row.layer, layer)
        if (layer !== '未跟踪') assert.equal(row.text, git('diff', ...(layer === '已暂存' ? ['--cached'] : [])))
        else assert.match(row.text, /\+test/)
      }
    }
    await ok('new', { item: 'order' })
    const id = t().id
    await ok('preview', { item: 'C2' })
    await ok('reject')
    await run('C2')
    assert.equal(t().state, '检查失败')
    await ok('manual', { item: 'C2', verdict: 'pass', reference: '冲突用例', note: '核实冲突保留失败' })
    assert.equal(t().state, '检查失败')
    await ok('manual', { item: 'C2', verdict: 'fail', reference: '订单样例', note: '开启时缺少备注列' })
    assert.equal(t().evidence.at(-1).passed, false)
    await ok('preview', { item: 'write' })
    const a = req('approve', { alias: true }),
      b = req('approve')
    assert.notEqual(a.id, b.id)
    const alias = root + '/alias-' + id
    assert.equal(fs.realpathSync.native(alias), repo())
    assert.equal(fs.statSync(alias).ino, fs.statSync(repo()).ino)
    const r = await Promise.all([send(a), send(b)])
    assert.equal(r[0], undefined)
    assert.equal(r[1], undefined)
    assert.ok(t().op)
    assert.equal(await send(a), undefined)
    assert.ok(await send({ ...a, alias: false }))
    const stale = t().op
    await ok('new', { item: 'refund' })
    await until(() => data.tasks.find((row) => row.id === id)?.changed)
    assert.equal(t().type, 'refund')
    assert.equal(t().evidence.length, 0)
    assert.equal(t().state, '只读')
    await ok('select', { task: id, history: 0 })
    assert.equal(t().changed, true)
    assert.equal(t().passed, false)
    assert.equal(t().versions.at(-1).diff[0].text, git('diff'))
    await ok('preview', { item: 'C1' })
    await ok('approve')
    assert.ok(await send(req('verify', { op: stale.id, generation: stale.generation })))
    await until(() => !t().op)
    await run('C2')
    assert.equal(t().passed, true)
    await ok('accept')
    assert.equal(t().state, '已验收')
    fs.appendFileSync(repo() + '/package-lock.json', '\n')
    await ok('refresh')
    assert.equal(t().passed, false)
    assert.match(t().state, /过期/)
    await ok('manual', { item: 'C1', verdict: 'pass', reference: '本机导出', note: '已核实默认及显式关闭' })
    assert.equal(t().passed, false)
    await ok('criteria', { item: 'C2' })
    await run('C2')
    assert.equal(t().passed, false)
    await ok('select', { task: id, history: 2 })
    assert.ok(await send(req('accept')))
    const log = fs
      .readFileSync(root + '/audit.ndjson', 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
    assert.ok(log.every((e) => e.task === id))
    assert.equal(log.filter((e) => e.event === 'duplicate-blocked').length, 1)
    assert.equal(log.filter((e) => e.event === 'write').length, 1)
    assert.equal(log.filter((e) => e.event === 'start' && e.kind === 'write').length, 1)
    const witness = fs
      .readFileSync(root + '/witness.ndjson', 'utf8')
      .trim()
      .split('\n')
      .map(JSON.parse)
      .filter((e) => e.kind === 'write')
    for (const event of [
      'process-enter',
      'input-verified',
      'write-attempt',
      'write-return',
      'write-fsync',
      'process-exit',
    ])
      assert.equal(witness.filter((e) => e.event === event && e.op === a.op).length, 1)
  } finally {
    if (child.connected) child.disconnect()
  }
})
