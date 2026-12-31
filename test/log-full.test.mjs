// 任务库还能写、本机日志或个别文件写不进去：没启动的不留占用，已经送达的不说成没做，也不多发请求。
// 只在隔离的调度器进程里模拟 ENOSPC，不写满真实磁盘；模型服务是本机回环。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { agentRequests, call, decideOn, setup, toolResults, waitPending } from './helpers/agent.mjs'
import { idle, items, openChat, say } from './helpers/chat.mjs'
import { tempDir, until } from './helpers/harness.mjs'

// 故障写在文件里，测试中途可以改：log 是哪些日志事件写不进去（* 为全部），at 是哪一步出错。
function inject(t, start = {}) {
  const dir = tempDir(t, 'cx-full-')
  const plan = path.join(dir, 'plan.json')
  const set = (x) => fs.writeFileSync(plan, JSON.stringify(x))
  set(start)
  const hook = path.join(dir, 'hook.cjs')
  fs.writeFileSync(hook, `
    const fs = require('node:fs')
    const path = require('node:path')
    const runtime = path.dirname(fs.realpathSync(process.argv[1]))
    const now = () => JSON.parse(fs.readFileSync(${JSON.stringify(plan)}, 'utf8'))
    const full = () => { throw Object.assign(Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }) }
    const append = fs.appendFileSync
    fs.appendFileSync = (file, data, ...rest) => {
      const { log } = now()
      if (log && String(file).endsWith('audit.ndjson') && (log === '*' || log.includes(JSON.parse(data).event))) full()
      return append(file, data, ...rest)
    }
    const write = fs.writeFileSync
    fs.writeFileSync = (file, data, ...rest) => {
      // 和真实磁盘写满一样，留下一个写了一半的文件。
      if (now().at === 'request' && String(file).endsWith('request.json')) { write(file, '{', ...rest); full() }
      return write(file, data, ...rest)
    }
    const from = (name) => new Error().stack.includes(name)
    const faults = require(path.join(runtime, 'faults.cjs'))
    const { checkRoot } = faults
    faults.checkRoot = (...a) => (now().at === 'dispatch' && from('at dispatch') ? full() : checkRoot(...a))
    const store = require(path.join(runtime, 'skill-store.cjs'))
    const { create } = store
    store.create = (...a) => {
      const made = create(...a)
      return { ...made, attached: (...b) => (now().at === 'handoff' && from('at dispatch') ? full() : made.attached(...b)) }
    }
    const review = require(path.join(runtime, 'review.cjs'))
    const { send } = review
    review.send = (...a) => (now().at === 'send' ? full() : send(...a))
  `)
  return { set, env: { NODE_OPTIONS: '--require ' + JSON.stringify(hook) } }
}
const script = [
  call('propose_patch', { summary: '新建备注', files: [{ path: 'notes.txt', action: 'create', content: 'hello\n' }] }),
  call('finish', { summary: '完成' }),
]
const last = (w) => w.task().operations.at(-1)

for (const log of [['approved'], ['intent'], ['spawn'], ['agent-decide'], '*'])
  test('单次任务 · 日志写不进去（' + log + '）：照常派发和批准，只执行一次', async (t) => {
    const { env, set } = inject(t)
    const { w, mock } = await setup(t, script, { env })
    set({ log })
    await w.command('preview', { item: 'implement' })
    await w.command('approve')
    await waitPending(w, 'patch')
    const { pending } = w.task().op
    await decideOn(w, 'approve')
    // 同一个决定再发一次，仍然挡住。
    await w.command('agent-decide', { pending: pending.id, decision: 'approve' }, /已处理或已失效|占用已改变/)
    await idle(w)
    assert.equal(last(w).phase, '正常退出')
    assert.equal(fs.readFileSync(path.join(w.task().repo.workspace, 'notes.txt'), 'utf8'), 'hello\n')
    assert.equal(agentRequests(mock).length, 2)
    assert.match(toolResults(mock)[0], /written/)
  })

test('日志全部写不进去时，等待批准的任务仍能停止并释放占用', async (t) => {
  const { env, set } = inject(t)
  const { w } = await setup(t, script, { env })
  set({ log: '*' })
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await waitPending(w, 'patch')
  await w.command('stop')
  await idle(w)
  assert.match(last(w).phase, /停止/)
  assert.equal(fs.existsSync(path.join(w.task().repo.workspace, 'notes.txt')), false)
})

test('项目对话 · 日志写不进去：消息照常发出，只发一次', async (t) => {
  const { env, set } = inject(t)
  const { w, seen } = await openChat(t, () => ({ content: '好的' }), { env })
  for (const [i, log] of [['approved'], ['intent'], ['spawn'], '*'].entries()) {
    set({ log })
    await say(w, '第 ' + i + ' 句')
    assert.equal(last(w).phase, '正常退出')
    assert.equal(seen.length, i + 1)
  }
})

test('派发途中出错：没有启动就释放占用、写明原因，腾出空间后可以重新发起', async (t) => {
  const { env, set } = inject(t)
  const { w, mock } = await setup(t, script, { env })
  set({ at: 'dispatch' })
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await idle(w)
  assert.equal(last(w).phase, '启动失败 · 未执行')
  assert.equal(last(w).pid, undefined)
  assert.ok(w.task().events.some((e) => /没有启动 · 磁盘空间不足/.test(e.title)))
  assert.equal(agentRequests(mock).length, 0)
  set({})
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await waitPending(w, 'patch')
  assert.equal(agentRequests(mock).length, 1)
})

test('进程已创建、任务内容没交出去：等它退出后按没有执行处理，消息可以重发', async (t) => {
  const { env, set } = inject(t)
  const { w, seen } = await openChat(t, () => ({ content: '好的' }), { env })
  set({ at: 'handoff' })
  await say(w, '你好')
  assert.equal(last(w).phase, '启动失败 · 未执行')
  assert.match(items(w).at(-1).text, /没有交给执行进程，没有执行 · 磁盘空间不足/)
  assert.equal(seen.length, 0)
  set({})
  await w.command('chat-send', { retry: true })
  await idle(w)
  assert.equal(last(w).phase, '正常退出')
  assert.equal(seen.length, 1)
  assert.equal(seen[0].messages.filter((m) => m.role === 'user' && String(m.content).includes('你好')).length, 1)
})

test('独立复核：日志写不进去照常发一次；请求没发出的不停在“发送中”，可以重来', async (t) => {
  const { env, set } = inject(t)
  const { w, mock } = await setup(t, script, { env })
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile: w.data.settings.profiles[0].id } })
  fs.writeFileSync(path.join(w.task().repo.workspace, 'notes.txt'), 'hello\n')
  await w.command('refresh')
  const before = mock.requests.length
  const preview = () => w.command('preview', { item: 'review', files: ['notes.txt'] })
  const reviews = () => w.task().reviews ?? []

  // 请求正文没写进磁盘：没有登记，也没有发出，预览还在，直接再批准就行。
  await preview()
  set({ at: 'request' })
  await w.command('approve', {}, /复核请求没有发出，预览仍然保留 · 磁盘空间不足/)
  assert.deepEqual([reviews().length, mock.requests.length - before, w.task().preview.kind], [0, 0, 'review'])
  set({})
  await w.command('approve')
  await until(() => reviews()[0].status !== 'sending')
  assert.equal(mock.requests.length - before, 1)

  // 已经登记、发送前出错：如实记为没有发出。
  set({ at: 'send' })
  await preview()
  await w.command('approve')
  assert.equal(reviews()[1].status, 'failed')
  assert.match(reviews()[1].error, /内容没有发出 · 磁盘空间不足/)
  assert.equal(mock.requests.length - before, 1)

  set({ log: ['review-sent'] })
  await preview()
  await w.command('approve')
  await until(() => reviews()[2].status !== 'sending')
  assert.equal(mock.requests.length - before, 2)
})
