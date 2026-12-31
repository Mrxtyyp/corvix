// 只拆分调度器已经选出的只读岗位。首次派发、回答问题、重试失败各自预览，互不携带补充文字。
const { requireThat: guard } = require('./repository.cjs')

function reviewGroups(view) {
  if (view.write || view.turns.some(x => x.active)) return
  const targets = view.stage === 'check' ? view.roles.map(role => ({ role })) : view.next
  if (!targets?.length) return
  const sets = { retry: [], reply: [], first: [] }
  for (const { role, node } of targets) {
    const last = view.turns.findLast(x => x.kind === 'check' && x.node === node &&
      x.role === role && x.round === view.round && !x.skipped)
    if (!last) sets.first.push(role)
    else if (last.phase === '正常退出' && last.verdict === '提问') sets.reply.push(role)
    else sets.retry.push(role)
  }
  if (!sets.retry.length && !sets.reply.length) return
  return Object.entries(sets).filter(([,roles]) => roles.length).map(([kind, roles]) => ({ kind, roles }))
}

function reviewPlan(view, req) {
  const groups = reviewGroups(view)
  if (!groups) {
    guard(req.reviewScope === undefined, '上次复验范围已失效，请重新预览')
    return view
  }
  guard(groups.length === 1 || req.reviewScope !== undefined, '请分别选择要答复或派发的岗位组')
  const group = req.reviewScope === undefined ? groups[0] : groups.find(g => g.kind === req.reviewScope)
  guard(group, '复验范围已失效，请重新选择')
  if (group.kind === 'reply') guard(typeof req.text === 'string' && req.text.trim(), '请填写给提问岗位的答复')
  // 工作流在生成 next 时已按岗位去重。保留原节点及顺序，永远不从客户端读取接收人清单。
  const scope = view.stage === 'check' ? { roles: group.roles } : { next: view.next.filter(x => group.roles.includes(x.role)) }
  return { ...view, ...scope, reviewScope: group.kind }
}
module.exports = { reviewGroups, reviewPlan }
