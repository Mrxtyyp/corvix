// 复核请求的代理选择（#62）：只测判断，不联网，也不读这台机器的代理设置。
import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from 'node:util'
import { createRequire } from 'node:module'

const { route } = createRequire(import.meta.url)('../runtime/proxy.cjs')
const API = 'https://api.example.com/v1/chat/completions'
const P = 'http://proxy.test:8080'
const via = { mode: 'proxy', proxy: P, label: 'proxy.test:8080' }
const direct = (why, more = {}) => ({ mode: 'direct', why, ...more })

for (const [name, env, want] of [
  ['没有配置', {}, direct('unset')],
  ['只有大写', { HTTPS_PROXY: P }, via],
  ['只有小写', { https_proxy: P }, via],
  ['两个都有：小写优先', { https_proxy: P, HTTPS_PROXY: 'http://other.test:1' }, via],
  ['小写设成空：关掉代理', { https_proxy: '', HTTPS_PROXY: P }, direct('unset')],
  ['只有空白', { HTTPS_PROXY: '  ' }, direct('unset')],
  ['没写协议：按 http 代理', { HTTPS_PROXY: 'proxy.test:8080' }, via],
  ['https 代理', { HTTPS_PROXY: 'https://proxy.test:8443/' }, { mode: 'proxy', proxy: 'https://proxy.test:8443', label: 'proxy.test:8443' }],
  ['IPv6 代理', { HTTPS_PROXY: 'http://[2001:db8::1]:8080' }, { mode: 'proxy', proxy: 'http://[2001:db8::1]:8080', label: '[2001:db8::1]:8080' }],
  ['不看 HTTP_PROXY 和 ALL_PROXY', { HTTP_PROXY: P, http_proxy: P, ALL_PROXY: P, all_proxy: P }, direct('unset')],
  ['例外：小写优先', { HTTPS_PROXY: P, no_proxy: 'x.test', NO_PROXY: '*' }, via],
  ['例外：小写设成空等于没有例外', { HTTPS_PROXY: P, no_proxy: '', NO_PROXY: '*' }, via],
])
  test('代理配置 · ' + name, () => assert.deepEqual(route(API, env), want))

test('不从进程环境里取：没传进来的就当没有', (t) => {
  const old = process.env.HTTPS_PROXY
  t.after(() => (old === undefined ? delete process.env.HTTPS_PROXY : (process.env.HTTPS_PROXY = old)))
  process.env.HTTPS_PROXY = P
  assert.deepEqual(route(API, {}), direct('unset'))
})

test('本机回环一律直连，配置写错也不受影响；长得像的不算', () => {
  for (const url of ['http://127.0.0.1:9/v1', 'http://localhost:9/v1', 'http://LOCALHOST/', 'https://localhost./', 'https://a.localhost/', 'http://127.9.9.9/', 'http://2130706433/', 'http://[::1]:9/', 'http://[::ffff:127.0.0.1]/'])
    for (const value of [P, '://坏的']) assert.deepEqual(route(url, { HTTPS_PROXY: value }), direct('loopback'), url)
  for (const url of ['https://localhost.example.com/', 'https://127.0.0.1.example.com/', 'https://notlocalhost/', 'https://128.0.0.1/', 'https://[::2]/']) assert.deepEqual(route(url, { HTTPS_PROXY: P }), via, url)
})

for (const [rule, yes, no] of [
  ['*', ['https://a.test/', 'https://10.0.0.1/'], []],
  ['example.com', ['https://example.com/', 'https://api.example.com/', 'https://EXAMPLE.com./'], ['https://badexample.com/', 'https://example.com.evil.test/']],
  ['.example.com', ['https://example.com/', 'https://api.example.com/'], ['https://badexample.com/']],
  ['*.Example.com', ['https://example.com/', 'https://a.b.example.com/'], ['https://badexample.com/']],
  ['example.com:8443', ['https://example.com:8443/', 'https://api.example.com:8443/'], ['https://example.com/', 'https://example.com:844/']],
  ['example.com:443', ['https://example.com/'], ['https://example.com:8443/']],
  ['10.0.0.5', ['https://10.0.0.5/', 'https://10.0.0.5:99/'], ['https://10.0.0.50/', 'https://110.0.0.5/']],
  ['0.0.5', [], ['https://10.0.0.5/']],
  ['10.0.0.0/8', ['https://10.200.3.4/'], ['https://11.0.0.1/', 'https://10.example.com/']],
  ['2001:db8::1', ['https://[2001:db8::1]/', 'https://[2001:DB8:0::1]:99/'], ['https://[2001:db8::2]/']],
  ['[2001:db8::1]:8443', ['https://[2001:db8::1]:8443/'], ['https://[2001:db8::1]/']],
  ['2001:db8::/32', ['https://[2001:db8:5::9]/'], ['https://[2001:db9::1]/']],
  [' a.test ,,\tb.test  c.test, ', ['https://a.test/', 'https://b.test/', 'https://c.test/'], ['https://d.test/']],
])
  test('直连例外 · ' + rule.trim(), () => {
    for (const url of yes) assert.deepEqual(route(url, { HTTPS_PROXY: P, NO_PROXY: rule }), direct('exception'), url)
    for (const url of no) assert.deepEqual(route(url, { HTTPS_PROXY: P, NO_PROXY: rule }), via, url)
  })

test('认不出的例外不生效并计数，不影响别的项', () => {
  for (const bad of ['<local>', '10.0.0.0/33', 'a.test/8', 'a.test:0', 'a.test:99999', 'http://a.test', '.', '[坏]']) assert.deepEqual(route('https://a.test/', { HTTPS_PROXY: P, NO_PROXY: bad }), { ...via, ignored: 1 }, bad)
  assert.deepEqual(route('https://a.test/', { HTTPS_PROXY: P, NO_PROXY: '<local>,a.test' }), direct('exception', { ignored: 1 }))
})

test('代理写错就不发送：不改成直连，不换用另一个变量，说明里没有原文；例外仍然直连', () => {
  const SECRET = 'pw-7f3a'
  for (const [bad, want] of [
    ['http://', /格式不对/],
    [`http://u:${SECRET}@proxy.test:99999`, /格式不对/],
    [`http://u:${SECRET}@`, /格式不对/],
    [`socks5://u:${SECRET}@proxy.test:1080`, /只支持 http 和 https/],
    [`http://u:${SECRET}@proxy.test:8080/path`, /不能带路径或参数/],
    [`http://proxy.test:8080/?token=${SECRET}`, /不能带路径或参数/],
    [`http://u:${SECRET}%ZZ@proxy.test:8080`, /转义不对/],
  ]) {
    const r = route(API, { https_proxy: bad, HTTPS_PROXY: P })
    assert.equal(r.mode, 'error', bad)
    assert.match(r.reason, want)
    assert.ok(!inspect(r, { showHidden: true }).includes(SECRET), bad)
    assert.deepEqual(route(API, { HTTPS_PROXY: bad, NO_PROXY: 'example.com' }), direct('exception'))
  }
})

test('代理账号：发送层能取到，序列化、展开、打印都带不出来', () => {
  const r = route(API, { HTTPS_PROXY: 'http://user:p%40ss%3A1@proxy.test:8080' })
  assert.deepEqual({ ...r }, via)
  assert.equal(r.authorization, 'Basic ' + Buffer.from('user:p@ss:1').toString('base64'))
  for (const text of [JSON.stringify(r), JSON.stringify({ ...r }), inspect(r), String(Object.entries(r))]) for (const x of ['p@ss', 'p%40ss', 'user', r.authorization]) assert.ok(!text.includes(x), text)
  assert.equal(route(API, { HTTPS_PROXY: P }).authorization, undefined)
})

test('目标地址不对：不发送', () => {
  for (const url of ['', '不是地址', 'ftp://a.test/', 'http://api.example.com/', undefined]) assert.equal(route(url, { HTTPS_PROXY: P }).mode, 'error', String(url))
})
