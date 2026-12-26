// 代理回环测试环境的自检（#63）：和代理选择模块合用，确认每个请求走没走代理都能看出来，且不会访问公网。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { until } from './helpers/harness.mjs'
import { HOST, proxyLab, send } from './helpers/proxy-lab.mjs'

const { route } = createRequire(import.meta.url)('../runtime/proxy.cjs')
const pick = (lab, env) => {
  const r = route(lab.url, env)
  return r.mode === 'proxy' ? r.proxy : undefined
}

test('配置代理时请求经过代理，直连例外不经过；服务端和代理两边的记录一致', async (t) => {
  const lab = await proxyLab(t, { respond: (body) => ({ text: body }) })
  assert.equal((await send(lab, { proxy: pick(lab, { HTTPS_PROXY: lab.proxy }), body: '{"n":1}' })).text, '{"n":1}')
  assert.deepEqual(lab.requests.map((r) => r.via), ['proxy'])
  assert.deepEqual(lab.tunnels.map((x) => [x.target, x.result]), [[new URL(lab.url).host, 'open']])
  // 代理只看得到主机和端口，看不到路径和正文。
  assert.ok(!JSON.stringify(lab.tunnels).includes('/v1/'))
  await send(lab, { proxy: pick(lab, { HTTPS_PROXY: lab.proxy, NO_PROXY: HOST }) })
  await send(lab, { proxy: pick(lab, {}) })
  assert.deepEqual(lab.requests.map((r) => r.via), ['proxy', 'direct', 'direct'])
  assert.equal(lab.tunnels.length, 1)
})

test('代理不可用：端口关闭、返回错误、账号不对，请求都没有送达，也不会改成直连', async (t) => {
  const lab = await proxyLab(t, { auth: 'user:p@ss' })
  const proxy = lab.proxy.replace('user:p@ss', 'user:p%40ss')
  await assert.rejects(send(lab, { proxy: lab.proxy.replace('user:p@ss@', '') }), { stage: 'proxy', status: 407 })
  assert.equal((await send(lab, { proxy })).status, 200)
  lab.mode = 'broken'
  await assert.rejects(send(lab, { proxy }), { stage: 'proxy', status: 502 })
  await lab.stopProxy()
  await assert.rejects(send(lab, { proxy }), { stage: 'proxy', code: 'ECONNREFUSED' })
  assert.equal(lab.requests.length, 1)
})

test('超时与取消：分得清断在代理还是断在服务，服务端能看到连接已断开', async (t) => {
  const lab = await proxyLab(t, { respond: () => null })
  lab.mode = 'silent'
  await assert.rejects(send(lab, { proxy: lab.proxy, timeout: 200 }), { stage: 'proxy', message: '超时' })
  assert.equal(lab.requests.length, 0)
  lab.mode = 'ok'
  await assert.rejects(send(lab, { proxy: lab.proxy, timeout: 600 }), { stage: 'request', message: '超时' })
  await until(() => lab.requests[0]?.closed)
  for (const proxy of [lab.proxy, undefined]) {
    const n = lab.requests.length
    const stop = new AbortController()
    const waiting = assert.rejects(send(lab, { proxy, signal: stop.signal }), { stage: 'request', message: '已取消' })
    await until(() => lab.requests.length > n)
    stop.abort()
    await waiting
    await until(() => lab.requests[n].closed)
    assert.equal(lab.requests[n].via, proxy ? 'proxy' : 'direct')
  }
})

test('没登记的目标：代理拒绝，直连不解析域名', async (t) => {
  const lab = await proxyLab(t)
  const url = 'https://api.example.com/v1/chat/completions'
  await assert.rejects(send(lab, { url, proxy: lab.proxy }), { stage: 'proxy', status: 403 })
  await assert.rejects(send(lab, { url }), { code: 'ENOTFOUND' })
  assert.deepEqual(lab.tunnels.map((x) => [x.target, x.result]), [['api.example.com:443', 'refused']])
  assert.equal(lab.requests.length, 0)
})
