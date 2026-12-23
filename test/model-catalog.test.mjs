// 集中配置回归。仅允许本机服务，密钥每次在测试中临时生成。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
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
  for (const key of ['  ', '\t', '\u3000', ' temporary', 'temporary ']) {
    assert.match((await catalog(w, { baseUrl, profile, key, confirm: true })).error, /API Key 格式/)
    assert.match((await catalog(w, { baseUrl, key, confirm: true })).error, /API Key 格式/)
  }
  assert.match((await catalog(w, { baseUrl: baseUrl + '/other', profile, confirm: true })).error, /地址已变化/)
  assert.equal(requests.length, 0)
  respond((_, res) => res.end(JSON.stringify({ data: [{ id: 'b' }, { id: 'a' }, { id: 'a' }, { id: 'image', output_modalities: ['image'] }, { id: 'x' + key }, { id: 'bad\nvalue' }] })))
  const reply = await catalog(w, { baseUrl, profile, confirm: true })
  assert.deepEqual(reply.ids, ['a', 'b'])
  assert.deepEqual(requests, [{ url: '/v1/models', method: 'GET', auth: 'Bearer ' + key }])
  assert.ok(!JSON.stringify(reply).includes(key))
  await w.command('settings', { action: 'unbind-key', profile })
  respond((_, res) => res.end(JSON.stringify({ data: [{ id: 'public' }] })))
  const anonymous = await catalog(w, { baseUrl, confirm: true })
  assert.deepEqual(anonymous.ids, ['public'])
  assert.deepEqual(requests[1], { url: '/v1/models', method: 'GET', auth: undefined })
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
  assert.deepEqual(settings.normalize(s).reviewer, { kind: 'cli', tool: 'codex', cliId: 'codex-alt', model: 'second' })
  assert.deepEqual(settings.normalize({ ...s, executor: { ...raw.executor, cliId: 'missing' } }).executor, { kind: 'invalid' })
})

test('旧设置在主备路径重合前就固定两个引用，连续变更主项和重启不会改变复核者', async (t) => {
  const h = harness(t)
  const file = path.join(h.root, 'settings.json')
  const old = { kind: 'cli', tool: 'codex' }
  fs.writeFileSync(file, JSON.stringify({
    version: 1, profiles: [], executor: { ...old, path: '/a/codex' }, reviewer: { ...old, path: '/b/codex' },
  }))
  const w = h.launch()
  await w.ready()
  assert.equal(w.data.settings.reviewer.cliId, 'codex-alt')
  for (const bin of ['/b/codex', '/c/codex']) {
    await w.command('settings', { action: 'save-cli', cliId: 'codex', path: bin, models: [] })
    const s = settings.load(h.root)
    assert.equal(settings.resolveCli(s, s.executor).path, bin)
    assert.equal(settings.resolveCli(s, s.reviewer).path, '/b/codex')
    assert.equal(s.reviewer.cliId, 'codex-alt')
  }
  await w.close()
  const x = h.launch()
  await x.ready()
  assert.equal(x.data.settings.reviewer.cliId, 'codex-alt')
  assert.equal(x.data.settings.cliCatalog.find((c) => c.id === 'codex-alt').path, '/b/codex')
})
