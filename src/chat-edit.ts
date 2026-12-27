import { useEffect, useRef, useState } from 'react'
import { commandHeader } from './command'
import type { Model, PlanStep, Task } from './model'

type Goal = { goal: string; conditions: string[] }
type Plan = { steps: (Goal & { title: string })[]; from?: string }

// 主进程对超长命令没有回执。逐字段合规的内容在转义后仍可能超限。
function tooLong(m: Model, id: string, edit: Goal | Plan) {
  const plan = 'steps' in edit
  const header = commandHeader(m.t, m.epoch, id, plan ? 'chat-plan' : 'chat-conditions')
  return JSON.stringify({ ...header, ...edit }).length > (plan ? 65536 : 8192)
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function unchanged(before: Task, now: Task) {
  return before.id === now.id && before.rev === now.rev && before.versions.length === now.versions.length &&
    before.versions.at(-1)?.hash === now.versions.at(-1)?.hash && before.versions.at(-1)?.criteria === now.versions.at(-1)?.criteria &&
    before.goal === now.goal && same(before.conditions, now.conditions) && same(before.plan, now.plan)
}

function saved(before: Task, now: Task, edit: Goal | Plan) {
  if (now.rev !== before.rev + 1) return false
  const matches = (actual: Task | PlanStep, goal: Goal) =>
    actual.goal === goal.goal && actual.conditions?.length === goal.conditions.length &&
    actual.conditions.every((c, i) => c.id === 'C' + (i + 1) && c.text === goal.conditions[i])
  if (!('steps' in edit)) {
    const doing = before.plan?.find(s => s.status === 'doing')
    const current = now.plan?.find(s => s.status === 'doing')
    return now.versions.length === before.versions.length + 1 &&
      now.versions.at(-1)?.criteria === before.versions.at(-1)!.criteria + 1 && matches(now, edit) &&
      (!doing || (current?.id === doing.id && matches(current, edit)))
  }
  const kept = (before.plan ?? []).filter(s => s.status !== 'todo')
  const next = now.plan?.slice(kept.length)
  return (!edit.from || now.chat?.planFrom === edit.from) && same(kept, now.plan?.slice(0, kept.length)) &&
    next?.length === edit.steps.length && next.every((step, i) => step.status === 'todo' &&
      !before.plan?.some(old => old.id === step.id) && step.title === edit.steps[i].title && matches(step, edit.steps[i]))
}

// 只对这一次编辑等回执。未经确认的内容留在当前弹窗，不写入项目或其他对话。
export function useChatEdit(m: Model, close?: () => void, superseded = false) {
  const [original] = useState(() => ({ task: m.t, epoch: m.epoch }))
  const [state, setState] = useState<'idle' | 'pending' | 'unknown'>('idle')
  const [error, warn] = useState('')
  const stop = useRef<(() => void) | null>(null)
  const stale = superseded || !!m.failure || m.history || !!m.t.readOnly || !!m.t.op ||
    m.epoch !== original.epoch || !unchanged(original.task, m.t)
  useEffect(() => () => stop.current?.(), [])
  useEffect(() => {
    if (!stale) return
    stop.current?.()
    setState('unknown')
  }, [stale])

  const readOnly = stale || state !== 'idle'
  const pending = state === 'pending' && !stale
  const notice = state === 'unknown' || stale
    ? (close ? '原任务已变化或保存结果无法确认。可复制原文，关闭后请重新核对。' : '请先核对右栏的计划，暂时无法确认本次保存结果。')
    : error
  function dismiss() {
    if (!stop.current) close?.()
  }
  function save(edit: Goal | Plan) {
    if (readOnly || stop.current) return
    const id = crypto.randomUUID()
    if (tooLong(m, id, edit)) return warn(close ? '内容太长，请缩短目标、验收条件或计划后重试。' : '计划太长，请先修改并缩短内容。')
    let serial = m.serial
    warn('')
    setState('pending')
    const timer = window.setTimeout(() => {
      stop.current?.()
      setState('unknown')
    }, 30000)
    const unsubscribe = window.workbench.subscribe(msg => {
      const d = msg.data
      const fresh = d && d.serial > serial
      if (fresh) serial = d.serial
      const task = fresh && !msg.lost && !d.outage && !d.history && d.epoch === m.epoch &&
        d.selected === m.t.id && d.tasks.find(t => t.id === m.t.id && !t.op && !t.readOnly)
      const current = task && unchanged(m.t, task)
      if (msg.id !== id && !msg.lost && (!fresh || current)) return
      stop.current?.()
      if (msg.id === id && msg.error && current) {
        warn(msg.error)
        setState('idle')
      } else if (msg.id === id && !msg.error && task && saved(m.t, task, edit)) close?.()
      else setState('unknown')
    })
    stop.current = () => {
      unsubscribe()
      window.clearTimeout(timer)
      stop.current = null
    }
    m.send('steps' in edit ? 'chat-plan' : 'chat-conditions', { ...edit, id })
  }
  return { save, dismiss, readOnly, pending, notice, warn, original: original.task }
}
