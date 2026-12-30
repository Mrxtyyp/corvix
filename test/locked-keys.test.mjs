// 启动时钥匙串读不到（锁着、拒绝访问）：不知道密钥是什么，就遮不住也查不出来，所以停止外发，能读之后补清已经留下的文字。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { idle, openChat, say } from './helpers/chat.mjs'
import { newTask, until } from './helpers/harness.mjs'

// 密钥替身文件换成坏内容，等于钥匙串在、但读不出来。
const lock = (h) => {
  const file = path.join(path.dirname(path.dirname(path.dirname(h.root))), 'secrets.json')
  const good = fs.readFileSync(file)
  fs.writeFileSync(file, '{')
  return { unlock: () => fs.writeFileSync(file, good), lock: () => fs.writeFileSync(file, '{') }
}
const has = (root, text) => fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .some((e) => e.isFile() && fs.readFileSync(path.join(e.parentPath, e.name)).includes(text))

test('启动时读不到密钥：说明原因、不外发；重新读取后恢复，期间写下的密钥原文被清掉', async (t) => {
  const { h, w, key, seen, repo } = await openChat(t, () => ({ content: '收到' }))
  await w.close()
  const vault = lock(h)
  const again = h.launch()
  await again.ready()
  const profile = () => again.data.settings.profiles[0]
  assert.equal(profile().keyLocked, true)
  assert.equal(profile().keySet, false)
  assert.equal(again.data.chatTarget.ok, false)
  assert.match(again.data.chatTarget.reason, /读不到，已停止发送/)
  assert.doesNotMatch(again.data.chatTarget.reason, /还没有绑定/)
  await again.command('chat-send', { text: '不该发出' }, /读不到，已停止发送/)
  assert.equal(seen.length, 0)
  // 这时还认不出密钥，任务里会原样留下。
  await newTask(again, repo, ['条件里误贴了 ' + key])
  assert.ok(has(h.root, key))
  await again.command('settings', { action: 'read-keys' }, /还有密钥读不到/)
  vault.unlock()
  await again.command('settings', { action: 'read-keys' })
  assert.equal(profile().keyLocked, undefined)
  assert.equal(profile().keySet, true)
  await until(() => !has(h.root, key))
  assert.ok(!JSON.stringify(again.data).includes(key))
})

test('没点重新读取，直接去做远程检测也会补上：用到密钥的那一刻先认识它', async (t) => {
  const { h, w, key, repo, mock } = await openChat(t, () => ({ content: '收到' }))
  await w.close()
  const vault = lock(h)
  const again = h.launch()
  await again.ready()
  await newTask(again, repo, ['条件里误贴了 ' + key])
  vault.unlock()
  await again.command('settings', { action: 'check-profile', profile: again.data.settings.profiles[0].id, confirm: true })
  await until(() => !has(h.root, key))
  await until(() => again.data.settings.profiles[0].check?.stage !== '检测中')
  assert.ok(mock.requests.every((r) => !r.body.includes(key)))
})

test('条目确认不存在不算读不到，不拦其他服务', async (t) => {
  const { h, w, save, seen } = await openChat(t, () => ({ content: '收到' }))
  await save('另一个', 'other-m')
  const other = w.data.settings.profiles[1].id
  await w.close()
  // 只拿掉第二个服务的条目：测试替身里“没有条目”是确认不存在，不算读不到，不应拦住。
  const file = path.join(path.dirname(path.dirname(path.dirname(h.root))), 'secrets.json')
  const all = JSON.parse(fs.readFileSync(file, 'utf8'))
  const mine = Object.keys(all).find((k) => k.includes(other))
  fs.writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(all).filter(([k]) => k !== mine))))
  const again = h.launch()
  await again.ready()
  assert.equal(again.data.settings.profiles[1].keyLocked, undefined)
  await say(again, '你好')
  await idle(again)
  assert.equal(seen.length, 1)
})

test('运行中途钥匙串锁上：已经认识的密钥照常遮蔽，不会说成没有绑定', async (t) => {
  const { h, w, key, seen } = await openChat(t, () => ({ content: '收到' }))
  const vault = lock(h)
  // 随便改一项设置，触发重新读取。
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: null })
  assert.match(w.data.chatTarget.reason, /读不到/)
  await w.command('chat-send', { text: '你好' }, /读不到/)
  assert.equal(seen.length, 0)
  vault.unlock()
  await w.command('settings', { action: 'read-keys' })
  await say(w, '你好')
  await idle(w)
  assert.equal(seen.length, 1)
  assert.ok(!has(h.root, key))
})

test('读不到期间写下原文就退出：下次启动能读了，后台自动清掉', async (t) => {
  const { h, w, key, repo } = await openChat(t, () => ({ content: '收到' }))
  await w.close()
  const vault = lock(h)
  const locked = h.launch()
  await locked.ready()
  await newTask(locked, repo, ['条件里误贴了 ' + key])
  await locked.close()
  assert.ok(has(h.root, key))
  vault.unlock()
  const again = h.launch()
  await again.ready()
  await until(() => !has(h.root, key))
})
