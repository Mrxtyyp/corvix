import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { compileFunction } from 'node:vm'
import { EventEmitter } from 'node:events'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { fork, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { until as poll } from './helpers/until.mjs'

const fixture = path.join(import.meta.dirname, 'order-fixture.cjs')
const require = createRequire(import.meta.url)
const { identity, sha } = require('../runtime/repository.cjs')
const { base, addition } = require('../runtime/orders.cjs')
const options = (fault) => ['--cx-test=trial', ...(fault ? ['--cx-fault=' + fault] : [])]
const env = (cwd) => ({ HOME: cwd, TMPDIR: cwd })
const read = (file) => fs.readFileSync(file, 'utf8')
function rows(root, name = 'audit') {
  const file = path.join(root, name + '.ndjson')
  return fs.existsSync(file) ? read(file).trim().split('\n').filter(Boolean).map(JSON.parse) : []
}
const count = (root, event, log) => rows(root, log).filter((r) => r.event === event).length
function db(root) {
  const sql = new DatabaseSync(path.join(root, 'state.db'), { readOnly: true })
  try {
    const task = JSON.parse(sql.prepare('SELECT body FROM tasks').get().body)
    const lease = sql.prepare('SELECT owner, generation FROM leases').get()
    assert.equal(lease.owner, task.op?.id ?? null)
    assert.equal(lease.generation, task.generation ?? 0)
    return task
  } finally {
    sql.close()
  }
}
function setup(t, packaged = false) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cx-')))
  const cleanup = []
  t.after(async () => {
    for (const close of cleanup) await close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const install = path.join(dir, 'installs')
  fs.mkdirSync(install)
  const runtime = path.join(packaged ? path.join(install, 'Example.app/Contents/Resources/app') : dir, 'runtime')
  fs.mkdirSync(runtime, { recursive: true })
  const source = path.join(import.meta.dirname, '../runtime')
  for (const name of fs.readdirSync(source).filter((n) => n.endsWith('.cjs'))) {
    fs.copyFileSync(path.join(source, name), path.join(runtime, name))
  }
  const data = path.join(install, 'CorvixData')
  return { cleanup, dir, install, data, runtime, packaged, root: path.join(data, 'test-trial') }
}

// 运行原 main.cjs，替换 Electron API 并截获 fork；后续真实子进程使用它交给调度器的参数。
async function desktop({ runtime, install, packaged }, args, hooks = {}) {
  let launch, ready
  const noop = () => {}
  // 画布的专用地址必须在就绪之前登记，就绪之后才能接请求，顺序反了真实的 Electron 会报错。
  const steps = []
  const app = {
    isPackaged: packaged, on: noop, setPath: noop, setAppLogsPath: noop, enableSandbox: noop,
    commandLine: { appendSwitch: noop }, requestSingleInstanceLock: () => true,
    whenReady: () => ({ then: (start) => { steps.push('ready'); ready = start() } }), getVersion: () => 'fixture',
  }
  const electron = {
    protocol: { registerSchemesAsPrivileged: (list) => steps.push('register ' + list.map((x) => x.scheme)), handle: (scheme) => steps.push('handle ' + scheme) },
    app, nativeTheme: {}, Menu: { setApplicationMenu: noop, buildFromTemplate: noop }, ipcMain: {
      on: (_, receive) => { hooks.receive = receive },
      handle: (_, account) => { hooks.account = account },
    },
    dialog: hooks.dialog,
    session: { defaultSession: {
      setPermissionRequestHandler: noop, setPermissionCheckHandler: noop,
      enableNetworkEmulation: noop, webRequest: { onBeforeRequest: noop },
    } },
    BrowserWindow: class {
      webContents = { setWindowOpenHandler: noop, on: noop, once: noop,
        send: (_, msg) => hooks.post?.(msg),
        mainFrame: { url: pathToFileURL(path.join(runtime, '../dist/index.html')).href },
      }
      constructor() { hooks.event = { sender: this.webContents, senderFrame: this.webContents.mainFrame } }
      isDestroyed() { return false }
      loadURL() {}
      loadFile() {}
    },
  }
  const transport = {
    fork(file, argv, { cwd, env }) {
      launch = { file, argv, cwd, env }
      return hooks.worker ?? { on: noop, stderr: { on: noop } }
    },
  }
  const file = path.join(runtime, 'main.cjs')
  const local = createRequire(file)
  const load = (id) => id === 'node:os' ? { homedir: () => path.dirname(install) } : id === 'electron' ? electron : id === 'node:child_process' ? transport : id === './account.cjs' && hooks.mock ? hooks.mock : local(id)
  const execPath = path.join(install, 'Example.app/Contents/MacOS/Example')
  const run = compileFunction(read(file), ['require', '__dirname', 'process', 'setTimeout'])
  run(load, runtime, { argv: [execPath, ...args], execPath, env: hooks.env, umask: noop }, hooks.worker ? setTimeout : noop)
  await ready
  assert.equal(launch.file, path.join(runtime, 'scheduler.cjs'))
  assert.deepEqual(steps, ['register corvix-media', 'ready', 'handle corvix-media'])
  return launch
}

test('技能 peek 经过桌面主进程仍保留相对路径，导入导出路径不信任页面', async (t) => {
  const worker = Object.assign(new EventEmitter(), { connected: true, stderr: new EventEmitter() })
  const sent = []
  worker.send = (req, done) => { sent.push(req); done?.(null); return true }
  const hooks = { worker, env: {}, dialog: {
    async showOpenDialog() { return { canceled: true, filePaths: [] } },
    async showSaveDialog() { return { canceled: true, filePath: '' } },
  } }
  await desktop(setup(t), options(''), hooks)

  await hooks.receive(hooks.event, { type: 'skills', id: 'peek', kind: 'peek', path: 'SKILL.md', token: 'token', item: 0 })
  await hooks.receive(hooks.event, { type: 'skills', id: 'read', kind: 'read', path: 'SKILL.md', token: 'token' })
  await hooks.receive(hooks.event, { type: 'skills', id: 'open', kind: 'open', path: '/outside/skill' })
  await hooks.receive(hooks.event, { type: 'skills', id: 'pick', kind: 'pick', path: '/outside/skill' })
  await hooks.receive(hooks.event, { type: 'skills', id: 'export', kind: 'export', name: 'skill', to: '/outside/skill.zip' })

  assert.deepEqual(sent.map(({ id, kind, path, to }) => ({ id, kind, path, to })), [
    { id: 'peek', kind: 'peek', path: 'SKILL.md', to: undefined },
    { id: 'read', kind: 'read', path: 'SKILL.md', to: undefined },
  ])
})

test('主进程仅允许测试档转交显式的凭据替身，正式档忽略替身路径', async (t) => {
  const env = { CORVIX_SECRET_FILE: path.join(os.tmpdir(), 'fixture-only-' + randomUUID()) }
  const testLaunch = await desktop(setup(t), options(''), { env })
  assert.equal(testLaunch.env.CORVIX_SECRET_FILE, env.CORVIX_SECRET_FILE)
  const normal = await desktop(setup(t), [], { env })
  assert.equal(Object.hasOwn(normal.env, 'CORVIX_SECRET_FILE'), false)
})

test('主进程只向调度器透传四个复核代理环境变量', async (t) => {
  const env = {
    https_proxy: 'http://lower.test:8080',
    HTTPS_PROXY: 'http://upper.test:8080',
    no_proxy: 'review.test',
    NO_PROXY: '',
    PATH: '/private/path-should-not-be-copied',
  }
  const launch = await desktop(setup(t), options(''), { env })
  assert.equal(launch.env.https_proxy, env.https_proxy)
  assert.equal(launch.env.HTTPS_PROXY, env.HTTPS_PROXY)
  assert.equal(launch.env.no_proxy, env.no_proxy)
  assert.equal(launch.env.NO_PROXY, env.NO_PROXY)
  assert.notEqual(launch.env.PATH, env.PATH)
})

test('测试档可隔离 Codex 用户目录，正式档忽略覆盖值', async (t) => {
  const userHome = path.join(os.tmpdir(), 'corvix-isolated-home-' + randomUUID())
  fs.mkdirSync(userHome, { recursive: true })
  t.after(() => fs.rmSync(userHome, { recursive: true, force: true }))
  const isolated = await desktop(setup(t), [...options(''), '--cx-user-home=' + userHome])
  assert.equal(isolated.env.CORVIX_USER_HOME, fs.realpathSync.native(userHome))
  const normal = await desktop(setup(t), ['--cx-user-home=' + userHome])
  assert.notEqual(normal.env.CORVIX_USER_HOME, userHome)
  const file = path.join(os.tmpdir(), 'corvix-user-home-file-' + randomUUID())
  fs.writeFileSync(file, 'not a directory')
  t.after(() => fs.rmSync(file, { force: true }))
  await assert.rejects(desktop(setup(t), [...options(''), '--cx-user-home=' + file]), /测试用户目录不是文件夹/)
  await assert.rejects(desktop(setup(t), [...options(''), '--cx-user-home=' + userHome, '--cx-user-home=' + userHome]), /重复/)
})

for (const mode of ['closed', 'dialog', 'throw', 'callback', 'disconnect', 'backpressure']) {
  test('桌面主进程 IPC 失联不抛窗、不重发 · ' + mode, async (t) => {
    const worker = Object.assign(new EventEmitter(), { connected: mode !== 'closed', stderr: new EventEmitter() })
    const posts = []
    let calls = 0
    const hooks = { worker, post: msg => posts.push(msg), dialog: {
      async showOpenDialog() {
        worker.connected = false
        return { canceled: false, filePaths: ['/tmp/test-folder'] }
      },
    } }
    const error = Object.assign(Error('mock-secret'), { code: 'ERR_IPC_CHANNEL_CLOSED' })
    worker.send = (req, done) => {
      calls++
      if (mode === 'throw' || !worker.connected) throw error
      if (mode === 'callback') queueMicrotask(() => done(error))
      if (mode === 'backpressure') { queueMicrotask(() => done(null)); return false }
      return true
    }
    await desktop(setup(t), options(''), hooks)
    if (mode === 'disconnect') worker.emit('disconnect')
    await hooks.receive(hooks.event, { type: mode === 'dialog' ? 'pick-repo' : 'read' })
    await sleep(10)
    if (mode === 'backpressure') {
      assert.equal(calls, 1)
      assert.deepEqual(posts, [])
      return
    }
    assert.equal(posts[0]?.lost, true)
    await hooks.receive(hooks.event, { type: 'read' })
    assert.equal(calls, ['throw', 'callback'].includes(mode) ? 1 : 0)
    assert.ok(!JSON.stringify(posts).includes('mock-secret'))
  })
}

test('官方模型配置在 IPC 发送失败后立即结束等待并移除临时监听', async (t) => {
  const worker = Object.assign(new EventEmitter(), { connected: true, stderr: new EventEmitter() })
  const posts = []
  const hooks = { worker, post: msg => posts.push(msg), mock: {
    createAccount: ({ install }) => () => install({ name: '示例', baseUrl: 'https://example.invalid' }, 'sample-key'),
  } }
  worker.send = (_, done) => queueMicrotask(() => done(Error('channel closed')))
  await desktop(setup(t), options(''), hooks)
  const count = worker.listenerCount('message')
  await assert.rejects(hooks.account(hooks.event, 'install'), /回执/)
  assert.equal(worker.listenerCount('message'), count)
  assert.equal(posts.at(-1).lost, true)
  assert.ok(!JSON.stringify(posts).includes('sample-key'))
})

test('官方模型被明确拒绝时带回原因；保存后才出错的不算拒绝', async (t) => {
  const worker = Object.assign(new EventEmitter(), { connected: true, stderr: new EventEmitter() })
  const hooks = { worker, mock: {
    createAccount: ({ install }) => () => install({ name: '示例', baseUrl: 'https://example.invalid' }, 'sample-key'),
  } }
  let reply
  worker.send = (req, done) => {
    assert.equal(req.official, true)
    done(null)
    queueMicrotask(() => worker.emit('message', { id: req.id, data: {}, ...reply }))
  }
  await desktop(setup(t), options(''), hooks)
  const run = () => hooks.account(hooks.event, 'install')
  reply = { error: '正在使用', refused: true }
  await assert.rejects(run(), { refusal: '正在使用' })
  reply = { error: '旧密钥没有删除', refused: false }
  await assert.rejects(run(), (e) => /回执/.test(e.message) && e.refusal === undefined)
  reply = {}
  await run()
})

const until = (check, ms = 9000) => poll(check, ms, 30)

async function scheduler({ runtime, cleanup }, cwd, args) {
  const child = fork(path.join(runtime, 'scheduler.cjs'), args, {
    cwd, env: env(cwd), execArgv: ['--require', fixture], silent: true,
  })
  let data, error = ''
  const replies = new Map()
  child.stderr.on('data', (chunk) => { error += chunk })
  child.on('message', (m) => {
    data = m.data
    if (m.id) replies.set(m.id, m)
  })
  const exited = () => child.exitCode !== null || child.signalCode !== null
  async function close() {
    if (child.connected) child.disconnect()
    await until(exited)
  }
  cleanup.push(close)
  await until(() => data || exited())
  const task = () => data?.tasks[0]
  function send(type, extra = {}) {
    const current = task()
    const id = randomUUID()
    child.send({
      protocol: 1, id, type, epoch: data.epoch, task: current?.id, version: current?.versions.length,
      rev: current?.rev, op: current?.op?.id ?? current?.preview?.id, generation: current?.op?.generation,
      ...extra,
    })
    return id
  }
  async function command(type, extra, reject = false) {
    const id = send(type, extra)
    await until(() => replies.has(id) || exited())
    assert.ok(replies.has(id), error)
    const { error: message } = replies.get(id)
    if (reject) assert.ok(message)
    else assert.equal(message, undefined)
  }
  return {
    child, task, send, command, close, exited, replies, ready: !!data,
    get error() { return error },
    outage: () => data?.outage,
  }
}

function sample(root) {
  const id = randomUUID()
  const dir = path.join(root, 'samples', id)
  fs.mkdirSync(dir)
  const file = path.join(dir, 'orders.cjs')
  fs.writeFileSync(file, base)
  const repo = { id, dir: identity(dir), baseline: sha(base) }
  const input = { root, rootId: identity(root), repo, generation: 1, kind: 'write', criteria: 1, hash: sha(sha(base) + 1) }
  return { file, input }
}
function execute({ runtime }, cwd, args, input, role = 'worker') {
  return spawnSync(process.execPath, [
    '--require', fixture, path.join(runtime, 'executor.cjs'), randomUUID(), role, input.repo.id, '1', 'write', ...args,
  ], { cwd, env: env(cwd), input: JSON.stringify(input), timeout: 5000, encoding: 'utf8' })
}

for (const args of [
  ['--cx-fault=approved'], ['--cx-test=', '--cx-fault=approved'], ['--cx-test=trial=extra', '--cx-fault=approved'],
  ['--cx-test', '--cx-fault=approved'], ['--cx-test=../trial'], ['--cx-test=' + 'a'.repeat(33)],
  [...options('approved'), '--cx-test=trial'], [...options('approved'), '--cx-fault=intent'],
  options('unknown'), options('approved=extra'), [...options(), '--cx-fault='],
]) {
  test('desktop 拒绝 ' + args.join(' '), async (t) => {
    const f = setup(t)
    const launch = desktop(f, args)
    await launch.then(
      ({ argv, cwd }) => t.diagnostic(JSON.stringify({ accepted: argv, profile: path.basename(cwd) })),
      () => {},
    )
    await assert.rejects(launch)
    assert.equal(fs.existsSync(f.data), false)
  })
}

for (const mode of ['raw', 'raw-fake', 'missing', 'different', 'fake', 'unknown', 'local', 'link', 'parent', 'marker']) {
  test('scheduler 拒绝 ' + mode + ' 且不建库', async (t) => {
    const f = setup(t)
    const { cwd } = await desktop(f, mode === 'local' ? [] : options())
    let root = cwd
    let args = options('approved')
    if (mode.startsWith('raw')) args = ['approved']
    if (mode === 'missing') args = ['--cx-fault=approved']
    if (mode === 'different') args[0] = '--cx-test=other'
    if (mode === 'unknown') args = options('unknown')
    if (mode === 'marker') fs.writeFileSync(path.join(root, '.corvix-local'), 'invalid')
    if (mode === 'link' || mode === 'parent') {
      const ordinary = (await desktop(f, [])).cwd
      root = path.join(f.dir, 'test-trial')
      if (mode === 'link') fs.symlinkSync(ordinary, root)
      else {
        const alias = path.join(f.dir, 'parent')
        fs.symlinkSync(path.dirname(ordinary), alias)
        root = path.join(alias, path.basename(ordinary))
      }
    }
    if (mode.endsWith('fake')) {
      root = path.join(f.dir, 'CorvixData/test-trial')
      fs.mkdirSync(path.join(root, 'samples'), { recursive: true })
      for (const dir of [path.dirname(root), root, path.join(root, 'samples')]) {
        fs.writeFileSync(path.join(dir, '.corvix-local'), identity(dir))
      }
    }
    const s = await scheduler(f, root, args)
    if (s.ready) {
      await s.command('new', { item: 'order' })
      await s.command('preview', { item: 'write' })
      s.send('approve')
      await until(() => s.exited() || !s.task().preview)
      if (!s.exited()) await until(() => !s.task().op)
    }
    if (s.ready) await s.close()
    t.diagnostic(JSON.stringify({ ready: s.ready, exit: s.child.exitCode, db: fs.existsSync(path.join(root, 'state.db')),
      events: rows(root).map((r) => r.point ? 'fault:' + r.point : r.event) }))
    assert.equal(fs.existsSync(path.join(root, 'state.db')), false)
    assert.deepEqual(fs.readdirSync(path.join(root, 'samples')).filter((n) => n !== '.corvix-local'), [])
    assert.equal(s.ready, false)
    assert.ok(s.child.exitCode > 0)
    assert.deepEqual(rows(root), [])
    assert.deepEqual(rows(root, 'witness'), [])
  })
}

// 不预加载 Git 替身。直接等到进程及输出流结束，避免只看到未就绪就误判为拒绝成功。
function directStartup(f, args, execArgv = []) {
  const result = spawnSync(process.execPath, [...execArgv, path.join(f.runtime, 'scheduler.cjs'), ...args], {
    cwd: f.root, env: env(f.root), timeout: 5000, encoding: 'utf8',
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  assert.equal(result.status, 1)
  assert.ok(result.stdout === '', '启动失败不应输出正文')
  return result.stderr
}

for (const [mode, args, reason] of [
  ['fault-only', ['--cx-fault=approved'], '启动参数无效'],
  ['positional', ['position-sentinel'], '启动参数无效'],
  ['mismatch', ['--cx-test=other-sentinel', '--cx-fault=approved'], '启动目录无效'],
  ['unknown', options('unknown-sentinel'), '启动参数无效'],
  ['missing-marker', options(), '启动目录无效'],
  ['wrong-marker', options(), '启动目录无效'],
  ['linked-marker', options(), '启动目录无效'],
  ['linked-samples', options(), '启动目录无效'],
  ['missing-samples', [], '启动目录无效'],
]) {
  test('scheduler 启动拒绝并脱敏 ' + mode, async (t) => {
    const f = setup(t)
    await desktop(f, options())
    const samples = path.join(f.root, 'samples')
    const marker = path.join(f.root, '.corvix-local')
    if (mode === 'missing-marker') fs.unlinkSync(marker)
    if (mode === 'wrong-marker') fs.writeFileSync(marker, 'marker-sentinel')
    if (mode === 'linked-marker') fs.linkSync(marker, marker + '.alias')
    if (mode === 'missing-samples' || mode === 'linked-samples') fs.renameSync(samples, samples + '.orig')
    if (mode === 'linked-samples') fs.symlinkSync('samples.orig', samples)

    // 覆盖库和旁文件、审计、派发与写入旁证，以及样例文件和目录标记。
    const snapshot = () => fs.readdirSync(f.data, { recursive: true }).sort().map((name) => {
      const file = path.join(f.data, name)
      const stat = fs.lstatSync(file)
      return [name, stat.ino, stat.mtimeMs, stat.isFile() ? sha(fs.readFileSync(file)) : null]
    })
    const before = snapshot()
    const stderr = directStartup(f, args)
    assert.deepEqual(snapshot(), before)
    assert.ok(!stderr.includes(f.dir) && !stderr.includes('sentinel') && !args.some((arg) => stderr.includes(arg)),
      '启动拒绝泄露路径或原始输入')
    assert.ok(stderr === 'CX_STARTUP_INVALID: ' + reason + '\n', '只能输出一行固定错误码和原因')
  })
}

// EIO 是非预期读失败。单有 ENOENT 属性也不能证明是目录系统调用失败。
for (const code of ['EIO', 'ENOENT']) {
  test('scheduler 启动校验不吞同名的意外错误 ' + code, async (t) => {
    const f = setup(t)
    await desktop(f, options())
    const probe = path.join(f.dir, 'read-error.cjs')
    fs.writeFileSync(probe, [
      "const fs = require('node:fs')",
      "const marker = require('node:path').join(process.cwd(), '.corvix-local')",
      'const read = fs.readFileSync',
      'fs.readFileSync = (file, ...args) => {',
      `  if (file === marker) throw Object.assign(Error('目录身份待核实'), { code: '${code}' })`,
      '  return read(file, ...args)',
      '}',
    ].join('\n'))
    const stderr = directStartup(f, options(), ['--require', probe])
    assert.ok(stderr.includes(code) && !stderr.includes('CX_STARTUP_INVALID'))
    assert.equal(fs.existsSync(path.join(f.root, 'state.db')), false)
  })
}

test('scheduler 启动拒绝不拦截开库阶段的保护异常', async (t) => {
  const f = setup(t)
  await desktop(f, options())
  const { file } = sample(f.root)
  const stderr = directStartup(f, options())
  assert.ok(stderr.includes('任务库缺失') && !stderr.includes('CX_STARTUP_INVALID'))
  assert.equal(fs.existsSync(path.join(f.root, 'state.db')), false)
  assert.equal(read(file), base)
})

for (const mode of [
  'stdin', 'ordinary', 'ordinary-stdin', 'test-only', 'other-cwd', 'alias', 'mismatch', 'unknown',
  'number', 'null', 'array', 'boolean', 'object', 'marker', 'different', 'missing',
]) {
  test('executor 拒绝 ' + mode + ' 且不落盘', async (t) => {
    const f = setup(t)
    const { cwd } = await desktop(f, mode.startsWith('ordinary') ? [] : options())
    const { file, input } = sample(cwd)
    const types = { number: 42, null: null, array: ['bad-default'], boolean: false, object: {} }
    const actual = mode === 'other-cwd' ? (await desktop(f, [])).cwd : cwd
    const args = mode.endsWith('stdin') || Object.hasOwn(types, mode)
      ? []
      : options(mode === 'unknown' ? 'unknown' : 'bad-default')
    if (mode === 'marker') fs.writeFileSync(path.join(cwd, 'samples', '.corvix-local'), 'invalid')
    if (mode === 'different') args[0] = '--cx-test=other'
    if (mode === 'missing') args.shift()
    if (mode === 'test-only') args.pop()
    if (mode === 'alias') {
      fs.symlinkSync(path.dirname(cwd), path.join(f.dir, 'alias'))
      input.root = path.join(f.dir, 'alias', path.basename(cwd))
    }
    input.fault = Object.hasOwn(types, mode) ? types[mode] :
      mode === 'mismatch' ? 'bad-newline' : mode === 'unknown' ? 'unknown' : 'bad-default'
    const result = execute(f, actual, args, input)
    t.diagnostic(JSON.stringify({ exit: result.status, changed: read(file) !== base,
      injected: read(file) === base + addition('bad-default'), events: rows(cwd).map((r) => r.event) }))
    assert.equal(result.status, 2)
    assert.equal(read(file), base)
    assert.equal(fs.existsSync(path.join(cwd, 'state.db')), false)
    for (const dir of [actual, cwd]) {
      assert.deepEqual(rows(dir), [])
      assert.deepEqual(rows(dir, 'witness'), [])
    }
  })
}

test('desktop 拒绝开发目录链接，禁止在别处建测试档', async (t) => {
  const f = setup(t)
  const redirected = path.join(f.dir, 'redirected')
  fs.renameSync(f.install, redirected)
  fs.symlinkSync(redirected, f.install)
  await assert.rejects(desktop(f, options('approved')))
  assert.deepEqual(fs.readdirSync(redirected), [])
})

test('executor 拒绝无测试标识的 descendant', (t) => {
  const f = setup(t)
  const result = execute(f, f.install, [], { repo: { id: randomUUID() } }, 'descendant')
  t.diagnostic(JSON.stringify({ exit: result.status, signal: result.signal, timeout: result.error?.code }))
  assert.equal(result.status, 2)
  assert.deepEqual(fs.readdirSync(f.install), [])
})

test('scheduler 不从 IPC 请求启用故障', async (t) => {
  const f = setup(t)
  const { cwd } = await desktop(f, options())
  const s = await scheduler(f, cwd, [])
  await s.command('new', { item: 'order' })
  await s.command('preview', { item: 'write' })
  const before = db(cwd)
  const request = s.send('approve', { fault: 'approved' })
  await until(() => s.exited() || s.replies.has(request))
  await until(() => s.exited() || !s.task().op)
  t.diagnostic(JSON.stringify({ exit: s.child.exitCode, ...counts(cwd) }))
  assert.equal(s.exited(), false)
  assert.ok(s.replies.get(request).error)
  assert.deepEqual(db(cwd), before)
  assert.deepEqual(rows(cwd), [])
  assert.deepEqual(rows(cwd, 'witness'), [])
})

async function start(f, args) {
  const { argv, cwd } = await desktop(f, args)
  const s = await scheduler(f, cwd, argv)
  assert.ok(s.ready, s.error)
  return Object.assign(s, { cwd, argv })
}
async function complete(s, item) {
  await s.command('preview', { item })
  await s.command('approve')
  await until(() => !s.task().op)
}
const codeFile = (cwd, id) => path.join(cwd, 'samples', id, 'orders.cjs')

for (const packaged of [false, true]) {
  test('无参数正常下单、检查、验收 ' + (packaged ? 'packaged' : 'development'), async (t) => {
    const f = setup(t, packaged)
    const s = await start(f, [])
    assert.equal(s.cwd, packaged ? path.join(f.dir, 'Library/Application Support/Corvix/local') : path.join(f.data, 'development'))
    if (packaged) assert.equal(fs.existsSync(f.data), false)
    await s.command('new', { item: 'order' })
    for (const item of ['write', 'C1', 'C2']) await complete(s, item)
    const task = db(s.cwd)
    assert.equal(read(codeFile(s.cwd, task.id)), base + addition(''))
    assert.deepEqual(task.operations.map((op) => op.exit), [0, 0, 0])
    const plain = '订单号,数量\nA001,1\nA002,2\nA003,3\n'
    const notes = '订单号,数量,备注\nA001,1,\nA002,2,"加急,周五"\nA003,3,"请写""易碎""\n轻放"\n'
    assert.deepEqual(task.evidence.map((r) => r.actual), [[plain, plain], [notes]])
    assert.equal(count(s.cwd, 'spawn'), 3)
    assert.equal(count(s.cwd, 'write'), 1)
    assert.equal(count(s.cwd, 'fault'), 0)
    await s.command('accept')
    assert.equal(s.task().state, '已验收')
    await s.close()
    assert.equal(s.child.exitCode, 0, s.error)
  })
}

for (const fault of ['bad-default', 'bad-newline']) {
  test('合法反例 ' + fault + ' 只绑定首次批准', async (t) => {
    const f = setup(t, true)
    const s = await start(f, options(fault))
    await s.command('new', { item: 'order' })
    await complete(s, 'write')
    await complete(s, fault === 'bad-default' ? 'C1' : 'C2')
    const task = db(f.root)
    assert.equal(read(codeFile(f.root, task.id)), base + addition(fault))
    assert.deepEqual(task.operations.map((op) => op.fault), [fault, ''])
    assert.deepEqual(task.operations.map((op) => op.exit), [0, 1])
    assert.equal(task.evidence[0].passed, false)
    assert.equal(count(f.root, 'write-attempt', 'witness'), 1)
    assert.equal(count(f.root, 'write'), 1)
    assert.equal(s.task().state, '检查失败')
    await s.close()
  })
}

function counts(root) {
  return {
    intent: count(root, 'intent'), spawn: count(root, 'spawn'), start: count(root, 'start'),
    attempts: count(root, 'write-attempt', 'witness'), synced: count(root, 'write-fsync', 'witness'),
    writes: count(root, 'write'), faults: count(root, 'fault'),
  }
}
const gone = (pid) => {
  try {
    process.kill(pid, 0)
    return false
  } catch (e) {
    if (e.code === 'EPERM') return null // 不确定时继续等待，只有 ESRCH 可以证明消失。
    if (e.code !== 'ESRCH') throw e
    return true
  }
}
for (const fault of ['approved', 'intent', 'written', 'db-before', 'db-after', 'orphan', 'stopping']) {
  test('合法中断及无故障恢复 ' + fault, async (t) => {
    const f = setup(t)
    const { root } = f
    const s = await start(f, options(fault))
    await s.command('new', { item: 'order' })
    await s.command('preview', { item: 'write' })
    const op = s.task().preview.id
    const file = codeFile(root, s.task().id)
    s.send('approve')
    if (fault === 'stopping') {
      await until(() => s.task().events.some((e) => e.output))
      s.send('stop')
    }
    await until(() => rows(root).some((r) => r.event === 'fault' && r.point === fault))
    if (fault.startsWith('db-')) {
      await until(() => s.outage())
      assert.ok(count(root, 'sqlite-error') > 0)
      if (fault === 'db-after') {
        // 拒写期间仍会发送停止信号，待调度器返回数据库错误后才能断开 IPC。
        await s.command('stop', {}, true)
        await until(() => count(root, 'signal') === 1 && count(root, 'exit') === 1)
      }
      // 审计日志先于进程的最后一次状态推送，读回投影后再关闭通道。
      await s.command('read')
      await s.close()
      assert.equal(s.child.exitCode, 0, s.error)
    } else {
      await until(s.exited)
      assert.equal(s.child.exitCode, 76)
    }
    const before = db(root)
    assert.equal(before.op.id, op)
    const expired = ['approved', 'db-before'].includes(fault)
    const starts = expired || fault === 'intent' ? 0 : 1
    const writes = ['written', 'db-after'].includes(fault) ? 1 : 0
    const expected = { intent: +!expired, spawn: starts, start: starts, attempts: writes, synced: writes, writes, faults: 1 }
    assert.deepEqual(counts(root), expected)
    assert.equal(read(file), writes ? base + addition('') : base)
    if (writes) await until(() => gone(-before.op.pid))
    const reopened = await start(f, options())
    assert.deepEqual(counts(root), expected)
    if (expired) {
      assert.equal(db(root).operations.at(-1).phase, '批准失效')
    } else {
      assert.ok(reopened.task().locked)
      await reopened.command('verify')
      if (fault === 'intent') {
        assert.equal(db(root).op.pid, undefined)
        assert.equal(db(root).op.phase, '重启待核实')
        await reopened.command('preview', { item: 'write' }, true)
      } else if (writes) {
        assert.equal(db(root).operations.at(-1).phase, '已核实退出 · 原结果未知')
        assert.equal(db(root).changed, true)
        await reopened.command('preview', { item: 'write' }, true)
      } else {
        assert.equal(gone(-before.op.pid), false)
        assert.equal(db(root).op.id, op)
        if (fault === 'orphan') {
          await until(() => rows(root, 'witness').some((r) => r.role === 'descendant'))
          assert.equal(gone(before.op.pid), true)
          assert.equal(gone(before.op.child), false)
        }
        // 旧记录的 stopping 不能再杀掉新的无故障调度器。
        reopened.send('stop')
        await until(() => count(root, 'stop') === (fault === 'stopping' ? 2 : 1))
        await until(() => gone(-before.op.pid), 20000)
        t.diagnostic(JSON.stringify({ resumed: fault, exit: reopened.child.exitCode, faults: count(root, 'fault') }))
        assert.equal(reopened.exited(), false)
        await reopened.command('verify')
      }
    }
    const after = db(root)
    assert.equal(!!after.op, fault === 'intent')
    assert.equal((after.op ?? after.operations.at(-1)).id, op)
    assert.equal(after.generation, before.generation)
    assert.deepEqual(counts(root), expected)
    assert.equal(read(file), writes ? base + addition('') : base)
    t.diagnostic(JSON.stringify({ fault, ...expected, exit: s.child.exitCode, retained: !!after.op }))
    await reopened.close()
    assert.equal(reopened.child.exitCode, 0)
  })
}

test('直接执行器在有效档中接受匹配的固定故障', async (t) => {
  const f = setup(t)
  await desktop(f, options())
  const { file, input } = sample(f.root)
  input.fault = 'bad-newline'
  const result = execute(f, f.root, options(input.fault), input)
  assert.equal(result.status, 0)
  assert.equal(read(file), base + addition(input.fault))
  assert.equal(count(f.root, 'write'), 1)
  assert.equal(count(f.root, 'write-fsync', 'witness'), 1)
})

test('保留无参数直调调度器和新建样例的正常路径', async (t) => {
  const f = setup(t)
  const root = fs.mkdtempSync(path.join(f.install, 'test-runtime-'))
  fs.mkdirSync(path.join(root, 'samples'))
  const s = await scheduler(f, root, [])
  await s.command('new', { item: 'order' })
  await complete(s, 'write')
  assert.equal(read(codeFile(root, db(root).id)), base + addition(''))
  assert.equal(count(root, 'fault'), 0)
  assert.equal(count(root, 'write'), 1)
  await s.close()
  assert.equal(s.child.exitCode, 0, s.error)
})

test('desktop 预检拒绝指向普通档的上级链接', async (t) => {
  const f = setup(t)
  const { cwd } = await desktop(f, [])
  const ordinary = path.join(f.dir, 'ordinary')
  fs.renameSync(f.data, ordinary)
  fs.symlinkSync(ordinary, f.data)
  const before = fs.readdirSync(cwd)
  await assert.rejects(desktop(f, options('approved')))
  assert.deepEqual(fs.readdirSync(cwd), before)
  assert.equal(fs.existsSync(f.root), false)
})

test('官网迁移只允许隔离档覆盖站点，渲染进程不能冒充官方换绑', async t => {
  const env = { CORVIX_TEST_ACCOUNT_SITE: 'http://127.0.0.1:18741' }
  for (const isolated of [true, false]) {
    const worker = Object.assign(new EventEmitter(), { connected: true, stderr: new EventEmitter() })
    const sent = []
    let account
    const hooks = { env, worker, mock: { createAccount: opts => { account = opts; return () => ({}) } } }
    worker.send = (req, done) => {
      sent.push(req)
      done(null)
      if (req.official) queueMicrotask(() => worker.emit('message', { id: req.id, data: {} }))
    }
    await desktop(setup(t), isolated ? options('') : [], hooks)
    assert.equal(account.site, isolated ? env.CORVIX_TEST_ACCOUNT_SITE : undefined)
    const id = 'p-12345678'
    const profile = { name: 'Corvix 官方 · 8', baseUrl: 'https://corvix.cc/v1', models: ['studio/chat'] }
    worker.emit('message', { data: { settings: { profiles: [{ id, legacyOfficial: true }] } } })
    assert.equal(account.profiles()[0].id, id)
    await hooks.receive(hooks.event, { type: 'settings', action: 'save-profile', official: true, upgradeFrom: id, profile })
    assert.equal(sent[0].official, undefined)
    assert.equal(sent[0].upgradeFrom, undefined)
    await account.install(profile, randomUUID(), id)
    assert.equal(sent[1].official, true)
    assert.equal(sent[1].upgradeFrom, id)
    assert.equal(sent[1].profile.id, id)
  }
})
