// 重启电脑后，macOS 可能给同一个卷换设备号。数据目录、任务和占用都要照常可用；目录真的被换掉时仍要拦住。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { harness, implement, makeRepo, newTask, tempDir, until } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const { identity, stableId } = require('../runtime/repository.cjs')
const { checkDir } = require('../runtime/faults.cjs')
const { open } = require('../runtime/state.cjs')
const OLD_DEV = '16777000-'

test('目录身份不含设备号；旧格式只去掉设备号，其他内容不动', (t) => {
  const dir = tempDir(t, 'cx-id-')
  const s = fs.lstatSync(dir, { bigint: true })
  assert.equal(identity(dir), s.ino + '-' + s.birthtimeNs)
  assert.equal(stableId(OLD_DEV + identity(dir)), identity(dir))
  assert.equal(stableId(identity(dir)), identity(dir))
  for (const x of ['invalid', '', '1-2-3-4', undefined]) assert.equal(stableId(x), x)
})

test('目录标记：旧格式且设备号已变，通过；目录真的被换掉，拒绝', (t) => {
  const dir = path.join(tempDir(t, 'cx-id-'), 'data')
  fs.mkdirSync(dir)
  const marker = path.join(dir, '.corvix-local')
  fs.writeFileSync(marker, OLD_DEV + identity(dir))
  checkDir(dir)
  // 复制出一个内容相同的目录顶替原目录：inode 和创建时间都不同。
  fs.renameSync(dir, dir + '-old')
  fs.cpSync(dir + '-old', dir, { recursive: true })
  assert.throws(() => checkDir(dir), /目录身份待核实/)
  fs.writeFileSync(marker, 'invalid')
  assert.throws(() => checkDir(dir), /目录身份待核实/)
})

// 把数据目录改成“旧版本写的、重启后设备号变了”的样子。
function toOldFormat(root) {
  for (const dir of [path.dirname(root), root, path.join(root, 'samples')]) fs.writeFileSync(path.join(dir, '.corvix-local'), OLD_DEV + identity(dir))
  const db = new DatabaseSync(path.join(root, 'state.db'))
  db.exec('PRAGMA foreign_keys=OFF')
  for (const r of db.prepare('SELECT id, workspace, body FROM tasks').all()) {
    const b = JSON.parse(r.body)
    for (const k of ['dir', 'sourceId']) b.repo[k] = OLD_DEV + b.repo[k]
    db.prepare('UPDATE tasks SET workspace=?, body=? WHERE id=?').run(OLD_DEV + r.workspace, JSON.stringify(b), r.id)
    db.prepare('UPDATE leases SET workspace=? WHERE workspace=?').run(OLD_DEV + r.workspace, r.workspace)
  }
  db.close()
}

test('重启电脑后：旧任务照常打开，能继续实施；工作树真的被换掉时仍拒绝', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await implement(w)
  const versions = w.task().versions.length
  await w.close()
  toOldFormat(h.root)
  const w2 = h.launch()
  await w2.ready()
  assert.equal(w2.task().versions.length, versions)
  await w2.command('preview', { item: 'implement' })
  await w2.command('approve')
  await until(() => !w2.task().op)
  const ws = w2.task().repo.workspace
  await w2.close()
  const db = new DatabaseSync(path.join(h.root, 'state.db'), { readOnly: true })
  assert.equal(db.prepare('SELECT workspace FROM tasks').get().workspace, identity(ws))
  assert.equal(db.prepare('SELECT workspace FROM leases').get().workspace, identity(ws))
  db.close()
  fs.renameSync(ws, ws + '-old')
  fs.cpSync(ws + '-old', ws, { recursive: true })
  const w3 = h.launch()
  await w3.ready()
  await w3.command('preview', { item: 'implement' }, /.+/)
  assert.equal(w3.task().op, undefined)
})

test('迁移任务库：占用者和代次不变，再次打开不重复改', (t) => {
  const root = tempDir(t, 'cx-db-')
  fs.mkdirSync(path.join(root, 'samples'))
  const first = open(root)
  const old = OLD_DEV + '123-456'
  first.db.prepare('INSERT INTO tasks VALUES (?,?,?)').run('t1', old, JSON.stringify({ id: 't1', rev: 3, repo: { dir: old, git: OLD_DEV + '7-8' } }))
  first.db.prepare('INSERT INTO leases VALUES (?,5,?)').run(old, 'op-1')
  first.db.close()
  for (let i = 0; i < 2; i++) {
    const s = open(root)
    assert.deepEqual(s.get('t1'), { id: 't1', rev: 3, repo: { dir: '123-456', git: '7-8' } })
    assert.deepEqual({ ...s.db.prepare('SELECT * FROM leases').get() }, { workspace: '123-456', generation: 5, owner: 'op-1' })
    assert.equal(s.db.prepare('PRAGMA foreign_key_check').all().length, 0)
    s.db.close()
  }
})

// 建一个旧格式的任务库：一个任务，占用者和代次可指定。
function oldLibrary(t, { owner = null, generation = 5, op } = {}) {
  const root = tempDir(t, 'cx-db-')
  fs.mkdirSync(path.join(root, 'samples'))
  const s = open(root)
  const dir = OLD_DEV + '123-456'
  s.db.prepare('INSERT INTO tasks VALUES (?,?,?)').run('t1', dir, JSON.stringify({ id: 't1', rev: 7, repo: { dir }, operations: [], op }))
  s.db.prepare('INSERT INTO leases VALUES (?,?,?)').run(dir, generation, owner)
  s.db.close()
  return root
}

test('R 复核反例：迁移取得写锁前，别的进程已提交占用或释放：不能被旧正文盖掉', (t) => {
  const exec = DatabaseSync.prototype.exec
  t.after(() => (DatabaseSync.prototype.exec = exec))
  for (const lease of ['acquire', 'release']) {
    const held = { id: 'op-1', generation: 5 }
    const root = oldLibrary(t, lease === 'release' ? { owner: 'op-1', op: held } : {})
    let other = null
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === 'BEGIN IMMEDIATE' && !other) {
        // 甲正要取锁时，乙完整地迁移并提交一次正常操作。
        other = true
        const b = open(root)
        const task = b.get('t1')
        if (lease === 'acquire') task.op = { id: 'op-2' }
        b.save(task, { id: 'cmd-' + lease, digest: 'd' }, lease)
        other = { task: b.get('t1'), lease: { ...b.db.prepare('SELECT * FROM leases').get() } }
        b.db.close()
      }
      return exec.call(this, sql)
    }
    const a = open(root)
    DatabaseSync.prototype.exec = exec
    assert.equal(other.task.rev, 8)
    assert.deepEqual(a.get('t1'), other.task, lease)
    assert.deepEqual({ ...a.db.prepare('SELECT * FROM leases').get() }, other.lease, lease)
    assert.equal(other.lease.owner, lease === 'acquire' ? 'op-2' : null)
    assert.equal(a.seen('cmd-' + lease), 'd')
    a.db.close()
  }
})

test('迁移失败：整体不变，不留锁；排除原因后重试成功', (t) => {
  const root = oldLibrary(t)
  const db = new DatabaseSync(path.join(root, 'state.db'))
  const rows = () => JSON.stringify([db.prepare('SELECT * FROM tasks').all(), db.prepare('SELECT * FROM leases').all()])
  // 别的进程占着写锁：明确失败。
  db.exec('BEGIN IMMEDIATE')
  assert.throws(() => open(root), /locked/)
  db.exec('ROLLBACK')
  // 第二条任务正文损坏：第一条也不能只改一半。
  db.prepare('INSERT INTO tasks VALUES (?,?,?)').run('t2', OLD_DEV + '7-8', '{坏')
  const before = rows()
  assert.throws(() => open(root), SyntaxError)
  assert.equal(rows(), before)
  db.exec('BEGIN IMMEDIATE')
  db.prepare("DELETE FROM tasks WHERE id='t2'").run()
  db.exec('COMMIT')
  const s = open(root)
  assert.equal(s.get('t1').repo.dir, '123-456')
  s.db.close()
  db.close()
})

test('源仓库被移走：说明原因，任务只读', async (t) => {
  const h = harness(t)
  const repo = makeRepo(t)
  const w = h.launch()
  await newTask(w, repo)
  await w.close()
  fs.renameSync(repo, repo + '-moved')
  const w2 = h.launch()
  await w2.ready()
  await w2.command('preview', { item: 'implement' }, /.+/)
  assert.match(JSON.stringify(w2.task()) + JSON.stringify(w2.data), /源仓库不在原来的位置/)
  assert.ok(!JSON.stringify(w2.task()).includes('(null)'))
})
