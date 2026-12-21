// A4 复核意见 1：只能给界面上最近一次成功打开的仓库建任务。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { harness, makeRepo } from './helpers/harness.mjs'

const task = (repo, extra = {}) => ({ item: 'repo', path: repo, title: 't', goal: 'g', conditions: ['c'], ...extra })

test('打开 A 后用 B 的路径建任务：拒绝，不建工作树', async (t) => {
  const a = makeRepo(t)
  const b = makeRepo(t)
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await w.command('open-repo', { path: a })
  assert.match(w.data.opened.req, /^[0-9a-f-]{36}$/)
  await w.command('new', task(b), /最近打开的仓库不一致/)
  assert.equal(w.data.tasks.length, 0)
  assert.ok(!fs.existsSync(path.join(h.root, 'worktrees')) || !fs.readdirSync(path.join(h.root, 'worktrees')).length)
})

test('重新打开失败：旧结果作废，不能再拿它建任务', async (t) => {
  const a = makeRepo(t)
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await w.command('open-repo', { path: a })
  const first = w.data.opened.req
  await w.command('open-repo', { path: path.join(a, '不存在的目录') }, /.+/)
  assert.equal(w.data.opened, null)
  await w.command('new', task(a, { openReq: first }), /最近打开的仓库不一致/)
  assert.equal(w.data.tasks.length, 0)
})

test('先后两次打开：只认最后一次的请求编号', async (t) => {
  const a = makeRepo(t)
  const b = makeRepo(t)
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await w.command('open-repo', { path: a })
  const one = w.data.opened.req
  await w.command('open-repo', { path: b })
  const two = w.data.opened.req
  assert.notEqual(one, two)
  // 带着第一次的编号来建 B，或者用 A 的路径，都不行。
  await w.command('new', task(b, { openReq: one }), /最近打开的仓库不一致/)
  await w.command('new', task(a, { openReq: two }), /最近打开的仓库不一致/)
  await w.command('new', task(b, { openReq: two }))
  assert.equal(w.data.tasks.length, 1)
  assert.equal(fs.realpathSync.native(w.task().repo.source), fs.realpathSync.native(b))
})
