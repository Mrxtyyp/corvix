// 右栏有哪些页签、数字写多少。看历史版本时只数那个版本自己的。
import type { Model } from './model'
export type Pane = 'info' | 'files' | 'changes' | 'reviews' | 'accept'
export function paneList({ t, v, history, unverified, results }: Model): [Pane, string, (string | number)?][] {
  if (t.repo.plain) return [['info', '概况'], ['files', '文件']]
  const files = v.diff.length + (v.untracked?.length ?? 0)
  const reviews = (t.reviews ?? []).filter((r) => !history || r.hash === v.hash).length
  const passed = results.filter((r) => r.status === '通过').length
  return [
    ['info', '概况'],
    ...(t.mode === 'chat' ? ([['files', '文件']] as [Pane, string][]) : []),
    ['changes', '变更', unverified ? '待核实' : files || undefined],
    ['reviews', '复核', reviews || undefined],
    ['accept', '验收', results.length ? passed + '/' + results.length : undefined],
  ]
}
