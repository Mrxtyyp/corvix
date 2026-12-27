// 左栏：按项目分组，一行一条对话或任务。状态需要你处理时直接写在右边，否则显示最近活动时间。
import { useState } from 'react'
import { Bot, ListChecks, ChevronRight, FolderOpen, MessageSquare, Plus, Settings as Gear, Sparkles, SquareDashedMousePointer } from 'lucide-react'
import { tone } from './views'
import { activeApproval, type Command, type Task, type Theme } from './model'
import logo from './logo.svg'
import logoInk from './logo-ink.svg'
import { AccountEntry } from './account'

// 最近一次有动静的时间。
const activeAt = (t: Task) => Math.max(t.events.at(-1)?.at ?? 0, t.op?.approved ?? 0, t.operations.at(-1)?.ended ?? 0)
const day = (at: number) => new Date(at).setHours(0, 0, 0, 0)
export function when(at: number): string {
  if (!at) return ''
  const gap = Math.round((day(Date.now()) - day(at)) / 86400000)
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  return gap <= 0 ? two(d.getHours()) + ':' + two(d.getMinutes()) : gap === 1 ? '昨天' : two(d.getMonth() + 1) + '-' + two(d.getDate())
}
// 右侧写什么：等你批准最优先，其次运行中、需要处理的状态，都没有就写时间。
export function mark(t: Task, state = t.state): { text: string; tone: string } {
  if (state === '历史只读') return { text: state, tone: 'yellow' }
  if (activeApproval(t.op)) return { text: '等你批准', tone: 'yellow' }
  if (t.op) return { text: /核实|失联|停止|未知/.test(state) ? state.split(' · ')[0] : '执行中', tone: /核实|失联|停止|未知/.test(state) ? 'red' : 'run' }
  if (/^(对话中|有改动|待开始|计划完成|已验收)/.test(state)) return { text: when(activeAt(t)), tone: '' }
  if (state === '复核中') return { text: state, tone: 'run' }
  const kind = tone(state)
  return { text: state.split(' · ')[0], tone: kind === 'neutral' ? 'yellow' : /只读/.test(state) ? '' : kind }
}

type Group = { agentId?: string; key: string; name: string; tasks: Task[]; at: number }
function grouped(tasks: Task[]): Group[] {
  const map = new Map<string, Group>()
  for (const t of tasks) {
    if (t.team || t.parentTeam) continue
    const agent = t.chat?.agent
    const key = agent ? 'agent:' + agent.id : t.repo.source ?? ''
    const g = map.get(key) ?? { key, agentId: agent?.id, name: agent?.title || key.split('/').pop() || '未知项目', tasks: [], at: 0 }
    g.tasks.push(t)
    g.at = Math.max(g.at, activeAt(t))
    map.set(key, g)
  }
  for (const g of map.values()) g.tasks.sort((a, b) => activeAt(b) - activeAt(a))
  return [...map.values()].sort((a, b) => b.at - a.at)
}

export function Sidebar({ tasks, chosen, state, lost, failure, theme, opened, teams, agents, skills, boards, select, open, configure, send }: { tasks: Task[]; chosen?: Task; state: string; lost: boolean; failure: string; theme: Theme; opened: boolean; teams?: { on: boolean; count: number; show: () => void }; agents?: { on: boolean; count: number; show: (id?: string) => void }; skills: { count: number; on: boolean; show: () => void }; boards: { count: number; active: number; on: boolean; show: () => void }; select: (id: string) => void; open: (kind: 'task' | 'chat', path?: string) => void; configure: () => void; send: Command }) {
  const [folded, fold] = useState<Set<string>>(new Set())
  const groups = grouped(tasks)
  const back = lost && (skills.on || boards.on || agents?.on || teams?.on) ? chosen : undefined
  const flip = (key: string) => {
    const next = new Set(folded)
    if (!next.delete(key)) next.add(key)
    fold(next)
  }
  return (
    <aside className={'sidebar ' + (opened ? 'opened' : '')}>
      <div className="brand">
        <img src={theme === 'ink' ? logoInk : logo} alt="" />
        <strong>{theme === 'ink' ? '鸦序' : 'CORVIX'}</strong>
      </div>
      <div className="entry">
        {back ? (
          <button title="返回失联前打开的内容，仅在当前窗口查看" onClick={() => select(back.id)}>
            <MessageSquare />
            {back.mode === 'chat' ? '返回对话' : '返回任务'}
          </button>
        ) : (
          <button disabled={!!failure} title="打开项目，用多轮对话完成较大的任务" onClick={() => open('chat')}>
            <MessageSquare />
            项目对话
          </button>
        )}
        <button disabled={!!failure} title="目标和验收条件已经清楚的小任务" onClick={() => open('task')}>
          <Plus />
          新建任务
        </button>
      </div>
      {teams && <button className={'item skills-entry ' + (teams.on ? 'chosen' : '')} aria-current={teams.on || undefined} onClick={teams.show}>
        <ListChecks /><span className="name">任务中心</span><span className="mark" title="待我处理">{teams.count ? '待办 ' + teams.count : ''}</span>
      </button>}
      {agents && <button className={'item skills-entry ' + (agents.on ? 'chosen' : '')} aria-current={agents.on || undefined} onClick={() => agents.show()}>
        <Bot /><span className="name">智能体</span><span className="mark">{agents.count || ''}</span>
      </button>}
      <button className={'item skills-entry ' + (skills.on ? 'chosen' : '')} aria-current={skills.on || undefined} title="把常用的做法写成技能，在对话里选用，也能分享给别人" onClick={skills.show}>
        <Sparkles />
        <span className="name">Skills</span>
        <span className="mark">{skills.count || ''}</span>
      </button>
      <button className={'item skills-entry ' + (boards.on ? 'chosen' : '')} aria-current={boards.on || undefined} title="用卡片和连线生成图片、视频" onClick={boards.show}>
        <SquareDashedMousePointer />
        <span className="name">画布</span>
        {boards.active ? <span className={lost ? 'mark' : 'mark run'}>{lost ? '待核实' : '生成中'}</span> : <span className="mark">{boards.count || ''}</span>}
      </button>
      <nav className="tasks" aria-label="对话与任务">
        {!groups.length && <p className="muted">{tasks.length ? '协作记录请到任务中心查看' : '还没有对话和任务'}</p>}
        {groups.map((g) => (
          <section key={g.key}>
            <div className="group">
              <button className="fold" aria-expanded={!folded.has(g.key)} title={g.key} onClick={() => flip(g.key)}>
                <ChevronRight />
                {g.agentId && <Bot />}<span>{g.name}</span>
              </button>
              {g.agentId ? <button className="quiet" title="管理智能体" aria-label={'管理 ' + g.name} onClick={() => agents?.show(g.agentId)}><Gear /></button> :
              <button className="quiet" aria-label={'在 ' + g.name + ' 里开始新对话'} title="在这个项目里开始新对话" disabled={!!failure} onClick={() => open('chat', g.key)}>
                <Plus />
              </button>}
            </div>
            {!folded.has(g.key) &&
              g.tasks.map((t) => {
                const on = t === chosen && !agents?.on && !teams?.on
                const m = failure ? { text: '失联', tone: 'red' } : mark(t, on ? state : t.state)
                return (
                  <button key={t.id} className={'item ' + (on && !skills.on && !boards.on ? 'chosen' : '')} aria-current={(on && !skills.on && !boards.on) || undefined} disabled={lost} title={t.title + ' · ' + (on ? state : t.state)} onClick={() => select(t.id)}>
                    {t.repo.plain && <FolderOpen />}
                    <span className="name">{t.title}</span>
                    <span className={'mark ' + m.tone}>{m.text}</span>
                  </button>
                )
              })}
          </section>
        ))}
      </nav>
      <AccountEntry />
      <div className="foot">
        <div className="segment" role="group" aria-label="界面主题">
          {(['blade', 'ink'] as const).map((k) => (
            <button key={k} className={theme === k ? 'active' : ''} aria-pressed={theme === k} disabled={lost} onClick={() => theme !== k && send('settings', { action: 'set-theme', theme: k })}>
              {k === 'blade' ? '锋刃' : '水墨'}
            </button>
          ))}
        </div>
        <button className="quiet" disabled={lost} onClick={configure}>
          <Gear />
          模型与工具
        </button>
      </div>
    </aside>
  )
}
