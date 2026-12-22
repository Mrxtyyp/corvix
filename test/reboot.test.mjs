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
