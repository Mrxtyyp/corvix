import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { makeRepo, tempDir, git } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const { locations, ownDir } = require('../runtime/install-data.cjs')
const { identity } = require('../runtime/repository.cjs')
const { openRepo, createWorkspace, resolveWorkspace } = require('../runtime/repo.cjs')
const { open } = require('../runtime/state.cjs')

function fixture(t) {
  const dir = tempDir(t, 'cx-install-')
  const folder = name => fs.mkdtempSync(path.join(dir, name))
  const home = folder('用户 甲')
  const parent = folder('应用程序')
  const launch = (where = parent) => locations({ packaged: true, parent: where, home })
  const base = path.join(home, 'Library/Application Support/Corvix')
  const legacy = () => {
    const old = folder('内测')
    const data = ownDir(old, 'CorvixData')
    const root = ownDir(data, 'local')
    for (const name of ['samples', 'logs', 'profile', 'crashes']) ownDir(root, name)
    open(root).db.close()
    return { old, data, root }
  }
  return { home, parent, launch, legacy, base, folder, record: path.join(base, 'location.json') }
}

test('安装版使用用户资源库，换应用位置、不同用户、只读安装目录互不干扰', t => {
  const f = fixture(t)
  fs.chmodSync(f.parent, 0o555)
  const store = f.launch()
  assert.equal(store.root, path.join(f.base, 'local'))
  assert.equal(store.logs, path.join(f.home, 'Library/Logs/Corvix'))
  assert.deepEqual(fs.readdirSync(f.parent), [])
  assert.equal(f.launch(f.folder('另一位置')).root, store.root)
  assert.notEqual(locations({ packaged: true, parent: f.parent, home: f.folder('乙') }).root, store.root)
  assert.equal(fs.statSync(f.record).mode & 0o077, 0)
})

test('原地升级后拖入应用程序，旧任务、未提交文件、Git 身份和同一工作树均保留', t => {
  const f = fixture(t)
  const { old, root } = f.legacy()
  const repo = createWorkspace(openRepo(makeRepo(t)), root, randomUUID())
  fs.writeFileSync(path.join(repo.workspace, '草稿.txt'), '未提交')
  const before = git(repo.source, 'worktree', 'list', '--porcelain')
  const db = open(root).db
  db.prepare('INSERT INTO tasks VALUES (?,?,?)').run('a', repo.dir, JSON.stringify({ repo }))
  db.close()
  const marker = path.join(root, '.corvix-local')
  fs.writeFileSync(marker, '123-' + identity(root))
  assert.equal(f.launch(old).root, root)
  const reopened = f.launch()
  assert.equal(reopened.root, root)
  assert.equal(fs.existsSync(path.join(f.base, 'local')), false)
  const store = open(root)
  const actual = store.all()[0].repo
  store.db.close()
  assert.equal(resolveWorkspace(actual), repo.workspace)
  assert.equal(fs.readFileSync(path.join(actual.workspace, '草稿.txt'), 'utf8'), '未提交')
  assert.equal(git(repo.source, 'worktree', 'list', '--porcelain'), before)
})

test('先拖应用后接续，取消无影响，旧库与标准库不合并，切回后画布仍在', t => {
  const f = fixture(t)
  const legacy = f.legacy()
  const current = f.launch()
  fs.mkdirSync(path.join(current.root, 'canvases'))
  const file = path.join(current.root, 'canvases/保留')
  fs.writeFileSync(file, '留稿')
  current.prepare(legacy.data)
  assert.equal(f.launch().root, current.root)
  assert.equal(f.launch(legacy.old).root, current.root)
  current.prepare(legacy.data)()
  const restored = f.launch()
  assert.equal(restored.root, legacy.root)
  assert.equal(fs.existsSync(path.join(restored.root, 'canvases/保留')), false)
  restored.prepare(restored.standard)()
  assert.equal(f.launch().root, current.root)
  assert.equal(fs.readFileSync(file, 'utf8'), '留稿')
})

test('确认到退出期间若目标被移动或登记已改变，不覆盖原有选择', t => {
  const f = fixture(t)
  const current = f.launch()
  const a = f.legacy(), b = f.legacy()
  const pending = current.prepare(a.data)
  fs.renameSync(a.data, a.data + '-moved')
  assert.throws(pending)
  assert.equal(f.launch().root, current.root)
  fs.renameSync(a.data + '-moved', a.data)
  current.prepare(b.data)()
  assert.throws(pending)
  assert.equal(f.launch().root, b.root)
})

for (const issue of ['目录移动', '目录替换', '路径链接', '数据库丢失', '空库', '数据库替换', '标记变动', '登记丢失', '登记损坏']) {
  test('登记的旧数据异常时停止，不建空库或改绑其他同名目录 · ' + issue, t => {
    const f = fixture(t)
    const { old, data, root } = f.legacy()
    f.launch(old)
    const db = path.join(root, 'state.db')
    if (issue === '目录移动') fs.renameSync(data, data + '-moved')
    if (issue === '目录替换') {
      fs.renameSync(data, data + '-moved')
      fs.renameSync(f.legacy().data, data)
    }
    if (issue === '路径链接') {
      fs.renameSync(data, data + '-moved')
      fs.symlinkSync(data + '-moved', data)
    }
    if (issue === '数据库丢失') fs.renameSync(db, db + '.bak')
    if (issue === '空库') fs.truncateSync(db, 0)
    if (issue === '数据库替换') fs.renameSync(path.join(f.legacy().root, 'state.db'), db)
    if (issue === '标记变动') fs.writeFileSync(path.join(root, '.corvix-local'), 'bad')
    if (issue === '登记丢失') fs.unlinkSync(f.record)
    if (issue === '登记损坏') fs.writeFileSync(f.record, '{}')
    assert.throws(() => f.launch(f.legacy().old))
    assert.equal(fs.existsSync(path.join(f.base, 'local')), false)
    if (issue === '数据库丢失') assert.equal(fs.existsSync(db), false)
  })
}

test('拒绝副本、错误层级和链接指向的旧版目录，拒绝链接到其他位置的日志父目录', t => {
  const f = fixture(t)
  const { data, root } = f.legacy()
  const copy = path.join(f.folder('副本'), 'CorvixData')
  fs.cpSync(data, copy, { recursive: true })
  const launch = f.launch()
  for (const target of [copy, root, f.parent]) assert.throws(() => launch.prepare(target))
  const linked = path.join(f.folder('别名'), 'CorvixData')
  fs.symlinkSync(data, linked)
  assert.throws(() => launch.prepare(linked))
  const logs = path.dirname(launch.logs)
  const outside = f.folder('外部')
  fs.renameSync(logs, logs + '-old')
  fs.symlinkSync(outside, logs)
  assert.throws(() => f.launch())
  assert.deepEqual(fs.readdirSync(outside), [])
})
