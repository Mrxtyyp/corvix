// 仅从索引删除时文件仍在磁盘上，必须检查实际提交能否交付已验收的内容。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { git } from './helpers/harness.mjs'
import { board, commit, run, setup } from './helpers/team.mjs'

for (const workflow of [false, true]) {
  test((workflow ? '工作流' : '普通协作') + ' · 已提交删除原有文件，不能因同名文件留在磁盘而恢复验收', async (t) => {
    const { w, dir, accept } = await setup(t, { workflow })
    await run(w)
    await run(w)
    await accept()
    const file = path.join(dir, 'orders.csv')
    const original = fs.readFileSync(file)
    const label = async () => {
      await w.command('refresh')
      assert.deepEqual(fs.readFileSync(file), original)
      return board(w).label
    }
    assert.equal(await label(), '已验收')
    commit(dir)
    assert.equal(await label(), '已验收', '只提交同一份内容')
    git(dir, 'rm', '--cached', '--', 'orders.csv')
    assert.equal(git(dir, 'ls-files', '--', 'orders.csv'), '')
    assert.equal(await label(), '验收后版本变化', '暂存删除')

    git(dir, 'commit', '-qm', 'test: 只从仓库移除文件')
    assert.equal(git(dir, 'ls-tree', '--name-only', 'HEAD', '--', 'orders.csv'), '')
    assert.equal(git(dir, 'ls-files', '--others', '--exclude-standard', '--', 'orders.csv'), 'orders.csv')
    const removed = await label()
    // 对照组也要实跑，区分恢复文件和仅保留同名的未跟踪文件。
    commit(dir)
    assert.equal(await label(), '已验收', '重新提交原文件')
    assert.equal(removed, '验收后版本变化', '提交已经缺少 orders.csv')
  })
}
