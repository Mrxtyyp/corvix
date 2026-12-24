// 只读交接与普通对话分开。岗位仅提供提示词和模型引用，不启动执行器，也不把交接单写入对话历史。
const { randomUUID } = require('node:crypto')
const { requireThat: guard, sha } = require('./repository.cjs')
const { meter } = require('./usage.cjs')
const packet = require('./handoff-packet.cjs')

const latest = (t) => t.handoffs?.at(-1)
const PAGE = 10
const same = (t, record) => record.version === t.versions.length && record.hash === t.versions.at(-1)?.hash
function badge(t) {
  if (t.team?.closed) return
  const record = latest(t)
  if (record?.status === 'ready' && !same(t, record)) return
  return record?.status
}
const badResult = (error) => ({ status: 'unknown', error })

// 不跟随重定向，不重试，不留原始回复、工具参数或推理记录。
async function receive({ url, key }, body, model, unsafe, lifetime, parse = packet.answers) {
  let res
  try {
    res = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([lifetime, AbortSignal.timeout(120000)]),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }, body,
    })
    if (!res.ok) {
      await res.body?.cancel()
      const error = '服务返回 HTTP ' + res.status
      return [400, 401, 403, 404, 422, 429].includes(res.status) ? { status: 'failed', error } : badResult(error)
    }
    const chunks = []
    let bytes = 0
    for await (const part of res.body) {
      bytes += part.length
      if (bytes > 512 * 1024) return badResult('回复过大，未保留正文')
      chunks.push(part)
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const choice = data?.choices?.[0]
    const msg = choice?.message
    const usage = meter()
    if (data?.usage) usage.chat(data.usage, { url, model })
    if (!msg || msg.role !== 'assistant' || msg.tool_calls || msg.function_call || msg.refusal ||
      (choice.finish_reason && choice.finish_reason !== 'stop') || typeof msg.content !== 'string')
      return badResult('未收到完整的纯文本答复')
    const rows = parse(msg.content, unsafe)
    guard(rows.length <= 100, '回复过长')
    return { status: 'ready', summary: rows.map((r) => r.text).join('\n'), usage: data.usage ? usage.total() : null }
  } catch {
    return badResult(res ? '回复不完整、超限或含敏感内容，未保存' : '连接中断或超时，可能已计费')
  }
}

function recover(t) {
  const item = latest(t)
  if (item?.status !== 'sending') return false
  Object.assign(item, badResult('上次退出时仍在等待回复，可能已计费'), { ended: Date.now() })
  return true
}

function create({ store, roster, refresh, destination, unsafe, finish }) {
  const lifetime = new AbortController()
  // 只有一个窗口可以持有当前预览。退出、关闭或切换来源都不保留授权。
  let panel
  function blocked(t, all) {
    if (t.team?.closed) return '协作已结束，只能查看交接记录'
    if (t.issue || t.scanError || !t.versions.length) return '来源版本无法核实，请先检查工作树'
    if (t.op || t.preview || t.reviews?.some((r) => r.status === 'sending') ||
      (t.team && all.some((x) => x.parentTeam === t.id && x.op))) return '原任务仍在执行或等待确认，请先处理'
    return ''
  }
  function available(agent) {
    if (!agent.enabled || agent.executor?.kind !== 'api' || unsafe(agent.prompt)) return null
    const target = destination(agent.executor)
    if (!target.ok || unsafe(agent.name) || unsafe(target.name) || unsafe(target.host) || unsafe(target.model)) return null
    return { id: agent.id, rev: agent.rev, name: agent.name, service: target.name, host: target.host, model: target.model, bind: target.bind }
  }
  function build(t, input) {
    const { ids, note, record } = input
    const item = latest(t)
    guard(!['sending', 'unknown'].includes(item?.status), '请先核实上一笔交接')
    const base = { version: t.versions.length, hash: t.versions.at(-1).hash, rev: t.rev }
    if (record !== undefined) {
      guard(item && item.id === record && item.status === 'ready' && same(t, item), '交接记录或来源版本已变化')
      guard(Array.isArray(ids) && ids.length, '请至少选择一项答复')
      const text = packet.choose(packet.answers(item.summary, unsafe), ids, note, unsafe)
      return { ...base, record, text, bytes: Buffer.byteLength(text) }
    }
    guard(item?.status !== 'ready' || !same(t, item), '请先交回或结束上次交接')
    const agent = roster.checked(input.agentId, input.agentRev)
    const target = available(agent)
    guard(target && target.bind === input.bind, '接收岗位或模型配置已变化，请重新选择')
    const rows = packet.candidates(t, unsafe)
    const text = packet.choose(rows, ids, note, unsafe)
    const body = packet.request(target.model, agent.prompt, text, unsafe, rows)
    return { ...base, target, text, body, bytes: Buffer.byteLength(body) }
  }
  function check(t, pending, all) {
    const reason = blocked(t, all)
    guard(!reason, reason)
    guard(pending && t.rev === pending.view.rev && same(t, pending.view), '来源已变化，请重新预览')
    const fresh = build(t, pending.input)
    guard(JSON.stringify(fresh) === JSON.stringify(pending.view) && !unsafe(fresh), '内容或接收方已变化，请重新预览')
    return fresh
  }
  function view(all, epoch) {
    if (!panel || panel.epoch !== epoch) return
    const t = all.find((x) => x.id === panel.task)
    if (!t) return
    const total = t.handoffs?.length ?? 0
    const records = (t.handoffs ?? []).slice(-panel.limit).reverse().map((r) => ({ ...r, stale: !same(t, r) }))
    const item = records[0]
    const version = t.versions.length
    let reason = blocked(t, all)
    let rows = []
    const returning = item?.status === 'ready' && !item.stale
    if (!reason && !['sending', 'unknown'].includes(item?.status)) {
      try {
        rows = returning ? packet.answers(item.summary, unsafe) : packet.candidates(t, unsafe)
      } catch {
        reason = '材料已被遮蔽或不可用，请结束本次交接'
      }
    }
    let preview
    if (panel.pending) {
      try {
        preview = { ...check(t, panel.pending, all), id: panel.pending.id }
      } catch {
        panel.pending = null
        panel.notice = '旧预览已失效，请核对来源与接收方后重新预览'
      }
    }
    return { task: t.id, title: t.title, rev: t.rev, version, hash: t.versions.at(-1)?.hash, records, total, rows, closed: !!t.team?.closed,
      targets: roster.all().map(available).filter(Boolean), blocked: reason, returning, preview, notice: panel.notice }
  }
  function complete(task, id, result) {
    const t = store.get(task)
    const record = latest(t)
    if (record?.id !== id || record.status !== 'sending') return
    Object.assign(record, unsafe(result) ? badResult('返回内容无法安全保留') : result, { ended: Date.now() })
    store.save(t)
  }
  function action(req, cmd, epoch) {
    const { task, action } = req
    if (action === 'close') {
      if (panel?.task === task) panel = null
      return
    }
    guard(typeof task === 'string', '请指定交接来源')
    const t = store.get(task)
    guard(t.type === 'repo' && t.mode === 'chat' && !t.parentTeam, '仅支持项目对话或协作主任务')
    if (action === 'open') {
      if (!t.op) refresh(t)
      panel = { task, epoch, limit: PAGE }
      return
    }
    guard(panel?.task === task && panel.epoch === epoch, '交接窗口已变化，请重新打开')
    if (action === 'more') {
      panel.limit += PAGE
      return
    }
    guard(!t.team?.closed, '协作已结束，只能查看交接记录')
    if (action === 'cancel') {
      guard(panel.pending && panel.pending.id === req.preview, '预览已变化')
      panel.pending = null
      return
    }
    if (action === 'archive') {
      const r = latest(t)
      guard(r && r.id === req.record && ['unknown', 'ready'].includes(r.status) && !panel.pending, '无法结束这条交接')
      guard(req.confirm === true, '请先确认已核实记录')
      r.archived = Date.now()
      r.previous = r.status
      r.status = 'archived'
      return store.save(t, cmd)
    }
    if (!t.op) refresh(t)
    const all = store.all()
    if (action === 'prepare') {
      panel.pending = null
      const reason = blocked(t, all)
      guard(!reason, reason)
      guard(t.rev === req.sourceRev, '来源已变化，请重新核对')
      const input = { ids: req.ids, note: req.note ?? '', record: req.record, agentId: req.agentId, agentRev: req.agentRev, bind: req.bind }
      const draft = build(t, input)
      guard(!unsafe(draft), '材料无法安全展示')
      panel.pending = { id: randomUUID(), input, view: draft }
      panel.notice = ''
      return
    }
    guard(action === 'approve' && panel.pending && panel.pending.id === req.preview, '预览已失效，请重新核对')
    const pending = panel.pending
    panel.pending = null
    const p = check(t, pending, all)
    if (p.record) {
      // 交回仅记在来源任务的交接记录中。不会写入模型上下文、验收结论或工作树。
      Object.assign(latest(t), { status: 'returned', returned: Date.now(), result: { text: p.text } })
      return store.save(t, cmd)
    }
    const cfg = destination(roster.checked(p.target.id, p.target.rev).executor, true)
    guard(cfg.ok && cfg.bind === p.target.bind && cfg.model === p.target.model && cfg.host === p.target.host, '服务配置已失效')
    const id = pending.id
    t.handoffs ??= []
    t.handoffs.push({ id, version: p.version, hash: p.hash, text: p.text, title: p.target.name, host: p.target.host,
      model: p.target.model, agentId: p.target.id, agentRev: p.target.rev, digest: sha(p.body), bytes: p.bytes,
      at: Date.now(), status: 'sending' })
    // 命令去重与发送意图同事务落盘，网络失败不回滚或重投。
    store.save(t, cmd)
    receive(cfg, p.body, p.target.model, unsafe, lifetime.signal).then((result) => finish(() => complete(task, id, result)))
  }
  return { action, view, close: () => lifetime.abort() }
}
module.exports = { create, recover, badge, receive }
