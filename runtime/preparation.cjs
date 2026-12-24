// 提前准备只消费已确认的需求。每份记录归属一次开发操作，不生成 turnInfo 或测试结论。
const { requireThat: guard, sha } = require('./repository.cjs')
const { receive } = require('./handoff.cjs')
const { makePacket, parseSuggestions } = require('./preparation-packet.cjs')

const requirements = (t) => ({
  title: t.title, goal: t.goal, note: t.team.note,
  conditions: t.conditions.map((c) => c.text),
})
const revision = (t) => sha(JSON.stringify(requirements(t)))

function recover(t) {
  let changed = false
  for (const record of t.preparations ?? []) {
    for (const item of record.items) {
      if (item.status !== 'sending') continue
      Object.assign(item, { status: 'unknown', ended: Date.now(), error: '上次退出时未收到完整答复，可能已计费' })
      changed = true
    }
  }
  return changed
}

function history(t) {
  // 未消费的批准只进审计，不能改变清单归属。已派发的新操作即使同轮也会替代旧需求。
  const latest = [...t.operations, t.op].findLast((op) => op?.consumed && op.turnInfo?.kind === 'dev')
  const key = revision(t)
  return t.preparations.map(({ id, round, digest, items }) => ({
    id, round, items, expired: id !== latest?.id || digest !== key,
  }))
}

function create({ store, check, destination, unsafe, finish }) {
  const lifetime = new AbortController()
  function resolve(t, role, extra, sending) {
    const member = t.team.people.find((p) => p.role === role)
    guard(member && (role === 'qa' || role === 'arch'), '请选择本任务的测试或架构岗位')
    const agent = check(member)
    guard(agent.executor.kind === 'api', '提前准备仅支持模型服务，不能使用 CLI')
    const target = destination(agent.executor, sending)
    guard(target.ok, target.reason)
    const detail = target.name + ' · ' + target.host + ' · ' + target.model
    guard(!unsafe(detail) && !unsafe(agent.name), '请核对接收方配置')
    const body = makePacket(role, { ...requirements(t), extra }, target.model, unsafe)
    const packet = { role, title: agent.name, agentRev: agent.rev, detail, body, bytes: Buffer.byteLength(body) }
    return { packet, target }
  }
  function preview(t, roles, extra, kind) {
    if (roles === undefined) return
    guard(Array.isArray(roles) && roles.length <= 2 && new Set(roles).size === roles.length, '准备岗位选择无效')
    if (!roles.length) return
    guard(kind === 'dev', '仅派发开发时可提前准备')
    return { note: extra, requests: roles.map((role) => resolve(t, role, extra, false).packet) }
  }
  function complete(task, id, role, result) {
    // 开发可能已结束或开始新一轮。只更新原操作对应的记录，避免覆盖进程回执或新一轮材料。
    const t = store.get(task)
    const item = t.preparations?.find((r) => r.id === id)?.items.find((x) => x.role === role)
    if (item?.status !== 'sending') return
    Object.assign(item, result, { ended: Date.now() })
    // 仅准备回包的写入不改变正式派发材料，不能让用户正在核对的复验预览失效。
    t.preparationUpdates = (t.preparationUpdates ?? 0) + 1
    store.save(t)
  }
  function approve(t, plan) {
    if (!plan) return
    // 审批和实际派发前均逐项核对。凭据只在派发时取出，不写入预览或持久化记录。
    const bind = (parent, sending) => plan.requests.map((approved) => {
      const { packet, target } = resolve(parent, approved.role, plan.note, sending)
      guard(JSON.stringify(approved) === JSON.stringify(packet), '准备内容或岗位已改变，请重新预览')
      return target
    })
    bind(t, false)
    return (parent) => {
      const targets = bind(parent, true)
      const { id, turnInfo } = parent.op
      return () => {
        const consumed = Date.now()
        const items = plan.requests.map(({ role, title, detail, bytes }) =>
          ({ role, title, detail, bytes, consumed, status: 'sending' }))
        ;(parent.preparations ??= []).push({ id, round: turnInfo.round, digest: revision(parent), items })
        store.save(parent)
        for (const [i, { role, body }] of plan.requests.entries()) {
          const target = targets[i]
          receive(target, body, target.model, unsafe, lifetime.signal, parseSuggestions)
            .then((result) => finish(() => complete(parent.id, id, role, result)))
        }
      }
    }
  }
  return { preview, approve, close: () => lifetime.abort() }
}

module.exports = { create, recover, history }
