export type Version = {
  hash: string
  criteria: number
  focus?: string
  head: string
  ref: string
  diff: { layer: string; file: string; text: string }[]
}
export type Evidence = {
  item: string
  passed: boolean
  at: number
  source: string
  op?: string
  actual?: string[]
  expected?: string[]
  note?: string
  reference?: string
  legacy?: boolean
  version: number
}
export type Op = {
  id: string
  kind: string
  phase: string
  generation: number
  pid?: number
  child?: number
  observation?: { leader: boolean | null; group: boolean | null }
  version: number
  patch?: string
}
export type Task = {
  id: string
  title: string
  type: string
  state: string
  repo: { baseline: string }
  rev: number
  versions: Version[]
  events: { seq: number; title: string; version: number; at: number; output?: boolean; op?: string }[]
  evidence: Evidence[]
  decisions: { version: number; label: string }[]
  op?: Op
  preview?: Op
  operations: Op[]
  changed: boolean
  locked: boolean
  old: boolean
  hasLegacy?: boolean
  issue?: string
  scanError?: boolean
  results: { item: string; status: string }[]
  passed: boolean
}
export type Data = {
  selected?: string
  history: number
  epoch: number
  tasks: Task[]
  outage: string
  serial: number
}
export type Command = (type: string, extra?: Record<string, unknown>) => void
export type Model = {
  t: Task
  v: Version
  n: number
  history: boolean
  unverified: boolean
  failure: string
  send: Command
  locked: boolean
  results: Task['results']
  state: string
}
declare global {
  interface Window {
    workbench: {
      command: (msg: object) => void
      subscribe: (
        cb: (msg: { id?: string; data?: Data; error?: string; lost?: boolean }) => void,
      ) => () => void
    }
  }
}
export const time = (at: number) => new Date(at).toTimeString().slice(0, 8)
export const items = ['C1', 'C2']
export const detail = (item: string) => (item === 'C1' ? '默认模板保持两列' : '开启后末尾追加备注')
export const summary = (item: string) =>
  item === 'C1'
    ? '分别省略开关、传入 false。表头、顺序与三笔订单逐字一致。'
    : '传入 true。核对空值、英文逗号、双引号与单元格内换行。'
