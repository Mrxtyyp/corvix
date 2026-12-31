import type { Task } from './model'
import type { taskQueue } from './task-queue'

export const paletteLimit = 80
type Queue = Pick<ReturnType<typeof taskQueue>, 'teams' | 'tasks'>
export type Project = { name: string; repeat: boolean; code?: string }

// 投影已有源项目路径。只取末段，独立空间和用户主目录都不能当作项目名。
export function projectName(task: Task) {
  const source = task.repo?.source
  if (typeof source !== 'string') return ''
  const path = source.replace(/\\/g, '/').replace(/\/+$/, '')
  if (/^(?:[a-z]:)?\/(?:users|home|documents and settings)\/[^/]+$/i.test(path) ||
    /\/agent-spaces\/[^/]+$/i.test(path) || /^\/\/[^/]+$/.test(path)) return ''
  const name = path.slice(path.lastIndexOf('/') + 1).trim()
  return /^(?:\.{1,2}|[a-z]:|~)$/i.test(name) ? '' : name
}

const fold = (text: string) => text.normalize('NFC').toLowerCase()
// 真实目录也可能叫“独立空间”。按用户看到的名称消歧和匹配，保留原始项目身份。
const displayKey = (name: string) => fold(name || '独立空间')
export const searchWords = (text: string) => fold(text).match(/\S+/g) ?? []

// 在筛选之前按完整协作队列分组，保证搜索、收件箱和资料库显示同一标记。
export function teamProjects(queue: Queue) {
  const projects = new Map<string, Project>()
  const titles = new Map<string, Map<string, string[]>>()
  for (const { id } of queue.teams) {
    if (projects.has(id)) continue
    const task = queue.tasks.get(id)!
    const title = fold(task.title.trim())
    const name = projectName(task)
    const group = titles.get(title) ?? new Map<string, string[]>()
    const key = displayKey(name)
    const ids = group.get(key) ?? []
    ids.push(id)
    group.set(key, ids)
    titles.set(title, group)
    projects.set(id, { name, repeat: false })
  }
  for (const group of titles.values()) {
    for (const ids of group.values()) {
      if (group.size === 1 && ids.length === 1) continue
      // UUID 前六位也可能相同，遇到碰撞再延长。编号仅用于显示，打开任务仍用完整 ID。
      let size = 6
      while (ids.length > 1 && new Set(ids.map(id => id.slice(0, size))).size < ids.length) size++
      for (const id of ids) {
        const project = projects.get(id)!
        project.repeat = true
        if (ids.length > 1) project.code = id.slice(0, size)
      }
    }
  }
  return projects
}

// 只允许同一条记录的标题、显示的项目短名及已分配岗位名参与匹配。
export function matchTask(task: Task, words: string[], project?: Project) {
  const title = fold(task.title)
  const name = displayKey(project?.name ?? projectName(task))
  const roles = new Set<string>()
  let byProject = false
  for (const word of words) {
    if (title.includes(word)) continue
    if (name.includes(word) || (project?.code && ('#' + project.code).toLowerCase() === word)) {
      byProject = true
      continue
    }
    const person = task.team?.people.find(p => fold(p.title).includes(word))
    if (!person) return
    roles.add(person.title.trim())
  }
  const hint = [...roles].slice(0, 2).join('、') + (roles.size > 2 ? '等' : '')
  return byProject ? { hint, byProject } : { hint }
}

// 直接匹配先占位，剩余名额才按队列顺序补充协作任务。
export function extraTeams(queue: Queue, query: string, directIds: ReadonlySet<string>, remaining: number,
  projects = teamProjects(queue)) {
  const matches: { id: string; title: string; hint: string; byProject?: boolean }[] = []
  const words = searchWords(query)
  if (!words.length || remaining <= 0) return matches
  const seen = new Set(directIds)
  for (const { id } of queue.teams) {
    if (seen.has(id)) continue
    seen.add(id)
    const task = queue.tasks.get(id)!
    const match = matchTask(task, words, projects.get(id))
    if (!match) continue
    matches.push({ id, title: task.title, ...match })
    if (matches.length >= remaining) break
  }
  return matches
}
