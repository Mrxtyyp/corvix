// 文件核查是时间点快照。每次投影都重新叠加调度状态，不能让旧的“空闲”覆盖新的占用。
const path = require('node:path')
const { Worker } = require('node:worker_threads')
const { requireThat: guard } = require('./repository.cjs')

const { unresolved } = require('./consult.cjs')
const { accepted } = require('./snapshot.cjs')
const managed = (t) => t.type === 'repo' && !t.repo.plain && !t.parentTeam
function closed(t) {
  const last = t.team ? t.team.closed : t.decisions?.at(-1)
  // 协作任务验收后把同一份内容提交进去，仍算已经结束。
  if (t.team && accepted(t)) return true
  if (!last || last.version !== t.versions.length || last.hash !== t.versions.at(-1)?.hash) return false
  if (t.team) return true
  return last.label === '已验收' && !t.plan?.some((s) => s.status !== 'done')
}

function project(result, all, leases, pending, outage) {
  const tasks = new Map(all.map((t) => [t.id, t]))
  const held = new Map(leases.map((l) => [l.workspace, l]))
  const occupied = (job) => {
    const lease = held.get(job.repo.dir)
    return !!job.op || !lease || lease.owner !== null || lease.generation !== (job.generation ?? 0)
  }
  const busyParents = new Set(all.filter((x) => x.parentTeam && occupied(x)).map((x) => x.parentTeam))
  const stale = all.filter(managed).length !== result.trees.length || result.trees.some((tree) =>
    tasks.get(tree.id)?.rev !== tree.rev)
  const incomplete = result.partial || result.trees.some((tree) => tree.invalid || tree.special)
  const trees = result.trees.map((tree) => {
    const t = tasks.get(tree.id)
    const reasons = [...tree.reasons]
    const occupancy = !t || outage || tree.invalid ? '占用待核实' : t.op ? t.op.phase :
      occupied(t) ? '占用待核实' : busyParents.has(t.id) ? '关联岗位占用' : '当前无任务占用'
    if (!t || stale || outage) reasons.push('状态已变化，请重新核对')
    if (t) {
      if (occupied(t)) reasons.push(t.op?.phase ? '任务占用 · ' + t.op.phase : '工作树占用未核实')
      if (busyParents.has(t.id)) reasons.push('关联岗位仍占用工作树')
      if (t.preview || t.op?.pending || pending.has(t.id)) reasons.push('仍有待确认的操作')
      if (t.reviews?.some((r) => ['sending', 'unknown'].includes(r.status))) reasons.push('复核尚未结束或结果未知')
      if (t.consults?.some(b => b.items.some(unresolved))) reasons.push('岗位咨询尚未结束或结果未知，请在原会话核实')
      if (t.preparations?.some((r) => r.items.some((x) => x.status === 'sending' || (x.status === 'unknown' && !x.archived))))
        reasons.push('提前准备尚未结束或结果未知，请在任务中心核实')
      if (['sending', 'unknown', 'ready'].includes(t.handoffs?.at(-1)?.status)) reasons.push('交接尚未核实或交回')
      if (t.issue || t.scanError) reasons.push('任务现场待核实')
      if (!closed(t)) reasons.push('当前版本尚未结束')
      const v = t.versions.at(-1)
      if (!tree.invalid && (tree.commit !== v?.head || tree.branch !== v?.ref || tree.baseline !== v?.baseline))
        reasons.push('当前分支或提交与任务记录不一致')
      // 历史版本只保留变更层级，不单独保存索引摘要。磁盘变干净也不能覆盖当初尚未提交的交付。
      if (!tree.invalid && !tree.dirty && (v?.untracked?.length ||
        v?.diff?.some((d) => d.layer !== '已提交'))) reasons.push('磁盘与任务记录的变更不一致')
      if (t.nextMessages?.length) reasons.push('有下一轮待发消息')
      if (t.chat?.unsent) reasons.push('有未送达的消息')
    }
    if (incomplete && !tree.invalid) reasons.push('本次核对范围不完整')
    return { ...tree, reasons, occupancy }
  })
  return { ...result, trees, stale, incomplete }
}

function create({ store, root, publish }) {
  let job, result, rescan = false
  function action(req) {
    guard(['scan', 'close'].includes(req.action), '并行管理只支持核对和关闭预览')
    if (req.action === 'close') {
      result = undefined
      rescan = false
      return
    }
    if (job) {
      // 关闭后立即重开时不能把上一轮的旧快照当作新扫描结果。
      if (!result) rescan = true
      result = { loading: true }
      return
    }
    const tasks = store.all().filter(managed).map(({ id, rev, repo }) => ({ id, rev, repo }))
    if (!tasks.length) {
      result = { trees: [], pairs: [], at: Date.now() }
      return
    }
    const at = Date.now()
    const worker = new Worker(path.join(__dirname, 'parallel-scan.cjs'), {
      // 主目录只用来认用户自己的 Git 忽略规则，见 repo.cjs 的 excludesFile。
      workerData: { tasks, root }, execArgv: [], env: { ...require('./platform.cjs').gitEnv, CORVIX_USER_HOME: process.env.CORVIX_USER_HOME ?? '' },
    })
    job = worker
    result = { loading: true }
    function finish(value) {
      if (job !== worker) return
      job = null
      if (!result) return
      publish(() => {
        if (rescan) {
          rescan = false
          return action({ action: 'scan' })
        }
        result = value ? { ...value, at } : { error: '未能完成核对，请刷新后再试。' }
      })
    }
    worker.once('message', finish)
    worker.once('error', () => finish())
    worker.once('exit', () => finish())
  }
  function view(tasks, teams, exchange, outage) {
    if (!result?.trees) return result
    const pending = new Set(teams.filter((t) => t.preview).map((t) => t.id))
    if (exchange?.preview) pending.add(exchange.task)
    const leases = store.db.prepare('SELECT workspace, generation, owner FROM leases').all()
    return project(result, tasks, leases, pending, outage)
  }
  return { action, view, close() { result = undefined; job?.unref() } }
}

module.exports = { create, project }
