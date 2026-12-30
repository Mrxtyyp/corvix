// 协作任务做到一半，改了岗位设置或换了 API Key：任务要能接着做，不能只剩“终止”。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openChat } from './helpers/chat.mjs'
import { makeRepo, until } from './helpers/harness.mjs'

const board = (w) => w.data.teams[0]
const team = (w, action, extra, error) => w.command('team', { teamId: board(w)?.id, teamRev: board(w)?.rev, action, ...extra }, error)
const approve = (w, error) => team(w, 'approve', { preview: board(w).preview.id }, error)
async function run(w, extra = {}) {
  await team(w, 'prepare', extra)
  await approve(w)
  await until(() => board(w).turns.length > 0 && board(w).turns.every((x) => !x.active))
}
const role = (b) => b.messages[0].content.split('职责为').at(-1).trim()
const reply = (b) => (role(b).startsWith('dev') ? { content: '已完成\n[交付]' } : { content: '核对过\n[通过]' })
async function setup(t, extra) {
  const ctx = await openChat(t, reply, { repo: makeRepo(t) })
  const { w, repo, profile } = ctx
  const people = {}
  for (const name of ['dev', 'qa']) {
    await w.command('agent-profile', { action: 'save', profile: { name, prompt: '职责为' + name, access: 'write', commands: true, directory: repo, skills: [], executor: { kind: 'api', profile, model: 'chat-m' } } })
    const { id, rev } = w.data.agents.at(-1)
    people[name] = { id, rev }
  }
  await team(w, 'create', { title: '订单导出', goal: '导出订单明细', conditions: ['保留原顺序'], limit: 1, people, ...extra })
  const agent = (name) => w.data.agents.find((a) => a.id === people[name].id)
  const edit = (name, change, error) => w.command('agent-profile', { action: 'save', agentId: agent(name).id, agentRev: agent(name).rev, profile: { ...agent(name), ...change } }, error)
  const rebind = (error) => team(w, 'rebind', { people: (board(w).stale ?? []).filter((x) => x.next).map((x) => ({ role: x.role, rev: x.next.rev })) }, error)
  const rekey = () => w.command('settings', { action: 'save-profile', profile: { id: profile, name: '模拟服务', baseUrl: ctx.mock.base, model: 'chat-m' }, key: 'sk-next-' + randomUUID() })
  return { ...ctx, agent, edit, rebind, rekey, people }
}

test('只改名称和说明不影响进行中的任务；改回原来的提示词也能接着做', async (t) => {
  const { w, agent, edit } = await setup(t)
  const { version } = agent('dev')
  await edit('dev', { name: '开发甲', description: '说明' })
  assert.equal(agent('dev').version, version)
  assert.equal(board(w).stale, undefined)
  await edit('dev', { prompt: '职责为dev，新要求' })
  assert.notEqual(agent('dev').version, version)
  assert.equal(board(w).stale.length, 1)
  await team(w, 'prepare', {}, /重新核对岗位/)
  await edit('dev', { prompt: '职责为dev' })
  assert.equal(agent('dev').version, version)
  assert.equal(agent('dev').versions, undefined, '旧版本清单不进界面数据')
  await run(w)
  assert.equal(board(w).stage, 'check')
})

test('重新核对岗位：列出新设置，按它继续；已有交付保留，记录里写明，重启后仍有效', async (t) => {
  const { h, w, seen, edit, rebind } = await setup(t)
  await run(w)
  await edit('dev', { prompt: '职责为dev，补充要求' })
  await edit('qa', { prompt: '职责为qa，逐条核对' })
  const seenBefore = seen.length
  assert.deepEqual(board(w).stale.map((x) => [x.role, x.next.title]), [['dev', 'dev'], ['qa', 'qa']])
  await team(w, 'rebind', { people: [{ role: 'qa', rev: 1 }] }, /重新核对/)
  const listed = board(w).stale.map((x) => ({ role: x.role, rev: x.next.rev }))
  await edit('qa', { prompt: '职责为qa，又改了一次' })
  await team(w, 'rebind', { people: listed }, /重新核对/)
  await rebind()
  assert.equal(seen.length, seenBefore, '重新核对本身不发请求')
  assert.equal(board(w).stale, undefined)
  assert.equal(board(w).stage, 'check')
  assert.ok(w.data.tasks.find((x) => x.id === board(w).id).events.some((e) => /重新核对岗位 · 开发 dev.*测试 qa/.test(e.title)))
  await w.close()
  const next = h.launch()
  await next.ready()
  await run(next)
  assert.match(JSON.stringify(seen.at(-1)), /又改了一次/)
  await team(next, 'return', { text: '补一处' })
  await approve(next)
  await until(() => board(next).turns.every((x) => !x.active))
  assert.match(JSON.stringify(seen.at(-1)), /补充要求/, '开发续接也用新的提示词')
  assert.equal(board(next).stage, 'check')
})

test('换了 API Key：原任务直接继续；换之前打开的预览作废', async (t) => {
  const { w, mock, rekey } = await setup(t)
  await team(w, 'prepare')
  await rekey()
  await w.command('settings', { action: 'check-profile', profile: w.data.settings.profiles[0].id, confirm: true })
  await until(() => w.data.settings.profiles[0].check?.stage !== '检测中')
  assert.equal(board(w).stale, undefined)
  if (board(w).preview) await approve(w, /密钥已变化|重新预览/)
  const before = mock.requests.length
  await run(w)
  assert.equal(board(w).stage, 'check')
  assert.ok(mock.requests.slice(before).every((r) => r.headers.authorization.startsWith('Bearer sk-next-')))
})

test('旧任务里带 Key 编号的接收方记录仍然认得', async (t) => {
  const { h, w } = await setup(t)
  const bind = w.data.chatTarget.bind
  await w.close()
  const { sha } = (await import('../runtime/repository.cjs')).default
  const db = new DatabaseSync(path.join(h.root, 'state.db'))
  const row = db.prepare("SELECT id, body FROM tasks WHERE body LIKE '%\"team\"%'").get()
  const body = JSON.parse(row.body)
  for (const p of body.team.people) p.receiver = sha(JSON.stringify([bind, 'chat-m', p.detail.split(' · ')[0]]))
  db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(body), row.id)
  db.close()
  const next = h.launch()
  await next.ready()
  assert.equal(board(next).stale, undefined)
  await run(next)
  assert.equal(board(next).stage, 'check')
})

test('不能借重新核对把任务换到别的目录；停用的岗位说明原因', async (t) => {
  const { w, agent, edit, rebind } = await setup(t)
  const other = makeRepo(t)
  await edit('dev', { directory: other })
  assert.equal(board(w).stale[0].next, undefined)
  assert.match(board(w).stale[0].reason, /工作目录和这个任务不同/)
  await rebind(/重新核对/)
  await w.command('agent-profile', { action: 'toggle', agentId: agent('qa').id, agentRev: agent('qa').rev, enabled: false })
  assert.match(board(w).stale.find((x) => x.role === 'qa').reason, /停用/)
  await team(w, 'close')
  assert.equal(board(w).stale, undefined)
})

test('工作流任务同样能重新核对岗位', async (t) => {
  const node = (id, needs, roles) => ({ id, kind: 'step', title: id, needs, roles })
  const { w, edit, rebind } = await setup(t, { workflow: { version: 1, name: '流程', nodes: [node('build', [], ['dev']), node('verify', ['build'], ['qa']), { id: 'accept', kind: 'approval', title: '验收', needs: ['verify'], roles: [] }] } })
  await run(w)
  await edit('qa', { prompt: '职责为qa，新要求' })
  await team(w, 'prepare', {}, /重新核对岗位/)
  await rebind()
  await run(w)
  assert.equal(board(w).turns.at(-1).verdict, '通过')
})
