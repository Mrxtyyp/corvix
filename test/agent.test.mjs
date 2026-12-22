// A7：内置智能体端到端。模型服务是回环模拟，按脚本发起工具调用；不调用真实服务。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { harness, makeRepo, mockReview, newTask, until } from './helpers/harness.mjs'

const chat = (message) =>
  JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } })
const call = (name, args) => ({ content: null, tool_calls: [{ id: 'call-' + name + '-' + randomUUID().slice(0, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] })

// 同一个模拟服务既回答远程检测（echo_number），也按脚本扮演智能体。
function service(script, { tools = true } = {}) {
  return (body) => {
    const b = JSON.parse(body)
    if (!b.tools) return { text: chat({ content: 'OK' }) }
    if (b.tools.some((t) => t.function.name === 'echo_number')) {
      if (!tools) return { text: chat({ content: '我不会调用工具' }) }
      if (b.messages.some((m) => m.role === 'tool')) return { text: chat({ content: '收到 7' }) }
      return { text: chat(call('echo_number', { n: 7 })) }
    }
    const turn = b.messages.filter((m) => m.role === 'assistant').length
    return { text: chat(script[turn] ?? call('finish', { summary: '脚本结束' })) }
  }
}

async function setup(t, script, opts = {}) {
  const key = 'sk-agent-' + randomUUID()
  const mock = await mockReview(t, service(script, opts))
  const repo = makeRepo(t)
  const h = harness(t, { env: opts.env ?? {} })
  const w = h.launch()
  await newTask(w, repo)
  await w.command('settings', { action: 'save-profile', profile: { name: '模拟服务', baseUrl: mock.base, model: 'agent-m' }, key })
  const id = w.data.settings.profiles[0].id
  await w.command('settings', { action: 'check-profile', profile: id, confirm: true })
  await until(() => w.data.settings.profiles[0].check && w.data.settings.profiles[0].check.stage !== '检测中')
  await w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'api', profile: id } })
  return { key, mock, h, w, repo }
}
const agentRequests = (mock) => mock.requests.filter((r) => !r.body.includes('echo_number') && r.body.includes('"tools"')).map((r) => r.body)

test('完整流程：读取 → .env 被排除 → 提出补丁 → 批准写入 → 提出命令 → 批准运行 → 结束；密钥不落盘', async (t) => {
  const { key, mock, h, w, repo } = await setup(t, [
    call('read_file', { path: 'orders.csv' }),
    call('read_file', { path: '.env' }),
    call('propose_patch', { summary: '新建备注文件', files: [{ path: 'notes.txt', action: 'create', content: 'hello\n' }] }),
    call('run_command', { cmd: '/bin/cat', args: ['notes.txt'], purpose: '核对内容' }),
    call('finish', { summary: '已新建 notes.txt，并用 cat 核对' }),
  ])
  assert.equal(w.data.settings.profiles[0].check.tools, true)
  await w.command('preview', { item: 'implement' })
  assert.equal(w.task().preview.tool.name, 'agent')
  await w.command('approve')
  const ws = () => w.task().repo.workspace
  await until(() => w.task().op?.pending?.kind === 'patch')
  const patch = w.task().op.pending
  assert.equal(patch.files[0].path, 'notes.txt')
  assert.match(patch.files[0].diff, /\+hello/)
  assert.equal(fs.existsSync(path.join(ws(), 'notes.txt')), false, '批准前不写')
  await w.command('agent-decide', { pending: patch.id, decision: 'approve' })
  // 同一个请求不能批准两次。
  await w.command('agent-decide', { pending: patch.id, decision: 'approve' }, /已处理或已失效/)
  await until(() => w.task().op?.pending?.kind === 'command')
  const cmd = w.task().op.pending
  assert.equal(cmd.cmd, '/bin/cat')
  assert.equal(fs.readFileSync(path.join(ws(), 'notes.txt'), 'utf8'), 'hello\n')
  await w.command('agent-decide', { pending: cmd.id, decision: 'approve' })
  await until(() => !w.task().op)
  const op = w.task().operations.at(-1)
  assert.equal(op.lastMessage, '已新建 notes.txt，并用 cat 核对')
  assert.equal(w.task().state, '待复核')
  assert.ok(!fs.existsSync(path.join(repo, 'notes.txt')), '源仓库不变')
  const sent = agentRequests(mock)
  assert.ok(sent.some((b) => b.includes('凭据类文件默认排除')), '.env 的读取被拒绝并告知模型')
  const toolResults = sent.flatMap((b) => JSON.parse(b).messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content)))
  assert.ok(toolResults.some((r) => r.code === 0 && r.stdout === 'hello\n'), '命令输出回传给模型')
  assert.equal(mock.requests.filter((r) => r.headers.authorization === 'Bearer ' + key).length, mock.requests.length)
  assert.ok(!JSON.stringify(w.data).includes(key))
  for (const e of fs.readdirSync(h.root, { recursive: true, withFileTypes: true }))
    if (e.isFile()) assert.ok(!fs.readFileSync(path.join(e.parentPath, e.name)).includes(key), e.name)
})

test('拒绝补丁：工作区不变，模型收到拒绝', async (t) => {
  const { mock, w } = await setup(t, [
    call('propose_patch', { summary: '新建备注文件', files: [{ path: 'notes.txt', action: 'create', content: 'hello\n' }] }),
    call('finish', { summary: '补丁被拒绝，没有修改' }),
  ])
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await until(() => w.task().op?.pending?.kind === 'patch')
  await w.command('agent-decide', { pending: w.task().op.pending.id, decision: 'reject' })
  await until(() => !w.task().op)
  assert.equal(fs.existsSync(path.join(w.task().repo.workspace, 'notes.txt')), false)
  assert.ok(agentRequests(mock).some((b) => b.includes('\\"rejected\\":true')))
  assert.equal(w.task().operations.at(-1).lastMessage, '补丁被拒绝，没有修改')
})

test('等待批准时停止：不再发请求，进程退出后记为已停止', async (t) => {
  const { mock, w } = await setup(t, [call('propose_patch', { summary: 'x', files: [{ path: 'notes.txt', action: 'create', content: 'x\n' }] })])
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await until(() => w.task().op?.pending?.kind === 'patch')
  const before = agentRequests(mock).length
  await w.command('stop')
  await until(() => !w.task().op)
  assert.match(w.task().operations.at(-1).phase, /停止/)
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(agentRequests(mock).length, before)
  assert.equal(fs.existsSync(path.join(w.task().repo.workspace, 'notes.txt')), false)
})

test('服务不支持工具调用：拒绝用内置智能体实施', async (t) => {
  const { w } = await setup(t, [], { tools: false })
  assert.equal(w.data.settings.profiles[0].check.tools, false)
  await w.command('preview', { item: 'implement' }, /支持工具调用/)
})

test('R 复核反例：工具调用检测严格核对——缺编号、参数不对、后续回答为空，都只能用于复核', async (t) => {
  const { createRequire } = await import('node:module')
  const review = createRequire(import.meta.url)('../runtime/review.cjs')
  for (const [name, first, second] of [
    ['缺编号', { content: null, tool_calls: [{ type: 'function', function: { name: 'echo_number', arguments: '{"n":7}' } }] }, { content: 'ok' }],
    ['参数不是 JSON', { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'echo_number', arguments: '{n:7' } }] }, { content: 'ok' }],
    ['后续回答为空', call('echo_number', { n: 7 }), { content: '   ' }],
  ]) {
    const mock = await mockReview(t, (body) => ({ text: chat(JSON.parse(body).messages.some((m) => m.role === 'tool') ? second : first) }))
    const r = await review.probeTools({ url: mock.base + '/chat/completions', model: 'm', key: 'sk-probe-12345678' })
    assert.equal(r.tools, false, name)
  }
})

test('R 复核反例：预览后改了模型服务的模型：批准被拒，不发任何请求', async (t) => {
  const { mock, w } = await setup(t, [call('finish', { summary: 'x' })])
  await w.command('preview', { item: 'implement' })
  const id = w.data.settings.profiles[0].id
  await w.command('settings', { action: 'save-profile', profile: { id, name: '模拟服务', baseUrl: w.data.settings.profiles[0].baseUrl, model: 'other-m' } })
  const before = agentRequests(mock).length
  await w.command('approve', {}, /预览后变了/)
  assert.equal(agentRequests(mock).length, before)
})

test('R 复核反例：任务目标里出现已保存的密钥：拒绝建任务', async (t) => {
  const { key, w, repo } = await setup(t, [])
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'repo', path: repo, title: 't', goal: '请用这个 key：' + key, conditions: ['c'] }, /出现了已保存的密钥/)
})

async function start(t, script, opts) {
  const ctx = await setup(t, script, opts)
  await ctx.w.command('preview', { item: 'implement' })
  await ctx.w.command('approve')
  return ctx
}
const waitPending = (w, kind) => until(() => w.task().op?.pending?.kind === kind)
const decideOn = (w, decision) => w.command('agent-decide', { pending: w.task().op.pending.id, decision })
const toolResults = (mock) => agentRequests(mock).flatMap((b) => JSON.parse(b).messages.filter((m) => m.role === 'tool').map((m) => m.content))

test('R 复核反例：补丁差异超过展示上限直接拒绝，不进入待批准', async (t) => {
  const { mock, w } = await start(t, [
    call('propose_patch', { summary: '大文件', files: [{ path: 'big.txt', action: 'create', content: 'x'.repeat(21000) }] }),
    call('finish', { summary: '补丁太大被拒' }),
  ])
  await until(() => !w.task().op)
  assert.ok(toolResults(mock).some((c) => c.includes('无法完整展示')))
  assert.equal(fs.existsSync(path.join(w.task().repo.workspace, 'big.txt')), false)
  assert.ok(!w.task().events.some((e) => e.title.includes('提出补丁，等待批准')))
})

test('R 复核反例：补丁部分写入失败后暂停；选择停止就不再发请求，用户的文件保留', async (t) => {
  const { mock, w } = await start(t, [
    call('propose_patch', { summary: '两个文件', files: [{ path: 'a.txt', action: 'create', content: 'A\n' }, { path: 'b.txt', action: 'create', content: 'B\n' }] }),
    call('finish', { summary: '不应到这里' }),
  ])
  await waitPending(w, 'patch')
  fs.writeFileSync(path.join(w.task().repo.workspace, 'b.txt'), '用户自己的内容\n')
  await decideOn(w, 'approve')
  await waitPending(w, 'conflict')
  const before = agentRequests(mock).length
  assert.deepEqual(w.task().op.pending.results.map((r) => r.status), ['written', 'not-written'])
  await decideOn(w, 'reject')
  await until(() => !w.task().op)
  assert.equal(agentRequests(mock).length, before, '停止后没有下一轮请求')
  assert.equal(fs.readFileSync(path.join(w.task().repo.workspace, 'b.txt'), 'utf8'), '用户自己的内容\n')
  const d = w.task().operations.at(-1).decisions.find((x) => x.kind === 'patch')
  assert.deepEqual(d.files.map((f) => f.path), ['a.txt', 'b.txt'])
  assert.deepEqual(d.results.map((r) => r.status), ['written', 'not-written'])
})

test('R 复核反例：等待批准时调度器断开：智能体立刻结束，不再发请求', async (t) => {
  const { mock, w } = await start(t, [call('propose_patch', { summary: 'x', files: [{ path: 'n.txt', action: 'create', content: 'x\n' }] })])
  await waitPending(w, 'patch')
  const pid = w.task().op.pid
  const before = agentRequests(mock).length
  await w.close()
  await until(() => {
    try {
      process.kill(pid, 0)
      return false
    } catch {
      return true
    }
  }, 8000)
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(agentRequests(mock).length, before)
})

test('R 复核反例：命令超时结束整个进程组（含后台子进程）；随后到达时长上限暂停，选择停止', async (t) => {
  const marker = path.join(tempMarker(t), 'late.txt')
  const { w } = await start(
    t,
    [call('run_command', { cmd: '/bin/sh', args: ['-c', `(sleep 3; echo late > '${marker}') & sleep 30`], purpose: '模拟卡住的命令' })],
    { env: { CORVIX_AGENT_LIMITS: JSON.stringify({ wallMs: 2500 }) } },
  )
  await waitPending(w, 'command')
  assert.equal(w.task().op.pending.args.length, 2)
  await decideOn(w, 'approve')
  await waitPending(w, 'limit')
  assert.match(w.task().op.pending.reason, /时长上限/)
  assert.ok(w.task().events.some((e) => e.title.includes('（超时）')))
  await decideOn(w, 'reject')
  await until(() => !w.task().op)
  await new Promise((r) => setTimeout(r, 3500))
  assert.equal(fs.existsSync(marker), false, '同组的后台子进程也已结束')
})

test('token 上限：暂停后选择继续，再给一份额度，任务照常完成', async (t) => {
  const { w } = await start(t, [call('read_file', { path: 'orders.csv' }), call('read_file', { path: 'orders.csv' }), call('finish', { summary: '完成' })], {
    env: { CORVIX_AGENT_LIMITS: JSON.stringify({ tokens: 150 }) },
  })
  await waitPending(w, 'limit')
  assert.match(w.task().op.pending.reason, /token 上限/)
  await decideOn(w, 'approve')
  await until(() => !w.task().op)
  assert.equal(w.task().operations.at(-1).lastMessage, '完成')
})

test('命令改了文件：先刷新版本，再进入下一步；参数超过上限直接拒绝', async (t) => {
  const { mock, w } = await start(t, [
    call('run_command', { cmd: '/bin/echo', args: Array.from({ length: 51 }, (_, i) => 'a' + i), purpose: '参数太多' }),
    call('run_command', { cmd: '/bin/sh', args: ['-c', 'echo made > made.txt'], purpose: '生成文件' }),
    call('propose_patch', { summary: 'x', files: [{ path: 'n.txt', action: 'create', content: 'x\n' }] }),
  ])
  await waitPending(w, 'command')
  assert.ok(toolResults(mock).some((c) => c.includes('超过 50 个')))
  const before = w.task().versions.length
  await decideOn(w, 'approve')
  await waitPending(w, 'patch')
  assert.ok(w.task().versions.length > before, '下一步之前版本已刷新')
  await w.command('stop')
  await until(() => !w.task().op)
})

function tempMarker(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(process.env.TMPDIR || '/tmp'), 'cx-mark-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
