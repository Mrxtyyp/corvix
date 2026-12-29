import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { openChat, say } from './helpers/chat.mjs'
import { chatReply, mockReview, until } from './helpers/harness.mjs'
import { call } from './helpers/agent.mjs'

const consult = (w, action, more = {}, error) => w.command('handoff', { action, ...more }, error)
const panel = (w) => w.data.handoff
const last = (w) => panel(w).records[0]
const approve = (w, preview = panel(w).preview.id, error) => consult(w, 'approve', { preview }, error)
const rowIds = (w, group) => panel(w).rows.filter((r) => r.group === group).map((r) => r.id)
function prepare(w, more = {}, error) {
  const { rev, returning, targets: [agent] } = panel(w)
  const dest = returning ? { record: last(w).id } : { agentId: agent?.id, agentRev: agent?.rev, bind: agent?.bind }
  return consult(w, 'prepare', { sourceRev: rev, ...dest, ids: [], note: '核对字段顺序', ...more }, error)
}
async function setup(t, answer = () => ({ content: '保留列顺序\n补充空值用例' })) {
  const ctx = await openChat(t, answer)
  const { w, profile, repo } = ctx
  const agent = { name: '架构复核', prompt: '检查兼容性', access: 'write', commands: true, directory: repo, skills: [],
    executor: { kind: 'api', profile, model: 'chat-m' } }
  await w.command('agent-profile', { action: 'save', profile: agent })
  await consult(w, 'open')
  return { ...ctx, agent }
}

test('只派发预览中的文本，取消为零，重复批准只调用一次，部分交回不进入对话，重启保留记录', async (t) => {
  const { w, h, seen, mock, key } = await setup(t, (body) =>
    body.tools ? { content: '之前的私有回复', reasoning_content: '私有推理' } : { content: '保留列顺序\n补充空值用例' })
  await consult(w, 'close')
  await say(w, '这里是私有历史')
  const dir = w.task().repo.workspace
  fs.writeFileSync(path.join(dir, 'columns.js'), '不应发送文件正文')
  await consult(w, 'open')
  const ids = rowIds(w, 'file')
  assert.equal(ids.length, 1)
  const before = seen.length
  await prepare(w, { ids })
  const old = panel(w).preview.id
  await consult(w, 'cancel', { preview: old })
  await approve(w, old, /失效/)
  assert.equal(seen.length, before)
  await prepare(w, { ids, body: '伪造内容', tools: ['run_command'] })
  const p = panel(w).preview
  assert.notEqual(p.id, old)
  const id = randomUUID()
  const command = { protocol: 1, id, type: 'handoff', task: w.task().id, epoch: w.data.epoch, action: 'approve', preview: p.id }
  const replies = []
  w.child.on('message', (m) => { if (m.id === id) replies.push(m.error) })
  w.child.send(command)
  w.child.send(command)
  await until(() => replies.length === 2)
  assert.ok(replies.every((error) => !error))
  await until(() => last(w)?.status === 'ready')
  await approve(w, p.id, /失效/)
  assert.equal(seen.length, before + 1)
  const req = mock.requests.at(-1)
  assert.equal(req.headers.authorization, 'Bearer ' + key)
  assert.equal(req.body, p.body)
  assert.equal(req.raw.length, p.bytes)
  assert.match(req.body, /columns.js/)
  assert.match(req.body, /检查兼容性/)
  assert.doesNotMatch(req.body, /私有|不应发送|伪造内容|run_command|tools|thread|skills|workspace/)
  assert.ok(!req.body.includes(dir) && !req.body.includes(key))
  assert.deepEqual(seen.at(-1).messages.map((m) => m.role), ['system', 'user'])
  assert.equal(last(w).usage.input, 100)
  const [a, b] = rowIds(w, 'reply')
  assert.ok(a && b)
  await prepare(w, { ids: [a], note: '' })
  assert.equal(panel(w).preview.text, '保留列顺序')
  await approve(w)
  assert.equal(last(w).status, 'returned')
  assert.equal(last(w).result.text, '保留列顺序')
  assert.equal(seen.length, before + 1)
  assert.equal(w.task().op, undefined)
  assert.ok(!JSON.stringify(w.data.chat).includes('保留列顺序'))
  assert.equal(fs.readFileSync(path.join(dir, 'columns.js'), 'utf8'), '不应发送文件正文')
  await w.close()
  const next = h.launch()
  await next.ready()
  await consult(next, 'open')
  assert.equal(last(next).result.text, '保留列顺序')
  assert.equal(panel(next).preview, undefined)
  assert.equal(seen.length, before + 1)
})

test('伪造编号、过期角色、密钥、越界路径及空选都不生成可发送的交接', async (t) => {
  const { w, key, seen } = await setup(t)
  for (const extra of [{ ids: ['foreign'] }, { note: '' }, { note: key }, { note: '../no' }, { bind: 'stale' }, { agentRev: 0 }]) {
    await prepare(w, extra, /./)
    assert.ok(!panel(w).preview)
  }
  await prepare(w)
  const old = panel(w).preview.id
  const a = w.data.agents[0]
  await w.command('agent-profile', { action: 'toggle', agentId: a.id, agentRev: a.rev, enabled: false })
  assert.equal(panel(w).targets.length, 0)
  assert.ok(!panel(w).preview)
  await approve(w, old, /失效/)
  assert.equal(seen.length, 0)
})

test('批准前改动工作树或更换密钥会作废预览，重启不保留批准入口', async (t) => {
  const { w, h, mock, profile, seen } = await setup(t)
  await prepare(w)
  const { id: old, hash } = panel(w).preview
  fs.writeFileSync(path.join(w.task().repo.workspace, 'new.txt'), '第二版')
  // 后台轮询可能先发现变化并撤回预览。用批准回包里的提示区分两条拒绝路径。
  const { data, error } = await approve(w, old, /来源已变化|预览已失效/)
  const current = data.handoff
  assert.notEqual(current.hash, hash)
  assert.equal(current.preview, undefined)
  if (current.notice) {
    assert.match(current.notice, /旧预览已失效/)
    assert.match(error, /预览已失效/)
  } else assert.match(error, /来源已变化/)
  assert.equal(seen.length, 0)
  await prepare(w)
  const another = panel(w).preview.id
  await w.command('settings', { action: 'save-profile', profile: { id: profile, name: '新配置', baseUrl: mock.base, model: 'chat-m' }, key: 'sk-local-' + randomUUID() })
  assert.ok(!panel(w).preview)
  await approve(w, another, /失效/)
  await w.close()
  const next = h.launch()
  await next.ready()
  await consult(next, 'open')
  await approve(next, another, /失效/)
  assert.equal(seen.length, 0)
})

test('在途重启只标记结果未知，核实后仅归档，既不重投也不恢复审批', async (t) => {
  let release
  const wait = new Promise((r) => (release = r))
  const { h, w, seen } = await setup(t, async () => { await wait; return { content: '迟到的结果' } })
  await prepare(w)
  const id = panel(w).preview.id
  await approve(w)
  try {
    await until(() => seen.length === 1)
    assert.equal(last(w).status, 'sending')
    await w.command('terminal',{action:'prepare'},/操作正在进行/)
    assert.ok(!w.data.terminal)
    await w.close()
    const next = h.launch()
    await next.ready()
    await consult(next, 'open')
    assert.equal(last(next).status, 'unknown')
    await approve(next, id, /失效/)
    await prepare(next, {}, /先核实/)
    await consult(next, 'archive', { record: id }, /确认/)
    await consult(next, 'archive', { record: id, confirm: true })
    assert.equal(last(next).previous, 'unknown')
    assert.equal(seen.length, 1)
  } finally { release() }
})

test('模型返回工具调用、凭据或非完整回复时不执行、不显示原文、不当作交付', async (t) => {
  let answer
  const { w, key, seen } = await setup(t, () => answer)
  for (answer of [call('read_file', {path: 'orders.csv'}), { content: '回显 ' + key }, { content: '' }]) {
    await prepare(w)
    await approve(w)
    await until(() => last(w).status !== 'sending')
    assert.equal(last(w).status, 'unknown')
    assert.equal(last(w).summary, undefined)
    assert.ok(!JSON.stringify(panel(w)).includes(key))
    await consult(w, 'archive', { record: last(w).id, confirm: true })
  }
  assert.equal(seen.length, 3)
})

test('协作主任务可交接；原任务占用、复验结果与写入权不转移', async (t) => {
  const { w, agent, seen } = await setup(t)
  const people = {}
  for (const name of ['dev','qa','arch']) {
    await w.command('agent-profile', { action: 'save', profile: { ...agent, name } })
    const { id, rev } = w.data.agents.at(-1)
    people[name] = { id, rev }
  }
  await w.command('team', { action: 'create', title: '校验导出', goal: '不丢列', note: '不扩展', conditions: ['保持原顺序'], limit: 1, people })
  const { id, stage } = w.data.teams[0]
  await consult(w, 'open', { task: id })
  await prepare(w, { ids: rowIds(w, 'goal') })
  await approve(w)
  await until(() => last(w)?.status === 'ready')
  await prepare(w, { ids: [rowIds(w, 'reply')[1]], note: '' })
  await approve(w)
  assert.equal(last(w).status, 'returned')
  assert.equal(w.data.teams[0].stage, stage)
  assert.equal(w.data.teams[0].turns.length, 0)
  assert.equal(w.task().team.closed, undefined)
  assert.equal(seen.length, 1)
  await w.command('team', { action: 'close', teamId: id, teamRev: w.data.teams[0].rev })
  assert.equal(panel(w).closed, true)
  await prepare(w, {}, /已结束/)
  assert.equal(last(w).result.text, '补充空值用例')
  assert.equal(seen.length, 1)
})

test('交接记录只先展示最近十条，按需加载更早记录，重开面板不删历史', async (t) => {
  const { w, h, seen } = await setup(t, () => ({ status: 403, text: '禁止' }))
  for (let i = 1; i <= 11; i++) {
    await prepare(w, { note: '核实第' + i + '次' })
    await approve(w)
    await until(() => last(w)?.status === 'failed')
  }
  assert.equal(panel(w).records.length, 10)
  assert.equal(panel(w).total, 11)
  assert.equal(last(w).text, '核实第11次')
  await consult(w, 'more')
  assert.equal(panel(w).records.at(-1).text, '核实第1次')
  await w.close()
  const next = h.launch()
  await next.ready()
  await consult(next, 'open')
  assert.equal(panel(next).records.length, 10)
  assert.equal(panel(next).total, 11)
  assert.equal(seen.length, 11)
})

test('中文相对路径只从工作树候选生成，拒绝伪造的路径前缀', async (t) => {
  const { w, seen } = await setup(t)
  const dir = w.task().repo.workspace
  fs.mkdirSync(path.join(dir, '文档'))
  fs.writeFileSync(path.join(dir, '文档', '核实.md'), '正文标记')
  await consult(w, 'open')
  await prepare(w, { note: '未跟踪：查看/srv/report.txt' }, /无效/)
  assert.equal(seen.length, 0)
  await prepare(w, { note: '', ids: rowIds(w, 'file') })
  await approve(w)
  await until(() => last(w)?.status === 'ready')
  assert.equal(seen[0].messages.at(-1).content, '未跟踪：文档/核实.md')
  assert.ok(!JSON.stringify(seen).includes('正文标记'))
})

test('变更源版本后迟到答复只可查阅，不能按新版本交回', async (t) => {
  let release
  const gate = new Promise((r) => (release = r))
  const { w, seen } = await setup(t, async () => { await gate; return { content: '之前版本的意见' } })
  await prepare(w)
  await approve(w)
  try {
    await until(() => seen.length === 1)
    await prepare(w, {}, /核实/)
    fs.writeFileSync(path.join(w.task().repo.workspace, 'change.txt'), '第二版')
    await w.command('refresh')
  } finally { release() }
  await until(() => last(w).status === 'ready')
  assert.equal(last(w).stale, true)
  assert.equal(panel(w).returning, false)
  assert.equal(w.task().handoffStatus, undefined)
  await prepare(w, { record: last(w).id }, /已变化/)
  assert.equal(seen.length, 1)
})

test('回传也需当前预览，重启和关闭窗口都不会把旧确认变为有效', async (t) => {
  const { h, w, seen } = await setup(t)
  await prepare(w)
  await approve(w)
  await until(() => last(w)?.status === 'ready')
  await prepare(w, { ids: rowIds(w, 'reply') })
  const preview = panel(w).preview.id
  await consult(w, 'close')
  await consult(w, 'open')
  await approve(w, preview, /失效/)
  await prepare(w, { ids: rowIds(w, 'reply') })
  const old = panel(w).preview.id
  await w.close()
  const next = h.launch()
  await next.ready()
  await consult(next, 'open')
  await approve(next, old, /失效/)
  assert.ok(panel(next).returning)
  assert.equal(last(next).result, undefined)
  await prepare(next, { ids: [rowIds(next, 'reply')[0]] })
  const fresh = panel(next).preview.id
  await approve(next)
  await approve(next, fresh, /失效/)
  assert.equal(seen.length, 1)
  assert.equal(last(next).status, 'returned')
})

test('服务拒绝时不重试，记录不保留原始错误或设置里的密钥', async (t) => {
  const { w, seen, key } = await setup(t, () => ({ status: 401, text: '服务端细节 ' + key }))
  await prepare(w)
  await approve(w)
  await until(() => last(w).status === 'failed')
  assert.match(last(w).error, /401/)
  assert.equal(seen.length, 1)
  assert.ok(!JSON.stringify(panel(w)).includes(key))
  assert.doesNotMatch(JSON.stringify(panel(w)), /服务端细节/)
})

test('未批准时停用岗位，再启用同一岗位也不恢复旧预览', async (t) => {
  const { w, seen } = await setup(t)
  const agent = panel(w).targets[0]
  await prepare(w)
  const p = panel(w).preview.id
  await w.command('agent-profile', { action: 'toggle', agentId: agent.id, agentRev: agent.rev, enabled: false })
  await w.command('agent-profile', { action: 'toggle', agentId: agent.id, agentRev: agent.rev + 1, enabled: true })
  await approve(w, p, /失效/)
  await prepare(w, { agentRev: agent.rev }, /变更/)
  assert.equal(seen.length, 0)
})

test('仅支持文本的接手服务使用自己的凭据和全新上下文，不能继承源服务、技能和工具', async (t) => {
  const { w, key, seen, agent } = await setup(t)
  const other = await mockReview(t, (raw) => ({ text: chatReply(raw.includes('交接只读') ? '核实输入' : 'OK') }))
  const second = 'sk-test-' + randomUUID()
  await w.command('settings', { action: 'save-profile', profile: { name: '纯文本', model: 'text-only', baseUrl: other.base }, key: second })
  const profile = w.data.settings.profiles.find((p) => p.model === 'text-only').id
  await w.command('settings', { action: 'check-profile', profile, confirm: true })
  const status = () => w.data.settings.profiles.find((p) => p.id === profile).check
  await until(() => status() && status().stage !== '检测中')
  assert.ok(status().ok && !status().tools)
  await w.command('agent-profile', { action: 'save', profile: { ...agent, name: '文本岗', executor: { kind: 'api', profile, model: 'text-only' } } })
  const to = panel(w).targets.find((x) => x.name === '文本岗')
  await w.command('agent-start', { agentId: to.id, agentRev: to.rev }, /工具调用/)
  const n = other.requests.length
  await prepare(w, { agentId: to.id, agentRev: to.rev, bind: to.bind })
  await approve(w)
  await until(() => last(w)?.status === 'ready')
  const r = other.requests.at(-1)
  assert.equal(other.requests.length, n + 1)
  assert.equal(r.headers.authorization, 'Bearer ' + second)
  assert.ok(!JSON.stringify(r.headers).includes(key) && !r.body.includes(key) && !r.body.includes(second))
  assert.equal(JSON.parse(r.body).model, 'text-only')
  assert.equal(seen.length, 0)
})

test('新保存的密钥命中预览时收回许可，不把遮蔽前的材料发给服务', async (t) => {
  const { w, mock, seen } = await setup(t)
  const note = 'sk-temp-' + randomUUID()
  const marker = 'demo-' + randomUUID()
  await prepare(w, { note }, /敏感/)
  await prepare(w, { note: marker })
  const id = panel(w).preview.id
  await w.command('settings', { action: 'save-profile', profile: { name: '新服务', model: 'other', baseUrl: mock.base }, key: marker })
  assert.ok(!JSON.stringify(panel(w)).includes(marker))
  await approve(w, id, /失效/)
  assert.equal(seen.length, 0)
})

test('岗位提示词不适合交接时明确指出应修改岗位，预览不发送也不回显正文', async (t) => {
  const { w, agent, seen } = await setup(t)
  const current = panel(w).targets[0]
  await w.command('agent-profile', { action: 'save', agentId: current.id, agentRev: current.rev,
    profile: { ...agent, prompt: '- 核对表头顺序' } })
  const r = await prepare(w, {}, /岗位提示词/)
  assert.ok(!r.error.includes('核对表头顺序'))
  assert.ok(!panel(w).preview)
  assert.equal(seen.length, 0)
})
