// 仅主进程连接账户站。渲染进程看不到设备凭据，也不能指定请求地址或任意系统浏览器链接。
const { createHash } = require('node:crypto')
const { backend } = require('./secrets.cjs')
const vaultName = process.platform === 'win32' ? 'Windows 凭据管理器' : '钥匙串'

const { OFFICIAL, LEGACY, upgradeTarget } = require('./official-site.cjs')
const codePattern = /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/
const tokenPattern = /^[A-Za-z0-9_-]{43}$/
function createAccount({ root, isolated, site = OFFICIAL, vault, openExternal, request = fetch, install, profiles = () => [] }) {
  const u = new URL(site)
  if (u.origin !== site || (u.protocol !== 'https:' && !(isolated && u.protocol === 'http:' && u.hostname === '127.0.0.1'))) throw Error('账号站点地址无效')
  const reference = origin => 'desktop-' + createHash('sha256').update(JSON.stringify([origin, root])).digest('hex').slice(0, 32)
  const ref = reference(site)
  // 测试档不读写系统钥匙串，生产环境没有明文降级。
  const store = vault ?? backend({ CORVIX_USER_HOME: require('node:os').homedir() }, !!isolated)
  // 记录本会话内已收到明确设备 401 的凭据：即使钥匙串删除失败，当前进程也立即停用旧凭据，不再向服务器重发。
  const invalid = new Set()
  // busy 是正在处理的那次操作。取消授权时不等在途的查询，查询的结果稍后作废。
  let pending, busy = null
  function forget(bearer) {
    invalid.add(bearer)
    try {
      store.remove(ref)
      return ''
    } catch {
      return '本机凭据清理失败或结果未知，请检查' + vaultName + '。'
    }
  }
  function readToken() {
    const t = store.get(ref)
    if (t && invalid.has(t)) {
      try { store.remove(ref) } catch {}
      return null
    }
    if (!t && typeof store.lookup === 'function' && store.lookup(ref) !== 'absent') {
      throw Error('无法读取本机登录凭据')
    }
    return t || null
  }
  const expiredError = (base, cleanup) => cleanup ? base + '（' + cleanup + '）' : base
  async function api(route, body, bearer) {
    const response = await request(site + '/api/' + route, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(bearer && { Authorization: 'Bearer ' + bearer }) },
      ...(body && { body: JSON.stringify(body) }),
    })
    if (response.status === 401) {
      const cleanup = bearer ? forget(bearer) : ''
      return { reason: bearer ? 'device_unauthorized' : 'login_unauthorized', expired: true, cleanup }
    }
    // 只报告结果，不在这里清授权码：取消后可能已经换了新的，由发起查询的那一步自己处理。
    if (response.status === 410) return { reason: 'gone' }
    if (response.status === 429) throw Object.assign(Error('请求过于频繁'), { code: 'RATE_LIMIT' })
    if (!response.ok) throw Object.assign(Error('账号服务暂时不可用'), { reason: 'http_error', status: response.status })
    return response.json()
  }
  async function current(token) {
    if (!token) {
      // 只查同一数据目录旧条目的存在状态，不读取旧令牌，不跨站续登。
      if (!isolated && site === OFFICIAL && store.lookup?.(reference(LEGACY)) === 'present') return { legacyLogin: true }
      return {}
    }
    const x = await api('me', null, token)
    if (x.expired) return { expired: true, error: expiredError('登录已过期，请重新登录。', x.cleanup) }
    if (!Number.isSafeInteger(x.id) || typeof x.name !== 'string' || !Number.isSafeInteger(x.credits) || !Array.isArray(x.models)) throw Error('账号响应异常')
    const local = site === OFFICIAL ? profiles() : []
    const models = x.models.filter(m => typeof m.id === 'string' && m.id.length <= 160 && Number.isSafeInteger(m.points) && m.points > 0)
      .map(({ id, points }) => {
        const upgradeFrom = upgradeTarget(local, 'Corvix 官方 · ' + x.id, id)
        return upgradeFrom ? { id, points, upgradeFrom } : { id, points }
      })
    // 仅转交明确的验证结果，不传邮箱地址。旧站点可能没有此字段。
    const status = typeof x.verified === 'boolean' ? { emailVerified: x.verified } : {}
    return { user: { id: x.id, name: x.name, credits: x.credits, models, ...status } }
  }
  // 用户已经取消，官网却刚好批准：撤销这次授权，不保存。不走 api()，它的 401 处理会清掉本机已有的登录。
  const discard = (key) => tokenPattern.test(key) && request(site + '/api/logout', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, body: '{}',
  }).catch(() => {})
  const pairing = () => ({ code: pending.code, until: pending.until })
  async function remember(key) {
    if (!tokenPattern.test(key)) return { expired: true, error: '授权已失效，请重新登录。' }
    invalid.delete(key)
    try {
      store.set(ref, key)
      if (store.get(ref) !== key) throw Error('凭据保存失败')
    } catch {
      await api('logout', {}, key).catch(() => {})
      return { error: vaultName + '无法保存登录，请在官网核对设备授权。' }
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
      const signed = !pending && readToken()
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
      if (x.reason === 'gone' || x.expired) return { expired: true, error: '这次授权已被取消、过期或使用过，请重新获取授权码。' }
      return remember(x.token)
    }
    if (!['status','logout','install'].includes(op)) return { error: '不支持的账号操作' }
    const token = readToken()
    if (op === 'status') return pending && pending.until > Date.now() ? pairing() : current(token)
    if (op === 'logout') {
      let revoked = false
      let cleanup = ''
      if (token) {
        invalid.add(token)
        let reply
        try {
          reply = await api('logout', {}, token)
          revoked = true
          cleanup = reply.cleanup ?? ''
        } catch { /* 断网可本地退出，提示用户在官网撤销。 */ }
        // 401 已在 api() 内调用 forget()。其他结果仍要清理本机凭据，且不能让钥匙串异常把退出变成通用错误。
        if (reply?.reason !== 'device_unauthorized') cleanup ||= forget(token)
      }
      pending = undefined
      return { signedOut: true, revoked, ...(cleanup ? { error: cleanup } : {}) }
    }
    if (!token) return { expired: true, error: '登录已过期，请重新登录。' }
    const state = await current(token)
    if (state.error) return state
    const { user } = state
    const model = user?.models.find(m => m.id === input?.id && m.points === input?.points)
    if (!model || input?.uid !== user.id) return { error: '账号、模型或单价已变化，请重新核对。' }
    if (input.upgradeFrom !== model.upgradeFrom) return { error: '旧版模型配置已变化，请刷新账号后重新确认。' }
    // 本机配置编号仅在本地核对，不发给账号服务。
    const x = await api('device/model-key', { id: model.id, points: model.points }, token)
    if (x.expired) return { expired: true, error: expiredError('登录已过期，请重新登录。', x.cleanup) }
    if (!tokenPattern.test(x.key)) throw Error('无效的模型授权')
    try {
      await install({ name: 'Corvix 官方 · ' + user.id, baseUrl: site + '/v1', models: [model.id] }, x.key, model.upgradeFrom)
    } catch (e) {
      // 即使丢失回执，也要撤销刚签发的授权，不能给一个状态不明的配置留下扣分权限。
      // 直接依据撤销请求自身的失败原因区分设备授权失效（401）、模型授权不存在（410）与服务/网络异常，不通过二次读取凭据推断会话状态。
      const hash = createHash('sha256').update(x.key).digest('hex')
      const revoked = await api('device/revoke-model', { hash }, token).catch(() => ({ reason: 'unreachable' }))
      if (revoked.reason === 'device_unauthorized') {
        return { expired: true, error: expiredError('登录已失效，未能确认模型是否已保存。请重新登录后核对配置。', revoked.cleanup) }
      }
      // 调度器明确拒绝时说明原因和恢复办法；原因里不应有授权，仍核对一次再交给界面。
      if (revoked.ok && typeof e?.refusal === 'string' && !e.refusal.includes(x.key)) return { error: '没有添加 ' + model.id + '：' + e.refusal + '。原有模型服务和历史对话没有改动，本次模型授权已撤销。' }
      if (revoked.ok) return { error: '未确认保存，已撤销本次模型授权。请重新核对配置。' }
      if (revoked.reason === 'gone') return { error: '无法核实模型授权（模型授权记录已不存在），请在官网核对配置。' }
      return { error: '无法核实模型授权，请在官网撤销桌面会话。' }
    }
    // 成功后同账号已有新站服务，签发前快照中其他模型的原位更新入口也不再有效。
    for (const offer of user.models) delete offer.upgradeFrom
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
      return { site, error: '无法完成账号操作。请检查网络和' + vaultName + '权限，或稍后重试。' }
    }
    finally { if (busy === mine) busy = null }
  }
}

module.exports = { createAccount, OFFICIAL }
