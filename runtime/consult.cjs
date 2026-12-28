// 项目对话中的 @ 只咨询文字。独立记录收件人和每次请求，不创建执行者，不进入模型历史和正式复验。
const { randomUUID } = require('node:crypto')
const { requireThat: guard, sha } = require('./repository.cjs')
const { receive } = require('./handoff.cjs')
const { request } = require('./handoff-packet.cjs')
const { OFFICIAL, modelEndpoint } = require('./official-site.cjs')

const unresolved = item => item.status === 'sending' || (item.status === 'unknown' && !item.checked)
const same = (t, b) => b.version === t.versions.length && b.hash === t.versions.at(-1)?.hash
const pending = t => t.consults?.some(b => b.items.some(unresolved))
const latest = (b, agentId) => b.items.findLast(item => item.agentId === agentId)

function recover(t) {
  let changed = false
  for (const b of t.consults ?? []) for (const item of b.items) {
    if (item.status !== 'sending') continue
    item.status = 'unknown'
    item.error = '上次退出时未收到完整回复，可能已计费'
    changed = true
  }
  return changed
}

function create({ store, roster, destination, unsafe, finish, refresh, row }) {
  const lifetime = new AbortController()
  let preview

  function resolve(t, input, sending, inspectDirectory = true) {
    guard(!t.issue && !t.scanError && !t.op && !t.preview && !t.readOnly && t.versions.length, '请先核实项目状态或等待当前操作结束')
    const retry = input.retry
    const b = retry && t.consults?.find(x => x.id === retry.batch)
    const all = roster.all()
    let text, refs, prior
    if (retry) {
      guard(b && same(t, b), '咨询版本已变化，请按新版本重新提问')
      const item = latest(b, retry.agentId)
      guard(item && item.id === retry.attempt && (item.status === 'failed' || (item.status === 'unknown' && item.checked)), '该岗位无需补问，或请先核实账单')
      // 固定原岗位身份，允许修正配置后补问。新版配置和正文仍须与这次预览逐项相符。
      const current = all.find(a => a.id === item.agentId)
      guard(current?.enabled, '原岗位已停用或不存在，请先在成员中核对')
      prior = item
      refs = [{ id: item.agentId, rev: current.rev }]
      text = b.text
    } else {
      guard(!pending(t), '请先等待已有咨询结束，或核实结果未知的请求')
      refs = input.agents
      text = input.text
    }
    guard(typeof text === 'string' && text.trim() && text.length <= 2000, '请输入不超过 2000 字的咨询内容')
    guard(Array.isArray(refs) && refs.length && refs.length <= 6 && new Set(refs.map(a => a?.id)).size === refs.length, '一次请选择 1 至 6 个不同岗位')
    const targets = []
    const packets = refs.map(ref => {
      const a = roster.checked(ref?.id, ref?.rev)
      guard(!t.consults?.some(batch => batch.items.some(i => i.agentId === a.id && unresolved(i))), '该岗位仍有咨询待核实或正在发送')
      guard(a.enabled && a.executor?.kind === 'api', '请选择启用的文字 API 岗位。CLI 岗位请通过协作计划安排。')
      guard(all.filter(x => x.name.toLowerCase() === a.name.toLowerCase()).length === 1, '存在同名岗位，请先在成员中改名')
      guard(!a.directory || (a.directory === t.repo.source && a.sourceId === t.repo.sourceId), '所选岗位属于其他项目，请重新选择')
      if (a.directory && inspectDirectory) roster.sourceFor(a)
      const dest = destination(a.executor, sending)
      guard(dest.ok, dest.reason)
      const billing = modelEndpoint(dest.baseUrl, OFFICIAL) ? '官方积分' : '自备 API'
      let body
      try {
        body = request(dest.model, '仅作独立咨询，不能代替正式复验。岗位说明：\n' + a.prompt, text, unsafe, [], { consulting: true })
      } catch (cause) {
        throw new Error('咨询材料无法发送，请检查' + (cause.field === 'prompt' ? '岗位提示词' : '问题和模型名称') + '，移除路径、敏感内容和补丁，列表请使用编号。', { cause })
      }
      targets.push(dest)
      const packet = { agentId: a.id, agentRev: a.rev, title: a.name, icon: a.icon, detail: dest.name + ' · ' + dest.model + ' · ' + dest.baseUrl,
        billing, body, fingerprint: sha(JSON.stringify([dest.bind, body])) }
      guard(!unsafe(JSON.stringify(packet)), '咨询材料包含敏感内容')
      return packet
    })
    const changed = !!prior && (prior.agentRev !== packets[0].agentRev || prior.fingerprint !== packets[0].fingerprint)
    return { targets, draft: { task: t.id, version: t.versions.length, hash: t.versions.at(-1).hash, text, packets, retry, changed } }
  }

  function complete(task, batch, id, result) {
    // 响应可能跨会话、跨版本、乱序到达。每次重读记录，仅完成本次请求。
    const t = store.get(task)
    const item = t.consults?.find(x => x.id === batch)?.items.find(x => x.id === id)
    if (item?.status !== 'sending') return
    if (unsafe(JSON.stringify(result))) result = { status: 'unknown', error: '回复无法安全展示' }
    Object.assign(item, result, { ended: Date.now() })
    store.save(t)
  }

  function view(tasks, epoch, selected, outage) {
    if (!preview) return
    const t = tasks.find(x => x.id === selected)
    if (!t || outage || preview.epoch !== epoch || preview.rev !== t.rev || preview.until <= Date.now()) {
      preview = undefined
      return
    }
    try {
      const { draft } = resolve(t, preview.input, false, false)
      if (JSON.stringify(draft) === preview.signature) return { ...draft, id: preview.id }
    } catch { /* 目标失效时撤回预览，确认时也会重新核实。 */ }
    preview = undefined
  }

  function action(req, cmd, epoch) {
    if (req.action === 'cancel') {
      if (preview && req.preview === preview.id) preview = undefined
      return
    }
    const t = store.get(req.task)
    guard(t.type === 'repo' && t.mode === 'chat' && !t.team && !t.parentTeam && !t.chat.agent, '请从项目对话发起咨询')
    if (req.action === 'acknowledge') {
      const b = t.consults?.find(x => x.id === req.batch)
      const item = b && latest(b, req.agentId)
      guard(req.confirm === true && item?.status === 'unknown' && !item.checked && req.attempt === item.id, '待核实的咨询已变化')
      item.checked = Date.now()
      return store.save(t, cmd)
    }
    guard(req.action === 'prepare' || req.action === 'approve', '无效的咨询操作')
    if (!t.op) refresh(t)
    guard(req.rev === t.rev && req.version === t.versions.length, '对话或版本已变化，请重新预览')
    if (req.action === 'prepare') {
      preview = undefined
      const retry = req.retry && { batch: req.retry.batch, attempt: req.retry.attempt, agentId: req.retry.agentId }
      const input = { text: req.text, agents: req.agents, retry }
      const { draft } = resolve(t, input, false)
      preview = { id: randomUUID(), input, epoch, rev: t.rev, signature: JSON.stringify(draft), until: Date.now() + 600000 }
      return
    }
    guard(req.action === 'approve' && req.confirm === true && preview && req.preview === preview.id &&
      preview.epoch === epoch && preview.rev === t.rev && preview.until > Date.now(), '咨询预览已失效，请重新核对')
    const saved = preview
    preview = undefined
    const { targets, draft } = resolve(t, saved.input, true)
    guard(JSON.stringify(draft) === saved.signature, '咨询内容或接收方已变化，请重新预览')
    const { version, hash, text, packets, retry } = draft
    const batch = retry ? t.consults.find(x => x.id === retry.batch) : { id: saved.id, version, hash, text, items: [] }
    if (!retry) {
      if (!t.chat.titled && !t.consults?.length) t.title = '岗位咨询 · ' + packets.map(p => p.title).join('、').slice(0, 40)
      t.consults ??= []
      t.consults.push(batch)
    }
    const jobs = packets.map(({ body, ...info }) => {
      const item = { ...info, id: randomUUID(), at: Date.now(), status: 'sending' }
      batch.items.push(item)
      return item.id
    })
    // 一次确认先原子登记整批，再独立发送。失败、超时或重启都不自动补发。
    store.save(t, cmd, undefined, retry ? [] : [row(t, 'note', { text: '岗位咨询' }, batch.id)])
    for (const [i, id] of jobs.entries()) {
      const dest = targets[i]
      receive(dest, packets[i].body, dest.model, unsafe, lifetime.signal).then(result =>
        finish(() => complete(t.id, batch.id, id, result)))
    }
  }
  return { action, view, close() { lifetime.abort() } }
}
module.exports = { create, recover, unresolved }
