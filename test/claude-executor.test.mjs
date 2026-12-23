// A6c：开发执行者用 Claude Code。用替身，不调用真实服务。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { harness, implement, makeRepo, newTask, tempDir, until } from './helpers/harness.mjs'

function fakeClaude(t, vars = {}) {
  const dir = tempDir(t, 'cx-fce-')
  const record = path.join(dir, 'claude-calls.ndjson')
  const file = path.join(dir, 'claude')
  const lines = Object.entries({ FAKE_CLAUDE_RECORD: record, ...vars }).map(([k, v]) => `export ${k}='${v}'`)
  const script = path.join(import.meta.dirname, 'fixtures', 'fake-claude.mjs')
  fs.writeFileSync(file, ['#!/bin/sh', ...lines, `exec '${process.execPath}' '${script}' "$@"`, ''].join('\n'), { mode: 0o755 })
  const calls = () => (fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [])
  return { file, calls }
}

async function setup(t, vars = {}, role = { kind: 'cli', tool: 'claude' }) {
  const claude = fakeClaude(t, vars)
  const repo = makeRepo(t)
  const h = harness(t, { env: { CORVIX_CLAUDE_PATH: claude.file, CORVIX_STOP_TIMEOUT_MS: '3000' } })
  const w = h.launch()
  await newTask(w, repo)
  if (role.model) await w.command('settings', { action: 'save-cli', cliId: role.tool, models: [role.model] })
  await w.command('settings', { action: 'set-role', role: 'executor', value: { ...role, cliId: role.tool } })
  return { claude, h, w, repo }
}

test('Claude Code 实施：只开放读写文件的工具、关闭 hooks、不跳过权限；改动只在工作树，不提交；事件、用量与最后一条消息如实记录', async (t) => {
  const { claude, w, repo } = await setup(t, {}, { kind: 'cli', tool: 'claude', model: 'claude-x' })
  await w.command('preview', { item: 'implement' })
  assert.equal(w.task().preview.tool.name, 'claude')
  assert.equal(w.task().preview.tool.version, 'claude 9.9.9 (Claude Code)')
  await w.command('approve')
  await until(() => !w.task().op && w.task().operations.length > 0)
  const op = w.task().operations.at(-1)
  const [call] = claude.calls()
  const at = (flag) => call.args[call.args.indexOf(flag) + 1]
  assert.equal(at('--output-format'), 'stream-json')
  assert.equal(at('--permission-mode'), 'acceptEdits')
  assert.equal(at('--tools'), 'Read,Edit,Write,Glob,Grep')
  assert.equal(at('--permission-prompts'), 'none')
  assert.deepEqual(JSON.parse(at('--settings')), { disableAllHooks: true })
  assert.equal(at('--model'), 'claude-x')
  for (const bad of ['--dangerously-skip-permissions', 'bypassPermissions', 'Bash']) assert.ok(!call.args.some((a) => a.includes(bad)), bad)
  assert.equal(fs.realpathSync.native(call.cwd), w.task().repo.workspace)
  assert.ok(call.input.includes('在仓库根目录新建 notes.txt'))
  // 改动只在工作树里，源仓库不变，没有提交。
  assert.ok(fs.readFileSync(path.join(w.task().repo.workspace, 'notes.txt'), 'utf8').includes('hello from claude'))
  assert.ok(!fs.existsSync(path.join(repo, 'notes.txt')))
  assert.equal(op.lastMessage, '已新建 notes.txt')
  const titles = w.task().events.map((e) => e.title).join('\n')
  assert.ok(titles.includes('调用工具 · Edit · notes.txt'), titles)
  assert.ok(titles.includes('因权限被拒绝'), titles)
  assert.ok(titles.includes('约 $0.0123'), titles)
  assert.equal(w.task().versions.length, 2)
  assert.equal(w.task().state, '待复核')
})

test('Claude Code 未登录：拒绝实施预览并说明怎么登录', async (t) => {
  const { w } = await setup(t, { FAKE_CLAUDE_LOGGED_IN: '0' })
  await w.command('preview', { item: 'implement' }, /claude auth login/)
})

test('Claude Code 版本过旧：拒绝实施并说明需要的版本', async (t) => {
  const { w } = await setup(t, { FAKE_CLAUDE_VERSION: '2.1.100' })
  await w.command('preview', { item: 'implement' }, /2\.1\.259 及以上/)
})

test('Claude Code 执行中停止：转发停止信号，进程退出后记为已停止', async (t) => {
  const { w } = await setup(t, { FAKE_CLAUDE_SLOW: '1' })
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await until(() => w.task().events.some((e) => e.title.includes('调用工具 · Edit')))
  await w.command('stop')
  await until(() => !w.task().op)
  assert.match(w.task().operations.at(-1).phase, /停止/)
})

test('执行者选模型服务：内置智能体尚未开放，拒绝实施', async (t) => {
  const { w } = await setup(t)
  await w.command('settings', { action: 'save-profile', profile: { baseUrl: 'https://x.example.invalid/v1', model: 'm' }, key: 'sk-agent-12345678' })
  await w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'api', profile: w.data.settings.profiles[0].id } })
  await w.command('preview', { item: 'implement' }, /内置智能体/)
})

void implement
