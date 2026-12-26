import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'

const out = await build({ entryPoints: [path.join(import.meta.dirname, '../src/chat-live.ts')], format: 'esm', write: false })
const { liveReplies } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'))

const part = { task: 'a', id: 'fragment', text: '半句', thinking: false }
const view = (op = {}, fields = {}) => ({
  selected: 'a', history: 0, epoch: 1, masks: 1,
  tasks: [{ id: 'a', op: { kind: 'chat', id: 'first', phase: '执行中', generation: 1, ...op } }],
  chat: { task: 'a', items: [] }, ...fields,
})

test('逐字显示只跟随当前对话本轮，普通刷新、插话和其他任务的片段不打断它', () => {
  let shown
  const stream = liveReplies((message) => { shown = message })
  stream.receive(part)
  assert.equal(shown, undefined)
  stream.update(view())
  stream.receive(part)
  assert.deepEqual(shown, part)
  stream.update(view({ queued: [{ id: 'q', text: '补充' }] }, { chat: { task: 'a', items: [{ id: 'old', op: 'before', tone: 'partial' }] } }))
  stream.receive({ ...part, task: 'b' })
  assert.deepEqual(shown, part)
  stream.receive({ ...part, text: '半句话' })
  assert.equal(shown.text, '半句话')
  stream.update(view({}, { chat: { task: 'a', items: [{ id: part.id, op: 'first' }] } }))
  assert.equal(shown, undefined)
})

test('换轮、换视图、换遮蔽范围和中断后不重现上一段输出，半截回复可能另有编号', () => {
  for (const next of [
    undefined, view({}, { outage: '无法写入' }), view({}, { history: 1 }), view({}, { selected: 'b' }),
    view({}, { masks: 2 }), view({}, { epoch: 2 }), view({}, { tasks: [{ id: 'a' }] }),
    view({ id: 'second' }), view({ generation: 2 }), view({ phase: '重启待核实' }),
    view({ stopping: true }), view({ pending: { id: 'patch' } }),
    view({}, { chat: { task: 'a', items: [{ id: 'saved', op: 'first', tone: 'partial' }] } }),
  ]) {
    let shown
    const stream = liveReplies((message) => { shown = message })
    stream.update(view())
    stream.receive(part)
    assert.equal(shown, part)
    stream.update(next)
    assert.equal(shown, undefined, JSON.stringify(next))
    stream.update(view({ id: 'second' }))
    assert.equal(shown, undefined)
    stream.receive({ ...part, id: 'new', text: '新回复' })
    assert.equal(shown.text, '新回复')
  }
})
