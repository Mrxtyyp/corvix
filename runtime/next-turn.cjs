// 下一轮只存本机待发文字。没有定时器，退出、回执和模型切换都不能触发派发。
const { randomUUID } = require('node:crypto')
const { requireThat: guard } = require('./repository.cjs')

function create({ store, target, refresh, start, unsafe }) {
  let preview
  function detail(t) {
    guard(t && !t.op && !t.preview && !t.issue && !t.scanError && !t.chat.unsent, '请先核实当前轮和退回的插话')
    guard(!t.reviews?.some(r => r.status === 'sending'), '独立复核还在进行中，请等待完成')
    const head = t.nextMessages?.[0]
    guard(head && !unsafe(head.text), '队首文字已变化或含敏感内容，请编辑后再预览')
    const to = target(t)
    guard(to.ok && to.granted, '请先核对并同意当前对话的接收方')
    const v = t.versions.at(-1)
    const value = { task: t.id, rev: t.rev, version: t.versions.length, hash: v.hash, item: head.id, text: head.text,
      queueRev: t.queueRev, access: t.chat.access, agent: t.chat.agent?.title, ...to }
    guard(!unsafe(JSON.stringify(value)), '接收方或材料已被遮蔽，请先核实')
    return value
  }
  function view(all, epoch, selected, outage) {
    if (!preview) return
    if (preview.epoch === epoch && preview.value.task === selected && !outage && preview.until > Date.now()) {
      try {
        const current = detail(all.find(t => t.id === selected))
        if (JSON.stringify(current) === JSON.stringify(preview.value)) return { ...current, id: preview.id }
      } catch { /* 接收方或任务状态不可用时撤销许可，只保留待发文字。 */ }
    }
    preview = undefined
  }
  function action(t, req, cmd, epoch) {
    guard(t.type === 'repo' && t.mode === 'chat' && !t.team && !t.parentTeam, '只支持普通项目或岗位对话')
    if (req.action === 'cancel') {
      if (preview?.id === req.preview) preview = undefined
      return
    }
    guard(req.queueRev === (t.queueRev ?? 0), '待发队列已变化，请重新核对')
    const list = t.nextMessages ?? []
    const index = list.findIndex(x => x.id === req.item)
    if (req.action === 'prepare' || req.action === 'approve') {
      guard(index === 0 && !t.op, '请等当前轮结束，按队列顺序预览')
      const previous = preview
      preview = undefined
      refresh(t)
      guard(req.rev === t.rev && req.version === t.versions.length, '任务或版本已变化，请重新预览')
      const value = detail(t)
      if (req.action === 'prepare') {
        preview = { id: randomUUID(), value, epoch, until: Date.now() + 600000 }
        return
      }
      guard(req.confirm === true && previous && previous.id === req.preview && previous.epoch === epoch &&
        previous.until > Date.now() && JSON.stringify(previous.value) === JSON.stringify(value), '待发预览已失效，请重新核对')
      return start(t, value, cmd)
    }
    if (['add', 'edit'].includes(req.action)) {
      guard(typeof req.text === 'string' && req.text.trim() && req.text.length <= 4000, '待发文字请填写 1 到 4000 字')
      guard(!req.skills?.length && !req.agents?.length && !unsafe(req.text), '仅支持不含敏感信息的文字，不带技能和收件人')
    }
    if (req.action === 'resolve-return' || (req.action === 'add' && (req.returned || t.chat.unsent))) {
      // 插话回填后，转存当前草稿和解除退回标记必须同一事务落盘。旧窗口不能清理另一轮。
      guard(!t.op && t.chat.unsent && t.chat.unsent.id === req.returned, '退回的插话已变化，请重新核对')
      delete t.chat.unsent
    }
    if (req.action === 'resolve-return') {
      guard(req.confirm === true, '请先确认已处理退回的插话')
    } else if (req.action === 'add') {
      guard(list.length < 10, '下一轮最多暂存 10 条，请先处理已有消息')
      list.push({ id: req.id, text: req.text })
    } else {
      guard(index >= 0, '消息已被处理')
      if (req.action === 'edit') list[index].text = req.text
      else if (req.action === 'remove') list.splice(index, 1)
      else {
        guard(req.action === 'move' && [1, -1].includes(req.by) && list[index + req.by], '无法继续调整顺序')
        list.splice(index + req.by, 0, ...list.splice(index, 1))
      }
    }
    preview = undefined
    t.nextMessages = list
    t.queueRev = req.queueRev + 1
    store.save(t, cmd)
  }
  return { action, view }
}
module.exports = { create }
