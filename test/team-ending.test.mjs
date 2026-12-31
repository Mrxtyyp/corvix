// 协作任务验收后提交代码：内容没变就仍是已完成。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { git, makeRepo, until } from './helpers/harness.mjs'
import { board, commit, run, setup, task, team } from './helpers/team.mjs'
import snapshots from '../runtime/snapshot.cjs'

for (const workflow of [false, true]) {
  const kind = workflow ? '工作流 · ' : '普通协作 · '
  test(kind + '验收后提交代码仍是已完成，回收预览也认；再改内容就不算', async (t) => {
    const { h, w, dir, accept } = await setup(t, { workflow })
    await run(w)
    await run(w)
    await accept()
    assert.equal(board(w).status, '已完成')
    commit(dir)
    await w.command('refresh')
    assert.equal(task(w).versions.at(-1).diff.every((x) => x.layer === '已提交'), true)
    assert.equal(board(w).status, '已完成')
    await w.command('parallel', { action: 'scan' })
    await until(() => w.data.parallel && !w.data.parallel.loading, 30000)
    const { reasons } = w.data.parallel.trees.find((x) => x.id === board(w).id)
    assert.deepEqual(reasons, ['当前提交未合入来源 HEAD'])
    await w.close()
    const next = h.launch()
    await next.ready()
    assert.equal(board(next).status, '已完成', '重启后仍然认得')
    await next.command('select', { task: board(next).id, history: 0 })
    fs.appendFileSync(path.join(dir, 'export.md'), '验收后又改')
    await next.command('refresh')
    assert.equal(board(next).status, '失败')
    assert.equal(board(next).label, '验收后版本变化')
    commit(dir)
    await next.command('refresh')
    assert.equal(board(next).label, '验收后版本变化', '改过再提交也不算')
  })
}

for (const workflow of [false, true])
  test((workflow ? '工作流 · ' : '普通协作 · ') + '暂存或提交的是另一份内容：工作区改回来也要重新核对', async (t) => {
    const { w, dir, accept } = await setup(t, { workflow })
    await run(w)
    await run(w)
    await accept()
    const file = path.join(dir, 'export.md')
    const A = fs.readFileSync(file)
    const see = async () => (await w.command('refresh'), board(w).label)
    fs.writeFileSync(file, '另一份内容')
    git(dir, 'add', 'export.md')
    fs.writeFileSync(file, A)
    assert.equal(await see(), '验收后版本变化', '暂存区是另一份')
    git(dir, 'commit', '-qm', 'b')
    assert.equal(git(dir, 'show', 'HEAD:export.md').trim(), '另一份内容')
    assert.equal(await see(), '验收后版本变化', '提交的是另一份')
    // 重新提交验收过的那一份，又对得上了。
    commit(dir)
    assert.equal(git(dir, 'show', 'HEAD:export.md').trim(), String(A).trim())
    assert.equal(await see(), '已验收')
    // 工作区里已经没有的新文件，也不能悄悄留在提交里。
    fs.writeFileSync(path.join(dir, 'extra.md'), '多出来的')
    commit(dir)
    fs.rmSync(path.join(dir, 'extra.md'))
    assert.equal(await see(), '验收后版本变化', '提交里多了文件')
  })

test('验收时暂存区就有另一份内容：只是补上暂存、再提交验收的内容，仍算同一份', (t) => {
  const dir = makeRepo(t)
  const base = git(dir, 'rev-parse', 'HEAD').trim()
  const file = path.join(dir, 'orders.csv')
  const put = (text) => fs.writeFileSync(file, text)
  const task = () => ({ team: { closed: { accepted: true, version: 1, hash: 'x', ...closed } }, versions: [{}, { hash: 'y', ...snapshots.seal(dir, base) }] })
  put('提交过的旧稿')
  git(dir, 'commit', '-qam', 'draft')
  put('暂存的旧稿')
  git(dir, 'add', '-A')
  put('验收的内容')
  const closed = snapshots.seal(dir, base)
  assert.equal(closed.strays.length, 2)
  fs.utimesSync(file, new Date(), new Date(Date.now() - 60000))
  assert.equal(snapshots.accepted(task()), true, '只改时间戳不算变化')
  git(dir, 'add', '-A')
  assert.equal(snapshots.accepted(task()), true, '暂存验收的内容')
  put('暂存的旧稿')
  git(dir, 'commit', '-qam', 'old')
  put('验收的内容')
  assert.equal(snapshots.accepted(task()), false, '提交的却是旧稿')
  git(dir, 'commit', '-qam', 'final')
  assert.equal(snapshots.accepted(task()), true, '提交验收的内容')
})

test('Git 里已经删掉、磁盘上还在的文件：原来就有的算变化，新文件和改名不算', (t) => {
  // before 在验收前改工作区，after 是验收之后的操作。返回是否仍算验收过的内容。
  const see = (before, after) => {
    const dir = makeRepo(t)
    const base = git(dir, 'rev-parse', 'HEAD').trim()
    const g = (...args) => git(dir, ...args)
    before(dir)
    const closed = { accepted: true, version: 1, hash: 'x', ...snapshots.seal(dir, base) }
    after(dir, g)
    return snapshots.accepted({ team: { closed }, versions: [{}, { hash: 'y', ...snapshots.seal(dir, base) }] })
  }
  const edit = (dir) => fs.appendFileSync(path.join(dir, 'orders.csv'), 'A002,2\n')
  const drop = (g, file) => (g('rm', '-q', '--cached', '--', file), g('commit', '-qm', 'rm'))
  assert.equal(see(edit, (dir, g) => (commit(dir), drop(g, 'orders.csv'))), false, '改过的文件')
  assert.equal(see(() => {}, (dir, g) => drop(g, 'orders.csv')), false, '没改过的文件')
  assert.equal(see(edit, (dir, g) => {
    commit(dir)
    drop(g, 'orders.csv')
    fs.appendFileSync(path.join(dir, '.git/info/exclude'), 'orders.csv\n')
  }), false, '又被忽略了')
  assert.equal(see(edit, (dir, g) => (commit(dir), drop(g, 'orders.csv'), commit(dir))), true, '重新提交回来')
  // 验收时就没纳入 Git 的新文件：提交了再移出来，和验收时一样。
  assert.equal(see((dir) => fs.writeFileSync(path.join(dir, 'new.md'), '新'), (dir, g) => (commit(dir), drop(g, 'new.md'))), true, '新文件')
  // 真的删掉的文件，提交后仍算同一份。
  assert.equal(see((dir) => fs.rmSync(path.join(dir, 'orders.csv')), (dir) => commit(dir)), true, '删除')
  // macOS 默认不分大小写：旧名字在磁盘上仍打得开，但不是“删了还留着”。
  const dir = makeRepo(t)
  const base = git(dir, 'rev-parse', 'HEAD').trim()
  git(dir, 'mv', 'orders.csv', 'ORDERS.csv')
  git(dir, 'commit', '-qm', 'rename')
  assert.deepEqual(snapshots.seal(dir, base).strays, [], '只改大小写')
})

test('旧任务没有内容指纹：还停在验收的版本时补上', async (t) => {
  const { h, w, dir } = await setup(t)
  await run(w)
  await run(w)
  await team(w, 'accept')
  const { id } = board(w)
  await w.close()
  const db = new DatabaseSync(path.join(h.root, 'state.db'))
  const body = JSON.parse(db.prepare('SELECT body FROM tasks WHERE id=?').get(id).body)
  assert.match(body.team.closed.content, /^[0-9a-f]{64}$/)
  delete body.team.closed.content
  db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(body), id)
  db.close()
  const next = h.launch()
  await next.ready()
  await next.command('select', { task: id, history: 0 })
  commit(dir)
  await next.command('refresh')
  assert.equal(board(next).status, '已完成')
})

test('内容指纹：暂存、提交、删除、链接和权限', (t) => {
  const dir = makeRepo(t)
  const base = git(dir, 'rev-parse', 'HEAD').trim()
  const now = () => snapshots.content(dir, base)
  const empty = now()
  const old = git(dir, 'ls-files').trim().split('\n')[0]
  fs.rmSync(path.join(dir, old))
  fs.writeFileSync(path.join(dir, '新 文件.sh'), 'echo')
  if (process.platform !== 'win32') fs.symlinkSync('甲', path.join(dir, 'link'))
  const work = now()
  assert.notEqual(work, empty)
  git(dir, 'add', '-A')
  assert.equal(now(), work)
  git(dir, 'commit', '-qm', 'x')
  assert.equal(now(), work)
  if (process.platform !== 'win32') {
    fs.chmodSync(path.join(dir, '新 文件.sh'), 0o755)
    assert.notEqual(now(), work)
    fs.chmodSync(path.join(dir, '新 文件.sh'), 0o644)
    fs.unlinkSync(path.join(dir, 'link'))
    fs.symlinkSync('乙', path.join(dir, 'link'))
    assert.notEqual(now(), work)
    fs.unlinkSync(path.join(dir, 'link'))
    fs.symlinkSync('甲', path.join(dir, 'link'))
  }
  assert.equal(now(), work)
  git(dir, 'checkout', base, '--', old)
  assert.notEqual(now(), work)
})
