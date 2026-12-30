// 界面命令的关口：被拒也要有回执；装更新期间画布仍能保存；更新前先等画布存完。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import test from 'node:test'
import gate from '../runtime/command-gate.cjs'

test('装更新期间只放行画布保存，其他命令都说明原因', () => {
  const save = { type: 'canvas', kind: 'save', id: 'a', doc: {} }
  assert.equal(gate.refusal(save, true), '')
  for (const req of [{ type: 'canvas', kind: 'run', id: 'b' }, { type: 'team', id: 'c' }, { type: 'skills', kind: 'list', id: 'd' }]) {
    assert.equal(gate.refusal(req, false), '')
    assert.match(gate.refusal(req, true), /正在安装更新/)
  }
})

test('超过上限不再悄悄丢掉：画布保存说清要删减，其他命令说明没有发送', () => {
  const doc = { cards: [{ text: '字'.repeat(4.6 * 1024 * 1024) }] }
  assert.match(gate.refusal({ type: 'canvas', kind: 'save', id: 'a', doc }, false), /内容太多/)
  assert.match(gate.refusal({ type: 'canvas', kind: 'save', id: 'a', doc }, true), /内容太多/)
  assert.match(gate.refusal({ type: 'read', id: 'a', x: 'x'.repeat(8200) }, false), /没有发送/)
  assert.equal(gate.refusal({ type: 'team', id: 'a', x: 'x'.repeat(8200) }, false), '')
  assert.equal(gate.refusal({ type: 'canvas', kind: 'paste', id: 'a', data: 'x'.repeat(5 * 1024 * 1024) }, false), '')
})

test('回执按各类请求自己等的格式；没有编号和终端输入不回', () => {
  assert.deepEqual(gate.reply({ type: 'canvas', kind: 'save', id: 'a' }, '原因'), { canvas: { id: 'a', kind: 'save', error: '原因' } })
  assert.deepEqual(gate.reply({ type: 'skills', kind: 'list', id: 'a' }, '原因'), { skills: { id: 'a', kind: 'list', error: '原因' } })
  assert.deepEqual(gate.reply({ type: 'files', kind: 'read', id: 'a' }, '原因'), { files: { id: 'a', kind: 'read', error: '原因' } })
  assert.deepEqual(gate.reply({ type: 'team', id: 'a' }, '原因'), { id: 'a', error: '原因' })
  assert.equal(gate.reply({ type: 'team', id: { bad: 1 } }, '原因'), null)
  assert.equal(gate.reply({ type: 'terminal-io', id: 'a' }, '原因'), null)
})

test('更新前等画布存完：只认同一窗口、同一编号；存不进去或没有回应都算没存好', async () => {
  const ipcMain = new EventEmitter()
  const contents = { sent: [], send(...x) { this.sent.push(x) } }
  const run = (timeout) => gate.flushCanvases({ ipcMain, contents, timeout })
  let done
  const ok = run().then((v) => (done = v))
  const [name, id] = contents.sent[0]
  assert.equal(name, 'canvas-flush')
  ipcMain.emit('canvas-flushed', { sender: {} }, id, true)
  ipcMain.emit('canvas-flushed', { sender: contents }, 'other', true)
  await new Promise((r) => setImmediate(r))
  assert.equal(done, undefined)
  ipcMain.emit('canvas-flushed', { sender: contents }, id, true)
  assert.equal(await ok, true)
  const bad = run()
  ipcMain.emit('canvas-flushed', { sender: contents }, contents.sent[1][1], false)
  assert.equal(await bad, false)
  assert.equal(await run(20), false)
  assert.equal(await gate.flushCanvases({ ipcMain, contents: { send() { throw Error('窗口没了') } } }), false)
  assert.equal(ipcMain.listenerCount('canvas-flushed'), 0)
})

test('主进程先存画布再冻结入口，命令在发出前都经过关口', () => {
  const main = fs.readFileSync(new URL('../runtime/main.cjs', import.meta.url), 'utf8')
  const commit = main.slice(main.indexOf('async function commitUpdate'), main.indexOf('async function start()'))
  assert.ok(commit.indexOf('gate.flushCanvases') > 0 && commit.indexOf('gate.flushCanvases') < commit.indexOf('swapping = true'))
  assert.equal(main.match(/gate\.refusal\(req, swapping\)/g).length, 2)
})
