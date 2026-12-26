// 分步对话测试共用：步骤、模拟模型的回答、核实和验收。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { decideOn, waitPending } from './agent.mjs'
import { call, idle, openChat } from './chat.mjs'
import { chatReply } from './harness.mjs'

export const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
export const STEPS = [
  { title: '新建列定义', goal: '抽出 columns.txt', conditions: ['columns.txt 存在'] },
  { title: '补上备注列', goal: '支持 note', conditions: ['包含 note', '保留 id'] },
]
export const block = (steps) => '建议分两步：\n\n```corvix-plan\n' + JSON.stringify({ steps }) + '\n```\n\n可以吗？'
export const patch = (file, content, action = 'create') => call('propose_patch', { summary: '改 ' + file, files: [{ path: file, action, content }] })

// 按收到的步骤决定写什么；复核请求没有工具，一律回复没有问题。
export const worker = (extra = {}) => (b) => {
  if (!b.tools) return { text: chatReply('{"findings":[]}') }
  const last = b.messages.at(-1)
  if (last.role === 'tool') return { content: '做好了' }
  for (const [k, v] of Object.entries(extra)) if (last.content.includes(k)) return v
  if (last.content.startsWith('开始第 1 步')) return patch('columns.txt', 'id\n')
  if (last.content.startsWith('开始第 2 步')) return patch('columns.txt', 'id\nnote\n', 'modify')
  return { content: block(STEPS) }
}
export async function setup(t, answer = worker(), { identity = true } = {}) {
  const ctx = await openChat(t, answer)
  if (identity) for (const [k, v] of [['user.name', '测试者'], ['user.email', 'tester@example.invalid']]) git(ctx.repo, 'config', k, v)
  else for (const k of ['user.name', 'user.email']) try { git(ctx.repo, 'config', '--unset', k) } catch {}
  await ctx.w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile: ctx.profile } })
  await ctx.w.command('chat-access', { access: 'write' })
  return ctx
}
export async function start(w, id) {
  await w.command('chat-send', { step: id })
  await waitPending(w, 'patch')
  await decideOn(w, 'approve')
  await idle(w)
}
export async function verify(w) {
  for (const c of w.task().conditions) await w.command('manual', { item: c.id, verdict: 'pass', reference: 'cat', note: '实际看过了' })
}
export const accept = (w, expected, author = w.task().chat.author) => w.command('accept', { author }, expected)

// 开始第 1 步，在本轮所有改动完成后刷新并核实。
export async function stepOne(t) {
  const ctx = await setup(t)
  const { w } = ctx
  await w.command('chat-plan', { steps: STEPS })
  await start(w, 'S1')
  const wt = w.task().repo.workspace
  const change = async (act) => {
    const n = w.task().versions.length
    act()
    // 轮询可能只扫到创建链接、尚未 git add 的中间版本。等调度器重新扫描完再提交证据。
    await w.command('refresh')
    assert.ok(w.task().versions.length > n, '改动后应产生新版本')
    await verify(w)
  }
  return { ...ctx, wt, change, tree: () => git(wt, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'HEAD').split('\n') }
}
