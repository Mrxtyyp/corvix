import type { Job, Task, TeamView, Turn } from './model'

// 活跃操作的“待核实”表示还没确认退出。核实退出仍未取得回复时，不能把它算成又一个在途操作。
function reviewState(turn: Turn) {
  if (turn.active) {
    if (turn.pending) return '待批准'
    if (/未知|失联|核实/.test(turn.phase)) return '待核实'
    if (/停止|等待进程组退出/.test(turn.phase)) return '收尾中'
    return '进行中'
  }
  if (turn.phase === '正常退出') {
    if (turn.verdict === '通过') return '已通过'
    if (turn.verdict === '提问') return '有提问'
    if (turn.verdict === '返工') return '需返工'
  }
  return /未知|失联|核实/.test(turn.phase) ? '结果未知' : '缺少结论'
}

// 只供收件箱展示。定位与授权仍完全使用 inboxTarget，不把同批其他人变成新的派发对象。
export function inboxProgress(task: Task, view: TeamView) {
  const team = task.team
  const version = task.versions.length
  const hash = task.versions.at(-1)?.hash
  if (!team || team.closed || task.issue || task.scanError || !hash) return
  const live = view.turns.filter(x => x.active)
  if (live.some(x => x.kind !== 'check' || x.round !== view.round)) return

  // 同一工作流可在不同节点重复使用同一岗位。只纳入当前节点，不能用上个节点的“通过”补空位。
  const nodes = new Set(live.map(x => x.node))
  if (!live.length) {
    if (team.flow) {
      for (const item of view.next ?? []) if (item.retry) nodes.add(item.node)
      const gate = team.flow.nodes.find(n => n.id === view.gate)
      if (gate?.needs.length === 1) nodes.add(gate.needs[0])
      if (!nodes.size) return
    } else if (view.stage !== 'check' && view.stage !== 'accept') return
  }

  const latest = new Map<Job, Turn>()
  for (const turn of view.turns) {
    if (turn.kind !== 'check' || turn.skipped || turn.round !== view.round) continue
    if (team.flow ? !nodes.has(turn.node) : !!turn.node) continue
    // 跨节点并发时没有共同批次编号，只展示仍在途的操作。
    if (nodes.size > 1 && !turn.active) continue
    latest.set(turn.role, turn)
  }
  if (latest.size < 2) return
  const rows = []
  for (const turn of latest.values()) {
    const member = team.people.find(p => p.role === turn.role)
    if (!member || turn.version !== version || turn.hash !== hash) return
    rows.push({ turn, title: member.title, state: reviewState(turn) })
  }
  return { rows, waiting: rows.filter(row => row.state === '待核实').length }
}
