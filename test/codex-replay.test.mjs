// Codex 接口变化的离线回放（#64）：缺字段、不支持的方法、乱序和认不出的通知。全部由替身回放，不启动真实 Codex。
// 兼容矩阵见 docs/product/codex-compatibility.md。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { idle, items, say } from './helpers/chat.mjs'
import { fakeCodex, harness, makeRepo, until } from './helpers/harness.mjs'

async function open(t, options) {
  const h = harness(t, options)
  const w = h.launch()
  await w.ready()
  const repo = makeRepo(t)
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  const rpc = (name) => h.calls().filter((c) => c.rpc === name).map((c) => c.params)
  const replay = (x) => fs.writeFileSync(path.join(h.dir, 'app-mode'), x ? 'replay:' + JSON.stringify(x) : '')
  return { h, w, rpc, replay }
}
const last = (w) => items(w, 'assistant').at(-1)?.text
const notes = (w) => items(w, 'note').map((x) => x.text).join('|')

for (const [field, write, why] of [
  ['approvalsReviewer', false, /没有接受“由用户审批”/],
  ['sandbox', false, /沙箱与要求不符/],
  ['sandbox.type', false, /沙箱与要求不符/],
  ['sandbox.networkAccess', false, /沙箱与要求不符（readOnly，可联网或未说明）/],
  ['sandbox.writableRoots', true, /沙箱与要求不符（workspaceWrite）/],
  ['thread.id', false, /没有返回会话编号/],
])
  test('回放 · 新会话的返回里没有 ' + field + '：无法确认就不发送，恢复后可以重试', async (t) => {
    const { w, rpc, replay } = await open(t)
    if (write) await w.command('chat-access', { access: 'write' })
    replay({ omit: { 'thread/start': [field] } })
    await say(w, '记住青柠')
    assert.equal(rpc('turn/start').length, 0)
    assert.match(notes(w), why)
    assert.match(notes(w), /没有发送消息/)
    replay()
    await say(w, '再来')
    assert.equal(rpc('turn/start').length, 1)
    assert.equal(last(w), '好了')
  })

test('回放 · 接着旧会话时权限字段不全：不向旧会话发送，也不改用新会话绕过', async (t) => {
  const { w, rpc, replay } = await open(t)
  await say(w, '记住青柠')
  for (const field of ['approvalsReviewer', 'sandbox', 'sandbox.networkAccess']) {
    replay({ omit: { 'thread/resume': [field] } })
    await say(w, '是什么')
  }
  assert.deepEqual([rpc('thread/start').length, rpc('thread/resume').length, rpc('turn/start').length], [1, 3, 1])
  replay()
  await say(w, '暗号是什么')
  assert.equal(last(w), '你让我记住的是 青柠')
})

for (const [method, sent] of [['initialize', 0], ['thread/start', 0], ['turn/start', 1]])
  test('回放 · 这个版本不支持 ' + method + '：这一轮失败，提示里写明是哪个接口', async (t) => {
    const { w, rpc, replay } = await open(t)
    replay({ deny: [method] })
    await say(w, '你好')
    assert.equal(rpc('turn/start').length, sent)
    assert.match(notes(w), new RegExp('Codex 本轮失败 · .*' + method + '.*method not found'))
    assert.equal(last(w), undefined)
    replay()
    await say(w, '你好')
    assert.equal(last(w), '好了')
  })

test('回放 · 不支持接续旧会话：说明原因，新开会话并带上之前的对话', async (t) => {
  const { w, rpc, replay } = await open(t)
  await say(w, '记住青柠')
  replay({ deny: ['thread/resume'] })
  await say(w, '继续')
  assert.match(notes(w), /会话接不上了 · .*thread\/resume.*已新开会话/)
  assert.equal(rpc('thread/start').length, 2)
  assert.match(rpc('turn/start').at(-1).input[0].text, /记住青柠[^]*继续/)
})

test('回放 · 手选路径同址升级：重启后缺失和未登录不发请求，恢复后只接续一次', async t => {
  // 设置页会同时检测其他工具。显式禁用另一个工具，避免从宿主查找。
  const { w, h } = await open(t, { env: { CORVIX_CLAUDE_PATH: '/dev/null' } })
  const dir = path.join(h.dir, '手选 目录')
  fs.mkdirSync(dir)
  const log = path.join(dir, 'calls.ndjson')
  const install = (version, login = 'ok') => fakeCodex(dir, {
    FAKE_CODEX_RECORD: log, FAKE_CODEX_VERSION: version, FAKE_CODEX_LOGIN: login,
  })
  const rpc = method => fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
    .filter(c => c.rpc === method).map(c => c.params)
  const bin = install('1.0.0-test')
  await w.command('settings', { action: 'save-cli', cliId: 'codex', path: bin, models: [] })
  const { bind } = w.data.chatTarget
  assert.equal(w.data.chatTarget.granted, false)
  await w.command('chat-grant', { bind })
  await say(w, '记住青柠')
  assert.equal(w.task().operations.at(-1).tool.version, 'codex-cli 1.0.0-test')
  await w.close()
  fs.unlinkSync(bin)
  const next = h.launch()
  await next.ready()
  const check = async status => {
    await next.command('settings', { action: 'detect' })
    const detected = next.data.settings.clis.codex
    assert.equal(detected.status, status)
    assert.equal(next.data.chatTarget.bind, bind)
    return detected
  }
  await check('missing')
  await next.command('chat-send', { text: '文件已移走', bind }, /未找到 Codex/)
  assert.equal(install('2.0.0-test', 'out'), bin)
  assert.equal((await check('login-unknown')).version, 'codex-cli 2.0.0-test')
  await next.command('chat-send', { text: '尚未登录', bind }, /登录状态未知/)
  assert.equal(next.task().operations.length, 1)
  assert.deepEqual(items(next, 'user').map(x => x.text), ['记住青柠'])
  assert.equal(rpc('turn/start').length, 1)
  install('2.0.0-test')
  await check('runnable')
  await say(next, '暗号是什么')
  assert.equal(last(next), '你让我记住的是 青柠')
  assert.deepEqual(next.task().operations.map(o => [o.tool.path, o.tool.version]), [
    [bin, 'codex-cli 1.0.0-test'], [bin, 'codex-cli 2.0.0-test'],
  ])
  assert.deepEqual([rpc('thread/start').length, rpc('thread/resume').length], [1, 1])
  const turns = rpc('turn/start')
  assert.equal(turns.length, 2)
  assert.equal(turns[0].threadId, turns[1].threadId)
  assert.deepEqual(turns.map(p => p.input[0].text), ['记住青柠', '暗号是什么'])
  for (const p of turns) assert.deepEqual(p.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.equal(h.calls().filter(c => c.rpc).length, 0, '不能退回自动查找的工具')
})

test('回放 · 重启后接口降级：接续失败只重建一次，接口恢复后接着新会话', async t => {
  const { h, w, rpc, replay } = await open(t)
  await say(w, '记住青柠')
  await w.close()
  replay({ deny: ['thread/resume'] })
  const next = h.launch()
  await next.ready()
  await say(next, '继续')
  assert.match(notes(next), /会话接不上了.*thread\/resume.*已新开会话/)
  assert.deepEqual([rpc('thread/start').length, rpc('turn/start').length], [2, 2])
  const turns = rpc('turn/start')
  assert.notEqual(turns[0].threadId, turns[1].threadId)
  assert.match(turns[1].input[0].text, /记住青柠[^]*继续/)
  replay()
  await say(next, '第三轮')
  assert.equal(rpc('thread/start').length, 2)
  assert.equal(rpc('turn/start').length, 3)
  assert.equal(rpc('turn/start')[2].threadId, turns[1].threadId)
  assert.equal(rpc('turn/start')[2].input[0].text, '第三轮')
})

for (const reason of ['不接受 excludeTurns', '不支持查询历史轮次'])
  test('回放 · 存盘后断开再重启，' + reason + '，只重建一次，恢复后不重复发送', async t => {
    const { h, w, rpc, replay } = await open(t)
    await say(w, '第一句')
    fs.writeFileSync(path.join(h.dir, 'app-mode'), 'crash-saved')
    await say(w, '记住青柠')
    assert.equal(last(w), '已经记下了')
    assert.equal(w.data.chat.retry, true)
    await w.close()
    const strict = reason === '不接受 excludeTurns'
    replay(strict ? { rejectExcludeTurns: true } : { deny: ['thread/turns/list'] })
    const next = h.launch()
    await next.ready()
    assert.equal(rpc('turn/start').length, 2, '重开不应自动重发')
    await say(next, '继续核对')
    assert.match(notes(next), strict ? /会话接不上了.*thread\/resume.*excludeTurns.*已新开会话/ : /没法确认上一条消息.*已新开会话/)
    assert.equal(last(next), '好了')
    const [first, broken, restored] = rpc('turn/start')
    assert.equal(first.threadId, broken.threadId)
    assert.notEqual(restored.threadId, broken.threadId)
    assert.equal(rpc('thread/start').length, 2)
    assert.equal(rpc('thread/resume').at(-1).excludeTurns, true)
    assert.deepEqual(rpc('thread/turns/list').map(p => p.threadId), strict ? [] : [broken.threadId])
    const history = restored.input[0].text
    assert.match(history, /【用户】第一句[^]*【助手】好了[^]*【用户】记住青柠[^]*【助手】已经记下了[^]*继续核对/)
    for (const message of ['第一句', '记住青柠', '已经记下了', '继续核对']) assert.equal(history.split(message).length, 2)
    replay()
    await say(next, '恢复后只发这一句')
    assert.deepEqual(rpc('thread/resume').map(p => p.threadId), [first.threadId, broken.threadId, restored.threadId])
    assert.equal(rpc('thread/start').length, 2)
    const turns = rpc('turn/start')
    assert.equal(turns.length, 4)
    assert.equal(turns.at(-1).threadId, restored.threadId)
    assert.equal(turns.at(-1).input[0].text, '恢复后只发这一句')
    assert.deepEqual(rpc('initialize').map(p => p.capabilities.experimentalApi), [false, false, false, false])
    for (const p of turns) assert.deepEqual(p.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  })

// 界面只显示最近一部分记录。这里直接核对替身收到的重建背景和当前消息。
for (const [size, mode] of [
  [60000, { rejectExcludeTurns: true }],
  [60001, { deny: ['thread/turns/list'] }],
  [78000, { historyPage: 'missing' }],
  [78000, { historyPage: 'found' }],
]) {
  const found = mode.historyPage === 'found'
  test('回放 · 长历史 ' + size + '，' + (found ? '首页已确认存盘就只发新问题' : '重启重建后只保留最近背景'), async t => {
    const { h, w, rpc, replay } = await open(t)
    const broken = '记住青柠'
    const prompt = '用户这次的问题😀'.padEnd(19996, '答') + '本轮结束'
    assert.equal(prompt.length, 20000)
    const history = rows => [...rows.map(s => '【用户】' + s + '\n\n【助手】好了'), '【用户】' + broken + '\n\n【助手】已经记下了'].join('\n\n')
    const rows = ['最早一段', '第二段😀', '第三段', '第四段']
    const width = Math.floor((size - history(rows).length) / rows.length)
    for (let n = 0; n < rows.length; n++) rows[n] += '甲乙丙丁'[n].repeat(width)
    rows[3] += '末'.repeat(size - history(rows).length)
    assert.equal(history(rows).length, size)
    for (const text of rows) await say(w, text)
    fs.writeFileSync(path.join(h.dir, 'app-mode'), 'crash-saved')
    await say(w, broken)
    assert.equal(last(w), '已经记下了')
    assert.equal(w.data.chat.retry, true)
    await w.close()

    replay(mode)
    const next = h.launch()
    await next.ready()
    assert.equal(rpc('turn/start').length, 5)
    const previous = rpc('turn/start').at(-1).threadId
    await say(next, prompt)
    assert.equal(last(next), '好了')
    const turns = rpc('turn/start')
    assert.equal(turns.length, 6)
    const current = turns.at(-1)
    assert.deepEqual(rpc('thread/turns/list'), mode.rejectExcludeTurns ? [] : [{ threadId: previous, limit: 50 }])
    assert.equal(current.threadId === previous, found)
    const text = current.input[0].text
    const [background, request] = found ? ['', text] : text.split('\n\n以上是背景。用户现在说：\n\n')
    assert.equal(current.input.length, 1)
    assert.ok(request?.startsWith(prompt + '\n\n（上一轮中途断开了'))
    assert.equal(text.split(prompt).length, 2)
    if (found) {
      assert.doesNotMatch(text, /青柠|已经记下了|更早的部分已省略/)
    } else {
      const marker = '（更早的部分已省略）…'
      const intro = '下面是这个对话里你还没看到的部分，供你了解背景：\n\n'
      assert.ok(background.startsWith(intro))
      const body = background.slice(intro.length)
      assert.equal(body.startsWith(marker), size > 60000)
      const tail = body.slice(size > 60000 ? marker.length : 0)
      assert.equal(tail.length, 60000)
      assert.ok(tail === history(rows).slice(size - 60000))
      for (const once of ['记住青柠', '已经记下了']) assert.equal(text.split(once).length, 2)
      if (mode.historyPage) assert.match(notes(next), /没法确认上一条消息.*已新开会话/)
    }
    replay()
    await say(next, '后续一句')
    assert.equal(rpc('thread/start').length, found ? 1 : 2)
    const final = rpc('turn/start')
    assert.equal(final.length, 7)
    assert.equal(final.at(-1).threadId, current.threadId)
    assert.equal(final.at(-1).input[0].text, '后续一句')
    assert.equal(items(next, 'user').filter(row => row.text === prompt).length, 1)
    for (const p of final) assert.deepEqual(p.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  })
}

test('回放 · 截断的 JSON 和普通文本混入迟到回执，只交付有效回复一次', async t => {
  const { w, rpc, replay } = await open(t)
  replay({ lateReceipt: true, inject: ['{"method":"item/completed","params":', '工具启动提示'] })
  await say(w, '记住青柠')
  assert.match(notes(w), /无法识别的输出/)
  assert.deepEqual(items(w, 'assistant').map(x => x.text), ['好了'])
  assert.equal(w.task().operations.at(-1).phase, '正常退出')
  replay()
  await say(w, '暗号是什么')
  assert.equal(last(w), '你让我记住的是 青柠')
  assert.equal(rpc('thread/start').length, 1)
  assert.equal(rpc('turn/start').length, 2)
})

test('回放 · 结束通知缺轮次编号，不提前完成，人工停止后能接着聊', async t => {
  const { w, rpc, replay } = await open(t)
  replay({ inject: [JSON.stringify({ method: 'turn/completed', params: { threadId: '$T', turn: { status: 'completed' } } })] })
  await w.command('chat-send', { text: '慢' })
  await until(() => w.task().op?.step?.includes('sleep'))
  assert.equal(last(w), '我先跑一条慢命令')
  await w.command('stop')
  await idle(w)
  assert.equal(w.task().operations.at(-1).phase, '已停止')
  assert.equal(rpc('turn/interrupt').length, 1)
  assert.equal(rpc('turn/start').length, 1)
  replay()
  await say(w, '记住青柠')
  assert.equal(last(w), '好了')
  assert.equal(rpc('turn/start').length, 2)
})

test('回放 · 回执最后才到：先到的回复和结束通知仍归到这一轮，只记一次', async (t) => {
  const { w, replay } = await open(t)
  replay({ lateReceipt: true })
  await say(w, '记住青柠')
  assert.deepEqual(items(w, 'assistant').map((x) => x.text), ['好了'])
  assert.equal(w.task().operations.at(-1).phase, '正常退出')
})

test('回放 · 别的会话和旧轮次迟到的结果不混进当前对话，也不提前结束本轮', async (t) => {
  const { w, replay } = await open(t)
  const done = (threadId, turnId, text) => [
    { method: 'item/completed', params: { threadId, turnId, item: { id: 'x', type: 'agentMessage', text } } },
    { method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed', error: { message: text } } } },
  ].map((x) => JSON.stringify(x))
  replay({ inject: [...done('thread-other', '$R', '别的会话'), ...done('$T', 'turn-old', '旧轮次'), ...done('thread-other', 'turn-old', '都不对')] })
  await say(w, '记住青柠')
  assert.deepEqual(items(w, 'assistant').map((x) => x.text), ['好了'])
  assert.doesNotMatch(notes(w), /别的会话|旧轮次|都不对/)
  assert.equal(w.task().operations.at(-1).phase, '正常退出')
})

for (const [name, line] of [
  ['步骤开始缺 item', { method: 'item/started', params: { threadId: '$T', turnId: '$R' } }],
  ['步骤结束缺 item', { method: 'item/completed', params: { threadId: '$T', turnId: '$R' } }],
  ['用量缺 tokenUsage', { method: 'thread/tokenUsage/updated', params: { threadId: '$T', turnId: '$R' } }],
  ['用量缺 total', { method: 'thread/tokenUsage/updated', params: { threadId: '$T', turnId: '$R', tokenUsage: {} } }],
  ['通知缺 params', { method: 'item/started' }],
  ['新增的通知', { method: 'item/somethingNew', params: { threadId: '$T', turnId: '$R', extra: 1 } }],
  ['不是对象', null],
])
  test('回放 · ' + name + '：不影响这一轮的回复', async (t) => {
    const { w, h, replay } = await open(t)
    replay({ inject: [JSON.stringify(line)] })
    await say(w, '记住青柠')
    assert.equal(last(w), '好了', notes(w))
    assert.equal(w.task().operations.at(-1).phase, '正常退出')
    // 能认出方法名的残缺通知要写明是哪一个。
    if (/缺 (item|t)/.test(name)) assert.match(notes(w), new RegExp('缺少字段.*' + line.method))
    replay()
    await say(w, '暗号是什么')
    assert.equal(last(w), '你让我记住的是 青柠')
    assert.ok(h.calls().length)
  })

test('回放 · 审批请求缺字段：自动拒绝，不拿给用户', async (t) => {
  const { w, replay } = await open(t)
  await w.command('chat-access', { access: 'write' })
  replay({ inject: ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].flatMap((method, i) => [JSON.stringify({ id: 'a' + i, method }), JSON.stringify({ id: 'b' + i, method, params: { threadId: '$T', turnId: '$R' } })]) })
  await say(w, '你好')
  assert.equal(items(w, 'note').filter((x) => /不属于当前这一轮的审批请求，已自动拒绝/.test(x.text)).length > 0, true, notes(w))
  assert.equal(last(w), '好了')
})

test('回放 · method 不是非空字符串：拒绝该消息但继续完成本轮', async (t) => {
  const { w, replay } = await open(t)
  replay({ inject: [JSON.stringify({ id: 'bad-method', method: { name: 'invalid' } })] })
  await say(w, '你好')
  assert.match(notes(w), /method 必须是非空字符串/)
  assert.equal(last(w), '好了')
  assert.equal(w.task().operations.at(-1).phase, '正常退出')
})

test('回放 · 受理后没有返回轮次编号：如实报错并退出，不留下进程', async (t) => {
  const { w, replay } = await open(t)
  replay({ omit: { 'turn/start': ['turn'] } })
  await w.command('chat-send', { text: '你好' })
  await until(() => w.task().op?.pid)
  const pid = w.task().op.pid
  await idle(w)
  assert.match(notes(w), /turn\/start.*缺少字段/)
  await until(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  })
  assert.equal(last(w), undefined)
})

for (const field of ['turn', 'turn.id'])
  test('回放 · 开始一轮缺少 ' + field + '：如实报错并退出，不标记已交付', async (t) => {
    const { w, replay } = await open(t)
    replay({ omit: { 'turn/start': [field] } })
    await w.command('chat-send', { text: '你好' })
    await until(() => w.task().op?.pid)
    const pid = w.task().op.pid
    await idle(w)
    assert.match(notes(w), /turn\/start.*缺少字段/)
    assert.doesNotMatch(notes(w), /delivered: true/)
    await until(() => {
      try {
        process.kill(pid, 0)
        return false
      } catch {
        return true
      }
    })
    assert.equal(last(w), undefined)
  })
