// 项目对话用 Codex（A8b）：同一个会话跨进程接续，每轮单独指定沙箱，越界由用户决定。Codex 是替身，不调用真实服务。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { decideOn, waitPending } from './helpers/agent.mjs'
import { idle, items, openChat, say } from './helpers/chat.mjs'
import { harness, makeRepo, until } from './helpers/harness.mjs'

async function open(t, vars = {}) {
  const h = harness(t, { vars })
  const w = h.launch()
  await w.ready()
  const repo = makeRepo(t)
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  const rpc = (name) => h.calls().filter((c) => c.rpc === name).map((c) => c.params)
  return { h, w, repo, rpc }
}
const last = (w) => items(w, 'assistant').at(-1)?.text
const gone = (pid) =>
  until(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  })

test('同一个会话多轮接续，重启后也记得；每轮单独指定沙箱、断网、由用户审批', async (t) => {
  const { h, w, repo, rpc } = await open(t)
  assert.equal(w.data.chatTarget.kind, 'codex')
  await say(w, '记住青柠')
  await say(w, '暗号是什么')
  assert.equal(last(w), '你让我记住的是 青柠')
  assert.equal(rpc('thread/start').length, 1)
  assert.equal(rpc('thread/resume').length, 1)
  assert.deepEqual(rpc('turn/start').map((p) => p.input[0].text), ['记住青柠', '暗号是什么'], '接续时不重复发历史')
  for (const p of rpc('turn/start')) {
    assert.deepEqual(p.sandboxPolicy, { type: 'readOnly', networkAccess: false })
    assert.deepEqual([p.approvalPolicy, p.approvalsReviewer], ['never', 'user'])
  }
  await w.command('chat-access', { access: 'write' })
  await say(w, '写 hello.txt 你好')
  const p = rpc('turn/start').at(-1)
  assert.deepEqual(p.sandboxPolicy, { type: 'workspaceWrite', writableRoots: [w.task().repo.workspace], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true })
  assert.deepEqual([p.approvalPolicy, p.approvalsReviewer], ['on-request', 'user'])
  assert.equal(fs.readFileSync(path.join(w.task().repo.workspace, 'hello.txt'), 'utf8'), '你好\n')
  assert.ok(!fs.existsSync(path.join(repo, 'hello.txt')))
  assert.equal(w.task().state, '有改动')
  assert.deepEqual(items(w, 'step').at(-1).files, [{ path: 'hello.txt', action: 'create' }])
  assert.deepEqual(w.task().operations.map((o) => o.usage.input), [100, 100, 100], '只算本轮用量，不算会话累计')
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  await say(w2, '还记得暗号是什么吗')
  assert.equal(last(w2), '你让我记住的是 青柠')
  // 密钥和多余的环境变量不会进 Codex。
  for (const c of h.calls()) assert.ok(!c.env.some((k) => k.startsWith('CORVIX_')))
})

test('只读讨论：沙箱挡住写入；工作树不变', async (t) => {
  const { w } = await open(t)
  await say(w, '写 x.txt 1')
  const s = items(w, 'step').at(-1)
  assert.deepEqual([s.title, s.status, s.exit], ['echo 1 > x.txt', 'failed', 1])
  assert.ok(!fs.existsSync(path.join(w.task().repo.workspace, 'x.txt')))
  assert.equal(w.task().changed, false)
})

test('越出沙箱：显示完整命令，由用户决定；拒绝不执行，批准只管这一次', async (t) => {
  const { h, w } = await open(t)
  const outside = path.join(h.dir, 'outside.txt')
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '越界' })
  await waitPending(w, 'escalate')
  assert.equal(w.task().op.pending.cmd, "/bin/zsh -lc 'touch " + outside + "'", '显示原文')
  await decideOn(w, 'reject')
  await idle(w)
  assert.ok(!fs.existsSync(outside))
  assert.equal(items(w, 'step').at(-1).status, 'declined')
  await w.command('chat-send', { text: '越界' })
  await waitPending(w, 'escalate')
  await decideOn(w, 'approve')
  await idle(w)
  assert.ok(fs.existsSync(outside))
  await w.command('chat-send', { text: '越界' })
  await waitPending(w, 'escalate')
  await w.command('stop')
  await idle(w)
  assert.deepEqual(w.task().operations.slice(0, 2).map((o) => o.decisions[0].approved), [false, true])
})

test('Corvix 不支持的请求一律不放行', async (t) => {
  const { h, w } = await open(t)
  await w.command('chat-access', { access: 'write' })
  await say(w, '表单')
  assert.equal(last(w), '好了')
  const threads = JSON.parse(fs.readFileSync(path.join(h.dir, 'threads.json'), 'utf8'))
  assert.deepEqual(Object.values(threads)[0].refused, ['decline', 'error'])
  assert.equal(items(w, 'note').filter((x) => /不支持的操作，已拒绝/.test(x.text)).length, 2)
})

test('插话进入正在运行的一轮；停止会中断并补记没做完的步骤；之后可以接着做', async (t) => {
  const { w, rpc } = await open(t)
  await w.command('chat-send', { text: '慢' })
  await until(() => w.task().op?.step?.includes('sleep'))
  await w.command('chat-send', { text: '不用等' })
  await idle(w)
  assert.equal(last(w), '那就不等了')
  assert.deepEqual(items(w, 'user').map((x) => x.text), ['慢', '不用等'])
  assert.equal(w.data.chat.retry, false)
  await w.command('chat-send', { text: '慢' })
  await until(() => w.task().op?.step?.includes('sleep'))
  await w.command('stop')
  await idle(w)
  assert.equal(w.task().operations.at(-1).phase, '已停止')
  assert.equal(rpc('turn/interrupt').length, 1)
  assert.equal(items(w, 'step').at(-1).status, 'interrupted')
  assert.equal(w.data.chat.retry, true)
  await say(w, undefined, { retry: true })
  assert.equal(rpc('turn/start').at(-1).input[0].text, '请继续刚才没有完成的部分。', '已送达的消息不重发')
})

test('这一轮失败：原因显示在对话里；会话接不上时新开会话并带上之前的对话', async (t) => {
  const { h, w, rpc } = await open(t)
  await say(w, '记住青柠')
  await say(w, '失败')
  assert.match(items(w, 'note').map((x) => x.text).join('|'), /Codex 本轮失败 · 额度用完了/)
  assert.equal(w.data.chat.retry, true)
  // 会话记录丢了。
  fs.writeFileSync(path.join(h.dir, 'threads.json'), '{}')
  await say(w, '接着说')
  assert.match(items(w, 'note').map((x) => x.text).join('|'), /原来的 Codex 会话接不上了 · .*已新开会话，并带上之前的对话/)
  const text = rpc('turn/start').at(-1).input[0].text
  assert.match(text, /【用户】记住青柠[\s\S]*【助手】好了[\s\S]*用户现在说：\n\n失败\n\n接着说$/, '没有答复的那句也带上')
  assert.equal(rpc('thread/start').length, 2)
  await say(w, '再说')
  assert.equal(rpc('turn/start').at(-1).input[0].text, '再说', '新会话之后照常接续')
})

for (const [mode, reason] of [['reviewer', /没有接受“由用户审批”/], ['wide', /沙箱与要求不符/], ['net', /沙箱与要求不符（readOnly，可联网或未说明）/]])
  test('Codex 没按要求设置（' + mode + '）：不发送消息', async (t) => {
    const { w, rpc } = await open(t, { FAKE_CODEX_APP: mode })
    await say(w, '你好')
    assert.match(items(w, 'note').map((x) => x.text).join('|'), reason)
    assert.equal(rpc('turn/start').length, 0)
    assert.equal(w.data.chat.retry, true)
  })

test('Codex 中途退出：如实报错，不当成正常结束', async (t) => {
  const { w } = await open(t, { FAKE_CODEX_APP: 'crash' })
  await say(w, '你好')
  assert.equal(w.task().operations.at(-1).phase, '非零退出')
  assert.match(items(w, 'note').map((x) => x.text).join('|'), /提前退出/)
  assert.equal(w.data.chat.retry, true)
})

test('调度器断开：Codex 进程跟着退出；重开后核实，再接着聊', async (t) => {
  const { h, w } = await open(t)
  await w.command('chat-send', { text: '慢' })
  await until(() => w.task().op?.step?.includes('sleep'))
  const { pid, child } = w.task().op
  await w.close()
  await gone(pid)
  await gone(child)
  const w2 = h.launch()
  await w2.ready()
  if (w2.task().op) await w2.command('verify')
  await idle(w2)
  await say(w2, '还在吗')
  assert.equal(last(w2), '好了')
})

test('模型服务和 Codex 中途互换：各自补上没看过的部分，历史都合法', async (t) => {
  const { w, h, seen, profile } = await openChat(t, () => ({ content: '模型服务的回答' }))
  const codex = () => w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'cli', tool: 'codex', cliId: 'codex' } })
  const grant = () => w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '第一问')
  await codex()
  await w.command('chat-send', { text: '第二问' }, /还没有同意/)
  await grant()
  await say(w, '第二问')
  const starts = () => h.calls().filter((c) => c.rpc === 'turn/start').map((c) => c.params.input[0].text)
  assert.match(starts()[0], /【用户】第一问\n\n【助手】模型服务的回答[\s\S]*用户现在说：\n\n第二问$/)
  await w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'api', profile } })
  await grant()
  await say(w, '第三问')
  const sent = seen.at(-1).messages.slice(1)
  assert.deepEqual([...sent.slice(0, 2), sent[3]].map((m) => [m.role, m.content]), [['user', '第一问'], ['assistant', '模型服务的回答'], ['user', '第三问']])
  assert.match(sent[2].content, /由 Codex 回答的部分[\s\S]*【用户】第二问\n\n【助手】好了$/)
  await codex()
  await grant()
  await say(w, '第四问')
  assert.match(starts()[1], /【用户】第三问\n\n【助手】模型服务的回答[\s\S]*第四问$/)
  assert.ok(!starts()[1].includes('第一问'), '看过的不重复带')
})

test('密钥：回显、日志和投影里都遮住；对话运行中保存的也一样', async (t) => {
  const later = 'sk-later-' + randomUUID()
  const { h, w } = await open(t)
  await say(w, '记住' + later)
  await say(w, '暗号是什么')
  assert.ok(last(w).includes(later))
  await w.command('settings', { action: 'save-profile', profile: { name: '甲', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key: later })
  assert.ok(!JSON.stringify(w.data).includes(later))
  for (const d of fs.readdirSync(path.join(h.root, 'runs'))) for (const f of fs.readdirSync(path.join(h.root, 'runs', d))) assert.ok(!fs.readFileSync(path.join(h.root, 'runs', d, f), 'utf8').includes(later), f)
  await say(w, '暗号是什么')
  assert.equal(last(w), '你让我记住的是 ***')
  assert.ok(!JSON.stringify(w.data).includes(later))
})

test('等待批准时保存了命令里的密钥：只能拒绝，沙箱外的命令没有执行', async (t) => {
  const { h, w } = await open(t)
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '越界' })
  await waitPending(w, 'escalate')
  // 用命令里本来就有的一段路径当作“刚保存的密钥”。
  const part = path.basename(h.dir) + '/outside.txt'
  await w.command('settings', { action: 'save-profile', profile: { name: '甲', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key: part })
  assert.equal(w.task().op.masked, w.task().op.pending.id)
  assert.ok(!w.task().op.pending.cmd.includes(part))
  await w.command('agent-decide', { pending: w.task().op.pending.id, decision: 'approve' }, /只能拒绝/)
  await decideOn(w, 'reject')
  await idle(w)
  assert.ok(!fs.existsSync(path.join(h.dir, 'outside.txt')))
})

const mode = (h, m) => fs.writeFileSync(path.join(h.dir, 'app-mode'), m)
const notes = (w) => items(w, 'note').map((x) => x.text).join('|')

test('R 复核反例：返回的可写目录按真实位置判断，越出工作树就不发送消息', async (t) => {
  const { h, w, rpc } = await open(t)
  await w.command('chat-access', { access: 'write' })
  const wt = w.task().repo.workspace
  const outside = path.join(path.dirname(wt), 'beside')
  fs.mkdirSync(outside)
  fs.mkdirSync(path.join(wt, 'src'))
  fs.symlinkSync(outside, path.join(wt, 'link'))
  const bad = { 外部目录: outside, 含上级目录段: wt + '/../beside', 指到外面的链接: path.join(wt, 'link'), 相对路径: 'src', 不存在: path.join(wt, 'none') }
  for (const [name, dir] of Object.entries(bad)) {
    mode(h, 'roots:' + JSON.stringify([path.join(wt, 'src'), dir]))
    await say(w, name)
    assert.match(items(w, 'note').at(-2).text, /沙箱与要求不符/, name)
    assert.equal(rpc('turn/start').length, 0, name)
  }
  mode(h, 'roots:' + JSON.stringify([wt, path.join(wt, 'src')]))
  await say(w, '正常')
  assert.equal(rpc('turn/start').length, 1)
  assert.match(rpc('turn/start')[0].input[0].text, /^外部目录\n\n[\s\S]*正常$/, '没送达的那几条照样补上')
})

const answers = (h) => Object.values(JSON.parse(fs.readFileSync(path.join(h.dir, 'threads.json'), 'utf8')))[0].answers
test('并发审批：一个一个问，决定各管各的', async (t) => {
  const { h, w } = await open(t)
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '并发' })
  await waitPending(w, 'escalate')
  const first = w.task().op.pending
  assert.match(first.cmd, /cx-一/)
  await decideOn(w, 'reject')
  await until(() => w.task().op?.pending && w.task().op.pending.id !== first.id)
  assert.match(w.task().op.pending.cmd, /cx-二/)
  await w.command('agent-decide', { pending: first.id, decision: 'approve' }, /已处理或已失效/)
  await decideOn(w, 'approve')
  await idle(w)
  assert.deepEqual(answers(h), ['decline', 'accept'])
})

test('R 复核反例：排队期间步骤已经结束，不再拿给用户，也不会放行', async (t) => {
  const { h, w } = await open(t)
  await w.command('chat-access', { access: 'write' })
  mode(h, 'second-done')
  await w.command('chat-send', { text: '并发' })
  await waitPending(w, 'escalate')
  await decideOn(w, 'approve')
  await idle(w)
  assert.deepEqual(answers(h), ['accept', 'decline'])
  assert.equal(w.task().operations.at(-1).decisions.length, 1, '第二个没有出现过')
})

test('R 复核反例：展示之后步骤才结束，请求撤回，迟到的批准无效，不影响另一个', async (t) => {
  const { h, w } = await open(t)
  await w.command('chat-access', { access: 'write' })
  mode(h, 'shown-done')
  await w.command('chat-send', { text: '并发' })
  await waitPending(w, 'escalate')
  const first = w.task().op.pending.id
  await until(() => w.task().op?.pending?.id !== first)
  await w.command('agent-decide', { pending: first, decision: 'approve' }, /已处理或已失效/)
  await waitPending(w, 'escalate')
  await decideOn(w, 'approve')
  await idle(w)
  assert.deepEqual(answers(h), ['decline', 'accept'])
})

test('R 复核反例：接续时返回另一个会话，不向它发任何消息', async (t) => {
  const { h, w, rpc } = await open(t)
  await say(w, '记住青柠')
  mode(h, 'swap')
  await say(w, '暗号是什么')
  assert.match(notes(w), /返回了另一个会话，已停止，没有发送消息/)
  assert.equal(rpc('turn/start').length, 1)
  assert.ok(!JSON.stringify(w.data).includes('别人的秘密'))
  mode(h, '')
  await say(w, undefined, { retry: true })
  assert.equal(last(w), '你让我记住的是 青柠')
})

for (const [m, what] of [['thread-ask', '会话'], ['turn-ask', '轮次'], ['item-ask', '步骤']])
  test('R 复核反例：审批请求的' + what + '对不上，自动拒绝，不拿给用户', async (t) => {
    const { h, w } = await open(t)
    await w.command('chat-access', { access: 'write' })
    mode(h, m)
    await say(w, '越界')
    assert.match(notes(w), /不属于当前这一轮的审批请求，已自动拒绝/)
    assert.equal(items(w, 'step').at(-1).status, 'declined')
    assert.ok(!fs.existsSync(path.join(h.dir, 'outside.txt')))
    assert.equal(w.task().operations.at(-1).decisions, undefined)
  })

test('R 复核反例：旧轮次的回复不混进来；旧轮次的结束通知不会提前结束本轮', async (t) => {
  const { h, w, rpc } = await open(t)
  mode(h, 'old-item')
  await say(w, '你好')
  assert.deepEqual(items(w, 'assistant').map((x) => x.text), ['好了'])
  mode(h, 'old-done')
  await w.command('chat-send', { text: '慢' })
  await until(() => w.task().op?.step?.includes('sleep'))
  await new Promise((r) => setTimeout(r, 300))
  assert.ok(w.task().op, '还在运行')
  await w.command('stop')
  await idle(w)
  assert.equal(rpc('turn/interrupt').length, 1)
})

test('R 复核反例：受理后、存盘前崩溃：重试时补上原消息，不丢', async (t) => {
  const { h, w, rpc } = await open(t)
  await say(w, '第一句')
  mode(h, 'crash')
  await say(w, '记住青柠')
  assert.equal(w.data.chat.retry, true)
  mode(h, '')
  await say(w, undefined, { retry: true })
  assert.match(notes(w), /上一条消息没有存进 Codex 会话，这次一起补上/)
  const text = rpc('turn/start').at(-1).input[0].text
  assert.match(text, /^记住青柠\n\n（上一轮中途断开了/)
  assert.ok(!text.includes('第一句'), '看过的不重复')
  await say(w, '暗号是什么')
  assert.equal(last(w), '你让我记住的是 青柠')
  assert.equal(rpc('turn/start').at(-1).input[0].text, '暗号是什么')
  assert.equal(rpc('thread/start').length, 1)
})

test('R 复核反例：存盘后崩溃：核实过就不重复发原消息，已有的回复也不当成没看过', async (t) => {
  const { h, w, rpc } = await open(t)
  mode(h, 'crash-saved')
  await say(w, '记住青柠')
  assert.equal(last(w), '已经记下了')
  mode(h, '')
  await say(w, undefined, { retry: true })
  assert.match(rpc('turn/start').at(-1).input[0].text, /^请继续刚才没有完成的部分。\n\n（上一轮中途断开了/)
  // 连着断两次，也只补真正缺的。
  mode(h, 'crash')
  await say(w, '第二句')
  mode(h, 'crash')
  await say(w, '第三句')
  mode(h, '')
  await say(w, '暗号是什么')
  const text = rpc('turn/start').at(-1).input[0].text
  assert.match(text, /^第二句\n\n第三句\n\n暗号是什么/)
  assert.equal(last(w), '你让我记住的是 青柠')
})

test('R 复核反例：没法核实上一条有没有存进去：新开会话并带上全部对话，写明原因', async (t) => {
  const { h, w, rpc } = await open(t)
  await say(w, '第一句')
  mode(h, 'crash')
  await say(w, '记住青柠')
  mode(h, 'nolist')
  await say(w, '暗号是什么')
  assert.match(notes(w), /没法确认上一条消息有没有存进原来的 Codex 会话。已新开会话，并带上之前的对话/)
  assert.equal(rpc('thread/start').length, 2)
  assert.match(rpc('turn/start').at(-1).input[0].text, /【用户】第一句\n\n【助手】好了[\s\S]*记住青柠\n\n暗号是什么/)
  assert.equal(last(w), '你让我记住的是 青柠')
})

test('R 复核反例：崩溃后中间换成模型服务聊过，再换回来，两边都不缺', async (t) => {
  const { w, h, seen, profile } = await openChat(t, () => ({ content: '模型服务的回答' }))
  const use = async (value) => {
    await w.command('settings', { action: 'set-role', role: 'executor', value })
    await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  }
  const codex = { kind: 'cli', tool: 'codex', cliId: 'codex' }
  await use(codex)
  await say(w, '第一句')
  mode(h, 'crash')
  await say(w, '第二句')
  await use({ kind: 'api', profile })
  await say(w, '第三句')
  const sent = seen.at(-1).messages.slice(1).map((m) => m.content)
  assert.match(sent[0], /由 Codex 回答的部分[\s\S]*【用户】第一句\n\n【助手】好了$/)
  assert.deepEqual(sent.slice(1), ['第二句', '第三句'])
  mode(h, '')
  await use(codex)
  await say(w, '第四句')
  const text = h.calls().filter((c) => c.rpc === 'turn/start').at(-1).params.input[0].text
  assert.match(text, /【用户】第二句\n\n【用户】第三句\n\n【助手】模型服务的回答[\s\S]*用户现在说：\n\n第四句/)
  assert.ok(!text.includes('第一句'))
})

test('Codex 下一轮文字只在确认后交给原对话执行器，撤回和取消许可均不启动', async t => {
  const { w, rpc } = await open(t)
  const queue = (action, fields = {}, error) => w.command('next-turn', { action, queueRev:w.task().queueRev ?? 0, ...fields }, error)
  await queue('add', {text:'只读核对下一轮'})
  const item = w.task().nextMessages[0].id
  await queue('prepare', {item})
  const p = w.data.nextPreview
  assert.equal(p.kind,'codex')
  assert.equal(p.billing,'Codex 登录账户')
  assert.equal(p.access,'read')
  await queue('cancel',{preview:p.id})
  await queue('approve',{item,preview:p.id,confirm:true},/失效/)
  assert.equal(rpc('turn/start').length,0)
  await queue('prepare',{item})
  await queue('approve',{item,preview:w.data.nextPreview.id,confirm:true})
  await idle(w)
  assert.equal(rpc('turn/start').length,1)
  assert.match(JSON.stringify(rpc('turn/start')[0].input), /只读核对下一轮/)
  assert.equal(w.task().nextCount,0)
})
