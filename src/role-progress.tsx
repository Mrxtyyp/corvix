import { useEffect, useState } from 'react'
import { Activity, ArrowUpRight, ChevronDown } from 'lucide-react'
import type { ConsultationItem, Op, Task } from './model'
import { money, type Usage } from './usage'
import { Avatar } from './avatar'

export type Progress = {
  id: string; title: string; icon?: string; state: string; detail?: string; path?: string; task: Task
  start?: number; end?: number; live: boolean; check: boolean; usage?: Usage | null
}

// 工作树的占用只按当前操作回执判定。未确认退出时，不能用最近一次已结束的操作推断空闲。
export function operationState(op: Op, live: boolean, lost: boolean) {
  if (!live) return op.phase === '正常退出' ? '已结束' : '已结束 · ' + op.phase
  if (lost || /未知|失联|核实/.test(op.phase) || (op.stopping && op.observation)) return '待核实'
  if (op.phase === '等待进程组退出' || op.stopping) return '等待进程退出'
  if (op.pending && op.phase === '执行中') return '等批准'
  if (op.phase === '已批准' || op.phase === '已登记派发') return '排队中'
  if (op.phase === '执行中') return '执行中'
  return '待核实'
}

const unresolved = (item: ConsultationItem) => item.status === 'sending' || (item.status === 'unknown' && !item.checked)
export function consultationState(item: ConsultationItem, lost: boolean) {
  if (item.status === 'unknown') return item.checked ? '已核实 · 未获答复' : '待核实'
  if (item.status === 'sending') return lost ? '待核实' : '咨询中'
  return item.status === 'ready' ? '已答复' : '未成功'
}
export function askProgress(t: Task, item: ConsultationItem, lost: boolean): Progress {
  const state = consultationState(item, lost)
  return { id: item.id, task: t, title: item.title, icon: item.icon ?? 'bot', state, check: state === '待核实', live: state === '咨询中',
    start: item.at, end: item.ended, usage: item.usage, path: '仅咨询文字 · 不占用工作树', detail: item.detail }
}
export function chatProgress(t: Task, lost: boolean): Progress | undefined {
  if (!t.chat?.agent) return
  const op = t.op ?? t.operations?.filter(o => o.kind === 'chat').at(-1)
  if (!op) return
  const state = operationState(op, !!t.op, lost)
  const live = !!t.op && state !== '待核实'
  const queue = t.op?.queued?.length
  return { id: op.id, task: t, title: t.chat.agent.title, state, live, check: state === '待核实',
    start: op.consumed ?? op.approved, end: op.ended, usage: op.usage, path: t.repo.workspace,
    detail: [op.tool?.model, t.op?.step, queue && queue + ' 条插话排队中'].filter(Boolean).join(' · ') }
}
export function memberActivity(tasks: Task[], lost: boolean) {
  const map = new Map<string, Progress[]>()
  function add(id: string, row: Progress) {
    if (!map.has(id)) map.set(id, [])
    map.get(id)!.push(row)
  }
  for (const t of tasks) {
    const chat = chatProgress(t, lost)
    if (chat) add(t.chat!.agent!.id, chat)
    // 旧批次可以晚于新批次补问，不能按批次的创建顺序覆盖新的在途状态。
    const newest = new Map<string, ConsultationItem>()
    for (const batch of t.consults ?? []) {
      for (const item of batch.items) {
        const prev = newest.get(item.agentId)
        // 时钟回拨时，在途或待核实的请求仍优先于已经结束的记录。
        if (!prev || unresolved(item) || (!unresolved(prev) && item.at >= prev.at)) newest.set(item.agentId, item)
      }
    }
    for (const item of newest.values()) add(item.agentId, askProgress(t, item, lost))
  }
  for (const items of map.values()) items.sort((a,b) => Number(b.check) - Number(a.check) ||
    Number(b.live) - Number(a.live) || (b.start ?? 0) - (a.start ?? 0))
  return map
}

function Metrics({ row }: { row: Progress }) {
  const [now, tick] = useState(Date.now)
  useEffect(() => {
    // 仅展开时更新本地时钟，绝不发起状态探测。
    if (!row.live) return
    const id = window.setInterval(() => tick(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [row.live])
  const stop = row.live ? now : row.end
  const seconds = stop && row.start && stop >= row.start ? Math.floor((stop - row.start) / 1000) : undefined
  const elapsed = seconds == null ? '未知' : seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒'
  const usage = row.usage
  const cost = money(usage)
  // 多次请求的输入合计并不是当前上下文长度，只有明确的单次上报可展示为该请求的上下文。
  const input = usage?.requests === 1 && !usage.estimated ? usage.input : undefined
  return <div className="role-metrics">
    <span>{row.path || '工作区未知'}</span>
    {row.detail && <span>{row.detail}</span>}
    <span>耗时 {elapsed} · 请求上下文 {input == null ? '未知' : input.toLocaleString() + ' tokens'}</span>
    {usage && <span title={cost?.title}>本轮{usage.estimated && '估算'}输入 {usage.input ?? '未知'} · 输出 {usage.output ?? '未知'} · {cost?.text || '金额未知'}</span>}
  </div>
}

export function ProgressLine({ row, open, compact }: { row: Progress; open?: (id: string) => void; compact?: boolean }) {
  const [expanded, expand] = useState(false)
  return <div className={'role-progress' + (compact ? ' compact' : '')}>
    <button type="button" className="quiet role-summary" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      {row.icon ? <Avatar icon={row.icon} /> : <Activity />}<b>{row.title}</b><span className={row.check ? 'verify' : row.live ? 'active' : ''}>{row.state}</span><ChevronDown />
    </button>
    {open && <button className="quiet role-jump" title={row.task.title} onClick={() => open(row.task.id)}>
      <span>{row.task.title}</span><ArrowUpRight />
    </button>}
    {expanded && <Metrics row={row} />}
  </div>
}
export function ConversationProgress({ t, lost }: { t: Task; lost: boolean }) {
  const row = chatProgress(t, lost)
  return row ? <ProgressLine row={row} key={row.id} compact /> : null
}
