// 仅主进程连接账户站。渲染进程看不到设备凭据，也不能指定请求地址或任意系统浏览器链接。
const { createHash } = require('node:crypto')
const { backend } = require('./secrets.cjs')

const OFFICIAL = 'https://103.171.35.27:8443'
const codePattern = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
function createAccount({ root, isolated, site = OFFICIAL, vault, openExternal, request = fetch, install }) {
  const u = new URL(site)
  if (u.origin !== site || (u.protocol !== 'https:' && !(isolated && u.protocol === 'http:' && u.hostname === '127.0.0.1'))) throw Error('账号站点地址无效')
  const ref = 'desktop-' + createHash('sha256').update(JSON.stringify([site, root])).digest('hex').slice(0, 32)
  // 测试档不读写系统钥匙串，生产环境没有明文降级。
  const store = vault ?? backend({ CORVIX_USER_HOME: require('node:os').homedir() }, !!isolated)
  // busy 是正在处理的那次操作。取消授权时不等在途的查询，查询的结果稍后作废。
  let pending, busy = null
  async function api(route, body, bearer) {
    const response = await request(site + '/api/' + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(bearer && { Authorization: 'Bearer ' + bearer }) },
      ...(body && { body: JSON.stringify(body) }),
    })
    if (response.status === 401) {
      if (bearer) store.remove(ref)
      return { expired: true }
    }
    if (response.status === 410) return { expired: true }
    if (response.status === 429) throw Object.assign(Error('请求过于频繁'), { code: 'RATE_LIMIT' })
    if (!response.ok) throw Error('账号服务暂时不可用')
    return response.json()
  }
  async function current(token) {
    if (!token) return {}
    const x = await api('me', null, token)
    if (x.expired) return { expired: true, error: '登录已过期，请重新登录。' }
    if (!Number.isSafeInteger(x.id) || typeof x.name !== 'string' || !Number.isSafeInteger(x.credits) || !Array.isArray(x.models)) throw Error('账号响应异常')
    const models = x.models.filter(m => typeof m.id === 'string' && m.id.length <= 160 && Number.isSafeInteger(m.points) && m.points > 0)
      .map(({ id, points }) => ({ id, points }))
    return { user: { id: x.id, name: x.name, credits: x.credits, models } }
  }
  // 用户已经取消，官网却刚好批准：撤销这次授权，不保存。不走 api()，它的 401 处理会清掉本机已有的登录。
  const discard = (key) => tokenPattern.test(key) && request(site + '/api/logout', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, body: '{}',
  }).catch(() => {})
  const pairing = () => ({ code: pending.code, until: pending.until })
  async function remember(key) {
    if (!tokenPattern.test(key)) return { expired: true, error: '授权已失效，请重新登录。' }
    try {
      store.set(ref, key)
      if (store.get(ref) !== key) throw Error('凭据保存失败')
    } catch {
      await api('logout', {}, key).catch(() => {})
      return { error: '钥匙串无法保存登录，请在官网核对设备授权。' }
    }
    // 登录已经保存，只是账号信息没读到：说清楚，免得用户以为没登录成功而再授权一次。
    return current(key).catch(() => ({ error: '已登录，但暂时读不到账号信息。请关闭窗口后重新打开。' }))
  }
  async function handle(op, input) {
    if (op === 'open') {
      if (!['device', 'account', 'register'].includes(input)) return { error: '不支持的账号操作' }
      const via = input === 'device' && pending?.provider ? '?via=' + pending.provider : ''
      await openExternal(site + '/' + input + via)
      return { opened: true }
    }
    if (op === 'login') {
      if (typeof input?.login !== 'string' || !input.login.trim() || input.login.length > 254 ||
          typeof input.password !== 'string' || !input.password || input.password.length > 256) return { error: '请输入官网账号与密码。' }
      // 密码只发至固定官网的登录接口，不进入任务调度器、日志或钥匙串。
      const x = await api('device/login', { login: input.login.trim(), password: input.password })
      if (x.expired) return { error: '账号或密码不正确，请重试。' }
      pending = undefined
      return remember(x.token)
    }
    if (op === 'start') {
      if (pending && pending.until > Date.now()) return pairing()
      const x = await api('device/start', {})
      if (!codePattern.test(x.user_code) || !tokenPattern.test(x.device_code) || x.expires_in !== 600) throw Error('无效的授权码')
      const provider = ['google','github'].includes(input) ? input : null
      pending = { code: x.user_code, secret: x.device_code, until: Date.now() + 600000, provider }
      if (provider) await openExternal(site + '/device?via=' + provider)
      return pairing()
    }
    if (op === 'poll') {
      // 重复确认：上一次已经登录成功，直接返回当前账号。
      const signed = !pending && store.get(ref)
      if (signed) return current(signed)
      if (!pending || pending.until <= Date.now()) { pending = undefined; return { expired: true, error: '授权已过期，请重新获取。' } }
      const mine = pending
      const x = await api('device/poll', { secret: mine.secret }).catch((e) => { if (pending === mine) throw e; return {} })
      if (pending !== mine) {
        await discard(x.token)
        return { canceled: true }
      }
      if (x.pending) return pairing()
      pending = undefined
      if (x.expired) return { expired: true, error: '这次授权已被取消、过期或使用过，请重新获取授权码。' }
      return remember(x.token)
    }
    if (!['status','logout','install'].includes(op)) return { error: '不支持的账号操作' }
    const token = store.get(ref)
    if (op === 'status') return pending && pending.until > Date.now() ? pairing() : current(token)
    if (op === 'logout') {
      let revoked = false
      if (token) {
        try { await api('logout', {}, token); revoked = true } catch { /* 断网可本地退出，提示用户在官网撤销。 */ }
        store.remove(ref)
      }
      pending = undefined
      return { signedOut: true, revoked }
    }
    if (!token) return { expired: true, error: '登录已过期，请重新登录。' }
    const state = await current(token)
    if (state.error) return state
    const { user } = state
    const model = user?.models.find(m => m.id === input?.id && m.points === input?.points)
    if (!model || input?.uid !== user.id) return { error: '账号、模型或单价已变化，请重新核对。' }
    const x = await api('device/model-key', model, token)
    if (x.expired) return { expired: true, error: '登录已过期，请重新登录。' }
    if (!tokenPattern.test(x.key)) throw Error('无效的模型授权')
    try {
      await install({ name: 'Corvix 官方 · ' + user.id, baseUrl: site + '/v1', models: [model.id] }, x.key)
    } catch {
      // 即使丢失回执，也要撤销刚签发的授权，不能给一个状态不明的配置留下扣分权限。
      const hash = createHash('sha256').update(x.key).digest('hex')
      const revoked = await api('device/revoke-model', { hash }, token).catch(() => null)
      return { error: revoked?.ok ? '未确认保存，已撤销本次模型授权。请重新核对配置。' : '无法核实模型授权，请在官网撤销桌面会话。' }
    }
    return { user, installed: true }
  }
  return async (op,input) => {
    // 公开能力查询与密码登录分离，查询较慢时仍能直接登录。
    if (op === 'providers') {
      try {
        const opts = await api('options')
        return { providers: { google: opts.google === '', github: opts.github === '' } }
      } catch { return { error: '快捷登录状态暂不可用。' } }
    }
    // 已经批准、正在保存登录时不再接受取消，照常完成。
    if (op === 'cancel' && (!busy || (busy.op === 'poll' && pending))) {
      const had = !!pending
      pending = undefined
      busy = null
      return { site, ...(had && { canceled: true }) }
    }
    if (busy) return { error: '正在处理上一条账号请求，请稍后重试。', busy: true }
    const mine = busy = { op }
    try { return { site, ...await handle(op,input) } }
    catch (e) {
      const rate = e?.code === 'RATE_LIMIT'
      if (op === 'poll' && pending?.until > Date.now()) {
        return { site, ...pairing(), error: rate ? '查询过于频繁，稍后将自动重试。' : '暂时无法查询授权，正在重试。仍可使用当前授权码。' }
      }
      if (rate) return { site, error: '请求过于频繁，请稍后重试。' }
      return { site, error: '无法完成账号操作。请检查网络和钥匙串权限，或稍后重试。' }
    }
    finally { if (busy === mine) busy = null }
  }
}

module.exports = { createAccount, OFFICIAL }
