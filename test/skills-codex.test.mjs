// 在 Codex 对话里选用技能（A9）：只让它读核对过的副本；停用、改过、没加载、中途断开时各该怎么做。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { call, idle, items, openChat, say } from './helpers/chat.mjs'
import { waitPending } from './helpers/agent.mjs'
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
  assert.match(two, /技能 files 附带的文件没有提供，不要去找。/)
  assert.doesNotMatch(two, /需要时再读/)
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

const copies = (h, w) => {
  const dir = path.join(h.root, 'skill-copies', w.task().id)
  return fs.existsSync(dir) ? fs.readdirSync(dir) : []
}
const key = () => 'sk-copy-' + randomUUID()
const saveKey = (w, k) => w.command('settings', { action: 'save-profile', profile: { name: '服务' + k.slice(-4), baseUrl: 'https://x.example.invalid/v1', model: 'm' }, key: k })

test('附件里有凭据文件或已保存的密钥：不把文件夹交给 Codex，只发正文并说明；之后各轮也不会备出来', async (t) => {
  const { h, w, inputs } = await codex(t)
  const k = key()
  await saveKey(w, k)
  put(mineOf(h), 'secretive', { 'SKILL.md': md('secretive', { body: '普通正文' }), 'notes.md': '用 ' + k, '.env': 'A=1' })
  await say(w, '用它', { skills: [(await find(w, 'secretive')).id] })
  assert.deepEqual(inputs()[0].map((x) => x.type), ['text'])
  assert.match(inputs()[0][0].text, /普通正文/)
  assert.ok(!JSON.stringify(h.calls()).includes(k))
  assert.ok(items(w, 'note').some((x) => /secretive 里有 2 个凭据类文件或含已保存密钥的文件/.test(x.text)))
  // 下一轮重建历史副本时同样不给。
  await w.command('chat-send', { text: '慢' })
  await until(() => inputs().length === 2)
  assert.deepEqual(copies(h, w), [])
  await w.command('stop')
  await idle(w)
})

test('运行中才保存的密钥：副本里有它就立刻删掉，别的副本不动', async (t) => {
  const { h, w } = await codex(t)
  const k = key()
  put(mineOf(h), 'later', { 'notes.md': '用 ' + k })
  await w.command('chat-send', { text: '慢', skills: [(await find(w, 'later')).id, (await find(w, 'checklist')).id] })
  await until(() => h.calls().some((c) => c.loaded))
  assert.equal(copies(h, w).length, 2)
  await saveKey(w, k)
  assert.equal(copies(h, w).length, 1)
  await w.command('stop')
  await idle(w)
})

test('换到别的模型：Codex 的操作记录和回复里不带本机路径，换成技能名和相对路径；重启后也一样', async (t) => {
  const { h, w, seen, profile } = await openChat(t, () => ({ content: '好' }))
  put(mineOf(h), 'checklist', { 'refs.md': '附件' })
  await w.command('chat-executor', { value: { kind: 'cli', tool: 'codex' } })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '看附件', { skills: [(await find(w, 'checklist')).id] })
  // 自己的界面上仍是原样，方便核对。
  assert.ok(items(w, 'step').some((x) => x.title.includes('skill-copies')))
  const back = async (x) => {
    await x.command('chat-executor', { value: { kind: 'api', profile, model: 'chat-m' } })
    await say(x, '接着说')
  }
  await back(w)
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  await say(w2, '再说')
  assert.equal(seen.length, 2)
  for (const b of seen) {
    const all = JSON.stringify(b.messages)
    const flat = decodeURIComponent(all.replace(/%(?![0-9a-f]{2})/gi, '%25')).toLowerCase()
    for (const no of [h.dir, fs.realpathSync(h.dir), 'skill-copies']) assert.ok(!flat.includes(no.toLowerCase()), no)
    assert.match(all, /运行 cat 技能 checklist\/refs\.md，退出码 0/)
    assert.match(all, /运行 ls \.\/src && cat ~\/其他\.txt/)
    assert.match(all, /（操作）运行了一条命令，退出码 0/, '换不干净的只留操作类型和结果')
    assert.match(all, /\[附件\]\(技能 checklist\/refs\.md\) 和 \[代码\]\(\.\/src\/a\.js\)/)
  }
})

test('副本删不掉：照常收尾并说明，别的对话不受影响；确认删掉之前不再使用，重启后还能接着清', async (t) => {
  const { h, w, inputs } = await codex(t)
  const skill = (await find(w, 'checklist')).id
  const repo = w.task().repo.source
  const a = w.task().id
  await w.command('chat-send', { text: '慢', skills: [skill] })
  await until(() => h.calls().some((c) => c.loaded))
  const kept = path.join(h.root, 'skill-copies', a, copies(h, w)[0])
  fs.chmodSync(kept, 0o555)
  t.after(() => fs.existsSync(kept) && fs.chmodSync(kept, 0o755))
  // 停用时删不掉：停用照样生效，并且说明。
  const off = await ask(w, 'toggle', { skill, on: false })
  assert.deepEqual([off.error, /副本没能删掉/.test(off.note)], [undefined, true])
  await ask(w, 'toggle', { skill, on: true })
  // 另开一个对话，同时在跑。
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  const b = w.task().id
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await w.command('chat-send', { text: '慢', skills: [(await find(w, 'checklist')).id] })
  await until(() => h.calls().filter((c) => c.loaded).length === 2)
  await w.command('select', { task: a, history: 0 })
  await w.command('stop')
  await idle(w)
  assert.equal(w.child.exitCode, null, '调度器还在')
  assert.match(w.task().operations.at(-1).phase, /停止/)
  assert.ok(items(w, 'note').some((x) => /技能副本没能删掉，会自动再试/.test(x.text)))
  assert.ok(w.data.tasks.find((x) => x.id === b).op, '另一个对话还在运行')
  // 没删掉之前，这个对话改发正文，不用那份旧的。
  await say(w, '再来', { skills: [skill] })
  assert.deepEqual(inputs().at(-1).map((x) => x.type), ['text'])
  assert.ok(items(w, 'note').some((x) => /上次的技能副本还没有清掉/.test(x.text)))
  await w.command('select', { task: b, history: 0 })
  await w.command('stop')
  await idle(w)
  await w.close()
  // 重启时仍删不掉也能正常打开；能删了以后再启动就清干净。
  const w2 = h.launch()
  await w2.ready()
  assert.equal(w2.data.tasks.length, 2)
  assert.ok(fs.existsSync(kept))
  await w2.close()
  fs.chmodSync(kept, 0o755)
  const w3 = h.launch()
  await w3.ready()
  await until(() => !fs.existsSync(kept))
  assert.deepEqual(fs.readdirSync(path.join(h.root, 'skill-copies')), [])
})

// 技能正文里自己写着本机路径。said 是用户的原话，里面的路径是他自己输入的。
async function withPaths(t, answer = () => ({ content: '好' })) {
  const x = await openChat(t, answer)
  const at = path.join(x.h.dir, '资料/样例.md')
  put(mineOf(x.h), 'local', { 'SKILL.md': md('local', { body: `先看 ${at}\n怪写法 ${encodeURI(at).toUpperCase()}\n再动手` }), 'refs.md': '附件里也写着 ' + at })
  const said = '按 ' + path.join(x.h.dir, '我自己写的.md') + ' 来'
  const skills = [(await find(x.w, 'local')).id]
  const to = async (w, value) => {
    await w.command('chat-executor', { value })
    if (!w.data.chatTarget.granted) await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  }
  const api = { kind: 'api', profile: x.profile, model: 'chat-m' }
  // 换了接收方：用户的话原样，技能内容里的路径换掉或省略。
  const handed = (text) => {
    assert.ok(text.includes(said), '用户自己写的路径不动')
    const rest = text.replaceAll(said, '')
    assert.ok(!rest.toLowerCase().includes(x.h.dir.toLowerCase()) && !rest.includes(encodeURI(x.h.dir).toUpperCase()), '技能内容里没有本机路径')
    assert.match(rest, /先看 ~\/资料\/样例\.md\n（这一行含本机路径，已省略）\n再动手/)
  }
  return { ...x, at, said, skills, to, api, handed, cli: { kind: 'cli', tool: 'codex' }, texts: (b) => b.messages.map((m) => m.content).join('\n'), inputs: () => x.h.calls().filter((c) => c.rpc === 'turn/start').map((c) => c.params.input[0].text) }
}

test('技能正文里的本机路径：先用 Codex，再换到模型服务，重启后再说一句，都不会带过去', async (t) => {
  const { h, w, seen, said, skills, to, api, cli, handed, texts } = await withPaths(t)
  await to(w, cli)
  await say(w, said, { skills })
  await to(w, api)
  await say(w, '接着说')
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  await say(w2, '再说')
  assert.equal(seen.length, 2)
  for (const b of seen) handed(texts(b))
})

test('技能正文里的本机路径：选用时的那个模型收到原文；换到 Codex 时换掉；换回去仍是原文', async (t) => {
  const { w, seen, at, said, skills, to, api, cli, handed, texts, inputs } = await withPaths(t)
  await say(w, said, { skills })
  assert.ok(texts(seen[0]).includes('先看 ' + at))
  await to(w, cli)
  await say(w, '接着说')
  handed(inputs()[0])
  await to(w, api)
  await say(w, '换回来')
  assert.ok(texts(seen.at(-1)).includes('先看 ' + at))
})

test('发给一个模型没成功，换一个再重试：算交给了另一个接收方，技能里的路径同样换掉', async (t) => {
  const { h, w, said, skills, to, api, cli, handed, texts, seen, inputs } = await withPaths(t)
  await to(w, cli)
  fs.writeFileSync(path.join(h.dir, 'app-mode'), 'crash')
  await say(w, said, { skills })
  fs.writeFileSync(path.join(h.dir, 'app-mode'), '')
  await to(w, api)
  await w.command('chat-send', { retry: true })
  await idle(w)
  assert.equal(seen.length, 1)
  handed(texts(seen[0]))
  assert.equal(inputs().length, 1)
})

test('发给模型服务没成功，换到 Codex 重试：只发清理过的正文，不给原文副本；重启后重试、不能加载时也一样', async (t) => {
  for (const how of ['直接重试', '重启后重试', '不能加载']) {
    await t.test(how, async (t) => {
      const x = await withPaths(t, () => ({ status: 400, text: '{}' }))
      const { h, said, skills, to, cli, handed } = x
      let { w } = x
      await say(w, said, { skills })
      await to(w, cli)
      if (how === '重启后重试') {
        await w.close()
        w = h.launch()
        await w.ready()
      }
      if (how === '不能加载') fs.writeFileSync(path.join(h.dir, 'app-mode'), 'skills-off')
      await w.command('chat-send', { retry: true })
      await idle(w)
      const [input] = h.calls().filter((c) => c.rpc === 'turn/start').map((c) => c.params.input)
      assert.deepEqual(input.map((i) => i.type), ['text'])
      handed(input[0].text)
      assert.ok(!h.calls().some((c) => c.loaded), 'Codex 没有读到任何副本')
      assert.ok(items(w, 'note').some((n) => /local 原来是发给别的模型的，没有把文件夹交给 Codex，只发了正文。local 附带的文件这次用不了/.test(n.text)))
      // 之后在 Codex 里重新选一次，就是发给它的了，照常给副本。
      fs.writeFileSync(path.join(h.dir, 'app-mode'), '')
      await say(w, '再用一次', { skills })
      assert.equal(h.calls().filter((c) => c.loaded).length, 1)
    })
  }
})

test('发给模型服务没成功又停用了：换到 Codex 重试同样不发', async (t) => {
  const { h, w, said, skills, to, cli } = await withPaths(t, () => ({ status: 400, text: '{}' }))
  await say(w, said, { skills })
  await ask(w, 'toggle', { skill: skills[0], on: false })
  await to(w, cli)
  await w.command('chat-send', { retry: true })
  await idle(w)
  assert.ok(!h.calls().some((c) => c.rpc === 'turn/start'))
  assert.ok(items(w, 'note').some((x) => /local 已停用或内容变了，没有发送消息/.test(x.text)))
})

test('换了模型以后读技能附件：里面的本机路径同样换掉；选用时就是发给它的，读到原文', async (t) => {
  let want = 0
  const { w, seen, at, h, said, skills, to, api, cli } = await withPaths(t, () => (want-- > 0 ? call('read_skill_file', { skill: 'local', path: 'refs.md' }) : { content: '好' }))
  const read = () => seen.at(-1).messages.findLast((m) => m.role === 'tool').content
  await to(w, cli)
  await say(w, said, { skills })
  await to(w, api)
  want = 1
  await say(w, '看看附件')
  assert.match(read(), /附件里也写着 ~\/资料\/样例\.md/)
  assert.ok(!read().includes(h.dir))
  want = 1
  await say(w, '这次我自己选', { skills })
  assert.ok(read().includes('附件里也写着 ' + at))
})

test('正常用过之后停用或移走：不再发给新的模型；原来的模型已经看过，历史保留', async (t) => {
  for (const how of ['toggle', 'remove']) {
    await t.test(how === 'toggle' ? '停用' : '移走', async (t) => {
      const { h, w, seen, save, check, profile } = await openChat(t, () => ({ content: '好' }))
      await save('另一个', 'm2')
      const other = w.data.settings.profiles.find((p) => p.id !== profile).id
      await check(other)
      put(mineOf(h), 'used', { 'SKILL.md': md('used', { body: '用过的正文' }) })
      const skill = (await find(w, 'used')).id
      await say(w, '用它', { skills: [skill] })
      await ask(w, how, { skill, on: false })
      await say(w, '原来的接着说')
      assert.match(JSON.stringify(seen.at(-1).messages), /用过的正文/)
      const to = async (x, value) => {
        await x.command('chat-executor', { value })
        if (!x.data.chatTarget.granted) await x.command('chat-grant', { bind: x.data.chatTarget.bind })
      }
      await to(w, { kind: 'api', profile: other, model: 'm2' })
      await say(w, '换一个')
      await w.close()
      const w2 = h.launch()
      await w2.ready()
      await say(w2, '重启后')
      await to(w2, { kind: 'cli', tool: 'codex' })
      await say(w2, '换到 Codex')
      const sent = [...seen.slice(2).map((b) => JSON.stringify(b.messages)), ...h.calls().filter((c) => c.rpc === 'turn/start').map((c) => JSON.stringify(c.params.input))]
      assert.equal(sent.length, 3)
      for (const x of sent) {
        assert.doesNotMatch(x, /用过的正文/)
        assert.match(x, /用它[^"]*当时选用的技能 used 已停用或内容变了，没有附上/)
      }
    })
  }
})

test('命令输出不会带给新的模型，只留做了什么和退出码；自己的界面上仍有全文', async (t) => {
  const script = "console.log('订单号,金额\\n1001,88'); console.error('警告一行')"
  const { h, w, seen, save, check, profile } = await openChat(t, (b, n) => (n === 1 ? call('run_command', { cmd: 'node', args: ['-e', script], purpose: '看数据' }) : { content: '好' }))
  await save('另一个', 'm2')
  const other = w.data.settings.profiles.find((p) => p.id !== profile).id
  await check(other)
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '看看数据' })
  await waitPending(w, 'command')
  await w.command('agent-decide', { pending: w.task().op.pending.id, decision: 'approve' })
  await idle(w)
  assert.ok(items(w, 'tool').some((x) => /1001,88/.test(x.text)))
  await w.command('chat-executor', { value: { kind: 'api', profile: other, model: 'm2' } })
  if (!w.data.chatTarget.granted) await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '接着')
  await w.command('chat-executor', { value: { kind: 'cli', tool: 'codex' } })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '再接着')
  for (const x of [JSON.stringify(seen.at(-1).messages), h.calls().find((c) => c.rpc === 'turn/start').params.input[0].text]) {
    assert.match(x, /（操作）运行 node -e/)
    assert.match(x, /退出码 0/)
    assert.doesNotMatch(x.replaceAll(script, '').replaceAll(JSON.stringify(script).slice(1, -1), ''), /1001,88\n|警告一行\n|1001,88$/)
  }
})

test('附件没有给 Codex 时不说“需要时再读”：正常续聊、重建会话都一样；换过去时告诉用户', async (t) => {
  const { h, w, profile } = await openChat(t, () => ({ content: '好' }))
  put(mineOf(h), 'files', { 'refs.md': '附件' })
  await say(w, '用它', { skills: [(await find(w, 'files')).id] })
  await w.command('chat-executor', { value: { kind: 'cli', tool: 'codex' } })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  assert.ok(items(w, 'note').some((x) => /已换成 Codex.*技能 files 附带的文件不会带过去，需要时请重新选用/.test(x.text)))
  await say(w, '接着说')
  // 在 Codex 里重新选用过，之后会话接不上、重建时，背景里的那份也一样。
  await say(w, '重新选', { skills: [(await find(w, 'files')).id] })
  fs.writeFileSync(path.join(h.dir, 'app-mode'), 'lost')
  await say(w, '重建')
  const inputs = h.calls().filter((c) => c.rpc === 'turn/start').map((c) => c.params.input)
  assert.deepEqual(inputs.map((x) => x.map((i) => i.type).join()), ['text', 'text,skill', 'text'])
  for (const i of [0, 2]) {
    assert.doesNotMatch(inputs[i][0].text, /需要时再读/)
    assert.match(inputs[i][0].text, /技能 files 附带的文件没有提供，不要去找。/)
  }
  assert.ok(profile)
})

test('没发成功后又选了同一个技能：正文只带一份，两句原话都在，Codex 照常走自己的接口', async (t) => {
  const { h, w, said, skills, to, cli, api, seen, texts } = await withPaths(t, (b, n) => (n === 1 ? { status: 400, text: '{}' } : { content: '好' }))
  await say(w, said, { skills })
  await to(w, cli)
  await say(w, '换你来', { skills })
  const [input] = h.calls().filter((c) => c.rpc === 'turn/start').map((c) => c.params.input)
  assert.deepEqual(input.map((i) => i.type), ['text', 'skill'])
  assert.ok(input[0].text.includes(said) && input[0].text.includes('换你来'))
  assert.doesNotMatch(input[0].text, /再动手/)
  await to(w, api)
  await say(w, '接着')
  assert.equal(texts(seen.at(-1)).split('再动手').length, 2)
})
