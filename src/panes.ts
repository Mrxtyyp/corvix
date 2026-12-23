// 右栏有哪些页签、数字写多少。看历史版本时只数那个版本自己的。
import type { Model, ReviewRecord } from './model'
export type Pane = 'info' | 'files' | 'changes' | 'reviews' | 'accept'
// 复核记录属不属于正在看的版本。改回原样会产生内容相同的两个版本，所以看历史时还要对上版本号；
// 当前版本只看内容：内容没变，之前的复核就仍然有效。
export const reviewOf = ({ v, n, history }: Model, r: ReviewRecord) => r.hash === v.hash && (!history || r.version === n)
export function paneList(m: Model): [Pane, string, (string | number)?][] {
  const { t, v, history, unverified, results } = m
  if (t.repo.plain) return [['info', '概况'], ['files', '文件']]
  const files = v.diff.length + (v.untracked?.length ?? 0)
  if (t.team) return [['info', '概况'], ['files', '文件'], ['changes', '变更', unverified ? '待核实' : files || undefined]]
  const reviews = (t.reviews ?? []).filter((r) => !history || reviewOf(m, r)).length
  const passed = results.filter((r) => r.status === '通过').length
  return [
    ['info', '概况'],
    ...(t.mode === 'chat' ? ([['files', '文件']] as [Pane, string][]) : []),
    ['changes', '变更', unverified ? '待核实' : files || undefined],
    ['reviews', '复核', reviews || undefined],
    ['accept', '验收', results.length && !t.lostConditions ? passed + '/' + results.length : undefined],
  ]
}
