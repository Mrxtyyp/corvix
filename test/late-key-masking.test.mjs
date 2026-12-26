// 先写下的文字，后来才存成模型密钥（#68）：界面、磁盘和外发请求都不再出现原文。只用随机标记和本机替身。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createRequire } from 'node:module'
import { openChat, say } from './helpers/chat.mjs'
import { harness, tempDir, until } from './helpers/harness.mjs'

const canvasStore = createRequire(import.meta.url)('../runtime/canvas-store.cjs')
const PART = 16
function query(w, type, kind, extra = {}) {
  const id = randomUUID()
  return new Promise((done) => {
    const on = (m) => {
      if (m[type]?.id !== id) return
      w.child.off('message', on)
      done(m[type])
    }
    w.child.on('message', on)
    w.child.send({ protocol: 1, type, id, kind, ...extra })
  })
}
// 磁盘上还能读到标记的文件。密钥替身和用户自己的工作树不算。
function onDisk(root, part, dir = root) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    // 枚举父目录后，调度器可能已经移走整个子目录。其他错误仍应让测试失败。
    if (error.code === 'ENOENT') return []
    throw error
  }
  return entries.flatMap((e) => {
    const file = path.join(dir, e.name)
    try {
      if (e.isDirectory()) return e.name === 'worktrees' ? [] : onDisk(root, part, file)
      return e.isFile() && fs.readFileSync(file).includes(part) ? [path.relative(root, file)] : []
    } catch (error) {
      // 枚举后，调度器可能已经把临时文件改名。权限等其他错误仍应让测试失败。
      if (error.code === 'ENOENT') return []
      throw error
    }
  })
}
const later = (w, key, error) => w.command('settings', { action: 'save-profile', profile: { name: '后加', baseUrl: 'https://x.example.invalid/v1', model: 'm' }, key }, error)
async function draw(w, title, text) {
  const { canvas } = await query(w, 'canvas', 'create', { title: '画布' })
  const { doc } = await query(w, 'canvas', 'open', { canvas })
  const r = await query(w, 'canvas', 'save', { canvas, rev: doc.rev, doc: { ...doc, title, cards: [{ id: 'x', kind: 'text', x: 0, y: 0, w: 240, text }] } })
  assert.equal(r.error, undefined)
  return canvas
}

test('只剩移走的画布时也能登记清理结果，空引用不创建目录', (t) => {
  const root = tempDir(t, 'cx-removed-')
  const data = canvasStore.create({ root, exposes: () => false })
  const base = path.join(root, 'canvases')
  const ref = 'ref-' + randomUUID()
  data.remove(data.make('移走'))
  fs.rmdirSync(base)
  data.markPurged([])
  assert.ok(!fs.existsSync(base))
  data.markPurged([ref])
  assert.equal(fs.statSync(base).mode & 0o777, 0o700)
  assert.deepEqual(canvasStore.create({ root, exposes: () => false }).purged(), [ref])
})

test('调度器清理移走的画布后，画布与任务库都登记同一条引用', async (t) => {
  const h = harness(t)
  const mark = 'mk-' + randomUUID()
  const data = canvasStore.create({ root: h.root, exposes: () => false })
  const removed = data.remove(data.make('移走 ' + mark))
  fs.rmdirSync(path.join(h.root, 'canvases'))
  const w = h.launch()
  await w.ready()
  await later(w, mark)
  assert.equal(JSON.parse(fs.readFileSync(path.join(removed, 'canvas.json'), 'utf8')).title, '移走 ***')
  const db = new DatabaseSync(path.join(h.root, 'state.db'), { readOnly: true })
  try {
    const refs = db.prepare('SELECT ref FROM purged').all().map((row) => row.ref)
    assert.equal(refs.length, 1)
    assert.deepEqual(data.purged(), refs)
  } finally {
    db.close()
  }
})

test('扫描期间清理标记原子改名，仍会检查其余文件', (t) => {
  const root = tempDir(t, 'cx-rename-')
  const mark = randomUUID()
  const dest = path.join(root, 'purged.json')
  const temp = dest + '.' + randomUUID()
  fs.writeFileSync(temp, '[]')
  fs.writeFileSync(path.join(root, 'runs.json'), mark)
  const list = fs.readdirSync
  t.mock.method(fs, 'readdirSync', (...args) => {
    const entries = list(...args)
    fs.renameSync(temp, dest)
    return entries
  }, { times: 1 })
  assert.deepEqual(onDisk(root, mark), ['runs.json'])
  assert.ok(fs.existsSync(dest))
})

test('扫描期间目录消失，仍会检查同级文件', (t) => {
  const root = tempDir(t, 'cx-dir-race-')
  const mark = randomUUID()
  const gone = path.join(root, 'gone')
  fs.mkdirSync(gone)
  fs.writeFileSync(path.join(gone, 'old.txt'), mark)
  fs.writeFileSync(path.join(root, 'keep.txt'), mark)
  const list = fs.readdirSync
  let first = true
  t.mock.method(fs, 'readdirSync', (...args) => {
    const entries = list(...args)
    if (first && path.resolve(args[0]) === path.resolve(root)) {
      first = false
      fs.rmSync(gone, { recursive: true, force: true })
    }
    return entries
  })
  assert.deepEqual(onDisk(root, mark), ['keep.txt'])
})

test('画布、移走的画布和生成记录一起清理；修订号不变，还能接着编辑；重启后也没有', async (t) => {
  const mark = 'mk-' + randomUUID()
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  const canvas = await draw(w, '标题 ' + mark, '卡片 ' + mark)
  const gone = await draw(w, '移走 ' + mark, mark)
  await query(w, 'canvas', 'remove', { canvas: gone })
  const file = path.join(h.root, 'canvases', canvas, 'runs.json')
  const runs = { v: 1, grants: [], runs: [{ id: randomUUID(), card: 'x', kind: 'image', at: 1, status: 'failed', prompt: '画 ' + mark, error: '服务说 ' + mark, sent: true, cost: null }] }
  fs.writeFileSync(file, JSON.stringify(runs))
  assert.equal(onDisk(h.root, mark).length, 3)
  await later(w, mark)
  assert.deepEqual(onDisk(h.root, mark.slice(0, PART)), [])
  const { doc, runs: [run] } = await query(w, 'canvas', 'open', { canvas })
  assert.deepEqual([doc.title, doc.cards[0].text, doc.rev], ['标题 ***', '卡片 ***', 2])
  assert.deepEqual([run.prompt, run.error, run.status, run.sent], ['画 ***', '服务说 ***', 'failed', true])
  assert.equal((await query(w, 'canvas', 'save', { canvas, rev: 2, doc: { ...doc, title: '新标题' } })).error, undefined)
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.ok(!JSON.stringify(await query(next, 'canvas', 'open', { canvas })).includes(mark.slice(0, PART)))
  assert.deepEqual(onDisk(h.root, mark.slice(0, PART)), [])
})

test('升级前就存过的密钥，启动后补清一次画布；清理不了会说明，恢复后自动做完', async (t) => {
  const mark = 'mk-' + randomUUID()
  const h = harness(t)
  let w = h.launch()
  await w.ready()
  await later(w, mark)
  await w.close()
  // 旧版本留下的画布：密钥已登记为清理过，画布里却还有原文。
  const data = canvasStore.create({ root: h.root, exposes: () => false })
  const id = data.make('旧画布 ' + mark)
  w = h.launch()
  await w.ready()
  await until(() => !onDisk(h.root, mark).length)
  assert.equal(data.doc(id).title, '旧画布 ***')
  const other = 'mk-' + randomUUID()
  data.save(id, 1, { title: '又写了 ' + other, cards: [], edges: [] })
  const dir = path.join(h.root, 'canvases', id)
  fs.chmodSync(dir, 0o500)
  try {
    await later(w, other, /设置已保存，但有 1 处旧记录还没能清理掉密钥/)
  } finally {
    fs.chmodSync(dir, 0o700)
  }
  await later(w, 'mk-' + randomUUID())
  assert.deepEqual(onDisk(h.root, other), [])
})

test('文件名含有标记：改动列表遮住且能区分，不能勾选外发；原文件和任务记录不受影响', async (t) => {
  const mark = 'mk-' + randomUUID()
  const part = mark.slice(0, PART)
  const { w, h, seen, profile } = await openChat(t, () => ({ content: '好' }))
  const dir = w.task().repo.workspace
  for (const n of ['a', 'b']) fs.writeFileSync(path.join(dir, mark + (n === 'a' ? '.txt' : '.txt~')), n + '\n')
  fs.mkdirSync(path.join(dir, mark))
  fs.writeFileSync(path.join(dir, mark, 'in.txt'), '里面\n')
  fs.writeFileSync(path.join(dir, 'x-' + mark), '一\n')
  fs.writeFileSync(path.join(dir, 'x-' + mark.slice(0, 20)), '二\n')
  fs.writeFileSync(path.join(dir, 'ok.txt'), '普通\n')
  await say(w, '看看')
  await until(() => w.task().versions.at(-1).untracked.length === 6)
  const before = w.task().versions.length
  await later(w, mark, /路径或编号里也有/)
  await say(w, '继续')
  assert.ok(!JSON.stringify(w.data).includes(part))
  const { untracked } = w.task().versions.at(-1)
  assert.equal(w.task().versions.length, before)
  assert.equal(new Set(untracked.map((x) => x.file)).size, 6)
  assert.ok(untracked.some((x) => x.file === 'x-***（2）'))
  for (const x of untracked) assert.deepEqual([!!x.text, x.skipped], x.file === 'ok.txt' ? [true, undefined] : [false, '文件名里有已保存的密钥'], x.file)
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile } })
  await w.command('chat-conditions', { goal: '核对', conditions: ['核对'] })
  const n = seen.length
  await w.command('preview', { item: 'review', files: ['x-***'] }, /./)
  assert.equal(seen.length, n)
  assert.ok(fs.existsSync(path.join(dir, mark + '.txt')))
  assert.ok(h.root)
})

test('保存前生成的复核预览作废，不会按原文发出', async (t) => {
  const mark = 'mk-' + randomUUID()
  const { w, seen, profile } = await openChat(t, () => ({ content: '好' }))
  fs.writeFileSync(path.join(w.task().repo.workspace, 'note.txt'), '内容 ' + mark + '\n')
  await say(w, '看看')
  await w.command('chat-conditions', { goal: '核对', conditions: ['核对'] })
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile } })
  await w.command('preview', { item: 'review', files: ['note.txt'] })
  assert.ok(w.task().preview.body.includes(mark))
  const n = seen.length
  await later(w, mark)
  assert.ok(!JSON.stringify(w.data).includes(mark))
  await w.command('approve', {}, /已停止发送/)
  assert.equal(seen.length, n)
})
