import { useState, useEffect, useMemo, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertTriangle, ArrowLeft, Menu, MessageSquare, PanelRight, Plus, RefreshCw } from 'lucide-react'
import { Modal, tone } from './views'
import { ChangesPane, NewTask, RepoAcceptance, RepoApproval, RepoTask, ReviewsPane, staleBanner, taskForDisplay } from './repo'
import { ChatGoal, ChatTab, mentionFile, NewChat, PlanPanel, type ReadingPosition } from './chat'
import { liveReplies } from './chat-live'
import { Files } from './files'
import { Overview } from './overview'
import { Boundary } from './boundary'
import { commandHeader } from './command'
import { paneList, type Pane } from './panes'
import { cliProblem } from './model-picker'
import { TerminalButton, TerminalDialog } from './interactive'
import { useUpdates } from './updates'
import { SettingsPage } from './settings'
import { PlanAdvice, type PlanDraft } from './plan-advice'
import { TaskCenter, TeamNotice, type CenterLaunch } from './task-center'
import { inboxTarget, matchesInbox, taskQueue, type InboxTarget } from './task-queue'
import { HandoffButton, HandoffCenter } from './handoff'
import { AgentCenter } from './agent-center'
import { mark, Sidebar, type Destination, type Page, type Launch } from './sidebar'
import { Assistant, DeliveryLibrary, InboxPanel, Palette, TitleBar, Tools, UsagePanel, type Inspector } from './desk'
import { Avatar } from './avatar'
import { settleDraft } from './chat-drafts'
import { applyPendingPick, pickSkill, SkillsPage, useLibrary, type PendingPick, type Pick } from './skills'
import { CanvasPage, useBoards } from './canvas'
import { flushAll } from './canvas-save'
import { activeApproval, modelsOf, type Task, type Data, type Live, type Model, type Command } from './model'
import logo from '../docs/assets/corvix-logo-origami-light.svg'
import './tokens.css'
import './themes.css'
import './style.css'
import './workbench.css'
import './canvas.css'
import './agent-center.css'
import './task-center.css'
import './parallel.css'
import './handoff.css'
import './desk.css'
import './consult.css'
import './delivery.css'
import './terminal-agents.css'

// 窄窗口里右栏默认收起，需要时盖在对话上面。
const NARROW = 940

// Alpha 起，主流程只显示真实仓库任务。订单样例任务仍由调度器支持，只用于测试和演示，不在这里展示。
function App() {
  const [data, update] = useState<Data>()
  const [lost, disconnect] = useState(false)
  // 保持失联前的交接面板，迟到的投影不能在用户复制备注前卸载它。
  const [lastHandoff, keepHandoff] = useState<Data['handoff']>()
  useEffect(() => {
    if (!lost) keepHandoff(data?.handoff)
  }, [lost, data?.handoff])
  const handoff = lost ? lastHandoff : data?.handoff
  const [error, warn] = useState('')
  const [drawer, toggle] = useState(false)
  const [side, show] = useState(false)
  const [collapsed, foldList] = useState(false)
  const [inspector, inspect] = useState<Inspector>()
  const [searching, search] = useState(false)
  const picking = useRef<{ id: string; task: string; history: number; dest: Page; target?: InboxTarget; returning?: boolean } | null>(null)
  const positions = useRef(new Map<string, ReadingPosition>())
  const [origin, remember] = useState<{ task: string; history: number; page: Page }>()
  const [landing, land] = useState('')
  const [inboxTask, focusInbox] = useState('')
  const [switching, switchTask] = useState(false)
  const [launch, prepare] = useState<CenterLaunch>()
  const [goal, describe] = useState('')
  const planPage = useRef<Page>('')
  const [verification, verifyAdvice] = useState<string>()
  const plans = useRef(new Map<string, PlanDraft>())
  const [workPane, inspectFile] = useState<Pane>('changes')
  const [narrow, resize] = useState(window.innerWidth <= NARROW)
  useEffect(() => {
    const media = window.matchMedia(`(max-width: ${NARROW}px)`)
    const sync = () => { resize(media.matches); toggle(false) }
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
  const [pane, setPane] = useState<Pane>('info')
  const [creating, create] = useState<'' | 'task' | 'chat'>('')
  const [creation, setCreation] = useState<'' | 'pending' | 'unknown'>('')
  const creatingProject = useRef<{ id: string; previous: Set<string>; chat: boolean } | null>(null)
  // 从某个项目的分组里点“新对话”时，先填好它的路径
  const [from, setFrom] = useState('')
  const [configuring, configure] = useState<{ tab: 'profiles' | 'cli' | 'about'; mediaFirst?: boolean; chat?: string; epoch?: number; cliId?: string }>()
  const updates = useUpdates(() => {
    // 不替换正在填写的弹窗，避免丢失未提交内容。
    if (!document.querySelector('dialog[open]')) configure({ tab: 'about' })
  })
  const hasUpdate = updates?.phase === 'ready' || updates?.phase === 'available'
  const [live, setLive] = useState<Live>()
  const [mentioned, bump] = useState(0)
  // Skills 页面：开没开，选中了哪个；carry 是要带进下一个新对话的技能
  const [page, turn] = useState<Page>('')
  // 只有从模板去补岗才提供返回入口。离开成员页即消费，其他入口总是新建。
  const [resumePlan, suspendPlan] = useState<{ launch: Launch; developer?: true | Task }>()
  useEffect(() => { if (page !== 'agents') suspendPlan(undefined) }, [page])
  const [teamId, chooseTeam] = useState('')
  const [agentId, chooseAgent] = useState('')
  const skilling = page === 'skills'
  const showSkills = (on: boolean) => turn(on ? 'skills' : '')
  const standard = page === '' || page === 'sessions' || page === 'workspace'
  const workspace = page === 'workspace'
  const hasList = standard || page === 'home'
  const [skill, chooseSkill] = useState('')
  const [carry, setCarry] = useState<PendingPick>()
  const library = useLibrary(data?.selected ?? null, !!data && !lost)
  const boards = useBoards(!!data)
  useEffect(() => window.workbench.onCanvasFlush?.(flushAll), [])
  const latest = useRef({ serial: 0, epoch: 0, request: '' })
  // 只消费本次创建命令的成功回执，其他任务的切换和刷新不能接走技能。
  const creatingWith = useRef<{ id: string; pick: PendingPick } | null>(null)
  const tasks = useMemo(() => data?.tasks.filter(r => r.type === 'repo').map(taskForDisplay) ?? [], [data?.tasks])
  const t = tasks.find((r) => r.id === data?.selected)
  const queue = useMemo(() => taskQueue(data ?? { tasks: [] }), [data?.tasks, data?.teams])
  const draftBind = data?.chatTarget?.ok ? data.chatTarget.bind : ''
  // 换了任务（包括刚建好的新任务）就回到“概况”。
  useEffect(() => setPane('info'), [t?.id])
  // 0 回到对话，1 变更，2 验收，3 复核。对话一直在中间，所以回到对话只需在窄窗口里收起右栏。
  const go = (i: number) => {
    if (!i) {
      if (workspace) turn('sessions')
      if (workspace || window.innerWidth <= NARROW) show(false)
      return
    }
    inspect(undefined)
    const next = i === 1 ? 'changes' : i === 2 ? 'accept' : 'reviews'
    if (workspace) return inspectFile(next)
    setPane(next)
    show(true)
  }
  useEffect(() => {
    const stream = liveReplies(setLive)
    const unbind = window.workbench.subscribe((msg) => {
      if (msg.lost) {
        stream.update()
        creatingWith.current = null
        creatingProject.current = null
        setCreation((state) => state === 'pending' ? 'unknown' : state)
        picking.current = null
        switchTask(false)
        disconnect(true)
        return
      }
      if (msg.live) return stream.receive(msg.live)
      const d = msg.data
      const pending = creatingWith.current
      const request = creatingProject.current
      const reply = request?.id === msg.id ? request : null
      const current = d && d.serial > latest.current.serial && !d.outage
      const pick = picking.current
      // 等选择命令自己的新投影，不能把旧任务的输入框和批准按钮当成目标任务。
      const picked = pick && (pick.id === msg.id || d?.outage)
      const matches = picked && current && !msg.error && d.selected === pick.task &&
        (d.history ?? 0) === pick.history && d.tasks.some(t => t.id === pick.task && t.type === 'repo') &&
        (!pick.target || matchesInbox(d, pick.target))
      if (picked) {
        picking.current = null
        switchTask(false)
        if (matches) {
          if (pick.target) {
            chooseTeam(pick.target.id)
            land(pick.id)
            focusInbox(pick.target.reply ? pick.target.id : '')
          }
          if (pick.returning) remember(undefined)
          turn(pick.dest)
        } else {
          turn('home')
          warn(msg.error || (pick.target ? '待办状态或版本已变化，请从收件箱重新核对。' : '未确认切换结果，请重新选择任务。'))
        }
      }
      // 刷新、切换任务或迟到的回执都不能收走草稿。结果不明时只允许复制和关闭。
      const created = reply && current && !msg.error && d.selected && !reply.previous.has(d.selected) &&
        d.tasks.some((task) => task.id === d.selected && task.type === 'repo' && !task.team &&
          (reply.chat ? task.mode === 'chat' && d.chat?.task === task.id : !task.mode))
      if (reply || (request && d?.outage)) {
        creatingProject.current = null
        creatingWith.current = null
        setCreation(created || (current && msg.error) ? '' : 'unknown')
        if (created) {
          create('')
          inspect(undefined)
          show(false)
          turn('')
          setCarry(undefined)
        }
      }
      if (!d || d.serial <= latest.current.serial) return
      if (msg.id) settleDraft(d, msg.id, msg.error)
      if ((!picked || matches) && (latest.current.epoch !== d.epoch || !msg.id)) warn('')
      latest.current.serial = d.serial
      latest.current.epoch = d.epoch
      stream.update(d)
      update(d)
      if (created && pending && pending.id === msg.id && d.selected) {
        if (!applyPendingPick(d.selected, pending.pick, d.chatTarget?.ok ? d.chatTarget.bind : '')) warn('对话接收方已变化或尚未确定，请重新选用技能')
        else bump((n) => n + 1)
      }
      if (msg.error && (reply || msg.id === latest.current.request)) warn(msg.error)
    })
    window.workbench.command({ type: 'read', protocol: 1, id: crypto.randomUUID() })
    return unbind
  }, [])
  const send: Command = (type, extra = {}) => {
    if (type === 'new' && (creatingProject.current || lost || data?.outage || data?.history)) return
    warn('')
    const id = typeof extra.id === 'string' ? extra.id : crypto.randomUUID()
    latest.current.request = id
    const req = {
      ...commandHeader(t, data?.epoch, id, type),
      ...extra,
    }
    // 主进程会直接忽略超过上限的普通命令。按实际序列化的消息判断，保留输入供修改。
    if ((type === 'new' || type === 'open-repo') && JSON.stringify(req).length > 8192) {
      return warn(type === 'new' ? '创建内容太长，请缩短目标、验收条件或路径后重试。' : '项目路径太长，请缩短后重新打开。')
    }
    if (type === 'new') {
      const chat = extra.item === 'chat'
      creatingProject.current = { id, previous: new Set(data?.tasks.map((task) => task.id)), chat }
      if (chat && carry) creatingWith.current = { id, pick: carry }
      setCreation('pending')
    }
    window.workbench.command(req)
  }
  // 退出任务中心后不再随其他页面传递工作树的临时清单。
  useEffect(() => {
    if (page !== 'teams' && data?.parallel && !lost) send('parallel', { action: 'close' })
  }, [page, !!data?.parallel, lost])
  if (!data)
    return (
      <div className="empty">
        <img src={logo} />
        {lost ? '调度失联，已禁止操作。请检查本机日志并重开。' : '正在读取本机任务…'}
      </div>
    )
  const history = !!data.history && !!t
  const failure = lost ? '调度失联 · 当前仅显示已保存状态，请退出并重开核实。' : data.outage
  const open = (kind: 'task' | 'chat', path = '') => {
    toggle(false)
    warn('')
    setCreation('')
    setFrom(path)
    create(kind)
  }
  const pending = creation === 'pending' && !failure
  const project = {
    data, send, pending, blocked: !!failure || !!creation || history,
    notice: creation === 'unknown' ? (failure || '') + ' 创建结果未知，请先复制输入，重开核实后再决定是否重试。'
      : failure ? failure + ' 请在关闭前复制输入。'
      : history ? '历史版本只读。请返回当前版本后再创建。' : error,
    close: pending ? undefined : () => {
      create('')
      setCarry(undefined)
      warn('')
    },
  }
  const chat = t?.mode === 'chat'
  const select = (task: string, h = 0, dest: Page = '', target?: InboxTarget, returning = false) => {
    // 失联后只能返回窗口里已打开的任务，不能再请求切换或重读。
    if (picking.current || (lost && task !== t?.id)) return
    toggle(false)
    inspect(undefined)
    setCarry(undefined)
    if (lost) { turn(''); show(false); return }
    const id = crypto.randomUUID()
    if (!target && !returning && page !== 'teams') remember(undefined)
    picking.current = { id, task, history: h, dest, target, returning }
    switchTask(true)
    send('select', { id, task, history: h })
  }
  const n = (history ? data.history : 0) || t?.versions.length || 0
  const v = t?.versions[n - 1]
  const state = history ? '历史只读' : failure ? '失联 · 只读' : t?.state || ''
  const unverified = !history && !!(failure || t?.scanError)
  const uncertain = !!(failure || t?.issue || t?.op?.observation)
  // 设置里的执行者与复核者，用于界面文字。
  // 项目对话可以自己选模型，没选才跟着设置。
  const ex = (chat && t?.chat?.executor) || data.settings?.executor
  const executor = ex?.kind === 'invalid' ? '执行者待重选' : ex?.kind === 'api' ? '内置智能体' : ex?.tool === 'dsh' ? 'DeepSeek Harness' : ex?.tool === 'agy' ? 'Antigravity' : ex?.tool === 'claude' ? 'Claude Code' : 'Codex'
  const rv = data.settings?.reviewer
  const reviewerName = !rv ? '未设置' : rv.kind === 'invalid' ? '待重选' : rv.kind === 'cli' && 'tool' in rv ? (rv.tool === 'claude' ? 'Claude Code' : 'Codex') + ' 只读' : rv.model || ('profile' in rv && data.settings?.profiles.find((p) => p.id === rv.profile)?.model) || '模型服务'
  const results = !history && uncertain ? (t?.conditions ?? []).map((c) => ({ item: c.id, text: c.text, status: '待核实' })) : t?.results || []
  const m: Model | undefined =
    t && v
      ? { t, v, n, serial: data.serial, epoch: data.epoch, history, unverified, failure, lost, send, locked: history || t.locked || !!failure, results, state, executor }
      : undefined
  const banner = history
    ? `历史版本 v1.${n} 只读 · 仅回看当时的差异与记录`
    : t?.op && /核实|失联|停止|未知/.test(state)
      ? state + ' · 保留占用，确认进程组已退出并核对工作树后才可继续。'
      : t?.issue || staleBanner(t, history) || (/过期/.test(state) ? '当前版本已变化，旧证据仅保留在历史中。' : '')
  const now = t ? (history ? { text: state, tone: 'yellow' } : failure ? { text: state, tone: 'red' } : mark(t, state)) : null
  // 标题栏地方够，写完整状态；左栏里只写前半截。
  const label = activeApproval(t?.op) && !failure ? now?.text : state
  const panes = m ? paneList(m) : []
  const requested = workspace ? workPane : pane
  const at = panes.some(([k]) => k === requested) ? requested : workspace && t?.repo.plain ? 'files' : 'info'
  const toSkills = () => {
    inspect(undefined)
    toggle(false)
    showSkills(true)
    void library.reload()
  }
  const toTeams = (id?: string, backFromChat = false) => {
    // 查看提问人的原对话后，回到之前的答复位置。其他入口仍显示常规详情。
    if (!backFromChat || inboxTask !== id) focusInbox('')
    inspect(undefined)
    toggle(false)
    warn('')
    if (id) chooseTeam(id)
    turn('teams')
  }
  const openInbox = (id?: string) => {
    if (!id) return toTeams()
    const target = inboxTarget(queue, id)
    if (failure || !target || picking.current) return
    if (data.parallel) send('parallel', { action: 'close' })
    if (t && chat && standard && !workspace && !origin) remember({ task: t.id, history: data.history || 0, page })
    show(false)
    select(target.task, 0, target.direct ? 'sessions' : 'teams', target)
  }
  const goBack = () => {
    if (!origin || failure) return
    show(false)
    select(origin.task, origin.history, origin.page, undefined, true)
  }
  const toAgents = (id?: string) => {
    inspect(undefined)
    toggle(false)
    warn('')
    if (id) chooseAgent(id)
    turn('agents')
  }
  const toCanvas = () => {
    inspect(undefined)
    toggle(false)
    turn('canvas')
    void boards.reload()
  }
  // 正开着对话就放进它的输入框，否则先开一个新对话。
  const useSkill = (s: Pick) => {
    if (t?.chat?.agent && !history) {
      toAgents(t.chat.agent.id)
      warn('岗位对话使用独立技能，请在智能体中编辑绑定。')
      return
    }
    if (t && chat && !history) {
      pickSkill(t.id, s, draftBind)
      bump((n) => n + 1)
      return showSkills(false)
    }
    setCarry({ skill: s, bind: draftBind })
    open('chat')
  }
  const visit = (dest: Destination, id?: string) => {
    remember(undefined)
    toggle(false)
    inspect(undefined)
    prepare(undefined)
    if (dest === 'teams') {
      if (id && page === 'teams') {
        prepare({ mode: 'locate', id })
        return toTeams()
      }
      return toTeams(id)
    }
    if (dest === 'agents') return toAgents(id)
    if (dest === 'canvas') return toCanvas()
    if (dest === 'skills') { if (id) chooseSkill(id); return toSkills() }
    if (dest === 'templates') {
      if (data.parallel && !lost) send('parallel', { action: 'close' })
      prepare({ mode: 'templates', resume: page === 'agents' ? resumePlan?.launch.resume : undefined })
      return toTeams()
    }
    if (dest === 'sessions' || dest === 'home' || dest === 'workspace') foldList(false)
    show(false)
    turn(dest)
  }
  const openInspector = (key: Inspector) => {
    toggle(false)
    inspect(inspector === key ? undefined : key)
  }
  const toggleList = () => {
    if (narrow) return toggle(!drawer)
    if (window.innerWidth <= 1170 && (inspector || (side && !workspace))) {
      show(false)
      inspect(undefined)
      foldList(false)
    } else foldList(!collapsed)
  }
  const chatSettings = (tab: 'profiles' | 'cli' = 'profiles') => {
    const local = standard && !workspace && chat && t && !t.team && !t.parentTeam && !t.chat?.agent && !history
    configure({ tab, chat: local ? t.id : undefined, epoch: data.epoch, cliId: tab === 'cli' && ex?.kind === 'cli' ? ex.cliId ?? ex.tool : undefined })
  }
  const startIssue = cliProblem(data)
  const apiReady = data.settings?.profiles.some(p => !p.legacyOfficial && p.keySet && modelsOf(p).some(x => x.check?.ok && x.check.tools))
  const showSetup = !apiReady && (startIssue || (!data.tools && !data.settings?.clis && !tasks.length))
  // 结果未知时调度器只提供请求编号。仅匹配同一窗口的提交回执，重启后不借用其他草稿。
  const advice = data.advice
  const unresolved = advice?.status === 'unknown' || advice?.status === 'blocked'
  const adviceKey = unresolved ? advice.id ?? 'blocked' : undefined
  const adviceNotice = unresolved && <button className="advice-notice" disabled={!!failure || switching} onClick={() => {
    const prior = advice.id && [...plans.current].find(([, draft]) => draft.receipt?.id === advice.id)
    if (!prior) return verifyAdvice(adviceKey)
    if (data.parallel) send('parallel', { action: 'close' })
    prepare({ mode: 'quick', source: prior[0], goal: prior[1].goal })
    toTeams()
  }}>{advice.status === 'unknown' ? '助手梳理结果未知，可能已计费 · 前往核实' : '助手梳理记录异常 · 查看处理说明'}</button>
  const configureModels = () => {
    toggle(false)
    if (page === 'canvas') configure({ tab: 'profiles', mediaFirst: true })
    else chatSettings()
  }
  const drawerButton = <button className="mobile" aria-label="任务导航" onClick={() => toggle(!drawer)}><Menu /></button>
  const parentId = t?.parentTeam ?? (t?.team ? t.id : undefined)
  const teamView = parentId && queue.teams.find(x => x.id === parentId)
  const collaboration = teamView ? { task: queue.tasks.get(teamView.id)!, view: teamView } : undefined
  const speaker = collaboration?.task.team?.people.find(p => p.id === t?.chat?.agent?.id)
  const assistant = page === 'home' || (page === '' && !m)
  const hasPanel = !!m && standard && side && !workspace
  const wide = hasPanel && !inspector && ['changes', 'reviews', 'accept'].includes(at)
  const split = inspector || hasPanel || (skilling && library.list.some(s => s.id === skill))
  const shell = ['shell', hasList && !collapsed && 'with-list', split && 'aside', wide && 'wide',
    inspector && !hasList && 'floating', workspace && 'workspace', page === 'canvas' && 'drawing'].filter(Boolean).join(' ')
  const panel = m && standard && (workspace || side) && (
        <aside className="panel" hidden={!!inspector && !workspace} aria-label="右栏">
          <nav>
            {panes.map(([k, name, count]) => (
              <button key={k} className={at === k ? 'active' : ''} aria-current={at === k || undefined} onClick={() => workspace ? inspectFile(k) : setPane(k)}>
                {name}
                {count !== undefined && <span className="small">{count}</span>}
              </button>
            ))}
            <button className="quiet close" aria-label="收起右栏" onClick={() => workspace ? turn('sessions') : show(false)}>
              <PanelRight />
            </button>
          </nav>
          <div className="pane" key={[t?.id, at === 'info' || at === 'files' || at === 'accept' ? '' : [n, history, unverified].join('-'), at].join(' ')}>
            <Boundary>
            {at === 'info' && (
              <Overview
                m={m}
                data={data}
                reviewer={reviewerName}
                go={go}
                plan={chat && !t?.team && !t?.repo.plain && <PlanPanel m={m} data={data} go={go} />}
                goal={chat && !t?.team && !t?.repo.plain && <ChatGoal m={m} />}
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
            {at === 'accept' && <RepoAcceptance m={m} go={go} serial={data.serial} />}
            </Boundary>
          </div>
        </aside>
  )
  return (
    <div className={shell}>
      <TitleBar lost={!!failure} search={() => search(true)} inbox={() => openInspector('inbox')}
        collapse={narrow || hasList ? toggleList : undefined}
        origin={origin ? { go: goBack, disabled: !!failure || switching } : undefined}
        back={t && !standard ? () => { turn(''); inspect(undefined); toggle(false); show(false) } : undefined} />
      {drawer && <button className="shade" aria-label="关闭任务导航" onClick={() => toggle(false)} />}
      <TeamNotice queue={queue} show={openInbox} visible={page !== 'teams' && !failure && !drawer && !configuring && !inspector} />
      <Sidebar hasUpdate={hasUpdate} page={page} opened={drawer} tasks={tasks} agents={data.agents ?? []} chosen={t} state={state}
        lost={lost} failure={failure} count={queue.items.size} generating={boards.active > 0} open={open} configure={hasUpdate ? () => configure({tab: 'about'}) : configureModels}
        visit={visit} select={id => select(id, 0, standard ? page : '')} />
      {page === 'library' ? (
        <DeliveryLibrary queue={queue} tasks={tasks} team={toTeams} blocked={!!failure} menu={drawerButton}
          select={(id, history) => { inspectFile('changes'); select(id, history, 'workspace') }} />
      ) : page === 'teams' ? (
        <Boundary>
          <TaskCenter key={landing} inboxTask={inboxTask} launch={launch} drafts={plans.current} canceled={(source, goal) => {
              if (source === 'home') { describe(goal); turn('home') }
              else if (source === t?.id) turn(planPage.current)
            }} consumed={() => prepare(undefined)} goalCreated={() => describe('')} data={data} queue={queue} send={send} blocked={!!failure || switching} notice={failure || error} menu={drawerButton}
            chosen={teamId} choose={(id) => { warn(''); focusInbox(''); chooseTeam(id) }} open={(id, destination) => {
              // 开发岗复用交付主任务。查看审批、对话走会话页，只有工作区入口才切换到差异。
              const item = queue.tasks.get(id)
              const workspace = destination !== 'chat' && !!item?.team
              const team = item?.parentTeam ?? (item?.team ? item.id : undefined)
              const target = destination === 'chat' && team ? inboxTarget(queue, team) : undefined
              if (workspace) inspectFile('changes')
              select(id, 0, workspace ? 'workspace' : '', target?.direct && target.task === id ? target : undefined)
              show(false)
            }} agents={(launch, developer) => {
              const project = launch?.source && queue.tasks.get(launch.source)
              suspendPlan(launch && { launch, developer: developer ? project || true : undefined })
              toAgents()
            }} />
        </Boundary>
      ) : page === 'agents' ? (
        <Boundary>
          <AgentCenter developerFor={resumePlan?.developer} resume={resumePlan ? () => { prepare(resumePlan.launch); toTeams() } : undefined} data={data} send={send} blocked={!!failure} notice={failure || error} menu={drawerButton}
            chosen={agentId} choose={(id) => { warn(''); chooseAgent(id) }} select={select} started={() => { turn(''); show(false) }}
            settings={cliId => configure({ tab: cliId ? 'cli' : 'profiles', cliId })} />
        </Boundary>
      ) : page === 'canvas' ? (
        <Boundary>
          <CanvasPage profiles={data.settings?.profiles ?? []} blocked={!!failure} lost={lost} notice={failure || undefined} menu={drawerButton} configure={configureModels} changed={() => void boards.reload()} />
        </Boundary>
      ) : skilling ? (
        <SkillsPage library={library} task={data.selected ?? null} blocked={!!failure} notice={failure || undefined} chosen={skill} choose={chooseSkill} use={useSkill} menu={drawerButton} />
      ) : assistant ? (
        <main>
          <header>{drawerButton}<Avatar /><div><h1>Corvix 助手</h1><small>协调开发、测试与复核</small></div>
            <button className="quiet end" aria-label="查看协作记录" onClick={() => toTeams()}>任务记录</button>
          </header>
          {(failure || error) && <div role="alert">{failure || error}</div>}
          <Assistant notice={!inspector && adviceNotice} setup={showSetup ? {
            hint: startIssue || '首次使用，在这里选一种方式配置即可。',
            cli: () => configure({ tab: 'cli', cliId: data.settings?.executor.kind === 'cli' ? data.settings.executor.cliId : undefined }), service: () => configure({ tab: 'profiles' }),
          } : undefined} value={goal} change={describe} queue={queue} team={toTeams} visit={visit} open={open}
            blocked={!!failure} plan={() => { prepare({ mode: 'quick', goal }); toTeams() }} />
        </main>
      ) : (
      <main>
        <header>
          {drawerButton}
          {parentId && <button className="quiet agent-return" aria-label="返回任务中心" title="返回任务中心" onClick={() => toTeams(parentId, true)}><ArrowLeft /></button>}
          {m && <Avatar icon={speaker?.role ?? data.agents?.find(a => a.id === t?.chat?.agent?.id)?.icon} />}
          <div className="conversation-heading">
            <h1 title={t?.title}>{collaboration?.task.title || t?.title || (workspace ? '工作区' : '执行会话')}</h1>
            {t?.chat?.agent && <button className="quiet agent-return" onClick={() => toAgents(t.chat!.agent!.id)} title="查看智能体">{t.chat.agent.title}</button>}
          </div>
          {t && (
            <>
              {!t.chat?.agent && <span className="small project">{t.repo.source?.split('/').pop()}</span>}
              <select
                aria-label="切换版本"
                disabled={lost}
                value={data.history}
                onChange={(e) => select(t.id, Number(e.target.value), page)}
              >
                <option value={0}>{t.scanError || failure ? '当前待核实' : '当前 v1.' + t.versions.length}</option>
                {t.versions.map(
                  (_, i) =>
                    (i < t.versions.length - 1 || data.history === i + 1 || t.scanError || failure) && (
                      <option value={i + 1} key={i}>
                        历史 v1.{i + 1}
                      </option>
                    ),
                )}
              </select>
              <span className={'end mark ' + (now?.tone || (label && tone(label) !== 'neutral' ? tone(label) : ''))}>{label}</span>
              {chat && !history && !workspace && !t.parentTeam && !t.team && !t.chat?.agent && !t.repo.plain &&
                <TerminalButton data={data} role={ex} send={send} disabled={!!failure || switching || !!t.op || !!t.preview || !!t.readOnly} />}
              {chat && !history && !t.parentTeam && !t.team && <HandoffButton task={t} send={send} disabled={!!failure || !!t.preview} />}
              {!history && !t.op && (
                <button className="quiet" aria-label="重新读取工作树" title="重新读取工作树" disabled={!!failure} onClick={() => send('refresh')}>
                  <RefreshCw />
                </button>
              )}
              {!workspace && <button className="quiet" aria-label={side ? '收起右栏' : '展开右栏'} title={side ? '收起右栏' : '展开右栏'} aria-pressed={side} onClick={() => { inspect(undefined); show(!side) }}>
                <PanelRight />
              </button>}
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
        {workspace && m ? panel : !m ? (
          <div className="empty">
            <img src={logo} alt="" />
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
                <Boundary>
                  <ChatTab m={m} data={data} live={live} positions={positions.current}
                    plan={text => { planPage.current = page; prepare({ mode: 'quick', source: m.t.id, goal: text }); toTeams() }} error={error} mentioned={mentioned}
                    collaboration={collaboration} backToTeam={parentId ? () => toTeams(parentId, true) : undefined}
                    configure={tab => t?.chat?.agent && (!data.chatTarget?.ok || tab) ? toAgents(t.chat.agent.id) : chatSettings(tab)} skills={library} manage={toSkills} />
                </Boundary>
              </div>
            ) : (
              <div className="center" key={[t?.id, n, history, unverified].join('-')}>
                <Boundary>
                  <RepoTask m={m} />
                </Boundary>
              </div>
            )}
            {!switching && m.t.preview && !m.locked && <RepoApproval m={m} />}
          </>
        )}
      </main>
      )}
      {hasPanel && panel}
      {data.terminal && !lost && (data.terminal.phase==='unavailable'
        ? <Modal title="暂时无法打开 CLI" close={()=>send('terminal',{action:'close',session:data.terminal?.id})}>
            <p>项目对话已创建。请检查本机工具路径和占用状态，稍后在对话顶部重试。</p>
            <div className="row actions"><button className="end" onClick={()=>send('terminal',{action:'close',session:data.terminal?.id})}>返回聊天</button></div>
          </Modal>
        : <TerminalDialog key={data.terminal.id} state={data.terminal} send={send} error={failure || error} />)}
      {inspector === 'inbox' && <InboxPanel notice={adviceNotice} queue={queue} team={openInbox} close={() => inspect(undefined)} blocked={!!failure} />}
      {inspector === 'usage' && <UsagePanel notice={adviceNotice} tasks={tasks} close={() => inspect(undefined)} />}
      <Tools current={inspector} toggle={openInspector} visit={visit} count={queue.items.size}
        panes={standard ? panes : []} pane={hasPanel || workspace ? at : undefined}
        display={key => {
          inspect(undefined)
          if (workspace) inspectFile(key)
          else { setPane(key); show(!hasPanel || !!inspector || key !== at) }
        }} />
      {searching && <Palette blocked={!!failure} data={data} tasks={tasks} skills={library.list} queue={queue} visit={visit}
        close={() => search(false)} configure={configureModels} select={(id, file) => {
          if (file) inspectFile('changes')
          select(id, 0, file ? 'workspace' : '')
        }} />}
      {adviceKey && verification === adviceKey && <Modal title="核实助手梳理" close={() => verifyAdvice(undefined)}>
        <PlanAdvice data={data} goal="" send={send} disabled={!!failure} submitted={() => {}} apply={() => {}} />
      </Modal>}
      {switching && <Modal title="正在打开任务" close={undefined}><p role="status">正在核对选中的任务和版本…</p></Modal>}
      {handoff && <HandoffCenter key={handoff.task} h={handoff} send={send} error={failure || error} blocked={!!failure}
        dismiss={lost ? () => keepHandoff(undefined) : undefined} />}
      {creating === 'task' && (
        <NewTask {...project} />
      )}
      {creating === 'chat' && <NewChat
          {...project}
          from={from}
        />}
      {configuring && <SettingsPage updates={updates} data={data} send={send} lost={lost} initialTab={configuring.tab} cliId={configuring.cliId}
        mediaFirst={configuring.mediaFirst} error={error} close={() => configure(undefined)}
        useHere={!!configuring.chat && configuring.chat === t?.id && configuring.epoch === data.epoch && standard && !workspace &&
          !switching && !failure && !history && !t.op && !t.readOnly && !t.chat?.agent && !t.team && !t.parentTeam} />}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
