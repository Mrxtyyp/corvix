import type { Job, Task, TeamView, Turn } from './model'

// 仅在当前渲染窗口保留原文。每次编辑产生新对象，迟到的回执不能删除后写的同文草稿。
type Target = Pick<Turn, 'node' | 'id' | 'task' | 'role' | 'kind' | 'round' | 'version' | 'hash'>
type Draft = { text: string; previewId?: string; pending?: { team: string; targets: Target[] } }
const drafts = new Map<string, Draft>()

// 同一个问题重试时跳过没有有效结论的尝试。混合复验可能同时有提问和中断。
function destinations(task: Task, view: TeamView): { node?: string; role: Job }[] {
  if (task.team?.flow) return view.next ?? []
  if (view.stage === 'check') return (view.roles ?? []).map(role => ({ role }))
  return [{ role: 'dev' }]
}

export function replyKey(task: Task, view: TeamView, to: Job | '') {
  const team = task.team
  if (!team || team.closed || task.id !== view.id) return
  const list = destinations(task, view)
  if (!list.length || (!team.flow && !view.stage && !to)) return
  const scope = team.flow ? 'flow' : ['retry', 'reply', 'dev'].includes(view.stage) ? 'dev' : view.stage
  const targets = []
  for (const { node, role } of list) {
    const person = team.people.find(p => p.role === role)
    if (!person) return
    const turn = view.turns.filter(t => t.node === node && !t.skipped && t.kind !== 'ask' &&
      t.round === view.round && t.role === role && validVerdict(t)).at(-1)
    targets.push([node, role, person.id, person.version, turn?.task, turn?.id, turn?.version, turn?.hash])
  }
  const recipient = team.people.find(p => p.role === to)
  if (to && !recipient) return
  return JSON.stringify([task.id, task.versions.length, task.versions.at(-1)?.hash, view.round,
    scope, targets.sort(), to, recipient?.id, recipient?.version])
}

function validVerdict(turn: Turn) {
  return turn.kind === 'ask' || turn.verdict === '提问' ||
    (turn.kind === 'dev' ? turn.verdict === '交付' : turn.verdict === '通过' || turn.verdict === '返工')
}

// 部分成功或一岗提出了新问题，不能把原稿直接发给变化后的目标。只给原问题的文字副本。
export function partialReply(task: Task, view: TeamView) {
  if (task.team?.closed || !task.team || (!task.team.flow && view.stage !== 'check')) return
  const current = replyKey(task, view, '')
  for (const [key, draft] of drafts) {
    const batch = draft.pending
    if (key === current || batch?.team !== view.id || batch.targets.length < 2) continue
    const latest = batch.targets.map(target => view.turns.filter(t => t.node === target.node &&
      t.kind === target.kind && t.round === view.round && t.role === target.role).at(-1))
    if (!latest.every((t, i) => t && t.id === batch.targets[i].id && !t.active)) continue
    if (!latest.some(t => t && (t.skipped || t.phase !== '正常退出' || !validVerdict(t)))) continue
    const first = view.turns.findIndex(t => t.id === batch.targets[0].id)
    const next = batch.targets.map(t => ({ node: t.node!, role: t.role, retry: true }))
    const original = { ...view, roles: next.map(t => t.role), next, turns: view.turns.slice(0, first) }
    if (first >= 0 && key === replyKey(task, original, '')) return draft.text
  }
}

export function readReply(key: string) {
  return drafts.get(key)
}

export function writeReply(key: string, text: string) {
  if (text) drafts.set(key, { text })
  else drafts.delete(key)
}

// 批准时可能尚未消费授权。只关联本次操作，切页后仍可从任务历史核实结果。
export function trackApprovedReply(task: Task, before: TeamView, to: Job | '', draft: Draft, after?: TeamView) {
  const key = replyKey(task, before, to)
  const preview = before.preview
  const kind = to ? 'ask' : task.team?.flow ? (before.write ? 'dev' : 'check') : before.stage === 'check' ? 'check' : 'dev'
  const roles = to ? [{ role: to, node: undefined }] : destinations(task, before)
  const round = !to && ['accept', 'repair'].includes(before.stage) ? before.round + 1 : before.round
  if (!key || drafts.get(key) !== draft || !preview || preview.kind !== kind ||
      !roles.length || roles.length !== preview.packets.length || !after || after.id !== task.id ||
      after.preview || after.round !== round || preview.round !== round) return
  const added = after.turns.slice(before.turns.length)
  if (added.length !== roles.length) return
  const targets: Target[] = []
  for (const { role, node } of roles) {
    const packet = preview.packets.find(p => p.role === role && p.node === node)
    const turn = added.find(t => t.role === role)
    if (!packet || !turn || turn.skipped || turn.node !== node || turn.kind !== kind || turn.round !== preview.round ||
        turn.version !== task.versions.length || turn.hash !== task.versions.at(-1)?.hash ||
        turn.text !== packet.text || before.turns.some(old => old.id === turn.id)) return
    const { id, task: taskId, round, version, hash } = turn
    targets.push({ id, task: taskId, node, role, kind, round, version, hash })
  }
  draft.pending = { team: task.id, targets }
}

export function clearCompletedReplies(view: TeamView, tasks: Map<string, Task>) {
  let cleared = false
  for (const [key, draft] of drafts) {
    if (draft.pending?.team !== view.id) continue
    const complete = draft.pending.targets.every(target => {
      const turn = view.turns.find(t => t.id === target.id && t.task === target.task)
      if (!turn || turn.active || turn.skipped || turn.node !== target.node || turn.role !== target.role ||
          turn.kind !== target.kind || turn.round !== target.round || turn.version !== target.version ||
          turn.hash !== target.hash || turn.phase !== '正常退出' || !turn.summary?.trim() || !validVerdict(turn)) return false
      // 摘要不代表交付。正式轮次还要核对有效结论和真实执行回执。
      const op = tasks.get(target.task)?.operations.find(o => o.id === target.id)
      return op?.consumed && op.ended && !op.stopping && op.phase === '正常退出' &&
        op.exit === 0 && op.toolExit === 0
    })
    if (complete) {
      drafts.delete(key)
      cleared = true
    }
  }
  return cleared
}
