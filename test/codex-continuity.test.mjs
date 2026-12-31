// 组合检查：旧会话重开后工具升级、登录过期、接口降级和恢复。所有请求只到本地替身。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import codex from '../runtime/codex.cjs'
import { idle, items, say } from './helpers/chat.mjs'
import { fakeCodex, harness, makeRepo, until } from './helpers/harness.mjs'

test('重建背景在代理对中间截断时不留下半个字符，也不挤掉当前问题和中断提醒', () => {
  const ask = '本轮😀'.padEnd(20000, '末')
  const prefix = '（更早的部分已省略）…'
  for (const n of [59997, 59998, 59999, 60000]) {
    const tail = '甲'.repeat(n)
    const body = codex.conversationText([{ kind:'assistant', text:'旧段落😀'+tail }, { kind:'user', text:ask }], true)
    const start = body.indexOf(prefix)
    assert.ok(start >= 0)
    const background = body.slice(start + prefix.length, body.indexOf('\n\n以上是背景'))
    assert.ok(background.isWellFormed())
    assert.ok(background.length <= 60000)
    assert.ok(background === (n < 59999 ? (n === 59997 ? '落' : '') + '😀' : '') + tail)
    assert.ok(body.endsWith(codex.conversationText([{kind:'user',text:ask}],true)))
  }
})

test('同址升级后登录失效不消耗消息，恢复并降级时只重建一次，再次重开只发本轮', async t => {
  const h = harness(t, { env: { CORVIX_CLAUDE_PATH: path.join(import.meta.dirname,'missing-claude.exe') } })
  const repo = makeRepo(t)
  const dir = path.join(h.dir, '手选 工具')
  fs.mkdirSync(dir)
  const record = path.join(dir, 'calls.ndjson')
  const install = (version, login = 'ok') => fakeCodex(dir, {
    FAKE_CODEX_RECORD: record, FAKE_CODEX_VERSION: version, FAKE_CODEX_LOGIN: login,
  })
  const rpc = method => fs.readFileSync(record, 'utf8').trim().split('\n').map(JSON.parse)
    .filter(row => row.rpc === method).map(row => row.params)
  const bin = install('1.0.0-test')
  const one = h.launch()
  await one.ready()
  await one.command('settings', { action:'save-cli', cliId:'codex', path:bin, models:[] })
  await one.command('open-repo', {path:repo})
  await one.command('new', {item:'chat', path:repo})
  const { bind } = one.data.chatTarget
  await one.command('chat-grant', {bind})
  await say(one, '第一问')
  await say(one, '第二问')
  const first = rpc('turn/start')
  assert.equal(first.length, 2)
  assert.equal(first[0].threadId, first[1].threadId)
  assert.equal(first[1].input[0].text, '第二问')
  await one.close()

  const next = h.launch()
  await next.ready()
  await next.command('settings', {action:'detect'})
  assert.equal(next.data.settings.clis.codex.status, 'runnable')
  // 刻意不刷新：上一次“可用”不能代替发送前的登录检查。
  assert.equal(install('2.0.0-test','out'), bin)
  await next.command('chat-send', {text:'未授权样例',bind}, /登录状态未知/)
  assert.equal(next.task().operations.length, 2)
  assert.deepEqual(items(next,'user').map(r => r.text), ['第一问','第二问'])
  assert.equal(rpc('turn/start').length, 2)
  assert.equal(rpc('thread/resume').length, 1)
  await next.command('settings', {action:'detect'})
  assert.equal(next.data.settings.clis.codex.status, 'login-unknown')
  assert.equal(install('2.0.0-test'), bin)
  const control = path.join(dir,'app-mode')
  fs.writeFileSync(control, 'replay:{"deny":["thread/resume"]}')
  await next.command('settings', {action:'detect'})
  assert.equal(next.data.settings.clis.codex.status, 'runnable')
  await say(next, '第三问')
  const rebuilt = rpc('turn/start')[2]
  assert.notEqual(rebuilt.threadId, first[0].threadId)
  for (const word of ['第一问','第二问','第三问']) assert.equal(rebuilt.input[0].text.split(word).length,2)
  assert.doesNotMatch(rebuilt.input[0].text,/未授权样例/)
  assert.ok(items(next,'note').some(r => /会话接不上了.*已新开会话/.test(r.text)))
  await next.close()

  fs.writeFileSync(control, '')
  const last = h.launch()
  await last.ready()
  assert.equal(rpc('turn/start').length, 3)
  assert.equal(last.data.chatTarget.bind, bind)
  await say(last, '第四问')
  const turns = rpc('turn/start')
  assert.equal(turns.length, 4)
  assert.equal(turns[3].threadId, rebuilt.threadId)
  assert.equal(turns[3].input[0].text,'第四问')
  assert.equal(rpc('thread/start').length, 2)
  assert.equal(rpc('thread/resume').length, 3)
  for (const p of turns) assert.deepEqual(p.sandboxPolicy, {type:'readOnly',networkAccess:false})
  assert.deepEqual(last.task().operations.map(o => o.tool.version),
    ['1.0.0-test','1.0.0-test','2.0.0-test','2.0.0-test'].map(v => 'codex-cli '+v))
  assert.equal(h.calls().filter(c => c.rpc).length, 0)
})

test('旧接口拒绝中断时，重复停止只请求一次，退出后仍可继续对话', async t => {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  const repo = makeRepo(t)
  await w.command('open-repo', {path:repo})
  await w.command('new', {item:'chat', path:repo})
  await w.command('chat-grant', {bind:w.data.chatTarget.bind})
  const control = path.join(h.dir, 'app-mode')
  fs.writeFileSync(control, 'replay:{"deny":["turn/interrupt"]}')
  await w.command('chat-send', {text:'慢'})
  await until(() => w.task().op?.step?.includes('sleep'))
  const active = w.task().op
  await w.command('stop')
  await w.command('stop')
  assert.equal(w.task().op?.id, active.id)
  assert.equal(w.task().op?.stopping, true)
  await idle(w)
  assert.equal(w.task().operations.at(-1).phase, '已停止')
  assert.equal(h.calls().filter(c => c.rpc === 'turn/interrupt').length, 1)
  assert.equal(h.calls().filter(c => c.rpc === 'turn/start').length, 1)
  fs.writeFileSync(control, '')
  await say(w, '记住青柠')
  assert.equal(items(w,'assistant').at(-1).text, '好了')
  assert.equal(h.calls().filter(c => c.rpc === 'turn/start').length, 2)
})

// Windows 作业宿主会等待整棵树退出。这里针对 macOS 包装进程先退出的窗口，用既有替身精确控制收尾时机。
for (const scene of ['正常收尾','重启待核实','版本变化','失败回执']) {
  test('普通对话进程组晚退 · ' + scene, { skip: process.platform === 'win32' }, async t => {
    const h = harness(t, {vars:{ FAKE_CODEX_APP: scene === '失败回执' ? 'team-drain-fail' : 'team-drain' }})
    const repo = makeRepo(t)
    let w = h.launch()
    await w.ready()
    await w.command('open-repo', {path:repo})
    await w.command('new', {item:'chat', path:repo})
    await w.command('chat-grant', {bind:w.data.chatTarget.bind})
    const release = () => fs.writeFileSync(path.join(h.dir,'release-check'), '')
    try {
      await w.command('chat-send', {text:'只读核对'})
      await until(() => w.task().op?.observation?.group === true)
      const { id, generation, teamExit } = w.task().op
      const valid = scene !== '失败回执'
      assert.equal(!!teamExit, valid)
      assert.equal(w.task().operations.length, 0)
      if (scene === '重启待核实') {
        await w.close()
        w = h.launch()
        await w.ready()
        await w.command('verify', { generation:generation+1 }, /占用已改变/)
        await w.command('verify')
        assert.equal(w.task().op.id, id)
      }
      if (scene === '版本变化') fs.appendFileSync(path.join(w.task().repo.workspace, 'orders.csv'), 'B,2\n')
      release()
      if (scene !== '正常收尾') {
        await until(() => w.task().op?.observation?.group === false)
        assert.equal(w.task().operations.length, 0)
        await w.command('verify')
      }
      await idle(w)
      const ok = scene === '正常收尾' || scene === '重启待核实'
      assert.equal(w.task().operations.length, 1)
      assert.equal(w.task().operations[0].phase, ok ? '正常退出' : '已核实退出 · 原结果未知')
      if (ok) assert.equal(w.task().operations[0].toolExit, 0)
      assert.equal(h.calls().filter(c => c.rpc === 'turn/start').length, 1)
    } finally { release() }
  })
}
