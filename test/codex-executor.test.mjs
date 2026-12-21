// A2 · 真实仓库任务与 Codex 执行器。Codex 一律用替身，不调用真实服务。
import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const codex = require('../runtime/codex.cjs')
const { openRepo, createWorkspace } = require('../runtime/repo.cjs')
const { snapshot } = require('../runtime/snapshot.cjs')
const { identity } = require('../runtime/repository.cjs')

const fixtures = path.join(import.meta.dirname, 'fixtures')
const fake = path.join(fixtures, 'fake-codex.mjs')
const KEY = 'sk-test-' + randomUUID()

function git(dir, ...args) {
  const r = spawnSync('/usr/bin/git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost.invalid', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

function tempDir(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), prefix)))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeRepo(t) {
  const dir = path.join(tempDir(t, 'cx-src-'), 'orders')
  fs.mkdirSync(dir)
  git(dir, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'orders.csv'), 'id,qty\nA001,1\n')
  fs.writeFileSync(path.join(dir, '.gitignore'), 'build/\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'base')
  return dir
}

// 生成一个 shell 包装脚本，把场景变量固定下来。真实路径里 Codex 只拿到白名单环境变量，测试变量必须写死在脚本里。
function fakeCodex(dir, vars = {}) {
  const file = path.join(dir, 'codex')
  const lines = Object.entries(vars).map(([k, v]) => `export ${k}='${v}'`)
  fs.writeFileSync(file, ['#!/bin/sh', ...lines, `exec '${process.execPath}' '${fake}' "$@"`, ''].join('\n'), {
    mode: 0o755,
  })
  return file
}

async function until(check, ms = 15000) {
  const end = Date.now() + ms
  while (!check()) {
    assert.ok(Date.now() < end, '超时 ' + check)
    await sleep(20)
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    if (e.code !== 'ESRCH') throw e
    return false
  }
}

// ---------- 事件解析与启动参数 ----------

test('按真实录制的 Codex 事件解析会话、消息、命令和用量', () => {
  const lines = fs.readFileSync(path.join(fixtures, 'codex-real-events.jsonl'), 'utf8').trim().split('\n')
  const events = lines.map(codex.normalize).filter(Boolean)
  const session = events.find((e) => e.type === 'session')
  assert.equal(session.sessionId, JSON.parse(lines[0]).thread_id)
  const final = events.filter((e) => e.type === 'message' && e.final)
  assert.equal(final.length, 1)
  const commands = events.filter((e) => e.type === 'command')
  assert.match(commands.at(-1).text, /^命令完成 · 退出码 0/)
  const usage = events.find((e) => e.type === 'usage')
  assert.equal(typeof usage.usage.input, 'number')
  // 工具调用外壳和进行中的消息不单独显示。
  assert.ok(!events.some((e) => e.text === undefined))

  const resumed = fs.readFileSync(path.join(fixtures, 'codex-real-resume-readonly.jsonl'), 'utf8').trim().split('\n')
  const failed = resumed.map(codex.normalize).filter((e) => e?.type === 'command').at(-1)
  assert.match(failed.text, /^命令失败 · 退出码 未知/)
})

test('认不出的事件原样保留，不丢弃', () => {
  assert.deepEqual(codex.normalize('not json'), { type: 'unknown', text: 'not json' })
  const raw = JSON.stringify({ type: 'something.new', x: 1 })
  assert.deepEqual(codex.normalize(raw), { type: 'unknown', text: raw })
  const item = JSON.stringify({ type: 'item.completed', item: { type: 'new_kind' } })
  assert.equal(codex.normalize(item).type, 'unknown')
})

test('启动参数固定为 workspace-write，不含任何跳过确认的参数', () => {
  const args = codex.execArgs({ workspace: '/w' })
  // 不传 -o：最后一条消息从已遮蔽的事件流里取，避免 Codex 先写明文文件。
  assert.deepEqual(args, ['exec', '--json', '-C', '/w', '-s', 'workspace-write', '-'])
  for (const flag of codex.FORBIDDEN) assert.ok(!args.includes(flag), flag)
})

test('Codex 的环境只含白名单变量，复核密钥不会传过去', () => {
  const env = codex.env({
    CORVIX_USER_HOME: '/Users/someone',
    CORVIX_USER_PATH: '/opt/bin:/usr/bin',
    CORVIX_REVIEW_API_KEY: KEY,
    CORVIX_REVIEW_BASE_URL: 'https://example.invalid/v1',
    OPENAI_API_KEY: 'sk-other',
    CODEX_HOME: '/Users/someone/.codex',
  })
  assert.equal(env.HOME, '/Users/someone')
  assert.equal(env.PATH, '/opt/bin:/usr/bin')
  assert.equal(env.CODEX_HOME, '/Users/someone/.codex')
  assert.deepEqual(Object.keys(env).sort(), ['CODEX_HOME', 'HOME', 'LANG', 'LOGNAME', 'PATH', 'SHELL', 'USER'])
  assert.ok(!JSON.stringify(env).includes(KEY))
})

test('Codex 检测区分未安装、登录未知和可运行', (t) => {
  const dir = tempDir(t, 'cx-detect-')
  assert.equal(codex.detect({ CORVIX_CODEX_PATH: path.join(dir, 'nope') }).status, 'missing')
  // 没有显式路径、PATH 里也没有时，不使用兜底路径则判定为未安装。
  assert.equal(codex.detect({ CORVIX_USER_PATH: dir }, null).status, 'missing')
  const ok = codex.detect({ CORVIX_CODEX_PATH: fakeCodex(dir), CORVIX_USER_PATH: process.env.PATH })
  assert.equal(ok.status, 'runnable')
  assert.equal(ok.version, 'codex-cli 0.0.0-fake')
  fs.rmSync(path.join(dir, 'codex'))
  const out = codex.detect({ CORVIX_CODEX_PATH: fakeCodex(dir, { FAKE_CODEX_LOGIN: 'out' }), CORVIX_USER_PATH: process.env.PATH })
  assert.equal(out.status, 'login-unknown')
  // 不指定显式路径时，从用户 PATH 中找到 codex。
  assert.equal(codex.detect({ CORVIX_USER_PATH: dir + ':/usr/bin' }, null).path, path.join(dir, 'codex'))
})

// ---------- 仓库与工作树 ----------

test('打开仓库：只接受有提交的仓库根目录，并报告未提交改动', (t) => {
  const repo = makeRepo(t)
  const clean = openRepo(repo)
  assert.equal(clean.path, repo)
  assert.equal(clean.branch, 'main')
  assert.equal(clean.dirty, false)

  fs.writeFileSync(path.join(repo, 'orders.csv'), 'changed\n')
  fs.writeFileSync(path.join(repo, 'new.txt'), 'x')
  fs.mkdirSync(path.join(repo, 'build'))
  fs.writeFileSync(path.join(repo, 'build', 'ignored.txt'), 'x')
  const dirty = openRepo(repo)
  assert.equal(dirty.dirty, true)
  assert.equal(dirty.dirtyCount, 2)

  fs.mkdirSync(path.join(repo, 'sub'))
  assert.throws(() => openRepo(path.join(repo, 'sub')), /请选择仓库的根目录/)
  assert.throws(() => openRepo(tempDir(t, 'cx-plain-')), /不是 Git 仓库/)
  const empty = tempDir(t, 'cx-empty-')
  git(empty, 'init', '-q')
  assert.throws(() => openRepo(empty), /还没有任何提交/)
  assert.throws(() => openRepo('relative/path'), /绝对路径/)
})

test('建工作树只登记分支和工作树，不改用户工作区', (t) => {
  const repo = makeRepo(t)
  fs.writeFileSync(path.join(repo, 'wip.txt'), '用户自己的未提交文件\n')
  const before = git(repo, 'status', '--porcelain')
  const head = git(repo, 'rev-parse', 'HEAD')
  const root = tempDir(t, 'cx-data-')
  const id = randomUUID()
  const ws = createWorkspace(openRepo(repo), root, id)
  assert.equal(ws.workspace, path.join(root, 'worktrees', id))
  assert.equal(ws.branch, 'corvix/' + id.slice(0, 8))
  assert.equal(ws.baseline, head)
  assert.equal(ws.dir, identity(ws.workspace))
  assert.ok(!fs.existsSync(path.join(ws.workspace, 'wip.txt')))
  assert.equal(git(repo, 'status', '--porcelain'), before)
  assert.equal(git(repo, 'rev-parse', 'HEAD'), head)
  assert.equal(git(repo, 'branch', '--show-current'), 'main')
  assert.throws(() => createWorkspace(openRepo(repo), root, id), /已存在/)
  assert.throws(() => createWorkspace(openRepo(repo), root, randomUUID(), '--evil'), /基线引用无效/)
})

// ---------- 快照 ----------

test('快照哈希在修改、新增、只改暂存区、切换分支时都会变化，忽略文件不计入', (t) => {
  const repo = makeRepo(t)
  const baseline = git(repo, 'rev-parse', 'HEAD')
  const hashes = new Set()
  const take = () => {
    const s = snapshot(repo, baseline, 1)
    assert.ok(!hashes.has(s.hash), '快照哈希没有变化')
    hashes.add(s.hash)
    return s
  }
  take()
  fs.mkdirSync(path.join(repo, 'build'))
  fs.writeFileSync(path.join(repo, 'build', 'out.txt'), 'x')
  assert.ok(hashes.has(snapshot(repo, baseline, 1).hash), '被忽略的文件不应改变快照')

  fs.writeFileSync(path.join(repo, 'orders.csv'), 'id,qty\nA001,2\n')
  assert.deepEqual(take().layers.map((l) => [l.layer, l.file]), [['未暂存', 'orders.csv']])
  fs.writeFileSync(path.join(repo, 'notes.txt'), 'hello\n')
  assert.deepEqual(take().untracked.map((u) => u.file), ['notes.txt'])
  git(repo, 'add', 'orders.csv')
  const staged = take()
  assert.ok(staged.layers.some((l) => l.layer === '已暂存'))
  git(repo, 'checkout', '-q', '-b', 'other')
  take()
  // 验收条件修订号也计入哈希。
  assert.notEqual(snapshot(repo, baseline, 2).hash, snapshot(repo, baseline, 1).hash)
})

// ---------- 调度器集成 ----------

function harness(t, vars = {}, extraEnv = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), 'cx-a2-')))
  const runtime = path.join(dir, 'runtime')
  fs.cpSync(path.join(import.meta.dirname, '../runtime'), runtime, { recursive: true })
  const data = path.join(dir, 'installs', 'CorvixData')
  const root = path.join(data, 'test-a2')
  fs.mkdirSync(path.join(root, 'samples'), { recursive: true })
  for (const folder of [data, root, path.join(root, 'samples')])
    fs.writeFileSync(path.join(folder, '.corvix-local'), identity(folder), { flag: 'wx' })
  const record = path.join(dir, 'codex-calls.ndjson')
  const bin = fakeCodex(dir, { FAKE_CODEX_RECORD: record, ...vars })
  const workers = []
  const groups = new Set()
  t.after(async () => {
    for (const w of workers) await w.close()
    // 失败时也要先结束替身进程组，再删目录。
    for (const pid of groups) {
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {}
      await until(() => !alive(pid), 20000)
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function launch() {
    const child = fork(path.join(runtime, 'scheduler.cjs'), ['--cx-test=a2'], {
      cwd: root,
      execArgv: [],
      silent: true,
      env: {
        HOME: root,
        TMPDIR: root,
        PATH: '/usr/bin:/bin',
        CORVIX_USER_HOME: dir,
        CORVIX_USER_PATH: process.env.PATH,
        CORVIX_CODEX_PATH: bin,
        CORVIX_REVIEW_API_KEY: KEY,
        ...extraEnv,
      },
    })
    let data
    let stderr = ''
    const replies = []
    child.stderr.on('data', (c) => (stderr += c))
    child.on('message', (m) => {
      data = m.data
      if (m.id) replies.push(m)
      for (const x of data?.tasks ?? []) if (x.op?.pid) groups.add(x.op.pid)
    })
    const task = () => data?.tasks.find((x) => x.id === data.selected)
    async function command(type, extra = {}, expected) {
      const item = task()
      const id = randomUUID()
      child.send({
        protocol: 1,
        type,
        id,
        epoch: data.epoch,
        task: item?.id,
        version: item?.versions.length,
        rev: item?.rev,
        op: item?.op?.id ?? item?.preview?.id,
        generation: item?.op?.generation,
        ...extra,
      })
      await until(() => replies.some((m) => m.id === id) || child.exitCode !== null)
      const reply = replies.find((m) => m.id === id)
      assert.ok(reply, type)
      if (expected) assert.match(reply.error ?? '', expected)
      else assert.equal(reply.error, undefined, type + ' · ' + reply.error)
      return reply
    }
    async function close() {
      if (child.connected) child.disconnect()
      await until(() => child.exitCode !== null || child.signalCode !== null)
    }
    const w = {
      child,
      task,
      command,
      close,
      get data() {
        return data
      },
      get stderr() {
        return stderr
      },
    }
    workers.push(w)
    return w
  }
  const calls = () =>
    fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
  return { dir, root, launch, calls }
}

async function newTask(w, repo) {
  await until(() => w.data)
  await w.command('open-repo', { path: repo })
  assert.equal(w.data.opened.path, repo)
  assert.equal(w.data.tools.status, 'runnable')
  await w.command('new', {
    item: 'repo',
    path: repo,
    title: '新增备注文件',
    goal: '在仓库根目录新建 notes.txt',
    conditions: ['notes.txt 存在', '不改动 orders.csv'],
  })
  return w.task()
}

test('真实仓库任务：Codex 在隔离工作树里实施，退出码、会话和版本都如实记录', async (t) => {
  const repo = makeRepo(t)
  const { root, launch, calls } = harness(t)
  const w = launch()
  await until(() => w.data)

  // 源仓库有未提交改动时拒绝建任务。
  fs.writeFileSync(path.join(repo, 'wip.txt'), 'x')
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'repo', path: repo, title: 't', goal: 'g', conditions: ['c'] }, /未提交改动/)
  fs.rmSync(path.join(repo, 'wip.txt'))
  const sourceStatus = git(repo, 'status', '--porcelain')

  const task = await newTask(w, repo)
  assert.equal(task.type, 'repo')
  assert.deepEqual(task.conditions.map((c) => c.id), ['C1', 'C2'])
  assert.equal(task.versions.length, 1)
  assert.equal(task.state, '待开始')

  await w.command('preview', { item: 'implement' })
  assert.equal(w.task().preview.kind, 'implement')
  assert.match(w.task().preview.prompt, /不要执行 git commit/)
  await w.command('approve')
  await until(() => !w.task().op && w.task().operations.at(-1)?.phase === '正常退出')

  const t1 = w.task()
  const op = t1.operations.at(-1)
  assert.equal(op.exit, 0)
  assert.equal(op.toolExit, 0)
  assert.equal(op.session, 'fake-thread-0001')
  assert.match(op.lastMessage, /^已新建 notes\.txt。提示词长度 \d+$/)
  assert.equal(t1.changed, true)
  assert.equal(t1.versions.length, 2)
  assert.deepEqual(t1.versions.at(-1).untracked.map((u) => u.file), ['notes.txt'])
  assert.ok(t1.events.some((e) => e.output && e.kind === 'message' && e.final))
  assert.ok(t1.events.some((e) => e.output && e.kind === 'usage'))
  // A3 起，实施完成但当前版本还没有复核时显示“待复核”。
  assert.equal(t1.state, '待复核')

  // 写入只发生在工作树里，源仓库不变。
  assert.equal(fs.readFileSync(path.join(t1.repo.workspace, 'notes.txt'), 'utf8'), 'hello\n')
  assert.ok(!fs.existsSync(path.join(repo, 'notes.txt')))
  assert.equal(git(repo, 'status', '--porcelain'), sourceStatus)

  // Codex 收到的参数和环境：workspace-write、无跳过确认参数、没有复核密钥。
  const exec = calls().find((c) => c.args[0] === 'exec')
  assert.deepEqual(exec.args.slice(0, 6), ['exec', '--json', '-C', t1.repo.workspace, '-s', 'workspace-write'])
  assert.equal(fs.realpathSync.native(exec.cwd), t1.repo.workspace)
  assert.ok(!exec.env.some((k) => k.startsWith('CORVIX_')))
  for (const file of ['stdout.jsonl', 'stderr.log'])
    assert.ok(fs.existsSync(path.join(root, 'runs', op.id, file)), file)
  // Codex 不再自己写最后一条消息文件。
  assert.ok(!fs.existsSync(path.join(root, 'runs', op.id, 'last.txt')))
  const stored = fs.readFileSync(path.join(root, 'state.db'))
  assert.ok(!stored.includes(KEY), '任务库里不能出现复核密钥')
  assert.ok(!fs.readFileSync(path.join(root, 'audit.ndjson'), 'utf8').includes(KEY))

  // 人工核实按用户填写的条件编号。
  await w.command('manual', { item: 'C3', verdict: 'pass', reference: 'r', note: '实测依据' }, /通过或不通过/)
  await w.command('manual', { item: 'C1', verdict: 'pass', reference: 'notes.txt', note: '已打开文件确认' })
  assert.equal(w.task().results.find((r) => r.item === 'C1').status, '通过')
})

test('停止：已请求停止和已确认停止分开记录，确认后才释放占用', async (t) => {
  const repo = makeRepo(t)
  const { launch } = harness(t, { FAKE_CODEX_SCENARIO: 'slow' })
  const w = launch()
  await newTask(w, repo)
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await until(() => w.task().op?.phase === '执行中' && w.task().op?.child)
  const { pid, child } = w.task().op
  await w.command('stop')
  assert.ok(w.task().events.some((e) => e.title === '停止请求已受理'))
  await until(() => !w.task().op)
  const op = w.task().operations.at(-1)
  assert.equal(op.phase, '已停止')
  assert.equal(op.exit, 143)
  assert.ok(!alive(pid) && !alive(child))
})

test('调度器重启时 Codex 仍在运行：保留占用、任务锁定，不允许再派写入', async (t) => {
  const repo = makeRepo(t)
  const { launch } = harness(t, { FAKE_CODEX_SCENARIO: 'slow' })
  const first = launch()
  await newTask(first, repo)
  await first.command('preview', { item: 'implement' })
  await first.command('approve')
  await until(() => first.task().op?.phase === '执行中' && first.task().op?.child)
  const { pid } = first.task().op
  // 模拟调度器崩溃：直接杀掉调度进程，Codex 包装进程自成进程组，继续运行。
  first.child.kill('SIGKILL')
  await until(() => first.child.exitCode !== null || first.child.signalCode !== null)
  assert.ok(alive(pid))

  const second = launch()
  await until(() => second.data)
  const task = second.task() ?? second.data.tasks[0]
  assert.equal(task.op.phase, '失联 · 只读')
  assert.equal(task.locked, true)
  await second.command('preview', { item: 'implement' }, /工作树已有占用/)
  // 清理：测试自己结束替身进程组。
  process.kill(-pid, 'SIGTERM')
  await until(() => !alive(pid), 20000)
})

// ---------- R 复核（12-21）指出的问题 ----------

test('复核修正 · 只改文件类型（T）也算有改动；重命名只计一处', (t) => {
  const repo = makeRepo(t)
  fs.rmSync(path.join(repo, 'orders.csv'))
  fs.symlinkSync('missing-target', path.join(repo, 'orders.csv'))
  const typed = openRepo(repo)
  assert.equal(typed.dirty, true)
  assert.equal(typed.dirtyCount, 1)
  git(repo, 'checkout', '--', 'orders.csv')
  assert.equal(openRepo(repo).dirty, false)
  git(repo, 'mv', 'orders.csv', 'renamed.csv')
  const renamed = openRepo(repo)
  assert.equal(renamed.dirty, true)
  assert.equal(renamed.dirtyCount, 1)
})

test('复核修正 · 超过 1 MB 的新文件等长改写，快照会变化', (t) => {
  const repo = makeRepo(t)
  const baseline = git(repo, 'rev-parse', 'HEAD')
  const file = path.join(repo, 'big.txt')
  fs.writeFileSync(file, 'A'.repeat(1024 * 1024 + 1))
  const a = snapshot(repo, baseline, 1)
  assert.equal(a.untracked[0].basis, 'content')
  assert.equal(a.untracked[0].text, undefined, '超过 1 MB 不生成差异正文')
  fs.writeFileSync(file, 'B'.repeat(1024 * 1024 + 1))
  assert.notEqual(snapshot(repo, baseline, 1).hash, a.hash)

  // 超过 16 MB 按文件元数据判断，任何写入都会改变摘要。
  const huge = path.join(repo, 'huge.bin')
  fs.writeFileSync(huge, Buffer.alloc(16 * 1024 * 1024 + 1, 1))
  const b = snapshot(repo, baseline, 1)
  assert.equal(b.untracked.find((u) => u.file === 'huge.bin').basis, 'stat')
  fs.writeFileSync(huge, Buffer.alloc(16 * 1024 * 1024 + 1, 2))
  assert.notEqual(snapshot(repo, baseline, 1).hash, b.hash)
})

test('复核修正 · 路径含“ b/”时，差异与文件一一对应，不会归到同名文件', (t) => {
  const repo = makeRepo(t)
  fs.mkdirSync(path.join(repo, 'demo b'))
  fs.writeFileSync(path.join(repo, 'demo b', 'abc.txt'), 'one\n')
  fs.writeFileSync(path.join(repo, 'abc.txt'), 'root\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'two files')
  const baseline = git(repo, 'rev-parse', 'HEAD')
  fs.writeFileSync(path.join(repo, 'demo b', 'abc.txt'), 'one changed\n')
  fs.writeFileSync(path.join(repo, 'abc.txt'), 'root changed\n')
  git(repo, 'add', 'demo b/abc.txt')
  const s = snapshot(repo, baseline, 1)
  assert.deepEqual(s.layers.map((l) => [l.layer, l.file]), [['已暂存', 'demo b/abc.txt'], ['未暂存', 'abc.txt']])
  assert.match(s.layers[0].text, /one changed/)
  assert.match(s.layers[1].text, /root changed/)
})

test('复核修正 · 停止超时后明确标为状态未知，保留占用，拒绝新的写入', async (t) => {
  const repo = makeRepo(t)
  const { launch } = harness(t, { FAKE_CODEX_SCENARIO: 'slow', FAKE_CODEX_IGNORE_TERM: '1' }, { CORVIX_STOP_TIMEOUT_MS: '1500' })
  const w = launch()
  await newTask(w, repo)
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  // 等替身真正开始工作（收到它的第一条消息）再请求停止。
  await until(() => w.task().events.some((e) => e.title === '开始一个很慢的任务'))
  const { pid } = w.task().op
  await w.command('stop')
  assert.equal(w.task().op.phase, '正在停止')
  await until(() => w.task().op?.phase === '状态未知 · 停止未确认', 10000)
  assert.equal(w.task().locked, true)
  assert.ok(w.task().events.some((e) => /状态未知，保留占用/.test(e.title)))
  await w.command('preview', { item: 'implement' }, /工作树已有占用/)
  // R 复审：超时后再次停止不能覆盖“状态未知”，也不能重置停止时间。
  const firstStopAt = w.task().op.stopAt
  await w.command('stop')
  await new Promise((r) => setTimeout(r, 3000))
  await w.command('read')
  assert.equal(w.task().op.phase, '状态未知 · 停止未确认')
  assert.equal(w.task().op.stopAt, firstStopAt)
  assert.equal(w.task().locked, true)
  assert.ok(w.task().events.some((e) => /重复的停止请求/.test(e.title)))
  await w.command('preview', { item: 'implement' }, /工作树已有占用/)
  // 人工处理：测试强制结束整个进程组，之后才释放占用。
  process.kill(-pid, 'SIGKILL')
  await until(() => !w.task().op, 15000)
  assert.equal(w.task().operations.at(-1).phase, '已停止')
})

test('产品决定 · 建任务后源仓库再变脏，不影响在任务工作树里派发', async (t) => {
  // 任务只在自己的工作树里写入；用户在源仓库继续工作是正常用法。建任务时源仓库必须干净，之后不再要求。
  const repo = makeRepo(t)
  const { launch, calls } = harness(t)
  const w = launch()
  await newTask(w, repo)
  fs.writeFileSync(path.join(repo, 'wip.txt'), '用户在源仓库继续工作\n')
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await until(() => !w.task().op && w.task().operations.at(-1)?.phase === '正常退出')
  assert.equal(calls().filter((c) => c.args[0] === 'exec').length, 1)
  assert.equal(fs.readFileSync(path.join(repo, 'wip.txt'), 'utf8'), '用户在源仓库继续工作\n')
  assert.ok(!fs.existsSync(path.join(repo, 'notes.txt')))
})

test('Codex 登录状态未知时拒绝申请实施', async (t) => {
  const repo = makeRepo(t)
  const { launch } = harness(t, { FAKE_CODEX_LOGIN: 'out' })
  const w = launch()
  await until(() => w.data)
  await w.command('open-repo', { path: repo })
  assert.equal(w.data.tools.status, 'login-unknown')
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'repo', path: repo, title: 't', goal: 'g', conditions: ['c'] })
  await w.command('preview', { item: 'implement' }, /登录状态未知/)
  assert.equal(w.task().preview, undefined)
})
