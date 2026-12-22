import { useState, useEffect, useRef, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertTriangle, Menu, MessageSquare, PanelRight, Plus, RefreshCw } from 'lucide-react'
import { tone } from './views'
import { ChangesPane, NewTask, RepoAcceptance, RepoApproval, RepoTask, ReviewsPane, staleBanner } from './repo'
import { ChatGoal, ChatTab, mentionFile, NewChat, PlanPanel } from './chat'
import { Files } from './files'
import { Overview } from './overview'
import { SettingsPage } from './settings'
import { mark, Sidebar } from './sidebar'
import { type Data, type Live, type Model, type Command } from './model'
import logo from './logo.svg'
import logoInk from './logo-ink.svg'
import './tokens.css'
import './themes.css'
import './style.css'
import './workbench.css'

type Pane = 'info' | 'files' | 'changes' | 'reviews' | 'accept'
// 窄窗口里右栏默认收起，需要时盖在对话上面。
const NARROW = 940
// 首次绘制前就用上次选的主题，不先闪一下别的颜色。
if (window.workbench?.theme) document.documentElement.dataset.theme = window.workbench.theme

// Alpha 起，主流程只显示真实仓库任务。订单样例任务仍由调度器支持，只用于测试和演示，不在这里展示。
function App() {
  const [data, update] = useState<Data>()
  const [lost, disconnect] = useState(false)
  const [error, warn] = useState('')
  const [drawer, toggle] = useState(false)
  const [side, show] = useState(window.innerWidth > NARROW)
  const [pane, setPane] = useState<Pane>('info')
  const [creating, create] = useState<'' | 'task' | 'chat'>('')
  // 从某个项目的分组里点“新对话”时，先填好它的路径
  const [from, setFrom] = useState('')
  const [configuring, configure] = useState(false)
  const [live, setLive] = useState<Live>()
  const [mentioned, bump] = useState(0)
  const latest = useRef({ serial: 0, epoch: 0, request: '' })
  const tasks = data?.tasks.filter((r) => r.type === 'repo') ?? []
  const t = tasks.find((r) => r.id === data?.selected)
  // 换了任务（包括刚建好的新任务）就回到“概况”。
  useEffect(() => setPane('info'), [t?.id])
  const theme = data?.settings?.theme ?? 'blade'
  useEffect(() => {
    if (data) document.documentElement.dataset.theme = theme
  }, [theme, !data])
  // 0 回到对话，1 变更，2 验收，3 复核。对话一直在中间，所以回到对话只需在窄窗口里收起右栏。
  const go = (i: number) => {
    if (!i) return void (window.innerWidth <= NARROW && show(false))
    setPane(i === 1 ? 'changes' : i === 2 ? 'accept' : 'reviews')
    show(true)
  }
  useEffect(() => {
    const unbind = window.workbench.subscribe((msg) => {
      if (msg.lost) {
        disconnect(true)
        return
      }
      if (msg.live) return setLive(msg.live)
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
    const id = typeof extra.id === 'string' ? extra.id : crypto.randomUUID()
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
        <img src={theme === 'ink' ? logoInk : logo} />
        {lost ? '调度失联，已禁止操作。请检查本机日志并重开。' : '正在读取本机任务…'}
      </div>
    )
  const history = !!data.history && !!t
  const failure = lost ? '调度失联 · 当前仅显示已保存状态，请退出并重开核实。' : data.outage
  const open = (kind: 'task' | 'chat', path = '') => {
    toggle(false)
    setFrom(path)
    create(kind)
  }
  const chat = t?.mode === 'chat'
  const select = (task: string, h = 0) => {
    toggle(false)
    send('select', { task, history: h })
  }
  const n = (history ? data.history : 0) || t?.versions.length || 0
  const v = t?.versions[n - 1]
  const state = history ? '历史只读' : failure ? '失联 · 只读' : t?.state || ''
  const unverified = !history && !!(failure || t?.scanError)
  const uncertain = !!(failure || t?.issue || t?.op?.observation)
  const ids = t?.conditions?.map((c) => c.id) ?? []
  // 设置里的执行者与复核者，用于界面文字。
  // 项目对话可以自己选模型，没选才跟着设置。
  const ex = (chat && t?.chat?.executor) || data.settings?.executor
  const executor = ex?.kind === 'invalid' ? '执行者待重选' : ex?.kind === 'api' ? '内置智能体' : ex?.tool === 'claude' ? 'Claude Code' : 'Codex'
  const rv = data.settings?.reviewer
  const reviewerName = !rv ? '未设置' : rv.kind === 'invalid' ? '待重选' : rv.kind === 'cli' && 'tool' in rv ? (rv.tool === 'claude' ? 'Claude Code' : 'Codex') + ' 只读' : 'model' in rv ? rv.model : '模型服务'
  const results = !history && uncertain ? ids.map((item) => ({ item, status: '待核实' })) : t?.results || []
  const m: Model | undefined =
    t && v
      ? { t, v, n, history, unverified, failure, send, locked: history || t.locked || !!failure, results, state, executor }
      : undefined
  const banner = history
    ? `历史版本 v1.${n} 只读 · 仅回看当时的差异与记录`
    : t?.op && /核实|失联|停止|未知/.test(state)
      ? state + ' · 保留占用，确认进程组已退出并核对工作树后才可继续。'
      : t?.issue || staleBanner(t, history) || (/过期/.test(state) ? '当前版本已变化，旧证据仅保留在历史中。' : '')
  const reviewCount = (v?.diff.length ?? 0) + (v?.untracked?.length ?? 0)
  const passed = results.filter((r) => r.status === '通过').length
  const now = t ? (history ? { text: state, tone: 'yellow' } : mark(t, state)) : null
  // 标题栏地方够，写完整状态；左栏里只写前半截。
  const label = t?.op?.pending ? now?.text : state
  const panes: [Pane, string, ReactNode?][] = t?.repo.plain
    ? [['info', '概况'], ['files', '文件']]
    : [['info', '概况'], ...(chat ? ([['files', '文件']] as [Pane, string][]) : []), ['changes', '变更', unverified ? '待核实' : reviewCount || ''], ['reviews', '复核', t?.reviews?.length || ''], ['accept', '验收', results.length ? passed + '/' + results.length : '']]
  const at = panes.some(([k]) => k === pane) ? pane : 'info'
  return (
    <div className={'shell ' + (t && side ? (['changes', 'reviews', 'accept'].includes(at) ? 'wide' : 'aside') : '')}>
      {drawer && <button className="shade" aria-label="关闭任务导航" onClick={() => toggle(false)} />}
      <Sidebar tasks={tasks} chosen={t} state={state} lost={lost} failure={failure} theme={theme} opened={drawer} select={(id) => select(id)} open={open} configure={() => configure(true)} send={send} />
      <main>
        <header>
          <button className="mobile" aria-label="任务导航" onClick={() => toggle(!drawer)}>
            <Menu />
          </button>
          <h1 title={t?.title}>{t?.title || 'Corvix 鸦序'}</h1>
          {t && (
            <>
              <span className="small project">{t.repo.source?.split('/').pop()}</span>
              <select
                aria-label="切换版本"
                disabled={lost}
                value={data.history}
                onChange={(e) => select(t.id, Number(e.target.value))}
              >
                <option value={0}>{t.scanError || failure ? '当前待核实' : '当前 v1.' + t.versions.length}</option>
                {t.versions.map(
                  (_, i) =>
                    (i < t.versions.length - 1 || t.scanError || failure) && (
                      <option value={i + 1} key={i}>
                        历史 v1.{i + 1}
                      </option>
                    ),
                )}
              </select>
              <span className={'end mark ' + (now?.tone || (label && tone(label) !== 'neutral' ? tone(label) : ''))}>{label}</span>
              {!history && !t.op && (
                <button className="quiet" aria-label="重新读取工作树" title="重新读取工作树" disabled={!!failure} onClick={() => send('refresh')}>
                  <RefreshCw />
                </button>
              )}
              <button className="quiet" aria-label={side ? '收起右栏' : '展开右栏'} title={side ? '收起右栏' : '展开右栏'} aria-pressed={side} onClick={() => show(!side)}>
                <PanelRight />
              </button>
            </>
          )}
        </header>
        {/* 持续状态（失联、过期复核、状态未知等）不可关闭；操作报错单独一条，可以关闭，不会顶掉持续提示。 */}
        {(failure || banner) && (
          <div role="alert">
            <AlertTriangle />
            {failure || banner}
          </div>
        )}
        {error && !failure && (
          <div role="alert">
            <AlertTriangle />
            {error}
            <button className="end" onClick={() => warn('')}>
              关闭
            </button>
          </div>
        )}
        {!m ? (
          <div className="empty">
            <img src={theme === 'ink' ? logoInk : logo} />
            <h2>打开一个本地项目，开始工作</h2>
            <p>
              Corvix 会在仓库里建一个独立的工作树给执行者实施，你的工作区保持原样。改完先交给另一个模型复核，再由你逐条验收。
            </p>
            <div className="row">
              <button className="primary" disabled={!!failure} onClick={() => open('chat')}>
                <MessageSquare />
                项目对话
              </button>
              <button disabled={!!failure} onClick={() => open('task')}>
                <Plus />
                新建任务
              </button>
            </div>
            <p>较大或还没想清楚的任务用“项目对话”，目标和验收条件已经清楚的小任务用“新建任务”。</p>
          </div>
        ) : (
          <>
            {chat ? (
              // 对话页不随版本变化重建，否则每写入一次补丁就会丢掉滚动位置。
              <div className="center chat" key={t?.id}>
                <ChatTab m={m} data={data} live={live} error={error} mentioned={mentioned} configure={() => configure(true)} />
              </div>
            ) : (
              <div className="center" key={[t?.id, n, history, unverified].join('-')}>
                <RepoTask m={m} />
              </div>
            )}
            {m.t.preview && !m.locked && <RepoApproval m={m} />}
          </>
        )}
      </main>
      {m && side && (
        <aside className="panel" aria-label="右栏">
          <nav>
            {panes.map(([k, name, count]) => (
              <button key={k} className={at === k ? 'active' : ''} aria-current={at === k || undefined} onClick={() => setPane(k)}>
                {name}
                {count !== undefined && count !== '' && <span className="small">{count}</span>}
              </button>
            ))}
            <button className="quiet close" aria-label="收起右栏" onClick={() => show(false)}>
              <PanelRight />
            </button>
          </nav>
          <div className="pane" key={[t?.id, at === 'info' || at === 'files' ? '' : [n, history, unverified].join('-'), at].join(' ')}>
            {at === 'info' && (
              <Overview
                m={m}
                data={data}
                reviewer={reviewerName}
                go={go}
                plan={chat && !t?.repo.plain && <PlanPanel m={m} data={data} go={go} />}
                goal={chat && !t?.repo.plain && <ChatGoal m={m} />}
              />
            )}
            {at === 'files' && (
              <Files
                m={m}
                masks={data.masks}
                go={go}
                mention={(path) => {
                  mentionFile(m.t.id, path)
                  go(0)
                  bump((n) => n + 1)
                }}
              />
            )}
            {at === 'changes' && <ChangesPane m={m} go={go} />}
            {at === 'reviews' && <ReviewsPane m={m} go={go} />}
            {at === 'accept' && <RepoAcceptance m={m} go={go} />}
          </div>
        </aside>
      )}
      {creating === 'task' && <NewTask data={data} send={send} close={() => create('')} />}
      {creating === 'chat' && <NewChat data={data} from={from} send={send} close={() => create('')} />}
      {configuring && <SettingsPage data={data} send={send} error={error} close={() => configure(false)} />}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
