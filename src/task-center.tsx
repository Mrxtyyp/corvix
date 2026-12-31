import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight, Check, ChevronRight, Code2, Files, GitBranch, GitCompare, Layers, ListChecks, Plus, Search, Send, ShieldCheck, Workflow as WorkflowIcon, X } from 'lucide-react'
import type { AgentProfile, Command, Data, Job, Preparation, Task, TeamView } from './model'
import { money, tokens, totalMoney } from './usage'
import { Modal } from './views'
import { clearDeliveryDraft, Delivery } from './delivery'
import { TeamDecision } from './team-decision'
import { HandoffButton } from './handoff'
import { ParallelPage } from './parallel'
import { WorkflowEditor, type TemplateSession } from './workflow-editor'
import type { PlanDraft } from './plan-advice'
import { WorkflowRun, WorkflowSetup } from './workflow-run'
import { teamLimits } from './quick-task'
import { roleProblem } from './model-picker'
import { taskQueue } from './task-queue'
import { inboxDescription } from './task-inbox'
import { partialReply } from './reply-draft'
import { useReplyDraft, type Submit } from './use-reply-draft'
import { ReviewChoices, ReviewNotice, useReviewScope } from './review-scope'
import { ReplyQuestions } from './reply-questions'
import { ReviewFiles } from './task-center-files'
import { StaleMembers } from './stale-members'
import { Overrules, RoundLimit } from './round-limit'
import { when } from './sidebar'
import { dropDraft, useFormDraft, useSavedDraft } from './form-drafts'

const jobs = ['dev', 'qa', 'arch'] as const
const names = { dev: '开发', qa: '测试', arch: '架构复核', analyst: '需求分析' }
const icons = { dev: Code2, qa: ShieldCheck, arch: Layers, analyst: ListChecks }
const stages = { dev: '预览开发任务', repair: '预览返工要求', retry: '预览同轮重试', check: '预览复验材料', reply: '预览答复', accept: '确认验收', limit: '', '': '' }
const filters = ['全部', '待开始', '执行中', '待审批', '已完成', '失败']
const color = (v: string) => v === '已完成' ? 'green' : v === '失败' ? 'red' : v === '待审批' ? 'yellow' : ''

// 只提示状态变化，首次载入和重复投影不会重放旧通知。
export function TeamNotice({ queue, show, visible }: { queue: ReturnType<typeof taskQueue>; show: (id: string) => void; visible: boolean }) {
  const before = useRef(new Map<string, string>())
  const [id, notify] = useState('')
  useEffect(() => {
    // 用户正在看任务、收件箱或弹窗时，只吸收最新状态，不在离开页面后补弹旧通知。
    if (!visible) notify('')
    const next = new Map<string, string>()
    for (const t of queue.teams) {
      const key = [t.round, t.status, inboxDescription(t, queue.items.get(t.id)?.label)].join('-')
      next.set(t.id, key)
      if (visible && before.current.has(t.id) && before.current.get(t.id) !== key && ['待审批', '失败', '已完成'].includes(t.status)) notify(t.id)
    }
    before.current = next
  }, [queue, visible])
  useEffect(() => {
    if (!id) return
    const timer = setTimeout(() => notify(''), 6500)
    return () => clearTimeout(timer)
  }, [id])
  const current = queue.teams.find((x) => x.id === id)
  if (!visible || !current || current.status === '执行中') return null
  return <button className="tc-notice" onClick={() => { show(id); notify('') }}>
    <ListChecks /><span role="status">{queue.tasks.get(id)?.title} · {inboxDescription(current, queue.items.get(id)?.label)}</span><ChevronRight />
  </button>
}
export type CenterLaunch = import('./sidebar').Launch | { mode: 'locate'; id: string }
type Props = {
  inboxTask?: string
  launch?: CenterLaunch
  drafts?: Map<string, PlanDraft>
  canceled?: (key: string, goal: string) => void
  consumed?: () => void; goalCreated?: () => void
  queue?: ReturnType<typeof taskQueue>
  data: Data; chosen: string; blocked: boolean; notice?: string; menu: ReactNode; send: Command
  choose: (id: string) => void; open: (id: string, destination?: 'chat') => void; agents: (launch?: import('./sidebar').Launch, developer?: boolean) => void
}
// 只按本机岗位资料给出建议，用户可以更换人选或取消某一项复验。
function suggest(list: AgentProfile[]) {
  const match = (re: RegExp, icon: string) => list.find((a) => re.test(a.name)) ?? list.find((a) => a.icon === icon)
  const qa = match(/测试|qa\b/i, 'check')
  const arch = match(/架构|复核|architect/i, 'layers')
  const available = list.filter((a) => !a.directory || !a.plain)
  const dev = available.filter((a) => a !== qa && a !== arch)
  const lead = dev.find((a) => a.access === 'write') ?? dev.find((a) => a.icon === 'code') ?? dev[0] ?? available[0]
  const fits = (a?: AgentProfile) => lead && a && a !== lead && (!a.directory || a.directory === lead.directory) ? a.id : ''
  return { dev: lead?.id ?? '', qa: fits(qa), arch: qa === arch ? '' : fits(arch) }
}

export function TaskCenter({ inboxTask, launch, consumed, goalCreated, drafts, canceled, data, queue, chosen, choose, open, agents, menu, send, blocked, notice }: Props) {
  const [filter, setFilter] = useState('全部')
  const [query, setQuery] = useState('')
  const [editing, edit] = useState(false)
  const [templates, openTemplates] = useState<TemplateSession>()
  const [quick, openQuick] = useState(false)
  const [initialGoal, seed] = useState('')
  const [source, setSource] = useState('center')
  const previous = drafts?.get(source)
  const saved = previous && (source === 'center' || previous.goal === initialGoal || previous.original === initialGoal) ? previous : undefined
  const [launchHint, explain] = useState('')
  useEffect(() => {
    if (!launch || data.parallel) return
    if (editing || quick || templates || sending.current) {
      explain('请先完成或取消当前操作，再打开其他流程。')
      consumed?.()
      return
    }
    explain('')
    if (launch.mode === 'locate') {
      // 仅在明确跳转的目标被筛掉时重置筛选。不要重建任务中心或让后台刷新清空搜索。
      if (teams.some(t => t.id === launch.id)) {
        if (!filtered.some(t => t.id === launch.id)) showAll()
        choose(launch.id)
      }
    } else if (launch.mode === 'quick') {
      setSource(launch.source || 'home')
      seed(launch.goal || '')
      openQuick(true)
    } else openTemplates(launch.resume ?? {})
    consumed?.()
  }, [launch, data.parallel])
  const sending = useRef(false)
  const [busy, wait] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const cancelQuick = () => {
    const goal = drafts?.get(source)?.goal ?? initialGoal
    seed(''); openQuick(false); setUncertain(false); setSource('center')
    if (!uncertain) canceled?.(source, goal)
  }
  const cancelPlan = () => { edit(false); setUncertain(false) }
  const unsub = useRef<() => void>(() => {})
  useEffect(() => () => unsub.current(), [])
  const list = data.agents?.filter((a) => a.enabled) ?? []
  const unavailable = new Map(list.map(a => [a.id, a.directory && a.plain ?
    '普通文件夹仅支持对话，请改用 Git 仓库或独立空间' : roleProblem(data, a.executor)]))
  const { tasks, teams, items, pending: ordered, incomplete } = queue ?? taskQueue(data)
  const keywords = query.toLowerCase().split(/\s+/).filter(Boolean)
  const matches = keywords.length ? teams.filter(({ id }) => {
    const task = tasks.get(id)!
    const fields = [task.title, ...task.team!.people.map((p) => p.title)].map((s) => s.toLowerCase())
    return keywords.every((word) => fields.some((field) => field.includes(word)))
  }) : teams
  const matchedIds = new Set(matches.map(t => t.id))
  const inbox = ordered.filter(t => matchedIds.has(t.id))
  const filtered = filter === '待我处理' ? inbox : filter === '全部' ? matches : matches.filter((x) => x.status === filter)
  const view = filtered.find((x) => x.id === chosen) ?? filtered[0]
  // 预览只能向调度器请求取消。只读时收起弹窗，保留详情中的输入，不推断派发结果。
  const focus = !!view && inboxTask === view.id && items.get(view.id)?.label === '待答复'
  const detail = blocked && view?.preview ? { ...view, preview: undefined } : view
  const showAll = () => { setQuery(''); setFilter('全部') }
  const off = blocked || busy
  const creation = { off: off || uncertain, pending: busy }
  const hint = uncertain ? '请先复制输入，返回任务中心核实创建结果，避免重复创建。' : blocked ? '请先复制输入，重开后再创建。' : ''
  const creationNotice = blocked && notice ? notice + ' ' + hint : hint || notice
  const submit: Submit = (action, fields, after, receipt) => {
    if (off || sending.current || (action === 'create' && uncertain)) return
    sending.current = true
    const id = crypto.randomUUID()
    let latest = data.serial
    wait(true)
    unsub.current = window.workbench.subscribe((m) => {
      const d = m.data
      const current = d && d.serial > latest
      if (current) latest = d.serial
      const interrupted = m.lost || (action === 'create' && current && d.outage)
      if (!interrupted && m.id !== id) return
      unsub.current()
      sending.current = false
      wait(false)
      // 快速创建会接着请求预览。只接受当前回执选中的新增协作任务，无法确认时保留输入。
      if (action === 'create') {
        const created = current && d.selected && !data.tasks.some((t) => t.id === d.selected) &&
          d.tasks.some((t) => t.id === d.selected && t.team) && d.teams?.some((t) => t.id === d.selected)
        if (interrupted || !current || (!m.error && !created)) return setUncertain(true)
      }
      if (!m.error && !m.lost && d) {
        if (current && !d.outage && view && (['accept', 'close', 'confirm-node', 'restart-flow'].includes(action) ||
          (action === 'approve' && view.preview?.kind === 'dev' && view.preview.round > view.round))) {
          clearDeliveryDraft(view.id)
        }
        if (['approve', 'accept', 'close', 'confirm-node', 'restart-flow'].includes(action)) {
          setFilter('全部')
          choose(view.id)
        }
        after?.(d)
      }
    })
    // 订阅这条命令自己的回执，不依赖详情页继续挂载。仅更新窗口草稿标识，不执行派发。
    if (receipt) {
      const stop = window.workbench.subscribe(msg => {
        if (msg.id !== id && !msg.lost && !msg.data?.outage) return
        clearTimeout(expiry)
        stop()
        if (msg.id === id && !msg.lost && !msg.error && msg.data && !msg.data.outage && msg.data.serial > data.serial)
          receipt(msg.data)
      })
      // 无回执只回收监听，不清稿、不重发，也不释放执行占用。
      const expiry = setTimeout(stop, 60_000)
    }
    send('team', { id, action, teamId: view?.id, teamRev: view?.rev, ...fields })
  }
  function createQuick(fields: Record<string, unknown>) {
    submit('create', fields, (d) => {
      drafts?.delete(source)
      if (source === 'home') goalCreated?.()
      setSource('center')
      seed('')
      openQuick(false)
      showAll()
      if (!d.selected) return
      choose(d.selected)
      // 创建和预览不是一笔写入。预览只取新任务回执里的版本，失败时保留已创建任务供用户重开。
      const item = d.teams?.find((x) => x.id === d.selected)
      if (item?.next?.length && !item.preview && d.tasks.some((t) => t.id === item.id && t.team?.flow)) {
        submit('prepare', { epoch: d.epoch, teamId: item.id, teamRev: item.rev, task: item.id })
      }
    })
  }
  const finishTemplate = () => openTemplates(undefined)
  const start = () => {
    if (!list.length) return agents()
    choose('')
    edit(true)
  }
  if (data.parallel) return <ParallelPage report={data.parallel} data={data} send={send} menu={menu} off={off} open={open} />
  return <main className="ac tc">
    <header>
      {menu}
      {editing && <button className="quiet" aria-label="返回任务中心" disabled={busy} onClick={cancelPlan}><ArrowLeft /></button>}
      <h1>{editing ? '新建协作任务' : '任务中心'}</h1>
      {!editing && <button className="end" disabled={busy} onClick={() => openTemplates({})}><WorkflowIcon />流程模板</button>}
      {!editing && <button disabled={off} onClick={() => send('parallel', { action: 'scan' })}><GitCompare />同仓并行</button>}
      {!editing && teams.length > 0 && <button className="quiet" aria-label={list.length ? "新建协作" : "先设置智能体"} disabled={off} onClick={start}>{list.length ? '新建协作' : '先设置智能体'}</button>}
      {!editing && teams.length > 0 && <button className="primary" disabled={off} onClick={() => openQuick(true)}><Plus />一句话新建</button>}
    </header>
    {launchHint && (editing || quick || templates || busy) && <p role="status">{launchHint}</p>}
    {quick && <Modal title="一句话新建" close={() => { if (!busy) cancelQuick() }}>
      <div className="wf-setup plan-setup"><WorkflowSetup initialGoal={initialGoal} saved={saved}
        remember={draft => drafts?.set(source, draft)} assistance={{ data, send, source, previous: previous?.receipt }}
        list={list} cancel={cancelQuick} {...creation}
        unavailable={unavailable} agents={dev => agents({ mode: 'quick', source, goal: initialGoal }, dev)} notice={creationNotice} create={createQuick} /></div>
    </Modal>}
    {templates && <WorkflowEditor session={templates} close={finishTemplate} busy={busy} blocked={blocked} onBack={() => setUncertain(false)} setup={(draft, back, suspend) =>
      <WorkflowSetup draft={draft} list={list} cancel={back} {...creation} notice={creationNotice}
        saved={templates.form} changed={!!templates.previous && templates.previous !== draft}
        remember={form => { templates.form = form; templates.previous = draft }}
        unavailable={unavailable} agents={dev => agents({ mode: 'templates', resume: { ...templates, editor: suspend() } }, dev)}
        create={(fields) => submit('create', fields, (d) => { finishTemplate(); showAll(); choose(d.selected!) })} />
    } />}
    {notice && <div role="alert">{notice}{blocked && view?.preview && ' 派发预览已收起。如已确认，请先核实派发结果。'}</div>}
    {incomplete && <div role="alert">部分协作任务信息不完整，已暂时隐藏。请重新打开任务中心核对。</div>}
    {editing ? <Plan list={list} unavailable={unavailable} {...creation} hint={hint} submit={submit} created={(d) => { edit(false); showAll(); choose(d.selected!) }} cancel={cancelPlan} /> :
      !teams.length ? <div className="ac-scroll"><div className="ac-blank">
        <span className="ac-face"><ListChecks /></span>
        <h2>把第一项工作交给团队</h2>
        <p>安排开发，用同一份交付材料并行测试和复核。你可以逐轮确认派发，并在最后验收。</p>
        <div className="row">{list.length > 0 && <button className="primary" disabled={off} onClick={() => openQuick(true)}><Plus />一句话新建</button>}
          <button disabled={off} onClick={start}>{list.length ? '新建协作' : '先设置智能体'}</button></div>
        <div className="tc-guide">{jobs.map((job) => {
          const Icon = icons[job]
          return <div key={job}><Icon /><b>{names[job]}</b><small>{({ dev: '提交工作成果', qa: '验证验收条件', arch: '检查设计风险' })[job]}</small></div>
        })}</div>
      </div></div> :
        <>
          <div className="ac-search tc-search">
            <Search /><input aria-label="搜索任务标题或岗位名称" placeholder="搜索任务标题或岗位名称" value={query} onChange={(e) => setQuery(e.target.value)} />
            {query && <button type="button" className="quiet" aria-label="清空搜索" onClick={() => setQuery('')}><X /></button>}
          </div>
          <nav className="tc-tabs" aria-label="按状态筛选">
            <button aria-pressed={filter === '待我处理'} onClick={() => { choose(''); setFilter('待我处理') }}>待我处理<small>{inbox.length}</small></button>
            {filters.map((f) =>
            <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f}<small>{f === '全部' ? matches.length : matches.filter((b) => b.status === f).length}</small></button>)}</nav>
          {!view ? <div className="ac-missing">
            <p role="status">{!matches.length ? '未找到匹配的任务，请检查任务标题或岗位名称' : keywords.length ? `没有匹配的“${filter}”协作任务` : filter === '待我处理' ? '当前没有需要你处理的任务' : `没有${filter}的协作任务`}</p>
            <button type="button" onClick={showAll}>查看全部</button>
          </div> :
            <div className="ac-body">
              <div className="ac-list">{filtered.map((x) => {
                const t = tasks.get(x.id)!
                const action = items.get(x.id)?.label
                const label = filter === '待我处理' || action === '待答复' ? action : x.status
                return <button className="tc-item" key={x.id} aria-current={x === view || undefined} onClick={() => choose(x.id)}>
                  <span><small className={'mark ' + color(action === '待答复' ? '待审批' : x.status)}>{label}</small><small>{when(t.team!.closed?.at ?? x.turns.at(-1)?.at ?? t.team!.at)}</small></span>
                  <b>{t.title}</b><small>第 {x.round} 轮 · {inboxDescription(x, action)}</small>
                </button>
              })}</div>
              {tasks.get(view.id)?.team?.flow
                ? <WorkflowRun focus={focus} key={view.id} view={detail} tasks={tasks} submit={submit} open={open} off={off} data={data} notice={notice} action={items.get(view.id)?.label} />
                : <Detail focus={focus} key={view.id} view={detail} tasks={tasks} data={data} submit={submit} open={open} off={off} send={send} action={items.get(view.id)?.label} />}
            </div>}
        </>}
  </main>
}

type PlanForm = { title: string; goal: string; note: string; checks: string; limit: number; clean: boolean; picked: Record<'dev' | 'qa' | 'arch', string> }
const planKey = 'team-plan'
function Plan({ list, unavailable, off, pending, hint, submit, created, cancel }: {
  unavailable: Map<string, string>
  list: AgentProfile[]; off: boolean; pending: boolean; hint: string; submit: Submit; created: (d: Data) => void; cancel: () => void
}) {
  // 切到别的页面、返回或取消都不清空，再打开时接着填。
  const { saved, forget } = useSavedDraft<PlanForm>(planKey)
  const ready = list.filter(a => !unavailable.get(a.id))
  const [initial] = useState<PlanForm>(() => ({ title: '', goal: '', note: '', checks: '', limit: 1, clean: false, picked: suggest(ready) }))
  const start = saved ?? initial
  const [title, setTitle] = useState(start.title)
  const [goal, setGoal] = useState(start.goal)
  const [note, setNote] = useState(start.note)
  const [checks, setChecks] = useState(start.checks)
  const [limit, setLimit] = useState(start.limit)
  const [clean, useHead] = useState(start.clean)
  // 草稿里的岗位可能已经停用或移除，留空让用户重新选。
  const [picked, set] = useState(() => Object.fromEntries(jobs.map((job) =>
    [job, list.some((a) => a.id === start.picked[job]) ? start.picked[job] : ''])) as PlanForm['picked'])
  useFormDraft<PlanForm>(planKey, { title, goal, note, checks, limit, clean, picked }, initial)
  const clear = () => {
    setTitle(''); setGoal(''); setNote(''); setChecks(''); setLimit(initial.limit); useHead(false); set(initial.picked)
    forget()
  }
  const dev = ready.find(a => a.id === picked.dev)
  const restricted = jobs.some(job => picked[job] && !ready.some(a => a.id === picked[job]))
  const conditions = checks.split('\n').map((s) => s.trim()).filter(Boolean)
  const lengths = teamLimits(title, goal, conditions, note)
  const valid = dev && !restricted && !lengths.message && title.trim() && goal.trim() && conditions.length
  const create = () => {
    if (off || !valid) return
    const people = Object.fromEntries(jobs.flatMap((role) => {
      const a = list.find((p) => p.id === picked[role])
      return a ? [[role, { id: a.id, rev: a.rev }]] : []
    }))
    submit('create', { title, goal, note, conditions, limit, people, withoutChanges: clean }, (d) => { dropDraft(planKey); created(d) }, () => dropDraft(planKey))
  }
  return <>
    <div className="ac-scroll"><div className="ac-editor tc-plan">
      {saved && <p className="row" role="status">已恢复上次没有创建的内容。<button className="link" disabled={off} onClick={clear}>清空重填</button></p>}
      <section>
        <label>任务名称<input readOnly={off} value={title} {...lengths.field('title')} onChange={(e) => setTitle(e.target.value)} placeholder="例如，订单明细导出" /></label>
        <label>需求<textarea readOnly={off} rows={3} value={goal} {...lengths.field('goal')} onChange={(e) => setGoal(e.target.value)} placeholder="让团队完成什么工作，交付哪些文件？" /></label>
        <label>验收条件<span className="muted">每行一条，最多 10 条，每条 300 字</span>
          <textarea readOnly={off} value={checks} rows={3} {...lengths.field('checks')} onChange={(e) => setChecks(e.target.value)} placeholder={'按筛选条件导出 CSV\n空订单也能导出表头'} /></label>
        <label>约束与参考文件（可选）<textarea readOnly={off} rows={2} value={note} {...lengths.field('note')} onChange={(e) => setNote(e.target.value)} placeholder="可写项目内相对路径、兼容要求及禁止事项" /></label>
        {lengths.message && <p className="conflict" id="team-limit" role="alert">{lengths.message}。请缩短后再创建。</p>}
      </section>
      <section>
        <div className="row"><h3>分配岗位</h3><button className="quiet end" disabled={off} onClick={() => set(suggest(list))}>重新推荐</button></div>
        <div className="tc-picks">{jobs.map((job) => <label key={job}>{names[job]}
          <select disabled={off} value={picked[job]} onChange={(e) => {
            const id = e.target.value
            const next = { ...picked, [job]: id }
            if (job === 'dev') {
              const dir = list.find((x) => x.id === id)?.directory
              for (const j of ['qa', 'arch'] as const) {
                const a = list.find((x) => x.id === next[j])
                if (a && (a.id === id || (a.directory && a.directory !== dir))) next[j] = ''
              }
            }
            set(next)
          }}>
            <option value="">{job === 'dev' ? '选择开发岗位' : '不安排'}</option>
            {list.map((a) => {
              const reason = unavailable.get(a.id)
              const taken = job !== 'dev' && jobs.some((other) => other !== job && picked[other] === a.id)
              const mismatch = job !== 'dev' && !!a.directory && a.directory !== dev?.directory
              return <option key={a.id} value={a.id} disabled={!!reason || taken || mismatch}>{a.name}{reason ? '（' + reason + '）' : ''}</option>
            })}
          </select>
        </label>)}</div>
        {(!ready.length || restricted) && <p role="status">当前岗位尚不可用，请在成员页检查模型和工作目录，再选择可用岗位。</p>}
        <small>按现有岗位推荐，可手动调整。测试和架构只读，限同一项目或独立空间。未指定的岗位将跳过。</small>
        {dev && <div className="tc-directory"><GitBranch />{dev.directory || '独立对话空间'} · {dev.access === 'write' ? '可写独立工作树' : '只读，无法修改代码'}</div>}
        {dev && !dev.plain && <label className="tc-check"><input type="checkbox" disabled={off} checked={clean} onChange={(e) => useHead(e.target.checked)} />源仓库有未提交改动时，仅基于 HEAD 创建工作树</label>}
        <label>返工上限<select disabled={off} value={limit} onChange={(e) => setLimit(Number(e.target.value))}>{[0, 1, 2, 3].map((v) => <option value={v} key={v}>{v ? v + ' 轮' : '不返工'}</option>)}</select></label>
      </section>
    </div></div>
    <div className="ac-footer"><small className="grow">{hint || '仅在本机建任务，确认派发后才调用模型。'}</small><button disabled={pending} onClick={cancel}>取消</button>
      <button className="primary" disabled={off || !valid} onClick={create}>生成计划<ChevronRight /></button></div>
  </>
}

const prepTitles = { qa: '待核实用例', arch: '架构风险' }
const prepStates = { sending: '准备中', ready: '待核实', unknown: '结果未知', failed: '请求失败' }

function PreparationList({ records, submit, disabled }: { records: Preparation[]; submit: Submit; disabled: boolean }) {
  const [confirm, setConfirm] = useState<{ id: string; role: 'qa' | 'arch' }>()
  const chosen = records.find((r) => r.id === confirm?.id)?.items.find((p) => p.role === confirm?.role)
  const [current, ...past] = [...records].reverse()
  const contents = (record: Preparation) => <div className="tc-prep-grid">
    {record.items.map((p) => {
      const Icon = icons[p.role]
      const price = money(p.usage)
      return <div key={p.role}>
        <div className="row"><Icon /><b>{prepTitles[p.role]}</b><small className="end">{prepStates[p.status]}</small></div>
        {p.summary && <ul>{p.summary.split('\n').map((s, i) => <li key={i}>{s}</li>)}</ul>}
        {p.error && <p role="status">{p.error}。不会自动重发。</p>}
        {p.status === 'unknown' && (p.archived ? <small>已人工核实并归档 · {when(p.archived)}</small> :
          <button disabled={disabled} onClick={() => setConfirm({ id: record.id, role: p.role })}>核实并归档 · {prepTitles[p.role]}</button>)}
        <details><summary>{p.title}{p.ended && ' · ' + ((p.ended - p.consumed) / 1000).toFixed(1) + ' 秒'}</summary>
          <small>{when(p.consumed)} · {p.detail}</small>
          <small title={price?.title}>输入 {tokens(p.usage?.input)} / 输出 {tokens(p.usage?.output)} tokens · {price?.text ?? '金额未知'}</small>
        </details>
      </div>
    })}
  </div>
  if (!current) return null
  if (current.expired) past.unshift(current)
  return <section className="tc-prep">
    <div className="row"><h3>提前准备</h3><span className="mark">仅供参考 · 未执行</span></div>
    {!current.expired && contents(current)}
    <small>仅依据本次需求，不读取代码。交付后须针对实际版本独立复验。</small>
    {past.map((p) => <details key={p.id}>
      <summary>第 {p.round} 轮 · {when(p.items[0].consumed)} · 已过期，勿沿用
        {p.items.some((x) => x.status === 'unknown' && !x.archived) && ' · 账单待核实'}</summary>
      {contents(p)}
    </details>)}
    {confirm && chosen?.status === 'unknown' && !chosen.archived && <Modal title="核实准备请求" close={() => setConfirm(undefined)}>
      <b>{chosen.title} · {when(chosen.consumed)}</b><p>{chosen.detail}</p>
      <p>请先向服务商核实这次请求的结果和账单。归档只解除这笔请求对回收预览的限制，保留原记录，不重发、撤销或删除工作树。</p>
      <div className="actions"><button onClick={() => setConfirm(undefined)}>取消</button>
        <button className="primary" disabled={disabled} onClick={() => submit('archive-preparation',
          { record: confirm.id, role: confirm.role, confirm: true }, () => setConfirm(undefined))}>已核实，确认归档</button></div>
    </Modal>}
  </section>
}

function Detail({ focus, view, tasks, data, submit, open, off, send, action }: {
  focus?: boolean
  action?: string
  send: Command
  view: TeamView; tasks: Map<string, Task>; data: Data; submit: Submit; open: (id: string, destination?: 'chat') => void; off: boolean
}) {
  const parent = tasks.get(view.id)!
  const team = parent.team!
  const v = parent.versions.at(-1)!
  const files = [...v.diff, ...(v.untracked ?? []).map((x) => ({ ...x, layer: '新文件' }))]
  const [to, target] = useState<Job | ''>('')
  const [decision, decide] = useState<'accept' | 'close'>()
  const [selection, pick] = useState<{ version: number; files: number[] }>()
  const selected = selection?.version === parent.versions.length ? selection.files : v.diff.map((_, i) => i)
  const { stage, turns, preview } = view
  const scope = useReviewScope(view)
  const followUp = stage === 'check' && scope.kind !== 'first' && (action === '待核实' || action === '待答复')
  const replying = scope.kind === 'reply' || (followUp && action === '待答复')
  const reply = useReplyDraft(scope.plan, tasks, data, submit, to)
  const { text, change } = reply
  const partial = !to && partialReply(parent, scope.plan)
  const needsText = !!to || stage === 'reply' || replying
  const checkHint = followUp && Array.isArray(scope.plan.roles)
    ? '本次复验仅发给' + scope.plan.roles.map(role => names[role]).join('、') + '。' +
      (replying ? (focus ? '' : '有提问待答复，请在下方补充说明。') : '请先核对上次对话和账单。') + '确认后可能再次计费。'
    : ''
  const stepLabel = followUp ? (replying ? '预览复验答复' : '预览复验重试') : stages[stage]
  const [chosen, setChosen] = useState<Partial<Record<Job, number>>>({})
  const candidates = team.people.filter((p) => p.role !== 'dev').map((p) => ({
    role: p.role, agent: data.agents?.find((a) => a.id === p.id && a.enabled && a.version === p.version && a.executor.kind === 'api'),
  }))
  const canPrepare = !to && (['dev', 'repair', 'retry', 'reply'].includes(stage) || (stage === 'accept' && view.round <= team.limit))
  const prepareRoles = canPrepare ? candidates.filter((p) => p.agent && chosen[p.role] === p.agent.rev).map((p) => p.role) : []
  const requests = preview?.preparation?.requests ?? []
  const live = turns.filter((x) => x.active)
  const member = (role: Job) => team.people.find((x) => x.role === role)!
  const ops = new Map(turns.map((x) => {
    const t = tasks.get(x.task)!
    return [x.id, x.active ? t.op! : t.operations.find((o) => o.id === x.id)!]
  }))
  const records = parent.preparations ?? []
  const total = totalMoney([...ops.values(), ...records.flatMap((r) => r.items)])
  const box = useRef<HTMLTextAreaElement>(null)
  const prepare = () => {
    if (!to && stage === 'accept') decide('accept')
    else reply.prepare(to ? 'ask' : 'prepare', { role: to, text, files: selected, prepareRoles, reviewScope: to ? undefined : scope.kind })
  }
  const disabled = off || !!live.length
  const tooLong = text.length > 1600
  const [replacement, replace] = useState<{ id: string; rev: string; forward: boolean }>()
  // 只记来源编号，填入时重新取当前展示的回复。改稿、换接收方或任务变化后取消替换。
  const source = replacement && replacement.rev === view.rev && !disabled && !team.closed
    ? turns.find((x) => x.id === replacement.id && x.summary) : undefined
  const other = (role: Job) => team.people.find((p) => p.role !== role)
  useEffect(() => { if (replacement && !source) replace(undefined) }, [replacement, source])
  function quote(x: TeamView['turns'][number], forward: boolean, confirmed = false) {
    if (disabled || !x.summary) return
    const destination = reply.read(forward ? other(x.role)?.role ?? to : x.role)
    if (!confirmed && (text || destination)) {
      replace({ id: x.id, rev: view.rev, forward })
    } else {
      const title = member(x.role).title
      if (forward) {
        const recipient = other(x.role)
        if (!recipient) return
        target(recipient.role)
        change('来自 @' + title + ' 的回复\n' + x.summary, recipient.role)
      } else {
        const excerpt = Array.from(x.summary).slice(0, 200).join('')
        target(x.role)
        change('回复 @' + title + ' 关于“' + excerpt + (excerpt === x.summary ? '' : '…（节选）') + '”\n', x.role)
      }
      replace(undefined)
    }
    box.current?.focus()
  }
  const reset = () => { target(''); decide(undefined); pick(undefined); setChosen({}) }
  const confirm = () => reply.approve(reset)
  const cancel = () => !off && submit('cancel', { preview: preview!.id }, () => setChosen({}))
  const background = <>
    <div className="row"><span className={'mark ' + color(view.status)}>{replying ? '待答复' : followUp ? action : view.status}</span><small>第 {view.round} 轮 · 最多返工 {team.limit} 轮</small>
      <Delivery task={parent} view={view} disabled={off} sendBack={(body, teamRev) =>
        submit(stage === 'accept' ? 'return' : 'prepare', { text: body, teamRev, feedback: { version: parent.versions.length, hash: v.hash, round: view.round } })} />
      <HandoffButton task={parent} send={send} disabled={off || !!preview} />
      {!team.closed && !live.length && <button className="quiet end" disabled={off} onClick={() => decide('close')}>终止任务</button>}</div>
    <h2>{parent.title}</h2>
    <p className="tc-copy">{parent.goal}</p>
    {team.note && <p className="tc-copy muted">约束 · {team.note}</p>}
    <ol>{parent.conditions?.map((c) => <li key={c.id}>{c.text}</li>)}</ol>
    <div className="tc-people">{team.people.map((p) => {
      const Icon = icons[p.role]
      const last = [...turns].reverse().find((x) => x.role === p.role && x.kind !== 'ask' && !x.skipped && x.round === view.round)
      return <div key={p.id}><span className="row"><Icon />{names[p.role]}</span><b>{p.title}</b>
        <small>{p.access === 'write' ? '可写' : '只读'} · {last?.verdict ?? last?.phase ?? '等待派发'}</small></div>
    })}</div>
  </>
  return <div className="ac-scroll"><div className={'ac-details tc-detail' + (focus ? ' answer-focus' : '')}>
    {!focus && background}
    <div className="tc-next">
      <div className="row" role="status">
        {focus ? <b className="focus-name" title={parent.title}>{parent.title}</b> : <b>{scope.mixed ? '分开确认本轮复验' : inboxDescription(view, action)}</b>}
        <small className="end" title={v.hash}>{focus && '待答复 · 第 ' + view.round + ' 轮 · '}v1.{parent.versions.length} · {v.hash.slice(0, 8)}</small>
      </div>
      {!focus && !to && <ReviewChoices task={parent} view={view} scope={scope} disabled={disabled || !!preview} />}
      {(focus || (!to && scope.kind === 'reply')) && <ReplyQuestions task={parent} view={scope.plan} open={open} disabled={disabled || !!preview} />}
      {parent.issue && <p>{parent.issue}</p>}
      <StaleMembers team={team} view={view} off={off || !!preview} submit={submit} />
      <RoundLimit task={parent} view={view} off={disabled || !!preview} outage={data.outage} submit={submit} />
      {live.some((x) => x.phase === '等待进程组退出') && <small>回执已保存。进程全部退出后，系统会自动核对交付版本。</small>}
      {live.map((x) => <button key={x.id} disabled={off} onClick={() => open(x.task, 'chat')}>{member(x.role).title} · {
        x.pending ? '查看审批请求' : x.phase === '等待进程组退出' ? '查看收尾进度' :
        /未知|核实|失联/.test(x.phase) ? '核实执行结果' : '查看运行 / 停止'
      }<ArrowUpRight /></button>)}
      {!live.length && !team.closed && <>
        {stage === 'retry' && <small>先查看对话，核实是否已经写入或计费。重试仍在本轮，须重新确认费用。</small>}
        {!to && checkHint && <small>{checkHint}</small>}
        {stage === 'check' && files.length > 0 && <ReviewFiles files={files} tracked={v.diff.length} selected={selected}
          change={(files) => pick({ version: parent.versions.length, files })} />}
        {canPrepare && candidates.length > 0 && <div className="tc-prep-pick">
          <div className="row"><b>{stage === 'accept' ? '返工时同步准备' : '开发时同步准备'}</b>
            {candidates.map(({ role, agent }) => <label key={role}>
              <input type="checkbox" disabled={disabled || !agent} checked={prepareRoles.includes(role)}
                onChange={(e) => setChosen({ ...chosen, [role]: e.target.checked ? agent?.rev : undefined })} />
              {role === 'qa' ? '测试用例' : '架构风险'}{!agent && '（需启用原 API 岗位）'}
            </label>)}
          </div>
          <small>可选 · 每岗额外请求一次，仅发送需求与本次补充。不会执行测试或读取文件。</small>
        </div>}
        {partial && <details><summary>查看上次双岗答复（仅供复制）</summary><p className="tc-copy">{partial}</p></details>}
        <div className="tc-compose">
          <select aria-label="消息接收方" value={to} onChange={(e) => { replace(undefined); target(e.target.value as Job | '') }}>
            <option value="">当前步骤</option>
            {team.people.map((p) => <option value={p.role} key={p.id}>@{p.title}</option>)}
          </select>
          <textarea ref={box} rows={2} aria-invalid={tooLong || undefined} value={text}
            onChange={(e) => { replace(undefined); change(e.target.value) }}
            placeholder={to ? '仅发送这条消息，独立只读咨询' : replying ? '填写给复验岗位的答复' : stage === 'reply' ? '答复开发提出的问题' : stage === 'accept' ? view.round <= team.limit ? '填写返工要求，或选择 @ 岗位单独提问' : '已到返工上限，可先追加一轮，或选择 @ 岗位单独提问' : stage === 'limit' ? '先在上方决定下一步，也可以选择 @ 岗位单独提问' : '补充要求，或选择 @ 岗位单独提问'} />
        </div>
        {source && replacement && <div role="alert" className="row">
          <span className="tc-copy">{replacement.forward
            ? '把 @' + member(source.role).title + ' 的回复转给 @' + other(source.role)?.title
            : '回复 @' + member(source.role).title}，替换未发送的内容？</span>
          <button onClick={() => replace(undefined)}>保留原稿</button>
          <button onClick={() => quote(source, replacement.forward, true)}>替换原稿</button>
        </div>}
        {tooLong && <p role="alert" className="conflict">当前 {text.length} / 1600，请缩短内容后再预览。</p>}
        <div className="row">
          {!to && stage === 'accept' && view.round <= team.limit ?
            <button disabled={disabled || !!source || tooLong || !text.trim()} onClick={() => reply.prepare('return', { text, prepareRoles })}>预览返工要求</button> : <small>外发前可核对内容与接收方</small>}
          <button className="end primary" disabled={disabled || !!source || tooLong || (!to && (!stage || stage === 'limit')) || (needsText && !text.trim())} onClick={prepare}>
            {stage === 'accept' && !to ? <Check /> : <Send />}{to ? '预览消息' : stepLabel || (stage === 'limit' ? '等待你决定' : '请选择岗位')}</button></div>
      </>}
      {team.closed && <small>{when(team.closed.at)} · v1.{team.closed.version} · {team.closed.accepted ? '人工验收，代码尚未合并' : '已终止，保留工作记录'}</small>}
    </div>
    {focus && <details className="answer-background"><summary>任务背景、验收条件与岗位</summary>{background}</details>}
    <PreparationList records={records} submit={submit} disabled={disabled || !!preview} />
    <section>
      <div className="row"><h3>交付文件</h3><button className="quiet end" onClick={() => open(parent.id)} disabled={off}>打开工作区<ArrowUpRight /></button></div>
      {parent.repo.workspace && <small>{parent.repo.workspace}</small>}
      {v.truncated && <p>差异过长，仅显示部分内容。</p>}
      {files.map((f, i) => <details key={i}><summary><Files />{f.file} · {f.layer}</summary><pre>{f.text || '没有可预览的文本差异'}</pre></details>)}
      {!files.length && <p className="muted">{parent.repo.plain ? '文字交付见时间线' : '暂时没有文件变更'}</p>}
    </section>
    <section>
      <div className="row"><h3>协作记录</h3><small className="end" title={total?.title}>{total?.text ?? '暂无费用记录'}</small></div>
      <div className="tc-line">
        {team.closed && <div><b>{team.closed.accepted ? '负责人验收' : '负责人终止'}</b> · {when(team.closed.at)}</div>}
        <Overrules task={parent} />
        {[...turns].reverse().map((x) => {
          const op = ops.get(x.id)!
          const price = money(op.usage)
          return <div key={x.id}>
            <div className="row"><b>{member(x.role).title}</b><small>第 {x.round} 轮 · {x.kind === 'ask' ? '咨询' : x.verdict || x.phase}{x.overruled && ' · 未采纳'}</small>
              <button className="quiet end" disabled={off} onClick={() => open(x.task, 'chat')}>对话<ArrowUpRight /></button></div>
            {x.skipped ? <small>{when(x.at)} · v1.{x.version} · 未派发</small> :
              <small title={price?.title}>{when(x.at)} · v1.{x.version} · {op.ended ? ((op.ended - x.at) / 1000).toFixed(1) + ' 秒' : x.phase} · 输入 {tokens(op.usage?.input, op.usage?.estimated)} / 输出 {tokens(op.usage?.output, op.usage?.estimated)} tokens · {price?.text || '金额未知'}</small>}
            <details><summary>{x.skipped ? '预览内容' : '发出的内容'}</summary><pre>{x.text}</pre></details>
            {x.summary && <><small>模型回复 · 执行证据请查看对话</small><p className="tc-copy">{x.summary}</p></>}
            {!!op.decisions?.length && <small>操作审批 {op.decisions.length} 次 · 已批准 {op.decisions.filter((d) => d.approved).length} 次 · 收到结果 {op.decisions.filter((d) => d.results?.length).length} 次</small>}
            {x.summary && !team.closed && !live.length && <div className="row">
              <button className="quiet" disabled={disabled} onClick={() => quote(x, false)}>回复</button>
              {team.people.length > 1 && <button className="quiet" disabled={disabled} onClick={() => quote(x, true)}>转发给其他岗位</button>}
            </div>}
          </div>
        })}
        <div><b>创建协作计划</b> · {when(team.at)}</div>
      </div>
    </section>
    {preview && <Modal title={'核对派发 · 第 ' + preview.round + ' 轮'} close={cancel}>
      <div className="tc-consent">
        <p><ReviewNotice task={parent} view={view} />
          {!preview.reviewScope && preview.kind === 'check' && followUp && <strong>这是本轮补验，可能再次计费。请核对上次结果和账单。</strong>}
          费用未知，按各自服务计费。本次授权 {preview.packets.length} 个岗位各运行一轮，每轮可能多次请求模型。
          {requests.length > 0 && <strong>另有 {requests.length} 次只读准备请求，随开发启动，可能单独计费。</strong>}</p>
        {preview.packets.map((p) => {
          const a = member(p.role)
          const agent = data.agents?.find((x) => x.id === a.id)
          return <div key={p.role}>
            <b>{a.title} · {p.access === 'write' ? '允许改代码' : '只读'}</b>
            <small>{a.detail} · {a.project ? parent.repo.workspace : '独立空间'} · 正文 {p.bytes} 字节</small>
            <small>包含岗位提示词{agent?.skills.length ? '和技能 ' + agent.skills.map((x) => x.title).join('、') : ''}。{preview.kind === 'dev' && parent.operations.length > 0 ? '开发续接会带上原对话。' : ''}可按岗位权限读取文件。</small>
            <details open><summary>本次正文</summary><pre>{p.text}</pre></details>
          </div>
        })}
        {requests.map((p) => <div key={p.role}>
          <b>{p.title} · {prepTitles[p.role]}</b>
          <small>{p.detail} · {p.bytes} 字节 · 仅限一次纯文本请求，不带工具、文件或对话历史</small>
          <details open><summary>完整请求正文</summary><pre>{p.body}</pre></details>
        </div>)}
      </div>
      <div className="actions"><button disabled={off} onClick={cancel}>取消</button>
        <button className="primary" disabled={off} onClick={confirm}>{requests.length ? '确认开发及 ' + requests.length + ' 次准备' : preview.packets.length > 1 ? '确认并行派发' : '确认派发'}</button></div>
    </Modal>}
    {decision && <TeamDecision task={parent} view={view} off={disabled} outage={data.outage}
      title={decision === 'accept' ? '验收当前版本' : '终止任务'} label={decision === 'accept' ? '记录验收' : '确认终止'}
      close={() => decide(undefined)} confirm={({ teamRev }) => submit(decision, { teamRev }, reset)}>
      {decision === 'accept' && turns.filter((x) => x.overruled && x.round === view.round).map((x) =>
        <p key={x.id}>{member(x.role).title} 的返工意见没有采纳 · {x.overruled}</p>)}
      <p>{decision === 'accept' ? '请核实岗位报告和产物。验收只记录结论，不会提交、合并或推送代码。' : '终止后不能继续派发，工作树与历史记录会保留。'}</p>
    </TeamDecision>}
  </div></div>
}
