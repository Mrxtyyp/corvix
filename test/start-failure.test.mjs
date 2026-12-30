// 执行进程没有启动成功，或调度器在记下进程号之前退出：里面什么都没有执行，占用要释放，可以重新发起。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { setup, call } from './helpers/agent.mjs'
import { tempDir, until } from './helpers/harness.mjs'
import { openChat, say } from './helpers/chat.mjs'

// 预加载脚本只在测试的调度器里生效：按标记文件让下一次启动执行进程失败，或在启动那一刻退出调度器。
function injector(t) {
  const dir = tempDir(t, 'cx-inject-')
  const flag = path.join(dir, 'flag')
  const file = path.join(dir, 'inject.cjs')
  fs.writeFileSync(file, `const fs = require('node:fs'), cp = require('node:child_process'), real = cp.spawn
cp.spawn = (bin, args, options) => {
  if (!args?.some?.((a) => /-runner\\.cjs$/.test(a)) || !fs.existsSync(${JSON.stringify(flag)})) return real(bin, args, options)
  const how = fs.readFileSync(${JSON.stringify(flag)}, 'utf8')
  fs.rmSync(${JSON.stringify(flag)})
  if (how === 'throw') throw Object.assign(Error('spawn EAGAIN'), { code: 'EAGAIN' })
  if (how === 'missing') return real('/nonexistent/corvix-node', args, options)
  const child = real(bin, args, options)
  process.exit(76)
}
`)
  return { env: { NODE_OPTIONS: '--require ' + file }, next: (how) => fs.writeFileSync(flag, how) }
}

for (const how of ['throw', 'missing']) {
  test('启动执行进程失败（' + how + '）：释放占用，写明没有执行，马上可以重新发起', async (t) => {
    const inject = injector(t)
    const { w } = await setup(t, [call('finish', { summary: '完成' })], { env: inject.env })
    inject.next(how)
    await w.command('preview', { item: 'implement' })
    await w.command('approve')
    await until(() => !w.task().op && w.task().operations.length)
    assert.equal(w.task().operations.at(-1).phase, '启动失败 · 未执行')
    assert.equal(w.task().operations.at(-1).consumed, undefined, '不计入用量')
    assert.equal(w.task().locked, false)
    await w.command('preview', { item: 'implement' })
    await w.command('approve')
    await until(() => !w.task().op && w.task().operations.length === 2)
    assert.equal(w.task().operations.at(-1).phase, '正常退出')
  })
}

test('对话启动失败：对话里说明没有发出，可以直接重试', async (t) => {
  const inject = injector(t)
  const { w, seen } = await openChat(t, () => ({ content: '你好' }), { env: inject.env })
  inject.next('throw')
  await w.command('chat-send', { text: '第一条' })
  await until(() => !w.task().op && w.data.chat.items.some((x) => /没有启动.*可以重试/.test(x.text ?? '')))
  assert.equal(seen.length, 0)
  assert.equal(w.data.chat.retry, true)
  await w.command('chat-send', { retry: true })
  await until(() => !w.task().op && w.data.chat.items.some((x) => x.text === '你好'))
  assert.equal(seen.length, 1)
})

test('记下进程号之前调度器退出：重启后自动释放占用，不发请求，可以重新发起', async (t) => {
  const inject = injector(t)
  const { h, w, mock } = await setup(t, [call('finish', { summary: '完成' })], { env: inject.env })
  const before = mock.requests.length
  inject.next('crash')
  await w.command('preview', { item: 'implement' })
  await w.command('approve').catch(() => {})
  await until(() => w.child.exitCode !== null)
  assert.equal(w.child.exitCode, 76)
  const again = h.launch()
  await again.ready()
  assert.equal(again.task().locked, false)
  assert.equal(again.task().operations.at(-1).phase, '启动失败 · 未执行')
  assert.equal(mock.requests.length, before)
  await again.command('preview', { item: 'implement' })
  await again.command('approve')
  await until(() => !again.task().op && again.task().operations.length === 2)
  assert.equal(again.task().operations.at(-1).phase, '正常退出')
})
