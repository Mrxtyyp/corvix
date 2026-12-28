import { ArrowUpRight } from 'lucide-react'
import type { Task, TeamView } from './model'
import { pendingQuestions } from './task-inbox'

// 从当前投影读取提问，不把摘要填入答案，也不把历史轮次指令带进派发正文。
export function ReplyQuestions({ view, task, open, disabled }: {
  view: TeamView; task: Task; open: (id: string, destination: 'chat') => void; disabled: boolean
}) {
  const questions = pendingQuestions(view)
  return <section className="reply-questions" aria-label="本轮提问" tabIndex={0}>
    {questions.map((turn, index) => {
      const person = task.team?.people.find(a => a.role === turn.role)
      const node = task.team?.flow?.nodes.find(n => n.id === turn.node)
      const text = turn.summary?.replace(/\s*\[提问\]\s*$/, '').trim()
      return <div key={turn.id}>
        <button className="link" disabled={disabled} onClick={() => open(turn.task, 'chat')}>
          {questions.length > 1 && <small>{index + 1}/{questions.length}</small>}
          {person?.title ?? turn.role}{node ? ' · ' + node.title : ''}<ArrowUpRight />
        </button>
        <p>{text || '请打开岗位对话核对原问题。'}</p>
      </div>
    })}
    {!questions.length && <small>请先查看本轮岗位记录，核对需要答复的问题。</small>}
  </section>
}
