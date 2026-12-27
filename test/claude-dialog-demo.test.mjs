// F20 只运行随仓库提供的 Node 替身。合成协议有意只接受一个很小的子集。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import test from 'node:test'

const fixture = fileURLToPath(new URL('../dev/claude-dialog-demo.mjs', import.meta.url))
const options = { env: {}, timeout: 10000, maxBuffer: 16384 }
const execute = promisify(execFile)

async function turn(scenario, resume) {
  const args = [fixture, scenario, '--tools', '', ...(resume ? ['--resume', resume] : [])]
  const { stdout } = await execute(process.execPath, args, options)
  const events = stdout.trim().split('\n').map(line => JSON.parse(line))
  const init = events.shift()
  const id = init.session_id
  if (init.type !== 'system' || init.subtype !== 'init' || !id || (resume && resume !== id)) {
    throw Error('初始化会话不匹配')
  }
  const result = events.pop()
  if (result?.type !== 'result' || result.is_error !== false || result.permission_denials?.length) {
    throw Error('缺少成功回执')
  }
  if (result.session_id !== id || events.some(e => e.session_id !== id)) throw Error('跨会话事件')
  const texts = []
  for (const e of events) {
    if (e.type !== 'assistant') throw Error('意外事件')
    for (const block of e.message.content) {
      if (block.type !== 'text' || typeof block.text !== 'string') throw Error('拒绝非文本块')
      texts.push(block.text)
    }
  }
  if (!texts.join('').trim()) throw Error('缺少文本')
  return { id, text: texts.join('') }
}

test('候选对话 · 新开后携带原会话编号追问', async () => {
  const first = await turn('normal')
  assert.equal(first.text, '未提供订单。')
  const second = await turn('normal', first.id)
  assert.deepEqual(second, { id: first.id, text: '请提供虚构订单。' })
})

test('候选对话 · 续接错位、跨会话内容和工具事件均拒绝', async () => {
  await assert.rejects(turn('normal', 'other'), /初始化会话不匹配/)
  await assert.rejects(turn('mixed'), /跨会话事件/)
  await assert.rejects(turn('tool'), /拒绝非文本块/)
})

test('候选对话 · 不能凭部分文字或退出码推断成功', async () => {
  await assert.rejects(turn('missing'), /缺少成功回执/)
  await assert.rejects(turn('denied'), /缺少成功回执/)
  await assert.rejects(turn('failed'), { code: 2 })
  await assert.rejects(turn('overflow'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' })
})

test('候选对话 · 初始化后停止，等到子进程退出再结束', async () => {
  const child = execFile(process.execPath, [fixture, 'wait', '--tools', ''], options)
  const closed = once(child, 'close')
  try {
    const [chunk] = await Promise.race([once(child.stdout.setEncoding('utf8'), 'data'), closed])
    assert.equal(typeof chunk, 'string', '初始化前意外退出')
    assert.ok(child.kill())
    const [code, signal] = await closed
    assert.equal(code, null)
    assert.equal(signal, 'SIGTERM')
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
})
