import { Check, ChevronDown, ClipboardList, ShieldCheck, Sparkles } from 'lucide-react'
import { SkillChips } from './skills'
import { time, type ChatItem, type Task, type TeamView, type Turn } from './model'

export type Collaboration = { task: Task; view: TeamView }

// 派发在落库后才进入运行，旧版首条消息可能缺少操作编号。先保留显式配对，
// 再从最近的消息向前匹配同一任务的同文记录。跳过的批准也占位，避免重发后错认。
export function dispatchIndex(task: Task, items: ChatItem[], collaboration?: Collaboration) {
  const sent = new Map<ChatItem, Turn>()
  const answers = new Map<ChatItem, Turn>()
  const result = { sent, answers }
  if (!collaboration || (task.parentTeam ?? (task.team ? task.id : undefined)) !== collaboration.task.id ||
      collaboration.view.id !== collaboration.task.id) return result
  const turns = collaboration.view.turns.filter(turn => turn.task === task.id)
  const byId = new Map(turns.map(t => [t.id, t]))
  const matched = new Set<string>()
  const last = new Map<string, ChatItem>()
  for (const item of items) {
    if (!item.op) continue
    const turn = byId.get(item.op)
    if (!turn) continue
    if (item.kind === 'user' && item.text === turn.text && !matched.has(turn.id)) {
      sent.set(item, turn)
      matched.add(turn.id)
    }
    // 和调度器取最后一条模型记录的规则一致。系统备注和步骤可以承载用量脚注，不改变正式结论。
    if (item.kind === 'user' || item.kind === 'assistant' || item.kind === 'tool') last.set(turn.id, item)
  }
  for (const op of task.operations) {
    const item = last.get(op.id)
    const turn = byId.get(op.id)
    if (turn && item && op.kind === 'chat' && op.ended && op.phase === '正常退出') answers.set(item, turn)
  }
  const remaining = new Map<string, Turn[]>()
  for (const turn of turns) {
    if (!turn.text || matched.has(turn.id)) continue
    const list = remaining.get(turn.text) ?? []
    list.push(turn)
    remaining.set(turn.text, list)
  }
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind !== 'user' || item.op) continue
    const turn = remaining.get(item.text)?.pop()
    if (turn) sent.set(item, turn)
  }
  return result
}

// 外观只使用调度器已记录的正式结论。咨询、引用、半截回复和旧操作保留原文字样。
export function confirmedVerdict(item: ChatItem, turn?: Turn) {
  if (!turn || !turn.verdict || turn.kind === 'ask' || turn.active || turn.skipped ||
      turn.phase !== '正常退出' || item.op !== turn.id || item.tone === 'partial' ||
      item.kind !== 'assistant' || item.calls?.length) return
  const text = item.text.trim()
  // 对齐 runtime/collaboration.cjs 的节选规则。仍需同一操作的正式结论和独立末行。
  const summary = text.length > 4000 ? text.slice(0, 3960) + '\n（节选，完整回复见对话）' : text
  if (summary === turn.summary && text.endsWith('\n[' + turn.verdict + ']')) return turn.verdict
}

export function DispatchBrief({ item, task, turn }: { item: ChatItem; task: Task; turn: Turn }) {
  if (turn.skipped) return <details className="dispatch-skipped">
    <summary>未派发 · 查看原文</summary><pre>{item.text}</pre>
  </details>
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
        <ClipboardList /><b>{step?.title || (turn.node ? '流程步骤' : checking ? '复验任务' : '开发任务')}</b>
        <span>第 {turn.round} 轮</span><span>v1.{turn.version}</span>
        <time title={time(item.at)}>{time(item.at).slice(0, 5)}</time>
      </div>
      <h3>{task.title}</h3>
      {hasGoal && <p>{task.goal}</p>}
      {hasChecks && <div className="dispatch-checks">
        <b>验收条件</b>
        <ol>{checks.map((c, i) => <li key={c.id}><span>{i + 1}</span>{c.text}</li>)}</ol>
      </div>}
      {!!item.skills?.length && <div className="dispatch-skills">
        <Sparkles /><span>Skills</span>
        <SkillChips list={item.skills.map((name, i) => ({ id: String(i), name }))} />
      </div>}
      <details>
        <summary>
          <ChevronDown /><span className="dispatch-more">查看派发原文</span><span className="dispatch-less">收起派发原文</span>
          {checking && <small><ShieldCheck />{turn.node ? '只读步骤' : '只读复验'}</small>}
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
