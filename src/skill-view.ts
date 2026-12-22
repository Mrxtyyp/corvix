// Skills 页面和输入框共用的纯函数。
import type { Skill, SkillFile } from './model'
export type Scope = 'all' | 'mine' | 'project' | 'github'
export const scripts = (files: SkillFile[]) => files.filter((f) => f.script).length
export const size = (n: number) => (n < 1024 ? n + ' B' : n < 1024 * 1024 ? Math.round(n / 1024) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB')
export const originText = (s: Skill) => (s.origin === 'project' ? '这个项目' : s.from ? 'GitHub · ' + s.from.repo : '我的')
// 名称、用途里每个词都要出现；名称开头就对上的排前面。
export function matchSkills(list: Skill[], query: string): Skill[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return list
  const rank = (s: Skill) => (s.name.startsWith(words[0]) ? 0 : s.name.includes(words[0]) ? 1 : 2)
  return list.filter((s) => words.every((w) => (s.name + ' ' + s.description).toLowerCase().includes(w))).sort((a, b) => rank(a) - rank(b))
}
export const filterSkills = (list: Skill[], scope: Scope, query: string) =>
  matchSkills(
    list.filter((s) => scope === 'all' || (scope === 'project' ? s.origin === 'project' : scope === 'github' ? !!s.from : s.origin === 'mine' && !s.from)),
    query,
  )
// 光标前面是不是正在打“/技能名”。要在开头或空白后面，路径里的斜杠不算。返回斜杠的位置和已经打的字。
export function slashAt(text: string, caret: number): { from: number; query: string } | null {
  const m = /(^|\s)\/([a-z0-9-]*)$/i.exec(text.slice(0, caret))
  return m ? { from: m.index + m[1].length, query: m[2] } : null
}
// 选好以后把“/技能名”从草稿里去掉，技能变成上面的标签。
export const cutSlash = (text: string, at: { from: number }, caret: number) => text.slice(0, at.from) + text.slice(caret)
