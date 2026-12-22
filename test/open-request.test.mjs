// A4 复审意见：打开 A 的结果在途时改填 B，迟到的 A 不能改回输入框，也不能用来建任务。
// 规则在 src/open-request.ts，这里用 esbuild 现编译后直接测，不经界面。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'

const out = await build({
  entryPoints: [path.join(import.meta.dirname, '../src/open-request.ts')],
  bundle: true,
  format: 'esm',
  write: false,
  platform: 'neutral',
})
const pick = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'))

const repo = (p, req, dirty = false) => ({ path: p, req, branch: 'main', head: 'a1b2c3d', dirty, dirtyCount: dirty ? 1 : 0 })

test('打开 A 在途时改填 B：A 迟到后输入框仍是 B，不能建任务', () => {
  let s = pick.edit(pick.initial(), '/repo/A')
  s = pick.ask(s, 'req-A')
  // A 还没回来，用户改成 B，没有再点打开。
  s = pick.edit(s, '/repo/B')
  // A 的成功结果迟到。
  const late = repo('/repo/A', 'req-A')
  s = pick.adopt(s, late)
  assert.equal(s.path, '/repo/B', '输入框不能被改回 A')
  assert.equal(pick.current(s, late), null, '迟到的 A 不算')
  assert.equal(pick.canCreate(s, late), false, '不能用 A 建任务')
})

test('改填 B 后重新打开：只有 B 这次请求的结果可用；更早的 A 再到也不算', () => {
  let s = pick.edit(pick.initial(), '/repo/A')
  s = pick.ask(s, 'req-A')
  s = pick.edit(s, '/repo/B')
  s = pick.ask(s, 'req-B')
  assert.equal(pick.canCreate(s, repo('/repo/A', 'req-A')), false)
  const b = repo('/repo/B', 'req-B')
  s = pick.adopt(s, b)
  assert.equal(s.path, '/repo/B')
  assert.equal(pick.current(s, b)?.req, 'req-B')
  assert.equal(pick.canCreate(s, b), true)
})

test('打开成功后再改路径：结果作废，要重新打开', () => {
  let s = pick.ask(pick.edit(pick.initial(), '/repo/A'), 'req-A')
  const a = repo('/repo/A', 'req-A')
  s = pick.adopt(s, a)
  assert.equal(pick.canCreate(s, a), true)
  s = pick.edit(s, '/repo/A2')
  assert.equal(pick.canCreate(s, a), false)
  // 改回原样也不行：必须重新打开，确认的是此刻的仓库状态。
  s = pick.edit(s, '/repo/A')
  assert.equal(pick.canCreate(s, a), false)
})

test('系统选择器和路径规范化：本次请求的结果会写回输入框', () => {
  // 选择器：输入框原来是别的路径，选完后显示选中仓库的真实路径。
  let s = pick.ask(pick.initial('/old/path'), 'req-pick')
  const chosen = repo('/Users/demo/code/order-service', 'req-pick')
  s = pick.adopt(s, chosen)
  assert.equal(s.path, '/Users/demo/code/order-service')
  assert.equal(pick.canCreate(s, chosen), true)
  // 带符号链接的路径：结果是真实路径，输入框跟着规范。
  let t = pick.ask(pick.edit(pick.initial(), '/tmp/repo'), 'req-link')
  const real = repo('/private/tmp/repo', 'req-link')
  t = pick.adopt(t, real)
  assert.equal(t.path, '/private/tmp/repo')
  assert.equal(pick.canCreate(t, real), true)
})

test('打开失败、工作区不干净、上次会话留下的结果：都不能建任务', () => {
  let s = pick.ask(pick.edit(pick.initial(), '/repo/A'), 'req-A')
  // 打开失败：调度器把结果清空。
  assert.equal(pick.canCreate(s, null), false)
  // 不干净。
  const dirty = repo('/repo/A', 'req-A', true)
  s = pick.adopt(s, dirty)
  assert.equal(pick.current(s, dirty)?.path, '/repo/A')
  assert.equal(pick.canCreate(s, dirty), false)
  // 弹窗刚打开：上次会话留下的结果没有对应的请求，不算。
  const leftover = repo('/repo/A', 'req-old')
  const fresh = pick.initial('/repo/A')
  assert.equal(pick.current(fresh, leftover), null)
  assert.equal(pick.canCreate(fresh, leftover), false)
})

test('R 复核反例：项目对话的未提交改动确认只对这一次打开的仓库有效', () => {
  let s = pick.ask(pick.edit(pick.initial(), '/repo/A'), 'req-A')
  const a = repo('/repo/A', 'req-A', true)
  assert.equal(pick.canChat(s, a, null), false, '没确认')
  assert.equal(pick.canChat(s, a, 'req-A'), true)
  // 换一个仓库：A 的确认不能带过去。
  s = pick.edit(s, '/repo/B')
  assert.equal(pick.canChat(s, a, 'req-A'), false, '改了路径还没打开')
  s = pick.ask(s, 'req-B')
  const b = repo('/repo/B', 'req-B', true)
  assert.equal(pick.canChat(s, b, 'req-A'), false)
  assert.equal(pick.canChat(s, b, 'req-B'), true)
  // 同一个仓库重新打开，改动可能变了，也要重新确认。
  s = pick.ask(s, 'req-B2')
  assert.equal(pick.canChat(s, repo('/repo/B', 'req-B2', true), 'req-B'), false)
  // 干净的仓库不需要确认。
  s = pick.ask(s, 'req-B3')
  assert.equal(pick.canChat(s, repo('/repo/B', 'req-B3'), null), true)
})
