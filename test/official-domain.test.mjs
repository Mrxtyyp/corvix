// 仅用内存钥匙串、回环调度器和注入的请求函数，不打开真实登录页或使用真实凭据。
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createAccount } from '../runtime/account.cjs'
import settings from '../runtime/settings.cjs'
import { harness, makeRepo, newTask } from './helpers/harness.mjs'

const site = 'https://corvix.cc'
const oldSite = 'https://103.171.35.27:8443'
const root = '/mock/workspace'
const ref = (url, dir = root) => 'desktop-' + createHash('sha256').update(JSON.stringify([url, dir])).digest('hex').slice(0, 32)
const token = () => randomBytes(32).toString('base64url')
const offer = { id: 'studio/chat', points: 5 }
const name = 'Corvix 官方 · 8'
const old = { id: 'p-12345678', name, baseUrl: oldSite + '/v1', model: offer.id }
const login = { login: 'demo', password: 'local-demo-only' }

function setup() {
  const saved = new Map()
  const opened = [], calls = [], installed = []
  const session = token(), modelKey = token()
  const vault = {
    lookup: k => saved.has(k) ? 'present' : 'absent',
    get: k => { assert.notEqual(k, ref(oldSite)); return saved.get(k) },
    set: (k, v) => saved.set(k, v), remove: k => saved.delete(k),
  }
  const config = {
    root, vault, openExternal: url => opened.push(url),
    install: (p, key, from) => installed.push({ p, key, from }),
    request: async (url, opts) => {
      calls.push(url)
      assert.equal(opts.redirect, 'error')
      assert.equal(new URL(url).origin, site)
      if (url.endsWith('/options')) return Response.json({ github: '', google: '' })
      if (url.endsWith('/login') || url.endsWith('/poll')) return Response.json({ token: session })
      if (url.endsWith('/start')) return Response.json({ device_code: token(), user_code: 'ABCD-2234', expires_in: 600 })
      assert.equal(opts.headers.Authorization, 'Bearer ' + session)
      if (url.endsWith('/me')) return Response.json({ id: 8, name: 'demo', credits: 10, models: [offer] })
      if (url.endsWith('/model-key')) {
        assert.deepEqual(JSON.parse(opts.body), offer)
        return Response.json({ key: modelKey })
      }
      if (url.endsWith('/logout') || url.endsWith('/revoke-model')) return Response.json({ ok: true })
      assert.fail('未知路由')
    },
  }
  return { saved, opened, calls, installed, session, modelKey, config }
}

test('默认官网的注册、密码、账号、设备授权及第三方入口固定同源，模型使用 /v1', async () => {
  const { config, opened, saved, session, installed, modelKey } = setup()
  const account = createAccount(config)
  assert.equal((await account('status')).site, site)
  assert.deepEqual((await account('providers')).providers, { google: true, github: true })
  await account('open', 'register')
  await account('open', 'account')
  assert.ok((await account('open', '//other.invalid')).error)
  assert.equal((await account('login', login)).user.id, 8)
  assert.equal(saved.get(ref(site)), session)
  assert.equal((await createAccount(config)('status')).user.id, 8)
  assert.equal((await account('install', { ...offer, uid: 8 })).installed, true)
  assert.deepEqual(installed, [{ p: { name, baseUrl: site + '/v1', models: [offer.id] }, key: modelKey, from: undefined }])
  assert.equal((await account('logout')).revoked, true)
  for (const via of ['google', 'github']) {
    await account('start', via)
    await account('cancel')
  }
  await account('start')
  await account('open', 'device')
  assert.equal((await account('poll')).user.id, 8)
  assert.deepEqual(opened, ['/register', '/account', '/device?via=google', '/device?via=github', '/device'].map(s => site + s))
})

test('旧登录只检查同目录条目是否存在，重新登录后优先新凭据，退出不回退', async () => {
  const { config, saved, calls, session } = setup()
  const legacy = token()
  saved.set(ref(oldSite), legacy)
  const account = createAccount(config)
  assert.equal((await account('status')).legacyLogin, true)
  assert.equal((await createAccount({ ...config, root: '/other' })('status')).legacyLogin, undefined)
  assert.equal((await createAccount({ ...config, site: 'https://example.invalid' })('status')).legacyLogin, undefined)
  assert.equal((await createAccount({ ...config, isolated: true })('status')).legacyLogin, undefined)
  assert.deepEqual(calls, [])
  assert.equal((await account('login', login)).user.id, 8)
  assert.equal(saved.get(ref(site)), session)
  assert.equal((await account('status')).legacyLogin, undefined)
  await account('logout')
  const count = calls.length
  assert.equal((await createAccount(config)('status')).user, undefined)
  assert.equal(calls.length, count)
  assert.equal(saved.get(ref(oldSite)), legacy)
})

test('旧授权只对同账号同模型提供更新，用户确认前或配置变化后均不签发', async () => {
  const { config, installed, calls, modelKey } = setup()
  let profiles = [old]
  const account = createAccount({ ...config, profiles: () => profiles })
  const shown = (await account('login', login)).user.models[0]
  assert.equal(shown.upgradeFrom, old.id)
  assert.ok((await account('install', { uid: 8, ...offer })).error)
  for (const variant of [
    [{ ...old, name: 'Corvix 官方 · 9' }], [{ ...old, name: '个人服务' }], [{ ...old, model: 'other' }],
    [{ ...old, baseUrl: oldSite + '/v1/other' }], [{ ...old, imageModel: 'custom' }],
    [{ ...old, extra: [{ model: 'custom' }] }], [old, { ...old, id: 'p-87654321' }],
    [old, { ...old, id: 'p-87654321', baseUrl: site + '/v1' }],
  ]) {
    profiles = variant
    assert.equal((await account('status')).user.models[0].upgradeFrom, undefined)
    assert.ok((await account('install', { uid: 8, ...shown })).error)
  }
  assert.ok(!calls.some(url => url.endsWith('/model-key')))
  profiles = [old]
  const result = await account('install', { uid: 8, ...shown })
  assert.equal(result.installed, true)
  assert.deepEqual(result.user.models, [offer])
  assert.deepEqual(installed, [{ p: { name, baseUrl: site + '/v1', models: [offer.id] }, key: modelKey, from: old.id }])
})

test('授权签发后本地拒绝换绑，撤销新授权且不回显或转发旧凭据', async () => {
  const { config, calls, saved, modelKey } = setup()
  const legacy = token()
  saved.set(ref(oldSite), legacy)
  const account = createAccount({ ...config, profiles: () => [old], install: async () => {
    throw Object.assign(Error('已拒绝'), { refusal: '旧版模型配置已变化' })
  } })
  const shown = (await account('login', login)).user.models[0]
  const result = await account('install', { uid: 8, ...shown })
  assert.match(result.error, /授权已撤销/)
  assert.deepEqual(calls.slice(-2), [site + '/api/device/model-key', site + '/api/device/revoke-model'])
  assert.ok(!JSON.stringify(result).includes(modelKey) && !JSON.stringify(result).includes(legacy))
  assert.equal(saved.get(ref(oldSite)), legacy)
})

test('先安装另一个官方模型，原账号所有不再适用的更新入口立即消失', async () => {
  const { config, calls } = setup()
  const other = { ...offer, id: 'studio/other' }
  const profiles = [old]
  const account = createAccount({ ...config, profiles: () => profiles,
    request: (url, opts) => {
      if (url.endsWith('/me')) return Response.json({ id: 8, name: 'demo', credits: 10, models: [offer, other] })
      if (url.endsWith('/model-key')) {
        calls.push(url)
        return Response.json({ key: token() })
      }
      return config.request(url, opts)
    },
    install: p => profiles.push({ id: 'p-aabb1122', name: p.name, baseUrl: p.baseUrl, model: other.id }),
  })
  const first = (await account('login', login)).user.models[0]
  assert.equal(first.upgradeFrom, old.id)
  const result = await account('install', { uid: 8, ...other })
  assert.deepEqual(result.user.models, [offer, other])
  assert.ok((await account('install', { uid: 8, ...first })).error)
  assert.equal(calls.filter(url => url.endsWith('/model-key')).length, 1)
})

test('新站 401 只清理新站登录，旧条目不作重试或跨域恢复', async () => {
  const { config, saved, session } = setup()
  const legacy = token()
  saved.set(ref(oldSite), legacy)
  saved.set(ref(site), session)
  let calls = 0
  const account = createAccount({ ...config, request: async (url, opts) => {
    assert.equal(url, site + '/api/me')
    assert.equal(opts.headers.Authorization, 'Bearer ' + session)
    calls++
    return new Response(null, { status: 401 })
  } })
  assert.equal((await account('status')).expired, true)
  assert.equal((await account('status')).legacyLogin, true)
  assert.equal(calls, 1)
  assert.equal(saved.has(ref(site)), false)
  assert.equal(saved.get(ref(oldSite)), legacy)
})

test('旧模型的历史检测不可沿用，换新授权后保留岗位引用并要求重新检测', async t => {
  const h = harness(t)
  let w = h.launch()
  await w.ready()
  const key = token()
  const save = (profile, extra = {}, error) => w.command('settings', { action: 'save-profile', profile, ...extra }, error)
  for (const baseUrl of [old.baseUrl.replace('https:', 'HTTPS:'), old.baseUrl + '/', oldSite + '/some/../v1']) {
    await save({ ...old, baseUrl, id: undefined }, { key }, /旧版官方/)
  }
  assert.equal(w.data.settings.profiles.length, 0)
  await save({ ...old, name: '旧版演练', id: undefined }, { key })
  const id = w.data.settings.profiles[0].id
  const role = { kind: 'api', profile: id, model: offer.id }
  await w.command('settings', { action: 'set-role', role: 'executor', value: role })
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: role })
  await w.command('agent-profile', { action: 'save', profile: { name: '演练岗位', prompt: '只读', access: 'read', executor: role } })
  await save({ ...old, id: undefined, name: '自备服务' }, { key: token() })
  const current = () => w.data.settings.profiles.find(p => p.id === id)
  await w.close()
  // 模拟旧客户端留下的已检测配置，只写入本次用例的临时数据目录。
  const before = settings.load(h.root)
  before.profiles[0].name = name
  before.profiles[0].check = { ok: true, at: 123, tools: true, stage: '通过', message: '旧站结果' }
  settings.save(h.root, before)
  w = h.launch()
  await w.ready()
  assert.equal(current().legacyOfficial, true)
  assert.equal(current().legacyKeyBound, true)
  assert.equal(current().keySet, false)
  assert.equal(current().check, undefined)
  assert.equal(w.data.settings.profiles[1].keySet, true)
  await save({ ...old, id }, { key: token() }, /旧版官方/)
  assert.equal(settings.load(h.root).profiles[0].keyRef, before.profiles[0].keyRef)
  await w.command('settings', { action: 'check-profile', profile: id, confirm: true }, /旧版官方/)
  const updated = { name, id, baseUrl: site + '/v1', models: [offer.id] }
  const replace = { key: token(), official: true, upgradeFrom: id }
  await save({ ...updated, name: 'Corvix 官方 · 9' }, replace, /变化/)
  await save({ ...updated, baseUrl: 'https://other.invalid/v1' }, replace, /变化/)
  await save({ ...updated, models: ['other'] }, replace, /变化/)
  // 阻止临时设置文件落盘，不触碰真实用户配置。换绑失败后必须能再次确认。
  const block = path.join(h.root, 'settings.json.' + w.child.pid + '.tmp')
  fs.mkdirSync(block)
  try {
    await save(updated, replace, /没能保存/)
  } finally {
    fs.rmdirSync(block)
  }
  assert.equal(current().baseUrl, old.baseUrl)
  assert.equal(settings.load(h.root).profiles[0].keyRef, before.profiles[0].keyRef)
  await save(updated, replace)
  assert.equal(current().baseUrl, site + '/v1')
  assert.equal(current().keySet, true)
  assert.equal(current().check, undefined)
  assert.equal(current().legacyOfficial, undefined)
  const after = settings.load(h.root)
  assert.notEqual(after.profiles[0].keyRef, before.profiles[0].keyRef)
  assert.equal(after.profiles[0].keyHost, 'corvix.cc')
  assert.equal(after.profiles[0].check, undefined)
  assert.notEqual(after.rev.executor, before.rev.executor)
  assert.notEqual(after.rev.reviewer, before.rev.reviewer)
  assert.equal(w.data.settings.profiles.length, 2)
  assert.equal(w.data.settings.executor.profile, id)
  assert.equal(w.data.settings.reviewer.profile, id)
  assert.equal(w.data.agents[0].executor.profile, id)
  await save(updated, replace, /变化/)
  await save({ ...updated, id: w.data.settings.profiles[1].id }, { key: token(), official: true }, /同名模型配置/)
  await w.close()
  w = h.launch()
  await w.ready()
  assert.equal(current().host, 'corvix.cc')
  assert.equal(current().keySet, true)
  assert.ok(!JSON.stringify(w.data).includes(key) && !JSON.stringify(w.data).includes(replace.key))
})

for (const item of ['implement', 'review']) {
  test('升级重开先隐藏旧站预览的正文，不等用户点击批准 · ' + item, async t => {
    const h = harness(t)
    const w = h.launch()
    await newTask(w, makeRepo(t))
    if (item === 'review') {
      fs.writeFileSync(path.join(w.task().repo.workspace, 'notes.txt'), '本地验收')
      await w.command('refresh')
    }
    // 先模拟历史客户端生成的预览。切换名称不改变服务编号、主机、绑定和角色修订。
    await w.command('settings', { action: 'save-profile', profile: { ...old, id: undefined, name: '演练' }, key: token() })
    const id = w.data.settings.profiles[0].id
    await w.command('settings', { action: 'set-role', role: item === 'review' ? 'reviewer' : 'executor',
      value: { kind: 'api', profile: id } })
    await w.close()
    const cfg = settings.load(h.root)
    cfg.profiles[0].check = { ok: true, tools: true, at: 123, stage: '通过', message: '旧站结果' }
    settings.save(h.root, cfg)
    const prior = h.launch()
    await prior.ready()
    await prior.command('preview', { item, files: ['notes.txt'] })
    const preview = prior.task().preview
    assert.ok(preview.body || preview.prompt)
    await prior.close()
    cfg.profiles[0].name = name
    settings.save(h.root, cfg)
    const next = h.launch()
    await next.ready()
    assert.equal(next.task().preview.id, preview.id)
    assert.match(next.task().preview.staleReason, /旧版官方/)
    assert.equal(next.task().preview.prompt, undefined)
    assert.equal(next.task().preview.body, undefined)
  })
}
