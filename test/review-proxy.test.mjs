// NET-01 · 复核发送层接入系统代理。只使用本机代理回环替身，不访问外部网络。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { HOST, proxyLab } from './helpers/proxy-lab.mjs'

const review = createRequire(import.meta.url)('../runtime/review.cjs')
const KEY = 'sk-review-proxy-12345678'
const env = (base, proxy) => ({
  CORVIX_REVIEW_BASE_URL: base,
  CORVIX_REVIEW_API_KEY: KEY,
  CORVIX_REVIEW_MODEL: 'review-model',
  HTTPS_PROXY: proxy,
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
    env: { ...env(url, lab.proxy), NO_PROXY: '*' },
    timeout: 3000,
  })
  assert.equal(r.status, 'done')
  assert.equal(lab.requests.at(-1).via, 'direct')
  assert.equal(lab.tunnels.length, 0)
})
