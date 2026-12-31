import { useState } from 'react'
import { inboxProgress } from './inbox-progress'
import type { ReviewScope, Task, TeamView } from './model'

const labels = { retry:'重试', reply:'答复', first:'首次派发' }

// 只选择服务端给出的组。草稿沿用原来的节点、岗位和轮次绑定，打开预览后以实际回执为准。
export function useReviewScope(view: TeamView) {
  const [choice, choose] = useState<{ rev: string; kind: ReviewScope }>()
  const groups = view.reviewGroups ?? []
  const selected = view.preview?.reviewScope ?? (choice && choice.rev === view.rev ? choice.kind : undefined)
  const group = groups.find(g => g.kind === selected) ?? groups[0]
  const plan = !group ? view : view.next?.length
    ? { ...view, next: view.next.filter(x => group.roles.includes(x.role)) }
    : { ...view, roles: group.roles }
  return { plan, kind: group?.kind, mixed: groups.length > 1,
    choose: (kind: ReviewScope) => choose({ rev:view.rev, kind }) }
}

type Props = { task: Task; view: TeamView; scope: ReturnType<typeof useReviewScope>; disabled: boolean }

export function ReviewChoices({ task, view, scope, disabled }: Props) {
  const progress = inboxProgress(task, view)
  if (!progress && !scope.mixed) return null
  return <div className="review-choices">
    {progress && <div className="review-states" aria-label="本轮岗位结论">
      {progress.rows.map(({turn,title,state}) => <span key={turn.id}>
        <bdi>{title}</bdi> · {state === '有提问' ? '待答复' : state === '已通过' ? '已通过，不重发' : state}
      </span>)}
    </div>}
    {scope.mixed && <div role="group" aria-label="分开确认复验范围">
      {view.reviewGroups!.map(({kind,roles}) => <button type="button" key={kind} aria-pressed={scope.kind===kind}
        disabled={disabled} onClick={() => scope.choose(kind)}>
        {labels[kind]} · {roles.map(r=>task.team!.people.find(p=>p.role===r)!.title).join('、')}
      </button>)}
    </div>}
  </div>
}

export function ReviewNotice({ task, view }: Pick<Props,'task'|'view'>) {
  const preview = view.preview
  if (!preview?.reviewScope || preview.kind !== 'check') return null
  const who = preview.packets.map(p => task.team!.people.find(a => a.role === p.role)!.title)
  return <strong className="review-notice">{labels[preview.reviewScope]} · 仅发给{who.join('、')}。
    {preview.reviewScope === 'retry' ? '请核对上次结果和账单，确认后可能再次计费。' :
      preview.reviewScope === 'reply' ? '答复仅发送给本次提问岗，确认后可能再次计费。' : '不包含其他岗位的答复或重试。'}
  </strong>
}
