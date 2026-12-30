// A6b：复核者用本机 CLI（只读）。Claude Code、Codex 都用替身，不调用真实服务。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { fakeClaude } from './helpers/claude.mjs'
import { harness, implement, makeRepo, newTask, tempDir, until } from './helpers/harness.mjs'

const FINDINGS = { findings: [{ id: 'F1', file: 'notes.txt', line: 1, severity: 'major', title: '缺少说明', detail: '补一行用途说明' }] }

async function setup(t, role, { env = {}, vars = {} } = {}) {
  const repo = makeRepo(t)
  const h = harness(t, { env, vars })
  const w = h.launch()
  await newTask(w, repo)
  await implement(w)
  if (role.model) await w.command('settings', { action: 'save-cli', cliId: role.tool, models: [role.model] })
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { ...role, cliId: role.tool } })
  return { h, w }
}

test('Claude Code 只读复核：预览写明范围；发出的提示词与预览逐字节一致；禁用全部工具，在空目录运行；问题照常解析', async (t) => {
  const claude = fakeClaude(t, { FAKE_CLAUDE_REPLY: JSON.stringify(FINDINGS), FAKE_CLAUDE_REVIEW_DELAY: '600' })
  const { h, w } = await setup(t, { kind: 'cli', tool: 'claude' }, { env: { CORVIX_CLAUDE_PATH: claude.file } })
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  const p = w.task().preview
  assert.equal(p.host, 'Claude Code（本机 CLI）')
  assert.equal(p.model, '工具默认')
  assert.match(p.cli.disclosure, /禁用全部内置工具/)
  assert.ok(p.body.includes('notes.txt') && p.body.includes('独立的代码复核者'))
  await w.command('approve')
  assert.match(w.data.settings.cliBusy.claude, /独立复核/)
  await w.command('settings', { action: 'toggle-cli', cliId: 'claude', enabled: false }, /正在使用/)
  await until(() => w.task().reviews?.[0]?.status === 'done')
  assert.equal(w.data.settings.cliBusy.claude, undefined)
  const [call] = claude.calls()
  assert.equal(Buffer.compare(Buffer.from(call.input), Buffer.from(p.body)), 0, '提示词与预览逐字节一致')
  const at = (flag) => call.args[call.args.indexOf(flag) + 1]
  assert.equal(at('--tools'), '')
  assert.equal(at('--setting-sources'), '')
  for (const flag of ['-p', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']) assert.ok(call.args.includes(flag), flag)
  assert.ok(!call.args.includes('--dangerously-skip-permissions'))
  assert.equal(fs.readdirSync(call.cwd).filter((f) => f !== 'schema.json').length, 0, '工作目录是空目录')
  assert.ok(!call.cwd.startsWith(w.task().repo.workspace))
  const r = w.task().reviews[0]
  assert.equal(r.findings[0].title, '缺少说明')
  assert.deepEqual(r.usage, { input: 321, output: 45 })
  // 发回返工照常可用。
  await w.command('preview', { item: 'rework', review: r.id, findings: ['F1'] })
  assert.ok(w.task().preview.prompt.includes('补一行用途说明'))
  await w.command('reject')
  void h
})

test('取消预览：Claude Code 不会被调用', async (t) => {
  const claude = fakeClaude(t)
  const { w } = await setup(t, { kind: 'cli', tool: 'claude' }, { env: { CORVIX_CLAUDE_PATH: claude.file } })
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('reject')
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(claude.calls().length, 0)
})

test('Claude Code 未登录：拒绝预览并说明怎么登录', async (t) => {
  const claude = fakeClaude(t, { FAKE_CLAUDE_LOGGED_IN: '0' })
  const { w } = await setup(t, { kind: 'cli', tool: 'claude' }, { env: { CORVIX_CLAUDE_PATH: claude.file } })
  await w.command('preview', { item: 'review', files: ['notes.txt'] }, /claude auth login/)
})

test('回复不是问题列表：标为未能解析，不生成问题；回显的已保存密钥被遮蔽', async (t) => {
  const key = 'sk-cli-' + randomUUID()
  const claude = fakeClaude(t, { FAKE_CLAUDE_REPLY: 'raw:看起来没问题，顺便 ' + key })
  const { h, w } = await setup(t, { kind: 'cli', tool: 'claude' }, { env: { CORVIX_CLAUDE_PATH: claude.file } })
  await w.command('settings', { action: 'save-profile', profile: { baseUrl: 'https://x.example.invalid/v1', model: 'm' }, key })
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status === 'unparsed')
  const r = w.task().reviews[0]
  assert.ok(r.raw.includes('***') && !r.raw.includes(key))
  assert.ok(!JSON.stringify(w.data).includes(key))
  for (const e of fs.readdirSync(h.root, { recursive: true, withFileTypes: true }))
    if (e.isFile()) assert.ok(!fs.readFileSync(path.join(e.parentPath, e.name)).includes(key), e.name)
})

test('Codex 只读复核：只读沙箱、输出格式文件、工作目录为任务工作树；不改动工作树', async (t) => {
  const { h, w } = await setup(t, { kind: 'cli', tool: 'codex', model: 'gpt-review' }, { vars: { FAKE_CODEX_REVIEW: JSON.stringify(FINDINGS) } })
  const before = w.task().versions.length
  await w.command('preview', { item: 'review', files: ['notes.txt'] })
  const p = w.task().preview
  assert.equal(p.model, 'gpt-review')
  assert.match(p.cli.disclosure, /只读沙箱/)
  await w.command('approve')
  await until(() => w.task().reviews?.[0]?.status === 'done')
  const call = h.calls().filter((c) => c.args[0] === 'exec').at(-1)
  const at = (flag) => call.args[call.args.indexOf(flag) + 1]
  assert.equal(at('-s'), 'read-only')
  assert.equal(at('-C'), w.task().repo.workspace)
  assert.equal(at('-m'), 'gpt-review')
  assert.ok(fs.existsSync(at('--output-schema')))
  assert.equal(call.prompt, p.body)
  await w.command('refresh')
  assert.equal(w.task().versions.length, before, '只读复核不产生新版本')
  assert.equal(w.task().reviews[0].findings[0].id, 'F1')
})

test('汉字正好被切在两块输出之间：复核意见和错误说明都不出现乱码', { skip: process.platform === 'win32' && '用 sh 之外的可执行脚本，只在 macOS 和 Linux 上跑' }, async (t) => {
  const { run } = createRequire(import.meta.url)('../runtime/cli-review.cjs')
  const dir = tempDir(t, 'cx-cut-')
  // 每次只写几个字节，中间隔开，让读的一方分块收到。
  const fake = (name, fd, text, code) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, `#!${process.execPath}
const data = Buffer.from(${JSON.stringify(text)})
const cut = data.indexOf(Buffer.from('缺')) + 1
const out = process.${fd}
out.write(data.subarray(0, cut), () => setTimeout(() => out.write(data.subarray(cut), () => process.exit(${code})), 200))
`, { mode: 0o755 })
    return file
  }
  const go = (bin) => run({ tool: 'claude', bin, workspace: dir, scratch: path.join(dir, randomUUID()), prompt: 'x', env: { PATH: '/usr/bin:/bin' }, redact: (s) => s, timeout: 20000 })
  const good = await go(fake('good', 'stdout', JSON.stringify({ type: 'result', result: JSON.stringify(FINDINGS) }), 0))
  assert.equal(good.status, 'done', JSON.stringify(good))
  assert.equal(good.findings[0].title, '缺少说明')
  assert.ok(!good.responseText.includes('\ufffd'))
  const bad = await go(fake('bad', 'stderr', '缺少登录信息', 1))
  assert.match(bad.error, /缺少登录信息/)
})
