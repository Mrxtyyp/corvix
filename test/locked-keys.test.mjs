// 启动时钥匙串读不到（锁着、拒绝访问）：不知道密钥是什么，就遮不住也查不出来，所以停止外发，能读之后补清已经留下的文字。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { idle, openChat, say } from './helpers/chat.mjs'
import { harness, implement, makeRepo, newTask, until } from './helpers/harness.mjs'
import { fakeClaude } from './helpers/claude.mjs'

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

const codex = { kind: 'cli', tool: 'codex', cliId: 'codex' }
const vaultFile = (h) => path.join(path.dirname(path.dirname(path.dirname(h.root))), 'secrets.json')
const vault = (h) => JSON.parse(fs.readFileSync(vaultFile(h), 'utf8'))
// 只让符合条件的条目读不出来，其他照常。返回恢复的办法。
function lockSome(h, pick = () => true) {
  const all = vault(h)
  fs.writeFileSync(vaultFile(h), JSON.stringify(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, pick(k) ? { locked: true } : v]))))
  return () => fs.writeFileSync(vaultFile(h), JSON.stringify({ ...vault(h), ...all }))
}

const LEAVE = {
  重新读取: (s) => s({ action: 'read-keys' }),
  解除绑定: (s, p) => s({ action: 'unbind-key', profile: p.id }),
  换一个密钥: (s, p) => s({ action: 'save-profile', profile: { id: p.id, name: p.name, baseUrl: p.baseUrl, model: p.model }, key: 'sk-other-0123456789' }),
  更换主机: (s, p) => s({ action: 'save-profile', profile: { id: p.id, name: p.name, baseUrl: p.baseUrl.replace('127.0.0.1', 'localhost'), model: p.model } }),
  移除服务: (s, p) => s({ action: 'remove-profile', profile: p.id }),
}
for (const [how, leave] of Object.entries(LEAVE))
  test('解锁后直接' + how + '：先认识旧密钥，留下的原文清完才删掉它', async (t) => {
    const { h, w, key, repo } = await openChat(t, () => ({ content: '收到' }))
    await w.command('settings', { action: 'set-role', role: 'executor', value: codex })
    await w.close()
    const { unlock } = lock(h)
    const again = h.launch()
    await again.ready()
    await newTask(again, repo, ['条件里误贴了 ' + key])
    unlock()
    await leave((x) => again.command('settings', x), again.data.settings.profiles[0])
    await until(() => !has(h.root, key))
    await until(() => how === '重新读取' || !Object.values(vault(h)).includes(key))
    assert.ok(!JSON.stringify(again.data).includes(key))
    await again.close()
    const next = h.launch()
    await next.ready()
    assert.ok(!JSON.stringify(next.data).includes(key))
    assert.equal(next.data.settings.pendingDelete, 0)
  })

test('读不到时解除绑定：旧条目留着，重启后仍告警、不外发；读到并清完才删掉、恢复发送', async (t) => {
  const { h, w, key, repo } = await openChat(t, () => ({ content: '收到' }))
  await w.command('settings', { action: 'set-role', role: 'executor', value: codex })
  await w.close()
  const [entry] = Object.keys(vault(h))
  // 这个替身读不出、但删得掉：不能因为删得掉就把清理依据删了。
  const unlock = lockSome(h)
  const again = h.launch()
  await again.ready()
  await newTask(again, repo, ['条件里误贴了 ' + key])
  await again.command('settings', { action: 'unbind-key', profile: again.data.settings.profiles[0].id }, /暂时从.*读不到.*暂停发送/)
  assert.ok(entry in vault(h))
  await again.close()
  const next = h.launch()
  await next.ready()
  const s = () => next.data.settings
  assert.equal(s().profiles[0].keyLocked, undefined)
  assert.equal(s().pendingDelete, 1)
  assert.ok(s().lockedDelete.length === 1 && entry.endsWith(s().lockedDelete[0]))
  await next.command('settings', { action: 'read-keys' }, /还有密钥读不到/)
  await next.command('settings', { action: 'purge-keys' }, /无法核实/)
  assert.ok(entry in vault(h))
  await next.command('preview', { item: 'implement' }, /1 个已解除绑定的旧服务的密钥暂时.*读不到，已停止发送/)
  assert.ok(!JSON.stringify(h.calls()).includes(key))
  unlock()
  await next.command('settings', { action: 'read-keys' })
  assert.deepEqual(s().lockedDelete, [])
  await until(() => !has(h.root, key) && !(entry in vault(h)))
  await implement(next)
  assert.ok(h.calls().length && !JSON.stringify(h.calls()).includes(key))
})

test('待删除的旧条目确认已经不存在：不再告警，恢复发送', async (t) => {
  const { h, w, repo } = await openChat(t, () => ({ content: '收到' }))
  await w.command('settings', { action: 'set-role', role: 'executor', value: codex })
  await w.close()
  lockSome(h)
  const again = h.launch()
  await again.ready()
  await again.command('settings', { action: 'unbind-key', profile: again.data.settings.profiles[0].id }, /读不到/)
  fs.writeFileSync(vaultFile(h), '{}')
  await again.command('settings', { action: 'read-keys' })
  assert.deepEqual(again.data.settings.lockedDelete, [])
  await newTask(again, repo)
  await again.command('preview', { item: 'implement' })
})

test('本机 CLI 也遵守停止发送：对话、实施、返工、复核都收不到内容，恢复后照常', async (t) => {
  const claude = fakeClaude(t, { FAKE_CLAUDE_REPLY: JSON.stringify({ findings: [{ id: 'F1', file: 'notes.txt', line: 1, severity: 'major', title: '缺少说明', detail: '补一行' }] }) })
  const h = harness(t, { env: { CORVIX_CLAUDE_PATH: claude.file } })
  const repo = makeRepo(t)
  const w = h.launch()
  await w.ready()
  const key = 'sk-idle-0123456789'
  await w.command('settings', { action: 'save-profile', profile: { name: '没在用的服务', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key })
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'cli', tool: 'claude', cliId: 'claude' } })
  await newTask(w, repo)
  await implement(w)
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status === 'done')
  const rework = { item: 'rework', review: w.task().reviews[0].id, findings: ['F1'] }
  // 重启前已经打开的预览也不能直接批准。
  await w.command('preview', rework)
  const task = w.task().id
  await w.close()
  const sent = () => [h.calls().filter((c) => c.prompt ?? c.input).length, claude.calls().length]
  const before = sent()
  assert.ok(before[0] > 0 && before[1] > 0)

  const { unlock } = lock(h)
  const again = h.launch()
  await again.ready()
  const blocked = /读不到，已停止发送/
  await again.command('select', { task, history: 0 })
  if (again.task().preview) await again.command('approve', {}, blocked)
  for (const x of [{ item: 'implement' }, rework, { item: 'review', files: ['notes.txt'] }]) await again.command('preview', x, blocked)
  await again.command('open-repo', { path: repo })
  await again.command('new', { item: 'chat', path: repo })
  assert.equal(again.data.chatTarget.ok, false)
  assert.match(again.data.chatTarget.reason, blocked)
  await again.command('chat-send', { text: '不该发出' }, blocked)
  assert.deepEqual(sent(), before)

  unlock()
  await again.command('settings', { action: 'read-keys' })
  assert.equal(again.data.chatTarget.ok, true)
  await again.command('select', { task, history: 0 })
  await implement(again, 'rework', rework)
  assert.ok(sent()[0] > before[0])
})

test('只有另一个服务的密钥读不到：远程检测一条请求也不发', async (t) => {
  const { h, w, save, mock, profile } = await openChat(t, () => ({ content: '收到' }))
  await save('另一个', 'other-m')
  const other = w.data.settings.profiles[1].id
  await w.close()
  const unlock = lockSome(h, (k) => k.includes(other))
  const again = h.launch()
  await again.ready()
  assert.deepEqual(again.data.settings.profiles.map((p) => !!p.keyLocked), [false, true])
  const n = mock.requests.length
  await again.command('settings', { action: 'check-profile', profile, confirm: true }, /“另一个”的密钥暂时.*读不到，已停止发送/)
  assert.equal(mock.requests.length, n)
  unlock()
  await again.command('settings', { action: 'read-keys' })
  await again.command('settings', { action: 'check-profile', profile, confirm: true })
  await until(() => again.data.settings.profiles[0].check?.stage !== '检测中')
  assert.ok(mock.requests.length > n)
})

test('运行中途锁上、还没刷新过设置：说读不到，不说没有绑定', async (t) => {
  const { h, w, repo } = await openChat(t, () => ({ content: '收到' }))
  await newTask(w, repo)
  const { unlock } = lock(h)
  await w.command('preview', { item: 'implement' }, /读不到，已停止发送/)
  assert.equal(w.data.settings.profiles[0].keyLocked, true)
  unlock()
  await w.command('settings', { action: 'read-keys' })
  await w.command('preview', { item: 'implement' })
})
