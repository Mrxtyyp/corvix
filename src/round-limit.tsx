// 返工次数用完后由负责人决定：追加一轮，或核对后写明理由、不采纳返工意见。两种都只记录决定，不派发、不产生费用。
import { useState } from 'react'
import { Plus, ShieldCheck } from 'lucide-react'
import type { Task, TeamView } from './model'
import { TeamDecision } from './team-decision'
import type { Submit } from './use-reply-draft'
import { when } from './sidebar'

export function RoundLimit({ task, view, off, outage, notice, submit }: {
  task: Task; view: TeamView; off: boolean; outage: string; notice?: string; submit: Submit
}) {
  const [dialog, open] = useState<'extend' | 'overrule'>()
  const [reason, write] = useState('')
  const close = () => { open(undefined); write('') }
  const disputed = view.turns.filter((x) => view.disputed?.includes(x.id))
  const title = (role: string) => task.team!.people.find((p) => p.role === role)?.title ?? role
  // 弹窗开着时状态变了，也要留着让用户看到原因、复制写好的理由。
  if (!view.capped && !dialog) return null
  const overrule = dialog === 'overrule'
  return <>
    {view.capped && <div className="tc-limit">
      {view.stage === 'limit' && <small>{view.disputed ? '返工次数已用完。意见成立就追加一轮；核对后认为不成立，可以写明理由不采纳，再由你验收。'
        : '返工次数已用完。追加一轮后可以继续派发。'}</small>}
      <div className="row">
        <button className={view.stage === 'limit' ? '' : 'quiet'} disabled={off} onClick={() => open('extend')}><Plus />追加一轮返工</button>
        {!!view.disputed?.length && <button disabled={off} onClick={() => open('overrule')}><ShieldCheck />不采纳返工意见</button>}
      </div>
    </div>}
    {dialog && <TeamDecision task={task} view={view} off={off} outage={outage} notice={notice} close={close}
      title={overrule ? '不采纳返工意见' : '追加一轮返工'} label={overrule ? '确认不采纳' : '确认追加'}
      reason={overrule ? { value: reason, change: write, name: '不采纳的理由', hint: '写明你核对了什么、为什么不需要返工' } : undefined}
      confirm={({ teamRev }) => submit(dialog, { teamRev, confirm: true, ...(overrule ? { text: reason } : {}) }, close)}>
      {overrule ? <div className="tc-consent">
        <p>只对下面这几条结论有效，原文和你的理由都会留在记录里。之后仍要由你验收。</p>
        {disputed.map((x) => <div key={x.id}><b>{title(x.role)} · {x.verdict}</b><p className="tc-copy">{x.summary}</p></div>)}
      </div> : <p>返工上限改为 {view.round} 轮。已有的交付和结论都保留，派发前仍要你核对内容和费用。</p>}
    </TeamDecision>}
  </>
}

// 记录里说明哪几次返工意见没有被采纳，以及理由。
export function Overrules({ task }: { task: Task }) {
  return <>{[...(task.team?.overrules ?? [])].reverse().map((x) => <div key={x.at}>
    <b>负责人没有采纳返工意见</b> · 第 {x.round} 轮 · v1.{x.version} · {when(x.at)}<p className="tc-copy">{x.reason}</p>
  </div>)}</>
}
