import type { Job, Task, TeamView, Turn } from './model'

// 仅在当前渲染窗口保留原文。每次编辑产生新对象，迟到的回执不能删除后写的同文草稿。
type Target = Pick<Turn, 'id' | 'task' | 'role' | 'kind' | 'round' | 'version' | 'hash'>
type Draft = { text: string; previewId?: string; pending?: { team: string; targets: Target[] } }
const drafts = new Map<string, Draft>()

export function replyKey(task: Task, view: TeamView, to: Job | '') {
  const team = task.team
  if (!team || team.flow || team.closed || (view.stage !== 'reply' && view.stage !== 'retry' && view.stage !== 'check')) return
  // 已消费却中断的操作不会产生新的正式结论。沿用最近的有效问题，收到新问题就换稿。
  const dev = view.stage !== 'check'
  const roles: Job[] = dev ? ['dev'] : [...(view.roles ?? [])].sort()
  if (!roles.length) return
  const questions = []
  for (const role of roles) {
    const person = team.people.find(p => p.role === role)
    const kind = dev ? 'dev' : 'check'
    const turn = view.turns.filter(t => !t.node && !t.skipped && t.kind === kind &&
      t.round === view.round && t.role === role && validVerdict(t)).at(-1)
    if (!person || !turn || turn.phase !== '正常退出' || turn.verdict !== '提问') return
    questions.push([role, person.id, person.version, turn.task, turn.id, turn.version, turn.hash])
  }
  const recipient = team.people.find(p => p.role === to)
  return JSON.stringify([task.id, task.versions.length, task.versions.at(-1)?.hash, view.round,
    dev ? 'reply' : 'check', questions, to, recipient?.id, recipient?.version])
}

function validVerdict(turn: Turn) {
  return turn.kind === 'ask' || turn.verdict === '提问' ||
    (turn.kind === 'dev' ? turn.verdict === '交付' : turn.verdict === '通过' || turn.verdict === '返工')
}

// 只有部分岗位需要补验时，原稿只能供用户查看复制，不能主动换收件方。
export function partialReply(task: Task, view: TeamView) {
  if (view.stage !== 'check' || view.roles?.length !== 1) return
  const key = replyKey(task, { ...view, roles: ['qa', 'arch'],
    turns: view.turns.filter(t => t.verdict !== '通过') }, '')
  const draft = key && drafts.get(key)
  if (!draft || draft.pending?.targets.length !== 2) return
  const same = draft.pending.targets.every(target => {
    const latest = view.turns.filter(t => !t.node && !t.skipped && t.kind === 'check' &&
      t.role === target.role && t.round === target.round).at(-1)
    return latest?.id === target.id && !latest.active && (!validVerdict(latest) || latest.verdict === '通过')
  })
  if (same) return draft.text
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
  const kind = to ? 'ask' : before.stage === 'check' ? 'check' : 'dev'
  const roles = to ? [to] : before.roles ?? []
  if (!key || drafts.get(key) !== draft || !preview || preview.kind !== kind ||
      !roles.length || roles.length !== preview.packets.length || !after || after.id !== task.id ||
      after.preview || after.round !== before.round || preview.round !== before.round) return
  const added = after.turns.slice(before.turns.length)
  if (added.length !== roles.length) return
  const targets: Target[] = []
  for (const role of roles) {
    const packet = preview.packets.find(p => p.role === role && !p.node)
    const turn = added.find(t => t.role === role)
    if (!packet || !turn || turn.skipped || turn.node || turn.kind !== kind || turn.round !== preview.round ||
        turn.version !== task.versions.length || turn.hash !== task.versions.at(-1)?.hash ||
        turn.text !== packet.text || before.turns.some(old => old.id === turn.id)) return
    const { id, task: taskId, round, version, hash } = turn
    targets.push({ id, task: taskId, role, kind, round, version, hash })
  }
  draft.pending = { team: task.id, targets }
}

export function clearCompletedReplies(view: TeamView, tasks: Map<string, Task>) {
  let cleared = false
  for (const [key, draft] of drafts) {
    if (draft.pending?.team !== view.id) continue
    const complete = draft.pending.targets.every(target => {
      const turn = view.turns.find(t => t.id === target.id && t.task === target.task)
      if (!turn || turn.active || turn.skipped || turn.node || turn.role !== target.role ||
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
