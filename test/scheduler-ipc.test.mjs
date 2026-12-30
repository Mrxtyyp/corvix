import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { until as poll } from './helpers/until.mjs'
import { base, addition } from '../runtime/orders.cjs'
import { identity, sha } from '../runtime/repository.cjs'

const observer = path.join(import.meta.dirname, 'scheduler-observer.cjs')
const read = (file) => fs.readFileSync(file, 'utf8')
const count = (rows, event) => rows.filter((r) => r.event === event).length
function rows(root, name = 'audit') {
  const file = path.join(root, name + '.ndjson')
  return fs.existsSync(file) ? read(file).trim().split('\n').filter(Boolean).map(JSON.parse) : []
}

const until = (check, ms = 10000) => poll(check, ms, 10)

function alive(pid) {
  assert.ok(Number.isSafeInteger(pid) && Math.abs(pid) > 1)
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    if (e.code !== 'ESRCH') throw e
    return false
  }
}

function snapshot(root, owner) {
  const db = new DatabaseSync(path.join(root, 'state.db'), { readOnly: true })
  try {
    const task = JSON.parse(db.prepare('SELECT body FROM tasks').get().body)
    const { generation, owner: held } = db.prepare('SELECT generation, owner FROM leases').get()
    assert.equal(generation, 1)
    assert.equal(task.generation, generation)
    assert.equal(held, owner)
    assert.equal(task.op?.id ?? null, owner)
    assert.equal(task.decisions.length, 0)
    assert.equal(task.evidence.length, 0)
    return task
  } finally {
    db.close()
  }
}

function setup(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), 'cx-ipc-')))
  const runtime = path.join(dir, 'runtime')
  fs.cpSync(path.join(import.meta.dirname, '../runtime'), runtime, { recursive: true })
  const data = path.join(dir, 'installs', 'CorvixData')
  const root = path.join(data, 'test-ipc')
  const samples = path.join(root, 'samples')
  fs.mkdirSync(samples, { recursive: true })
  for (const folder of [data, root, samples])
    fs.writeFileSync(path.join(folder, '.corvix-local'), identity(folder), { flag: 'wx' })

  const workers = []
  t.after(async () => {
    for (const worker of workers) await worker.close()
    // 失败时也不能删除仍由执行器使用的目录。
    for (const { pid } of rows(root).filter((r) => r.event === 'spawn'))
      await until(() => !alive(pid) && !alive(-pid), 30000)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function launch(fault, preload) {
    const args = ['--cx-test=ipc']
    if (fault) args.push('--cx-fault=' + fault)
    const execArgv = ['--require', observer]
    if (preload) {
      const file = path.join(dir, 'transport.cjs')
      fs.writeFileSync(file, preload, { flag: 'wx' })
      execArgv.push('--require', file)
    }
    const child = fork(path.join(runtime, 'scheduler.cjs'), args, {
      cwd: root, execArgv, silent: true, env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin' },
    })
    const status = { pid: child.pid, close: null, disconnected: false, stdout: false, stderr: false }
    child.once('disconnect', () => { status.disconnected = true })
    for (const stream of ['stdout', 'stderr'])
      child[stream].once('close', () => { status[stream] = true })
    const replies = []
    let data, stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('message', (m) => {
      data = m.data
      if (m.id) replies.push(m)
    })
    for (const event of ['exit', 'close'])
      child.once(event, (code, signal) => { status[event] = { code, signal } })

    const task = () => data?.tasks[0]
    function send(type, extra) {
      const item = task()
      const id = randomUUID()
      child.send({
        protocol: 1, type, id, epoch: data.epoch, task: item?.id, version: item?.versions.length,
        rev: item?.rev, op: item?.op?.id ?? item?.preview?.id, generation: item?.op?.generation,
        ...extra,
      })
      return id
    }
    async function command(type, extra, expectedError) {
      const id = send(type, extra)
      await until(() => replies.some((m) => m.id === id) || status.exit)
      const reply = replies.find((m) => m.id === id)
      assert.ok(reply, type)
      if (expectedError) assert.match(reply.error, expectedError)
      else assert.equal(reply.error, undefined)
      return reply
    }
    async function close() {
      if (child.connected) child.disconnect()
      // Node 22/24 父端主动 disconnect 后可能不发 ChildProcess.close。单列缺失，绝不拿 exit 补写。
      await until(() => status.exit && status.disconnected && status.stdout && status.stderr)
    }
    const worker = {
      child, status, task, send, command, close, replies, outage: () => data?.outage,
      ready: async () => {
        await until(() => data || status.exit)
        assert.ok(data, '缺少启动投影')
      },
      get stderr() { return stderr },
    }
    workers.push(worker)
    return worker
  }
  return { launch, root }
}

function checkExit(worker, code) {
  assert.deepEqual(worker.status.exit, { code, signal: null })
  if (worker.status.close !== null) assert.deepEqual(worker.status.close, worker.status.exit)
  assert.equal(alive(worker.status.pid), false)
  assert.ok(!/Unhandled|uncaught|write EPIPE|ERR_IPC_CHANNEL_CLOSED|scheduler\.cjs|\n\s+at |private-data/.test(worker.stderr),
    '调度器 stderr 包含未处理异常、路径、堆栈或原始正文')
}

function checkWrite(root, task, op, pid) {
  const audit = rows(root)
  const witness = rows(root, 'witness')
  for (const event of ['approved', 'intent', 'spawn', 'start', 'write']) {
    assert.equal(count(audit, event), 1, event)
    assert.equal(audit.find((r) => r.event === event).op, op)
  }
  for (const event of ['process-enter', 'input-verified', 'write-attempt', 'write-return', 'write-fsync', 'process-exit'])
    assert.equal(count(witness, event), 1, event)
  assert.ok(witness.every((r) => r.pid === pid && r.op === op && r.generation === 1))
  const writes = witness.filter((r) => r.event.startsWith('write-'))
  assert.equal(new Set(writes.map((r) => r.attempt)).size, 1)
  assert.equal(writes.at(-1).after, sha(base + addition()))
  assert.equal(read(path.join(root, 'samples', task.id, 'orders.cjs')), base + addition())
  assert.equal(task.events.filter((e) => e.title.includes('许可已消费')).length, 1)
}

for (const immediate of [true, false]) {
  test('db-after · stop 后' + (immediate ? '立即断 IPC' : '等错误回执、整组退出和读回投影再断 IPC'), async (t) => {
    const { root, launch } = setup(t)
    const first = launch('db-after')
    await first.ready()
    await first.command('new', { item: 'order' })
    await first.command('preview', { item: 'write' })
    await first.command('approve')
    await until(() => first.outage())
    const outage = first.outage()
    assert.match(outage, /结果未知/)
    const { id: op, pid } = first.task().op
    const audit = rows(root)
    assert.deepEqual(audit.filter((r) => r.event === 'fault').map((r) => r.point), ['db-after'])
    assert.match(audit.find((r) => r.event === 'sqlite-error').message, /readonly/i)
    assert.equal(count(audit, 'write'), 1)
    assert.ok(alive(pid) && alive(-pid))
    snapshot(root, op)

    const gone = () => !alive(pid) && !alive(-pid)
    let stop, readBack = false
    if (immediate) {
      stop = first.send('stop')
      first.child.disconnect()
    } else {
      stop = (await first.command('stop', {}, /结果未知/)).id
      await until(() => gone() && count(rows(root), 'exit') === 1)
      const { data } = await first.command('read')
      assert.equal(data.outage, outage)
      assert.equal(data.tasks[0].op.id, op)
      readBack = true
      await first.close()
    }

    await until(() => count(rows(root), 'signal') === 1)
    snapshot(root, op)
    const reopened = launch()
    await reopened.ready()
    assert.equal(reopened.task().locked, true)
    assert.equal(reopened.task().passed, false)
    snapshot(root, op)
    const live = reopened.task().op.observation
    assert.deepEqual(live, { leader: immediate, group: immediate, child: false })
    if (immediate) {
      await reopened.command('verify')
      assert.equal(snapshot(root, op).op.observation.group, true)
    }
    await reopened.command('verify', { generation: 2 }, /占用已改变/)
    await reopened.command('accept', {}, /已有占用/)
    await reopened.command('preview', { item: 'write' }, /已有占用/)
    await until(gone)
    await first.close()
    snapshot(root, op)
    await reopened.command('verify')
    await reopened.command('approve', { op }, /许可已失效/)
    await reopened.command('accept', {}, /验收条件已变化/)
    await reopened.command('preview', { item: 'write' }, /仅可写入干净样例一次/)
    const task = snapshot(root, null)
    assert.equal(task.operations.length, 1)
    const [operation] = task.operations
    assert.equal(operation.id, op)
    assert.equal(operation.phase, '已核实退出 · 原结果未知')
    assert.equal(operation.exit, undefined)
    assert.equal(operation.signal, undefined)
    assert.equal(task.changed, true)
    assert.equal(operation.generation, 1)
    assert.equal(reopened.task().passed, false)
    await reopened.close()

    const trace = rows(root, 'observer')
    const events = rows(root)
    const diagnostics = events.filter((r) => r.event === 'ipc-error')
    const stopReplies = first.replies.filter((m) => m.id === stop).length
    const counts = Object.fromEntries(['approved', 'intent', 'spawn', 'start', 'write', 'sqlite-error',
      'stop', 'signal', 'exit', 'reconciled', 'ipc-error'].map((event) => [event, count(events, event)]))
    const witness = rows(root, 'witness')
    t.diagnostic(JSON.stringify({
      immediate, scheduler: first.status, reopen: reopened.status, trace, counts, diagnostics,
      pid, consumed: task.events.filter((e) => e.title.includes('许可已消费')).length,
      stopTarget: events.find((r) => r.event === 'stop')?.target,
      stopReplies, readBack, live, final: operation.observation, pidGone: gone(),
      witness: witness.map((r) => [r.event, r.code]), generation: task.generation,
      decisions: task.decisions.length, phase: operation.phase,
      frames: [...first.stderr.matchAll(/scheduler\.cjs:\d+:\d+/g)].map(([frame]) => frame),
      unhandledEpipe: /Unhandled.*error/.test(first.stderr) && /write EPIPE/.test(first.stderr),
    }))
    checkWrite(root, task, op, pid)
    for (const event of ['stop', 'signal', 'sqlite-error', 'reconciled']) assert.equal(counts[event], 1)
    assert.equal(events.find((r) => r.event === 'stop').target, pid)
    assert.equal(counts.exit, 1)
    const exit = events.find((r) => r.event === 'exit')
    assert.equal(exit.code, 143)
    assert.equal(exit.signal, null)
    assert.equal(stopReplies, +!immediate)
    assert.deepEqual(operation.observation, { leader: false, group: false, child: false })
    checkExit(reopened, 0)
    checkExit(first, immediate ? 1 : 0)
    assert.equal(diagnostics.length, +immediate)
    if (immediate) checkDiagnostic(diagnostics[0], first, 'callback', 'EPIPE')
    for (const event of ['exit', 'close']) {
      assert.deepEqual(trace.filter((r) => r.event === event), [
        { scheduler: first.child.pid, event, pid, code: 143, signal: null },
      ])
    }
    assert.deepEqual(trace.filter((r) => r.event === 'drained').map((r) => r.timers), [0, 0])
    assert.equal(count(trace, 'uncaught'), 0)
  })
}

function checkDiagnostic(record, worker, stage, code) {
  assert.ok(Number.isFinite(record.at))
  assert.deepEqual(record, { at: record.at, by: worker.child.pid, event: 'ipc-error', stage, code })
}

test('普通命令与故障隔离 · 重复批准仍单写，读回后正常断开', async (t) => {
  const { root, launch } = setup(t)
  const s = launch()
  await s.ready()
  await s.command('new', { item: 'order' })
  await s.command('preview', { item: 'write' })
  await s.command('approve', { fault: 'db-after' }, /请求不能指定测试故障/)
  const op = s.task().preview.id
  await s.command('approve')
  await s.command('approve', { op })
  await until(() => !s.task().op)
  await s.command('read')
  await s.close()
  const task = snapshot(root, null)
  const [operation] = task.operations
  assert.equal(operation.exit, 0)
  assert.equal(operation.signal, null)
  checkWrite(root, task, op, operation.pid)
  assert.ok(!alive(operation.pid) && !alive(-operation.pid))
  const trace = rows(root, 'observer')
  t.diagnostic(JSON.stringify({ scheduler: s.status, trace, pidGone: true }))
  for (const event of ['exit', 'close'])
    assert.deepEqual(trace.find((r) => r.event === event),
      { event, scheduler: s.child.pid, pid: operation.pid, code: 0, signal: null })
  for (const event of ['fault', 'sqlite-error', 'ipc-error']) assert.equal(count(rows(root), event), 0)
  assert.equal(count(rows(root), 'duplicate-blocked'), 1)
  checkExit(s, 0)
  assert.deepEqual(trace.filter((r) => r.event === 'drained').map((r) => r.timers), [0])
})

test('磁盘写满：任务库和本机日志都写不进去时停止派发，不退出，仍能停止', async (t) => {
  const { root, launch } = setup(t)
  // 任务库出错以后，这个调度器往本机日志补记的内容也全部写不进去。
  const s = launch('db-after', `
    const fs = require('node:fs')
    const append = fs.appendFileSync
    let full = false
    fs.appendFileSync = (file, data, ...rest) => {
      if (String(file).endsWith('audit.ndjson') && (full ||= String(data).includes('sqlite-error')))
        throw Object.assign(Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
      return append(file, data, ...rest)
    }`)
  await s.ready()
  await s.command('new', { item: 'order' })
  await s.command('preview', { item: 'write' })
  await s.command('approve')
  await until(() => s.outage() || s.status.exit)
  assert.equal(s.status.exit, undefined, s.stderr)
  assert.match(s.outage(), /已停止派发。请检查磁盘空间/)
  const { pid } = s.task().op
  await s.command('stop', {}, /结果未知/)
  await until(() => !alive(pid) && !alive(-pid))
  await s.command('approve', {}, /./)
  assert.match((await s.command('read')).data.outage, /已停止派发/)
  await s.close()
  assert.equal(count(rows(root), 'sqlite-error'), 0)
  checkExit(s, 0)
})

// 仅以下边界测试在单个调度器内注入传输错误。上面的 db-after 两组不替换任何发送。
// 标记请求以前全部走原生 IPC。记录发包尝试，防止 wrap 将传输错误转交 fail 二次发送。
for (const [mode, code, stage, exit] of [
  ['disconnected', 'NOT_CONNECTED', 'before-send', 1],
  ['throw', 'EPIPE', 'throw', 1],
  ['callback', 'ERR_IPC_CHANNEL_CLOSED', 'callback', 1],
  ['late', 'ECONNRESET', 'callback', 23],
  ['unrelated', 'EIO', null, 1],
]) {
  test('IPC 边界 · ' + mode, async (t) => {
    const { root, launch } = setup(t)
    const preload = `
      const mode = '${mode}'
      const native = process.send
      process.on('message', (req) => {
        if (!req.probe) return
        if (mode === 'disconnected') process.disconnect()
        process.send = (message, callback) => {
          require('node:fs').appendFileSync('sends', message.error ? 'E' : 'S')
          const error = Object.assign(Error('private-data'), { code: '${code}' })
          if (mode === 'callback' || mode === 'late') {
            if (!callback) throw error
            if (mode === 'late') {
              process.exitCode = 23
              process.once('disconnect', () => process.nextTick(callback, error))
              process.disconnect()
            } else process.nextTick(callback, error)
            return false
          }
          if (mode === 'disconnected') return native.call(process, message, callback)
          throw error
        }
      })
    `
    const s = launch('', preload)
    await s.ready()
    await s.command('new', { item: 'order' })
    await s.command('preview', { item: 'write' })
    // 已断开时走 fail。其余在批准回执失败时，已排队的派发也必须停止。
    const op = s.task().preview.id
    const id = mode === 'disconnected'
      ? s.send('read', { probe: true, fault: 'db-after' })
      : s.send('approve', { probe: true })
    await until(() => s.status.exit)
    await s.close()
    const file = path.join(root, 'sends')
    const attempts = fs.existsSync(file) ? read(file) : ''
    const audit = rows(root)
    const trace = rows(root, 'observer')
    t.diagnostic(JSON.stringify({ mode, attempts, scheduler: s.status, trace, events: audit.map((r) => r.event) }))
    assert.equal(s.replies.some((m) => m.id === id), false)
    if (mode !== 'disconnected') assert.equal(snapshot(root, op).op.phase, '已批准')
    assert.equal(count(audit, 'intent'), 0)
    assert.equal(count(audit, 'spawn'), 0)
    assert.deepEqual(rows(root, 'witness'), [])
    assert.equal(attempts, mode === 'disconnected' ? '' : 'S')
    assert.equal(count(audit, 'ipc-error'), stage ? 1 : 0)
    if (stage) {
      checkExit(s, exit)
      checkDiagnostic(audit.find((r) => r.event === 'ipc-error'), s, stage, code)
      assert.equal(count(trace, 'uncaught'), 0)
      assert.deepEqual(trace.filter((r) => r.event === 'drained').map((r) => r.timers), [0])
    } else {
      assert.deepEqual(s.status.exit, { code: exit, signal: null })
      assert.equal(trace.find((r) => r.event === 'uncaught').code, code)
    }
  })
}
