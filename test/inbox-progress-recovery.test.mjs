// 同一交付连续中断两次。长等待在专门的 CI 作业中启用，使用真实 180 秒空闲超时，不改时钟或调度参数。
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { openChat } from './helpers/chat.mjs'
import { alive, git, until } from './helpers/harness.mjs'

const workflow = { version: 1, name: '并行复验', nodes: [
  { id: 'build', title: '开发', kind: 'step', roles: ['dev'], needs: [] },
  { id: 'check', title: '复验', kind: 'parallel', roles: ['qa','arch'], needs: ['build'] },
  { id: 'final', title: '验收', kind: 'approval', roles: [], needs: ['check'] },
] }
const passed = { content: '已核对行序\n[通过]' }

function lease(h, id) {
  const db = new DatabaseSync(path.join(h.root, 'state.db'), { readOnly: true })
  try {
    const row = db.prepare('SELECT owner, generation FROM leases JOIN tasks USING(workspace) WHERE tasks.id = ?').get(id)
    return [row.owner, row.generation]
  } finally { db.close() }
}

async function exercise(t, flow, long = false) {
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const missing = flow ? 'qa' : 'arch'
  const other = flow ? 'arch' : 'qa'
  const roles = []
  const holds = Array.from({ length: long ? 3 : 2 }, () => Promise.withResolvers())
  let attempt = 0
  const ctx = await openChat(t, b => {
    const role = b.messages[0].content.split('职责为').at(-1).trim()
    roles.push(role)
    if (role === 'dev') return { content: '已保留行序\n[交付]' }
    if (role === missing) return holds[attempt++]?.promise ?? passed
    return passed
  })
  const { h, repo, profile, seen } = ctx
  let w = ctx.w
  const board = () => w.data.teams[0]
  const team = (action, extra, error) => w.command('team', { teamId: board()?.id, teamRev: board()?.rev, action, ...extra }, error)
  const approve = () => team('approve', { preview: board().preview.id })
  const select = task => w.command('select', { task, history: 0 })
  const people = {}
  for (const role of ['dev','qa','arch']) {
    await w.command('agent-profile', { action: 'save', profile: {
      name: role, prompt: '职责为' + role, access: role === 'dev' ? 'write' : 'read', directory: repo,
      executor: { kind: 'api', profile, model: 'chat-m' },
    } })
    const { id, rev } = w.data.agents.at(-1)
    people[role] = { id, rev }
  }
  await team('create', { title:'订单行序', goal:'复验导出', conditions:['保留原顺序'], people, limit:0, workflow:flow ? workflow : undefined })
  const workspace = w.task().repo.workspace
  await team('prepare')
  await approve()
  await until(() => board().turns[0]?.verdict === '交付')
  const pin = board().turns[0].delivered
  await team('prepare')
  await approve()
  await until(() => seen.length === 3 && board().turns.some(x => x.verdict === '通过'))
  const kept = board().turns.find(x => x.role === other)
  const check = count => {
    assert.equal(seen.length, count)
    assert.equal(board().round, 1)
    assert.deepEqual(board().turns[0].delivered, pin)
    assert.deepEqual(board().turns.filter(x => x.role === other), [kept])
    assert.equal(kept.verdict, '通过')
    assert.equal(board().turns.some(x => x.summary?.includes('过时回复')), false)
  }
  const reopen = async task => {
    w = h.launch()
    await w.ready()
    await select(task)
  }
  const ids = new Set()
  for (let i = 0; i < holds.length; i++) {
    const count = 3 + i
    await until(() => seen.length === count)
    const active = board().turns.find(x => x.active)
    assert.equal(active.role, missing)
    await select(active.task)
    const { id, generation, pid } = w.task().op
    assert.ok(!ids.has(id) && id === active.id && pid > 1)
    ids.add(id)
    const held = [id, generation]
    const stillHeld = () => {
      assert.deepEqual(lease(h, active.task), held)
      assert.equal(w.task().op.id, id)
      check(count)
    }
    stillHeld()
    // 补验已开始才放行旧 HTTP 回答。原连接可能已关闭，不能把回环端尝试写回当作客户端收到。
    if (i) holds[i-1].resolve({ content:'过时回复\n[通过]' })
    await w.command('refresh')
    stillHeld()
    if (i < 2) {
      await w.close()
      await until(() => !alive(pid))
      await reopen(active.task)
      stillHeld()
      assert.equal(board().label, '执行结果待核实')
      await team('prepare', {}, /任务状态/)
      await w.command('verify', { generation: generation + 1 }, /占用已改变/)
      stillHeld()
      await w.command('verify')
      assert.equal(w.task().operations.at(-1).phase, '已核实退出 · 原结果未知')
    } else {
      // 不靠等待时间推断结束。观察在途租约，等待真实的请求超时和非零退出。
      const from = elapsed()
      for (let n = 0; n < 5; n++) {
        await wait(30000)
        stillHeld()
        assert.ok(alive(pid))
        t.diagnostic('等待 ' + (elapsed() - from) + ' ms，仍占用，任务请求 ' + count)
      }
      await until(() => !w.task().op, 70000, 250)
      const spent = elapsed() - from
      assert.ok(spent > 170000 && spent < 220000)
      assert.equal(w.task().operations.at(-1).phase, '非零退出')
      assert.match(JSON.stringify(w.data.chat), /180 秒没有完成/)
      t.diagnostic('超时回执 ' + spent + ' ms')
      holds[i].resolve({ content:'过时回复\n[通过]' })
    }
    assert.deepEqual(lease(h, active.task), [null, generation])
    assert.equal(board().turns.find(x => x.id === id).verdict, undefined)
    await w.command('verify', { op:id, generation }, /占用已改变/)
    if (flow) await team('confirm-node', { node:'n3', confirm:true }, /未到/)
    else await team('accept', {}, /尚未/)
    await team('prepare')
    if (i === 1) {
      const old = board().preview.id
      await w.close()
      await reopen(active.task)
      await team('approve', { preview:old }, /失效/)
      assert.deepEqual(lease(h, active.task), [null, generation])
      await team('prepare')
    }
    check(count)
    assert.deepEqual(board().preview.packets.map(p => [p.role, p.access]), [[missing,'read']])
    t.diagnostic('第 ' + (i+1) + ' 次释放，代次 ' + generation + '，请求 ' + count + '，仅补验 ' + missing)
    await approve()
  }
  holds.at(-1).resolve({ content:'过时回复\n[通过]' })
  await until(() => board().turns.at(-1)?.verdict === '通过' && board().turns.at(-1).role === missing)
  check(3 + holds.length)
  const final = board().turns.at(-1)
  assert.equal(final.version, pin.version)
  assert.equal(final.hash, pin.hash)
  assert.equal(ids.has(final.id), false)
  assert.deepEqual(roles.slice(0,3).sort(), ['arch','dev','qa'])
  assert.deepEqual(roles.slice(3), holds.map(() => missing))
  assert.ok(!seen.some(b => JSON.stringify(b).includes('过时回复')))
  for (const b of seen.slice(1)) assert.deepEqual(b.tools.map(x => x.function.name).sort(), ['list_dir','read_file','search'])
  if (flow) await team('confirm-node', { confirm:true, node:board().gate })
  else await team('accept')
  const parent = board().id
  await w.close()
  await reopen(parent)
  assert.equal(board().status, '已完成')
  check(3 + holds.length)
  assert.equal(git(repo,'status','--porcelain'), '')
  assert.equal(git(workspace,'status','--porcelain'), '')
  t.diagnostic(process.platform + ' · ' + elapsed() + ' ms · v1.' + pin.version + ' · 任务请求 ' + roles.join(' / '))
}

for (const flow of [false, true]) {
  test((flow ? '工作流' : '普通协作') + ' · 连续中断只补验原岗位，过时回包与预览不生效', t => exercise(t, flow))
}
if (process.env.CORVIX_TEST_LONG_RECOVERY === '1') {
  test('工作流 · 长等待至默认超时，再次确认只补验未完成岗', { timeout: 330000 }, t => exercise(t, true, true))
}
