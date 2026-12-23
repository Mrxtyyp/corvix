// 逐字显示：流式接收要拼得和非流式一样；中途断开、报错、不支持流式都要如实处理；显示的片段里不漏密钥。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { idle, items, openChat, roles, say } from './helpers/chat.mjs'
import { chatReply, until } from './helpers/harness.mjs'

const stream = createRequire(import.meta.url)('../runtime/stream.cjs')
const ev = (o) => 'data: ' + (typeof o === 'string' ? o : JSON.stringify(o)) + '\n\n'
const piece = (delta, finish_reason = null, rest = {}) => ev({ choices: [{ index: 0, delta, finish_reason }], ...rest })
const usage = { prompt_tokens: 120, completion_tokens: 8 }
const DONE = ev('[DONE]')
// 一段文字拆成逐字的片段，中间停顿，方便看到“正在输出”。
const typed = (text, pause = 0) => [...[...text].flatMap((c) => (pause ? [piece({ content: c }), pause] : [piece({ content: c })])), piece({ content: '' }, 'stop', { usage }), DONE]
async function parse(raw, size = raw.length) {
  const bytes = Buffer.from(raw)
  const acc = stream.accumulator()
  await stream.read((async function* () { for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size) })(), acc)
  return { ...acc.body(), done: acc.out.done, error: acc.out.error }
}

test('拼接：正文、思考、工具调用、用量；按任意字节切开结果都一样', async () => {
  const raw = [
    ': OPENROUTER PROCESSING\n\n',
    piece({ role: 'assistant', content: '' }),
    piece({ reasoning: '先', reasoning_details: [{ type: 'reasoning.text', text: '先', index: 0, signature: null }] }),
    piece({ reasoning: '想想', reasoning_details: [{ type: 'reasoning.text', text: '想想', index: 0, signature: 'sig' }] }),
    piece({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'AAA', index: 1 }, { type: 'reasoning.encrypted', data: 'BBB', index: 1 }] }),
    piece({ content: '你好，' }).replaceAll('\n', '\r\n'),
    piece({ content: '世界🌏' }),
    piece({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'read_file', arguments: '' }, extra_content: { google: { s: 1 } } }] }),
    piece({ tool_calls: [{ index: 0, function: { arguments: '{"pa' } }, { index: 1, id: 'c2', type: 'function', function: { name: 'list_dir', arguments: '{' } }] }),
    piece({ tool_calls: [{ index: 1, function: { arguments: '}' } }, { index: 0, function: { arguments: 'th":"a"}' } }] }),
    piece({}, 'tool_calls'),
    piece({ content: '' }, 'tool_calls', { usage }),
    DONE,
  ].join('')
  const want = await parse(raw)
  assert.deepEqual(want, {
    choices: [
      {
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: '你好，世界🌏',
          reasoning: '先想想',
          reasoning_details: [
            { type: 'reasoning.text', text: '先想想', index: 0, signature: 'sig' },
            { type: 'reasoning.encrypted', data: 'AAA', index: 1 },
            { type: 'reasoning.encrypted', data: 'BBB', index: 1 },
          ],
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' }, extra_content: { google: { s: 1 } } },
            { id: 'c2', type: 'function', function: { name: 'list_dir', arguments: '{}' } },
          ],
        },
      },
    ],
    usage,
    done: true,
    error: null,
  })
  for (const size of [1, 2, 3, 7, 64]) assert.deepEqual(await parse(raw, size), want, '每次 ' + size + ' 字节')
  await assert.rejects(parse('data: {oops\n\n'), { code: 'BAD_STREAM' })
})

test('末尾刚好是密钥开头的文字先扣住', () => {
  const key = 'sk-secret-12345678'
  assert.equal(stream.holdBack('看 sk-se', [key]), '看 ')
  assert.equal(stream.holdBack('看 sk-', [key]), '看 sk-', '太短的不算')
  assert.equal(stream.holdBack('看 ' + key, [key]), '看 ' + key, '完整的交给遮蔽')
  assert.equal(stream.holdBack('普通文字', [key]), '普通文字')
})

test('项目对话：边收边显示，最后入库的编号相同；带工具调用和思考内容的多轮照常', async (t) => {
  const { w, seen } = await openChat(t, (b, n) =>
    n === 1
      ? { sse: [piece({ reasoning: '想' }), 200, piece({ reasoning: '一想' }), piece({ tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'list_dir', arguments: '{"path":' } }] }), piece({ tool_calls: [{ index: 0, function: { arguments: '"."}' } }] }), piece({}, 'tool_calls', { usage }), DONE] }
      : { sse: typed('这个项目有一个文件', 60) },
  )
  await say(w, '看看')
  assert.deepEqual([seen[0].stream, seen[0].stream_options], [true, { include_usage: true }])
  assert.equal(roles(seen[1]), 'suat')
  assert.equal(seen[1].messages[2].reasoning, '想一想')
  const last = items(w, 'assistant').at(-1)
  assert.equal(last.text, '这个项目有一个文件')
  const mine = w.lives.filter((x) => x.id === last.id).map((x) => x.text)
  assert.ok(mine.length >= 3, '显示了 ' + mine.length + ' 次')
  mine.forEach((x, i) => assert.ok(last.text.startsWith(x) && x.length >= (mine[i - 1]?.length ?? 0)))
  assert.ok(w.lives.some((x) => x.thinking && !x.text))
  assert.equal(w.task().operations.at(-1).usage.input, 240)
})

test('显示的片段里没有密钥，也没有半截密钥', async (t) => {
  const ctx = await openChat(t, () => ({ sse: typed('密钥是 ' + ctx.key + ' 吗', 15) }))
  const { w, key } = ctx
  await say(w, '说说')
  assert.ok(w.lives.length >= 3)
  for (const x of w.lives) for (let n = 4; n <= key.length; n++) assert.ok(!x.text.includes(key.slice(0, n)), x.text)
  assert.equal(items(w, 'assistant').at(-1).text, '密钥是 *** 吗')
})

for (const [name, reply, note] of [
  ['中途报错', { sse: [piece({ content: '说到一半' }), 50, ev({ error: { code: 502, message: 'Provider disconnected' }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] })] }, /中途报错 · Provider disconnected/],
  ['连接断开', { sse: [piece({ content: '说到一半' }), 100], drop: true }, /请求模型服务失败|没有正常结束/],
  ['没有结束标记', { sse: [piece({ content: '说到一半' })] }, /没有正常结束就断开了/],
  ['长度上限', { sse: [piece({ content: '说到一半' }), piece({}, 'length'), DONE] }, /长度上限/],
])
  test('流式' + name + '：保留已收到的正文并标为不完整，可以重试', async (t) => {
    const { w, seen } = await openChat(t, (b, n) => (n === 1 ? reply : { sse: typed('完整') }))
    await say(w, '讲讲')
    const half = items(w, 'assistant').at(-1)
    assert.deepEqual([half.text, half.tone], ['说到一半', 'partial'])
    assert.match(items(w, 'note').map((x) => x.text).join('|'), note)
    assert.equal(w.data.chat.retry, true)
    await say(w, undefined, { retry: true })
    assert.equal(roles(seen[1]), 'su')
    assert.equal(items(w, 'assistant').at(-1).text, '完整')
  })

test('服务明确拒绝流式：改用普通方式，之后不再尝试；换了接收方才重新试', async (t) => {
  const { w, seen, save, check, use } = await openChat(t, (b) => (b.stream ? { status: 400, text: '{"error":{"message":"stream not supported"}}' } : { content: '好' }))
  await say(w, '一')
  assert.deepEqual(seen.map((b) => b.stream), [true, false])
  await say(w, '二')
  assert.deepEqual(seen.map((b) => b.stream), [true, false, false])
  await save('另一个', 'other-m')
  const other = w.data.settings.profiles.find((p) => p.name === '另一个').id
  await check(other)
  await use(other)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '三')
  assert.deepEqual(seen.map((b) => b.stream).slice(3), [true, false])
})

test('和流式无关的请求错误：不重发，原因照实显示', async (t) => {
  const { w, seen } = await openChat(t, () => ({ status: 400, text: '{"error":{"message":"context too long"}}' }))
  await say(w, '一')
  assert.equal(seen.length, 1, '和流式无关的错误不重发')
  await say(w, '二')
  assert.equal(seen.at(-1).stream, true, '也不会改用普通方式')
  assert.match(items(w, 'note').map((x) => x.text).join('|'), /HTTP 400 · .*context too long/)
})

test('R 复核反例：只有明确说不支持流式才算，抄回请求参数不算', async (t) => {
  const { refused } = createRequire(import.meta.url)('../runtime/stream.cjs')
  const err = (message, more = {}) => JSON.stringify({ error: { message, ...more } })
  for (const x of [
    err('stream not supported'),
    err('Streaming is not supported for this model.'),
    err('This model does not support streaming'),
    err('stream=true is not supported'),
    err("Unknown parameter: 'stream_options'."),
    err('Unsupported parameter: stream'),
    err('bad value', { param: 'stream_options' }),
    err('bad value', { param: 'stream_options.include_usage' }),
    JSON.stringify({ detail: [{ loc: ['body', 'stream_options'], msg: 'Extra inputs are not permitted' }] }),
    JSON.stringify({ error: '该模型不支持 stream 参数' }),
    'streaming is disabled',
  ])
    assert.equal(refused(x), true, x)
  for (const x of [
    err('context too long'),
    err('context too long, request: {"model":"m","stream":true}'),
    err('Unsupported parameter: temperature. Received: stream=true, temperature=1'),
    err('model is not supported (stream=true)'),
    err('unknown model m {"stream": true}'),
    err('Unknown parameter: tools, stream: true'),
    err('streaming is not supported', { param: 'model' }),
    JSON.stringify({ error: { message: 'context too long' }, request: { stream: true, note: 'stream not supported' } }),
    JSON.stringify({ detail: [{ loc: ['body', 'messages'], msg: 'too long', input: 'stream' }] }),
    'upstream not supported',
    '',
  ])
    assert.equal(refused(x), false, x)
  // 从头走一遍：抄回参数的错误不重发，之后仍用流式。
  const { w, seen } = await openChat(t, () => ({ status: 400, text: err('context too long. Request was: {"stream":true}') }))
  await say(w, '一')
  await say(w, '二')
  assert.deepEqual(seen.map((b) => b.stream), [true, true])
})

test('只要一直有新内容就不算超时；没有动静才停', async (t) => {
  const { w } = await openChat(t, (b, n) => ({ sse: n === 1 ? typed('慢慢说完这句话', 120) : [piece({ content: '卡住' }), 5000] }), { env: { CORVIX_AGENT_LIMITS: JSON.stringify({ requestMs: 500 }) } })
  await say(w, '一')
  assert.equal(items(w, 'assistant').at(-1).text, '慢慢说完这句话')
  await say(w, '二')
  assert.match(items(w, 'note').map((x) => x.text).join('|'), /没有新内容，已停止/)
  assert.equal(items(w, 'assistant').at(-1).text, '卡住')
})

test('输出到一半时停止：保留已有正文；插话在下一次请求前加进去', async (t) => {
  let n2
  // 第一段要说得够久：机器忙时插话送到得晚，回复已经结束就不会再有第二次请求。
  const { w, seen } = await openChat(t, (b, n) => ({ sse: n === 1 ? typed('先说第一点', 400) : n === 2 ? typed('收到') : [piece({ content: '正在说' }), 200, piece({ content: '……' }), 10000] }))
  await w.command('chat-send', { text: '分析' })
  await until(() => w.lives.length)
  await w.command('chat-send', { text: '补充一句' })
  await idle(w)
  assert.equal(roles(seen[1]), 'suau')
  n2 = w.lives.length
  await w.command('chat-send', { text: '再来' })
  await until(() => w.lives.slice(n2).some((x) => x.text.startsWith('正在说')))
  await w.command('stop')
  await idle(w)
  assert.equal(w.task().operations.at(-1).phase, '已停止')
  assert.match(items(w, 'assistant').at(-1).text, /^正在说/)
  assert.equal(items(w, 'assistant').at(-1).tone, 'partial')
})

test('服务没给用量：按字节估算，token 上限仍然有效', async (t) => {
  const { w } = await openChat(t, () => ({ sse: [piece({ content: '字'.repeat(3000) }), piece({}, 'stop'), DONE] }))
  await say(w, '一')
  const u = w.task().operations.at(-1).usage
  assert.ok(u.output >= 3000 && u.input > 100, JSON.stringify(u))
})

test('单个任务和复核不用流式', async (t) => {
  const { w, seen, profile } = await openChat(t, (b) => (b.tools ? { sse: typed('好') } : { text: chatReply('{"findings":[]}') }))
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile } })
  fs.writeFileSync(path.join(w.task().repo.workspace, 'a.txt'), randomUUID())
  await until(() => w.task().versions.length > 1)
  await w.command('chat-conditions', { goal: 'x', conditions: ['x'] })
  await w.command('preview', { item: 'review', files: ['a.txt'] })
  await w.command('approve')
  await until(() => w.task().reviews.at(-1).status === 'done')
  assert.equal(seen.at(-1).stream, false)
})

for (const [name, tail, drop] of [['没有结束标记', [], false], ['连接中断', [100], true], ['长度上限', [piece({}, 'length', { usage }), DONE], false]])
  test('R 复核反例：回复停在密钥中间（' + name + '），显示、历史、日志和下一次请求里都没有那半截', async (t) => {
    const ctx = await openChat(t, (b, n) => (n === 1 ? { sse: [...[...('正常的话，密钥是 ' + ctx.key.slice(0, -1))].map((c) => piece({ content: c })), 150, ...tail], drop } : { content: '好' }))
    const { w, h, key, seen } = ctx
    await say(w, '说说')
    assert.deepEqual([items(w, 'assistant').at(-1).text.trim(), items(w, 'assistant').at(-1).tone], ['正常的话，密钥是', 'partial'])
    await say(w, '继续')
    assert.match(seen[1].messages[2].content, /^正常的话，密钥是/)
    const half = key.slice(0, 12)
    assert.ok(![JSON.stringify(w.data), JSON.stringify(w.lives), ...seen.map((b) => JSON.stringify(b))].some((x) => x.includes(half)))
    for (const d of fs.readdirSync(path.join(h.root, 'runs'))) for (const f of fs.readdirSync(path.join(h.root, 'runs', d)).filter((x) => x !== 'home')) assert.ok(!fs.readFileSync(path.join(h.root, 'runs', d, f)).includes(half), f)
    for (const f of ['state.db', 'state.db-wal']) if (fs.existsSync(path.join(h.root, f))) assert.ok(!fs.readFileSync(path.join(h.root, f)).includes(half), f)
  })
