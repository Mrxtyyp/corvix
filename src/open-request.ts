// 新建任务时“哪一次打开结果能用来建任务”的规则。单独成模块，方便不经界面直接测试。
// 规则：只认最近一次“打开”或“选择仓库”请求的成功结果；用户在结果回来之前或之后手动改了路径，
// 这次请求就作废，迟到的结果既不能改回输入框，也不能用来建任务，必须重新打开。
import type { Command, Data, Opened } from './model'

export type ProjectProps = {
  data: Data
  send: Command
  close: (() => void) | undefined
  pending: boolean
  blocked: boolean
  notice: string
}

export type Selection = {
  // 最近一次打开请求的编号；用户手动编辑路径后清空
  asked: string | null
  // 输入框里的路径
  path: string
}

export const initial = (path = ''): Selection => ({ asked: null, path })

// 用户手动编辑路径：作废正在等待或已经返回的打开结果。
export const edit = (_s: Selection, path: string): Selection => ({ asked: null, path })

// 发出一次打开请求（粘贴路径后点“打开”，或用系统选择器选目录）。
export const ask = (s: Selection, id: string): Selection => ({ ...s, asked: id })

// 当前这次请求对应的成功结果；不是这次请求的（旧的、迟到的、已作废的）一律不算。
export const current = (s: Selection, opened?: Opened | null): Opened | null =>
  s.asked && opened && opened.req === s.asked ? opened : null

// 结果回来时，把输入框规范成仓库的真实路径（系统选择器选的目录、带符号链接的路径）。
// 请求已因编辑作废时不动输入框。
export const adopt = (s: Selection, opened?: Opened | null): Selection => {
  const o = current(s, opened)
  return o && s.path !== o.path ? { ...s, path: o.path } : s
}

// 项目对话可以从有未提交改动的仓库开始，但要用户确认过。确认只对这一次打开的结果有效：
// 换了路径或重新打开（请求编号变了），都要重新确认。ack 是用户勾选时的请求编号。
export const canChat = (s: Selection, opened: Opened | null | undefined, ack: string | null): boolean => {
  const o = current(s, opened)
  return !!o && s.path.trim() === o.path && (!o.dirty || ack === o.req)
}

// 能否用这个结果建任务：是这次请求的成功结果、工作区干净、输入框和结果是同一个路径。
export const canCreate = (s: Selection, opened?: Opened | null): boolean => {
  const o = current(s, opened)
  return !!o && !o.dirty && !o.plain && s.path.trim() === o.path
}
