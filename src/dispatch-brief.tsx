import { Check, ChevronDown, ClipboardList, ShieldCheck } from 'lucide-react'
import { time, type ChatItem, type Task, type TeamView, type Turn } from './model'

export type Collaboration = { task: Task; view: TeamView }

// 首条用户记录早于操作编号写入。旧记录按同一任务内的完整正文匹配，不能仅靠标题或消息格式判断。
export function dispatchIndex(task: Task, collaboration?: Collaboration) {
  const sent = new Map<string, Turn>()
  const operations = new Map<string, Turn>()
  if (collaboration && (task.parentTeam || (task.team && task.id)) === collaboration.task.id &&
      collaboration.view.id === collaboration.task.id) {
    for (const turn of collaboration.view.turns) {
      if (turn.task !== task.id || turn.skipped) continue
      if (turn.text) sent.set(turn.text, turn)
      operations.set(turn.id, turn)
    }
  }
  return { sent, operations }
}

// 外观只使用调度器已记录的正式结论。咨询、引用、半截回复和旧操作保留原文字样。
export function confirmedVerdict(item: ChatItem, turn?: Turn) {
  if (!turn || !turn.verdict || turn.kind === 'ask' || turn.active || turn.skipped ||
      turn.phase !== '正常退出' || item.op !== turn.id || item.tone === 'partial' ||
      item.kind !== 'assistant' || item.calls?.length || item.text.trim() !== turn.summary) return
  const marker = '\n[' + turn.verdict + ']'
  if (item.text.trimEnd().endsWith(marker)) return turn.verdict
}

export function DispatchBrief({ item, task, turn }: { item: ChatItem; task: Task; turn: Turn }) {
  const step = task.team?.flow?.nodes.find(n => n.id === turn.node)
  const checking = turn.kind === 'check'
  const checks = task.conditions ?? []
  // 旧版本或脱敏后文本不一致时，不把今天的任务说明投到旧消息上。
  const hasGoal = task.goal && item.text.includes('需求\n' + task.goal + '\n\n')
  const conditions = checks.map(c => (turn.node ? '' : c.id + ' ') + c.text).join('\n')
  const hasChecks = conditions && item.text.includes('验收条件\n' + conditions + '\n\n')
  return (
    <article className="dispatch-brief">
      <div className="dispatch-meta">
        <ClipboardList /><b>{step?.title || (checking ? '复验任务' : '开发任务')}</b>
        <span>第 {turn.round} 轮</span><span>v1.{turn.version}</span>
        <time title={time(item.at)}>{time(item.at).slice(0, 5)}</time>
      </div>
      <h3>{task.title}</h3>
      {hasGoal && <p>{task.goal}</p>}
      {hasChecks && <div className="dispatch-checks">
        <b>验收条件</b>
        <ol>{checks.map((c, i) => <li key={c.id}><span>{i + 1}</span>{c.text}</li>)}</ol>
      </div>}
      <details>
        <summary>
          <ChevronDown /><span className="dispatch-more">查看派发原文</span><span className="dispatch-less">收起派发原文</span>
          {checking && <small><ShieldCheck />只读复验</small>}
        </summary>
        <pre>{item.text}</pre>
      </details>
    </article>
  )
}

export function Verdict({ value }: { value: string }) {
  const good = value === '通过' || value === '交付'
  return <span className={'turn-verdict ' + (good ? 'good' : 'attention')}>{good && <Check />}{value}</span>
}
