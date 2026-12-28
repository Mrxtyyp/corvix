import { useEffect, useReducer } from 'react'
import type { Data, Job, Task, TeamView } from './model'
import { clearCompletedReplies, readReply, replyKey, trackApprovedReply, writeReply } from './reply-draft'

export type Submit = (action: string, fields?: Record<string, unknown>, after?: (d: Data) => void, receipt?: (d: Data) => void) => void

// 普通协作与工作流共用一个窗口草稿机制。只记回执关联，批准必须取当前投影的预览。
export function useReplyDraft(view: TeamView, tasks: Map<string, Task>, data: Data, submit: Submit, to: Job | '' = '') {
  const parent = tasks.get(view.id)!
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!data.outage && clearCompletedReplies(view, tasks)) redraw()
  }, [view, tasks, data.outage])
  function read(role: Job | '') {
    const key = replyKey(parent, view, role)
    return key ? readReply(key) : undefined
  }
  const draft = read(to)
  function change(value: string, role = to) {
    const key = replyKey(parent, view, role)
    if (!key) return
    writeReply(key, value)
    redraw()
  }
  function prepare(action: string, fields: Record<string, unknown>) {
    submit(action, fields, undefined, draft ? d => {
      draft.previewId = d.teams?.find(t => t.id === view.id)?.preview?.id
    } : undefined)
  }
  function approve(reset: () => void) {
    const preview = view.preview
    if (!preview) return
    const recipient = preview.kind === 'ask' ? preview.packets[0].role : ''
    const saved = read(recipient)
    submit('approve', { preview: preview.id }, reset, saved && saved.previewId === preview.id ?
      d => trackApprovedReply(parent, view, recipient, saved, d.teams?.find(t => t.id === view.id)) : undefined)
  }
  return { text: draft?.text ?? '', change, read, prepare, approve }
}
