import { useEffect, useState, type ReactNode } from 'react'
import type { Task, TeamView } from './model'
import { Modal } from './views'

type Props = {
  task: Task
  view: TeamView
  title: string
  label: string
  off: boolean
  outage: string
  notice?: string
  reason?: { value: string; change: (text: string) => void; name?: string; hint?: string }
  close: () => void
  confirm: (target: { teamRev: string; node?: string }) => void
  children: ReactNode
}

// 只保留打开弹窗那一刻的确认对象，不能随任务中心的后台刷新转向另一轮或另一个节点。
export function TeamDecision({ task, view, title, label, off, outage, notice, reason, close, confirm, children }: Props) {
  const [original] = useState(() => ({
    id: view.id, rev: view.rev, round: view.round, stage: view.stage, gate: view.gate, back: view.back,
    version: task.versions.length, hash: task.versions.at(-1)!.hash,
  }))
  const [expired, expire] = useState(false)
  const changed = !!outage || !!task.team?.closed || !!view.preview || view.turns.some((t) => t.active) ||
    original.id !== view.id || original.rev !== view.rev || original.round !== view.round ||
    original.stage !== view.stage || original.gate !== view.gate || original.back !== view.back ||
    original.version !== task.versions.length || original.hash !== task.versions.at(-1)?.hash
  // 即使后续投影又带回原值，仍需从详情重新发起。
  useEffect(() => { if (changed) expire(true) }, [changed])
  const stale = expired || changed
  const longReason = !!reason && reason.value.length > 1000
  const blocked = off || stale || longReason || !!(reason && !reason.value.trim())
  const what = reason?.name ?? '返工要求'
  function dismiss() {
    if (stale) reason?.change('')
    close()
  }
  function record() {
    if (!blocked) confirm({ teamRev: original.rev, node: original.gate })
  }
  return <Modal title={stale ? '原确认已失效' : title} close={dismiss}>
    <p>第 {original.round} 轮 · v1.{original.version} · {original.hash.slice(0, 12)}</p>
    {stale ? <p className="conflict" role="alert">任务状态已变化或暂时无法核实，请返回详情重新核对。</p> : children}
    {reason && <>
      {(stale || off) && <p>可复制下方的{what}，关闭后请重新核对。</p>}
      <textarea aria-label={what} readOnly={stale || off} value={reason.value} onChange={(e) => reason.change(e.target.value)}
        placeholder={reason.hint ?? '填写返工要求，下一轮各岗位都将收到'} aria-invalid={longReason}
        aria-describedby={longReason ? 'rework-limit' : undefined} />
      {longReason && <p className="conflict" role="alert" id="rework-limit">请将{what}缩短到 1000 个字符以内。</p>}
    </>}
    {notice && <div role="alert">{notice}</div>}
    <div className="actions">
      <button onClick={dismiss}>{stale ? '返回详情' : '取消'}</button>
      {!stale && <button className="primary" disabled={blocked} onClick={record}>{label}</button>}
    </div>
  </Modal>
}
