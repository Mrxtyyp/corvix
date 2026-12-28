// 对话中途换模型：同一服务的多个模型、不同服务、Codex 之间互换，上下文不断；每个对话各记各的。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { chat, decideOn, service, waitPending } from './helpers/agent.mjs'
import { call, idle, items, openChat, say } from './helpers/chat.mjs'
import { alive, mockReview, until } from './helpers/harness.mjs'
import { find, md, put } from './helpers/skills.mjs'

const settings = (w, action, extra, expected) => w.command('settings', { action, ...extra }, expected)
const pick = (w, value, expected) => w.command('chat-executor', { value }, expected)
const CODEX = { kind: 'cli', tool: 'codex', cliId: 'codex' }
const roles = (b) => b.messages.slice(1).map((m) => m.role)
// 给默认服务配两个模型，都检测通过。
async function setup(t, answer = () => ({ content: '好' }), models = ['chat-m', 'other-m']) {
  const ctx = await openChat(t, answer)
  const { w, mock, profile } = ctx
  const p = () => w.data.settings.profiles.find((x) => x.id === profile)
  await settings(w, 'save-profile', { profile: { id: profile, name: '模拟服务', baseUrl: mock.base, models } })
  const check = async (model) => {
    await settings(w, 'check-profile', { profile, model, confirm: true })
    const c = () => [{ model: p().model, check: p().check }, ...p().extra].find((x) => x.model === model).check
    await until(() => c() && c().stage !== '检测中')
    return c()
  }
  for (const m of models.slice(1)) await check(m)
  return { ...ctx, p, checkModel: check, api: (model, id = profile) => ({ kind: 'api', profile: id, model }) }
}

test('旧客户端从 API 切到 Codex 时使用登记路径，重启仍跟随目录且换路径必须重新授权', async (t) => {
  const { w, h, profile } = await openChat(t, () => ({ content: '模拟回复' }))
  const bin = path.join(h.dir, 'registered-codex')
  fs.copyFileSync(path.join(h.dir, 'codex'), bin)
  const configure = (x, file) => settings(x, 'save-cli', { cliId: 'codex', path: file, models: [] })
  await configure(w, bin)
  await pick(w, { kind: 'cli', tool: 'codex', path: '/ignored', model: 'ignored' })
  assert.deepEqual(w.task().chat.executor, CODEX)
  assert.equal(w.data.chatTarget.cliPath, bin)
  assert.equal(w.data.chatTarget.granted, false)
  assert.deepEqual(w.data.settings.executor, { kind: 'api', profile })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '记住蓝莓')
  assert.equal(w.task().operations.at(-1).tool.path, bin)
  await w.close()

  const next = h.launch()
  await next.ready()
  assert.deepEqual(next.task().chat.executor, CODEX)
  assert.equal(next.data.chatTarget.cliPath, bin)
  assert.equal(next.data.chatTarget.granted, true)
  await configure(next, path.join(h.dir, 'codex'))
  assert.equal(next.data.chatTarget.granted, false)
  await next.command('chat-send', { text: '先核对接收方' }, /还没有同意/)
  await next.command('chat-grant', { bind: next.data.chatTarget.bind })
  await say(next, '暗号是什么')
  assert.equal(h.calls().filter((c) => c.rpc === 'thread/start').length, 2)
  assert.equal(h.calls().filter((c) => c.rpc === 'thread/resume').length, 0)
})

test('旧请求沿用已选 Codex 的模型，显式传错编号时拒绝回退', async (t) => {
  const { w } = await openChat(t, () => ({ content: '模拟回复' }))
  const selected = { ...CODEX, model: 'pinned' }
  await settings(w, 'save-cli', { cliId: 'codex', models: ['pinned'] })
  await settings(w, 'set-role', { role: 'executor', value: selected })
  await pick(w, { kind: 'cli', tool: 'codex' })
  assert.deepEqual(w.task().chat.executor, selected)
  for (const cliId of ['', null, false, 'unknown']) {
    await pick(w, { ...CODEX, cliId }, /已不在设置里/)
    assert.deepEqual(w.task().chat.executor, selected)
  }
})

test('跨服务切换：取消、授权和重启都不会发送，技能按接收方隔离', async (t) => {
  // 乙会在不同轮次请求同一附件，每次需要新的工具调用编号。
  const readAudit = () => call('read_skill_file', { skill: 'audit', path: 'note.md' })
  const { h, w, mock: a, key, api, check } = await setup(t, (body, n) => {
    if (n === 1) return call('run_command', { cmd: 'node', args: ['-e', "console.log(['PRIVATE','RESULT'].join('-'))"], purpose: '生成测试标记' })
    if (n === 2) return readAudit()
    return { content: '甲公开回复' }
  })
  const keyB = 'sk-b-' + randomUUID()
  const probe = service([])
  const b = await mockReview(t, (raw) => {
    const body = JSON.parse(raw)
    if (!body.tools || body.tools.some((x) => x.function.name === 'echo_number')) return probe(raw)
    const last = body.messages.at(-1)
    const read = last.role === 'user' && ['乙重新选用', '乙只选别的'].some((x) => last.content.startsWith(x))
    return { text: chat(read ? readAudit() : { content: '乙公开回复' }) }
  })
  await settings(w, 'save-profile', { profile: { name: '乙服务', baseUrl: b.base, model: 'chat-m' }, key: keyB })
  const other = w.data.settings.profiles.find((p) => p.name === '乙服务').id
  await check(other)
  const roleB = api('chat-m', other)
  const bindA = w.data.chatTarget.bind
  put(path.join(h.dir, '.agents', 'skills'), 'audit', { 'SKILL.md': md('audit', { body: '私有技能正文' }), 'note.md': '私有附件内容' })
  const skills = [(await find(w, 'audit')).id]
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '甲公开原话', skills, bind: bindA })
  await waitPending(w, 'command')
  assert.doesNotMatch(a.requests.at(-1).body, /PRIVATE-RESULT/)
  await decideOn(w, 'approve')
  await idle(w)
  const lastA = () => a.requests.at(-1).body
  assert.match(lastA(), /PRIVATE-RESULT/)
  assert.match(lastA(), /私有技能正文/)
  assert.match(lastA(), /私有附件内容/)
  await pick(w, api('other-m'))
  await say(w, '同服务换模型')
  assert.match(lastA(), /私有技能正文/)
  assert.ok(JSON.parse(lastA()).tools.some((x) => x.function.name === 'read_skill_file'))

  const counts = () => [a.requests.length, b.requests.length]
  const before = counts()
  await pick(w, roleB)
  const { bind, previous, granted } = w.data.chatTarget
  assert.equal(granted, false)
  assert.notEqual(bind, bindA)
  assert.deepEqual(previous.role, api('other-m'))
  assert.equal(previous.bind, bindA)
  await w.command('chat-send', { text: '不能发送' }, /还没有同意/)
  await w.command('chat-executor', { value: previous.role, returnBind: previous.bind, pendingBind: bind })
  assert.equal(w.data.chatTarget.bind, bindA)
  assert.equal(w.data.chatTarget.granted, true)
  await w.command('chat-grant', { bind }, /接收方刚刚变了/)
  await pick(w, roleB)
  assert.equal(w.data.chatTarget.granted, false)
  await w.command('chat-grant', { bind: bindA }, /接收方刚刚变了/)
  assert.equal(w.data.chatTarget.granted, false)
  await w.command('chat-grant', { bind })
  assert.equal(w.data.chatTarget.granted, true)
  assert.deepEqual(counts(), before)
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(next.data.chatTarget.bind, bind)
  assert.equal(next.data.chatTarget.granted, true)
  await next.command('chat-send', { text: '旧草稿', skills, bind: bindA }, /接收方刚刚变了/)
  await next.command('chat-send', { text: '无绑定旧草稿', skills }, /接收方刚刚变了/)
  // 旧调用方没传绑定时纯文字仍可发；明确指定了 A 的消息绝不能送给 B。
  await next.command('chat-send', { text: '指定甲的文字', bind: bindA }, /接收方刚刚变了/)
  assert.deepEqual(counts(), before)
  await say(next, '乙公开原话')
  assert.equal(b.requests.length, before[1] + 1)
  const first = b.requests.at(-1).body
  for (const text of ['甲公开原话', '甲公开回复', '乙公开原话']) assert.ok(first.includes(text))
  assert.doesNotMatch(first, /私有技能正文|私有附件内容|旧草稿/)
  assert.ok(!JSON.parse(first).tools.some((x) => x.function.name === 'read_skill_file'))
  // 即使乙有别的附件工具，也不能靠猜名称读取甲的附件。
  put(path.join(h.dir, '.agents', 'skills'), 'other', { 'SKILL.md': md('other'), 'note.md': '其他附件' })
  await say(next, '乙只选别的', { skills: [(await find(next, 'other')).id] })
  assert.match(b.requests.at(-1).body, /没有选用过这个技能/)
  const beforeReselect = b.requests.slice(before[1])
  assert.equal(beforeReselect.length, 3)
  for (const req of beforeReselect) assert.doesNotMatch(JSON.stringify(req.headers) + req.body, /私有技能正文|私有附件内容|旧草稿/)
  await say(next, '乙重新选用', { skills })
  assert.match(b.requests.at(-1).body, /私有技能正文/)
  assert.match(b.requests.at(-1).body, /私有附件内容/)
  assert.equal(a.requests.length, before[0])
  await pick(next, api('chat-m'))
  assert.equal(next.data.chatTarget.granted, true)
  await say(next, '回到甲')
  assert.match(lastA(), /乙公开原话/)
  assert.match(lastA(), /PRIVATE-RESULT/)
  assert.equal(lastA().split('私有技能正文').length, 2)
  for (const [server, own, foreign] of [[a, key, keyB], [b, keyB, key]]) {
    for (const { headers, body } of server.requests) {
      assert.equal(headers.authorization, 'Bearer ' + own)
      assert.ok(!JSON.stringify(headers).includes(foreign) && !body.includes(foreign))
      if (server === b) assert.doesNotMatch(JSON.stringify(headers) + body, /PRIVATE-RESULT/)
    }
  }
})

test('只改地址或密钥后，即便配置编号不变也要重新同意并重选技能', async (t) => {
  const { h, w, profile, key, mock, check } = await openChat(t, () => ({ content: '已记录' }))
  put(path.join(h.dir, '.agents', 'skills'), 'audit', { 'SKILL.md': md('audit', { body: '旧服务技能标记' }), 'note.md': '旧附件标记' })
  const skills = [(await find(w, 'audit')).id]
  const newKey = 'sk-other-' + randomUUID()
  for (const [url, replacement] of [[mock.base + '/v2', undefined], [mock.base + '/v2', newKey]]) {
    await say(w, '公开核查项', { skills })
    const last = () => mock.requests.at(-1)
    assert.match(last().body, /旧服务技能标记/)
    const old = w.data.chatTarget.bind
    await settings(w, 'save-profile', { profile: { id: profile, name: '服务', baseUrl: url, model: 'chat-m' }, key: replacement })
    await check(profile)
    const { granted, bind } = w.data.chatTarget
    assert.equal(granted, false)
    assert.notEqual(bind, old)
    await w.command('chat-grant', { bind })
    await say(w, '继续')
    assert.equal(last().headers.authorization, 'Bearer ' + (replacement ?? key))
    assert.ok(!last().body.includes(key) && !last().body.includes(newKey))
    assert.match(last().body, /公开核查项/)
    assert.doesNotMatch(last().body, /旧服务技能标记|旧附件标记|read_skill_file/)
  }
})

test('旧版只记最后一次授权，默认服务切换后可核实并取消，原模型不能按同名猜测', async (t) => {
  const { h, w, mock, profile, save, check, use } = await openChat(t, () => ({ content: '好' }))
  const bind = w.data.chatTarget.bind
  await save('同地址同模型', 'chat-m')
  const other = w.data.settings.profiles.find((p) => p.id !== profile).id
  await check(other)
  await use(other)
  await w.close()
  const db = new DatabaseSync(path.join(h.root, 'state.db'))
  try {
    db.exec("UPDATE tasks SET body=json_remove(body, '$.chat.previousApi')")
  } finally {
    db.close()
  }
  const before = mock.requests.length
  const next = h.launch()
  await next.ready()
  const { previous, granted } = next.data.chatTarget
  assert.equal(granted, false)
  assert.equal(previous?.bind, bind)
  assert.equal(previous.role.profile, profile)
  await next.command('chat-executor', { value: previous.role, returnBind: bind, pendingBind: next.data.chatTarget.bind })
  assert.equal(next.data.chatTarget.granted, true)
  assert.equal(next.data.chatTarget.bind, bind)
  assert.equal(mock.requests.length, before)
})

test('默认服务从甲到乙、回到甲再到丙，重启后取消要返回甲', async (t) => {
  const { h, w, repo, mock, profile: a, save, check, use } = await openChat(t, () => ({ content: '好' }))
  const original = w.task().id
  for (const name of ['乙', '丙']) await save(name, 'chat-m')
  const [, b, c] = w.data.settings.profiles.map((p) => p.id)
  await check(b)
  await check(c)
  const before = mock.requests.length
  await use(b)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  // 原对话退到后台，再通过设置切换两次默认服务。
  await w.command('new', { item: 'chat', path: repo })
  assert.notEqual(w.task().id, original)
  await use(a)
  assert.equal(w.data.chatTarget.granted, false)
  await use(c)
  await w.close()
  const next = h.launch()
  await next.ready()
  await next.command('select', { task: original, history: 0 })
  const { previous, granted } = next.data.chatTarget
  assert.equal(granted, false)
  assert.equal(previous.role.profile, a)
  const cancel = { value: previous.role, returnBind: previous.bind, pendingBind: next.data.chatTarget.bind }
  await next.command('chat-executor', { ...cancel, pendingBind: 'stale' }, /待确认的接收方已变化/)
  assert.equal(next.data.chatTarget.granted, false)
  await next.command('chat-executor', cancel)
  assert.equal(next.data.chatTarget.granted, true)
  assert.equal(mock.requests.length, before)
})

for (const via of ['重启待核实', '默认执行者经 Codex 中转', '对话选择器经 Codex 中转']) {
  test(via + '时切换服务，取消仍返回最近的甲，不能复用更早的乙或自动重发', async (t) => {
    const { h, w, seen, mock, profile: a, save, check, use } = await openChat(t, () => call('run_command', { cmd: 'node', args: ['--version'], purpose: '模拟等待审批' }))
    for (const name of ['乙', '丙']) await save(name, 'chat-m')
    const [, b, c] = w.data.settings.profiles.map((p) => p.id)
    await check(b)
    await check(c)
    await use(b)
    await w.command('chat-grant', { bind: w.data.chatTarget.bind })
    await use(a)
    let current = w
    if (via === '重启待核实') {
      await w.command('chat-access', { access: 'write' })
      await w.command('chat-send', { text: '查看版本' })
      await waitPending(w, 'command')
      const { pid, id } = w.task().op
      await w.close()
      await until(() => !alive(pid))
      current = h.launch()
      await current.ready()
      assert.equal(current.task().op?.id, id)
      assert.equal(seen.length, 1)
    } else if (via === '对话选择器经 Codex 中转') {
      await pick(w, CODEX)
    } else {
      await settings(w, 'set-role', { role: 'executor', value: CODEX })
    }
    const before = mock.requests.length
    const held = current.task().op?.id
    if (via === '对话选择器经 Codex 中转') await pick(current, { kind: 'api', profile: c, model: 'chat-m' })
    else await settings(current, 'set-role', { role: 'executor', value: { kind: 'api', profile: c } })
    if (held) {
      assert.equal(current.task().op?.id, held)
      await current.command('verify')
      await idle(current)
    }
    const { granted, previous, bind } = current.data.chatTarget
    assert.equal(granted, false)
    assert.equal(previous.role.profile, a)
    await current.command('chat-executor', { value: previous.role, returnBind: previous.bind, pendingBind: bind })
    assert.equal(current.data.chatTarget.granted, true)
    assert.equal(mock.requests.length, before)
  })
}

test('未确认的切换重启后仍可取消，原服务换 Key 后不能用旧授权返回', async (t) => {
  const { h, w, mock, profile, save, check, use } = await openChat(t, () => ({ content: '好' }))
  const bind = w.data.chatTarget.bind
  await save('乙服务', 'chat-m')
  const other = w.data.settings.profiles.find((p) => p.id !== profile).id
  await check(other)
  await use(other)
  assert.equal(w.data.chatTarget.granted, false)
  await w.close()
  const next = h.launch()
  await next.ready()
  const { previous } = next.data.chatTarget
  assert.equal(next.data.chatTarget.granted, false)
  assert.equal(previous.bind, bind)
  await settings(next, 'save-profile', { profile: { id: profile, name: '模拟服务', baseUrl: mock.base, model: 'chat-m' }, key: 'sk-new-' + randomUUID() })
  await settings(next, 'check-profile', { profile, confirm: true })
  await until(() => next.data.settings.profiles.find((p) => p.id === profile).check?.tools)
  assert.equal(next.data.chatTarget.previous, undefined)
  await next.command('chat-executor', { value: previous.role, returnBind: bind, pendingBind: next.data.chatTarget.bind }, /原服务已变化/)
  assert.equal(next.data.chatTarget.name, '乙服务')
  assert.equal(next.data.chatTarget.granted, false)
})

test('同一服务里换模型：不用重新同意，请求用新模型，前面的对话整理成文字交给它', async (t) => {
  const { w, seen, api } = await setup(t, (b, n) =>
    n === 1 ? { ...call('read_file', { path: 'orders.csv' }), reasoning_content: '甲的思考', reasoning_details: [{ type: 'reasoning.encrypted', data: 'x' }] } : { content: b.model + ' 的回答', reasoning_content: b.model + ' 的思考' },
  )
  await say(w, '第一问')
  await pick(w, api('other-m'))
  assert.equal(items(w, 'note').at(-1).text, '已换成 模拟服务 · other-m，前面的对话会一起交给它')
  assert.deepEqual([w.data.chatTarget.model, w.data.chatTarget.granted], ['other-m', true])
  await say(w, '第二问')
  const b = seen.at(-1)
  assert.equal(b.model, 'other-m')
  assert.deepEqual(roles(b), ['user', 'user'])
  assert.match(b.messages[1].content, /由 chat-m 回答的部分[\s\S]*【用户】第一问\n\n【助手】（操作）读取 orders\.csv\n\n【助手】chat-m 的回答$/)
  assert.match(b.messages[2].content, /第二问/)
  assert.ok(!JSON.stringify(b).includes('思考'), '别的模型的思考记录不带')
  // 换回来：自己的部分原样带回（含思考记录），对方的部分整理成文字，顺序不变。
  await pick(w, api('chat-m'))
  await say(w, '第三问')
  const c = seen.at(-1)
  assert.equal(c.model, 'chat-m')
  assert.deepEqual(roles(c), ['user', 'assistant', 'tool', 'assistant', 'user', 'user'])
  assert.deepEqual([c.messages[2].reasoning_content, c.messages[4].reasoning_content], ['甲的思考', 'chat-m 的思考'])
  assert.match(c.messages[5].content, /由 other-m 回答的部分[\s\S]*【用户】第二问[\s\S]*other-m 的回答$/)
  assert.ok(!JSON.stringify(c).includes('other-m 的思考'))
  assert.deepEqual(items(w, 'user').map((x) => x.text), ['第一问', '第二问', '第三问'])
})

test('模型服务和 Codex 互换：各同意一次，换回来不再问；做过的操作也说清楚', async (t) => {
  const { w, h, seen, api } = await setup(t, (b, n) =>
    n === 1 ? call('propose_patch', { summary: '加说明', files: [{ path: 'a.txt', action: 'create', content: 'a\n' }] }) : n === 2 ? call('run_command', { cmd: 'cat', args: ['a.txt'], purpose: '看结果' }) : { content: '模型服务的回答' },
  )
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '第一问' })
  for (const kind of ['patch', 'command']) {
    await waitPending(w, kind)
    await decideOn(w, 'approve')
  }
  await idle(w)
  await pick(w, CODEX)
  assert.deepEqual([w.data.chatTarget.kind, w.data.chatTarget.granted], ['codex', false])
  await w.command('chat-send', { text: '第二问' }, /还没有同意/)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '第二问')
  const starts = () => h.calls().filter((c) => c.rpc === 'turn/start').map((c) => c.params.input[0].text)
  assert.match(starts()[0], /【用户】第一问[\s\S]*（操作）补丁“加说明”：a\.txt 已写入[\s\S]*（操作）运行 cat a\.txt，退出码 0\n\n[\s\S]*【助手】模型服务的回答[\s\S]*第二问$/)
  await pick(w, api('other-m'))
  assert.equal(w.data.chatTarget.granted, true, '这个服务同意过')
  await say(w, '第三问')
  assert.match(seen.at(-1).messages[1].content, /由 chat-m 回答的部分/)
  assert.match(seen.at(-1).messages[2].content, /由 Codex 回答的部分[\s\S]*【用户】第二问[\s\S]*【助手】好了/)
  await pick(w, CODEX)
  assert.equal(w.data.chatTarget.granted, true)
  await say(w, '第四问')
  assert.match(starts()[1], /【用户】第三问\n\n【助手】模型服务的回答[\s\S]*第四问$/)
  assert.ok(!starts()[1].includes('第一问'), 'Codex 看过的不重复带')
  assert.deepEqual(w.data.settings.executor, { kind: 'api', profile: w.data.settings.profiles[0].id }, '设置里的开发执行者没有变')
})

test('每个对话各记各的；没选过的跟着设置；重启后还在', async (t) => {
  const { w, h, repo, api } = await setup(t)
  const first = w.task().id
  await pick(w, api('other-m'))
  await w.command('new', { item: 'chat', path: repo })
  assert.equal(w.data.chatTarget.model, 'chat-m', '新对话用设置里的')
  await settings(w, 'set-role', { role: 'executor', value: api('other-m') })
  assert.equal(w.data.chatTarget.model, 'other-m', '没选过的跟着设置')
  await settings(w, 'set-role', { role: 'executor', value: CODEX })
  assert.equal(w.data.chatTarget.kind, 'codex')
  await w.command('select', { task: first, history: 0 })
  assert.equal(w.data.chatTarget.model, 'other-m')
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  await w2.command('select', { task: first, history: 0 })
  assert.deepEqual([w2.data.chatTarget.model, w2.data.chatTarget.granted], ['other-m', true])
  await say(w2, '还在吗')
})

test('不能换成没检测、不支持工具、已移除的模型；运行中不能换；换了 Key 要重新同意', async (t) => {
  let release
  const gate = new Promise((r) => (release = r))
  const { w, mock, seen, profile, api } = await setup(t, async (b, n) => {
    if (n === 1) await gate
    return { content: '好' }
  })
  await settings(w, 'save-profile', { profile: { id: profile, name: '模拟服务', baseUrl: mock.base, models: ['chat-m', 'other-m', 'fresh-m'] } })
  await pick(w, api('fresh-m'), /远程检测/)
  for (const bad of [api('no-such'), api('chat-m', 'p-00000000'), { kind: 'api', profile }, { kind: 'cli', tool: 'claude', cliId: 'claude' }, { kind: 'cli', tool: 'x' }, null, 'codex']) await pick(w, bad, /已不在设置里/)
  assert.equal(w.task().chat.executor, undefined, '换失败不留痕迹')
  await pick(w, { ...CODEX, path: '/tmp/evil', model: 'x' }, /已不在设置里/)
  assert.equal(w.task().chat.executor, undefined)
  await pick(w, { ...CODEX, path: '/tmp/evil' })
  assert.deepEqual(w.task().chat.executor, CODEX, '路径只认设置里的')
  await pick(w, api('other-m'))
  await w.command('chat-send', { text: '一' })
  await until(() => seen.length === 1)
  await pick(w, api('chat-m'), /对话正在运行/)
  // 自己选过模型的对话在运行时，设置里的开发执行者照常能改；它用的服务不能改。
  await settings(w, 'set-role', { role: 'executor', value: CODEX })
  await settings(w, 'save-profile', { profile: { id: profile, name: '模拟服务', baseUrl: mock.base, models: ['chat-m'] } }, /有对话正在使用/)
  release()
  await idle(w)
  assert.equal(seen[0].model, 'other-m')
  // 移除正在用的模型：不悄悄换成别的。
  await settings(w, 'save-profile', { profile: { id: profile, name: '模拟服务', baseUrl: mock.base, models: ['chat-m'] } })
  assert.match(w.data.chatTarget.reason, /已不在设置里，请改选/)
  await w.command('chat-send', { text: '二' }, /已不在设置里/)
  await pick(w, api('chat-m'))
  assert.equal(w.data.chatTarget.granted, true)
  await settings(w, 'save-profile', { profile: { id: profile, name: '模拟服务', baseUrl: mock.base, models: ['chat-m'] }, key: 'sk-new-' + randomUUID() })
  await settings(w, 'check-profile', { profile, confirm: true })
  await until(() => w.data.chatTarget.ok)
  assert.equal(w.data.chatTarget.granted, false)
  assert.equal(seen.length, 1)
})

test('没有完成的一轮换个模型重试：新模型知道最后要做什么', async (t) => {
  const { w, seen, api } = await setup(t, (b, n) => (n === 1 ? call('list_dir', { path: '.' }) : n === 2 ? { status: 500, text: 'boom' } : { content: '接着做完了' }))
  await say(w, '帮我看看')
  assert.equal(w.data.chat.retry, true)
  await pick(w, api('other-m'))
  await say(w, undefined, { retry: true })
  assert.equal(seen.at(-1).model, 'other-m')
  assert.match(seen.at(-1).messages.at(-1).content, /【用户】帮我看看\n\n【助手】（操作）查看目录 \.\n\n最后这一轮没有完成，请接着完成用户最后的要求。/)
  assert.equal(items(w, 'assistant').at(-1).text, '接着做完了')
})

test('服务的多个模型：检测分开、改列表不丢检测结果；正被设置使用的模型不能移除；复核者用指定的模型', async (t) => {
  const { w, h, mock, profile, p, checkModel, api } = await setup(t, undefined, ['chat-m', 'other-m', 'third-m'])
  assert.deepEqual([p().model, p().extra.map((x) => x.model), p().check.tools, p().extra.map((x) => x.check.tools)], ['chat-m', ['other-m', 'third-m'], true, [true, true]])
  const save = (models, expected) => settings(w, 'save-profile', { profile: { id: profile, name: '模拟服务', baseUrl: mock.base, models } }, expected)
  await settings(w, 'set-role', { role: 'reviewer', value: api('other-m') })
  await save(['chat-m'], /other-m 正在被独立复核者使用/)
  await save(['third-m', 'other-m', 'other-m', 'new-m'])
  assert.deepEqual([p().model, p().check.ok, p().extra.map((x) => [x.model, !!x.check?.ok])], ['third-m', true, [['other-m', true], ['new-m', false]]])
  await checkModel('new-m')
  await save([], /1 到 20 个模型/)
  await save(Array.from({ length: 21 }, (_, i) => 'm' + i), /1 到 20 个模型/)
  await save(['a', ' '], /模型 ID不能为空/)
  await settings(w, 'check-profile', { profile, model: 'gone', confirm: true }, /已不在列表里/)
  await settings(w, 'set-role', { role: 'executor', value: api('gone') }, /无效的接入方式/)
  // 手改文件把正在用的模型删掉：算失效，不换成默认的。
  await w.close()
  const file = path.join(h.root, 'settings.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  raw.profiles[0].extra = []
  fs.writeFileSync(file, JSON.stringify(raw))
  const w2 = h.launch()
  await w2.ready()
  assert.equal(w2.data.settings.reviewer.kind, 'invalid')
})

test('以前只有一个模型的设置文件照常能用', async (t) => {
  const { w, h } = await openChat(t, () => ({ content: '好' }))
  await w.close()
  const file = path.join(h.root, 'settings.json')
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete raw.profiles[0].extra
  fs.writeFileSync(file, JSON.stringify(raw))
  const w2 = h.launch()
  await w2.ready()
  assert.deepEqual(w2.data.settings.profiles[0].extra, [])
  assert.equal(w2.data.chatTarget.granted, true)
  await say(w2, '你好')
})

// 编号固定的工具调用：不同模型、不同轮次都用 call_1。
const fixed = (name, args) => ({ content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] })

test('R 复核反例：两个模型用同一个工具编号，结果各归各的', async (t) => {
  const { w, seen, api } = await setup(t, (b, n) => (n === 1 ? fixed('read_file', { path: 'orders.csv' }) : n === 3 ? fixed('read_file', { path: 'no-such.txt' }) : { content: '好了' }))
  await say(w, '第一问')
  await pick(w, api('other-m'))
  await say(w, '第二问')
  await w.command('new', { item: 'chat', path: w.task().repo.source })
  const second = w.task().id
  await w.command('select', { task: w.data.tasks.find((x) => x.id !== second).id, history: 0 })
  await pick(w, CODEX)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await pick(w, api('chat-m'))
  await say(w, '第三问')
  // chat-m 自己的调用原样带回，other-m 的写成文字。
  const m = seen.at(-1).messages
  assert.match(m.find((x) => x.role === 'tool').content, /A001/)
  assert.match(m.find((x) => /由 other-m 回答/.test(String(x.content))).content, /读取 no-such\.txt，没有成功/)
  await pick(w, api('other-m'))
  await say(w, '第四问')
  assert.match(seen.at(-1).messages.find((x) => /由 chat-m 回答/.test(String(x.content))).content, /（操作）读取 orders\.csv\n/)
})

test('R 复核反例：两份配置的地址和模型相同、账号不同，思考记录不互带', async (t) => {
  const { h, w, mock, seen, api, profile } = await setup(t, () => ({ content: '答', reasoning_content: '甲账号的思考' }))
  put(path.join(h.dir, '.agents', 'skills'), 'private', { 'SKILL.md': md('private', { body: '甲账号技能' }), 'note.md': '甲附件' })
  await say(w, '第一问', { skills: [(await find(w, 'private')).id] })
  await settings(w, 'save-profile', { profile: { name: '乙账号', baseUrl: mock.base, models: ['chat-m'] }, key: 'sk-b-' + randomUUID() })
  const other = w.data.settings.profiles.find((p) => p.id !== profile).id
  await settings(w, 'check-profile', { profile: other, confirm: true })
  await until(() => w.data.settings.profiles.find((p) => p.id === other).check?.tools)
  await pick(w, api('chat-m', other))
  assert.equal(w.data.chatTarget.granted, false, '换了账号要同意')
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '第二问')
  assert.doesNotMatch(JSON.stringify(seen.at(-1)), /甲账号的思考|甲账号技能|read_skill_file/)
  assert.match(seen.at(-1).messages[1].content, /【用户】第一问\n\n【助手】答$/)
})

test('没说完的回复：换走再换回来，已有的部分还在', async (t) => {
  const { w, seen, api } = await setup(t, (b, n) => (n === 1 ? { text: JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '说到一半' }, finish_reason: 'length' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) } : { content: '好了' }))
  await say(w, '第一问')
  assert.equal(items(w, 'assistant').at(-1).tone, 'partial')
  await pick(w, api('other-m'))
  await say(w, '第二问')
  assert.match(seen.at(-1).messages[1].content, /【助手】说到一半（没有说完就中断了）/)
  await pick(w, api('chat-m'))
  await say(w, '第三问')
  const m = seen.at(-1).messages.slice(1)
  assert.deepEqual(m.slice(0, 2).map((x) => [x.role, x.content]), [['user', '第一问'], ['assistant', '说到一半\n\n（这条回复没有说完就中断了）']])
  assert.match(m[2].content, /由 other-m 回答/)
})

test('连续换模型共享交接预算，工具中断后换模型重试完整保留当前需求', async (t) => {
  const questions = ['甲', '乙', '丙', '丁'].map((c) => c.repeat(14000))
  const answers = ['早', '中', '近'].map((c) => c.repeat(14000))
  const { w, seen, api } = await setup(t, (b, n) => {
    if (n <= 3) return { content: answers[n - 1], reasoning_content: '私有思考' + n }
    if (n === 4) return call('read_file', { path: 'orders.csv' })
    if (n === 5) return { status: 500, text: 'boom' }
    return { content: '已完成' }
  }, ['chat-m', 'other-m', 'third-m', 'fourth-m'])
  await say(w, questions[0])
  for (const [i, model] of ['other-m', 'chat-m', 'third-m'].entries()) {
    await pick(w, api(model))
    await say(w, questions[i + 1])
  }
  assert.equal(seen[2].messages[2].reasoning_content, '私有思考1')
  const check = ({ messages }) => {
    assert.equal(messages.at(-1).content, questions[3])
    const history = messages.slice(1, -1)
    assert.ok(history.every((m) => m.role === 'user'))
    const text = history.map((m) => m.content).join('')
    assert.ok(text.length <= 72000)
    assert.match(text, /省略.*优先/)
    assert.ok(text.includes(questions[1]) && text.includes(answers[1]))
    assert.ok(text.includes(questions[2]) && text.includes(answers[2]))
    assert.doesNotMatch(text, /早{10}|丁|私有思考|A001|reasoning_content|tool_calls/)
    return text
  }
  check(seen[3])
  assert.equal(w.data.chat.retry, true)
  await pick(w, api('fourth-m'))
  await say(w, undefined, { retry: true })
  assert.match(check(seen.at(-1)), /（操作）读取 orders\.csv\n\n最后这一轮没有完成/)
})

test('共享交接预算按 UTF-16 码元裁剪，切回重试保留技能和决定，只转交公开操作', async (t) => {
  const body = '核对 qty 📦\n保留原始订单号。'
  const block = '<skill name="audit">\n' + body + '\n</skill>'
  const decision = '最终决定：按 id 去重，保留最新值。'
  const demand = '请读取订单并导出 CSV 🚀' + '逐行 check 📦'.repeat(500) + '，末尾列出差异。'
  const { h, w, seen, api } = await setup(t, (b, n) => {
    if (n === 1) return { content: '先核对', reasoning_content: '甲的私有思考' }
    if (n <= 4) return { content: ['旧方案', '待定', decision][n - 2] + '答OK🚀'.repeat(2600), reasoning_content: '乙的私有思考' }
    if (n === 5) return { ...fixed('read_file', { path: 'orders.csv' }), reasoning_content: '丙的私有思考' }
    if (n === 6) return { status: 500, text: 'boom' }
    return { content: '核对完成' }
  }, ['chat-m', 'other-m', 'third-m'])
  put(path.join(h.dir, '.agents', 'skills'), 'audit', { 'SKILL.md': md('audit', { body }) })
  await say(w, '开始审计')
  await pick(w, api('other-m'))
  // 乙三轮问答合计至少 3 × (12000 + 13000)，切回甲时乙自己就超预算。
  const question = '问ID📦'.repeat(2400)
  await say(w, '第一轮' + question)
  await say(w, '第二轮' + question)
  await say(w, '第三轮' + question, { skills: [(await find(w, 'audit')).id] })
  assert.equal(seen[3].messages.at(-2).reasoning_content, '乙的私有思考')
  assert.ok(seen[3].messages.at(-1).content.includes(block))
  await pick(w, api('third-m'))
  await say(w, demand)
  assert.equal(w.data.chat.retry, true)
  const raw = seen[5].messages
  assert.equal(raw.at(-2).reasoning_content, '丙的私有思考')
  assert.equal(raw.at(-2).tool_calls[0].id, 'call_1')
  assert.equal(raw.at(-1).role, 'tool')
  assert.equal(raw.at(-1).tool_call_id, 'call_1')
  assert.match(raw.at(-1).content, /A001/)
  await pick(w, api('chat-m'))
  await say(w, undefined, { retry: true })
  assert.equal(items(w, 'assistant').at(-1).text, '核对完成')
  assert.deepEqual(seen.map((b) => b.model), ['chat-m', 'other-m', 'other-m', 'other-m', 'third-m', 'third-m', 'chat-m'])

  // 按原生问答的位置剔除首尾，外来消息整条计数，包含段头、分隔符和提示。
  for (const [i, start, end] of [[1, 1, -1], [2, 1, -3], [3, 1, -5], [4, 1, -1], [5, 1, -3], [6, 3, -1]]) {
    const { model, messages } = seen[i]
    const history = messages.slice(start, end)
    const text = history.map((m) => m.content).join('')
    t.diagnostic(`第 ${i + 1} 包 ${model} 外来段合计 ${text.length} UTF-16 码元`)
    assert.ok(text.length > 0 && text.length <= 72000)
    assert.ok(history.every((m) => m.role === 'user'))
    const packet = JSON.stringify(messages)
    if (i !== 6) assert.ok(!packet.includes('甲的私有思考'))
    if (i <= 3) continue
    assert.ok(!packet.includes('乙的私有思考'))
    assert.ok(text.includes('部分记录已省略') && !text.includes('旧方案'))
    assert.ok(text.includes(block) && text.includes(decision))
    assert.equal(messages.at(end).content, demand)
    for (const marker of ['<skill name=', '核对 qty 📦', decision, '请读取订单']) assert.equal(packet.split(marker).length, 2, marker)
  }
  const retry = seen[6].messages
  assert.equal(retry[1].content, '开始审计')
  assert.equal(retry[2].reasoning_content, '甲的私有思考')
  assert.ok(retry.slice(3, -1).some((m) => m.content.includes('（操作）读取 orders.csv\n\n最后这一轮没有完成')))
  assert.doesNotMatch(JSON.stringify(retry), /A001|id,qty|call_1|tool_calls|tool_call_id|丙的私有思考/)
})

test('连续跨模型工具中断，摘要成功后请求失败，再重试只发一次完整需求', async (t) => {
  const demand = '丁'.repeat(14000)
  const failed = { status: 500, text: 'boom' }
  let returning = false
  let attempts = 0
  const { w, seen, api } = await setup(t, (b) => {
    if (!b.tools) return { content: '已整理旧记录' }
    if (b.model === 'chat-m') {
      if (!returning) return { content: '原'.repeat(18000) }
      return ++attempts === 1 ? failed : { content: '完成' }
    }
    if (b.model === 'other-m') return { content: '答'.repeat(14000) }
    return b.messages.at(-1).role === 'tool' ? failed : call('read_file', { path: 'orders.csv' })
  }, ['chat-m', 'other-m', 'third-m', 'fourth-m'])
  await say(w, '初'.repeat(18000))
  await pick(w, api('other-m'))
  for (const c of '甲乙丙') await say(w, c.repeat(14000))
  await pick(w, api('third-m'))
  await say(w, demand)
  assert.equal(w.data.chat.retry, true)
  await pick(w, api('fourth-m'))
  await say(w, undefined, { retry: true })
  assert.equal(w.data.chat.retry, true)
  assert.equal(seen.filter((b) => b.messages.at(-1).role === 'tool').length, 2)

  returning = true
  await pick(w, api('chat-m'))
  const start = seen.length
  await say(w, undefined, { retry: true })
  assert.equal(w.data.chat.retry, true)
  await say(w, undefined, { retry: true })
  const [summary, first, retry] = seen.slice(start)
  assert.ok(!summary.tools)
  assert.doesNotMatch(summary.messages.at(-1).content, /丁/)
  for (const b of [first, retry]) {
    const text = b.messages.slice(1).map((m) => m.content).join('\n')
    assert.match(text, /之前对话的摘要[\s\S]*已整理旧记录/)
    assert.ok(text.includes(demand))
    assert.equal(text.split('丁').length - 1, demand.length)
    assert.doesNotMatch(text, /A001/)
  }
  assert.equal(items(w, 'assistant').at(-1).text, '完成')
})

for (const native of [false, true]) {
  test('原生长历史触发摘要，连续中断后的' + (native ? '本模型' : '外来') + '需求不进入摘要，重启重试只出现一次', async (t) => {
    const demand = '鹭'.repeat(14000)
    let phase = 'history'
    const failed = { status: 500, text: 'boom' }
    const { h, w, seen, api } = await setup(t, (b) => {
      if (!b.tools) return { content: '保留旧记录' + (b.messages.at(-1).content.includes('鹭鹭鹭') ? '鹭'.repeat(30) : '') }
      if (phase === 'history') return { content: '答'.repeat(native ? 14000 : 15000) }
      if (phase === 'retry') return { content: '完成' }
      if (phase === 'compact' || b.messages.at(-1).role === 'tool') return failed
      return { ...call('read_file', { path: 'orders.csv' }), content: b.model === 'chat-m' ? '' : '工具说明'.repeat(600) }
    }, ['chat-m', 'other-m', 'third-m', 'fourth-m'])
    for (let i = 0; i < 3; i++) await say(w, '问'.repeat(native ? 14000 : 15000))
    phase = 'interrupt'
    if (!native) await pick(w, api('other-m'))
    await say(w, demand)
    for (const model of ['third-m', 'fourth-m']) {
      assert.equal(w.data.chat.retry, true)
      await pick(w, api(model))
      await say(w, undefined, { retry: true })
    }
    phase = 'compact'
    await pick(w, api('chat-m'))
    const start = seen.length
    await say(w, undefined, { retry: true })
    assert.equal(w.data.chat.retry, true)
    await w.close()
    phase = 'retry'
    const next = h.launch()
    await next.ready()
    await say(next, undefined, { retry: true })
    const requests = seen.slice(start)
    assert.equal(requests.length, 3)
    const [summary, first, retry] = requests
    assert.ok(!summary.tools)
    assert.equal(summary.messages.at(-1).content.includes('鹭鹭鹭'), false)
    for (const b of [first, retry]) {
      const text = b.messages.slice(1).map((m) => m.content).join('\n')
      assert.ok(text.includes('保留旧记录'))
      assert.ok(text.includes(demand))
      assert.equal(text.split('鹭').length - 1, demand.length)
    }
  })
}

test('检测结果只选用到本对话，拒绝旧绑定、旧检测和失效的选择', async t => {
  const { w, p, checkModel, api, seen } = await setup(t)
  const original = w.data.settings.executor
  const pickHere = () => ({ value: api('other-m'), checkedAt: p().extra[0].check.at, checkBind: p().checkBind })
  const old = pickHere()
  await w.command('chat-executor', { ...old, checkBind: 'changed' }, /配置或检测结果已变化/)
  await checkModel('other-m')
  await w.command('chat-executor', old, /配置或检测结果已变化/)
  assert.equal(w.data.chatTarget.model, 'chat-m')
  await w.command('chat-executor', pickHere())
  assert.equal(w.data.chatTarget.model, 'other-m')
  assert.deepEqual(w.data.settings.executor, original)
  assert.equal(seen.length, 0)
})
