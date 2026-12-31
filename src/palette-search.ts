import type { taskQueue } from './task-queue'

export const paletteLimit = 80

// 直接匹配先占位，剩余名额才按队列顺序补充协作任务。
export function extraTeams(queue: Pick<ReturnType<typeof taskQueue>, 'teams' | 'tasks'>,
  query: string, directIds: ReadonlySet<string>, remaining: number) {
  const matches: { id: string; title: string; hint: string }[] = []
  const words = query.toLowerCase().match(/\S+/g)
  if (!words || remaining <= 0) return matches
  const seen = new Set(directIds)
  for (const { id } of queue.teams) {
    if (seen.has(id)) continue
    seen.add(id)
    const task = queue.tasks.get(id)!
    const title = task.title.toLowerCase()
    const roles = new Set<string>()
    const matched = words.every(word => {
      if (title.includes(word)) return true
      const person = task.team!.people.find(p => p.title.toLowerCase().includes(word))
      if (!person) return false
      roles.add(person.title.trim())
      return true
    })
    if (!matched) continue
    const hint = [...roles].slice(0, 2).join('、') + (roles.size > 2 ? '等' : '')
    matches.push({ id, title: task.title, hint })
    if (matches.length >= remaining) break
  }
  return matches
}
