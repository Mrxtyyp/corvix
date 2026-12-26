// 只用临时样例重建 v0.1.4-rc.5 的三张表。用当前建库函数会提前执行迁移，掩盖升级问题。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { harness } from './helpers/harness.mjs'
import repository from '../runtime/repository.cjs'
import orders from '../runtime/orders.cjs'

function fixture(root, stage, pid) {
  const id = randomUUID()
  const repo = repository.init(root, id)
  const snapshot = repository.inspect(root, repo, 1)
  const basis = { version: 1, criteria: 1, hash: snapshot.hash }
  const operation = (kind, generation) => ({
    ...basis, id: randomUUID(), kind, generation, approved: 10 * generation, phase: '已批准',
    fault: '', after: repository.sha(orders.base + orders.addition('')),
  })
  const previous = { ...operation('C1', 1), consumed: 11, ended: 12, end: 1, phase: '正常退出', exit: 0 }
  const op = operation('C2', 2)
  if (stage !== 'approved') Object.assign(op, { consumed: 21, phase: '已登记派发' })
  if (stage === 'running') Object.assign(op, { pid, phase: '执行中' })
  if (stage === 'done') Object.assign(op, { ended: 22, end: 1, phase: '非零退出', exit: 1 })
  const operations = stage === 'done' ? [previous, op] : [previous]
  const evidence = operations.map((item) => ({
    ...basis, ...orders.check(orders.base, item.kind), op: item.id, source: 'auto', at: item.ended,
  }))
  const task = {
    id, type: 'order', title: '虚构订单检查', criteria: 1, rev: 8, changed: false, generation: 2,
    repo: { ...repo, dir: '12345-' + repo.dir, git: '12345-' + repo.git },
    versions: [{ ...snapshot, time: 1 }], decisions: [], evidence, operations,
    events: [{ seq: 1, at: 12, title: 'C1 检查通过', version: 1, op: previous.id }],
    op: stage === 'done' ? undefined : op,
  }
  const command = randomUUID()
  const digest = repository.sha(command)
  const db = new DatabaseSync(path.join(root, 'state.db'))
  try {
    db.exec(`PRAGMA foreign_keys=ON;
      CREATE TABLE tasks(id TEXT PRIMARY KEY,workspace TEXT UNIQUE,body TEXT NOT NULL);
      CREATE TABLE commands(id TEXT PRIMARY KEY,digest TEXT NOT NULL);
      CREATE TABLE leases(workspace TEXT PRIMARY KEY REFERENCES tasks(workspace),generation INTEGER NOT NULL,owner TEXT UNIQUE);`)
    db.prepare('INSERT INTO tasks VALUES (?,?,?)').run(id, task.repo.dir, JSON.stringify(task))
    db.prepare('INSERT INTO commands VALUES (?,?)').run(command, digest)
    db.prepare('INSERT INTO leases VALUES (?,2,?)').run(task.repo.dir, task.op?.id ?? null)
  } finally {
    db.close()
  }
  return { task, op, repo, command, digest }
}

function checkDisk(root, { task, op, repo, command, digest }, held) {
  const db = new DatabaseSync(path.join(root, 'state.db'), { readOnly: true })
  try {
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    const row = db.prepare('SELECT workspace,body FROM tasks WHERE id=?').get(task.id)
    const stored = JSON.parse(row.body)
    assert.equal(row.workspace, repo.dir)
    assert.deepEqual(stored.repo, repo)
    assert.deepEqual({ ...db.prepare('SELECT * FROM leases').get() },
      { workspace: repo.dir, generation: 2, owner: held ? op.id : null })
    assert.equal(stored.op?.id, held ? op.id : undefined)
    assert.equal(stored.generation, 2)
    assert.equal(db.prepare('SELECT digest FROM commands WHERE id=?').get(command).digest, digest)
    assert.deepEqual(stored.versions, task.versions)
    assert.deepEqual(stored.evidence, task.evidence)
    assert.deepEqual(stored.events[0], task.events[0])
    assert.deepEqual(stored.operations.slice(0, task.operations.length), task.operations)
    const ids = [task.operations[0].id]
    if (!held) ids.push(op.id)
    assert.deepEqual(stored.operations.map((x) => x.id), ids)
  } finally {
    db.close()
  }
}

const stages = { approved: '批准未派发', intent: '已登记派发但无进程号', running: '已派发无回执', done: '已完成且检查未通过' }
for (const [stage, label] of Object.entries(stages)) {
  test('RC5 升级与再次重启 · ' + label, async (t) => {
    const h = harness(t)
    // 占位进程只等待标准输入结束。调度器不会收到它的退出回执。
    const runner = stage === 'running' ? spawn(process.execPath, ['-e', 'process.stdin.resume()'],
      { detached: true, stdio: ['pipe', 'ignore', 'ignore'], cwd: h.root, env: {} }) : null
    if (runner) {
      t.after(() => runner.stdin.end())
      await once(runner, 'spawn')
    }
    const original = fixture(h.root, stage, runner?.pid)
    const held = stage === 'intent' || stage === 'running'
    for (let boot = 1; boot <= 2; boot++) {
      const w = h.launch()
      await w.ready()
      const task = w.task()
      assert.equal(task.locked, held)
      assert.equal(task.preview, undefined)
      assert.equal(task.results[0].status, '通过')
      assert.equal(task.results[1].status, stage === 'done' ? '不通过' : '待验证')
      checkDisk(h.root, original, held)
      if (held) {
        assert.equal(task.op.phase, runner ? '失联 · 只读' : '重启待核实')
        await w.command('preview', { item: 'C2' }, /工作树已有占用/)
        await w.command('verify')
        checkDisk(h.root, original, true)
        if (runner && boot === 2) {
          const exited = once(runner, 'exit')
          runner.stdin.end()
          await exited
          checkDisk(h.root, original, true)
          await w.command('verify')
          assert.equal(w.task().operations.at(-1).phase, '已核实退出 · 原结果未知')
          checkDisk(h.root, original, false)
        }
      } else {
        assert.equal(task.operations.at(-1).phase, stage === 'done' ? '非零退出' : '批准失效')
        await w.command('approve', { op: original.op.id }, /许可已失效/)
      }
      await w.close()
    }
    checkDisk(h.root, original, stage === 'intent')
    const audit = path.join(h.root, 'audit.ndjson')
    const rows = fs.existsSync(audit) ? fs.readFileSync(audit, 'utf8').trim().split('\n').map(JSON.parse) : []
    assert.deepEqual(rows.filter((r) => ['intent', 'spawn'].includes(r.event)), [])
  })
}
