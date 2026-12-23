import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { call, openChat } from './helpers/chat.mjs'
import { waitPending, decideOn } from './helpers/agent.mjs'
import { harness, until } from './helpers/harness.mjs'

const board = (w) => w.data.teams[0]
const team = (w, action, extra, error) => w.command('team', {
  teamId: board(w)?.id, teamRev: board(w)?.rev, action, ...extra,
}, error)
const approve = (w, error) => team(w, 'approve', { preview: board(w).preview.id }, error)
const done = (w) => until(() => board(w).turns.length > 0 && board(w).turns.every((x) => !x.active))
async function run(w, extra = {}) {
  await team(w, 'prepare', extra)
  await approve(w)
  await done(w)
}
const delivered = { content: '订单导出已完成\n[交付]' }
const passed = { content: '核对了验收条件\n[通过]' }
const role = (b) => b.messages[0].content.split('职责为').at(-1).trim()
async function setup(t, answer = (b) => role(b) === 'dev' ? delivered : passed) {
  const ctx = await openChat(t, answer)
  const { w, repo, profile } = ctx
  const people = {}
  for (const name of ['dev', 'qa', 'arch']) {
    await w.command('agent-profile', { action: 'save', profile: {
      name, prompt: '职责为' + name, access: 'write', commands: true, directory: repo,
      executor: { kind: 'api', profile, model: 'chat-m' },
    } })
    const { id, rev } = w.data.agents.at(-1)
    people[name] = { id, rev }
  }
  const plan = { title: '订单导出', goal: '导出订单明细', note: '不要合并', conditions: ['保留原顺序'], limit: 1, people }
  const create = (extra, error) => team(w, 'create', { ...plan, ...extra }, error)
  return { ...ctx, create, people }
}

test('计划先确认，测试和架构并行只读，返工仅带问题，重新复验后才可人工结束', async (t) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let first = true
  const { w, create, seen } = await setup(t, async (b) => {
    if (role(b) === 'dev') return delivered
    await gate
    if (role(b) === 'qa' && first) {
      first = false
      return { content: '缺少空订单用例\n[返工]' }
    }
    return { content: role(b) + ' 独立记录\n[通过]' }
  })
  await create()
  assert.equal(board(w).status, '待开始')
  await team(w, 'accept', {}, /尚未/)
  await w.command('chat-send', { text: '绕过' }, /任务中心/)
  await team(w, 'prepare')
  assert.equal(seen.length, 0)
  const old = board(w).preview
  await approve(w)
  await done(w)
  assert.equal(board(w).stage, 'check', JSON.stringify(board(w)))
  await team(w, 'approve', { preview: old.id }, /失效/)
  await team(w, 'prepare')
  assert.equal(board(w).preview.packets.length, 2)
  await approve(w)
  try {
    await until(() => seen.length === 3)
    assert.equal(board(w).turns.filter((x) => x.active).length, 2)
    for (const r of seen.slice(1)) {
      assert.deepEqual(r.tools.map((tool) => tool.function.name).sort(), ['list_dir', 'read_file', 'search'])
      assert.match(r.messages.at(-1).content, /订单导出已完成/)
      assert.doesNotMatch(JSON.stringify(r), /独立记录|缺少空订单用例/)
    }
    await team(w, 'close', {}, /任务状态/)
  } finally { release() }
  await done(w)
  assert.equal(board(w).stage, 'repair')
  await run(w)
  assert.match(seen[3].messages.at(-1).content, /缺少空订单用例/)
  assert.doesNotMatch(seen[3].messages.at(-1).content, /arch 独立记录/)
  await run(w)
  assert.equal(board(w).stage, 'accept')
  await team(w, 'accept')
  assert.equal(board(w).status, '已完成')
  assert.equal(board(w).round, 2)
  assert.equal(seen.length, 6)
  await team(w, 'prepare', {}, /已结束/)
})

test('重复岗位、过期岗位、敏感字段、超出返工上限均拒绝；预览取消不发请求', async (t) => {
  const { w, create, people, seen, key } = await setup(t)
  await create({ people: { ...people, qa: people.dev } }, /不同/)
  await create({ goal: key }, /密钥/)
  await create({ limit: 4 }, /上限/)
  await create()
  await team(w, 'prepare')
  await team(w, 'cancel', { preview: board(w).preview.id })
  assert.equal(board(w).preview, undefined)
  await team(w, 'prepare')
  await w.command('agent-profile', { action: 'toggle', agentId: people.dev.id, agentRev: people.dev.rev, enabled: false })
  await approve(w, /已停用/)
  assert.equal(seen.length, 0)
})

test('工作树漂移后不沿用派发许可或验收结论，未知消息不能冒充交付', async (t) => {
  const { w, create, seen } = await setup(t)
  await create()
  const file = path.join(w.task().repo.workspace, 'orders.csv')
  await team(w, 'prepare')
  const prev = board(w).preview.id
  fs.appendFileSync(file, 'B,2\n')
  await team(w, 'approve', { preview: prev }, /变化|失效/)
  assert.equal(seen.length, 0)
  await run(w)
  await team(w, 'prepare')
  assert.ok(board(w).preview.packets.every((p) => p.text.includes('+B,2')))
  await approve(w)
  await done(w)
  assert.equal(board(w).stage, 'accept')
  fs.appendFileSync(file, 'C,3\n')
  await team(w, 'accept', {}, /变化|尚未/)
  assert.equal(board(w).stage, 'repair')
})

test('只读咨询可独立转发；重启留存时间线、清除预览，不自动重发', async (t) => {
  const { w, h, create, seen } = await setup(t)
  await create()
  await team(w, 'ask', { role: 'qa', text: '还需要什么材料？' })
  await approve(w)
  await done(w)
  assert.equal(board(w).stage, 'dev')
  assert.equal(board(w).turns[0].summary, passed.content)
  assert.doesNotMatch(JSON.stringify(seen[0]), /保留原顺序/)
  await team(w, 'prepare')
  const id = board(w).preview.id
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(board(next).turns.length, 1)
  await team(next, 'approve', { preview: id }, /失效/)
  assert.equal(seen.length, 1)
})

test('无结论和返工次数达到上限时不验收、不自动调用', async (t) => {
  const { w, create, seen } = await setup(t, () => ({ content: '以下为示例\n[通过]\n[交付]' }))
  await create({ limit: 0 })
  await run(w)
  assert.equal(board(w).status, '失败')
  await team(w, 'accept', {}, /尚未/)
  assert.equal(seen.length, 1)
})


test('开发补丁等待逐项批准，选中的新文件才会附带，模拟密钥文件永不外发', async (t) => {
  const { w, create, seen } = await setup(t, (_, n) => n === 1 ? call('propose_patch', {
    summary: '新增交付', files: [{ path: 'export.md', action: 'create', content: '选中的新文件正文' }],
  }) : delivered)
  await create()
  const at = (f) => path.join(w.task().repo.workspace, f)
  fs.writeFileSync(at('secrets.json'), '敏感文件测试标记')
  await w.command('refresh')
  await team(w, 'prepare')
  await approve(w)
  await waitPending(w, 'patch')
  assert.equal(board(w).status, '待审批')
  assert.ok(board(w).turns[0].pending)
  assert.equal(fs.existsSync(at('export.md')), false)
  await decideOn(w, 'approve')
  await done(w)
  assert.equal(fs.readFileSync(at('export.md'), 'utf8'), '选中的新文件正文')
  await team(w, 'prepare')
  assert.doesNotMatch(JSON.stringify(board(w).preview), /选中的新文件正文|敏感文件测试标记/)
  await team(w, 'prepare', { files: [0, 1] })
  for (const p of board(w).preview.packets) {
    assert.match(p.text, /选中的新文件正文/)
    assert.doesNotMatch(p.text, /敏感文件测试标记/)
  }
  assert.equal(seen.length, 2)
})

test('只读咨询自动拒绝 Codex 的越权请求，不提升到开发写权限', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await w.command('agent-profile', { action: 'save', profile: {
    name: '顾问', prompt: '只读咨询', access: 'read', executor: { kind: 'cli', tool: 'codex' },
  } })
  const { id, rev } = w.data.agents[0]
  await team(w, 'create', { title: '独立项目', goal: '整理需求', conditions: ['提供摘要'], limit: 1, people: { dev: { id, rev } } })
  await team(w, 'ask', { role: 'dev', text: '越界', access: 'write' })
  await approve(w)
  await done(w)
  assert.equal(h.calls().find((x) => x.rpc === 'turn/start').params.sandboxPolicy.type, 'readOnly')
  assert.equal(fs.existsSync(path.join(h.dir, 'outside.txt')), false)
  await w.command('select', { task: board(w).turns[0].task, history: 0 })
  assert.equal(h.calls().find((x) => x.rpc === 'turn/start').params.approvalPolicy, 'never')
  assert.ok(w.data.chat.items.some((x) => x.kind === 'step' && x.status === 'declined'))
  await w.command('chat-access', { access: 'write' }, /任务中心/)
})

test('人工要求返工后重新双岗验收，超限拒绝，确认结论绑定交付版本', async (t) => {
  const { w, create, seen } = await setup(t)
  await create()
  await run(w)
  await run(w)
  await team(w, 'return', { text: '补充编码说明' })
  await approve(w)
  await done(w)
  assert.match(seen.at(-1).messages.at(-1).content, /补充编码说明/)
  assert.equal(board(w).stage, 'check')
  await run(w)
  await team(w, 'return', { text: '再来一次' }, /不能要求返工/)
  await team(w, 'accept')
  fs.appendFileSync(path.join(w.task().repo.workspace, 'orders.csv'), 'C,3\n')
  await w.command('refresh')
  assert.equal(board(w).status, '失败')
  assert.ok(w.task().team.closed.accepted)
})

test('开发提问沿用原线程，缺失结论只重新派给对应岗位', async (t) => {
  const { w, create, seen } = await setup(t, (b, n) => n === 1 ? { content: '是否有表头？\n[提问]' }
    : role(b) === 'dev' ? delivered : role(b) === 'arch' && n < 5 ? { content: '尚待确认' } : passed)
  await create()
  await run(w)
  assert.equal(board(w).stage, 'reply')
  await team(w, 'prepare', {}, /填写/)
  await run(w, { text: '保留表头' })
  assert.match(JSON.stringify(seen[1]), /是否有表头/)
  await run(w)
  assert.equal(board(w).stage, 'check')
  assert.deepEqual(board(w).roles, ['arch'])
  await run(w)
  assert.equal(board(w).stage, 'accept')
  assert.equal(seen.filter((m) => role(m) === 'qa').length, 1)
})
