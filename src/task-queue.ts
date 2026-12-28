import type { Data, Job, Task, TeamView, Turn } from './model'
import { analyze } from './workflow-plan'
import { inboxItem } from './task-inbox'

// 中断时请求仍在原记录里。逐岗核对，保留其他在途岗位真正待批的操作。
function displayTeam(view: TeamView, tasks: Map<string, Task>): TeamView {
  // 停止请求刚发出时没有观察记录。重开或核实后仍有占用，需要人工继续核实。
  const stopped = (x: Turn) => x.phase === '正在停止' && tasks.get(x.task)?.op?.observation
  const stale = (x: Turn) => x.active && (stopped(x) || (x.pending && /未知|核实|失联/.test(x.phase)))
  if (!view.turns.some(stale)) return view
  const turns = view.turns.map((x) => stale(x) ? { ...x, pending: false, phase: stopped(x) ? '停止后待核实' : x.phase } : x)
  if (turns.some((x) => x.active && x.pending)) return { ...view, turns }
  // 与其他待核实操作一样，沿用看板的“待审批”分类。
  return { ...view, turns, status: '待审批', label: '执行结果待核实' }
}

// 侧栏、搜索结果和待办列表共用同一份已核对的任务，不把残缺的审批计入数量。
export function taskQueue(data: Pick<Data, 'teams' | 'tasks'>) {
  const tasks = new Map(data.tasks.filter((t) => t?.id).map((t) => [t.id, t]))
  const history = new Map<string, Set<string>>()
  // 只展示能和主任务、操作记录配对的条目，避免残缺投影让整个列表崩溃或误展示审批。
  const summaries = data.teams ?? []
  const teams = summaries.filter((item) => {
    const task = item?.id && tasks.get(item.id)
    if (!task || !task.team || !Array.isArray(task.versions) || !task.versions.at(-1) || !Array.isArray(task.team.people)) return false
    const { flow, people } = task.team
    if (typeof task.title !== 'string' || !people.every((p) => p?.id && p.role && typeof p.title === 'string') ||
      !Array.isArray(item.turns) || !Array.isArray(item.next ?? []) || !Array.isArray(item.rows ?? [])) return false
    if (flow) {
      if (analyze({ version: flow.version, name: flow.title, nodes: flow.nodes }).issues.length ||
        !Array.isArray(flow.approvals) || !Array.isArray(flow.resets)) return false
      const hasNode = (id?: string) => flow.nodes.some((n) => n.id === id)
      const hasRole = (r: Job) => people.some((p) => p.role === r)
      const bound = (x: { node?: string; role: Job }) => flow.nodes.some((n) => n.id === x?.node && n.roles.includes(x.role))
      if (flow.nodes.some((n) => !n.roles.every(hasRole)) || !flow.approvals.every((a) => hasNode(a?.node)) ||
        !flow.resets.every(Boolean) || (item.gate && !flow.nodes.some((n) => n.id === item.gate && n.kind === 'approval')) ||
        !Array.isArray(item.rows) || !item.rows.every((r) => hasNode(r?.id)) ||
        !item.turns.every(bound) || !(item.next ?? []).every(bound) ||
        (item.preview && (!Array.isArray(item.preview.packets) || !item.preview.packets.every(bound)))) return false
    }
    return item.turns.every((turn) => {
      if (!turn?.id || !turn.task) return false
      const source = tasks.get(turn.task)
      if (!source) return false
      if (turn.active) return source.op?.id === turn.id
      if (!Array.isArray(source.operations)) return false
      // 侧栏也显示待办数，长任务每次投影仅索引一次已结束的操作。
      if (!history.has(source.id)) history.set(source.id, new Set(source.operations.map((op) => op?.id)))
      return history.get(source.id)!.has(turn.id)
    })
  }).map((view) => displayTeam(view, tasks)).sort((a, b) => tasks.get(b.id)!.team!.at - tasks.get(a.id)!.team!.at)
  const items = new Map<string, NonNullable<ReturnType<typeof inboxItem>>>()
  for (const view of teams) {
    const action = inboxItem(view, tasks.get(view.id)!)
    if (action) items.set(view.id, action)
  }
  const pending = teams.filter(row => items.has(row.id)).sort((a, b) => items.get(a.id)!.priority - items.get(b.id)!.priority)
  return { tasks, teams, items, pending, incomplete: teams.length < summaries.length }
}

// 点击时固定待办所属的轮次、版本、岗位及审批编号。只保存标识，避免旧按钮借用后来的批准。
export function inboxTarget(queue: ReturnType<typeof taskQueue>, id: string, view = queue.teams.find(row => row.id === id)) {
  const task = queue.tasks.get(id)
  if (!view || !task?.team) return
  const label = queue.items.get(id)?.label
  const active = view.turns.filter(t => t.active && t.round === view.round)
  const focus = label === '待批准' ? active.find(t => t.pending) :
    label === '待核实' ? active.find(t => /未知|核实|失联/.test(t.phase)) : undefined
  const op = focus && queue.tasks.get(focus.task)?.op
  const roles = focus ? [focus.role] : view.roles?.length ? view.roles : (view.next ?? []).map(n => n.role)
  const members = task.team.people.filter(p => roles.includes(p.role))
  const people = members.map(p => p.title)
  const version = task.versions.length
  const signature = JSON.stringify([id, view.rev, view.round, version, task.versions.at(-1)?.hash,
    label, view.stage, view.gate, view.preview?.id, roles, members.map(p => [p.id, p.version]),
    focus?.id, focus?.task, focus?.version, focus?.hash, op?.generation, op?.pending?.id, op?.masked, op?.phase])
  return { id, signature, task: focus?.task ?? id, direct: !!focus, reply: label === '待答复', people, version, round: view.round }
}

export type InboxTarget = NonNullable<ReturnType<typeof inboxTarget>>
export function matchesInbox(data: Data, target: InboxTarget) {
  if (data.outage || data.history || data.selected !== target.task) return false
  const next = inboxTarget(taskQueue(data), target.id)
  return next?.signature === target.signature
}
