// NET-01 · 复核发送层接入系统代理。只使用本机代理回环替身，不访问外部网络。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { HOST, proxyLab } from './helpers/proxy-lab.mjs'
import { service } from './helpers/agent.mjs'
import { harness, tempDir, until } from './helpers/harness.mjs'

const review = createRequire(import.meta.url)('../runtime/review.cjs')
const KEY = 'sk-review-proxy-12345678'
const env = (base, proxy) => ({
  CORVIX_REVIEW_BASE_URL: base,
  CORVIX_REVIEW_API_KEY: KEY,
  CORVIX_REVIEW_MODEL: 'review-model',
  HTTPS_PROXY: proxy,
})

test('设置页复核配置只透传四个代理环境变量', () => {
  assert.deepEqual(review.proxyEnv({ HTTPS_PROXY: 'upper', https_proxy: '', NO_PROXY: 'a.test', PATH: '/bin' }), {
    HTTPS_PROXY: 'upper',
    https_proxy: '',
    NO_PROXY: 'a.test',
  })
})

test('复核正文请求使用 HTTPS_PROXY，并把代理账号放在 CONNECT 请求头', async (t) => {
  const lab = await proxyLab(t, { auth: 'review:p@ss', respond: () => ({ text: JSON.stringify({ choices: [{ message: { content: '{"findings":[]}' } }] }) }) })
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous
  })

  const r = await review.send({
    url: lab.url,
    body: '{"model":"review-model","messages":[]}',
    model: 'review-model',
    env: env(lab.url, lab.proxy),
    timeout: 3000,
  })
  assert.equal(r.status, 'done')
  assert.equal(lab.requests.length, 1)
  assert.equal(lab.requests[0].via, 'proxy')
  assert.equal(lab.tunnels.length, 1)
  assert.equal(lab.tunnels[0].headers['proxy-authorization'], 'Basic ' + Buffer.from('review:p@ss').toString('base64'))
  assert.equal(lab.tunnels[0].headers.host, new URL(lab.url).host)
  assert.ok(!JSON.stringify(r).includes('p@ss'))
  assert.ok(!JSON.stringify(r).includes(KEY))
})

test('复核检测使用同一代理规则；坏代理阻断请求，不悄悄改成直连', async (t) => {
  const lab = await proxyLab(t, { respond: () => ({ text: JSON.stringify({ choices: [{ message: { content: 'OK' } }] }) }) })
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous
  })
  const base = { url: lab.url, model: 'review-model', key: KEY, timeout: 3000 }
  const routed = { HTTPS_PROXY: lab.proxy }
  const ok = await review.probe({ ...base, env: routed })
  assert.equal(ok.ok, true, ok.message)
  assert.equal(lab.requests.at(-1).via, 'proxy')

  const bad = await review.probe({ ...base, env: { HTTPS_PROXY: 'http://proxy.test:8080/path' } })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /代理地址只能写到端口/)
  assert.equal(lab.requests.length, 1)
  assert.equal(lab.tunnels.length, 1)
})

test('设置页远程检测的三次请求均经过指定代理，坏配置在第一步停止', async (t) => {
  const auth = 'test:' + randomUUID()
  const key = 'sk-probe-' + randomUUID()
  const lab = await proxyLab(t, { auth, respond: service([]) })
  const proxyAuth = 'Basic ' + Buffer.from(auth).toString('base64')
  const cert = path.join(tempDir(t, 'cx-probe-'), 'lab.pem')
  fs.writeFileSync(cert, lab.ca, { flag: 'wx' })
  async function check(https_proxy) {
    // 只给测试调度器追加回环证书。保留域名检查，不改变父进程或系统的证书设置。
    const h = harness(t, { env: { https_proxy, HTTPS_PROXY: lab.proxy, no_proxy: '', NO_PROXY: '*', NODE_EXTRA_CA_CERTS: cert } })
    const w = h.launch()
    await w.ready()
    const profile = { name: '测试代理', baseUrl: new URL('/v1', lab.url).href, model: 'demo' }
    await w.command('settings', { action: 'save-profile', key, profile })
    const current = () => w.data.settings.profiles[0]
    await w.command('settings', { action: 'check-profile', profile: current().id, confirm: true })
    await until(() => current().check && current().check.stage !== '检测中')
    const visible = JSON.stringify(w.data)
    for (const value of [key, auth, proxyAuth]) assert.ok(!visible.includes(value))
    await w.close()
    return current().check
  }
  const ok = await check(lab.proxy)
  assert.equal(ok.ok, true)
  assert.equal(ok.tools, true)
  assert.equal(ok.stage, '工具结果回传')
  assert.equal(lab.tunnels.length, 3)
  assert.equal(lab.requests.length, 3)
  assert.ok(lab.tunnels.every(x => x.headers['proxy-authorization'] === proxyAuth && !x.headers.authorization))
  assert.ok(lab.requests.every(x => x.via === 'proxy' && !x.headers['proxy-authorization'] && x.headers.authorization === 'Bearer ' + key))
  const bodies = lab.requests.map(x => JSON.parse(x.body))
  assert.equal(bodies[0].tools, undefined)
  assert.equal(bodies[1].tools[0].function.name, 'echo_number')
  assert.equal(bodies[2].messages.at(-1).role, 'tool')
  const bad = await check(lab.proxy + '/invalid')
  assert.equal(bad.ok, false)
  assert.match(bad.message, /代理地址只能写到端口/)
  assert.equal(lab.tunnels.length, 3)
  assert.equal(lab.requests.length, 3)
})

test('复核回环目标始终直连，其他目标不会被代理实验室代发', async (t) => {
  const lab = await proxyLab(t, { respond: () => ({ text: JSON.stringify({ choices: [{ message: { content: '{"findings":[]}' } }] }) }) })
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous
  })
  const url = lab.url.replace(HOST, '127.0.0.1')
  const r = await review.send({
    url,
    body: '{}',
    model: 'review-model',
    env: env(url, lab.proxy),
    timeout: 3000,
  })
  assert.equal(r.status, 'done')
  assert.equal(lab.requests.at(-1).via, 'direct')
  assert.equal(lab.tunnels.length, 0)
})

test('代理 CONNECT 和上游响应超时都保留超时与计费不确定提示', async (t) => {
  const lab = await proxyLab(t, { respond: () => null })
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
    else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous
  })
  lab.mode = 'silent'
  const env0 = env(lab.url, lab.proxy)
  const sent = await review.send({ url: lab.url, body: '{}', model: 'review-model', env: env0, timeout: 100 })
  assert.match(sent.error, /超时/)
  const probed = await review.probe({ url: lab.url, model: 'review-model', key: KEY, env: { HTTPS_PROXY: lab.proxy }, timeout: 100 })
  assert.equal(probed.ok, false)
  assert.match(probed.message, /可能已经送达并计费/)
})

test('IPv6 字面量代理使用无方括号的连接主机', async (t) => {
  const proxy = http.createServer()
  proxy.on('connect', (req, socket) => socket.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n'))
  await new Promise((resolve) => proxy.listen(0, '::1', resolve))
  t.after(() => new Promise((resolve) => proxy.close(resolve)))
  const port = proxy.address().port
  const r = await review.send({
    url: 'https://review.corvix.test:443/v1/chat/completions',
    body: '{}',
    model: 'review-model',
    env: { ...env('https://review.corvix.test/v1', `http://[::1]:${port}`) },
    timeout: 1000,
  })
  assert.match(r.error, /HTTP 502/)
  assert.ok(!r.error.includes('ENOTFOUND'))
})
