// A6 复审反例：钥匙串适配器要区分“存在 / 确认不存在 / 无法核实”。系统命令全部用替身，不碰真实钥匙串。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { harness, tempDir } from './helpers/harness.mjs'

const { keychain, backend } = createRequire(import.meta.url)('../runtime/secrets.cjs')
const ID = 'p-0a1b2c3d-k-4e5f6a7b'
const TIMEOUT = { status: null, stdout: '' }
const DENIED = { status: 51, stdout: '' }

// 模拟一个有一条密钥的钥匙串；fail 指定哪些子命令返回异常结果。
function fake(t, { fail = {}, present = true, missingKeychain = false } = {}) {
  const file = path.join(tempDir(t, 'cx-kc-'), 'login.keychain-db')
  if (!missingKeychain) fs.writeFileSync(file, '')
  const state = { present, calls: [] }
  const exec = (args) => {
    const cmd = args[0]
    state.calls.push(cmd)
    if (fail[cmd]) return fail[cmd]
    if (cmd === 'default-keychain') return { status: 0, stdout: `    "${file}"\n` }
    if (cmd === 'delete-generic-password') {
      const had = state.present
      state.present = false
      return { status: had ? 0 : 44, stdout: '' }
    }
    if (cmd === 'find-generic-password') return { status: state.present ? 0 : 44, stdout: '' }
    return { status: 1, stdout: '' }
  }
  return { state, store: keychain('/Users/someone', exec) }
}

test('删除成功、条目原本就不存在：确认不存在，算删除完成', (t) => {
  const a = fake(t)
  a.store.remove(ID)
  assert.equal(a.state.present, false)
  assert.equal(a.store.lookup(ID), 'absent')
  fake(t, { present: false }).store.remove(ID)
})

test('删除失败、条目仍在：报“没能删除”', (t) => {
  const { store, state } = fake(t, { fail: { 'delete-generic-password': DENIED } })
  assert.throws(() => store.remove(ID), /没能从钥匙串删除/)
  assert.equal(state.present, true)
})

for (const [name, result] of [
  ['超时', TIMEOUT],
  ['拒绝访问', DENIED],
])
  test('R 复审反例：删除和查询都' + name + '：报“无法核实”，不能当成已删除', (t) => {
    const { store, state } = fake(t, { fail: { 'delete-generic-password': result, 'find-generic-password': result } })
    assert.equal(store.lookup(ID), 'unknown')
    assert.throws(() => store.remove(ID), /无法核实/)
    assert.equal(state.present, true)
  })

test('钥匙串本身访问不到时也返回 44：不能当成确认不存在', (t) => {
  for (const opts of [{ missingKeychain: true }, { fail: { 'default-keychain': { status: 1, stdout: '' } } }]) {
    const { store } = fake(t, { present: false, ...opts })
    assert.equal(store.lookup(ID), 'unknown')
    assert.throws(() => store.remove(ID), /无法核实/)
  }
})

test('缺省测试档只在进程内读写，不需要 HOME，不复用系统钥匙串', () => {
  const s = backend({}, true)
  assert.equal(s.get(ID), null)
  s.set(ID, 'local-fixture-only')
  assert.equal(s.has(ID), true)
  assert.equal(s.get(ID), 'local-fixture-only')
  assert.equal(backend({}, true).get(ID), null)
  s.remove(ID)
  assert.equal(s.has(ID), false)
  assert.throws(() => backend({ CORVIX_SECRET_FILE: 'forbidden' }, false), /只有测试档/)
})

test('系统默认库缺失或拒绝时不调用写入命令，不触发系统重置提示', (t) => {
  for (const opts of [{ missingKeychain: true }, { fail: { 'default-keychain': DENIED } }]) {
    const { store, state } = fake(t, opts)
    assert.throws(() => store.set(ID, 'sample-value-only'), /默认钥匙串不可用/)
    assert.deepEqual(state.calls, ['default-keychain'])
  }
})

test('隔离调度器未传测试凭据文件时，保存模型只写内存，重启后需要重新绑定', async (t) => {
  // 禁止子进程调用 macOS 的 security 命令。即使发生回归，测试本身也不能弹系统框。
  const guard = path.join(tempDir(t, 'cx-vault-guard-'), 'block-keychain.cjs')
  fs.writeFileSync(guard, `
    const child = require('node:child_process')
    const run = child.spawnSync
    child.spawnSync = (file, ...rest) => {
      if (file === '/usr/bin/security') process.exit(83)
      return run(file, ...rest)
    }
  `)
  const h = harness(t, { env: { CORVIX_SECRET_FILE: '', NODE_OPTIONS: '--require=' + JSON.stringify(guard) } })
  const w = h.launch()
  await w.ready()
  await w.command('settings', { action: 'save-profile', profile: { name: '内存模拟', baseUrl: 'https://example.invalid/v1', model: 'test' }, key: 'mock-credential-only' })
  assert.equal(w.data.settings.profiles[0].keySet, true)
  await w.close()
  const after = h.launch()
  await after.ready()
  assert.equal(after.data.settings.profiles[0].keySet, false)
})
