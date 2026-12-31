import { useEffect, useState } from 'react'
import { ArrowUpRight, Check, ChevronRight, GitBranch, RotateCcw, Send } from 'lucide-react'
import type { AgentProfile, Data, Job, Task, TeamView, Turn } from './model'
import { PlanAdvice, type PlanDraft } from './plan-advice'
import { analyze, type Workflow } from './workflow-plan'
import { roleNames } from './workflow-library'
import { Diagram, labelOf } from './workflow-editor'
import { money, tokens, totalMoney } from './usage'
import { Modal } from './views'
import { Delivery } from './delivery'
import { TeamDecision } from './team-decision'
import { when } from './sidebar'
import { partialReply } from './reply-draft'
import { useReplyDraft, type Submit } from './use-reply-draft'
import { ReviewChoices, ReviewNotice, useReviewScope } from './review-scope'
import { ReplyQuestions } from './reply-questions'
import { ReviewFiles } from './task-center-files'
import { StaleMembers } from './stale-members'
import { Overrules, RoundLimit } from './round-limit'
import { quickPlans, recommend, roleOrder, suggestFlow, suggestTitle, teamLimits, usable } from './quick-task'

export function WorkflowSetup({ unavailable, initialGoal = '', changed, saved, remember, assistance, draft: template, list, off, pending, create, cancel, notice, agents }: {
  changed?: boolean; saved?: PlanDraft; remember?: (state: PlanDraft) => void; assistance?: { data: Data; send: import('./model').Command; source?: string; previous?: PlanDraft['receipt'] }
  initialGoal?: string; draft?: Workflow; list: AgentProfile[]; off: boolean; pending: boolean; create: (fields: Record<string, unknown>) => void
  cancel: () => void; notice?: string; unavailable?: Map<string, string>; agents: (developer?: boolean) => void
}) {
  const available = (a: AgentProfile) => usable(a) && !unavailable?.get(a.id)
  const [choice, choose] = useState<Workflow | undefined>(() => quickPlans.find(p => p.name === saved?.choice))
  const [goal, describe] = useState(saved?.goal ?? initialGoal)
  const [edited, rename] = useState<string | undefined>(saved?.edited)
  const [manual, pick] = useState<Partial<Record<Job, string>>>(() => {
    if (!template) return saved?.manual ?? {}
    const kept: Partial<Record<Job, string>> = {}
    for (const role of roleOrder) {
      if (!template.nodes.some(n => n.roles.includes(role))) continue
      const previous = saved?.assigned?.[role]
      // 自动推荐的岗位也可能在补岗期间被换掉。找不到原版本时置空，等待用户重新选择。
      if (previous) kept[role] = list.some(a => a.id === previous.id && available(a) && a.rev === previous.rev) ? previous.id : ''
      else if (saved?.manual[role] !== undefined) kept[role] = ''
    }
    return kept
  })
  const [recheck] = useState(() => changed || roleOrder.some(r => saved?.assigned?.[r] && !manual[r]))
  const draft = template ?? choice ?? suggestFlow(goal)
  const title = edited ?? template?.name ?? suggestTitle(goal)
  const roles = roleOrder.filter((r) => draft.nodes.some((n) => n.roles.includes(r)))
  const picked = recommend(roles, list.filter(available), manual)
  const [criteria, setCriteria] = useState(saved?.criteria ?? '')
  const [checksOpen, expandChecks] = useState(!!saved?.criteria)
  const [receipt, submitted] = useState(assistance?.previous)
  const [clean, useHead] = useState(false)
  const [limit, setLimit] = useState(saved?.limit ?? 1)
  useEffect(() => {
    // 只保留已提交请求的关联信息。一次性预览、批准和忽略未提交修改的勾选都不恢复。
    const assigned: PlanDraft['assigned'] = {}
    if (template) for (const role of roles) {
      const agent = list.find(a => a.id === picked[role] && available(a))
      if (agent) assigned[role] = { id: agent.id, rev: agent.rev }
    }
    remember?.({ goal, original: initialGoal, choice: choice?.name, edited, criteria, manual, limit, receipt, assigned })
  }, [goal, initialGoal, choice, edited, criteria, manual, limit, receipt])
  const assigned = (r: Job) => list.find((a) => a.id === picked[r] && available(a))
  const lead = roles.includes('dev') ? assigned('dev') : roles.map(assigned).find((a) => a?.directory)
  const checks = criteria.split('\n').map((c) => c.trim()).filter(Boolean)
  const missing = roles.filter((r) => !assigned(r))
  const waitingForDev = roles.includes('dev') && !lead
  const mismatch = !waitingForDev && roles.some((r) => assigned(r)?.directory && lead?.directory !== assigned(r)?.directory)
  const noWriter = !template && roles.includes('dev') && assigned('dev')?.access !== 'write'
  const lengths = teamLimits(title, goal, checks)
  const advising = assistance?.data.advice?.status === 'sending'
  const ready = !advising && !lengths.message && title.trim() && goal.trim() && !missing.length && !mismatch && !noWriter
  function submit() {
    if (!ready || off) return
    const people = Object.fromEntries(roles.map((r) => [r, { id: assigned(r)!.id, rev: assigned(r)!.rev }]))
    create({ title, goal, people, limit, workflow: draft, withoutChanges: clean,
      conditions: checks.length ? checks : ['逐项核对任务需求，说明实际结果和未验证项'] })
  }
  const nameInput = <label>任务名称<input type="text" readOnly={off} value={title} {...lengths.field('title')} onChange={(e) => rename(e.target.value)} /></label>
  const bindings = <div className="wf-bind">{roles.map((r) => <label key={r}>{roleNames[r]}
      <select disabled={off} value={assigned(r)?.id ?? ''} onChange={(e) => { pick({ ...manual, [r]: e.target.value }); useHead(false) }}>
        <option value="">选择智能体</option>
        {list.map((a) => <option key={a.id} value={a.id} disabled={!available(a) || roles.some((k) => k !== r && picked[k] === a.id)}>
          {a.name}{!available(a) ? '（' + (unavailable?.get(a.id) || '不可用') + '）' : a.directory ? ' · ' + a.directory.split('/').pop() : ''}</option>)}
      </select>
      <small>{assigned(r)?.executor.model || (assigned(r)?.executor.kind === 'cli' ? 'Codex CLI' : assigned(r) ? '沿用岗位模型' : '尚未选择')}</small>
    </label>)}</div>
  const quick = !template
  const active = !!goal.trim() || !!template
  const editable = missing.length > 0 || mismatch || noWriter
  const plainProject = assistance?.data.tasks?.some(t => t.id === assistance.source && t.repo?.plain)
  const issue = list.find(a => unavailable?.get(a.id))
  const help = (missing.length > 0 || noWriter) && <div className="plan-help">
    <div className="row plan-missing">
      <small>{missing.length ? '还需选择' + missing.map(r => roleNames[r]).join('、') + '，每个岗位使用不同智能体。' : '请核对开发岗的写入权限。'}</small>
      {missing.includes('dev') && <button disabled={off} onClick={() => agents(true)}>补充开发岗</button>}
      <button className="quiet end" disabled={off} onClick={() => agents()}>智能体中心<ArrowUpRight /></button>
    </div>
    {plainProject && <small>原文件夹只支持项目对话。协作请绑定已有提交的 Git 仓库，或使用独立空间讨论。</small>}
    {missing.length > 0 && issue && <small>{issue.name} 暂不可用 · {unavailable?.get(issue.id)}</small>}
    {noWriter && !waitingForDev && <small>开发岗需要已绑定 Git 仓库的写入权限，也可以改为只读复核。</small>}
  </div>
  const project = waitingForDev ? <small><GitBranch /> 请先选择开发岗位以确定项目</small> :
    <small><GitBranch /> {lead?.directory || '独立对话空间'} · {lead?.access === 'write' && draft.nodes.some((n) => n.kind === 'step' && n.roles[0] === 'dev') ? '仅单独开发步骤可写，其他只读' : '仅只读'}</small>
  return <>
    {template && <small>{draft.name} · {draft.nodes.length} 个节点 · 建任务后固定本次流程，原模板不受影响。</small>}
    {template && recheck && <p role="status">流程或岗位有变化，已保留文字。请核对节点和接收岗位。</p>}
    {template && nameInput}
    <label>{template ? '任务需求' : '想让团队完成什么？'}<textarea aria-label="任务需求" readOnly={off} value={goal} {...lengths.field('goal')} rows={3}
      placeholder="例如，给订单导出新增备注列，保留原列顺序" onChange={(e) => { describe(e.target.value); useHead(false) }} /></label>
    {quick && assistance && <PlanAdvice {...assistance} goal={goal} disabled={off} submitted={submitted}
      apply={text => {
        setCriteria(prev => [...new Set([...prev.split('\n'), ...text.split('\n')].map(s => s.trim()).filter(Boolean))].join('\n'))
        expandChecks(true)
      }} />}
    {active && <>
    {quick ? <>
      <div className="tc-suggest" aria-label="建议流程">{quickPlans.map((plan) =>
        <button key={plan.name} disabled={off} aria-pressed={draft === plan} onClick={() => { choose(plan); useHead(false) }}>{plan.name}</button>)}
        {choice && <button className="quiet" disabled={off} onClick={() => { choose(undefined); useHead(false) }}>自动推荐</button>}
      </div>
      {help}
      <ol className="plan-path" aria-label="步骤与依赖">
        {draft.nodes.map((node, index) => {
          const writable = node.kind === 'step' && node.roles[0] === 'dev' && lead?.access === 'write'
          const before = node.needs.map(key => draft.nodes.findIndex(n => n.id === key) + 1)
          return <li key={node.id}>
            <span>{index + 1}</span>
            <div><b>{node.title}</b><small>{node.kind === 'approval' ? '负责人确认' :
              node.roles.map(role => assigned(role)?.name || '待选' + roleNames[role]).join('、')}
              {before.length > 0 && ' · 等步骤 ' + before.join('、') + ' 完成'}</small></div>
            <em>{node.kind === 'approval' ? '人工' : writable ? '可写' : '只读'}</em>
          </li>
        })}
      </ol>
      <details className="tc-adjust" open={editable || undefined}>
        <summary>调整名称和岗位 · {roles.map((r) => assigned(r)?.name ?? '待选' + roleNames[r]).join('、')}</summary>
        {nameInput}{bindings}
      </details>
    </> : <>{help}{bindings}</>}
    {mismatch && <p role="alert">请选择同一仓库的岗位，其他只读岗位也可使用独立空间。</p>}
    {project}
    <details open={checksOpen} onToggle={e => expandChecks(e.currentTarget.open)}><summary>验收条件与返工 · {checks.length ? checks.length + ' 条条件' : '默认按需求核对'}，可返工 {limit} 轮</summary>
      <textarea aria-label="验收条件" readOnly={off} value={criteria} {...lengths.field('checks')} placeholder="可选，每行一条，最多 10 条，每条 300 字" onChange={(e) => setCriteria(e.target.value)} />
      <select aria-label="返工上限" disabled={off} value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
        {[0, 1, 2, 3].map((n) => <option key={n} value={n}>允许返工 {n} 轮</option>)}
      </select>
    </details>
    {lead?.directory && <label className="row"><input type="checkbox" disabled={off} checked={clean} onChange={(e) => useHead(e.target.checked)} />若有未提交修改，仅基于 HEAD 建工作树</label>}
    </>}
    {lengths.message && <p className="conflict" id="team-limit" role="alert">{lengths.message}。请缩短后再创建。</p>}
    {notice && <p role="alert">{notice}</p>}
    <div className="actions"><small>{quick ? '创建仅保存计划，正式派发需另行确认' : '确认派发前不调用模型'}</small>
      <button disabled={pending} onClick={cancel}>{quick ? '取消' : '返回编辑'}</button>
      <button disabled={off || !ready} className="primary" onClick={submit}>{quick ? '创建并预览' : '创建工作流任务'}<ChevronRight /></button></div>
  </>
}

const labels = { ready: '待派发', blocked: '等前置', approval: '待确认', running: '执行中', retry: '待核实', rework: '需返工', done: '已完成' }
type Props = {
  focus?: boolean
  action?: string
  view: TeamView; tasks: Map<string, Task>; data: Data; off: boolean; notice?: string
  open: (id: string, destination?: 'chat') => void
  submit: Submit
}

export function WorkflowRun({ focus, view, tasks, data, off, notice, open, submit, action }: Props) {
  const parent = tasks.get(view.id)!
  const team = parent.team!
  const flow = team.flow!
  const { nodes } = flow
  const scope = useReviewScope(view)
  const { preview, round, turns, gate, next = [], rows = [] } = scope.plan
  const [selected, select] = useState('')
  const reply = useReplyDraft(scope.plan, tasks, data, submit)
  const { text: message, change: type } = reply
  const partial = partialReply(parent, scope.plan)
  const longMessage = message.length > 1200
  const [reason, changeReason] = useState('')
  const [dialog, decide] = useState<'confirm-node' | 'restart-flow' | 'close'>()
  const [choice, pick] = useState<{ version: number; files: number[] }>()
  const version = parent.versions.length
  const tip = parent.versions.at(-1)!
  const files = [...tip.diff, ...(tip.untracked ?? []).map((x) => ({ ...x, layer: '新文件' }))]
  const chosen = choice?.version === version ? choice.files : tip.diff.map((_, i) => i)
  const active = turns.filter((x) => x.active)
  const replying = scope.kind ? scope.kind === 'reply' : action === '待答复'
  const currentId = selected || gate || active[0]?.node || next[0]?.node || rows.find((r) => r.status === 'rework')?.id
  const current = nodes.find((n) => n.id === currentId) ?? nodes.at(-1)!
  const name = (id: string) => labelOf(nodes, nodes.find((n) => n.id === id)!)
  const member = (r: Job) => team.people.find((p) => p.role === r)!
  const op = (x: Turn) => x.active ? tasks.get(x.task)?.op : tasks.get(x.task)?.operations.find((o) => o.id === x.id)
  const total = totalMoney(turns.map(op))
  const states = new Map(rows.map((r) => {
    const operations = active.filter((x) => x.node === r.id)
    const unknown = operations.some((x) => /未知|核实|失联/.test(x.phase))
    const status = unknown ? '待核实' : operations.some((x) => x.pending) ? '待审批' :
      team.closed?.accepted === false && r.status !== 'done' ? '已终止' :
      r.status === 'retry' && view.reviewGroups && !view.write
        ? view.reviewGroups.filter(g => g.roles.some(role => r.pending.includes(role)))
          .map(g => g.kind === 'reply' ? '待答复' : g.kind === 'retry' ? '需重试' : '待派发').join(' / ') || labels[r.status]
        : replying && r.status === 'retry' ? '待答复' : labels[r.status]
    return [r.id, status]
  }))
  const reset = () => { changeReason(''); decide(undefined); select(''); pick(undefined) }
  const cancel = () => !off && submit('cancel', { preview: preview!.id })
  const restart = dialog === 'restart-flow'
  const finished = team.closed
  const attempts = turns.filter((x) => x.node === current.id).reverse()
  const history = flow.approvals.filter((a) => a.node === current.id)
  const input = <textarea rows={2} aria-label="本批补充" placeholder={replying ? '填写给提问岗位的答复' : '仅发送给本批岗位'} readOnly={off} aria-invalid={longMessage}
            aria-describedby={longMessage ? 'batch-limit' : undefined} value={message} onChange={(e) => type(e.target.value)} />
  const background = <>
    <div className="row"><small>{flow.title} · 第 {round} 轮 · v1.{version}</small>
      <Delivery task={parent} view={view} disabled={off} notice={notice}
        sendBack={text => { changeReason(text); decide('restart-flow') }} />
      <small className="end" title={total?.title}>{total?.text || '暂无费用记录'}</small></div>
    <h2>{parent.title}</h2>
    <details><summary>任务需求与岗位</summary>
      <p className="tc-copy">{parent.goal}</p>
      <ol>{parent.conditions?.map((c) => <li key={c.id}>{c.text}</li>)}</ol>
      {team.people.map((p) => <p key={p.id}>{roleNames[p.role]} · {p.title} · {p.detail}</p>)}
      {flow.resets.map((x) => <p key={x.round}>第 {x.round} 轮退回 · {x.reason}</p>)}
      <Overrules task={parent} />
    </details>
  </>
  return <div className="ac-scroll"><div className={'ac-details tc-detail wf-execution' + (focus ? ' answer-focus' : '')}>
    {!focus && background}
    <div className="tc-next">
      <div className="row" role="status">
        {focus ? <><b className="focus-name" title={parent.title}>{parent.title}</b><small>待答复 · 第 {round} 轮 · v1.{version}</small></> :
          <><b>{scope.mixed ? '分开确认本轮复验' : replying ? '等待你答复' : view.label}</b><small>{rows.filter((r) => r.status === 'done').length} / {nodes.length} 个节点</small></>}
        <button className="quiet end" disabled={off} onClick={() => open(parent.id)}>工作区<ArrowUpRight /></button>
      </div>
      {(!focus || scope.mixed) && <ReviewChoices task={parent} view={view} scope={scope} disabled={off || !!preview} />}
      {replying && (focus || scope.kind === 'reply') && <ReplyQuestions task={parent} view={scope.plan} open={open} disabled={off || !!preview} />}
      {parent.issue && <p role="alert">{parent.issue}</p>}
      <StaleMembers team={team} view={view} off={off || !!preview} submit={submit} />
      <RoundLimit task={parent} view={view} off={off || !!preview} outage={data.outage} notice={notice} submit={submit} />
      {active.map((x) => <button key={x.id} disabled={off} onClick={() => open(x.task, 'chat')}>
        {member(x.role).title} · {x.pending ? '处理审批' : /未知|核实|失联/.test(x.phase) ? '核实执行结果' : x.phase + ' · 查看或停止'}<ArrowUpRight /></button>)}
      {next.length > 0 && <>
        {(!focus || next.some(x => !x.retry)) && <small>{next.map((x) => name(x.node) + ' · ' + member(x.role).title).join('，')}</small>}
        {replying ? <small>{view.write && view.status === '待审批' ? '已写入但尚未交付，请先核对工作区的改动和提问。' : focus ? '' : '请核对节点里的提问。'}确认后仅发给本批提问岗，可能再次计费。</small> :
          scope.kind !== 'first' && next.some((x) => x.retry) && <small>请核对上次输出和账单。仅重试上述岗位，确认后可能再次计费。</small>}
        {!view.write && files.length > 0 && <ReviewFiles files={files} tracked={tip.diff.length} selected={chosen}
          change={(files) => pick({ version, files })} />}
        {partial && <details><summary>查看上次并行答复（仅供复制）</summary><p className="tc-copy">{partial}</p></details>}
        {focus ? input : <details key={scope.kind ?? (next.some((x) => x.retry) ? 'retry' : 'new')} open={next.some((x) => x.retry)}>
          <summary>{replying ? '填写答复' : message ? '已填写补充说明' : '补充说明（可选）'}</summary>
          {input}
        </details>}
        {longMessage && <p className="conflict" role="alert" id="batch-limit">请将本批补充缩短到 1200 个字符以内再预览。</p>}
      </>}
      {!finished && !active.length && <div className="row">
        <button className="quiet" disabled={off} onClick={() => decide('close')}>终止任务</button>
        {view.back && <button className="end" disabled={off} onClick={() => decide('restart-flow')}><RotateCcw />退回返工</button>}
        {gate && <button className="primary wf-gate" disabled={off} onClick={() => decide('confirm-node')}><Check /><span>核对 · {name(gate)}</span></button>}
        {next.length > 0 && <button className={'primary' + (view.back ? '' : ' end')} disabled={off || longMessage || (replying && !message.trim())}
          onClick={() => reply.prepare('prepare', { text: message, files: chosen, reviewScope: scope.kind })}><Send />{scope.kind === 'reply' ? '预览复验答复' : scope.kind === 'retry' ? '预览复验重试' : '预览派发'} · {next.length} 岗</button>}
      </div>}
      {finished && <small>{when(finished.at)} · {finished.accepted ? '人工验收，代码尚未合并' : '已终止，保留历史记录'}</small>}
    </div>
    {focus && background}
    <div className="wf-run-map">
      <Diagram nodes={nodes} current={current} select={select} states={states}
        plan={analyze({ version: flow.version, name: flow.title, nodes })} />
      <div className="wf-node-info">
        <h3>{name(current.id)} <small>{states.get(current.id)}</small></h3>
        <small>{current.needs.length ? '前置 · ' + current.needs.map(name).join('、') : '起点'}</small>
        {current.roles.map((r) => <p key={r}>{roleNames[r]} · {member(r).title}</p>)}
        {current.kind === 'approval' && <p>必须由负责人确认</p>}
        {history.map((a) => <p key={a.round}>第 {a.round} 轮 · v1.{a.version} · 人工确认于 {when(a.at)}</p>)}
        {attempts.map((x) => {
          const run = op(x)
          const price = money(run?.usage)
          return <div className="wf-attempt" key={x.id}>
            <b>第 {x.round} 轮 · {member(x.role).title} · {x.verdict || x.phase}{x.overruled && ' · 未采纳'}</b>
            <small>{when(x.at)} · {x.skipped ? '未派发' : run?.ended ? ((run.ended - (run.consumed ?? x.at)) / 1000).toFixed(1) + ' 秒' : x.phase}</small>
            {!x.skipped && <small title={price?.title}>输入 {tokens(run?.usage?.input, run?.usage?.estimated)} / 输出 {tokens(run?.usage?.output, run?.usage?.estimated)} tokens · {price?.text ?? '金额未知'}</small>}
            {x.summary && <p className="tc-copy">{x.summary}</p>}
            <button disabled={off} onClick={() => open(x.task, 'chat')}>查看对话<ArrowUpRight /></button>
          </div>
        })}
      </div>
    </div>
    {preview && <Modal title="核对工作流派发" close={cancel}>
      <div className="tc-consent">
        <p><ReviewNotice task={parent} view={view} />本次仅批准以下 {preview.packets.length} 个岗位各运行一轮，可能多次请求模型，费用未知。</p>
        {preview.packets.map((p) => {
          const person = member(p.role)
          const agent = data.agents?.find((a) => a.id === person.id)
          return <div key={p.role}>
            <b>{name(p.node!)} · {person.title} · {p.access === 'write' ? '允许改代码' : '只读'}</b>
            <small>{person.detail} · {person.project ? parent.repo.workspace : '独立空间'} · 正文 {p.bytes} 字节</small>
            <small>包含岗位提示词{agent?.skills.length ? '和技能 ' + agent.skills.map((s) => s.title).join('、') : ''}。{person.project && '可按权限读取工作树。'}{preview.kind === 'dev' && '开发续接会携带原对话。'}</small>
            <details open><summary>本次正文</summary><pre>{p.text}</pre></details>
          </div>
        })}
      </div>
      <div className="actions"><button disabled={off} onClick={cancel}>取消</button>
        <button className="primary" disabled={off} onClick={() => reply.approve(reset)}>
          {preview.packets.length > 1 ? '确认并行派发' : '确认派发'}</button></div>
    </Modal>}
    {dialog && <TeamDecision task={parent} view={view} off={off || (dialog === 'confirm-node' && !gate)}
      outage={data.outage} notice={notice} reason={restart ? { value: reason, change: changeReason } : undefined}
      title={restart ? '退回返工' : dialog === 'close' ? '终止任务？' : '人工确认 · ' + (gate ? name(gate) : '节点已变化')}
      label={restart ? '确认返工' : dialog === 'close' ? '确认终止' : '确认通过'} close={() => { decide(undefined); changeReason('') }}
      confirm={(target) => submit(dialog, { ...target, confirm: true, text: restart ? reason : '' }, reset)}>
      {restart ? <p>保留当前工作树和历史，所有节点从新一轮重新核实。旧批准不沿用，也不会自动派发。</p> :
        dialog === 'close' ? <p>停止后续步骤，保留工作树和历史记录。</p> :
          <div className="tc-consent"><p>通过最后一个确认点将结束并验收本任务。</p>
            {turns.filter((x) => x.round === round && !x.skipped).map((x) =>
              <div key={x.id}><b>{name(x.node!)} · {member(x.role).title} · {x.verdict || x.phase}{x.overruled && ' · 未采纳 · ' + x.overruled}</b><p className="tc-copy">{x.summary}</p></div>)}
          </div>}
    </TeamDecision>}
  </div></div>
}
