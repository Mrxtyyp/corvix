// 官方服务替身：账号接口和对话接口在同一个回环地址，带一份模拟账本。不连接官网，不产生费用。
// 按客户端能看到的契约实现：受理后先扣分；余额不足直接拒绝、不扣分；断开或不回复时，这一笔停在“待核对”。
// 替身只用来核对客户端发了几次、怎么显示。真实扣费规则和退回由官网后台决定，这里不做证明。
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'

const { createAccount } = createRequire(import.meta.url)('../../runtime/account.cjs')
const secret = () => randomBytes(32).toString('base64url')
export const OFFER = { id: 'official/chat', points: 5 }

// answer(body, n)：n 是第几次被受理的请求。返回：
//   { text }  一次返回的 JSON    { status, text }  受理后报错    { sse, drop }  流式片段，drop 表示发完直接断开    null  一直不回复
export async function official(t, { credits = 100, answer }) {
  const token = secret()
  const keys = new Set()
  const requests = []
  const ledger = []
  const state = { credits, answer, accepted: 0 }
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const x of req) raw += x
    const body = raw ? JSON.parse(raw) : null
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(typeof value === 'string' ? value : JSON.stringify(value))
    }
    const bearer = req.headers.authorization?.replace('Bearer ', '')
    if (req.url === '/api/device/login') return send(200, { token })
    if (req.url.startsWith('/api/') && bearer !== token) return send(401, {})
    if (req.url === '/api/me') return send(200, { id: 8, name: 'test', credits: state.credits, models: [OFFER] })
    if (req.url === '/api/device/model-key') {
      keys.add(secret())
      return send(200, { key: [...keys].at(-1) })
    }
    if (req.url !== '/v1/chat/completions') return send(404, {})
    const entry = { at: requests.length + 1, bearer, body, charged: false }
    requests.push(entry)
    if (!keys.has(bearer)) return send(401, { error: '授权无效' })
    if (state.credits < OFFER.points) return send(409, { error: '余额不足，请在官网核对' })
    state.credits -= OFFER.points
    entry.charged = true
    const row = { request: entry.at, points: OFFER.points, status: 'pending' }
    ledger.push(row)
    const reply = await state.answer(body, ++state.accepted)
    if (!reply) return
    // 官网受理后没能从上游拿到确定结果：这一笔待核对。
    if (reply.status) return send(reply.status, reply.text)
    if (reply.sse) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const x of reply.sse) res.write(x)
      if (reply.drop) return void setTimeout(() => res.destroy(), 50)
      row.status = 'done'
      return res.end()
    }
    row.status = 'done'
    send(200, reply.text)
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => (server.closeAllConnections(), new Promise((done) => server.close(done))))
  const site = 'http://127.0.0.1:' + server.address().port

  // 用真实的账号模块登录和添加模型，安装请求与主进程发给调度器的一致。
  async function add(w) {
    const saved = new Map()
    const account = createAccount({
      root: '/isolated', isolated: true, site, openExternal() {},
      vault: { get: (k) => saved.get(k), set: (k, v) => saved.set(k, v), remove: (k) => saved.delete(k) },
      install: (profile, key) => w.command('settings', { action: 'save-profile', profile, key }),
    })
    const { user } = await account('login', { login: 'test-user', password: 'test-passphrase' })
    assert.equal((await account('install', { ...OFFER, uid: user.id })).installed, true)
    return { account, id: w.data.settings.profiles.find((p) => p.baseUrl === site + '/v1').id }
  }
  return { site, state, requests, ledger, keys, add, count: () => ({ sent: requests.length, charged: ledger.length, credits: state.credits }) }
}
