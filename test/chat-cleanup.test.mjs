// 在途请求中途退出，模拟删除测试目录出错。清理失败要报告，其他资源也必须关闭。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { openChat } from './helpers/chat.mjs'
import { alive, until } from './helpers/harness.mjs'

for (const failure of ['仓库', '调度器目录', '两处目录']) {
  test('对话清理 · ' + failure + '删除失败仍会关闭调度器、执行器和模拟服务', async t => {
    // 按 node:test 的注册顺序执行。捕获预期异常，避免回归时真的留下进程。
    const hooks = []
    const scope = { after: fn => hooks.push(fn) }
    const finish = async () => {
      while (hooks.length) await hooks.shift()()
    }
    const blocked = new Map()
    try {
      const create = t.mock.method(http, 'createServer')
      const { w, h, repo, seen } = await openChat(scope, () => new Promise(() => {}))
      const server = create.mock.calls[0].result
      await w.command('chat-send', { text: '等待回复期间退出' })
      await until(() => seen.length === 1)
      const pid = w.task().op.pid
      assert.ok(alive(pid) && server.listening && w.child.connected)
      const source = path.dirname(repo)
      if (failure !== '仓库') blocked.set(h.dir, Object.assign(Error('模拟调度器目录删除失败'), { code: 'EACCES' }))
      if (failure !== '调度器目录') blocked.set(source, Object.assign(Error('模拟仓库删除失败'), { code: 'EACCES' }))
      const remove = fs.rmSync
      const failed = t.mock.method(fs, 'rmSync', (dir, options) => {
        if (blocked.has(dir)) throw blocked.get(dir)
        remove(dir, options)
      })
      await assert.rejects(finish(), e => {
        const errors = e instanceof AggregateError ? e.errors : [e]
        assert.deepEqual(errors, [...blocked.values()])
        return true
      })
      failed.mock.restore()
      assert.equal(w.child.connected, false, '调度器仍连着测试进程')
      assert.ok(w.child.exitCode !== null || w.child.signalCode !== null)
      assert.equal(alive(pid), false)
      assert.equal(server.listening, false)
      assert.equal(fs.existsSync(source), blocked.has(source))
      assert.equal(fs.existsSync(h.dir), blocked.has(h.dir))
      assert.equal(seen.length, 1)
    } finally {
      t.mock.restoreAll()
      await finish()
      for (const dir of blocked.keys()) fs.rmSync(dir, { recursive: true, force: true })
    }
  })
}
