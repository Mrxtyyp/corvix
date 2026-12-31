import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import collaboration from '../runtime/collaboration.cjs'
import preparation from '../runtime/preparation.cjs'
import { sha } from '../runtime/repository.cjs'
import path from 'node:path'
import test from 'node:test'
import { call, openChat } from './helpers/chat.mjs'
import { waitPending, decideOn } from './helpers/agent.mjs'
import { git, harness, makeRepo, until } from './helpers/harness.mjs'
import { ask, md, put } from './helpers/skills.mjs'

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
const preparations = (w) => w.data.tasks.find((x) => x.id === board(w).id).preparations
const both = { prepareRoles: ['qa', 'arch'] }

test('提前准备须逐岗授权，完整正文与发送一致，交付前可并行回包但不能代替正式复验', async (t) => {
  const dev = Promise.withResolvers()
  const { w, seen, create } = await setup(t, async (b) => {
    if (!b.tools) return { content: '待查空备注\n待查导出上限' }
    if (role(b) === 'dev') { await dev.promise; return delivered }
    return passed
  })
  await create()
  for (const prepareRoles of [['dev'], ['qa', 'qa'], ['unknown'], 'qa'])
    await team(w, 'prepare', { prepareRoles }, /岗位/)
  await team(w, 'prepare', both)
  await team(w, 'cancel', { preview: board(w).preview.id })
  await team(w, 'prepare', { ...both, text: '最多二百行' })
  const { id, preparation } = board(w).preview
  assert.equal(seen.length, 0)
  assert.equal(preparation.requests.length, 2)
  try {
    await approve(w)
    await until(() => seen.length === 3 && preparations(w)?.[0].items.every((x) => x.status === 'ready'))
    for (const p of preparation.requests) {
      const req = JSON.parse(p.body)
      assert.ok(seen.some((b) => JSON.stringify(b) === p.body))
      assert.deepEqual(Object.keys(req).sort(), ['messages', 'model'])
      assert.equal(req.messages.length, 2)
      assert.match(req.messages[1].content, /最多二百行/)
      assert.doesNotMatch(p.body, /职责为|工作树|\.csv|本轮差异/)
      assert.equal(p.bytes, Buffer.byteLength(p.body))
    }
    assert.equal(board(w).turns.length, 1)
    assert.equal(board(w).status, '执行中')
    assert.equal(preparations(w)[0].items[0].usage.input, 100)
    await team(w, 'approve', { preview: id }, /变化|失效/)
  } finally { dev.resolve() }
  await done(w)
  assert.equal(board(w).stage, 'check')
  await team(w, 'accept', {}, /尚未/)
  await team(w, 'prepare', both, /仅派发开发/)
  await run(w)
  assert.equal(seen.length, 5)
  for (const req of seen.slice(3)) {
    assert.match(JSON.stringify(req), /订单导出已完成/)
    assert.doesNotMatch(JSON.stringify(req), /待查空备注/)
  }
  await team(w, 'accept')
  assert.equal(board(w).status, '已完成')
})

test('准备岗位被停用时整批审批失效，未勾选时保持原派发方式', async (t) => {
  const { w, seen, create, people } = await setup(t)
  await create()
  await team(w, 'prepare', both)
  await w.command('agent-profile', { action: 'toggle', agentId: people.arch.id, agentRev: people.arch.rev, enabled: false })
  await approve(w, /停用/)
  assert.equal(seen.length, 0)
  await run(w)
  assert.equal(seen.length, 1)
  assert.equal(preparations(w), undefined)
})

test('拒绝将流程标记用作建议，单岗服务拒绝不影响开发或验收', async (t) => {
  const { w, create, seen } = await setup(t, (b) => {
    if (!b.tools) return b.messages[0].content.includes('测试准备') ? passed : { status: 429, text: '不应回显原文' }
    return role(b) === 'dev' ? delivered : passed
  })
  await create()
  await run(w, both)
  await until(() => preparations(w)?.[0].items.every((x) => x.ended))
  assert.deepEqual(preparations(w)[0].items.map((x) => x.status), ['unknown', 'failed'])
  assert.doesNotMatch(JSON.stringify(preparations(w)), /不应回显原文|通过/)
  await run(w)
  assert.equal(board(w).stage, 'accept')
  assert.equal(seen.length, 5)
})

test('准备迟到仅写归属记录，不使正式预览失效，重新派发即废弃旧清单', async (t) => {
  const late = Promise.withResolvers()
  const { w, create, seen } = await setup(t, async (b) => {
    if (!b.tools) { await late.promise; return { content: '需要检查旧上限' } }
    return role(b) === 'dev' ? delivered : passed
  })
  await create()
  await run(w, { prepareRoles: ['qa'] })
  await team(w, 'prepare')
  const prev = board(w).preview
  late.resolve()
  await until(() => preparations(w)[0].items[0].status === 'ready')
  assert.equal(board(w).preview.id, prev.id)
  await approve(w)
  await done(w)
  await team(w, 'return', { text: '改为三百行' })
  await approve(w)
  await done(w)
  assert.equal(preparations(w)[0].expired, true)
  assert.equal(board(w).round, 2)
  assert.equal(seen.filter((b) => !b.tools).length, 1)
})

test('同轮答复更新需求，过期回包不会覆盖新材料，仍须独立复验', async (t) => {
  const first = Promise.withResolvers()
  let dev = 0
  const { w, create, seen } = await setup(t, async (b) => {
    if (b.tools) return ++dev === 1 ? { content: '上限是多少？\n[提问]' } : delivered
    if (b.messages[1].content.includes('改为三百行')) return { content: '验证三百行' }
    await first.promise
    return { content: '核对旧要求' }
  })
  await create()
  const qa = { prepareRoles: ['qa'] }
  try {
    await run(w, qa)
    assert.equal(board(w).stage, 'reply')
    await run(w, { ...qa, text: '改为三百行' })
    await until(() => preparations(w)?.[1]?.items[0].status === 'ready')
    assert.equal(preparations(w)[0].expired, true)
  } finally { first.resolve() }
  await until(() => preparations(w)[0].items[0].ended)
  assert.deepEqual(preparations(w).map((x) => [x.round, x.expired, x.items[0].summary]),
    [[1, true, '核对旧要求'], [1, false, '验证三百行']])
  assert.equal(board(w).stage, 'check')
  assert.equal(seen.length, 4)
})

test('按岗位人工核实历史未知请求，不能归档在途或成功项，结案后仍可确认且不改变判定', async (t) => {
  const { h, w, create, seen } = await setup(t, (b) => {
    if (b.tools) return role(b) === 'dev' ? delivered : passed
    return b.messages[0].content.includes('测试准备') ? { content: '核对空列' } : new Promise(() => {})
  })
  await create()
  await run(w, both)
  await until(() => preparations(w)?.[0].items[0].status === 'ready' && seen.length === 3)
  const record = preparations(w)[0].id
  const archive = (app, extra = {}, error) => team(app, 'archive-preparation', { record, role: 'arch', confirm: true, ...extra }, error)
  await archive(w, {}, /只能归档/)
  await w.close()
  const next = h.launch()
  await next.ready()
  await run(next)
  await team(next, 'return', { text: '重新核实空列' })
  await approve(next)
  await done(next)
  assert.equal(preparations(next)[0].expired, true)
  await run(next)
  await team(next, 'accept')
  const calls = seen.length
  await archive(next, { confirm: false }, /请先核实/)
  await archive(next, { role: 'qa' }, /只能归档/)
  await archive(next, { record: '其他记录' }, /只能归档/)
  await archive(next)
  await archive(next, {}, /只能归档/)
  await next.close()
  const last = h.launch()
  await last.ready()
  assert.equal(board(last).status, '已完成')
  const [qa, arch] = preparations(last)[0].items
  assert.equal(qa.archived, undefined)
  assert.equal(arch.status, 'unknown')
  assert.ok(arch.archived >= arch.ended)
  assert.equal(seen.length, calls)
})

test('开发已交付时重启，仍在途的准备保留为未知，不补发', async (t) => {
  const { w, h, create, seen } = await setup(t, (b) => b.tools ? delivered : new Promise(() => {}))
  await create()
  await run(w, both)
  await until(() => seen.length === 3)
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(board(next).stage, 'check')
  assert.deepEqual(preparations(next)[0].items.map((x) => x.status), ['unknown', 'unknown'])
  assert.equal(seen.length, 3)
})
const role = (b) => b.messages[0].content.split('职责为').at(-1).trim()
async function setup(t, answer = (b) => role(b) === 'dev' ? delivered : passed, projectSkill = false) {
  const source = makeRepo(t)
  if (projectSkill) {
    put(path.join(source, '.agents/skills'), 'review-order', { 'SKILL.md': md('review-order', { body: '核实订单样例标记' }) })
    git(source, 'add', '.agents')
    git(source, 'commit', '-qm', 'test: 加入项目技能样例')
  }
  const ctx = await openChat(t, answer, { repo: source })
  const { w, repo, profile } = ctx
  const skills = []
  if (projectSkill) {
    const item = (await ask(w, 'list')).list.find((x) => x.name === 'review-order')
    await ask(w, 'toggle', { skill: item.id, on: true, hash: item.hash })
    skills.push(item)
  }
  const people = {}
  for (const name of ['dev', 'qa', 'arch']) {
    await w.command('agent-profile', { action: 'save', profile: {
      name, prompt: '职责为' + name, access: 'write', commands: true, directory: repo, skills,
      executor: { kind: 'api', profile, model: 'chat-m' },
    } })
    const { id, rev } = w.data.agents.at(-1)
    people[name] = { id, rev }
  }
  const plan = { title: '订单导出', goal: '导出订单明细', note: '不要合并', conditions: ['保留原顺序'], limit: 1, people }
  const create = (extra, error) => team(w, 'create', { ...plan, ...extra }, error)
  return { ...ctx, create, people }
}

const template = (...nodes) => ({ version: 1, name: '订单流程', nodes })
const step = (id, role, ...needs) => ({ id, title: id, needs, roles: [role], kind: 'step' })
const gate = (id, ...needs) => ({ id, title: id, needs, roles: [], kind: 'approval' })
const parallel = (id, ...needs) => ({ id, title: id, needs, roles: ['qa', 'arch'], kind: 'parallel' })
const delivery = () => template(step('build', 'dev'), parallel('review', 'build'), gate('accept', 'review'))
const confirmNode = (w, error) => team(w, 'confirm-node', { confirm: true, node: board(w).gate }, error)

test('工作流 · 固定模板和岗位，审批写入后两条只读分支并行，汇合由人确认', async (t) => {
  const hold = Promise.withResolvers()
  let patch = false
  const { w, create, seen } = await setup(t, async (b) => {
    if (role(b) === 'dev') {
      if (patch) return delivered
      patch = true
      return call('propose_patch', { summary: '导出说明', files: [{ path: 'export.md', action: 'create', content: '订单' }] })
    }
    if (role(b) === 'qa') await hold.promise
    return passed
  })
  const workflow = template(step('build', 'dev'), step('test', 'qa', 'build'), step('check', 'arch', 'build'), gate('end', 'test', 'check'))
  await create({ workflow })
  workflow.nodes[0].title = '修改原模板'
  assert.equal(w.task().team.flow.nodes[0].title, 'build')
  assert.deepEqual(board(w).next.map((n) => n.role), ['dev'])
  await team(w, 'accept', {}, /工作流/)
  await team(w, 'confirm-node', { node: 'n4', confirm: true }, /未到/)
  await team(w, 'prepare', { role: 'qa' })
  const preview = board(w).preview
  assert.equal(preview.packets[0].role, 'dev')
  assert.equal(seen.length, 0)
  await approve(w)
  await waitPending(w, 'patch')
  assert.equal(board(w).status, '待审批')
  await decideOn(w, 'approve')
  await done(w)
  assert.equal(fs.readFileSync(path.join(w.task().repo.workspace, 'export.md'), 'utf8'), '订单')
  assert.deepEqual(board(w).next.map((n) => n.role), ['qa', 'arch'])
  await team(w, 'approve', { preview: preview.id }, /失效/)
  await team(w, 'prepare', { files: [0] })
  assert.ok(board(w).preview.packets.every((p) => p.access === 'read' && p.text.includes('订单导出已完成')))
  try {
    await approve(w)
    await until(() => seen.length === 4 && board(w).turns.find((x) => x.role === 'arch')?.verdict === '通过')
    assert.equal(board(w).gate, undefined)
    await team(w, 'confirm-node', { confirm: true, node: 'n4' }, /任务状态/)
    for (const b of seen.slice(2)) assert.deepEqual(b.tools.map((o) => o.function.name).sort(), ['list_dir', 'read_file', 'search'])
  } finally { hold.resolve() }
  await done(w)
  assert.equal(board(w).gate, 'n4')
  await team(w, 'confirm-node', { node: 'n4', confirm: 'yes' }, /明确/)
  await confirmNode(w)
  assert.equal(board(w).status, '已完成')
  assert.equal(w.task().team.flow.approvals[0].version, w.task().versions.length)
  assert.equal(seen.length, 4)
})

test('工作流 · 非法图、冒充、缺岗、重复、旧预览及停用岗位在外发前拦截', async (t) => {
  const { w, create, seen, people, save } = await setup(t)
  const key = 'sk-test-' + crypto.randomUUID().slice(0, 20)
  await save('未使用的服务', 'chat-m', key)
  await create({ workflow: template(step('build', 'dev', 'build')) }, /无效/)
  await create({ workflow: { ...delivery(), name: key } }, /密钥/)
  await create({ workflow: delivery(), people: { dev: people.dev } }, /每个/)
  await create({ workflow: delivery(), people: { ...people, arch: people.qa } }, /不同/)
  await create({ workflow: delivery() })
  await team(w, 'ask', { role: 'dev', text: '跳步' }, /工作流/)
  await team(w, 'prepare')
  const prev = board(w).preview
  await team(w, 'cancel', { preview: prev.id })
  await team(w, 'approve', { preview: prev.id }, /失效/)
  await team(w, 'prepare')
  await w.command('agent-profile', { action: 'toggle', agentId: people.dev.id, agentRev: people.dev.rev, enabled: false })
  await approve(w, /停用/)
  assert.equal(seen.length, 0)
})

test('工作流 · 并行分工只重试提问岗，重启不重发，人工退回后整轮重新确认', async (t) => {
  let first = true
  const { h, w, create, seen } = await setup(t, (b) => {
    if (first && role(b) === 'qa') { first = false; return { content: '上限是多少？\n[提问]' } }
    return passed
  })
  const workflow = template(parallel('check'), gate('scope', 'check'), step('write', 'dev', 'scope'), gate('final', 'write'))
  await create({ workflow })
  await run(w)
  assert.deepEqual(board(w).next.map((n) => n.role), ['qa'])
  await team(w, 'prepare', { text: '上限为 200' })
  const prior = board(w).preview.id
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(seen.length, 2)
  await team(next, 'approve', { preview: prior }, /失效/)
  await run(next, { text: '上限为 200' })
  assert.equal(seen.length, 3)
  assert.equal(board(next).gate, 'n2')
  await confirmNode(next)
  assert.deepEqual(board(next).next.map((n) => n.role), ['dev'])
  await team(next, 'restart-flow', { confirm: true, text: '调整上限' })
  assert.equal(board(next).round, 2)
  assert.deepEqual(board(next).rows.map((n) => n.status), ['ready', 'blocked', 'blocked', 'blocked'])
  await run(next)
  assert.equal(board(next).gate, 'n2')
  assert.equal(seen.length, 5)
  assert.ok(seen[4].messages.at(-1).content.includes('调整上限'))
  await team(next, 'restart-flow', { confirm: true, text: '再次返工' }, /上限/)
  await team(next, 'close')
  assert.equal(board(next).status, '失败')
})

test('工作流 · 纯只读模板支持分析岗；外部漂移撤销旧结论和确认入口', async (t) => {
  const { w, create, people, seen } = await setup(t, () => passed)
  await create({ workflow: template(step('spec', 'analyst'), gate('end', 'spec')), people: { analyst: people.qa } })
  await run(w)
  assert.equal(board(w).gate, 'n2')
  fs.appendFileSync(path.join(w.task().repo.workspace, 'orders.csv'), 'X,4\n')
  await confirmNode(w, /变化|未到/)
  assert.equal(board(w).gate, undefined)
  assert.equal(board(w).back, true)
  assert.equal(seen.length, 1)
  await team(w, 'accept', {}, /工作流/)
})

test('工作流 · 已获批写入后开发提问允许同轮续答，不消耗返工，未交付前不能复验', async (t) => {
  const { w, create, seen } = await setup(t, (b, n) => {
    if (n === 1) return call('propose_patch', { summary: '示例', files: [{ path: 'notes.txt', action: 'create', content: '初稿' }] })
    if (n === 2) return { content: '空备注怎么处理？\n[提问]' }
    return role(b) === 'dev' ? delivered : passed
  })
  await create({ workflow: delivery(), limit: 0 })
  await team(w, 'prepare')
  await approve(w)
  await waitPending(w, 'patch')
  await decideOn(w, 'approve')
  await done(w)
  assert.equal(w.task().versions.length, 2)
  assert.deepEqual(board(w).next, [{ node: 'n1', role: 'dev', retry: true }])
  await team(w, 'confirm-node', { confirm: true, node: 'n3' }, /未到/)
  await run(w, { text: '保留空列' })
  assert.equal(board(w).round, 1)
  assert.equal(board(w).turns[1].delivered.version, 2)
  assert.deepEqual(board(w).next.map((n) => n.role), ['qa', 'arch'])
  await run(w)
  await confirmNode(w)
  assert.equal(board(w).status, '已完成')
  assert.equal(seen.length, 5)
})

test('工作流 · 已写入但无交付的续答许可不接受退出后漂移，达到上限只能追加一轮', async (t) => {
  const { w, create, seen } = await setup(t, (_, n) => n === 1
    ? call('propose_patch', { summary: '草稿', files: [{ path: 'notes.txt', action: 'create', content: '草稿' }] })
    : { content: '本次未完成' })
  await create({ workflow: delivery(), limit: 0 })
  await team(w, 'prepare')
  await approve(w)
  await waitPending(w, 'patch')
  await decideOn(w, 'approve')
  await done(w)
  await team(w, 'prepare')
  const preview = board(w).preview.id
  fs.appendFileSync(path.join(w.task().repo.workspace, 'notes.txt'), '其他改动')
  await team(w, 'approve', { preview }, /已变化|失效/)
  assert.equal(board(w).status, '待审批')
  assert.equal(board(w).stage, 'limit')
  assert.match(board(w).label, /已到返工上限/)
  assert.deepEqual(board(w).next, [])
  assert.equal(seen.length, 2)
})

test('工作流 · 岗位要求返工且上限为零时等负责人决定', async (t) => {
  const { w, create, people } = await setup(t, () => ({ content: '请修正\n[返工]' }))
  await create({ workflow: template(step('test', 'qa'), gate('done', 'test')), people: { qa: people.qa }, limit: 0 })
  await run(w)
  assert.equal(board(w).status, '待审批')
  assert.equal(board(w).stage, 'limit')
  assert.match(board(w).label, /已到返工上限/)
  await team(w, 'restart-flow', { confirm: true, text: '重做' }, /上限/)
})

test('工作流 · 在途重开保留未知占用，不能重复派发或提前确认', async (t) => {
  const { h, w, create, seen } = await setup(t, () => new Promise(() => {}))
  await create({ workflow: delivery() })
  await team(w, 'prepare')
  await approve(w)
  await until(() => seen.length === 1)
  const id = w.task().op.id
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(next.task().op.id, id)
  assert.equal(board(next).turns[0].active, true)
  await team(next, 'prepare', {}, /任务状态/)
  await team(next, 'confirm-node', { confirm: true, node: 'n3' }, /任务状态/)
  assert.equal(seen.length, 1)
})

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
  const feedback = { round:board(w).round, version:w.task().versions.length, hash:w.task().versions.at(-1).hash }
  const text = '测试工程师 · 缺少空订单用例'
  await team(w, 'prepare', { feedback:{...feedback,hash:'stale'}, text }, /重新定位/)
  await team(w, 'prepare', { feedback:{...feedback,round:2}, text }, /重新定位/)
  await team(w, 'prepare', { feedback, text })
  assert.equal(board(w).preview.packets[0].text.split('缺少空订单用例').length, 2)
  await team(w, 'cancel', {preview:board(w).preview.id})
  assert.equal(seen.length, 3)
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

test('没有明确交付不能验收，仅可人工同轮重试，不自动调用', async (t) => {
  const { w, create, seen } = await setup(t, () => ({ content: '以下为示例\n[通过]\n[交付]' }))
  await create({ limit: 0 })
  await run(w)
  assert.equal(board(w).status, '失败')
  assert.equal(board(w).stage, 'retry')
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

test('源仓库授权的项目技能可以给并行复验和独立咨询使用，工作树内技能变动后拒绝', async (t) => {
  const { w, create, seen, repo } = await setup(t, undefined, true)
  await create()
  const parent = w.task()
  await team(w, 'ask', { role: 'dev', text: '请解释验收要求' })
  await approve(w)
  await done(w)
  await run(w)
  await run(w)
  assert.equal(board(w).stage, 'accept')
  assert.equal(seen.length, 4)
  for (const b of seen) assert.match(b.messages[1].content, /核实订单样例标记/)
  const children = w.data.tasks.filter((x) => x.parentTeam === parent.id)
  assert.equal(children.length, 3)
  for (const c of children) {
    assert.equal(c.repo.source, repo)
    assert.equal(c.repo.workspace, parent.repo.workspace)
    assert.equal(c.chat.access, 'read')
  }
  fs.appendFileSync(path.join(parent.repo.workspace, '.agents/skills/review-order/SKILL.md'), '\n不同版本')
  await w.command('refresh')
  await team(w, 'ask', { role: 'qa', text: '再看看' })
  await approve(w, /技能.*变化/)
  assert.equal(seen.length, 4)
})

test('不安排返工也能在网络失败后同轮重试，首次交付后才适用返工上限', async (t) => {
  const { w, create, seen } = await setup(t, (b, n) => {
    if (n === 1) return { status: 500, text: '服务暂不可用' }
    return role(b) === 'dev' ? delivered : { content: '缺少说明\n[返工]' }
  })
  await create({ limit: 0 })
  await run(w)
  assert.equal(board(w).stage, 'retry')
  assert.equal(board(w).round, 1)
  assert.equal(seen.length, 1)
  await run(w)
  assert.equal(board(w).round, 1)
  assert.equal(board(w).stage, 'check')
  await run(w)
  assert.equal(board(w).label, '有问题待返工 · 已到返工上限')
  await team(w, 'prepare', {}, /没有待派发/)
})

test('首轮开发停止后同轮重派，首次复验退回仍能返工一次', async (t) => {
  const { w, create, seen } = await setup(t, (b, n) => {
    if (n === 1) return call('propose_patch', { summary: '待定', files: [{ path: 'a.md', action: 'create', content: 'x' }] })
    return role(b) === 'dev' ? delivered : { content: '补一条回归\n[返工]' }
  })
  await create()
  await team(w, 'prepare')
  await approve(w)
  await waitPending(w, 'patch')
  await w.command('stop')
  await done(w)
  assert.equal(board(w).stage, 'retry')
  assert.equal(seen.length, 1)
  await run(w)
  assert.equal(board(w).round, 1)
  await run(w)
  assert.equal(board(w).stage, 'repair')
  await run(w)
  assert.equal(board(w).round, 2)
  assert.match(seen.at(-1).messages.at(-1).content, /补一条回归/)
})

test('外发预览仅剩后补密钥的前缀时也必须拒发', async (t) => {
  const { w, create, seen, save } = await setup(t)
  await create()
  const key = 'sk-demo-' + crypto.randomUUID()
  const prefix = key.slice(0, 16)
  await team(w, 'ask', { role: 'qa', text: '材料 ' + prefix })
  assert.match(board(w).preview.packets[0].text, new RegExp(prefix))
  await save('离线检测', 'chat-m', key)
  assert.ok(!JSON.stringify(w.data).includes(prefix))
  await approve(w, /失效|密钥/)
  assert.equal(seen.length, 0)
})

// 进程组收尾时可能暂时无法探测。只在 ESRCH 时确认退出，持续 EPERM 由 until 超时报错。
function gone(pid, probe = process.kill) {
  try {
    probe(pid, 0)
    return false
  } catch (error) {
    if (error.code === 'EPERM') return false
    if (error.code === 'ESRCH') return true
    throw error
  }
}

test('等待进程组退出时，探测权限不足不能证明退出', () => {
  const fail = (code) => () => { throw Object.assign(new Error(code), { code }) }
  assert.equal(gone(-42, fail('EPERM')), false)
  assert.equal(gone(-42, () => true), false)
  assert.equal(gone(-42, fail('ESRCH')), true)
  assert.throws(() => gone(-42, fail('EINVAL')), /EINVAL/)
})

test('有操作在途时重启保留占用，人工核实也不能据此通过或重发', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await w.command('agent-profile', { action: 'save', profile: {
    name: '文档岗', prompt: '只读核对', access: 'read', executor: { kind: 'cli', tool: 'codex' },
  } })
  const { id, rev } = w.data.agents[0]
  await team(w, 'create', { title: '整理手册', goal: '慢', conditions: ['列出限制'], limit: 1, people: { dev: { id, rev } } })
  await team(w, 'prepare')
  await approve(w)
  await until(() => w.task().op?.step?.includes('sleep'))
  const { id: op, pid, child } = w.task().op
  await w.close()
  await until(() => gone(pid) && gone(child))
  const next = h.launch()
  await next.ready()
  assert.equal(next.task().op?.id, op)
  assert.equal(board(next).label, '执行结果待核实')
  await team(next, 'prepare', {}, /任务状态/)
  await next.command('verify')
  await done(next)
  assert.equal(next.task().operations.at(-1).phase, '已核实退出 · 原结果未知')
  assert.equal(board(next).stage, 'retry')
  assert.equal(board(next).round, 1)
  await team(next, 'accept', {}, /尚未/)
  assert.equal(h.calls().filter((x) => x.rpc === 'turn/start').length, 1)
})

async function cliTeam(t, mode = 'team-drain', workflow, prepareOnly = false) {
  const h = harness(t, { vars: { FAKE_CODEX_APP: mode } })
  const w = h.launch()
  await w.ready()
  const people = {}
  const directory = makeRepo(t)
  for (const role of ['dev', 'qa', 'arch']) {
    await w.command('agent-profile', { action: 'save', profile: {
      name: role, directory, prompt: '核对交付内容', access: role === 'dev' ? 'write' : 'read', executor: { kind: 'cli', tool: 'codex' },
    } })
    const { id, rev } = w.data.agents.at(-1)
    people[role] = { id, rev }
  }
  await team(w, 'create', { title: '协作收尾', goal: '交付文件', conditions: ['有交付内容'], limit: 1, people, workflow })
  const release = (stage) => fs.writeFileSync(path.join(h.dir, 'release-' + stage), '')
  const calls = () => h.calls().filter((x) => x.rpc === 'turn/start').length
  await team(w, 'prepare')
  if (!prepareOnly) await approve(w)
  return { h, w, release, calls }
}

for (const flow of [false, true]) test((flow ? '工作流' : '协作') + ' · 终端智能体变更立即撤销关联派发预览，恢复后不可重放', async t => {
  const { w, calls } = await cliTeam(t, 'team-drain', flow ? delivery() : undefined, true)
  const toggle = (cliId, enabled) => w.command('settings', { action: 'toggle-cli', cliId, enabled })
  const preview = board(w).preview.id
  await toggle('claude', false)
  assert.equal(board(w).preview.id, preview, '保留未使用此工具的预览')
  await toggle('codex', false)
  const disabledPreview = board(w).preview
  await toggle('codex', true)
  await team(w, 'approve', { preview }, /失效/)
  assert.equal(disabledPreview, undefined)
  assert.equal(board(w).preview, undefined)
  assert.equal(calls(), 0)
  assert.equal(board(w).turns.length, 0)
  await team(w, 'prepare')
  const second = board(w).preview.id
  assert.notEqual(second, preview)
  await w.command('settings', { action: 'save-cli', cliId: 'codex', models: ['demo'] })
  assert.equal(board(w).preview, undefined)
  await team(w, 'approve', { preview: second }, /失效/)
})

test('工作流 · Codex CLI 替身等待开发进程组清空后再启动只读复验', async (t) => {
  const { w, release, calls } = await cliTeam(t, 'team-drain', delivery())
  try {
    await until(() => w.task().op?.observation?.group === true)
    assert.equal(board(w).rows[0].status, 'running')
    await team(w, 'prepare', {}, /任务状态/)
    release('dev')
    await done(w)
    assert.equal(board(w).next.length, 2)
    await team(w, 'prepare')
    assert.ok(board(w).preview.packets.every((p) => p.access === 'read'))
    await approve(w)
    await until(() => w.data.tasks.filter((x) => x.op?.observation?.group).length === 2)
    assert.equal(board(w).gate, undefined)
    release('check')
    await done(w)
    await confirmNode(w)
    assert.equal(board(w).status, '已完成')
    assert.equal(calls(), 3)
  } finally { release('dev'); release('check') }
})

test('工作流 · 多出口须逐个确认，并行中的开发角色也只读，审批不能重放', async (t) => {
  const { w, seen, create, people } = await setup(t, () => passed)
  const node = { ...parallel('check'), roles: ['dev', 'qa'] }
  await create({ workflow: template(node, gate('gateA', 'check'), gate('gateB', 'check')), people: { dev: people.dev, qa: people.qa } })
  await team(w, 'prepare')
  const prev = board(w).preview
  await approve(w)
  await done(w)
  await team(w, 'approve', { preview: prev.id }, /失效/)
  assert.equal(seen.length, 2)
  for (const b of seen) assert.ok(!b.tools.find((x) => x.function.name === 'propose_patch'))
  const first = board(w).gate
  await confirmNode(w)
  assert.notEqual(board(w).gate, first)
  assert.equal(w.task().team.closed, undefined)
  await team(w, 'confirm-node', { node: first, confirm: true }, /未到/)
  await confirmNode(w)
  assert.equal(board(w).status, '已完成')
})

async function slowTeam(t, mode) {
  const ctx = await cliTeam(t, mode)
  await until(() => ctx.w.task().op?.observation?.group === true)
  return ctx
}

test('进程组晚退，保持占用，开发及未选中的并行复验均只收尾一次', async (t) => {
  const { w, release, calls } = await slowTeam(t)
  const dev = w.task()
  assert.equal(dev.op.settled, true)
  assert.equal(board(w).status, '执行中')
  assert.equal(board(w).label, '等待进程组退出')
  assert.equal(dev.operations.length, 0)
  await w.command('verify')
  assert.equal(w.task().op.id, dev.op.id)
  assert.equal(board(w).turns[0].verdict, undefined)
  await team(w, 'prepare', {}, /任务状态/)
  release('dev')
  await done(w)
  assert.equal(board(w).stage, 'check')
  const pin = board(w).turns[0].delivered
  assert.equal(pin.hash, dev.versions.at(-1).hash)
  await team(w, 'prepare')
  await approve(w)
  await until(() => w.data.tasks.filter((x) => x.op?.observation?.group).length === 2)
  assert.equal(board(w).stage, '')
  release('check')
  await done(w)
  assert.equal(board(w).stage, 'accept')
  assert.deepEqual(board(w).turns.map((x) => x.verdict), ['交付', '通过', '通过'])
  for (const check of board(w).turns.slice(1)) {
    assert.equal(check.hash, pin.hash)
    assert.equal(check.version, pin.version)
  }
  assert.equal(calls(), 3)
  await team(w, 'accept')
  assert.equal(board(w).status, '已完成')
})

test('已收到退出回执后重启，只在人工核实同代进程和版本后采纳，不重发', async (t) => {
  const { h, w, release, calls } = await slowTeam(t)
  const { pid, id, generation } = w.task().op
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(next.task().op.id, id)
  assert.equal(board(next).label, '执行结果待核实')
  await next.command('verify', { generation: generation + 1 }, /占用已改变/)
  await next.command('verify')
  assert.equal(next.task().op.phase, '进程组仍在运行 · 待核实')
  assert.match(next.task().events.at(-1).title, /进程组仍存活/)
  assert.equal(next.task().operations.length, 0)
  release('dev')
  await until(() => gone(-pid))
  await until(() => next.task().op?.phase === '进程组已退出 · 待核实')
  assert.equal(next.task().operations.length, 0)
  assert.equal(board(next).turns[0].verdict, undefined)
  await next.command('verify')
  assert.equal(board(next).stage, 'check')
  assert.equal(next.task().operations[0].toolExit, 0)
  await next.command('verify', { op: id, generation }, /占用已改变/)
  assert.equal(next.task().operations.length, 1)
  assert.equal(calls(), 1)
})

test('已收到回执但同组进程退出前文件变化，旧交付不能覆盖新版本', async (t) => {
  const { w, release, calls } = await slowTeam(t)
  const dev = w.task()
  fs.writeFileSync(path.join(dev.repo.workspace, 'delivery.txt'), '晚到写入')
  release('dev')
  await until(() => w.task().op?.observation?.group === false)
  assert.equal(board(w).label, '执行结果待核实')
  assert.equal(board(w).turns[0].verdict, undefined)
  await w.command('verify')
  assert.equal(board(w).stage, 'retry')
  assert.equal(w.task().operations[0].phase, '已核实退出 · 原结果未知')
  assert.equal(calls(), 1)
})

test('工作树在离线期间变化，重启立即提示回执失效，人工核实不能恢复旧结论', async (t) => {
  const { h, w, release, calls } = await slowTeam(t)
  const { op, repo } = w.task()
  await w.close()
  release('dev')
  await until(() => gone(-op.pid))
  fs.writeFileSync(path.join(repo.workspace, 'delivery.txt'), '离线变更')
  const next = h.launch()
  await next.ready()
  assert.equal(next.task().op.phase, '回执已失效 · 待核实')
  assert.equal(next.task().op.teamExit, undefined)
  assert.equal(board(next).label, '执行结果待核实')
  await next.command('verify')
  assert.equal(board(next).stage, 'retry')
  assert.equal(board(next).turns[0].verdict, undefined)
  assert.equal(calls(), 1)
})

for (const status of ['fail', 'interrupted']) {
  test('协作 CLI 返回 ' + status + '，即使已有交付标记，晚退时也不采纳', async (t) => {
    const { w, release, calls } = await slowTeam(t, 'team-drain-' + status)
    assert.equal(w.task().op.teamExit, undefined)
    assert.equal(board(w).label, '执行结果待核实')
    release('dev')
    await until(() => w.task().op?.observation?.group === false)
    assert.equal(w.task().op.phase, '状态未知 · 待核实')
    await w.command('verify')
    assert.equal(board(w).stage, 'retry')
    assert.equal(board(w).turns[0].verdict, undefined)
    assert.equal(calls(), 1)
  })
}

test('协作 CLI 结束事件缺少终态，不能凭最后一条消息判通过', async (t) => {
  const { w, calls } = await cliTeam(t, 'team-unknown')
  await done(w)
  assert.equal(board(w).stage, 'retry')
  assert.equal(w.task().operations[0].phase, '非零退出')
  assert.equal(board(w).turns[0].verdict, undefined)
  assert.equal(calls(), 1)
})

test('只读复验进程晚退时核实父任务完整工作树，旧版本不能通过', async (t) => {
  const { w, release, calls } = await slowTeam(t)
  release('dev')
  await done(w)
  const dev = w.task()
  await team(w, 'prepare')
  await approve(w)
  await until(() => w.data.tasks.filter((x) => x.op?.teamExit).length === 2)
  fs.writeFileSync(path.join(dev.repo.workspace, 'delivery.txt'), '复验时被改动')
  release('check')
  await until(() => w.data.tasks.filter((x) => x.op?.observation?.group === false).length === 2)
  for (const turn of board(w).turns.slice(1)) {
    await w.command('select', { task: turn.task, history: 0 })
    await w.command('verify')
  }
  assert.equal(board(w).stage, 'repair')
  assert.deepEqual(board(w).turns.map((x) => x.verdict), ['交付', undefined, undefined])
  await team(w, 'accept', {}, /尚未/)
  assert.equal(calls(), 3)
})

test('角色变更发生在并行批准之前，整批均不发出', async (t) => {
  const { w, create, seen, people } = await setup(t)
  await create()
  await run(w)
  await team(w, 'prepare')
  await w.command('agent-profile', { action: 'toggle', agentId: people.arch.id, agentRev: people.arch.rev, enabled: false })
  await approve(w, /停用/)
  assert.equal(board(w).turns.length, 1)
  assert.equal(seen.length, 1)
})

test('预览后绑定为密钥的旧文字必须从界面消失，并使许可作废', async (t) => {
  const { w, create, seen, save } = await setup(t)
  const marker = 'sk-demo-' + crypto.randomUUID()
  await create({ note: marker })
  await team(w, 'prepare')
  const prev = board(w).preview.id
  assert.ok(JSON.stringify(w.data).includes(marker))
  await save('离线检测', 'chat-m', marker)
  assert.ok(!JSON.stringify(w.data).includes(marker))
  await team(w, 'approve', { preview: prev }, /失效|变化/)
  assert.equal(seen.length, 0)
})

test('批内后一岗位的附件被拦，前一岗位不建任务、不占用审批编号、不发请求', async (t) => {
  const { w, h, people, create, seen, save } = await setup(t)
  const marker = 'sk-demo-' + crypto.randomUUID()
  put(path.join(h.dir, '.agents/skills'), 'review-lint', { ['ref-' + marker + '.txt']: '模拟附件' })
  const { list } = await ask(w, 'agent-list')
  const skill = list.find((x) => x.name === 'review-lint')
  const a = w.data.agents.find((x) => x.id === people.arch.id)
  await w.command('agent-profile', {
    action: 'save', agentId: a.id, agentRev: a.rev, profile: { ...a, skills: [skill] },
  })
  await create({ people: { ...people, arch: { id: a.id, rev: a.rev + 1 } } })
  await run(w)
  await save('离线检测', 'chat-m', marker)
  await team(w, 'prepare')
  const { id } = await approve(w, /技能.*密钥/)
  await w.command('read')
  assert.equal(board(w).turns.length, 1)
  assert.equal(seen.length, 1)
  const db = new DatabaseSync(path.join(h.root, 'state.db'), { readOnly: true })
  try {
    assert.equal(db.prepare('SELECT * FROM commands WHERE id=?').get(id), undefined)
  } finally { db.close() }
})

test('第二个子任务写库故障回滚整批消息、占用、命令编号和待派发任务', async (t) => {
  const { w, h, create, seen } = await setup(t)
  await create()
  await run(w)
  await team(w, 'prepare')
  const db = new DatabaseSync(path.join(h.root, 'state.db'))
  try {
    const counts = () => ['commands', 'tasks', 'leases', 'chat'].map((name) => db.prepare('SELECT count(*) AS n FROM ' + name).get().n)
    const before = counts()
    db.exec("CREATE TRIGGER fail_arch BEFORE UPDATE OF body ON tasks WHEN json_extract(NEW.body,'$.op.turnInfo.role')='arch' BEGIN SELECT RAISE(ABORT,'模拟第二岗位故障'); END")
    await approve(w, /数据库写入失败/)
    await w.command('read')
    assert.deepEqual(counts(), before)
    assert.equal(board(w).turns.length, 1)
    assert.equal(seen.length, 1)
  } finally { db.close() }
})

test('停用再启用保留原岗位身份，须重新预览，实际编辑后仍阻断旧协作', async (t) => {
  const { w, create, people, seen } = await setup(t)
  await create()
  await run(w)
  await team(w, 'prepare')
  const current = () => w.data.agents.find((x) => x.id === people.qa.id)
  for (const enabled of [false, true]) {
    await w.command('agent-profile', { action: 'toggle', agentId: current().id, agentRev: current().rev, enabled })
  }
  await approve(w, /岗位状态已变化/)
  assert.equal(seen.length, 1)
  await run(w)
  assert.equal(board(w).stage, 'accept')
  const a = current()
  await w.command('agent-profile', { action: 'save', agentId: a.id, agentRev: a.rev, profile: { ...a, prompt: '修改职责' } })
  await team(w, 'ask', { role: 'qa', text: '补充说明' }, /岗位设置已更新，请先在任务里重新核对岗位/)
  assert.equal(seen.length, 3)
})

test('未消费的批准留在时间线，不占用开发轮或返工名额', () => {
  const parent = { id: 'a', team: { people: [{ role: 'dev' }, { role: 'qa' }], limit: 0 }, versions: [{ hash: 'h' }], operations: [] }
  const view = () => collaboration.board(parent, [parent])
  const op = (seq, round) => ({ phase: '批准失效', turnInfo: { role: 'dev', kind: 'dev', seq, round } })
  parent.operations.push(op(1, 1))
  assert.equal(view().stage, 'dev')
  assert.equal(view().turns.length, 1)
  parent.team.limit = 1
  parent.operations.push({ ...op(2, 1), consumed: 1, turnInfo: { ...op(2, 1).turnInfo, delivered: { version: 1, hash: 'h' } } })
  parent.operations.push({ consumed: 2, turnInfo: { role: 'qa', kind: 'check', seq: 3, round: 1, verdict: '返工' } })
  parent.operations.push({ ...op(4, 2), phase: '授权失效' })
  assert.equal(view().stage, 'repair')
  assert.equal(view().round, 1)
  assert.equal(view().turns.length, 4)
  const digest = sha(JSON.stringify({ title: '订单', goal: '导出', note: '', conditions: ['两百行'] }))
  Object.assign(parent, { title: '订单', goal: '导出', conditions: [{ text: '两百行' }], preparations: [{ id: 'old', digest }] })
  parent.team.note = ''
  parent.operations[1].id = 'old'
  assert.equal(preparation.history(parent)[0].expired, false)
  parent.conditions[0].text = '三百行'
  assert.equal(preparation.history(parent)[0].expired, true)
  parent.conditions[0].text = '两百行'
  parent.operations.at(-1).consumed = 3
  assert.equal(preparation.history(parent)[0].expired, true)
})

test('焦点在子对话时复验结束也重新核实工作树版本', async (t) => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const { w, create, seen } = await setup(t, async (b) => {
    if (role(b) === 'dev') return delivered
    await gate
    return passed
  })
  await create()
  await run(w)
  const repo = w.task().repo.workspace
  await team(w, 'prepare')
  await approve(w)
  try {
    await until(() => seen.length === 3)
    const child = board(w).turns.find((o) => o.role === 'qa')
    await w.command('select', { task: child.task, history: 0 })
    fs.appendFileSync(path.join(repo, 'orders.csv'), 'DRIFT,99\n')
  } finally { release() }
  await done(w)
  assert.equal(board(w).label, '交付版本已变化')
  assert.equal(board(w).stage, 'repair')
})

test('协作缺少工具退出码、受理或终态时不能采纳交付标记', () => {
  for (const missing of ['toolExit', 'delivered', 'settled']) {
    const op = { id: 'x', tool: { name: 'codex' }, phase: '正常退出', toolExit: 0, delivered: true, settled: true, turnInfo: { kind: 'dev' } }
    delete op[missing]
    collaboration.record({ op, versions: [{ hash: 'h' }] }, [{ op: 'x', kind: 'assistant', body: { content: '完成\n[交付]' } }])
    assert.equal(op.turnInfo.verdict, undefined)
  }
})

test('不同角色不可相互冒用结论标签', () => {
  for (const [kind, label] of [['dev', '通过'], ['check', '交付'], ['dev', '返工']]) {
    const op = { id: 'x', phase: '正常退出', toolExit: 0, turnInfo: { kind } }
    collaboration.record({ op }, [{ op: 'x', kind: 'assistant', body: { content: '样例\n[' + label + ']' } }])
    assert.equal(op.turnInfo.verdict, undefined)
    assert.equal(op.turnInfo.delivered, undefined)
  }
})
