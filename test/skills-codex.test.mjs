// 在 Codex 对话里选用技能（A9）：只让它读核对过的副本；停用、改过、没加载、中途断开时各该怎么做。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { idle, items, say } from './helpers/chat.mjs'
import { harness, makeRepo, until } from './helpers/harness.mjs'
import { ask, find, md, put } from './helpers/skills.mjs'

const mineOf = (h) => path.join(h.dir, '.agents', 'skills')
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
  const [text, skill] = inputs()[0]
  assert.deepEqual([text, skill.type, skill.name], [{ type: 'text', text: '提交前看看', text_elements: [] }, 'skill', 'checklist'])
  assert.ok(skill.path.startsWith(path.join(fs.realpathSync(h.root), 'skill-copies') + path.sep), '给的是核对过的副本，不是原来的文件夹')
  assert.deepEqual(h.calls().find((c) => c.loaded).loaded, [{ 'SKILL.md': md('checklist', { body: '第一条：看测试' }) }])
  assert.deepEqual(fs.readdirSync(path.join(h.root, 'skill-copies')), [], '这一轮结束就清掉')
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

test('Codex：没存进会话就断了，停用后重试不会再附上；重新启用再重试才带', async (t) => {
  const { h, w, inputs } = await codex(t)
  const mode = (m) => fs.writeFileSync(path.join(h.dir, 'app-mode'), m)
  await say(w, '先聊聊')
  mode('crash')
  const s = await find(w, 'checklist')
  await say(w, '提交前看看', { skills: [s.id] })
  assert.equal(inputs().length, 2)
  mode('')
  await ask(w, 'toggle', { skill: s.id, on: false })
  await w.command('chat-send', { retry: true })
  await idle(w)
  assert.equal(inputs().length, 2, '重试没有发出消息')
  assert.ok(items(w, 'note').some((x) => x.tone === 'error' && /checklist 已停用或内容变了，没有发送消息/.test(x.text)), '在对话里说明原因')
  await ask(w, 'toggle', { skill: s.id, on: true })
  await w.command('chat-send', { retry: true })
  await idle(w)
  assert.deepEqual(inputs()[2].map((x) => x.type), ['text', 'skill'])
  assert.doesNotMatch(inputs()[2][0].text, /第一条：看测试/)
})

test('Codex：附件变了也算变；直接写新消息时只带用户的原话', async (t) => {
  const { h, w, inputs } = await codex(t)
  const mode = (m) => fs.writeFileSync(path.join(h.dir, 'app-mode'), m)
  mode('crash')
  await say(w, '提交前看看', { skills: [(await find(w, 'checklist')).id] })
  mode('')
  fs.writeFileSync(path.join(mineOf(h), 'checklist/extra.md'), '新加的')
  await w.command('chat-send', { retry: true })
  await idle(w)
  assert.equal(inputs().length, 1)
  await say(w, '那就直接看')
  assert.deepEqual(inputs()[1].map((x) => x.type), ['text'])
  assert.match(inputs()[1][0].text, /提交前看看[\s\S]*那就直接看/)
  assert.doesNotMatch(inputs()[1][0].text, /第一条：看测试/)
})

test('Codex：已经存进会话的消息，重试只是继续，不重复附加，停用了也不受影响', async (t) => {
  const { h, w, inputs } = await codex(t)
  const mode = (m) => fs.writeFileSync(path.join(h.dir, 'app-mode'), m)
  mode('crash-saved')
  const s = await find(w, 'checklist')
  await say(w, '提交前看看', { skills: [s.id] })
  mode('')
  await ask(w, 'toggle', { skill: s.id, on: false })
  await w.command('chat-send', { retry: true })
  await idle(w)
  assert.equal(inputs().length, 2)
  assert.deepEqual(inputs()[1].map((x) => x.type), ['text'])
  assert.doesNotMatch(inputs()[1][0].text, /提交前看看|第一条/)
})

test('Codex 没加载技能时改发正文：不带本机路径和内部字段，附件用不了会说明', async (t) => {
  const { h, w, inputs } = await codex(t)
  put(mineOf(h), 'plain', { 'SKILL.md': md('plain', { body: '没有附件' }) })
  put(mineOf(h), 'files', { 'SKILL.md': md('files', { body: '有附件' }), 'refs/a.md': '附件正文' })
  const mode = (m) => fs.writeFileSync(path.join(h.dir, 'app-mode'), m)
  const send = async (m, names) => {
    mode(m)
    await say(w, '用 ' + names.join('、'), { skills: await Promise.all(names.map(async (n) => (await find(w, n)).id)) })
    const input = inputs().at(-1)
    assert.deepEqual(input.map((x) => x.type), ['text'], m)
    for (const no of [h.dir, fs.realpathSync(h.dir), w.task().repo.workspace, 'skill-copies', '.agents', '"hash"']) assert.ok(!input[0].text.includes(no), m + ' ' + no)
    return [input[0].text, items(w, 'note').at(-1)?.text ?? '']
  }
  const [one, said] = await send('skills-off', ['plain'])
  assert.equal(one.split('没有附件').length, 2, '正文只出现一次')
  assert.doesNotMatch(one, /附带的文件/)
  assert.ok(items(w, 'note').some((x) => /已把正文直接发给它$/.test(x.text)), said)
  const [two] = await send('no-roots', ['files'])
  assert.match(two, /技能附带的文件这次没有提供/)
  assert.ok(!two.includes('附件正文'))
  assert.ok(items(w, 'note').some((x) => /files 附带的文件这次用不了/.test(x.text)))
  // 选了两个，有一个没加载：两个都改发正文，不会漏掉哪个。
  const [both] = await send('skills-miss:plain', ['plain', 'files'])
  assert.match(both, /没有附件[\s\S]*有附件/)
})

test('Codex 读到的就是确认过的那一份：开始时原文件刚好被改写也不影响', async (t) => {
  const { h, w } = await codex(t, 'swap-skill')
  put(mineOf(h), 'checklist', { 'refs.md': '附件 A 版' })
  await say(w, '提交前看看', { skills: [(await find(w, 'checklist')).id] })
  assert.match(fs.readFileSync(path.join(mineOf(h), 'checklist/SKILL.md'), 'utf8'), /没确认过的内容/)
  const [loaded] = h.calls().find((c) => c.loaded).loaded
  assert.doesNotMatch(loaded['SKILL.md'], /没确认过的内容/)
  assert.equal(loaded['refs.md'], '附件 A 版')
})

test('Codex 运行中停用技能，给它的副本立刻删掉；换成别的技能不受影响', async (t) => {
  const { h, w } = await codex(t)
  put(mineOf(h), 'other', { 'SKILL.md': md('other') })
  const [a, b] = [await find(w, 'checklist'), await find(w, 'other')]
  const dir = () => path.join(h.root, 'skill-copies', w.task().id)
  await w.command('chat-send', { text: '慢', skills: [a.id, b.id] })
  await until(() => h.calls().some((c) => c.loaded))
  assert.equal(fs.readdirSync(dir()).length, 2)
  await ask(w, 'toggle', { skill: a.id, on: false })
  const left = fs.readdirSync(dir())
  assert.equal(left.length, 1)
  assert.match(fs.readFileSync(path.join(dir(), left[0], 'SKILL.md'), 'utf8'), /name: other/)
  await w.command('stop')
  await idle(w)
  await until(() => !fs.existsSync(dir()))
})
