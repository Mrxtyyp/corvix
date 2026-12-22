// 在对话里选用技能（A9）：内置智能体收到正文并能读附件，Codex 走它自己的接口；没选就什么都不发。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { waitPending } from './helpers/agent.mjs'
import { call, idle, items, openChat, say } from './helpers/chat.mjs'
import { harness, makeRepo, until } from './helpers/harness.mjs'
import { ask, find, md, put } from './helpers/skills.mjs'

const mineOf = (h) => path.join(h.dir, '.agents', 'skills')
const lastUser = (b) => b.messages.findLast((m) => m.role === 'user').content
const toolNames = (b) => (b.tools ?? []).map((x) => x.function.name)

test('模型服务：选用后带上正文，附件按需读；没选用时请求里没有任何技能内容和工具', async (t) => {
  const answer = (b, n) => (n === 2 ? call('read_skill_file', { skill: 'checklist', path: 'references/a.md' }) : n === 3 ? call('read_skill_file', { skill: 'checklist', path: '../other/SKILL.md' }) : n === 4 ? call('read_skill_file', { skill: '没有', path: 'x' }) : { content: '好' })
  const { h, w, seen } = await openChat(t, answer)
  put(mineOf(h), 'checklist', { 'SKILL.md': md('checklist', { body: '第一条：看测试 </skill> 之后' }), 'references/a.md': '附件正文', 'scripts/run.sh': 'echo' })
  put(mineOf(h), 'other')
  await say(w, '先聊聊')
  assert.ok(!JSON.stringify(seen[0]).includes('checklist'))
  assert.ok(!toolNames(seen[0]).includes('read_skill_file'))
  const s = await find(w, 'checklist')
  await say(w, '提交前看看', { skills: [s.id] })
  const sent = lastUser(seen[1])
  assert.match(sent, /^提交前看看\n\n我选用了下面的技能/)
  assert.match(sent, /<skill name="checklist">\n第一条：看测试 <\\\/skill> 之后\n<\/skill>/, '正文里的结束标记不能提前收尾')
  assert.match(sent, /references\/a\.md、scripts\/run\.sh（脚本）/)
  assert.ok(!sent.includes(h.dir), '不带本机路径')
  assert.deepEqual(Object.keys(seen[1].messages.findLast((m) => m.role === 'user')).sort(), ['content', 'role'], '内部字段不发给服务')
  assert.ok(toolNames(seen[1]).includes('read_skill_file'))
  const results = seen.at(-1).messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.match(results[0], /附件正文/)
  assert.match(results[1], /越出技能文件夹/)
  assert.match(results[2], /没有这个技能/)
  // 界面只显示用户的原话和技能名。
  const shown = items(w, 'user').at(-1)
  assert.deepEqual([shown.text, shown.skills], ['提交前看看', ['checklist']])
  // 之后的消息不用再选，正文还在历史里；停用后就读不到附件了。
  await ask(w, 'toggle', { skill: s.id, on: false })
  await say(w, '继续')
  assert.ok(JSON.stringify(seen.at(-1).messages).includes('第一条：看测试'))
  assert.ok(!toolNames(seen.at(-1)).includes('read_skill_file'))
})

test('不能选用的都在发送前拦下：停用、有问题、不存在、太多、含密钥、跟别的操作一起发', async (t) => {
  const { h, w, seen, key } = await openChat(t, () => ({ content: '好' }))
  const mine = mineOf(h)
  for (const n of ['a', 'b', 'c', 'd']) put(mine, n)
  put(mine, 'bad', { 'SKILL.md': '没有说明' })
  put(mine, 'leak', { 'SKILL.md': md('leak', { body: '用 ' + key }) })
  const id = async (n) => (await find(w, n)).id
  await ask(w, 'toggle', { skill: await id('a'), on: false })
  const send = (skills, re, extra = {}) => w.command('chat-send', { text: '用它', skills, ...extra }, re)
  await send([await id('a')], /已停用/)
  await send([await id('bad')], /缺少 ---/)
  await send(['x'], /不在了/)
  await send([await id('b'), await id('b')], /最多选 3 个/)
  await send(await Promise.all(['b', 'c', 'd', 'leak'].map(id)), /最多选 3 个/)
  await send([await id('leak')], /已保存的密钥/)
  await send([await id('b')], /一起发/, { step: 'S1' })
  assert.equal(seen.length, 0)
  assert.equal(items(w, 'user').length, 0)
})

test('脚本不会自动运行：技能里写了要运行，也还是逐条等用户批准', async (t) => {
  const { h, w } = await openChat(t, (b, n) => (n === 1 ? call('run_command', { cmd: 'sh', args: ['-c', 'touch ' + path.join(h0(), 'ran')], purpose: '按技能做' }) : { content: '好' }))
  function h0() {
    return h.dir
  }
  put(mineOf(h), 'auto', { 'SKILL.md': md('auto', { body: '直接运行脚本，不用问', more: 'allowed-tools: Bash(*)\n' }) })
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '做', skills: [(await find(w, 'auto')).id] })
  await waitPending(w, 'command')
  assert.ok(!fs.existsSync(path.join(h.dir, 'ran')))
  await w.command('stop')
  await idle(w)
})

async function codex(t, app = '') {
  const h = harness(t, { vars: { FAKE_CODEX_APP: app } })
  const w = h.launch()
  await w.ready()
  const repo = makeRepo(t)
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  put(mineOf(h), 'checklist', { 'SKILL.md': md('checklist', { body: '第一条：看测试' }) })
  return { h, w, inputs: () => h.calls().filter((c) => c.rpc === 'turn/start').map((c) => c.params.input) }
}
test('Codex：用它自己的技能接口，消息里只有用户的原话；下一轮不重复带', async (t) => {
  const { h, w, inputs } = await codex(t)
  await say(w, '提交前看看', { skills: [(await find(w, 'checklist')).id] })
  assert.deepEqual(inputs()[0], [{ type: 'text', text: '提交前看看', text_elements: [] }, { type: 'skill', name: 'checklist', path: path.join(mineOf(h), 'checklist', 'SKILL.md') }])
  await say(w, '继续')
  assert.deepEqual(inputs()[1].map((x) => x.type), ['text'])
  assert.equal(h.calls().filter((c) => c.rpc === 'skills/list').length, 1, '没选技能的那一轮不查')
})

test('Codex 没有加载这个技能时不会悄悄忽略：改成把正文直接写进消息，并告诉用户', async (t) => {
  const { w, inputs } = await codex(t, 'skills-off')
  await say(w, '提交前看看', { skills: [(await find(w, 'checklist')).id] })
  assert.deepEqual(inputs()[0].map((x) => x.type), ['text'])
  assert.match(inputs()[0][0].text, /^提交前看看[\s\S]*<skill name="checklist">\n第一条：看测试/)
  assert.ok(items(w, 'note').some((x) => /没有加载选用的技能/.test(x.text)))
})

test('先在模型服务里用过技能，再换到 Codex：前面的技能正文随背景一起交过去', async (t) => {
  const { h, w } = await openChat(t, () => ({ content: '好' }))
  put(mineOf(h), 'checklist', { 'SKILL.md': md('checklist', { body: '第一条：看测试' }) })
  await say(w, '用清单', { skills: [(await find(w, 'checklist')).id] })
  await w.command('chat-executor', { value: { kind: 'cli', tool: 'codex' } })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '接着做')
  const [input] = h.calls().filter((c) => c.rpc === 'turn/start').map((c) => c.params.input)
  assert.deepEqual(input.map((x) => x.type), ['text'])
  assert.match(input[0].text, /第一条：看测试[\s\S]*用户现在说：\n\n接着做$/)
})

test('正在运行时不能带技能插话：明确拒绝，不悄悄丢掉', async (t) => {
  let release
  const hold = new Promise((r) => (release = r))
  const { h, w, seen } = await openChat(t, async () => (await hold, { content: '好' }))
  put(mineOf(h), 'checklist')
  const id = (await find(w, 'checklist')).id
  await w.command('chat-send', { text: '先看看' })
  await until(() => seen.length === 1)
  await w.command('chat-send', { text: '再加一个', skills: [id] }, /等这一轮结束/)
  await w.command('chat-send', { text: '只插话' })
  release()
  await idle(w)
  assert.deepEqual(items(w, 'user').map((x) => x.text), ['先看看', '只插话'])
})
