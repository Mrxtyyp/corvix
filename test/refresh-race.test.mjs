// 后台轮询和用户操作撞在一起：重新核对不该因为轮询抢先一步而报错，其余操作仍按看到的版本把关。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { harness, makeRepo, newTask, until } from './helpers/harness.mjs'

test('后台轮询先记下新版本：带着旧版本号的重新核对照常完成，要做决定的请求仍被拒绝', async (t) => {
  const w = harness(t).launch()
  await newTask(w, makeRepo(t))
  const old = w.task().versions.length
  fs.writeFileSync(path.join(w.task().repo.workspace, 'notes.txt'), '备注\n')
  // 不发命令，等轮询自己发现。
  await until(() => w.task().versions.length > old)
  const now = w.task().versions.length
  await w.command('refresh', { version: old })
  assert.equal(w.task().versions.length, now, '内容没变，不多记一个版本')
  await w.command('preview', { item: 'implement', version: old }, /版本已变化/)
  assert.equal(w.task().preview, undefined)
})
