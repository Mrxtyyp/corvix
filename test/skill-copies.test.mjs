// 给 Codex 的技能副本：删除失败、日志也写不进去时，都不能抛给调用方；没确认删掉的位置不再使用。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { tempDir } from './helpers/harness.mjs'
import { put } from './helpers/skills.mjs'

const require = createRequire(import.meta.url)
const kit = require('../runtime/skills.cjs')
const { create } = require('../runtime/skill-copies.cjs')

function setup(t, log = () => {}) {
  const root = tempDir(t, 'cx-copy-')
  const src = path.join(root, 'src')
  const used = ['one', 'two'].map((n, i) => {
    const files = kit.snapshot(put(src, n, { 'a.md': n }))
    return { id: 'id' + i, title: n, hash: kit.digest(files), files }
  })
  let scans = 0
  const off = new Set()
  const copies = create({
    root,
    log,
    known: () => (scans++, used),
    share: (_, u, list) => {
      const s = list.find((x) => x.id === u.id)
      if (off.has(u.id)) throw Error('已停用')
      return { files: s.files, blocked: 0 }
    },
  })
  // 用真实的目录权限让删除失败。
  const lock = (at) => (fs.chmodSync(at, 0o555), t.after(() => fs.existsSync(at) && fs.chmodSync(at, 0o755)))
  return { root, used, copies, off, lock, scans: () => scans }
}
const names = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).length : 0)

test('删除和写日志同时失败：不抛出，记得还没删掉；恢复后补删干净', (t) => {
  let logged = 0
  const { copies, used, lock, off } = setup(t, () => {
    logged++
    throw Object.assign(Error('写满了'), { code: 'ENOSPC' })
  })
  copies.prepare('a', null, used)
  copies.prepare('b', null, used)
  const at = copies.at('a', used[0])
  lock(at)
  off.add('id0')
  assert.equal(copies.prune('a', null, used), 1)
  assert.equal(copies.clear('a'), false)
  assert.ok(logged >= 1 && copies.left() >= 1)
  // 没清干净的对话不给副本，也不把旧的当成可用；另一个对话照常。
  off.clear()
  assert.match(copies.give('a', null, [used[0]]).skills[0].why, /还没有清掉/)
  assert.ok(copies.give('b', null, [used[0]]).skills[0].path)
  assert.doesNotThrow(() => copies.sweep())
  assert.doesNotThrow(() => copies.retry(new Set()))
  fs.chmodSync(at, 0o755)
  assert.equal(copies.retry(new Set()), 0)
  assert.equal(names(copies.of('a')), 0)
  assert.ok(copies.give('a', null, [used[0]]).skills[0].path)
})

test('正在运行的对话，补删时只删它里面停用的那份，不动整个目录', (t) => {
  const { copies, used, lock, off } = setup(t)
  copies.prepare('a', null, used)
  const at = copies.at('a', used[0])
  lock(at)
  off.add('id0')
  assert.equal(copies.prune('a', null, used), 1)
  fs.chmodSync(at, 0o755)
  assert.equal(copies.retry(new Set(['a'])), 0)
  assert.deepEqual([fs.existsSync(at), names(copies.of('a'))], [false, 1])
})

test('目录读不了、技能扫描出错时，准备、撤销、清理和启动都不抛出', (t) => {
  const { root, copies, used, lock } = setup(t, () => {
    throw Error('日志坏了')
  })
  copies.prepare('a', null, used)
  fs.chmodSync(copies.base, 0)
  t.after(() => fs.existsSync(copies.base) && fs.chmodSync(copies.base, 0o755))
  for (const run of [() => copies.sweep(), () => copies.prepare('a', null, used), () => copies.prune('a', null, used), () => copies.clear('a'), () => copies.retry(new Set())]) assert.doesNotThrow(run)
  assert.ok(copies.left())
  fs.chmodSync(copies.base, 0o755)
  assert.equal(copies.retry(new Set()), 0)
  const broken = create({ root, log() {}, known: () => assert.fail('扫描不了'), share: () => assert.fail('不能用') })
  assert.doesNotThrow(() => broken.prepare('a', null, used))
  assert.doesNotThrow(() => broken.prune('a', null, used))
  assert.ok(lock)
})

test('同一批只扫描一次，选过多次的同一份只备一份', (t) => {
  const { copies, used, scans } = setup(t)
  copies.prepare('a', null, [...used, ...used, used[0]])
  assert.deepEqual([scans(), names(copies.of('a'))], [1, 2])
  copies.give('a', null, used)
  copies.prune('a', null, used)
  assert.equal(scans(), 3)
})

test('启动时看不清有哪些残留：记着没清完，恢复后定时补扫就能清掉，不碰正在用的', (t) => {
  let logged = 0
  const { copies, used } = setup(t, () => {
    logged++
    throw Error('日志也写不进去')
  })
  copies.prepare('old', null, used)
  copies.prepare('running', null, used)
  fs.chmodSync(copies.base, 0)
  t.after(() => fs.existsSync(copies.base) && fs.chmodSync(copies.base, 0o755))
  copies.sweep()
  assert.equal(copies.left(), 1)
  const active = new Set(['running'])
  assert.equal(copies.retry(active), 1)
  assert.equal(logged, 1, '同一个问题只记一次')
  fs.chmodSync(copies.base, 0o755)
  assert.equal(copies.retry(active), 0)
  assert.deepEqual([names(copies.of('old')), names(copies.of('running'))], [0, 2])
  // 从来没有过这个目录，不算没清完。
  const none = setup(t).copies
  none.sweep()
  assert.equal(none.left(), 0)
})
