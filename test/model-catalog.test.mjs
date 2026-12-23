// 集中配置回归。仅允许本机服务，密钥每次在测试中临时生成。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { createRequire } from 'node:module'
import test from 'node:test'
import { harness } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const settings = require('../runtime/settings.cjs')
const { list } = require('../runtime/model-catalog.cjs')

async function listen(t) {
  const requests = []
  let answer
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, method: req.method, auth: req.headers.authorization })
    answer(req, res)
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => { server.closeAllConnections(); server.close() })
  return { baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', requests, respond(fn) { answer = fn } }
}
function catalog(w, extra) {
  const id = randomUUID()
  return new Promise((resolve) => {
    const on = (msg) => {
      if (msg.canvas?.id !== id) return
      w.child.off('message', on)
      resolve(msg.canvas)
    }
    w.child.on('message', on)
    w.child.send({ protocol: 1, type: 'canvas', kind: 'chat-catalog', id, ...extra })
  })
}

test('对话目录只有确认后才向指定服务发送 GET，沿用密钥必须精确匹配原地址', async (t) => {
  const key = randomUUID()
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  const { baseUrl, requests, respond } = await listen(t)
  await w.command('settings', { action: 'save-profile', profile: { name: '本机', baseUrl, model: 'a' }, key })
  const profile = w.data.settings.profiles[0].id
  assert.match((await catalog(w, { baseUrl, profile })).error, /确认/)
  assert.match((await catalog(w, { baseUrl: baseUrl + '/other', profile, confirm: true })).error, /地址已变化/)
  assert.equal(requests.length, 0)
  respond((_, res) => res.end(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }, { id: 'image', output_modalities: ['image'] }, { id: 'x' + key }, { id: 'bad\nvalue' }] })))
  const reply = await catalog(w, { baseUrl, profile, confirm: true })
  assert.deepEqual(reply.ids, ['a', 'b'])
  assert.deepEqual(requests, [{ url: '/v1/models', method: 'GET', auth: 'Bearer ' + key }])
  assert.ok(!JSON.stringify(reply).includes(key))
})

test('不跟随跳转，不暴露目录错误正文，不接收地址中的凭据', async (t) => {
  const { baseUrl, requests, respond } = await listen(t)
  const key = randomUUID()
  const read = (url) => list({ baseUrl: url, key, confirm: true }, { known: () => [] })
  await assert.rejects(read(baseUrl + '?key=' + key), /地址|URL/)
  await assert.rejects(read(baseUrl + '/' + key), /密钥/)
  assert.equal(requests.length, 0)
  respond((req, res) => res.writeHead(302, { location: '/other' }).end())
  await assert.rejects(read(baseUrl), /请求未完成/)
  assert.equal(requests.length, 1)
  respond((req, res) => res.writeHead(401).end(key))
  await assert.rejects(read(baseUrl), (e) => e.message.includes('401') && !e.message.includes(key))
  assert.equal(requests.length, 2)
})

test('旧设置归集保留不同路径和模型，坏引用不可回退到默认工具', () => {
  const raw = { profiles: [], executor: { kind: 'cli', tool: 'codex', model: 'first', path: '/one/codex' }, reviewer: { kind: 'cli', tool: 'codex', model: 'second', path: '/two/codex' } }
  const s = settings.normalize(raw)
  const entries = s.cliCatalog.filter((c) => c.tool === 'codex')
  assert.deepEqual(entries.map((c) => [c.path, c.models]), [['/one/codex', ['first']], ['/two/codex', ['second']]])
  assert.deepEqual(settings.normalize(s).reviewer, raw.reviewer)
  assert.deepEqual(settings.normalize({ ...s, executor: { ...raw.executor, cliId: 'missing' } }).executor, { kind: 'invalid' })
})
