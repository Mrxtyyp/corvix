import { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertTriangle, Bot, FolderGit2, Menu, MessageSquare, PanelRight, Plus, RefreshCw, Settings as Gear, ShieldCheck } from 'lucide-react'
import { Badge } from './views'
import { NewTask, RepoApproval, RepoInspector, RepoTask, staleBanner } from './repo'
import { ChatGoal, ChatTab, mentionFile, NewChat, PlanPanel } from './chat'
import { Files } from './files'
import { SettingsPage } from './settings'
import { type Data, type Live, type Model, type Command } from './model'
import logo from './logo.svg'
import './tokens.css'
import './style.css'

declare const __CORVIX_VERSION__: string

// Alpha 起，主流程只显示真实仓库任务。订单样例任务仍由调度器支持，只用于测试和演示，不在这里展示。
function App() {
  const [data, update] = useState<Data>()
  const [lost, disconnect] = useState(false)
  const [error, warn] = useState('')
  const [drawer, toggle] = useState(false)
  const [side, show] = useState(true)
  const [tab, go] = useState(0)
  const [creating, create] = useState<'' | 'task' | 'chat'>('')
  const [configuring, configure] = useState(false)
  const [live, setLive] = useState<Live>()
  const [mentioned, bump] = useState(0)
  const latest = useRef({ serial: 0, epoch: 0, request: '' })
  const tasks = data?.tasks.filter((r) => r.type === 'repo') ?? []
  const t = tasks.find((r) => r.id === data?.selected)
  // 换了任务（包括刚建好的新任务）就回到“执行”页。
  useEffect(() => go(0), [t?.id])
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
        <img src={logo} />
        {lost ? '调度失联，已禁止操作。请检查本机日志并重开。' : '正在读取本机任务…'}
      </div>
    )
  const history = !!data.history && !!t
  const failure = lost ? '调度失联 · 当前仅显示已保存状态，请退出并重开核实。' : data.outage
  const open = (kind: 'task' | 'chat') => {
    toggle(false)
    create(kind)
  }
  const chat = t?.mode === 'chat'
  const select = (task: string, h = 0) => {
    toggle(false)
    if (task !== t?.id) go(0)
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
  const reviewerName = !rv ? '未设置' : rv.kind === 'invalid' ? '待重选' : rv.kind === 'cli' && 'tool' in rv ? (rv.tool === 'claude' ? 'Claude Code' : 'Codex') + ' 只读' : '模型服务'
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
  return (
    <div className="shell">
      {drawer && <button className="shade" aria-label="关闭任务导航" onClick={() => toggle(false)} />}
      <aside className={'sidebar ' + (drawer ? 'opened' : '')}>
        <div className="brand">
          <img src={logo} />
          CORVIX<span>鸦序</span>
        </div>
        <div className="entry">
          <button className="primary" disabled={!!failure} title="打开项目，用多轮对话完成较大的任务" onClick={() => open('chat')}>
            <MessageSquare />
            项目对话
          </button>
          <button disabled={!!failure} title="目标和验收条件已经清楚的小任务" onClick={() => open('task')}>
            <Plus />
            新建任务
          </button>
        </div>
        <div className="row muted">
          对话与任务 <span className="end">{tasks.length}</span>
        </div>
        <div className="tasks">
          {tasks.map((r) => (
            <button
              className={'task ' + (r === t ? 'chosen' : '')}
              key={r.id}
              disabled={lost}
              onClick={() => select(r.id)}
            >
              <strong>{r.title}</strong>
              <div className="row small muted">
                {r.mode === 'chat' ? <MessageSquare /> : <FolderGit2 />}
                {r.repo.source?.split('/').pop()}
              </div>
              <div className="row">
                <Badge text={r === t ? state : failure ? '失联 · 只读' : r.state} />
                <code className="end">{r.repo.plain ? '只对话' : r.repo.branch}</code>
              </div>
            </button>
          ))}
        </div>
        <button className="quiet" onClick={() => configure(true)}>
          <Gear />
          设置
        </button>
        <footer>
          <ShieldCheck />
          本机工作台 Alpha <code className="end">{__CORVIX_VERSION__}</code>
        </footer>
      </aside>
      <main>
        <header>
          <button className="mobile" aria-label="任务导航" onClick={() => toggle(!drawer)}>
            <Menu />
          </button>
          <h1>{t?.title || 'Corvix 鸦序'}</h1>
          {t && (
            <>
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
              <Badge text={state} />
            </>
          )}
          {t && (
            <span className="end repo">
              <FolderGit2 />
              {t.repo.plain ? '普通文件夹 · 只对话' : unverified ? 'Git 待核实' : v && (v.ref || '分离 HEAD') + ' @ ' + v.head.slice(0, 7)}
            </span>
          )}
          <span className={'source' + (t ? '' : ' end')}>
            <Bot />
            {executor} 实施 · {reviewerName} 复核
          </span>
        </header>
        {t && (
          <nav>
            {(t.repo.plain ? ['对话'] : [chat ? '对话' : '执行', '变更与复核', '验收']).map((label, i) => (
              <button key={label} className={tab === i ? 'active' : ''} onClick={() => go(i)}>
                {label}
                {i === 1 && <span className="count">{unverified ? '待核实' : reviewCount}</span>}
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
                {side ? '收起' : '展开'}检视栏
              </button>
            </div>
          </nav>
        )}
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
            <img src={logo} />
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
          <div className={'workspace ' + (side ? '' : 'single')}>
            {chat && tab === 0 ? (
              // 对话页不随版本变化重建，否则每写入一次补丁就会丢掉滚动位置。
              <div className="center chat" key={t?.id}>
                <ChatTab m={m} data={data} live={live} error={error} mentioned={mentioned} configure={() => configure(true)} />
              </div>
            ) : (
              <div className="center" key={[t?.id, n, tab, history, unverified].join('-')}>
                <RepoTask m={m} tab={tab} go={go} />
              </div>
            )}
            {side && (
              <RepoInspector
                m={m}
                go={go}
                data={data}
                top={chat && !t?.repo.plain && <PlanPanel m={m} data={data} go={go} key={t?.id} />}
                files={
                  chat && (
                    <Files
                      key={t?.id}
                      m={m}
                      masks={data.masks}
                      go={go}
                      mention={(path) => {
                        mentionFile(m.t.id, path)
                        go(0)
                        bump((n) => n + 1)
                      }}
                    />
                  )
                }
              >
                {chat && !t?.repo.plain && <ChatGoal m={m} key={t?.id} />}
              </RepoInspector>
            )}
            {m.t.preview && !m.locked && <RepoApproval m={m} />}
          </div>
        )}
      </main>
      {creating === 'task' && <NewTask data={data} send={send} close={() => create('')} />}
      {creating === 'chat' && <NewChat data={data} send={send} close={() => create('')} />}
      {configuring && <SettingsPage data={data} send={send} error={error} close={() => configure(false)} />}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
