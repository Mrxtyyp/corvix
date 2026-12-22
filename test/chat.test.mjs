// 项目对话（A8a）：打开项目，多轮对话，改动仍走逐次批准、复核、返工和验收。模型服务都是回环模拟。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { decideOn, waitPending } from './helpers/agent.mjs'
import { call, idle, items, openChat, roles, say } from './helpers/chat.mjs'
import { chatReply, harness, makeRepo, newTask, until } from './helpers/harness.mjs'

const finding = (title) => chatReply(JSON.stringify({ findings: [{ id: 'F1', file: 'notes.txt', line: 1, severity: 'major', title, detail: '应为两行' }] }))
const toolNames = (b) => b.tools.map((t) => t.function.name)

test('完整流程：讨论两轮 → 允许改代码 → 批准补丁和命令 → 写条件 → 复核 → 返工 → 验收', async (t) => {
  let reviews = 0
  const { w, seen, repo } = await openChat(t, (b, n) => {
    // 复核请求没有工具。
    if (!b.tools) return { text: ++reviews === 1 ? finding('只有一行') : chatReply('{"findings":[]}') }
    const last = b.messages.at(-1)
    if (last.role === 'user' && last.content === '这个项目是做什么的？') return call('list_dir', { path: '.' })
    if (last.role === 'user' && last.content.startsWith('加一个')) return { content: '打算新建 notes.txt，可以吗？' }
    if (last.role === 'user' && last.content === '可以，动手吧') return call('propose_patch', { summary: '新建', files: [{ path: 'notes.txt', action: 'create', content: 'hello\n' }] })
    if (last.role === 'user' && last.content.includes('独立复核指出')) return call('propose_patch', { summary: '补一行', files: [{ path: 'notes.txt', action: 'modify', content: 'hello\nworld\n' }] })
    if (last.role === 'tool' && last.content.includes('written') && !last.content.includes('exit') && reviews === 0) return call('run_command', { cmd: '/bin/cat', args: ['notes.txt'], purpose: '看结果' })
    return { content: '好了 ' + n }
  })
  assert.equal(w.task().mode, 'chat')
  assert.equal(w.task().state, '对话中')
  await say(w, '这个项目是做什么的？')
  assert.equal(w.task().title, '这个项目是做什么的？')
  await say(w, '加一个备注文件')
  assert.deepEqual(items(w).filter((x) => x.kind !== 'note').map((x) => x.kind), ['user', 'assistant', 'tool', 'assistant', 'user', 'assistant'])
  assert.deepEqual(toolNames(seen[0]), ['list_dir', 'read_file', 'search'], '只读讨论不提供补丁和命令')
  assert.equal(roles(seen[2]), 'suatau', '第二轮带上完整历史')

  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '可以，动手吧' })
  await waitPending(w, 'patch')
  await decideOn(w, 'approve')
  await waitPending(w, 'command')
  await decideOn(w, 'approve')
  await idle(w)
  assert.equal(fs.readFileSync(path.join(w.task().repo.workspace, 'notes.txt'), 'utf8'), 'hello\n')
  assert.ok(!items(w, 'note').some((x) => /补丁|命令 /.test(x.text) && !/已允许改代码/.test(x.text)), '补丁和命令不在提示行里重复')
  assert.equal(w.task().state, '有改动')
  assert.equal(execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' }), '', '源仓库不变')

  // 没有验收条件：不能复核，也不能验收。
  await w.command('preview', { item: 'review', files: ['notes.txt'] }, /还没有验收条件/)
  await w.command('accept', {}, /验收条件/)
  await w.command('chat-conditions', { goal: '新建 notes.txt', conditions: ['文件有两行'] })
  assert.equal(w.task().state, '待复核')

  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile: w.data.settings.profiles[0].id } })
  const review = async () => {
    await w.command('preview', { item: 'review', files: ['notes.txt'] })
    await w.command('approve')
    await until(() => w.task().reviews.at(-1).status === 'done')
  }
  await review()
  await w.command('chat-send', { review: w.task().reviews[0].id, findings: [w.task().reviews[0].findings[0].id] })
  await waitPending(w, 'patch')
  await decideOn(w, 'approve')
  await idle(w)
  assert.equal(w.task().reviews[0].stale, true, '改动后旧复核过期')
  assert.match(items(w, 'user').at(-1).text, /只有一行[\s\S]*应为两行/)
  await review()
  await w.command('manual', { item: 'C1', verdict: 'pass', reference: 'cat', note: '确实有两行' })
  await w.command('accept')
  assert.equal(w.task().state, '已验收')
})

test('只读讨论：模型强行调用补丁或命令，也会被拒绝', async (t) => {
  const { w, seen } = await openChat(t, (b, n) =>
    n === 1 ? call('propose_patch', { summary: 'x', files: [{ path: 'x.txt', action: 'create', content: 'x' }] }) : n === 2 ? call('run_command', { cmd: '/usr/bin/touch', args: ['y.txt'], purpose: 'x' }) : { content: '那我先不动' },
  )
  await say(w, '直接改')
  assert.equal(seen.length, 3)
  for (const b of seen.slice(1)) assert.match(b.messages.at(-1).content, /只读讨论/)
  for (const f of ['x.txt', 'y.txt']) assert.ok(!fs.existsSync(path.join(w.task().repo.workspace, f)))
  assert.equal(w.task().changed, false)
})

test('授权：没同意不发请求；换了服务、模型或 Key 都要重新同意', async (t) => {
  const { w, seen, save, check, use, profile } = await openChat(t, () => ({ content: '好' }), { grant: false })
  await w.command('chat-send', { text: '你好' }, /还没有同意/)
  await w.command('chat-grant', { bind: 'x'.repeat(24) }, /接收方刚刚变了/)
  assert.equal(seen.length, 0)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '你好')
  assert.equal(seen.length, 1)
  // 换 Key
  await w.command('settings', { action: 'save-profile', profile: { id: profile, name: '模拟服务', baseUrl: w.data.settings.profiles[0].baseUrl, model: 'chat-m' }, key: 'sk-new-' + randomUUID() })
  await check(profile)
  await w.command('chat-send', { text: '再来' }, /还没有同意/)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '再来')
  // 换服务
  await save('另一个', 'other-m')
  const other = w.data.settings.profiles.find((p) => p.name === '另一个').id
  await use(other)
  assert.equal(w.data.chatTarget.ok, false, '没检测过工具调用')
  await w.command('chat-send', { text: '三' }, /远程检测/)
  await check(other)
  await w.command('chat-send', { text: '三' }, /还没有同意/)
  // 换成 Codex
  await w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'cli', tool: 'codex' } })
  await w.command('chat-send', { text: '四' }, /只支持模型服务/)
  assert.equal(seen.length, 2)
  assert.deepEqual(items(w, 'user').map((x) => x.text), ['你好', '再来'], '没发出去的消息不进历史')
})

test('重启后接着聊：历史完整；中断留下的工具调用补上“结果未知”', async (t) => {
  const { w, h, seen } = await openChat(t, (b, n) => {
    if (n === 1) return { content: '第一轮答复', reasoning_content: '想一想' }
    if (n === 2) return call('propose_patch', { summary: 'x', files: [{ path: 'x.txt', action: 'create', content: 'x' }] })
    return { content: '接上了' }
  })
  await say(w, '第一问')
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '第二问' })
  await waitPending(w, 'patch')
  const pid = w.task().op.pid
  await w.close()
  await until(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  })
  const w2 = h.launch()
  await w2.ready()
  await w2.command('select', { task: w.task().id, history: 0 })
  if (w2.task().op) await w2.command('verify')
  await idle(w2)
  assert.equal(w2.data.chat.retry, true)
  await say(w2, undefined, { retry: true })
  const b = seen.at(-1)
  assert.equal(roles(b), 'suauat')
  assert.equal(b.messages[2].reasoning_content, '想一想', '思考内容原样带回')
  assert.match(b.messages.at(-1).content, /运行中断/)
  assert.equal(items(w2, 'assistant').at(-1).text, '接上了')
  assert.equal(w2.data.chat.retry, false)
  await w2.command('chat-send', { retry: true }, /没有可以重试/)
})

test('运行中插话：下一次请求前加进对话；没用上的退回给用户；可以停止', async (t) => {
  let release
  let gate = new Promise((r) => (release = r))
  const { w, seen } = await openChat(t, async (b, n) => {
    if (n === 1) {
      await gate
      return { content: '先说第一点' }
    }
    if (n === 2) return { content: '收到补充' }
    await new Promise(() => {})
  })
  await w.command('chat-send', { text: '分析一下' })
  await until(() => seen.length === 1)
  await w.command('chat-send', { text: '补充：只看 src' })
  assert.equal(w.task().op.queued.length, 1)
  release()
  await idle(w)
  assert.equal(roles(seen[1]), 'suau')
  assert.equal(seen[1].messages.at(-1).content, '补充：只看 src')
  assert.deepEqual(items(w).filter((x) => x.kind !== 'note').map((x) => x.kind), ['user', 'assistant', 'user', 'assistant'])
  await w.command('chat-send', { text: '再来一轮' })
  await until(() => seen.length === 3)
  await w.command('chat-send', { text: '这句来不及了' })
  await w.command('stop')
  await idle(w)
  assert.equal(w.task().chat.unsent, '这句来不及了')
  assert.equal(items(w, 'user').length, 3)
  assert.match(items(w, 'note').at(-1).text, /已停止/)
})

test('服务报错：原因显示在对话里，可以重试；半截和不合法的工具调用不会毒化后续请求', async (t) => {
  const { w, seen } = await openChat(t, (b, n) => {
    if (n === 1) return { status: 500, text: '{"error":"busy"}' }
    if (n === 2) return { text: JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '写到一半', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }] }, finish_reason: 'length' }] }) }
    if (n === 3) return { content: null, tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{"path": oops' } }] }
    return { content: '好了' }
  })
  await say(w, '看看')
  assert.match(items(w, 'note').map((x) => x.text).join('|'), /HTTP 500/)
  await say(w, undefined, { retry: true })
  assert.match(items(w, 'note').map((x) => x.text).join('|'), /长度上限/)
  await say(w, '继续')
  const b = seen.at(-1)
  assert.equal(roles(b), 'suauat')
  for (const m of b.messages) for (const c of m.tool_calls ?? []) JSON.parse(c.function.arguments)
  assert.match(b.messages.at(-1).content, /不是合法的 JSON/)
})

test('密钥：消息里带已保存的密钥就拒绝；事后才保存的密钥，也不会随历史发出或显示', async (t) => {
  const plain = 'sk-later-' + randomUUID()
  const { w, seen, key, save, h } = await openChat(t, (b, n) => (n === 1 ? { content: '看到 ' + plain, reasoning_content: '想到 ' + plain } : { content: '好' }))
  await w.command('chat-send', { text: '用 ' + key }, /已保存的密钥/)
  await say(w, '我的配置是 ' + plain)
  assert.ok(JSON.stringify(w.data.chat).includes(plain), '保存之前只是普通文字')
  await save('后加的', 'm2', plain)
  assert.ok(!JSON.stringify(w.data).includes(plain), '保存之后界面不再显示')
  await say(w, '继续')
  assert.equal(seen.length, 2)
  assert.ok(!JSON.stringify(seen[1]).includes(plain))
  assert.ok(!fs.readFileSync(path.join(h.root, 'audit.ndjson'), 'utf8').includes(plain))
})

test('长对话：先省略较早的工具结果，再把较早的对话整理成摘要；重启后从摘要接着聊', async (t) => {
  const repo = makeRepo(t)
  fs.writeFileSync(path.join(repo, 'big.txt'), '0123456789\n'.repeat(600))
  execFileSync('git', ['-C', repo, 'add', '.'])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'big'])
  const { w, seen } = await openChat(
    t,
    (b) => {
      if (!b.tools) return { content: '摘要：用户在看 big.txt' }
      const last = b.messages.at(-1)
      const reads = b.messages.slice(b.messages.findLastIndex((m) => m.role === 'user')).filter((m) => m.role === 'tool').length
      if (last.content?.startsWith?.('读') || (last.role === 'tool' && reads < 8)) return call('read_file', { path: 'big.txt' })
      return { content: '看完了' + '字'.repeat(last.content?.startsWith?.('长') ? 9000 : 1) }
    },
    { repo, env: { CORVIX_AGENT_LIMITS: JSON.stringify({ context: 16000 }) } },
  )
  await say(w, '读八遍')
  const omitted = seen.at(-1).messages.filter((m) => m.role === 'tool' && m.content.includes('"omitted":true')).length
  assert.ok(omitted >= 1 && omitted <= 2, '只省略较早的：' + omitted)
  assert.ok(!seen.at(-1).messages.at(-1).content.includes('omitted'))
  for (const x of ['长一', '长二', '长三']) await say(w, x)
  const sum = seen.filter((b) => !b.tools)
  assert.ok(sum.length >= 1, '整理过摘要')
  assert.equal(items(w, 'summary').at(-1).text, '摘要：用户在看 big.txt')
  await say(w, '还在吗')
  const b = seen.at(-1)
  assert.match(b.messages[1].content, /之前对话的摘要/)
  assert.ok(!JSON.stringify(b).includes('读八遍'))
  assert.equal(items(w, 'user')[0].text, '读八遍', '原文仍在本机')
})

test('打开有未提交改动的仓库：要确认后才能开始；普通任务仍然拒绝', async (t) => {
  const repo = makeRepo(t)
  fs.writeFileSync(path.join(repo, 'wip.txt'), 'wip')
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo }, /未提交改动/)
  await w.command('new', { item: 'chat', path: repo, withoutChanges: true })
  assert.match(items(w, 'note')[0].text, /1 处未提交改动，不在这个对话里/)
  assert.ok(!fs.existsSync(path.join(w.task().repo.workspace, 'wip.txt')))
  await w.command('new', { item: 'repo', path: repo, withoutChanges: true, title: 'x', goal: 'x', conditions: ['x'] }, /未提交改动/)
})

test('普通任务不接受对话命令；对话不接受单次实施', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await w.command('chat-send', { text: 'x' }, /不是项目对话/)
  assert.equal(w.data.chat, null)
  const c = await openChat(t, () => ({ content: '好' }))
  await c.w.command('preview', { item: 'implement' }, /直接发消息/)
})
