// 真实仓库任务的测试工具：样例仓库、Codex 替身、复核模拟服务、调度器驱动。
// A3 起的测试共用这里；A5 的端到端测试也可以直接引用。
import assert from 'node:assert/strict'
import { fork, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { until } from './until.mjs'

export { until }

const require = createRequire(import.meta.url)
const { identity } = require('../../runtime/repository.cjs')
const { windows, gitBin, systemEnv } = require('../../runtime/platform.cjs')
const fake = path.join(import.meta.dirname, '../fixtures/fake-codex.mjs')

// 每次运行随机生成，源码里不出现固定的测试密钥。
export const KEY = 'sk-test-' + randomUUID()

export function git(dir, ...args) {
  const r = spawnSync(gitBin, ['-c', 'user.name=t', '-c', 'user.email=t@localhost.invalid', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...systemEnv(), PATH: windows ? path.dirname(gitBin) : '/usr/bin:/bin', HOME: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

export function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    if (e.code !== 'ESRCH') throw e
    return false
  }
}

// 调度器后台可能正往里写，删目录时遇到“目录不为空”要重试：清理报错会跳过后面的“关闭调度器”，测试进程就一直不退出。
const remove = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })

export function tempDir(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), prefix)))
  t.after(() => remove(dir))
  return dir
}

export function makeRepo(t) {
  const dir = path.join(tempDir(t, 'cx-src-'), 'orders')
  fs.mkdirSync(dir)
  git(dir, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(dir, 'orders.csv'), 'id,qty\nA001,1\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'base')
  return dir
}

// Codex 只拿得到白名单环境变量，所以场景变量要写死在包装脚本里。
export function fakeCodex(dir, vars = {}) {
  if (windows) {
    const file = path.join(dir, 'codex.exe')
    const csc = path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
    // 只把本次回放参数编进临时 exe。升级后仍从同一条路径启动，不依赖系统 Codex 或命令解释器。
    const replay = path.join(dir, 'replay.txt')
    fs.writeFileSync(replay, [process.execPath, fake, vars.FAKE_CODEX_RECORD || path.join(dir, 'calls.ndjson'),
      vars.FAKE_CODEX_VERSION || 'offline', vars.FAKE_CODEX_LOGIN || 'ok', vars.FAKE_CODEX_APP || ''].join('\n') + '\n')
    const r = spawnSync(csc, ['/nologo','/target:exe','/out:'+file,'/resource:'+replay+',replay',path.join(import.meta.dirname,'../fixtures/WindowsCli.cs')],{encoding:'utf8'})
    assert.equal(r.status,0,r.stdout)
    if (vars.FAKE_CODEX_SCENARIO === 'slow') fs.writeFileSync(path.join(dir,'codex.slow'),'')
    return file
  }
  const file = path.join(dir, 'codex')
  const lines = Object.entries(vars).map(([k, v]) => `export ${k}='${v}'`)
  fs.writeFileSync(file, ['#!/bin/sh', ...lines, `exec '${process.execPath}' '${fake}' "$@"`, ''].join('\n'), {
    mode: 0o755,
  })
  return file
}

// 复核模拟服务：只监听回环地址，逐字节记录请求，按 respond 返回。
export async function mockReview(t, respond) {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', async () => {
      const raw = Buffer.concat(chunks)
      const body = raw.toString('utf8')
      requests.push({ method: req.method, url: req.url, headers: req.headers, body, raw })
      // respond 返回 null 表示一直不回复（模拟请求在途）；也可以返回 Promise，稍后再回复。
      const reply = await respond(body, requests.length)
      if (!reply) return
      // sse：按给定的片段流式回复；片段可以是字符串、字节，或毫秒数（停顿）。drop：发完直接断开连接。
      if (reply.sse) {
        res.writeHead(reply.status ?? 200, { 'content-type': 'text/event-stream; charset=utf-8' })
        for (const x of reply.sse) {
          if (typeof x === 'number') await new Promise((r) => setTimeout(r, x))
          else res.write(x)
        }
        return reply.drop ? res.destroy() : res.end()
      }
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
      // restAfter：先发响应头和开头一小段，隔这么久再发剩下的（模拟正文迟到）。
      if (reply.restAfter) {
        res.write(reply.text.slice(0, 12))
        setTimeout(() => res.end(reply.text.slice(12)), reply.restAfter).unref()
      } else res.end(reply.text)
    })
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => {
    server.closeAllConnections()
    return new Promise((done) => server.close(done))
  })
  return { base: `http://127.0.0.1:${server.address().port}/v1`, requests }
}

export function chatReply(content, usage = { prompt_tokens: 1200, completion_tokens: 80 }) {
  return JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage })
}

export function harness(t, { vars = {}, env = {} } = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), 'cx-h-')))
  const runtime = path.join(dir, 'runtime')
  fs.cpSync(path.join(import.meta.dirname, '../../runtime'), runtime, { recursive: true })
  if (windows) {
    fs.mkdirSync(path.join(dir,'.cache'))
    fs.copyFileSync(path.resolve(import.meta.dirname,'../../.cache/CorvixHost.exe'),path.join(dir,'.cache/CorvixHost.exe'))
  }
  const data = path.join(dir, 'installs', 'CorvixData')
  const root = path.join(data, 'test-h')
  fs.mkdirSync(path.join(root, 'samples'), { recursive: true })
  for (const folder of [data, root, path.join(root, 'samples')])
    fs.writeFileSync(path.join(folder, '.corvix-local'), identity(folder), { flag: 'wx' })
  const record = path.join(dir, 'codex-calls.ndjson')
  const bin = fakeCodex(dir, { FAKE_CODEX_RECORD: record, ...vars })
  const workers = []
  const groups = new Set()
  t.after(async () => {
    for (const w of workers) await w.close()
    for (const pid of groups) {
      try {
        if (!windows) process.kill(-pid, 'SIGTERM')
      } catch {}
      await until(() => !alive(pid), 20000)
    }
    remove(dir)
  })

  function launch() {
    const child = fork(path.join(runtime, 'scheduler.cjs'), ['--cx-test=h'], {
      cwd: root,
      execArgv: [],
      silent: true,
      env: {
        ...systemEnv(),
        HOME: root,
        TMPDIR: root,
        PATH: windows ? path.join(process.env.SystemRoot,'System32') : '/usr/bin:/bin',
        CORVIX_USER_HOME: dir,
        CORVIX_USER_PATH: process.env.PATH,
        CORVIX_CODEX_PATH: bin,
        // 测试一律用临时文件代替钥匙串，绝不碰真实钥匙串。
        CORVIX_SECRET_FILE: path.join(dir, 'secrets.json'),
        ...env,
      },
    })
    let data
    let stderr = ''
    const replies = []
    child.stderr.on('data', (c) => (stderr += c))
    // 逐字显示的片段单独收着，不当成完整投影。
    const lives = []
    child.on('message', (m) => {
      if (m.live) return void lives.push(m.live)
      // 目录和文件内容的查询结果也不带投影，由用到的测试自己监听。
      if (m.files || m.skills || m.canvas || m.terminalOutput) return
      data = m.data
      if (m.id) replies.push(m)
      for (const x of data?.tasks ?? []) if (x.op?.pid) groups.add(x.op.pid)
    })
    const task = () => data?.tasks.find((x) => x.id === data.selected)
    async function command(type, extra = {}, expected) {
      const item = task()
      const id = randomUUID()
      // 与界面一样，确认检测带上用户看到的配置和上次检测时间。允许用例显式传旧值验证拒绝路径。
      let check
      if (type === 'settings' && extra.action === 'check-profile') {
        const p = data.settings.profiles.find(p => p.id === extra.profile)
        const slot = !extra.model || p?.model === extra.model ? p : p?.extra?.find(m => m.model === extra.model)
        check = { checkBind: p?.checkBind, checkedAt: slot?.check?.at ?? null }
      }
      child.send({
        ...check,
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
      ready: () => until(() => data),
      get data() {
        return data
      },
      lives,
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

export async function newTask(w, repo, conditions = ['notes.txt 存在', '不改动 orders.csv']) {
  await w.ready()
  // 和界面一样：先打开仓库，再给这个仓库建任务。
  await w.command('open-repo', { path: repo })
  await w.command('new', {
    item: 'repo',
    path: repo,
    title: '新增备注文件',
    goal: '在仓库根目录新建 notes.txt',
    conditions,
  })
  return w.task()
}

// 实施一轮并等到占用释放。
export async function implement(w, item = 'implement', extra = {}) {
  const before = w.task().operations.length
  await w.command('preview', { item, ...extra })
  await w.command('approve')
  await until(() => !w.task().op && w.task().operations.length > before)
  return w.task().operations.at(-1)
}
