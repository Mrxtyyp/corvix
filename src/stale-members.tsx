// 任务进行中改过岗位的提示词、模型或权限：列出前后差别，由负责人决定是否按新设置继续。重新核对不会派发，也不产生费用。
import { ShieldCheck } from 'lucide-react'
import type { Team, TeamView } from './model'
import type { Submit } from './use-reply-draft'

const names = { dev: '开发', qa: '测试', arch: '架构复核', analyst: '需求分析' }
const right = (access: string) => access === 'write' ? '可写' : '只读'
export function StaleMembers({ team, view, off, submit }: {
  team: Team; view: TeamView; off: boolean; submit: Submit
}) {
  const list = view.stale ?? []
  if (!list.length) return null
  const ready = list.flatMap((x) => x.next ? [{ role: x.role, rev: x.next.rev }] : [])
  return <div className="conflict tc-stale" role="alert">
    <b>岗位设置有变化，派发前需要核对</b>
    {list.map(({ role, reason, next }) => {
      const old = team.people.find((p) => p.role === role)
      if (!next) return <p key={role}>{names[role]} · {reason}</p>
      const before = [old?.title, old?.detail, right(old?.access ?? 'read')].join(' · ')
      const after = [next.title, next.detail, right(next.access)].join(' · ')
      return <p key={role}>{names[role]} · {before === after ? after + ' · 提示词、技能或命令权限有更新' : before + ' → ' + after}</p>
    })}
    {ready.length > 0 && <>
      <p>已有的交付、结论和工作树都保留，之后的派发使用岗位现在的提示词、模型和权限。</p>
      <button disabled={off} onClick={() => submit('rebind', { people: ready })}><ShieldCheck />按现在的设置继续</button>
    </>}
  </div>
}
