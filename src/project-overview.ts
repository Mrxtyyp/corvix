import type { Task, TeamView } from './model'
import type { taskQueue } from './task-queue'
import { projectName } from './palette-search'

type Queue = ReturnType<typeof taskQueue>
export const columns = ['执行中', '待处理', '异常'] as const
export type Column = typeof columns[number]
type ProjectRow = { key: string; name: string } & Record<Column, TeamView[]>

// 以收件箱已经核对过的待办为准。待批准优先，工作流有提问时也不能仅凭“失败”二字判断。
function category(view: TeamView, task: Task, action?: string): Column | undefined {
  if (task.team?.closed?.accepted === false || view.status === '已完成' || view.status === '已关闭') return
  if (action) return action === '待核实' ? '异常' : '待处理'
  if (view.status === '失败') return '异常'
  if (view.status === '执行中') return '执行中'
}

// 目录身份不随任务工作树变化。旧记录缺少身份时用来源路径分组，路径只用作内部键。
function projectKey(task: Task) {
  const repo = task.repo
  if (repo && 'sourceId' in repo && typeof repo.sourceId === 'string' && repo.sourceId) return 'id:' + repo.sourceId
  const source = repo?.source ?? ''
  return 'dir:' + (/^[A-Za-z]:[\\/]/.test(source) ? source.replace(/\\/g, '/') : source).replace(/\/+$/, '')
}

export function projectOverview(queue: Queue) {
  const rows = new Map<string, ProjectRow>()
  const seen = new Set<string>()
  for (const view of queue.teams) {
    if (seen.has(view.id)) continue
    seen.add(view.id)
    const task = queue.tasks.get(view.id)!
    const column = category(view, task, queue.items.get(view.id)?.label)
    if (!column) continue
    const name = projectName(task)
    const key = name ? projectKey(task) : 'independent'
    let row = rows.get(key)
    if (!row) {
      row = { key, name: name || '独立空间', 执行中: [], 待处理: [], 异常: [] }
      rows.set(key, row)
    }
    row[column].push(view)
  }

  // 同名目录分开显示，编号不依赖最新任务的先后顺序。编号不用于选择或派发。
  const names = new Map<string, ProjectRow[]>()
  const exceptionPriority = (view: TeamView) => queue.items.get(view.id)?.label === '待核实' ? 0 : 1
  for (const row of rows.values()) {
    const name = row.name.normalize('NFC').toLowerCase()
    const group = names.get(name) ?? []
    group.push(row)
    names.set(name, group)
    row.待处理.sort((a,b) => queue.items.get(a.id)!.priority - queue.items.get(b.id)!.priority)
    row.异常.sort((a,b) => exceptionPriority(a) - exceptionPriority(b))
  }
  for (const group of names.values()) {
    if (group.length < 2) continue
    group.sort((a,b) => a.key < b.key ? -1 : 1)
    group.forEach((row, i) => { row.name += ' · ' + (i + 1) })
  }
  return [...rows.values()]
}
