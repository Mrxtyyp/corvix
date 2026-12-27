import type { Data, Live } from './model'

// 片段带对话和消息编号，没带运行编号。中断时另存的半条回复可能换消息编号。
// 以界面最近接受的投影为准，不能把上一轮的临时文字带到下一轮。
export function liveReplies(show: (part?: Live) => void) {
  let active: { task: string; op: string; generation: number; epoch: number; masks?: number } | undefined
  let fragment: string | undefined
  function clear() {
    if (fragment !== undefined) show(undefined)
    fragment = undefined
    active = undefined
  }
  function update(data?: Data) {
    const chat = data?.chat
    if (!data || !chat || chat.task !== data.selected || data.history || data.outage) return clear()
    const op = data.tasks.find((t) => t.id === chat.task)?.op
    if (op?.kind !== 'chat' || op.phase !== '执行中' || op.stopping || op.pending) return clear()
    if (active?.task !== chat.task || active.op !== op.id || active.generation !== op.generation ||
        active.epoch !== data.epoch || active.masks !== data.masks ||
        (fragment && chat.items.some((x) => x.id === fragment || (x.tone === 'partial' && x.op === op.id)))) {
      clear()
      active = { task: chat.task, op: op.id, generation: op.generation, epoch: data.epoch, masks: data.masks }
    }
  }
  function receive(part: Live) {
    if (!active || active.task !== part.task || !part.id) return
    fragment = part.id
    show(part)
  }
  return { update, receive }
}
