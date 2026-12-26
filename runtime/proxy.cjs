// 复核请求走不走代理（#62）。只做判断，不联网，不读本机设置：环境变量由调用方显式传入。复核发送层会使用这个结果建立 CONNECT 隧道。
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
// 认不出的项不生效，ignored 是有几项，方便提示。方括号只能成对包住 IPv6。
//
// env 传 {} 表示确实没有配置，按第 2 条直连。省略或传 null 当成调用方漏传，除回环外不发送：
// 悄悄直连会绕过用户的代理。
const { BlockList, isIP } = require('node:net')

const loopback = new BlockList()
loopback.addSubnet('127.0.0.0', 8, 'ipv4')
loopback.addAddress('::1', 'ipv6')

// 带网卡名的地址（fe80::1%en0）不算：换一台机器就没有意义，BlockList 也不收。
const ipKind = (x) => (x.includes('%') ? 0 : isIP(x))
// URL 解析会悄悄删掉制表符和换行，把两截拼成另一个地址，所以要在解析之前查。
const hasBlank = (x) => /[\u0000-\u0020\u007f]/.test(x)
const family = (ip) => 'ipv' + isIP(ip)
const bare = (host) => host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
const isLoopback = (host) => (isIP(host) ? loopback.check(host, family(host)) : host === 'localhost' || host.endsWith('.localhost'))
const pick = (env, name) => String(env[name] ?? env[name.toUpperCase()] ?? '').trim()

// 例外里写的主机名。方括号没有配对，或者里面不是 IPv6，返回空。
function named(text) {
  if (!/[[\]]/.test(text)) return bare(text)
  const inner = /^\[([^[\]]+)\]$/.exec(text)?.[1] ?? ''
  return ipKind(inner) === 6 ? inner.toLowerCase() : ''
}
// 一项例外。认不出返回 null，否则返回 (host, port) => 是否命中。
function exception(entry) {
  if (entry === '*') return () => true
  const net = /^(.+)\/(\d{1,3})$/.exec(entry)
  if (net) {
    const ip = named(net[1])
    const bits = Number(net[2])
    if (!ipKind(ip) || bits > (ipKind(ip) === 4 ? 32 : 128)) return null
    const list = new BlockList()
    list.addSubnet(ip, bits, family(ip))
    return (host) => !!isIP(host) && list.check(host, family(host))
  }
  // 没加方括号的 IPv6 自己就带冒号，整项当地址，不拆端口。
  const [, text, port] = ipKind(entry) ? [entry, entry] : (/^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(entry) ?? [])
  const name = text && named(text)
  if (!name || (port && (Number(port) < 1 || Number(port) > 65535))) return null
  const onPort = (p) => !port || Number(port) === p
  if (ipKind(name)) {
    const list = new BlockList()
    list.addAddress(name, family(name))
    return (host, p) => onPort(p) && !!isIP(host) && list.check(host, family(host))
  }
  const domain = name.replace(/^\*?\./, '')
  if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(domain)) return null
  return (host, p) => onPort(p) && !isIP(host) && (host === domain || host.endsWith('.' + domain))
}

// 错误说明里不带原文：代理地址里常有账号密码。
function server(value) {
  const wrong = { reason: '代理地址格式不对，请检查 HTTPS_PROXY' }
  // 没写协议的只能是“主机:端口”这种写法。https:、http:主机 这类残缺的协议不能当成主机名，再补一个协议上去。
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(value)
  if (hasBlank(value) || value.includes('\\') || (!full && /^(https?|socks\w*):/i.test(value))) return wrong
  const address = full ? value : 'http://' + value
  // 主机要紧跟在 // 后面，端口写了冒号就要有数字；URL 解析对这两处都会放行。
  const authority = /^[^:]+:\/\/([^/?#]*)/.exec(address)[1]
  if (!authority || authority.endsWith(':')) return wrong
  let url
  try {
    url = new URL(address)
  } catch {
    return wrong
  }
  if (url.port === '0') return { reason: '代理端口不能是 0，请检查 HTTPS_PROXY' }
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
  if (hasBlank(String(target))) return { mode: 'error', reason: '目标地址无效' }
  try {
    to = new URL(target)
  } catch {
    return { mode: 'error', reason: '目标地址无效' }
  }
  // 端口没写才用默认值。显式写 0 是错的，不能当成 443 去匹配例外。
  if (!['http:', 'https:'].includes(to.protocol) || to.port === '0') return { mode: 'error', reason: '目标地址无效' }
  const host = bare(to.hostname)
  const port = to.port === '' ? (to.protocol === 'https:' ? 443 : 80) : Number(to.port)
  if (isLoopback(host)) return { mode: 'direct', why: 'loopback' }
  if (to.protocol !== 'https:') return { mode: 'error', reason: '目标地址必须是 https，或本机回环地址上的 http' }
  if (!env) return { mode: 'error', reason: '没有传入代理配置，无法判断是否需要代理' }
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
