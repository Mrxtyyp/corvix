// 复核请求走不走代理（#62）。只做判断，不联网，不读本机设置：环境变量由调用方显式传入。目前还没有接入发送层。
//
// 按顺序判断，先满足的先算：
//   1. 目标是本机回环（localhost、127.0.0.0/8、::1）：直连。
//   2. 没有配置代理：直连。https_proxy 优先于 HTTPS_PROXY；小写的设成空，等于关掉代理。
//   3. 目标在 no_proxy / NO_PROXY 里：直连。同样小写优先，设成空等于没有例外。
//   4. 代理地址写错：不发送并说明原因，不悄悄改成直连，也不悄悄换用另一个变量。
//   5. 走代理。
// 复核地址只有 https 和回环上的 http，所以不看 HTTP_PROXY；也不看 ALL_PROXY 和系统网络设置。
//
// NO_PROXY 用逗号或空白分隔，每项可以带端口：
//   *                     全部直连
//   example.com           本身和所有子域名；.example.com、*.example.com 写法等同
//   10.0.0.5、[::1]:8443   IP 只比地址本身，不解析域名
//   10.0.0.0/8            网段，只对直接写成 IP 的目标有效
// 认不出的项不生效，ignored 是有几项，方便提示。
const { BlockList, isIP } = require('node:net')

const loopback = new BlockList()
loopback.addSubnet('127.0.0.0', 8, 'ipv4')
loopback.addAddress('::1', 'ipv6')

const family = (ip) => 'ipv' + isIP(ip)
const bare = (host) => host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
const isLoopback = (host) => (isIP(host) ? loopback.check(host, family(host)) : host === 'localhost' || host.endsWith('.localhost'))
const pick = (env, name) => String(env[name] ?? env[name.toUpperCase()] ?? '').trim()

// 一项例外。认不出返回 null，否则返回 (host, port) => 是否命中。
function exception(entry) {
  if (entry === '*') return () => true
  const net = /^(.+)\/(\d{1,3})$/.exec(entry)
  if (net) {
    const ip = bare(net[1])
    const bits = Number(net[2])
    if (!isIP(ip) || bits > (isIP(ip) === 4 ? 32 : 128)) return null
    const list = new BlockList()
    list.addSubnet(ip, bits, family(ip))
    return (host) => !!isIP(host) && list.check(host, family(host))
  }
  // 没加方括号的 IPv6 自己就带冒号，整项当地址，不拆端口。
  const [, name, port] = isIP(entry) ? [entry, entry] : (/^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(entry) ?? [])
  if (!name || (port && (Number(port) < 1 || Number(port) > 65535))) return null
  const onPort = (p) => !port || Number(port) === p
  const ip = bare(name)
  if (isIP(ip)) {
    const list = new BlockList()
    list.addAddress(ip, family(ip))
    return (host, p) => onPort(p) && !!isIP(host) && list.check(host, family(host))
  }
  const domain = ip.replace(/^\*?\./, '')
  if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(domain)) return null
  return (host, p) => onPort(p) && !isIP(host) && (host === domain || host.endsWith('.' + domain))
}

// 错误说明里不带原文：代理地址里常有账号密码。
function server(value) {
  let url
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'http://' + value)
  } catch {
    return { reason: '代理地址格式不对，请检查 HTTPS_PROXY' }
  }
  if (!['http:', 'https:'].includes(url.protocol)) return { reason: '只支持 http 和 https 代理，请检查 HTTPS_PROXY' }
  if (url.pathname !== '/' || url.search || url.hash) return { reason: '代理地址只能写到端口，不能带路径或参数，请检查 HTTPS_PROXY' }
  let auth = ''
  try {
    if (url.username || url.password) auth = 'Basic ' + Buffer.from(decodeURIComponent(url.username) + ':' + decodeURIComponent(url.password)).toString('base64')
  } catch {
    return { reason: '代理账号或密码的转义不对，请检查 HTTPS_PROXY' }
  }
  return { url, auth }
}

// 返回其中一种：
//   { mode: 'direct', why }          why：loopback、unset、exception
//   { mode: 'proxy', proxy, label }  proxy 是不带账号的地址，label 可以显示
//   { mode: 'error', reason }        不能发送
// 代理账号放在不可枚举的 authorization 上：序列化、展开和打印结果都不会带出来，发送层要用时显式读取。
function route(target, env) {
  let to
  try {
    to = new URL(target)
  } catch {
    return { mode: 'error', reason: '目标地址无效' }
  }
  if (!['http:', 'https:'].includes(to.protocol)) return { mode: 'error', reason: '目标地址无效' }
  const host = bare(to.hostname)
  const port = Number(to.port) || (to.protocol === 'https:' ? 443 : 80)
  if (isLoopback(host)) return { mode: 'direct', why: 'loopback' }
  if (to.protocol !== 'https:') return { mode: 'error', reason: '目标地址必须是 https，或本机回环地址上的 http' }
  const value = pick(env, 'https_proxy')
  if (!value) return { mode: 'direct', why: 'unset' }
  const rules = pick(env, 'no_proxy').split(/[\s,]+/).filter(Boolean).map(exception)
  const ignored = rules.filter((r) => !r).length
  const more = ignored ? { ignored } : {}
  if (rules.some((r) => r?.(host, port))) return { mode: 'direct', why: 'exception', ...more }
  const { url, auth, reason } = server(value)
  if (reason) return { mode: 'error', reason, ...more }
  const out = { mode: 'proxy', proxy: url.origin, label: url.host, ...more }
  if (auth) Object.defineProperty(out, 'authorization', { value: auth })
  return out
}

module.exports = { route }
