// 代理回环测试环境（#63）：模拟代理和模拟 HTTPS 复核服务，都只监听 127.0.0.1。用法见 docs/product/proxy-lab.md。
// 代理只认登记过的模拟域名，别的目标直接拒绝，不解析域名、不建立连接，所以不会访问公网。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { tempDir } from './harness.mjs'

export const HOST = 'review.corvix.test'
const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)))

// 每次运行现做一张自签证书，只用于这个模拟域名，随临时目录删除，不加进系统信任。
function certificate(t) {
  const dir = tempDir(t, 'cx-proxy-')
  const [key, cert, conf] = ['key.pem', 'cert.pem', 'openssl.cnf'].map((x) => path.join(dir, x))
  fs.writeFileSync(conf, `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=${HOST}\n[ext]\nsubjectAltName=DNS:${HOST}\nbasicConstraints=critical,CA:TRUE\n`)
  const r = spawnSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', conf, '-keyout', key, '-out', cert], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) }
}

// respond(body, n) 返回 { status, text }；返回 null 表示收下请求但一直不回复。
// auth：代理要求的“用户:密码”，不填就不要求。
export async function proxyLab(t, { respond = () => ({ text: '{}' }), auth } = {}) {
  const pair = certificate(t)
  const requests = []
  const tunnels = []
  const sockets = new Set()
  const track = (s) => {
    sockets.add(s)
    s.on('error', () => {}).on('close', () => sockets.delete(s))
    return s
  }
  // 经代理的连接由代理发起：记下它的本机端口，服务端据此判断每个请求的来路。
  const relayed = new Set()
  const review = https.createServer(pair, async (req, res) => {
    let body = ''
    for await (const x of req) body += x
    const entry = { url: req.url, headers: req.headers, body, via: relayed.has(req.socket.remotePort) ? 'proxy' : 'direct', closed: false }
    res.on('close', () => (entry.closed = !res.writableEnded))
    requests.push(entry)
    const reply = await respond(body, requests.length)
    if (!reply) return
    res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
    res.end(reply.text)
  })
  review.on('connection', track)
  const port = await listen(review)
  const target = HOST + ':' + port

  // mode：ok 正常；silent 收下 CONNECT 但不回复；broken 回 502。
  const state = { mode: 'ok' }
  // 普通 http 请求不支持：复核地址只有 https 和回环 http，回环一律直连。
  const proxy = http.createServer((req, res) => {
    tunnels.push({ target: req.url, result: 'refused' })
    res.writeHead(405).end()
  })
  proxy.on('connection', track)
  proxy.on('connect', (req, client) => {
    const entry = { target: req.url, headers: req.headers, result: 'refused' }
    tunnels.push(entry)
    const refuse = (line) => client.end('HTTP/1.1 ' + line + '\r\nContent-Length: 0\r\n\r\n')
    if (req.url !== target) return refuse('403 Forbidden')
    if (auth && req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from(auth).toString('base64')) return refuse('407 Proxy Authentication Required')
    if (state.mode === 'broken') return refuse('502 Bad Gateway')
    if (state.mode === 'silent') return void (entry.result = 'silent')
    const up = track(net.connect(port, '127.0.0.1'))
    up.on('connect', () => {
      relayed.add(up.localPort)
      entry.result = 'open'
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      up.pipe(client).pipe(up)
    })
    up.on('close', () => client.destroy())
    client.on('close', () => up.destroy())
  })
  const proxyPort = await listen(proxy)
  const shut = (server) => new Promise((done) => (server.listening ? server.close(done) : done()))
  const stopProxy = async () => {
    const closed = shut(proxy)
    proxy.closeAllConnections()
    await closed
  }
  t.after(async () => {
    const closed = [shut(review), shut(proxy)]
    for (const s of sockets) s.destroy()
    await Promise.all(closed)
  })
  return {
    url: `https://${target}/v1/chat/completions`,
    proxy: `http://${auth ? auth + '@' : ''}127.0.0.1:${proxyPort}`,
    ca: pair.cert,
    requests,
    tunnels,
    set mode(x) {
      state.mode = x
    },
    // 关掉代理端口：之后连接会被拒绝。
    stopProxy,
    // 直连时使用：只把模拟域名指向本机，别的域名报错，不去查 DNS。
    lookup: (host, options, done) => (host !== HOST ? done(Object.assign(Error('测试环境不解析 ' + host), { code: 'ENOTFOUND' })) : options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)),
  }
}

// 参考客户端：按给定的代理发一次请求，用来自检这套环境。产品的发送层接入代理后，换成真实的发送函数即可。
// proxy 为空就直连。出错时 stage 说明断在哪一步：proxy 还没建好隧道，请求肯定没有送达；request 可能已经送达。
export async function send(lab, { url = lab.url, proxy, body = '{}', signal, timeout = 5000 } = {}) {
  const to = new URL(url)
  const stop = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])])
  let stage = proxy ? 'proxy' : 'request'
  let tunnel
  try {
    if (proxy) {
      const p = new URL(proxy)
      const account = p.username && 'Basic ' + Buffer.from(decodeURIComponent(p.username) + ':' + decodeURIComponent(p.password)).toString('base64')
      tunnel = await new Promise((done, fail) => {
        const req = http.request({ host: p.hostname, port: p.port, method: 'CONNECT', path: to.hostname + ':' + (to.port || 443), headers: account ? { 'proxy-authorization': account } : {}, signal: stop, agent: false })
        req.on('error', fail)
        req.on('response', (res) => (res.resume(), fail(Object.assign(Error('代理返回 HTTP ' + res.statusCode), { status: res.statusCode }))))
        req.on('connect', (res, socket) => (res.statusCode === 200 ? done(socket) : (socket.destroy(), fail(Object.assign(Error('代理返回 HTTP ' + res.statusCode), { status: res.statusCode })))))
        req.end()
      })
      tunnel.on('error', () => {})
      stage = 'request'
    }
    return await new Promise((done, fail) => {
      const req = https.request(to, { method: 'POST', headers: { 'content-type': 'application/json' }, ca: lab.ca, servername: to.hostname, signal: stop, agent: false, ...(tunnel ? { socket: tunnel } : { lookup: lab.lookup }) }, async (res) => {
        try {
          let text = ''
          for await (const x of res) text += x
          done({ status: res.statusCode, text })
        } catch (e) {
          fail(e)
        }
      })
      req.on('error', fail)
      req.end(body)
    })
  } catch (e) {
    tunnel?.destroy()
    throw Object.assign(Error(stop.aborted ? (signal?.aborted ? '已取消' : '超时') : e.message), { stage, status: e.status, code: e.code })
  }
}
