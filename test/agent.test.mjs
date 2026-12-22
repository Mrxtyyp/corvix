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
  const h = harness(t)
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
