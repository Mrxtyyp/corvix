// 会先思考再作答的模型（例如 DeepSeek）：思考也占输出额度；多轮工具调用时要把思考内容原样带回。
// 模拟服务按这两条规矩行事：输出上限太小就只给思考、不给正文；没带回思考内容就报 400。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { agentRequests, call, start } from './helpers/agent.mjs'
import { harness, mockReview, until } from './helpers/harness.mjs'

const review = createRequire(import.meta.url)('../runtime/review.cjs')
const KEY = 'sk-think-12345678'
const thought = (n) => ({ reasoning: '想一想 ' + n, reasoning_details: [{ type: 'reasoning.text', text: '想一想 ' + n, signature: 'sig-' + n, index: 0 }] })
// 有的服务在等待期间会先发空白字符保持连接，正文前面带空行。
const reply = (message, finish = 'stop') => '\n   \n' + JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 10 } })

// 给任意应答脚本加上“思考模型”的规矩。
function thinking(answer) {
  return (raw) => {
    const b = JSON.parse(raw)
    const cap = b.max_tokens ?? b.max_completion_tokens
    if (cap && cap < 200) return { text: reply({ content: null, ...thought(0) }, 'length') }
    const turns = b.messages.filter((m) => m.role === 'assistant')
    for (const [i, m] of turns.entries())
      if (JSON.stringify(m.reasoning_details) !== JSON.stringify(thought(i).reasoning_details) || m.reasoning !== thought(i).reasoning)
        return { status: 400, text: '{"error":{"message":"reasoning must be passed back"}}' }
    const { message, finish } = answer(b, turns.length)
    return { text: reply({ ...message, ...thought(turns.length) }, finish) }
  }
}
const echo = (b) => b.tools?.some((t) => t.function.name === 'echo_number')
const probeAnswer = (b, n) => ({ message: !b.tools ? { content: 'OK' } : n ? { content: '收到 7' } : call('echo_number', { n: 7 }) })

test('远程检测：会思考的模型通过文本和工具调用两步', async (t) => {
  const mock = await mockReview(t, thinking(probeAnswer))
  const at = { url: mock.base + '/chat/completions', model: 'think-m', key: KEY }
  const a = await review.probe(at)
  assert.deepEqual([a.ok, a.stage], [true, '文本响应'], a.message)
  const b = await review.probeTools(at)
  assert.deepEqual([b.ok, b.tools], [true, true], b.message)
})

test('远程检测：没有正文和格式不对，分别说清楚', async (t) => {
  for (const [text, stage, message] of [
    [reply({ content: null, reasoning: '…' }, 'length'), '文本响应', /没有正文（结束原因：length）/],
    [reply({ content: '  ' }), '文本响应', /没有正文/],
    ['\n  {"object":"list"}', '格式', /格式：\{"object":"list"\}$/],
  ]) {
    const mock = await mockReview(t, () => ({ text }))
    const r = await review.probe({ url: mock.base + '/chat/completions', model: 'm', key: KEY })
    assert.deepEqual([r.ok, r.stage], [false, stage])
    assert.match(r.message, message)
  }
})

test('没有返回思考内容的服务：带回的消息里不多加字段', () => {
  assert.deepEqual(review.assistantTurn({ role: 'assistant', content: 'x', refusal: null, reasoning: null }), { role: 'assistant', content: 'x' })
  assert.deepEqual(review.assistantTurn({ content: null, tool_calls: [1], reasoning_content: 'r' }), { role: 'assistant', content: null, tool_calls: [1], reasoning_content: 'r' })
})

test('内置智能体：多轮工具调用原样带回思考内容，能做到结束', async (t) => {
  const script = [call('list_dir', { path: '.' }), call('read_file', { path: 'orders.csv' }), call('finish', { summary: '看完了' })]
  const { mock, w } = await start(t, [], { wrap: () => thinking((b, n) => (!b.tools || echo(b) ? probeAnswer(b, n) : { message: script[n] })) })
  await until(() => !w.task().op)
  assert.equal(agentRequests(mock).length, 3)
  assert.equal(w.task().operations.at(-1).receipt?.code ?? 0, 0)
})

test('内置智能体：输出被截断时报错，不当成已经做完', async (t) => {
  const { mock, w } = await start(t, [], { wrap: () => thinking((b, n) => (!b.tools || echo(b) ? probeAnswer(b, n) : { message: { content: null }, finish: 'length' })) })
  await until(() => !w.task().op)
  assert.equal(agentRequests(mock).length, 1)
  assert.match(JSON.stringify(w.task()), /长度上限，回复不完整/)
})

// 嵌套 JSON 里，反斜杠后面的普通字符改用 \uXXXX 写，解析出来的值不变。
const mixed = (key) => JSON.stringify({ k: key }).replace(/\\\\(.)/, (_, c) => '\\\\\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))

test('R 复核反例：检测时服务回显别的服务的密钥，不会被带进下一次请求', async (t) => {
  const other = 'sk-other-"quoted"\\-87654321'
  for (const field of ['reasoning', 'reasoning_content', 'reasoning_details'])
    for (const value of ['看到 ' + other, '嵌套 ' + JSON.stringify({ k: other }), '转义 ' + other.replace('s', '\\u0073'), '混合 ' + mixed(other)]) {
      const extra = field === 'reasoning_details' ? [{ type: 'reasoning.text', text: value }] : value
      const mock = await mockReview(t, (raw) => {
        const b = JSON.parse(raw)
        const n = b.messages.filter((m) => m.role === 'assistant').length
        return { text: reply({ ...probeAnswer(b, n).message, ...(b.tools && !n ? { [field]: extra } : {}) }) }
      })
      const at = { url: mock.base + '/chat/completions', model: 'm', key: KEY, known: () => [other] }
      assert.equal((await review.probe(at)).ok, true)
      const r = await review.probeTools(at)
      assert.deepEqual([r.ok, r.tools, r.stage], [false, false, '安全检查'], field)
      assert.equal(mock.requests.length, 2, '第三条请求没有发出')
      assert.ok(!JSON.stringify(r).includes('87654321'))
    }
})

test('远程检测：响应头先到、正文迟迟不来，报超时而不是格式错误', async (t) => {
  const { createServer } = await import('node:http')
  const server = createServer((req, res) => {
    req.resume()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write(' ')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const at = { url: `http://127.0.0.1:${server.address().port}/v1/chat/completions`, model: 'm', key: KEY, timeout: 200 }
  const a = await review.probe(at)
  assert.deepEqual([a.ok, a.stage], [false, '连接'])
  assert.match(a.message, /可能已经送达并计费/)
  const b = await review.probeTools(at)
  assert.match(b.message, /可能已经送达并计费/)
})

test('内置智能体：带工具调用的回复被截断，不执行工具', async (t) => {
  for (const cut of [call('finish', { summary: '半句' }), call('read_file', { path: 'orders.csv' })]) {
    const { mock, w } = await start(t, [], { wrap: () => thinking((b, n) => (!b.tools || echo(b) ? probeAnswer(b, n) : { message: cut, finish: 'length' })) })
    await until(() => !w.task().op)
    assert.equal(agentRequests(mock).length, 1)
    const titles = w.task().events.map((e) => e.title)
    assert.ok(titles.some((x) => /长度上限，回复不完整/.test(x)))
    assert.ok(!titles.some((x) => /^读取文件|半句/.test(x)), titles.join(' | '))
  }
})

test('密钥带引号、反斜杠或斜杠：写进 JSON 后仍能认出并遮蔽，正常文本不受影响', () => {
  const redact = createRequire(import.meta.url)('../runtime/redact.cjs')
  for (const key of ['sk-plain-87654321', 'sk-"quoted"\\-87654321', 'ab/cd+ef==/87654321']) {
    let text = '前 ' + key + ' 后'
    for (let layer = 0; layer <= 4; layer++) {
      assert.ok(redact.exposes(text, [key]), key + ' 第 ' + layer + ' 层')
      assert.ok(!redact.scrubber([key])(text).includes('87654321'), key + ' 第 ' + layer + ' 层')
      text = JSON.stringify({ v: text })
    }
    assert.ok(redact.exposes(JSON.stringify(key).replaceAll('/', '\\/'), [key]))
    const normal = JSON.stringify({ path: 'C:\\\\tmp\\\\a', quote: '他说 "好"' })
    assert.equal(redact.exposes(normal, [key]), false)
    assert.equal(redact.scrubber([key])(normal), normal)
  }
  const started = Date.now()
  redact.exposes('\\'.repeat(200000), ['sk-"quoted"\\-87654321'])
  assert.ok(Date.now() - started < 2000, '长串反斜杠不会卡住')
})

test('R 复核反例：混合转义也能认出，正常文本不误伤', () => {
  const redact = createRequire(import.meta.url)('../runtime/redact.cjs')
  const key = 'sk-env\\-x"y/87654321'
  let text = mixed(key)
  assert.equal(JSON.parse(text).k, key, '样例解析后就是原值')
  for (let layer = 1; layer <= 5; layer++) {
    assert.ok(redact.exposes(text, [key]), '第 ' + layer + ' 层')
    assert.ok(!redact.scrubber([key])(text).includes('87654321'), '第 ' + layer + ' 层')
    text = JSON.stringify({ v: text })
  }
  const normal = JSON.stringify({ path: 'C:\\\\sk-env\\\\x', regex: '^\\\\d+\\\\/$', note: '第一行\\n第二行' })
  assert.equal(redact.exposes(normal, [key]), false)
  assert.equal(redact.scrubber([key])(normal), normal)
  // 解不到底的文本视为无法核实：不发送，整段遮蔽。
  const endless = '\\u005c'.replace('u005c', 'u005cu005c'.repeat(40))
  assert.ok(redact.exposes(endless, [key]))
  assert.equal(redact.scrubber([key])(endless), '***')
  assert.equal(redact.exposes(endless, []), false)
})

test('R 复核反例：检测等待期间新保存的密钥，也不会被带进最后一次请求', async (t) => {
  const later = 'sk-later-' + randomUUID()
  let release
  const gate = new Promise((r) => (release = r))
  const mock = await mockReview(t, async (raw) => {
    const b = JSON.parse(raw)
    const n = b.messages.filter((m) => m.role === 'assistant').length
    if (b.tools && !n) await gate
    return { text: reply({ ...probeAnswer(b, n).message, ...(b.tools && !n ? { reasoning_content: '看到 ' + later } : {}) }) }
  })
  const w = harness(t).launch()
  await w.ready()
  const save = (name, key) => w.command('settings', { action: 'save-profile', profile: { name, baseUrl: mock.base, model: 'm' }, key })
  await save('甲', 'sk-first-' + randomUUID())
  const id = w.data.settings.profiles[0].id
  await w.command('settings', { action: 'check-profile', profile: id, confirm: true })
  await until(() => mock.requests.length === 2)
  await save('乙', later)
  release()
  await until(() => w.data.settings.profiles[0].check.stage !== '检测中')
  assert.equal(w.data.settings.profiles[0].check.stage, '安全检查')
  assert.equal(mock.requests.length, 2, '第三条请求没有发出')
  assert.ok(!JSON.stringify(w.data).includes(later))
})

test('内置智能体运行期间新保存的密钥：回显时会被遮蔽，不再发出', async (t) => {
  const later = 'sk-later-' + randomUUID()
  let release
  const gate = new Promise((r) => (release = r))
  const { mock, w } = await start(t, [], {
    wrap: () => async (raw) => {
      const b = JSON.parse(raw)
      const n = b.messages.filter((m) => m.role === 'assistant').length
      if (!b.tools || echo(b)) return { text: reply(probeAnswer(b, n).message) }
      if (!n) await gate
      return { text: reply(n ? call('finish', { summary: '好了' }) : { ...call('list_dir', { path: '.' }), reasoning: '看到 ' + later }) }
    },
  })
  await until(() => agentRequests(mock).length === 1)
  await w.command('settings', { action: 'save-profile', profile: { name: '后加的', baseUrl: mock.base, model: 'm2' }, key: later })
  release()
  await until(() => !w.task().op)
  assert.equal(agentRequests(mock).length, 2)
  assert.ok(!mock.requests.some((r) => r.body.includes(later)))
})

test('R 复核反例：识别出的混合转义，在提示、投影和落盘里都不留近似明文', async (t) => {
  const redact = createRequire(import.meta.url)('../runtime/redact.cjs')
  const env = 'sk-env\\-mixed-' + randomUUID()
  const near = env.replaceAll('\\', '')
  for (const x of [mixed(env), '前缀 ' + mixed(env), JSON.stringify({ a: mixed(env) }), near]) {
    const out = redact.scrubber([env])(x)
    assert.ok(!out.includes(env) && !out.includes(near), out)
  }
  for (const status of [200, 401]) {
    const mock = await mockReview(t, () => ({ status, text: status === 200 ? reply({ content: '说明 ' + mixed(env) }) : '拒绝 ' + mixed(env) }))
    const h = harness(t, { env: { CORVIX_REVIEW_BASE_URL: mock.base, CORVIX_REVIEW_MODEL: 'm', CORVIX_REVIEW_API_KEY: env } })
    const w = h.launch()
    await w.ready()
    await w.command('settings', { action: 'save-profile', profile: { name: '甲', baseUrl: mock.base, model: 'm' }, key: 'sk-first-' + randomUUID() })
    await w.command('settings', { action: 'check-profile', profile: w.data.settings.profiles[0].id, confirm: true })
    await until(() => w.data.settings.profiles[0].check.stage !== '检测中')
    for (const s of [JSON.stringify(w.data), fs.readFileSync(path.join(h.root, 'settings.json'), 'utf8'), ...mock.requests.map((r) => r.body)])
      assert.ok(!s.includes(near) && !s.replaceAll('\\', '').includes(near), String(status))
  }
})

test('R 复核反例：检测期间换过的密钥，旧值和新值都不会被带进最后一次请求', async (t) => {
  for (const at of [1, 2])
    for (const which of ['旧值', '中间值', '新值']) {
      const values = { 旧值: 'sk-b1-' + randomUUID(), 中间值: 'sk-b2-' + randomUUID(), 新值: 'sk-b3-' + randomUUID() }
      let release
      const gate = new Promise((r) => (release = r))
      const mock = await mockReview(t, async (raw, count) => {
        const b = JSON.parse(raw)
        const n = b.messages.filter((m) => m.role === 'assistant').length
        if (count === at) await gate
        return { text: reply({ ...probeAnswer(b, n).message, ...(b.tools && !n ? { reasoning_content: '看到 ' + values[which] } : {}) }) }
      })
      const w = harness(t).launch()
      await w.ready()
      const save = (id, name, key) => w.command('settings', { action: 'save-profile', profile: { id, name, baseUrl: mock.base, model: 'm' }, key })
      await save(undefined, '甲', 'sk-a-' + randomUUID())
      await save(undefined, '乙', values.旧值)
      const id = (name) => w.data.settings.profiles.find((p) => p.name === name).id
      const check = () => w.data.settings.profiles.find((p) => p.name === '甲').check
      await w.command('settings', { action: 'check-profile', profile: id('甲'), confirm: true })
      await until(() => mock.requests.length === at)
      await save(id('乙'), '乙', values.中间值)
      await save(id('乙'), '乙', values.新值)
      release()
      await until(() => check().stage !== '检测中')
      assert.equal(check().stage, '安全检查', at + which)
      assert.equal(mock.requests.length, 2, at + which)
      await w.close()
    }
})
