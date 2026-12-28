import type { Task, TeamView, Turn } from './model'

function lastWasQuestion(view: TeamView, node: string, role: Turn['role']) {
  // 看板按派发顺序排列。未消费的批准不覆盖上一次有效结论。
  for (let i = view.turns.length - 1; i >= 0; i--) {
    const turn = view.turns[i]
    if (turn.skipped || turn.round !== view.round || turn.node !== node || turn.role !== role) continue
    return turn.phase === '正常退出' && turn.verdict === '提问'
  }
  return false
}

function isFinalGate(view: TeamView, task: Task) {
  const done = new Set<string>()
  for (const row of view.rows ?? []) {
    if (row.id === view.gate) continue
    if (row.status !== 'done') return false
    done.add(row.id)
  }
  // 后续节点可能尚未列在看板中。除当前确认点外，流程里的节点都应已完成。
  return !task.team?.flow?.nodes?.some((node) => node.id !== view.gate && !done.has(node.id))
}

// 问题待答复时，调度器仍可能标为“复验缺少结论”。收件箱和各处通知要明确下一步。
export function inboxDescription(view: TeamView, action?: string) {
  if (action === '待答复' && (view.stage === 'check' || view.status === '失败')) return '等待你答复'
  return view.label || view.status
}

export function inboxItem(view: TeamView, task: Task): { label: string; priority: number } | null {
  if (task.team?.closed || view.status === '已完成' || view.status === '已关闭') return null

  const active = view.turns.filter((turn) => turn.active)
  if (active.some((turn) => turn.pending)) return { label: '待批准', priority: 0 }
  if (active.some((turn) => /未知|失联|核实/.test(turn.phase))) return { label: '待核实', priority: 1 }
  if (active.length || view.status === '执行中') return null

  // 普通协作首次复验和补验共用 check。只看调度器这次选中的岗位，咨询不改变正式结论。
  if (view.stage === 'check' && Array.isArray(view.roles)) {
    const remaining = new Set(view.roles)
    let question = false
    for (let i = view.turns.length - 1; i >= 0 && remaining.size; i--) {
      const turn = view.turns[i]
      if (turn.kind !== 'check' || turn.node || turn.skipped || turn.round !== view.round) continue
      if (!remaining.delete(turn.role)) continue
      if (turn.phase !== '正常退出' || turn.verdict !== '提问') return { label: '待核实', priority: 1 }
      question = true
    }
    // 混入缺失记录时不推断所有岗位都在等答复。
    if (question) return remaining.size ? { label: '待核实', priority: 1 } : { label: '待答复', priority: 2 }
  }

  // 看板将有重试项的批次标为失败。逐岗区分正常提问和需要核实的失败。
  let retryWithoutQuestion = view.stage === 'retry'
  let reply = view.stage === 'reply'
  for (const { node, role, retry } of view.next ?? []) {
    if (!retry) continue
    if (lastWasQuestion(view, node, role)) reply = true
    else retryWithoutQuestion = true
  }
  // 开发有写入但未交付时，看板允许同轮续答并标作待审批。没有明确提问时要先核实现场。
  if (retryWithoutQuestion && (view.status === '失败' || view.write)) return { label: '待核实', priority: 1 }
  if (reply) return { label: '待答复', priority: 2 }

  // back 也会出现在可派发、待验收的节点，单凭它不能判定需要返工。
  const workflowRework = view.back && (
    view.rows?.some((row) => row.status === 'rework') || /要求返工|待返工|版本已?变化/.test(view.label)
  )
  if (view.stage === 'repair' || workflowRework) return { label: '待返工', priority: 3 }
  if (view.stage === 'accept') return { label: '待验收', priority: 4 }
  if (view.gate) return { label: isFinalGate(view, task) ? '待验收' : '待确认', priority: 4 }
  if (view.preview || view.stage === 'dev' || view.stage === 'check' || view.next?.length) {
    return { label: '待派发', priority: 5 }
  }
  return null
}
