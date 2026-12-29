// A24 只使用本地替身。Windows 由 harness 编译 Win32 入口，不依赖开发机 PATH。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import settings from '../runtime/settings.cjs'
import { harness, makeRepo, newTask, until } from './helpers/harness.mjs'

const win = process.platform === 'win32'
const toggle = (w, enabled, error) => w.command('settings', { action: 'toggle-cli', cliId: 'codex', enabled }, error)
const local = (t, vars) => harness(t, { vars, env: { CORVIX_CLAUDE_PATH: path.join(process.cwd(), 'missing-claude.exe') } })

test('终端智能体 · 手选路径与模型只配一次，停用跨重启保留引用并跳过检测', async t => {
  const h = local(t)
  const w = h.launch()
  await w.ready()
  const file = path.join(h.dir, '手选 路径' + (win ? '.exe' : ''))
  fs.copyFileSync(path.join(h.dir, win ? 'codex.exe' : 'codex'), file)
  const cli = { kind: 'cli', tool: 'codex', cliId: 'codex', model: 'demo' }
  if (win) for (const bad of ['D:\\test.cmd', 'D:\\test.ps1', '\\\\server\\a\\test.exe']) {
    await w.command('settings', { action: 'save-cli', cliId: 'codex', path: bad, models: [] }, /本机原生/)
  }
  await w.command('settings', { action: 'save-cli', cliId: 'codex', path: file, models: ['demo'] })
  await w.command('settings', { action: 'detect' })
  assert.equal(w.data.settings.clis.codex.status, 'runnable')
  assert.equal(w.data.settings.clis.codex.path, file)
  for (const role of ['executor','reviewer']) await w.command('settings', { action: 'set-role', role, value: cli })
  await toggle(w, 0, /启用或停用/)
  await toggle(w, false)
  await w.close()
  const x = h.launch()
  await x.ready()
  const old = h.calls().length
  await x.command('settings', { action: 'detect' })
  await x.command('detect')
  assert.equal(h.calls().length, old)
  assert.equal(x.data.settings.clis.codex, undefined)
  assert.equal(x.data.tools, null)
  assert.deepEqual(x.data.settings.executor, cli)
  assert.equal(x.data.settings.reviewer.cliId, 'codex')
  assert.equal(x.data.settings.cliCatalog[0].disabled, true)
  assert.equal(settings.resolveCli(x.data.settings, cli).kind, 'invalid')
  await x.command('settings', { action: 'set-role', role: 'executor', value: cli }, /无效的接入方式/)
  await toggle(x, true)
  assert.deepEqual(settings.resolveCli(x.data.settings, x.data.settings.executor), { ...cli, path: file })
  assert.equal(x.data.settings.reviewer.model, 'demo')
})

test('终端智能体 · 停用后再启用不能沿用原任务批准', async t => {
  const h = local(t)
  const w = h.launch()
  await newTask(w, makeRepo(t))
  await w.command('preview', { item: 'implement' })
  await toggle(w, false)
  assert.ok(w.task().preview.staleReason)
  assert.equal(w.task().preview.prompt, undefined)
  await toggle(w, true)
  await w.command('approve', {}, /重新预览/)
  assert.equal(w.task().op, undefined)
  await w.command('reject')
  await toggle(w, false)
  await w.command('preview', { item: 'implement' }, /已停用/)
})

test('终端智能体 · 执行占用期间禁止停用和改路径，退出后才释放', async t => {
  const w = local(t, { FAKE_CODEX_SCENARIO: 'slow' }).launch()
  await newTask(w, makeRepo(t))
  await w.command('preview', { item: 'implement' })
  await w.command('approve')
  await until(() => w.task().op?.child)
  assert.match(w.data.settings.cliBusy.codex, /开发任务/)
  await toggle(w, false, /正在使用/)
  await w.command('settings', { action: 'save-cli', cliId: 'codex', models: [] }, /正在使用/)
  await w.command('stop')
  await until(() => !w.task().op)
  assert.deepEqual(w.data.settings.cliBusy, {})
  await toggle(w, false)
})

test('终端智能体 · 备用入口独立停用，旧路径和岗位引用不能借主入口绕过', () => {
  const primary = { kind: 'cli', tool: 'codex', cliId: 'codex' }
  const alt = { ...primary, cliId: 'codex-alt' }
  const pathName = path.resolve('example')
  const s = settings.normalize({ executor: primary, reviewer: alt, cliCatalog: [
    { id: primary.cliId, tool: 'codex', path: pathName }, { id: alt.cliId, tool: 'codex', path: pathName, disabled: true },
  ] })
  assert.equal(settings.resolveCli(s, primary).kind, 'cli')
  assert.deepEqual(s.reviewer, alt)
  assert.equal(settings.role(alt, [], s.cliCatalog), null)
  assert.equal(settings.resolveCli(s, { kind: 'cli', tool: 'codex', path: pathName }).kind, 'invalid')
})
