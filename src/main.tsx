import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertTriangle, Box, GitBranch, Menu, PanelRight, Plus, RefreshCw, ShieldCheck } from 'lucide-react'
import { Acceptance, Approval, Badge, Inspector, Modal, Review, Run } from './views'
import { items, type Data, type Model, type Command } from './model'
import logo from './logo.svg'
import './tokens.css'
import './style.css'

declare const __CORVIX_VERSION__: string

function App() {
  const [data, update] = useState<Data>()
  const [lost, disconnect] = useState(false)
  const [error, warn] = useState('')
  const [drawer, toggle] = useState(false)
  const [side, show] = useState(true)
  const [tab, go] = useState(0)
  const [creating, create] = useState(false)
  const latest = useRef({ serial: 0, epoch: 0, request: '' })
  const t = data?.tasks.find((r) => r.id === data.selected)
  useEffect(() => {
    const unbind = window.workbench.subscribe((msg) => {
      if (msg.lost) {
        disconnect(true)
        return
      }
      const d = msg.data
      if (!d || d.serial <= latest.current.serial) return
      if (latest.current.epoch !== d.epoch || !msg.id) warn('')
      latest.current.serial = d.serial
      latest.current.epoch = d.epoch
      update(d)
      if (msg.error && msg.id === latest.current.request) warn(msg.error)
    })
    window.workbench.command({ type: 'read', protocol: 1, id: crypto.randomUUID() })
    return unbind
  }, [])
  const send: Command = (type, extra = {}) => {
    warn('')
    const id = crypto.randomUUID()
    latest.current.request = id
    const req = {
      id,
      type,
      protocol: 1,
      task: t?.id,
      rev: t?.rev,
      epoch: data?.epoch,
      version: t?.versions.length,
      op: t?.op?.id || t?.preview?.id,
      generation: t?.op?.generation,
      ...extra,
    }
    window.workbench.command(req)
  }
  if (!data)
    return (
      <div className="empty">
        <img src={logo} />
        {lost ? '调度失联，已禁止操作。请检查本机日志并重开。' : '正在核对本机工作树…'}
      </div>
    )
  const history = !!data.history
  const failure = lost ? '调度失联 · 当前仅显示已保存状态，请退出并重开核实。' : data.outage
  const open = () => {
    toggle(false)
    create(true)
  }
  const select = (task: string, h = 0) => {
    toggle(false)
    if (task !== t?.id) go(0)
    send('select', { task, history: h })
  }
  const n = data.history || t?.versions.length || 0
  const v = t?.versions[n - 1]
  const state = history ? '历史只读' : failure ? '失联 · 只读' : t?.state || ''
  const unverified = !history && !!(failure || t?.scanError)
  const uncertain = !!(failure || t?.issue || t?.op?.observation)
  const results = !history && uncertain ? items.map((item) => ({ item, status: '待核实' })) : t?.results || []
  const m: Model | undefined =
    t && v
      ? {
          t,
          v,
          n,
          history,
          unverified,
          failure,
          send,
          locked: history || t.locked || !!failure,
          results,
          state,
        }
      : undefined
  const banner = history
    ? `历史版本 v1.${n} 只读 · 仅回看当时差异与证据`
    : t?.op && /核实|失联|停止/.test(state)
      ? state + ' · 保留占用，进程组退出并核对工作树后才可继续。'
      : t?.issue || (/过期/.test(state) ? '当前版本已变化，旧证据仅保留在历史中。' : '')
  return (
    <div className="shell">
      {drawer && <button className="shade" aria-label="关闭任务导航" onClick={() => toggle(false)} />}
      <aside className={'sidebar ' + (drawer ? 'opened' : '')}>
        <div className="brand">
          <img src={logo} />
          CORVIX<span>鸦序</span>
        </div>
        {!history && (
          <button className="primary" disabled={!!failure} onClick={open}>
            <Plus />
            新建任务
          </button>
        )}
        <div className="project">
          <Box />
          本机隔离样例
        </div>
        <div className="row muted">
          任务 <span className="end">{data.tasks.length}</span>
        </div>
        <div className="tasks">
          {data.tasks.map((r) => (
            <button
              className={'task ' + (r === t ? 'chosen' : '')}
              key={r.id}
              disabled={lost}
              onClick={() => select(r.id)}
            >
              <strong>{r.title}</strong>
              <div className="row">
                <Badge text={r === t ? state : failure ? '失联 · 只读' : r.state} />
                <code className="end">{r.id.slice(0, 5)}</code>
              </div>
            </button>
          ))}
        </div>
        <footer>
          <ShieldCheck />
          离线工作台 <code className="end">{__CORVIX_VERSION__}</code>
        </footer>
      </aside>
      <main>
        <header>
          <button className="mobile" aria-label="任务导航" onClick={() => toggle(!drawer)}>
            <Menu />
          </button>
          <h1>{t?.title || '本机工作台'}</h1>
          {t && (
            <>
              <select
                aria-label="切换版本"
                disabled={lost}
                value={data.history}
                onChange={(e) => select(t.id, Number(e.target.value))}
              >
                <option value={0}>
                  {t.scanError || failure ? '当前待核实' : '当前 v1.' + t.versions.length}
                </option>
                {t.versions.map(
                  (_, i) =>
                    (i < t.versions.length - 1 || t.scanError || failure || t.hasLegacy) && (
                      <option value={i + 1} key={i}>
                        历史 v1.{i + 1}
                      </option>
                    ),
                )}
              </select>
              <Badge text={state} />
            </>
          )}
          <span className="end repo">
            <GitBranch />
            {unverified ? 'Git 待核实' : v && v.ref + ' @ ' + v.head.slice(0, 7)}
          </span>
          <span className="source">本地模拟执行器</span>
        </header>
        {t && (
          <nav>
            {['执行', '变更与复核', '验收'].map((label, i) => (
              <button key={label} className={tab === i ? 'active' : ''} onClick={() => go(i)}>
                {label}
                {i === 1 && <span className="count">{unverified ? '待核实' : v?.diff.length}</span>}
              </button>
            ))}
            <div className="end row">
              {!history && !t.op && (
                <button aria-label="重新读取工作树" disabled={!!failure} onClick={() => send('refresh')}>
                  <RefreshCw />
                  刷新
                </button>
              )}
              <button onClick={() => show(!side)}>
                <PanelRight />
                {side ? '收起' : '展开'}条件
              </button>
            </div>
          </nav>
        )}
        {(failure || error || banner) && (
          <div role="alert">
            <AlertTriangle />
            {failure || error || banner}
            {error && !failure && (
              <button className="end" onClick={() => warn('')}>
                关闭
              </button>
            )}
          </div>
        )}
        {!m ? (
          <div className="empty">
            <img src={logo} />
            <h2>创建第一个订单任务</h2>
            <p>生成独立的 Git 样例与三笔虚构订单，仅保存在本机。</p>
            <button className="primary" disabled={!!failure} onClick={open}>
              <Plus />
              新建隔离任务
            </button>
          </div>
        ) : (
          <div className={'workspace ' + (side ? '' : 'single')}>
            <div className="center" key={[t?.id, n, tab, history, unverified].join('-')}>
              {tab === 0 ? <Run m={m} /> : tab === 1 ? <Review m={m} /> : <Acceptance m={m} />}
            </div>
            {side && <Inspector m={m} go={go} />}
            {m.t.preview && !m.locked && <Approval m={m} />}
          </div>
        )}
      </main>
      {creating && (
        <Modal title="新建本机任务" close={() => create(false)}>
          <p>每个任务创建独立的 Git 样例。仅在明确批准后运行，不接入真实项目。</p>
          <div className="actions">
            {['refund', 'order'].map((item, i) => (
              <button
                key={item}
                className={i ? 'primary' : ''}
                onClick={() => {
                  send('new', { item })
                  go(0)
                  create(false)
                }}
              >
                {i ? '新建订单任务' : '新建退款任务（只读）'}
              </button>
            ))}
          </div>
        </Modal>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
