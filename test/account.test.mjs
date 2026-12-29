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

test('账号只带回明确的邮箱验证标记，旧服务或异常字段不冒充已验证或未验证', async () => {
  const { cfg, calls } = fixture()
  let verified = false
  const account = createAccount({ ...cfg, request: async (url, options) => {
    const response = await cfg.request(url, options)
    if (!url.endsWith('/me')) return response
    return Response.json({ ...await response.json(), verified })
  } })
  const original = { id: 8, name: 'test', credits: 5, models: [offer] }
  const login = await account('login', { login: 'test-user', password: 'test-passphrase' })
  assert.deepEqual(login.user, { ...original, emailVerified: false })
  verified = true
  assert.deepEqual((await account('status')).user, { ...original, emailVerified: true })
  const unknown = [undefined, null, 'false', 'true', 0, 1, {}, []]
  for (const value of unknown) {
    verified = value
    assert.deepEqual((await account('status')).user, original)
  }
  assert.equal(calls.length, 3 + unknown.length)
  assert.ok(calls.slice(1).every(([url, opts]) => url === site + '/api/me' && opts.method === 'GET'))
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
  assert.match((await account('poll')).error, process.platform === 'win32' ? /Windows 凭据管理器/ : /钥匙串/)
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

// ---------- 浏览器授权的返回替身（#59）：官网何时批准、何时响应都由测试决定 ----------
function browser() {
  const { cfg, saved } = fixture()
  const revoked = [], polls = [], replies = []
  let starts = 0
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status })
  const account = createAccount({ ...cfg, request: async (url, opts) => {
    if (url.endsWith('/start')) return json({ device_code: String(++starts).repeat(43), user_code: 'ABCD-222' + (starts + 1), expires_in: 600 })
    if (url.endsWith('/poll')) {
      polls.push(JSON.parse(opts.body).secret)
      return replies.length ? replies.shift()() : json({ pending: true }, 202)
    }
    if (url.endsWith('/logout')) { revoked.push(opts.headers.Authorization); return json({ ok: true }) }
    return cfg.request(url, opts)
  } })
  // 下一次查询先不回复，返回放行函数。
  const hold = () => {
    let go
    const wait = new Promise((done) => { go = done })
    replies.push(() => wait)
    return (v, status) => go(json(v, status))
  }
  return { account, saved, revoked, polls, hold, next: (v, status) => replies.push(() => json(v, status)) }
}

test('查询在途时取消立即生效；迟到的批准被撤销，不影响新的授权码和新的登录', async () => {
  const b = browser()
  const late = 'L'.repeat(43)
  for (const again of ['重新授权', '密码登录']) {
    const release = b.hold()
    await b.account('start')
    const old = b.account('poll')
    assert.equal((await b.account('cancel')).canceled, true)
    const next = again === '重新授权' ? await b.account('start') : await b.account('login', { login: 'test-user', password: 'test-passphrase' })
    release({ token: late })
    assert.deepEqual(await old, { site, canceled: true })
    assert.equal(b.revoked.at(-1), 'Bearer ' + late)
    if (again === '重新授权') {
      assert.equal((await b.account('status')).code, next.code)
      assert.equal(b.saved.size, 0)
      await b.account('cancel')
    } else {
      assert.deepEqual([...b.saved.values()], [token])
      assert.equal((await b.account('status')).user.id, 8)
    }
  }
  assert.equal(b.revoked.length, 2)
})

test('取消后旧查询迟到的拒绝或断网，不会结束新的授权', async () => {
  for (const [value, status] of [[{}, 410], [{}, 500], [{ pending: true }, 202]]) {
    const b = browser()
    const release = b.hold()
    await b.account('start')
    const old = b.account('poll')
    await b.account('cancel')
    const next = await b.account('start')
    release(value, status)
    assert.equal((await old).canceled, true)
    assert.equal((await b.account('poll')).code, next.code)
    assert.deepEqual(b.polls, ['1'.repeat(43), '2'.repeat(43)])
    assert.deepEqual(b.revoked, [])
  }
})

test('本机过期、官网判定失效、重复确认和正常登录各有明确结果', async (t) => {
  const b = browser()
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  await b.account('start')
  t.mock.timers.tick(600001)
  const expired = await b.account('poll')
  assert.deepEqual([expired.expired, expired.error], [true, '授权已过期，请重新获取。'])
  assert.equal(b.polls.length, 0)

  await b.account('start')
  b.next({}, 410)
  assert.match((await b.account('poll')).error, /已被取消、过期或使用过，请重新获取/)

  // 查询发出后才到期，官网仍然批准：以官网的结果为准。
  await b.account('start')
  const release = b.hold()
  const slow = b.account('poll')
  t.mock.timers.tick(600001)
  release({ token })
  assert.equal((await slow).user.id, 8)
  // 成功后再点一次“我已授权”，仍是当前账号，不再查询。
  const count = b.polls.length
  assert.equal((await b.account('poll')).user.id, 8)
  assert.equal(b.polls.length, count)
  assert.deepEqual(b.revoked, [])
})

test('已批准但读不到账号信息：说明已经登录；这时取消不会丢掉登录', async () => {
  const { cfg, saved } = fixture()
  let release
  const account = createAccount({ ...cfg, request: (url, opts) => {
    if (url.endsWith('/poll')) return new Response(JSON.stringify({ token }))
    if (url.endsWith('/me') && !release) return new Promise((done) => { release = () => done(new Response('{}', { status: 500 })) })
    return cfg.request(url, opts)
  } })
  await account('start')
  const poll = account('poll')
  while (!release) await new Promise((r) => setImmediate(r))
  assert.equal((await account('cancel')).busy, true)
  release()
  assert.match((await poll).error, /已登录，但暂时读不到账号信息/)
  assert.equal(saved.size, 1)
  assert.equal((await account('status')).user.id, 8)
})

// 安装失败后要撤销刚签发的模型授权。这时设备本身也可能刚在官网被撤销，几种先后顺序都要和实际登录状态一致。
function revoking() {
  const { cfg, saved } = fixture()
  const seen = [], installs = []
  const state = { broken: true, revoke: () => new Response('{"ok":true}'), dead: '', removeMode: '', readMode: '' }
  const vault = {
    get(key) {
      if (state.readMode === 'throw') throw Error('模拟钥匙串暂时不可读')
      if (state.readMode === 'null' || state.readMode === 'unknown') return null
      return saved.get(key)
    },
    set: (k, v) => saved.set(k, v),
    remove(key) {
      if (state.removeMode === 'keep-and-throw') throw Error('没能从钥匙串删除这个密钥')
      const deleted = saved.delete(key)
      if (state.removeMode === 'delete-and-throw') throw Error('无法核实密钥是否已从钥匙串删除')
      return deleted
    },
    lookup(key) {
      if (state.readMode === 'unknown') return 'unknown'
      return saved.has(key) ? 'present' : 'absent'
    },
  }
  const make = (customVault = cfg.vault) => createAccount({ ...cfg, vault: customVault, install: async (p, k) => {
    installs.push([p, k])
    if (state.broken) throw Object.assign(Error('模拟安装失败'), { refusal: state.refusal })
  }, request: async (url, opts) => {
    const route = url.slice((site + '/api/').length)
    seen.push(route)
    if (state.dead && (route === state.dead || state.dead === '*') && route !== 'device/login') return new Response('{}', { status: 401 })
    if (route === 'device/revoke-model') return state.revoke()
    return cfg.request(url, opts)
  } })
  return { make, vault, state, saved, seen, installs }
}
const signIn = (account) => account('login', { login: 'test-user', password: 'test-passphrase' })
const add = (account) => account('install', { ...offer, uid: 8 })

test('安装失败时设备刚被官网撤销：明确报告登录失效，刷新和重启都是未登录，重新登录后能再安装', async () => {
  const { make, state, saved, seen, installs } = revoking()
  const account = make()
  await signIn(account)
  state.revoke = () => { state.dead = '*'; return new Response('{}', { status: 401 }) }
  const result = await add(account)
  assert.equal(result.expired, true, '界面靠它退回登录页')
  assert.match(result.error, /登录已失效/)
  assert.doesNotMatch(result.error, /请在官网撤销/)
  assert.ok(!result.user && !result.installed && !JSON.stringify(result).includes(modelKey))
  assert.equal(saved.size, 0)
  // 失效的会话不再使用：刷新、再次安装、重启后都不带旧凭据联网。
  const count = seen.length
  assert.equal((await account('status')).user, undefined)
  assert.equal((await add(account)).expired, true)
  assert.equal((await make()('status')).user, undefined)
  assert.equal(seen.length, count)
  Object.assign(state, { dead: '', broken: false })
  assert.equal((await signIn(account)).user.id, 8)
  assert.equal((await add(account)).installed, true)
  assert.equal(installs.length, 2)
})

for (const [label, removeMode, kept] of [
  ['保留原记录并抛错', 'keep-and-throw', 1],
  ['删除记录后再抛错', 'delete-and-throw', 0],
])
  test('安装失败且撤销返回 401 时本机删除凭据' + label + '：当前会话立即失效并阻断旧凭据复用，单独提示清理异常', async () => {
    const { make, vault, state, saved, seen } = revoking()
    const account = make(vault)
    await signIn(account)
    state.revoke = () => {
      state.dead = '*'
      state.removeMode = removeMode
      return new Response('{}', { status: 401 })
    }
    const result = await add(account)
    assert.equal(result.expired, true, '删除凭据异常时不能丢失登录失效信号')
    assert.match(result.error, /登录已失效/)
    assert.match(result.error, /清理失败或结果未知/)
    assert.ok(!result.user && !result.installed && !JSON.stringify(result).includes(token) && !JSON.stringify(result).includes(modelKey))
    assert.equal(saved.size, kept)

    // 当前会话内刷新账号、再次安装均不再携带旧凭据发请求。
    const afterInstall = seen.length
    const refreshed = await account('status')
    assert.equal(refreshed.user, undefined)
    const retried = await add(account)
    assert.equal(retried.expired, true)
    assert.equal(seen.length, afterInstall, '当前会话已拉黑失效凭据，不应再次联网')

    // 重建账号模块模拟应用重启后的行为。
    const restarted = make(vault)
    const boot = await restarted('status')
    assert.equal(boot.user, undefined)
    if (!kept) {
      assert.equal(seen.length, afterInstall, '记录已删时重启不发请求')
    } else {
      assert.equal(seen.length, afterInstall + 1, '记录未删时重启仅核对一次即停用')
      assert.equal(boot.expired, true)
      assert.match(boot.error, /清理失败或结果未知/)
      assert.equal((await restarted('status')).user, undefined)
      assert.equal((await add(restarted)).expired, true)
      assert.equal(seen.length, afterInstall + 1, '重启后的新会话同样不再重复发送失效凭据')
      // 钥匙串恢复可写后再次重启，首次 401 即完成残留清理。
      state.removeMode = ''
      const recovered = await make(vault)('status')
      assert.equal(recovered.expired, true)
      assert.equal(saved.size, 0)
    }

    // 清理异常解除后，重新登录可正常使用。
    Object.assign(state, { dead: '', broken: false, removeMode: '' })
    assert.equal((await signIn(account)).user.id, 8)
    assert.equal((await add(account)).installed, true)
  })

for (const [name, dead] of [['核对账号时', 'me'], ['签发模型授权时', 'device/model-key']])
  test('设备在' + name + '已被撤销：不安装，直接报告过期', async () => {
    const { make, state, saved, installs, seen } = revoking()
    const account = make()
    await signIn(account)
    state.dead = dead
    const result = await add(account)
    assert.equal(result.expired, true)
    assert.equal(saved.size, 0)
    assert.equal(installs.length, 0)
    assert.ok(!seen.includes('device/revoke-model'))
  })

for (const [name, revoke, want] of [
  ['已撤销模型授权', () => new Response('{"ok":true}'), /已撤销本次模型授权/],
  ['服务出错', () => new Response('{}', { status: 500 }), /无法核实模型授权/],
  ['网络断开', () => { throw Error('offline') }, /无法核实模型授权/],
  ['授权记录已不存在', () => new Response('{}', { status: 410 }), /模型授权记录已不存在/],
])
  test('安装失败、撤销时' + name + '：设备仍有效，保持登录', async () => {
    const { make, state, saved } = revoking()
    const account = make()
    await signIn(account)
    state.revoke = revoke
    const result = await add(account)
    assert.match(result.error, want)
    assert.equal(result.expired, undefined)
    assert.equal(saved.size, 1)
    assert.equal((await account('status')).user.id, 8)
    assert.equal((await make()('status')).user.id, 8, '重启后仍登录')
  })

// 调度器明确拒绝（#38）时，只有模型授权确实撤销了才说明原因；设备失效和授权不存在仍按各自的结果报告。
for (const [status, want, expired] of [
  [200, /没有添加 .+：正在使用。.+本次模型授权已撤销/, undefined],
  [401, /登录已失效/, true],
  [410, /模型授权记录已不存在/, undefined],
  [500, /请在官网撤销桌面会话/, undefined],
])
  test('配置被明确拒绝、撤销模型授权返回 ' + status + '：按撤销的实际结果报告', async () => {
    const { make, state, saved } = revoking()
    const account = make()
    await signIn(account)
    Object.assign(state, { refusal: '正在使用', revoke: () => new Response('{"ok":true}', { status }) })
    const result = await add(account)
    assert.match(result.error, want)
    assert.equal(result.expired, expired)
    assert.equal(saved.size, expired ? 0 : 1)
    if (status !== 200) assert.doesNotMatch(result.error, /已撤销/)
  })

test('退出时服务器已注销但本机凭据清理失败：仍返回已退出并提示清理结果未知', async () => {
  const { make, vault, saved, seen } = revoking()
  const account = make(vault)
  await signIn(account)
  vault.remove = () => { throw Error('模拟钥匙串删除失败') }

  const result = await account('logout')
  assert.equal(result.signedOut, true)
  assert.equal(result.revoked, true)
  assert.match(result.error, /本机凭据清理失败或结果未知/)
  assert.equal(saved.size, 1, '清理失败时保留记录，等待用户核实')

  const calls = seen.length
  const status = await account('status')
  assert.equal(status.user, undefined, '当前会话已拉黑旧凭据')
  assert.equal(seen.length, calls, '退出后刷新不能再次发送旧凭据')
})

test('退出时服务器已判定设备失效且本机清理失败：不重复删除并保留退出结果', async () => {
  const { make, vault, state, saved } = revoking()
  const account = make(vault)
  await signIn(account)
  state.dead = '*'
  vault.remove = () => { throw Error('模拟钥匙串删除失败') }

  const result = await account('logout')
  assert.equal(result.signedOut, true)
  assert.equal(result.revoked, true)
  assert.match(result.error, /本机凭据清理失败或结果未知/)
  assert.equal(saved.size, 1)
})

for (const [label, readMode, useKeychainLookup] of [
  ['读取返回空值', 'null', false],
  ['读取抛出异常', 'throw', false],
  ['钥匙串状态未知无法核实', 'unknown', true],
])
  test('安装失败且撤销返回 410 后凭据暂时不可读（' + label + '）：保留 410 原因且不误判登录过期，恢复后仍已登录', async () => {
    const { make, vault, state, saved } = revoking()
    const plainVault = { get: vault.get, set: vault.set, remove: vault.remove }
    const activeVault = useKeychainLookup ? vault : plainVault
    const baseline = make(activeVault)
    await signIn(baseline)
    state.revoke = () => new Response('{}', { status: 410 })
    const control = await add(baseline)
    assert.equal(control.expired, undefined)
    assert.match(control.error, /无法核实模型授权/)
    assert.match(control.error, /模型授权记录已不存在/)

    const account = make(activeVault)
    await signIn(account)
    state.revoke = () => {
      state.readMode = readMode
      return new Response('{}', { status: 410 })
    }
    const result = await add(account)
    assert.equal(result.expired, undefined, '410 + 凭据暂时不可读不能误报登录过期')
    assert.equal(result.error, control.error, '直接保留撤销请求 410 的失败原因，不靠二次读取推断')
    assert.equal(saved.size, 1)

    // 凭据抛错或钥匙串未知期间主动刷新/安装，报告本机读取失败而不误报登录过期。
    if (readMode === 'throw' || useKeychainLookup) {
      const duringOutage = await account('status')
      assert.equal(duringOutage.expired, undefined)
      assert.ok(duringOutage.error)
      const installDuringOutage = await add(account)
      assert.equal(installDuringOutage.expired, undefined)
      assert.ok(installDuringOutage.error)
    }

    // 恢复可读后刷新与重启均保持已登录。
    state.readMode = ''
    assert.equal((await account('status')).user.id, 8)
    assert.equal((await make(activeVault)('status')).user.id, 8)
  })

test('退出时本机凭据没删掉：再点“我已授权”不会用旧凭据登录，也不联网', async () => {
  const { make, vault, saved, seen } = revoking()
  const account = make(vault)
  await signIn(account)
  vault.remove = () => { throw Error('模拟钥匙串删除失败') }
  assert.equal((await account('logout')).signedOut, true)
  assert.equal(saved.size, 1)
  const count = seen.length
  const result = await account('poll')
  assert.deepEqual([result.expired, result.user], [true, undefined])
  assert.equal(seen.length, count)
})
