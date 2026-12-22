// A7 复审反例：到达时长上限统一暂停等用户决定；没有明确的“继续”，不再发任何请求。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { agentRequests, call, decideOn, start, waitPending } from './helpers/agent.mjs'
import { until } from './helpers/harness.mjs'

const limits = (x) => ({ CORVIX_AGENT_LIMITS: JSON.stringify(x) })
const quiet = () => new Promise((r) => setTimeout(r, 700))
const titles = (w) => w.task().events.map((e) => e.title).join('\n')
// 智能体的第一次请求：正文迟到 ms 毫秒；其余请求照常。
const lateBody = (ms) => (respond) => {
  let first = true
  return (body) => {
    const reply = respond(body)
    if (!first || !body.includes('propose_patch')) return reply
    first = false
    return { ...reply, restAfter: ms }
  }
}
const patch = call('propose_patch', { summary: 'x', files: [{ path: 'n.txt', action: 'create', content: 'x\n' }] })
const file = (w) => path.join(w.task().repo.workspace, 'n.txt')

test('正文读到一半时长到期：暂停并说明可能已计费，不误报格式错误，不自动重发；选择停止后仍只有一次请求', async (t) => {
  const { mock, w } = await start(t, [patch], { env: limits({ wallMs: 2500 }), wrap: lateBody(6000) })
  await waitPending(w, 'limit')
  assert.match(w.task().op.pending.reason, /时长上限/)
  assert.match(w.task().op.pending.note, /可能已经处理并计费/)
  await quiet()
  assert.equal(agentRequests(mock).length, 1, '决定之前不重发')
  await decideOn(w, 'reject')
  await until(() => !w.task().op)
  assert.equal(agentRequests(mock).length, 1)
  assert.ok(!titles(w).includes('不是 JSON'), titles(w))
})

test('正文迟到后用户选择继续：这时才重新发送一次，任务照常进行', async (t) => {
  const { mock, w } = await start(t, [patch], { env: limits({ wallMs: 2500 }), wrap: lateBody(6000) })
  await waitPending(w, 'limit')
  assert.equal(agentRequests(mock).length, 1)
  await decideOn(w, 'approve')
  await waitPending(w, 'patch')
  assert.equal(agentRequests(mock).length, 2)
  assert.equal(agentRequests(mock)[0], agentRequests(mock)[1], '重新发送的是同一份内容')
  await decideOn(w, 'reject')
  await until(() => !w.task().op)
})

test('单次请求超时（总时长没到）：停止并说明结果未确认，不重发', async (t) => {
  const { mock, w } = await start(t, [patch], { env: limits({ requestMs: 800 }), wrap: lateBody(5000) })
  await until(() => !w.task().op)
  await quiet()
  assert.equal(agentRequests(mock).length, 1)
  assert.match(titles(w), /单次请求超过.*可能已经处理并计费/)
  assert.ok(!titles(w).includes('不是 JSON'))
})

for (const [kind, step] of [
  ['patch', patch],
  ['command', call('run_command', { cmd: '/usr/bin/touch', args: ['n.txt'], purpose: '建文件' })],
])
  test('没人批准直到时长到期（' + kind + '）：暂停，不执行、不发请求；继续后重新提出同一个请求，批准才执行', async (t) => {
    const { mock, w } = await start(t, [step], { env: limits({ wallMs: 2500 }) })
    await waitPending(w, kind)
    const old = w.task().op.pending.id
    await waitPending(w, 'limit')
    assert.match(w.task().op.pending.note, /还没有得到批准/)
    await w.command('agent-decide', { pending: old, decision: 'approve' }, /已处理或已失效/)
    await quiet()
    assert.equal(agentRequests(mock).length, 1, '静默到期不能触发新请求')
    assert.equal(fs.existsSync(file(w)), false)
    await decideOn(w, 'approve')
    await waitPending(w, kind)
    assert.notEqual(w.task().op.pending.id, old, '用新编号重新提出')
    assert.equal(agentRequests(mock).length, 1, '重新提出不需要再问模型')
    assert.equal(fs.existsSync(file(w)), false)
    await decideOn(w, 'approve')
    await until(() => !w.task().op)
    assert.equal(fs.existsSync(file(w)), true)
  })

test('没人批准直到时长到期后选择停止：结束，只有一次请求，工作区不变', async (t) => {
  const { mock, w } = await start(t, [patch], { env: limits({ wallMs: 2500 }) })
  await waitPending(w, 'patch')
  await waitPending(w, 'limit')
  await decideOn(w, 'reject')
  await until(() => !w.task().op)
  await quiet()
  assert.equal(agentRequests(mock).length, 1)
  assert.equal(fs.existsSync(file(w)), false)
})

for (const [name, wait, written] of [
  ['早批准', 0, true],
  ['临近截止才批准', 3500, false],
])
  test('R 第二次复审反例：命令要 0.7 秒才写文件，总时长 4 秒，' + name + '：' + (written ? '正常写入' : '到点终止，不写入，暂停后停止仍只有一次请求'), async (t) => {
    const slow = call('run_command', { cmd: '/bin/sh', args: ['-c', 'sleep 0.7; echo x > n.txt'], purpose: '延迟写入' })
    const { mock, w } = await start(t, [slow], { env: limits({ wallMs: 4000 }) })
    await waitPending(w, 'command')
    const { id, at } = w.task().op.pending
    await new Promise((r) => setTimeout(r, Math.max(0, at + wait - Date.now())))
    await decideOn(w, 'approve')
    if (written) await until(() => !w.task().op)
    else await waitPending(w, 'limit')
    await quiet()
    assert.equal(fs.existsSync(file(w)), written)
    if (written) return
    const result = w.task().op.decisions.find((d) => d.id === id).results[0]
    assert.ok(result.timedOut || result.status === 'not-run', JSON.stringify(result))
    assert.match(result.reason, /总时长已到/)
    assert.equal(agentRequests(mock).length, 1)
    await decideOn(w, 'reject')
    await until(() => !w.task().op)
    await quiet()
    assert.equal(agentRequests(mock).length, 1)
    assert.equal(fs.existsSync(file(w)), false)
  })
