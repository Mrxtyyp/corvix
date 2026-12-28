import { useState } from 'react'
import { Bot, ListChecks, ChevronRight, FolderOpen, FolderGit2, MessagesSquare, Plus, Settings as Gear, Sparkles, SquareDashedMousePointer, SquareTerminal, LibraryBig, Workflow, Search, MessageSquare } from 'lucide-react'
import { tone } from './views'
import { activeApproval, type AgentProfile, type Task } from './model'
import { AccountEntry } from './account'
import logo from '../docs/assets/corvix-logo-origami-light.svg'
import { Avatar } from './avatar'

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
export function grouped(tasks: Task[]): Group[] {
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


export const sections = [
  ['home', '对话', MessagesSquare, '对话与 Corvix 助手'],
  ['sessions', '会话', SquareTerminal, '按项目查看执行会话'],
  ['teams', '任务', ListChecks, '任务中心'],
  ['library', '资料库', LibraryBig, '交付记录与版本'],
  ['workspace', '工作区', FolderGit2, '查看工作树和变更'],
  ['agents', '成员', Bot, '智能体管理'],
  ['skills', 'Skills', Sparkles, '管理技能与安装来源'],
  ['templates', '自动化', Workflow, '编辑工作流模板'],
  ['canvas', '画布', SquareDashedMousePointer, '用卡片和连线生成图片、视频'],
] as const
export type Destination = typeof sections[number][0]
export type Page = Exclude<Destination, 'templates'> | ''
export type Launch = { resume?: import('./workflow-editor').TemplateSession; mode: 'templates' | 'quick'; goal?: string; source?: string }

type Props = {
  page: Page; opened: boolean; tasks: Task[]; agents: AgentProfile[]; chosen?: Task; state: string
  hasUpdate?: boolean; lost: boolean; failure: string; count: number; generating: boolean
  open: (kind: 'task' | 'chat', path?: string) => void; configure: () => void
  select: (id: string) => void; visit: (dest: Destination, id?: string) => void
}

export function Sidebar({ hasUpdate, page, opened, tasks, agents, chosen, state, lost, failure, count, generating, open, configure, select, visit }: Props) {
  const [folded, fold] = useState<Set<string>>(new Set())
  const [term, search] = useState('')
  const query = term.trim().toLowerCase()
  const matches = (text: string) => text.toLowerCase().includes(query)
  const area = page || 'home'
  const chat = area === 'home'
  const title = chat ? '对话' : area === 'workspace' ? '工作区' : '会话'
  const groups = grouped(tasks).map(g => matches(g.name) ? g : { ...g, tasks: g.tasks.filter(t => matches(t.title)) }).filter(g => g.tasks.length)
  const people = agents.filter(a => matches(a.name + ' ' + a.description))
  const flip = (key: string) => {
    const next = new Set(folded)
    if (!next.delete(key)) next.add(key)
    fold(next)
  }
  const back = lost && chosen && !['', 'sessions', 'workspace'].includes(page)
  return <aside className={'sidebar' + (opened ? ' opened' : '')}>
    <div className="desk-rail">
      <button className="desk-logo" aria-label="回到 Corvix 助手" onClick={() => visit('home')}><img src={logo} alt="" /></button>
      <nav aria-label="工作台导航">
        {sections.map(([key, name, Icon, tip]) =>
          <button key={key} className="skills-entry" data-section={key} aria-label={tip} title={tip}
            aria-current={key === area ? 'page' : undefined} onClick={() => { search(''); visit(key) }}>
            <Icon /><span>{name}</span>
            {key === 'teams' && !!count && <small title="待我处理">{count}</small>}
            {key === 'canvas' && generating && <small className="desk-running">{lost ? '待核实' : '生成中'}</small>}
          </button>)}
      </nav>
      <div className="foot">
        <button className={hasUpdate ? "quiet update-dot" : "quiet"} aria-label="模型与工具" title={hasUpdate ? "有新版本 · 关于 Corvix" : "模型与工具"} disabled={lost} onClick={configure}><Gear /></button>
        <AccountEntry />
      </div>
    </div>
    <div className="desk-list">
      <div className="desk-heading"><h1>{title}</h1>
        <button className="end" title="新建项目对话" aria-label="新建项目对话" disabled={!!failure} onClick={() => open('chat')}><Plus /></button>
      </div>
      <label className="desk-search"><Search /><input type="search" aria-label={'搜索' + title} value={term} onChange={e => search(e.target.value)} placeholder={'搜索' + title} /></label>
      <nav className="tasks" aria-label="对话与任务">
        {chat && matches('Corvix 助手') && <>
          <div className="desk-group">置顶</div>
          <button className="desk-person" aria-current={page === 'home' || !chosen || undefined} onClick={() => visit('home')}>
            <Avatar /><span><b>Corvix 助手</b><small>协调开发、测试与复核</small></span>
          </button>
        </>}
        {chat && (!query || people.length > 0) && <>
          <div className="desk-group">我的智能体<button className="quiet end" onClick={() => visit('agents')} aria-label="管理智能体"><Plus /></button></div>
          {people.map(a => {
            const last = groups.find(g => g.agentId === a.id)?.tasks[0]
            return <button key={a.id} className="desk-person" aria-current={chosen?.chat?.agent?.id === a.id && page === '' || undefined}
              title={a.name} onClick={() => last && !lost ? select(last.id) : visit('agents', a.id)}>
              <Avatar icon={a.icon} /><span><b>{a.name}</b><small>{a.enabled ? last?.title || a.description || '查看岗位' : '已停用'}</small></span>
            </button>
          })}
          {!people.length && <button className="quiet desk-add" onClick={() => visit('agents')}><Plus />添加智能体</button>}
        </>}
        {!groups.length && (!chat || query && !people.length && !matches('Corvix 助手')) && <p className="muted middle">{query ? '没有匹配的结果' : '还没有项目会话'}</p>}
        {groups.map(g => <section key={g.key}>
          <div className="desk-group">
            <button className="quiet fold" aria-expanded={!folded.has(g.key) || !!query} title={g.name} onClick={() => flip(g.key)}>
              <ChevronRight />{g.agentId ? <Bot /> : <FolderOpen />}<span>{g.name}</span>
            </button>
            {g.agentId ? <button className="quiet end" title="管理智能体" aria-label={'管理 ' + g.name} onClick={() => visit('agents', g.agentId)}><Gear /></button> :
              <button className="quiet end" aria-label={'在 ' + g.name + ' 里开始新对话'} disabled={!!failure} onClick={() => open('chat', g.key)}><Plus /></button>}
          </div>
          {(!folded.has(g.key) || !!query) && g.tasks.map(t => {
            const on = chosen?.id === t.id && page !== 'home'
            const m = failure ? { text: '失联', tone: 'red' } : mark(t, on ? state : t.state)
            return <button key={t.id} className="item" aria-current={on || undefined} disabled={lost} title={t.title + ' · ' + (on ? state : t.state)} onClick={() => select(t.id)}>
              <span className="name">{t.title}</span>
              {t.nextCount != null && t.nextCount > 0 && <span className="mark" title="下一轮待发（仅本机）">待发 {t.nextCount}</span>}
              <span className={'mark ' + m.tone}>{m.text}</span>
            </button>
          })}
        </section>)}
      </nav>
      <div className="entry">
        {back ? <button onClick={() => select(chosen.id)}><MessageSquare />{chosen.mode === 'chat' ? '返回对话' : '返回任务'}</button> :
          <button disabled={!!failure} onClick={() => open('chat')}><MessageSquare />项目对话</button>}
        <button disabled={!!failure} onClick={() => open('task')}><Plus />新建任务</button>
      </div>
    </div>
  </aside>
}
