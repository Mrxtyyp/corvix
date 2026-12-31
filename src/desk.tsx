import { modKey, windows } from './platform'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, ArrowUpRight, ChartNoAxesColumn, ChevronRight, CircleCheck, CodeXml, FileCheck2, Files, FolderGit2, FolderSearch, GitBranch, Inbox, ListChecks, Monitor, PanelLeft, PanelRight, PlusCircle, Search, ShieldCheck, Sparkles, SquareTerminal, Users, X } from 'lucide-react'
import type { Data, Skill, Task, Turn } from './model'
import type { Pane } from './panes'
import { sections, when, type Destination } from './sidebar'
import { Avatar } from './avatar'
import { Modal } from './views'
import { consultationState } from './role-progress'
import { inboxTarget, type taskQueue } from './task-queue'
import { inboxDescription } from './task-inbox'
import { extraTeams, matchTask, paletteLimit, projectName, searchWords, teamProjects, type Project } from './palette-search'
import { columns, projectOverview, type Column } from './project-overview'
import { inboxProgress } from './inbox-progress'
import { money, tokens, totalMoney, totalTokens, type Usage } from './usage'

type Queue = ReturnType<typeof taskQueue>
export type Inspector = 'inbox' | 'usage'
type Visit = (dest: Destination, id?: string) => void
type Action = { name: string; group: string; go: () => void; hint?: string; project?: Project }

function ProjectHint({ project }: { project?: Project }) {
  if (!project) return null
  const name = project.name || '独立空间'
  return <span className="desk-project" title={name}>
    <FolderGit2 size={13} aria-hidden="true" /><bdi>{name}</bdi>{project.code && <code>#{project.code}</code>}
  </span>
}

export function TitleBar({ collapse, search, inbox, lost, back, origin }: {
  origin?: { go: () => void; disabled: boolean }
  collapse?: () => void; search: () => void; inbox: () => void; lost: boolean; back?: () => void
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.isComposing || e.repeat || e.altKey || e.shiftKey || !(e.metaKey || e.ctrlKey) || document.querySelector('dialog[open]')) return
      const run = e.key.toLowerCase() === 'k' ? search : e.key.toLowerCase() === 'b' ? collapse : undefined
      if (run) { e.preventDefault(); run() }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [search, collapse])
  return <div className={windows ? 'desk-top on-windows' : 'desk-top'}>
    {collapse && <button className="quiet" title={'切换列表 ' + modKey + 'B'} aria-label="切换列表" onClick={collapse}><PanelLeft /></button>}
    <b>Corvix</b>
    {origin ? <button className="quiet inbox-return" onClick={origin.go} disabled={origin.disabled} aria-label="返回原对话" title="返回原对话"><ChevronRight />返回原对话</button> :
      back && <button className="quiet desk-back" onClick={back}>返回已打开的会话</button>}
    <button className="desk-global" onClick={search} aria-label="全局搜索"><Search />搜索会话、任务或执行命令<kbd>{modKey}K</kbd></button>
    <span className="end"><Monitor />{lost ? '调度失联' : windows ? '我的电脑' : '我的 Mac'}<i className={lost ? 'offline' : ''} /></span>
    <button className="quiet" aria-label="切换收件箱" onClick={inbox}><PanelRight /></button>
  </div>
}

const paneIcons = { info: ChartNoAxesColumn, files: Files, changes: GitBranch, reviews: ShieldCheck, accept: FileCheck2 }
export function Tools({ current, toggle, panes, pane, display, count, visit }: {
  current?: Inspector; toggle: (v: Inspector) => void; panes: [Pane, string, (string | number)?][]; pane?: Pane
  display: (p: Pane) => void; count: number; visit: Visit
}) {
  return <nav aria-label="辅助工具" className="desk-tools">
    <button aria-pressed={current === 'inbox'} aria-label="收件箱" title="收件箱" onClick={() => toggle('inbox')}><Inbox />{!!count && <small>{count}</small>}</button>
    <button aria-pressed={current === 'usage'} aria-label="用量与费用" title="用量与费用" onClick={() => toggle('usage')}><ChartNoAxesColumn /></button>
    {!!panes.length && <hr />}
    {panes.map(([id, title]) => {
      const Icon = paneIcons[id]
      return <button key={id} title={title} aria-label={title} aria-pressed={!current && pane === id} onClick={() => display(id)}><Icon /></button>
    })}
    {!panes.length && <>
      <hr />
      <button title="交付资料" aria-label="交付资料" onClick={() => visit('library')}><Files /></button>
      <button title="执行会话" aria-label="执行会话" onClick={() => visit('sessions')}><SquareTerminal /></button>
      <button title="岗位配置" aria-label="岗位配置" onClick={() => visit('agents')}><Users /></button>
    </>}
  </nav>
}

export function Palette({ tasks, data, queue, skills, visit, select, configure, close, blocked }: {
  tasks: Task[]; data: Data; queue: Queue; skills: Skill[]; visit: Visit; select: (id: string, file?: boolean) => void
  configure: () => void; close: () => void; blocked: boolean
}) {
  const [q, query] = useState('')
  const [cursor, point] = useState(0)
  const entries: Action[] = []
  const text = q.toLowerCase().trim()
  const projects = useMemo(() => teamProjects(queue), [queue])
  const directIds = new Set<string>()
  const add = (group: string, name: string, go: () => void, project?: Project) => {
    if (entries.length >= paletteLimit || !(name + ' ' + group).toLowerCase().includes(text)) return false
    entries.push({ group, name, go, project })
    return true
  }
  for (const [dest, name, , label] of sections) add('前往', name + ' · ' + label, () => visit(dest))
  if (!blocked) add('设置', '模型与工具', configure)
  for (const { id } of queue.teams) {
    const p = projects.get(id)
    if (!directIds.has(id) && add('协作任务', queue.tasks.get(id)!.title, () => visit('teams', id), p?.repeat ? p : undefined)) directIds.add(id)
  }
  for (const a of data.agents ?? []) add('成员', a.name, () => visit('agents', a.id))
  for (const t of tasks) if (!t.team && !t.parentTeam && (!blocked || t.id === data.selected)) add(t.mode ? '对话' : '任务', t.title, () => select(t.id))
  for (const s of skills) add('Skills', s.name, () => visit('skills', s.id))
  // 只查当前投影已公开的变更文件名，搜索不触发文件扫描或模型请求。
  if (text && !blocked) for (const t of tasks) {
    if (entries.length >= paletteLimit) break
    const version = t.versions.at(-1)
    if (!version?.diff || t.team || t.parentTeam || t.repo.plain) continue
    const paths = new Set([...version.diff, ...(version.untracked ?? [])].map(x => x.file))
    for (const path of paths) if (path.toLowerCase().includes(text)) add('变更 · ' + t.title, path, () => select(t.id, true))
  }
  for (const { id, title, hint, byProject } of extraTeams(queue, text, directIds, paletteLimit - entries.length, projects)) {
    const p = projects.get(id)
    entries.push({ group: '协作任务', name: title, hint, project: p?.repeat || byProject ? p : undefined, go: () => visit('teams', id) })
  }
  const index = Math.min(cursor, entries.length - 1)
  const results = useRef<HTMLDivElement>(null)
  useEffect(() => { results.current?.children[index]?.scrollIntoView({ block: 'nearest' }) }, [index])
  function run(a: Action) { close(); a.go() }
  return <Modal title="全局搜索" close={close}>
    <div className="desk-palette">
      {blocked && <p role="status">连接异常，已隐藏设置和其他会话入口。</p>}
      <label><Search /><input data-initial-focus type="search" placeholder="搜索项目、任务或岗位，试试「商城 导出 架构」" aria-label="搜索工作台"
        value={q} onChange={e => { query(e.target.value); point(0) }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.keyCode === 229 || !entries.length) return
          if (e.key === 'Enter') { e.preventDefault(); run(entries[index]) }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); point((index + (e.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length) }
        }} /></label>
      <div ref={results}>{entries.map((item, i) => <button key={i} aria-current={index === i || undefined} onClick={() => run(item)}>
        <span>{item.name}</span>{item.project && <ProjectHint project={item.project} />}<small title={item.hint || undefined}>{item.group}{item.hint && ' · ' + item.hint}</small>
      </button>)}</div>
      <p>{entries.length ? '↑ ↓ 选择　 ↵ 打开　 Esc 关闭' : '没有匹配的项目'}　·　仅搜索本机已加载的内容</p>
    </div>
  </Modal>
}

type TeamActions = { queue: Queue; team: (id?: string) => void }
const formal = (turn: Turn) => !turn.skipped && turn.kind !== 'ask'
function progress(turn: Turn | undefined) {
  if (!turn) return ''
  if (!turn.active) return turn.verdict ?? ''
  if (/未知|失联|核实/.test(turn.phase)) return '待核实'
  return turn.pending ? '待批准' : '进行中'
}

export function Assistant({ queue, team, value, change, plan, open, visit, blocked, setup, notice }: TeamActions & {
  notice?: ReactNode
  setup?: { hint: string; service: () => void; cli: () => void }
  value: string; change: (s: string) => void; plan: () => void; open: (kind: 'task' | 'chat') => void; visit: Visit; blocked: boolean
}) {
  const input = useRef<HTMLTextAreaElement>(null)
  const current = queue.teams[0]
  const task = current && queue.tasks.get(current.id)
  const tooLong = value.length > 2000
  return <div className={'desk-home' + (task ? ' recent' : '')}>
    {task && current ? <div className="desk-feed">
      {task.goal && <div className="desk-request">{task.goal}</div>}
      <div className="desk-speaker"><Avatar /><b>Corvix 助手</b><small>最近协作 · {when(task.team!.at)}</small></div>
      <div className="desk-delivery">
        <div><ListChecks /><b>{task.title}</b><span className="end badge">{queue.items.get(task.id)?.label || current.status}</span></div>
        {task.team!.people.map(person => {
          const turn = current.turns.filter(x => x.role === person.role && x.round === current.round && formal(x)).at(-1)
          return <button key={person.role} onClick={() => team(task.id)}>
            <Avatar icon={person.role} /><b>{person.title}</b>
            <span>{turn?.summary || turn?.phase || '等待安排'}</span>
            <small>{progress(turn)}</small><ChevronRight />
          </button>
        })}
        <div><GitBranch /><small>第 {current.round} 轮 · v1.{task.versions.length}</small>
          <button className="primary end" onClick={() => team(task.id)}>{current.stage === 'accept' ? '核对交付' : '查看任务'}<ArrowUpRight /></button></div>
      </div>
    </div> : <div className="desk-greeting">
      <Avatar /><h2>今天想一起做什么？</h2><p>打开项目直接对话，或写下需求，先在本机预览协作计划。</p>
      {setup && <div className="first-use">
        <small>{setup.hint}</small>
        <button className="link" disabled={blocked} onClick={setup.service}>连接模型服务</button>
        <button className="link" disabled={blocked} onClick={setup.cli}>检查本机 CLI</button>
      </div>}
    </div>}
    {notice}
    <div className="desk-compose">
      <textarea ref={input} aria-label="协作需求" readOnly={blocked} value={value} aria-invalid={tooLong}
        placeholder={task ? '描述下一项协作需求…' : '例如，给订单导出增加可选备注列，再请测试和架构独立复验。'}
        onChange={e => change(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && !blocked && value.trim() && !tooLong) {
            e.preventDefault(); plan()
          }
        }} />
      <div className="row">
        <button className="quiet" aria-label="项目对话" title="项目对话" disabled={blocked} onClick={() => open('chat')}><PlusCircle /></button>
        <button className="quiet" title="选择智能体" onClick={() => visit('agents')}><Users /></button>
        <button className="quiet" title="查看 Skills" onClick={() => visit('skills')}><Sparkles /></button>
        <span className="muted">本机规划</span>
        <button className="primary end" title="预览协作计划" aria-label="预览协作计划" disabled={blocked || !value.trim() || tooLong} onClick={plan}><ArrowUp /></button>
      </div>
    </div>
    {tooLong && <p role="alert">协作需求最多 2000 字，请缩短后预览。</p>}
    {!task && <div className="desk-examples">
      <button disabled={blocked} onClick={() => { if (!value) change('请实现以下需求，并安排测试和架构复验。\n'); input.current?.focus() }}><CodeXml />开始研发任务</button>
      <button disabled={blocked} onClick={() => open('chat')}><FolderSearch />项目对话</button>
      <button disabled={blocked} onClick={() => { if (!value) change('只读复核当前变更，检查回归风险。'); input.current?.focus() }}><FileCheck2 />复核一组变更</button>
    </div>}
    <small><ShieldCheck />先核对岗位、材料与权限，确认后再派发。</small>
  </div>
}


function ProjectOverview({ queue, blocked, open, taskButton }: {
  queue: Queue; blocked: boolean; open: (id: string) => void; taskButton: (view: Queue['teams'][number]) => ReactNode
}) {
  const rows = useMemo(() => projectOverview(queue), [queue])
  const [expanded, expand] = useState<{ key: string; column: Column }>()
  const listRef = useRef<HTMLElement>(null)
  const selected = expanded && rows.find(row => row.key === expanded.key)?.[expanded.column]
  // 点到面板底部的数字也能看见第一条。后台只更新计数时不改变滚动位置。
  useEffect(() => {
    listRef.current?.firstElementChild?.scrollIntoView({ block: 'nearest' })
  }, [expanded])
  useEffect(() => {
    if (expanded && (!selected || selected.length < 2)) expand(undefined)
  }, [expanded, selected])
  if (!rows.length) return <div className="desk-clear"><CircleCheck />暂无进行中或需处理的协作任务</div>

  return <div className="project-overview">
    <div className="project-line project-head"><span>项目</span>{columns.map(col => <span key={col}>{col}</span>)}</div>
    {rows.map(row => {
      const column = expanded?.key === row.key ? expanded.column : undefined
      return <div key={row.key} className="project-group">
        <div className="project-line">
          <b title={row.name}><FolderGit2 size={15} aria-hidden="true" /><bdi>{row.name}</bdi></b>
          {columns.map(col => {
            const list = row[col]
            const count = list.length
            if (!count) return <span key={col} className="project-zero">0</span>
            const action = count === 1 ? '打开' + queue.tasks.get(list[0].id)!.title : column === col ? '收起列表' : '展开列表'
            return <button key={col} disabled={blocked} data-status={col} aria-expanded={count > 1 ? column === col : undefined}
              aria-label={row.name + ' · ' + col + ' ' + count + ' · ' + action} title={action}
              onClick={() => count === 1 ? open(list[0].id) : expand(column === col ? undefined : { key: row.key, column: col })}>
              {count}
            </button>
          })}
        </div>
        {column && row[column].length > 1 && <section ref={listRef} aria-label={row.name + ' · ' + column}>{row[column].map(taskButton)}</section>}
      </div>
    })}
  </div>
}

export function InboxPanel({ queue, team, close, blocked, notice }: TeamActions & { notice?: ReactNode; close: () => void; blocked: boolean }) {
  const [tab, filter] = useState<'全部' | '待我处理' | '项目'>('全部')
  const todo = tab === '待我处理'
  const projects = useMemo(() => teamProjects(queue), [queue])
  const rows = queue.teams
  const rest = rows.filter(t => !queue.items.has(t.id))
  const groups = [
    { title: '需要你处理', list: queue.pending },
    // 以调度器的当前状态为准。已验收的工作树仍可能漂移并转入失败。
    { title: '失败与待核实', list: rest.filter(t => t.status === '失败') },
    { title: '进行中', list: rest.filter(t => t.status === '执行中') },
    { title: '已关闭', list: rest.filter(t => t.status === '已关闭') },
    { title: '其他任务', list: rest.filter(t => !['失败', '执行中', '已完成', '已关闭'].includes(t.status)) },
    { title: '最近完成', list: rest.filter(t => t.status === '已完成').slice(0,10) },
  ]
  const [editing, remind] = useState(false)
  const open = (id: string) => {
    // 收件箱跳转会重新挂载任务中心。新建表单尚未提交时保留现场。
    if (document.querySelector('main.tc .tc-plan')) return remind(true)
    team(id)
  }
  const taskButton = (view: Queue['teams'][number]) => {
    const t = queue.tasks.get(view.id)!
    const project = projects.get(t.id)
    const action = queue.items.get(t.id)
    const dest = inboxTarget(queue, t.id, view)!
    const review = inboxProgress(t, view)
    const verifying = action?.label === '待核实' && !!review?.waiting
    const badge = verifying ? review.waiting + ' 个岗位待核实' : action?.label || view.status
    return <button key={t.id} disabled={blocked} onClick={() => open(t.id)}>
      <div><span className={'badge ' + (action ? 'yellow' : view.status === '已完成' ? 'green' : '')}>{badge}</span><small>{when(t.team!.closed?.at ?? view.turns.at(-1)?.at ?? t.team!.at)}</small></div>
      <b>{t.title}{project?.repeat && <ProjectHint project={project} />}</b><span>第 {dest.round} 轮 · v1.{dest.version} · {verifying ? '并行复验' : inboxDescription(view, action?.label)}</span>
      {review ? review.rows.map(({ turn, title, state }) => {
        const focus = !blocked && dest.direct && turn.active && turn.task === dest.task
        const next = state === '待批准' ? '去审批' : review.waiting > 1 ? '先核实' : '核实结果'
        return <span key={turn.id} className="inbox-review" data-state={state}>
          <span title={title}>{title}</span>
          <span className={focus ? 'inbox-next' : undefined}>{focus ? <>{next}<ArrowUpRight /></> : state}</span>
        </span>
      }) : !!dest.people.length && <span className="inbox-people">{dest.people.join('、')}<ArrowUpRight /></span>}
    </button>
  }
  return <aside className="panel desk-inbox" aria-label="协作收件箱">
    <div className="desk-heading"><Inbox /><h1>收件箱</h1><button className="quiet end" aria-label="关闭收件箱" onClick={close}><X /></button></div>
    <nav aria-label="收件箱视图">{(['全部','待我处理','项目'] as const).map(name =>
      <button key={name} className={tab === name ? 'active' : ''} aria-pressed={tab === name}
        onClick={() => { filter(name); remind(false) }}>{name}{name === '待我处理' && ' ' + queue.items.size}</button>)}</nav>
    <div className="desk-scroll" key={tab}>
      <small className="inbox-scope">{tab === '项目' ? '每个协作任务只计一次，待核实计入异常。' : '这里只列协作任务。普通对话的审批和待核实项请到对应会话查看。'}</small>
      {editing && <p role="status">请先完成或取消正在编辑的协作任务。</p>}
      {notice}
      {blocked && <p role="alert">当前仅显示已保存状态，运行结果请重新核实。</p>}
      {queue.incomplete && <p role="alert">部分协作记录不完整，请到任务中心核实。</p>}
      {tab === '项目' ? <ProjectOverview queue={queue} blocked={blocked} open={open} taskButton={taskButton} /> :
        groups.slice(0, todo ? 1 : groups.length).map(group => group.list.length > 0 && <section key={group.title}>
          <h3>{group.title}</h3>
          {group.list.map(taskButton)}
        </section>)}
      {tab !== '项目' && (!rows.length || todo && !queue.items.size) && <div className="desk-clear"><CircleCheck />{todo ? '当前没有待处理事项' : '还没有协作任务'}</div>}
    </div>
    <button className="quiet" onClick={() => team()}>查看全部任务 <ArrowUpRight /></button>
  </aside>
}

type UsageRow = {
  id: string; task: string; kind: string; status: string
  usage?: Usage | null; consumed?: number; ended?: number; consult?: 'pending' | 'unreported'
}

// 仅投影用量所需字段，不把提示词、文件内容和原始请求带入明细。
function usageRows(t: Task): UsageRow[] {
  const runs: UsageRow[] = []
  const seen = new Set<string>()
  const record = (key: string, kind: string, status: string, consumed?: number, ended?: number, usage?: Usage | null, consult?: UsageRow['consult']) => {
    if (seen.has(key) || (!consumed && !usage) || usage?.requests === 0) return
    seen.add(key)
    runs.push({ id: t.id + '/' + key, task: t.title, kind, status, consumed, ended, usage, consult })
  }
  for (const op of [...t.operations, t.op]) {
    if (op) record(op.id, op.tool?.name || op.kind, op.phase, op.consumed, op.ended, op.usage)
  }
  for (const batch of t.consults ?? []) {
    for (const item of batch.items) {
      const pending = item.status === 'sending' || (item.status === 'unknown' && !item.checked)
      const separate = pending ? 'pending' : item.status !== 'ready' && !item.usage ? 'unreported' : undefined
      record(item.id, '咨询 · ' + item.title, consultationState(item, false), item.at, item.ended, item.usage, separate)
    }
  }
  for (const batch of t.preparations ?? []) {
    for (const item of batch.items) {
      const label = { sending: '进行中', unknown: '待核实', failed: '失败', ready: '完成' }[item.status]
      record(batch.id + '/' + item.role, '提前准备', label, item.consumed, item.ended, item.usage)
    }
  }
  for (const r of t.reviews ?? []) {
    const label = { sending: '进行中', unknown: '待核实', failed: '失败', unparsed: '未解析', done: '完成' }[r.status]
    record(r.id, '独立复核', label, r.at, r.ended, r.usage)
  }
  return runs
}

export function UsagePanel({ tasks, close, notice }: { notice?: ReactNode; tasks: Task[]; close: () => void }) {
  const runs = tasks.flatMap(usageRows).sort((a, b) => (b.consumed ?? 0) - (a.consumed ?? 0))
  // 服务明确拒绝或已手工核实的未知回复没有可累计的用量，保留明细，不按零计费。
  const included = runs.filter(r => !r.consult)
  const total = totalTokens(included)
  const cost = totalMoney(included)
  const unresolved = runs.filter(r => r.consult === 'pending' || (!r.consult && !r.ended && r.usage?.usd == null)).length
  const unreported = runs.filter(r => r.consult === 'unreported').length
  return <aside className="panel desk-usage" aria-label="用量与费用">
    <div className="desk-heading"><ChartNoAxesColumn /><h1>用量与费用</h1><button className="quiet end" aria-label="关闭用量" onClick={close}><X /></button></div>
    <div className="desk-scroll">
      {notice}
      <p>统计本机任务、岗位咨询、提前准备和独立复核。不含助手梳理、远程检测、画布生成和官方积分流水。实际扣费以服务账单为准。</p>
      {total && <div className="desk-totals"><span>输入<b>{tokens(total.input, total.estimated)}</b></span><span>输出<b>{tokens(total.output, total.estimated)}</b></span></div>}
      {cost && <p className="usage-total" title={cost.title}>{cost.text}{cost.text === '金额未知' && '，请核对账单。'}</p>}
      {!!unresolved && <p>另有 {unresolved} 项在途或待核实，金额未知，未计入合计。</p>}
      {!!unreported && <p>另有 {unreported} 项咨询被拒绝或已核实但无用量，未计入合计。</p>}
      {!runs.length ? <p>还没有用量记录</p> : <details className="usage-runs">
      <summary>最近运行 · {runs.length} 项{runs.length > 80 ? '（显示最近 80 项）' : ''}</summary>
      {runs.slice(0, 80).map(op => {
        const fee = money(op.usage)
        return <div className="desk-run" key={op.id}>
          <b>{op.task}</b><small>{when(op.consumed || 0)}　{op.kind} · {op.status} {op.usage?.model}</small>
          <span title={fee?.title}>{fee?.text || '金额未知'}</span>
        </div>
      })}
      </details>}
    </div>
  </aside>
}

// 资料库只是已保存投影的只读索引，不另建一份可写的交付状态。
export function DeliveryLibrary({ queue, team, tasks, select, menu, blocked }: TeamActions & {
  blocked: boolean; tasks: Task[]; select: (id: string, history: number) => void; menu: React.ReactNode
}) {
  const [q, query] = useState('')
  const [picked, pick] = useState('')
  const projects = useMemo(() => teamProjects(queue), [queue])
  const words = searchWords(q)
  const items = tasks.flatMap(task => {
    if (task.parentTeam || !task.versions?.length || (task.team && !projects.has(task.id))) return []
    const project = projects.get(task.id) ?? { name: projectName(task), repeat: false }
    const match = matchTask(task, words, project)
    return match ? [{ task, project, show: project.repeat || match.byProject }] : []
  })
  const selected = items.find(row => row.task.id === picked) ?? items[0]
  const t = selected?.task
  const view = queue.teams.find(v => v.id === t?.id)
  return <main className="ac">
    <header>{menu}<h1>资料库</h1></header>
    {blocked && <div role="alert">连接异常，只能查看当前已加载的资料。</div>}
    <div className="ac-body">
      <div className="ac-list">
        <label className="ac-search"><Search /><input value={q} placeholder="搜索项目、标题或岗位" aria-label="搜索记录" onChange={e => query(e.target.value)} /></label>
        <div className="ac-group">项目与交付 <span>{items.length}</span></div>
        {items.map(({ task: item, project, show }) => (
          <button className="ac-person" key={item.id} aria-current={t === item || undefined} onClick={() => pick(item.id)}>
            <Files /><span className="grow"><b>{item.title}</b><small className="desk-version">
              {show && <ProjectHint project={project} />}{item.versions.length} 个版本
            </small></span>
          </button>
        ))}
      </div>
      <div className="ac-scroll" key={t?.id}>
        {t ? <div className="ac-details desk-record">
          <small>{view ? '协作记录' : '项目记录'}　/　{selected.project.name || '独立空间'}{selected.project.code && ' · #' + selected.project.code}</small>
          <h2>{t.title}</h2>
          <div className="row"><span className="badge">{view?.status || t.state}</span>
            <button className="primary end" disabled={blocked} onClick={() => view ? team(t.id) : select(t.id, 0)}>打开原任务<ArrowUpRight /></button></div>
          {t.goal && <><h3>需求</h3><p>{t.goal}</p></>}
          {t.conditions?.length ? <><h3>验收条件</h3>{t.conditions.map(c => <p key={c.id}>{c.text}</p>)}</> : null}
          {view?.turns.filter(formal).map(turn => <div className="desk-run" key={turn.id}>
            <b>{t.team?.people.find(p => p.role === turn.role)?.title} · 第 {turn.round} 轮 · {turn.verdict || turn.phase}</b>
            <p>{turn.summary || (turn.active ? progress(turn) : "暂无交付摘要")}</p></div>)}
          <h3>版本记录</h3>
          {t.versions.map((v, i) => <button key={i} className="ac-history" disabled={blocked} onClick={() => select(t.id, i + 1)}>
            <GitBranch /><b>v1.{i+1}</b><span>{v.head?.slice(0, 9)}</span><small>{(v.diff?.length || 0) + (v.untracked?.length || 0)} 项变更</small><span className="end">只读回看</span>
          </button>).reverse()}
        </div> : <div className="ac-blank"><FolderGit2 /><h2>{q ? '没有匹配的记录' : '还没有项目记录'}</h2><p>项目对话、协作任务及其版本将在这里显示。</p></div>}
      </div>
    </div>
  </main>
}
