// 只在当前窗口按对话保存。切到别的页面后输入框会卸载，回执仍由窗口接收。
import type { Data } from './model'
import { draftSkills, saveDraftSkills, type Pick } from './skills'

// 重新输入同一段文字或重新选入同名技能，也属于新草稿。
type Draft = { text: string }
export type Recipient = { id: string; rev: number; name: string }
export const recipients = new Map<string, Recipient[]>()
type Sending = { next?: boolean; id: string; bind: string; draft?: Draft; picks: Pick[]; consult?: { id: string; to: Recipient[] } }
export const drafts = new Map<string, Draft>()
export const sending = new Map<string, Sending>()

export function settleDraft(data: Data, id: string, error?: string) {
  for (const [task, sent] of sending) {
    if (sent.id !== id) continue
    sending.delete(task)
    if (error) return
    if (sent.next) {
      if (drafts.get(task) === sent.draft && data.tasks.find(t => t.id === task)?.nextMessages?.some(q => q.id === id)) drafts.delete(task)
      return
    }
    if (sent.consult) {
      const batch = sent.consult.id
      if (!data.tasks.find(t => t.id === task)?.consults?.some(b => b.id === batch)) return
      if (drafts.get(task) === sent.draft && recipients.get(task) === sent.consult.to) {
        drafts.delete(task)
        recipients.delete(task)
      }
      return
    }
    const recorded = data.chat?.task === task && data.chat.items.some(x => x.id === id)
    const queued = data.tasks.find(t => t.id === task)?.op?.queued?.some(q => q.id === id)
    if (!recorded && !queued) return
    if (drafts.get(task) === sent.draft) drafts.delete(task)
    const picks = draftSkills(task, sent.bind)
    const kept = picks.filter(s => !sent.picks.includes(s))
    if (kept.length !== picks.length) saveDraftSkills(task, sent.bind, kept)
    return
  }
}
