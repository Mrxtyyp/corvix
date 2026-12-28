import { useEffect, useRef, useState } from 'react'
import { CircleUserRound, ExternalLink, RefreshCw } from 'lucide-react'
import { Modal } from './views'
import logo from '../docs/assets/corvix-logo-origami-light.svg'
import './account.css'

type Offer = { id: string; points: number; upgradeFrom?: string }
type User = { id: number; name: string; credits: number; models: Offer[]; emailVerified?: boolean }
export type AccountReply = { site?: string; legacyLogin?: boolean; error?: string; code?: string; until?: number; user?: User; installed?: boolean; signedOut?: boolean; revoked?: boolean; expired?: boolean; canceled?: boolean; busy?: boolean; providers?: { google: boolean; github: boolean } }

// 密码只留在原生密码框，组件状态仅记录哪一项超限。关闭弹窗也会卸载表单。
function LoginForm({ loading, submit }: { loading: boolean; submit: (input: { login: string; password: string }) => void }) {
  const [invalid, mark] = useState({ login: false, password: false })
  function check(form: HTMLFormElement) {
    const login = form.elements.namedItem('login') as HTMLInputElement
    const password = form.elements.namedItem('password') as HTMLInputElement
    const next = { login: login.value.length > 254, password: password.value.length > 256 }
    if (next.login !== invalid.login || next.password !== invalid.password) mark(next)
    if (!next.login && !next.password) return { login, password }
  }
  return <form className="account-login" onInput={e => check(e.currentTarget)} onBlur={e => check(e.currentTarget)} onSubmit={e => {
    e.preventDefault()
    if (loading) return
    // 自动填充可能没有触发输入事件，提交前再检查一次。
    const fields = check(e.currentTarget)
    if (!fields) return
    const password = fields.password.value
    fields.password.value = ''
    submit({ login: fields.login.value, password })
  }}>
    <label>用户名或邮箱<input data-initial-focus required name="login" autoComplete="username" placeholder="请输入官网注册的用户名或邮箱"
      aria-invalid={invalid.login || undefined} aria-describedby={invalid.login ? 'login-limit' : undefined} /></label>
    {invalid.login && <p role="alert" id="login-limit">用户名或邮箱最多 254 个字符，请核对后再登录。</p>}
    <label>密码<input required name="password" autoComplete="current-password" type="password" placeholder="请输入密码"
      aria-invalid={invalid.password || undefined} aria-describedby={invalid.password ? 'password-limit' : undefined} /></label>
    {invalid.password && <p role="alert" id="password-limit">密码最多 256 个字符，请核对后再登录。</p>}
    <button className="primary" type="submit" disabled={loading || invalid.login || invalid.password}>{loading ? '连接中…' : '登录'}</button>
  </form>
}

export function AccountEntry() {
  const [opened, show] = useState(false)
  const [result, set] = useState<AccountReply>({})
  const [loading, load] = useState(false)
  const [offer, select] = useState<Offer>()
  const [error, warn] = useState('')
  const [providers, setProviders] = useState<AccountReply['providers']>()
  const { user, site, code } = result
  // 只认最后一次操作的结果。取消后才返回的查询，不能改掉新的登录或授权。
  const turn = useRef(0)
  const call = async (op: string, input?: unknown) => {
    if (loading || !window.workbench.account) return
    const mine = ++turn.current
    load(true)
    warn('')
    try {
      const next = await window.workbench.account(op, input)
      if (mine !== turn.current) return
      if (next.busy || op === 'open') return warn(next.error ?? '')
      // 网络异常保留当前账号。明确退出即使伴随本机清理提示，也要先切回未登录态。
      if (next.error && !next.expired && !next.signedOut && user) return warn(next.error)
      set(next)
      select(undefined)
    } catch {
      if (mine === turn.current) warn('账号服务暂时不可用。仍可使用本地功能。')
    } finally {
      if (mine === turn.current) load(false)
    }
  }
  // 查询还在等官网时也能取消。已经登录成功的不受影响，由那次查询的结果更新界面。
  const cancel = async () => {
    const next = await window.workbench.account?.('cancel').catch(() => undefined)
    if (!next?.canceled) return
    turn.current++
    load(false)
    warn('')
    set(next)
  }
  useEffect(() => {
    if (!opened || code || user || !window.workbench.account) return
    let live = true
    void window.workbench.account('providers').then((r) => {
      if (live) setProviders(r.providers)
    }).catch(() => { if (live) setProviders(undefined) })
    return () => { live = false }
  }, [opened, code, user])
  useEffect(() => {
    if (!opened || !code || loading || error) return
    const timer = setTimeout(() => void call('poll'), 5000)
    return () => clearTimeout(timer)
  }, [opened, code, loading, error])
  // 不在应用启动时查询远端账号，保留离线工作能力。
  if (!window.workbench.account) return null
  return <>
    <button className="account-entry" aria-label={user ? user.name + ' · 账号与积分' : '登录 / 注册'} title={user ? user.name + ' · ' + user.credits + ' 积分' : '登录 / 注册'} onClick={() => { show(true); select(undefined); void call('status') }}>
      <CircleUserRound /><span>{user?.name || '登录 / 注册'}</span><small>{user ? user.credits + ' 积分' : 'Corvix 账号'}</small>
    </button>
    {opened && <Modal title={user ? '账号与积分' : code ? '浏览器授权' : '登录 Corvix'} close={() => show(false)}>
      {!user && !code && <div className="login-intro">
        <strong><img src={logo} alt="" />Corvix 鸦序</strong>
        <h2>项目和画布<br />始终留在你的 Mac 上。</h2>
        <p>登录后可使用官方模型。使用本机工具或自备服务，无需登录。</p>
        <button className="quiet" onClick={() => show(false)}>暂不登录，继续本地使用</button>
      </div>}
      <div className="account-box">
        {site && <small>官网 · {site}</small>}
        {(error || result.error) && <p role="alert">{error || result.error}</p>}
        {user ? <>
          <div className="row"><strong>{user.name}</strong>
            {typeof user.emailVerified === 'boolean' && <small>{user.emailVerified ? '邮箱已验证' : '邮箱未验证'}</small>}
            <span className="end">{user.credits} 积分</span>
            <button className="quiet" disabled={loading} aria-label="刷新账号" onClick={() => void call('status')}><RefreshCw /></button></div>
          <p>登录有效期为 30 天。账户不会同步你的项目、画布、对话或自备模型密钥。</p>
          <h3>官方对话模型</h3>
          {!user.models.length && <p className="muted">暂未开放。你仍可以在“模型与工具”使用自己的服务或本机 CLI。</p>}
          {user.models.map((m) => <div key={m.id} className="row">
            <code>{m.id}</code><span>{m.points} 积分 / 请求</span>
            <button className="end" disabled={loading} onClick={() => select(m)}>{m.upgradeFrom ? '更新旧版授权' : '加入模型列表'}</button>
          </div>)}
          {offer && <section>
            {offer.upgradeFrom && <p>换绑到 {site}/v1，保留服务编号和岗位选择，替换旧密钥。请重新检测并核对外发授权。</p>}
            <p>将为本设备保存 {offer.id} 的专用授权。使用时，消息、技能和读取的文件会经过 Corvix 转发给上游模型。每次请求扣 {offer.points} 积分，一次对话可能请求多次。远程检测最多发送 3 次请求，也会扣分。</p>
            <div className="actions"><button onClick={() => select(undefined)}>取消</button><button className="primary" disabled={loading} onClick={() => void call('install', { ...offer, uid: user.id })}>{offer.upgradeFrom ? '确认更新，不立即调用' : '确认添加，不立即调用'}</button></div>
          </section>}
          {result.installed && <p role="status">已保存。请到“模型与工具”核对服务并按需执行远程检测。</p>}
          <div className="actions">
            <button disabled={loading} onClick={() => void call('logout')}>退出登录</button>
            <button disabled={loading} className="primary end" onClick={() => void call('open', 'account')}>兑换积分与查看流水 <ExternalLink /></button>
          </div>
        </> : code ? <>
          <p>请在官网登录或注册，再输入这台 Mac 的一次性授权码。</p>
          <strong className="pair-code">{code}</strong>
          <small>10 分钟内有效。不要向他人提供授权码。</small>
          <div className="actions"><button onClick={() => void cancel()}>取消</button>
            <button disabled={loading} onClick={() => void call('poll')}>我已授权</button>
            <button disabled={loading} className="primary end" onClick={() => void call('open', 'device')}>打开官网授权 <ExternalLink /></button></div>
        </> : <>
          {result.canceled && <p role="status">已取消浏览器授权，没有登录。可以重新获取授权码，或使用账号密码登录。</p>}
          {result.signedOut && <p role="status">{result.revoked ? '已退出，当前设备的官方模型授权已失效。已添加的服务仍保留在本机设置中。' : '本机已退出，未能确认服务器撤销。请在官网撤销桌面会话。'}</p>}
          {result.legacyLogin && <p role="status">官网已迁移至 corvix.cc。请重新登录或使用浏览器授权。旧版登录凭据不会转发，旧设备可在官网撤销。</p>}
          <LoginForm loading={loading} submit={input => void call('login', input)} />
          <div className="row">
            <small>还没有账号？</small><button className="link" disabled={loading} onClick={() => void call('open', 'register')}>前往官网注册 <ExternalLink /></button>
            <button className="link end" disabled={loading} onClick={() => void call('start')}>浏览器授权登录</button>
          </div>
          <div className="account-providers">{(['google', 'github'] as const).map((p) => (
            <button key={p} disabled={loading || !providers?.[p]} onClick={() => void call('start', p)}>
              {p === 'google' ? 'Google' : 'GitHub'}{providers?.[p] ? ' 登录' : ' · 暂未开放'}
            </button>
          ))}</div>
          <small>登录后可管理积分和官方模型。无需登录即可使用本地画布和项目。</small>
        </>}
      </div>
    </Modal>}
  </>
}
