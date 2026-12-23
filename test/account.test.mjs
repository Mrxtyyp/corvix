import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
const { createAccount } = createRequire(import.meta.url)('../runtime/account.cjs')
const site = 'https://account.example.test'
const token = 'T'.repeat(43), device = 'D'.repeat(43), modelKey = 'M'.repeat(43)
const offer = { id: 'example/chat', points: 5 }
function fixture() {
  const calls = [], opened = [], installed = [], saved = new Map()
  const vault = { get: key => saved.get(key), set: (k, v) => saved.set(k, v), remove: k => saved.delete(k) }
  let pending = true
  const request = async (url, options) => {
    assert.equal(options.redirect, 'error')
    assert.ok(url.startsWith(site + '/api/'))
    calls.push([url, options])
    const send = (v, status = 200) => new Response(JSON.stringify(v), { status })
    if (url.endsWith('/start')) return send({ device_code: device, user_code: 'ABCD-2234', expires_in: 600 })
    if (url.endsWith('/login')) {
      const x = JSON.parse(options.body)
      return x.password === 'test-passphrase' && x.login === 'test-user' ? send({ token }) : send({}, 401)
    }
    if (url.endsWith('/poll')) {
      assert.deepEqual(JSON.parse(options.body), { secret: device })
      if (pending) { pending = false; return send({ pending: true }, 202) }
      return send({ token })
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + token)
    if (url.endsWith('/me')) return send({ id: 8, name: 'test', email: 'private@example.test', credits: 5, ledger: ['private'], models: [offer] })
    if (url.endsWith('/model-key')) return send({ key: modelKey })
    if (url.endsWith('/logout')) return send({ ok: true })
    throw Error('unexpected')
  }
  const cfg = { request, root: '/isolated', vault, site, openExternal: url => opened.push(url), install: (p, k) => installed.push([p, k]) }
  const account = createAccount(cfg)
  return { account, calls, opened, installed, saved, cfg }
}
test('只允许明确的账户页，禁用明文与地址注入，未登录不联网', async () => {
  const { account, calls, opened, cfg } = fixture()
  assert.throws(() => createAccount({ ...cfg, site: 'http://example.test' }))
  assert.throws(() => createAccount({ ...cfg, site: 'https://user@example.test' }))
  assert.throws(() => createAccount({ ...cfg, site: 'http://127.0.0.1' }))
  await account('status')
  assert.equal(calls.length, 0)
  assert.ok((await account('open', 'https://other.invalid')).error)
  await account('open', 'device')
  assert.deepEqual(opened, [site + '/device'])
})
test('桌面密码登录不打开浏览器，只发送登录字段，密码和设备令牌不返回界面', async () => {
  const { account, saved, calls, opened } = fixture()
  const wrong = await account('login', { login: 'test-user', password: 'wrong' })
  assert.match(wrong.error, /不正确/)
  assert.equal(saved.size, 0)
  const user = await account('login', { login: ' test-user ', password: 'test-passphrase', url: 'https://other.invalid', data: 'ignored' })
  assert.deepEqual(JSON.parse(calls[1][1].body), { login: 'test-user', password: 'test-passphrase' })
  assert.equal(calls[1][0], site + '/api/device/login')
  assert.equal(opened.length, 0)
  assert.equal(user.user.name, 'test')
  assert.ok(!JSON.stringify(user).includes(token) && !JSON.stringify(user).includes('test-passphrase'))
  assert.equal(saved.size, 1)
})

test('浏览器确认前无凭据，主进程不转发设备令牌；价格变更和串号拦截，退出撤销', async () => {
  const { account, saved, installed, cfg } = fixture()
  const results = [await account('start'), await account('poll')]
  assert.equal(results[0].code, 'ABCD-2234')
  assert.equal(saved.size, 0)
  const x = await account('poll')
  results.push(x)
  assert.equal(x.user.name, 'test')
  assert.equal(saved.size, 1)
  assert.equal((await createAccount(cfg)('status')).user.id, 8)
  assert.equal((await createAccount({ ...cfg, root: 'other' })('status')).user, undefined)
  assert.ok((await account('install', { ...offer, uid: 9 })).error)
  assert.ok((await account('install', { ...offer, uid: 8, points: 1 })).error)
  assert.equal(installed.length, 0)
  results.push(await account('install', { uid: 8, ...offer }))
  assert.deepEqual(installed, [[{ name: 'Corvix 官方 · 8', baseUrl: site + '/v1', models: [offer.id] }, modelKey]])
  for (const secret of [token, modelKey, device, 'private']) assert.ok(!JSON.stringify(results).includes(secret))
  const out = await account('logout')
  assert.equal(out.revoked, true)
  assert.equal(saved.size, 0)
})
test('取消后不再轮询，无法保存凭据时撤销而不落明文', async () => {
  const { account, calls, cfg } = fixture()
  await account('start')
  await account('cancel')
  assert.ok((await account('poll')).error)
  assert.equal(calls.length, 1)
  cfg.vault.set = () => { throw new Error('simulate') }
  await account('start')
  await account('poll')
  assert.match((await account('poll')).error, /钥匙串/)
  assert.ok(calls.at(-1)[0].endsWith('/logout'))
})

test('轮询瞬断时保留授权码和原始有效期，网络恢复后继续原请求', async () => {
  const { cfg } = fixture()
  let outage = true
  const account = createAccount({ ...cfg, request: (url, options) => {
    if (outage && url.endsWith('/poll')) return new Response('{}', { status: 500 })
    return cfg.request(url, options)
  } })
  const first = await account('start')
  const waiting = await account('poll')
  assert.equal(waiting.code, first.code)
  assert.equal(waiting.until, first.until)
  assert.match(waiting.error, /重试/)
  outage = false
  assert.equal((await account('poll')).code, first.code)
  assert.equal((await account('poll')).user.id, 8)
})

test('未收到模型安装回执时撤销本次模型授权，不返回原始令牌', async () => {
  const { cfg } = fixture()
  let revoked = 0
  const account = createAccount({ ...cfg, install: async () => { throw Error('模拟断开') }, request: (url, opts) => {
    if (!url.endsWith('/revoke-model')) return cfg.request(url, opts)
    assert.equal(opts.headers.Authorization, 'Bearer ' + token)
    assert.match(JSON.parse(opts.body).hash, /^[a-f0-9]{64}$/)
    revoked++
    return new Response('{"ok":true}')
  } })
  await account('login', { login: 'test-user', password: 'test-passphrase' })
  const result = await account('install', { ...offer, uid: 8 })
  assert.equal(revoked, 1)
  assert.match(result.error, /已撤销/)
  assert.ok(!JSON.stringify(result).includes(modelKey))
})

test('刷新暂时失败保留登录能力，网站撤销后安装直接报告过期', async () => {
  const { cfg, saved, installed } = fixture()
  let failure = 0
  const account = createAccount({ ...cfg, request: (url, opts) => {
    if (failure && url.endsWith('/me')) return new Response('{}', { status: failure })
    return cfg.request(url, opts)
  } })
  await account('login', { login: 'test-user', password: 'test-passphrase' })
  failure = 500
  const retry = await account('status')
  assert.ok(retry.error && !retry.expired)
  assert.equal(saved.size, 1)
  failure = 0
  assert.equal((await account('status')).user.id, 8)
  failure = 401
  const result = await account('install', { uid: 8, ...offer })
  assert.equal(result.expired, true)
  assert.match(result.error, /登录已过期/)
  assert.equal(saved.size, 0)
  assert.equal(installed.length, 0)
})

test('快捷方式状态缓慢不阻塞密码登录，429 显示限制且保留授权码', async () => {
  const { cfg } = fixture()
  let release
  const account = createAccount({ ...cfg, request: (url, opts) => {
    if (url.endsWith('/options')) return new Promise((done) => { release = done })
    if (url.endsWith('/poll') || url.endsWith('/login')) return new Response('{}', { status: 429 })
    return cfg.request(url, opts)
  } })
  const provider = account('providers')
  assert.match((await account('login', { login: 'test-user', password: 'test-passphrase' })).error, /频繁/)
  const start = await account('start')
  const poll = await account('poll')
  assert.match(poll.error, /频繁/)
  assert.equal(poll.code, start.code)
  release(new Response('{"github":"","google":"disabled"}'))
  assert.equal((await provider).providers.github, true)
})
