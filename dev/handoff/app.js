(() => {
  'use strict'

  const { create, groups, reviewer, developer } = globalThis.CorvixHandoff
  const session = create()
  const el = id => document.getElementById(id)
  const modal = el('modal')
  const action = el('action')
  let ticket = null

  function node(tag, text) {
    const element = document.createElement(tag)
    element.textContent = text
    return element
  }

  function renderRows(rows) {
    el('options').replaceChildren()
    groups.forEach((name, group) => {
      const list = document.createElement('fieldset')
      list.append(node('legend', name))
      rows.forEach((row, index) => {
        if (row.group !== group) return
        const label = document.createElement('label')
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.checked = row.checked
        input.onchange = () => {
          session.select(index, input.checked)
          update()
        }
        label.append(input, node(row.path ? 'code' : 'span', row.path || row.text))
        if (row.path) label.append(node('small', row.status))
        list.append(label)
      })
      if (list.childElementCount > 1) el('options').append(list)
    })
  }

  function update(message) {
    const { phase, version, rows, records } = session.state()
    const editing = phase === 'send' || phase === 'return'
    const outgoing = phase === 'send' || phase === 'received'
    const packet = editing ? session.preview() : records.at(-1)
    const selected = rows.filter(row => row.checked).length
    el('from').textContent = outgoing ? developer : reviewer
    el('to').textContent = el('recipient').textContent = outgoing ? reviewer : developer
    el('count').textContent = records.length
    el('sourceTitle').textContent = editing ? (outgoing ? '选择交接内容' : '选择交回内容') : '接收状态'
    el('total').textContent = editing ? `已选 ${selected} / ${rows.length}` : ''
    el('clear').hidden = !editing
    el('clear').disabled = !selected
    el('receipt').hidden = editing
    el('receipt').textContent = editing ? '' : outgoing
      ? '周岚已收到交接。准备交回后，可从收件内容和复核结果中重新勾选。'
      : '林舟已收到复核结果。双向交接完成，可查看两次收件正文。'
    el('title').textContent = editing ? (outgoing ? '交接预览' : '交回预览') : '收件正文'
    el('version').textContent = '版本 ' + version
    el('bytes').textContent = (packet?.bytes ?? 0) + ' B'
    el('body').textContent = packet?.body ?? '勾选至少一项后，在这里预览完整正文。'
    el('change').hidden = !editing
    el('hint').textContent = message || (editing ? '仅发送勾选内容' : '已接收 · ' + version)
    el('hint').classList.toggle('notice', Boolean(message))
    action.disabled = editing && !packet
    action.textContent = {
      send: '核对并交接 →', received: '准备交回 →', return: '核对并交回 →', done: '查看双向记录',
    }[phase]
  }

  function render() {
    renderRows(session.state().rows)
    update()
  }

  function show(title, packets) {
    el('modalTitle').textContent = title
    el('close').textContent = ticket ? '取消' : '关闭'
    el('approve').hidden = !ticket
    el('invalidate').hidden = !ticket
    el('details').replaceChildren(...packets.map(packet => node('pre', packet.body)))
    if (!packets.length) el('details').append(node('p', '暂无交接记录'))
    modal.showModal()
  }

  function dismiss() {
    session.cancel(ticket)
    ticket = null
    modal.close()
    el('details').replaceChildren()
  }

  el('close').onclick = dismiss
  modal.oncancel = event => {
    event.preventDefault()
    dismiss()
  }
  el('history').onclick = () => show('交接记录', session.state().records)
  el('clear').onclick = () => {
    session.state().rows.forEach((_, i) => session.select(i, false))
    render()
    el('options').querySelector('input')?.focus()
  }
  el('reset').onclick = () => {
    dismiss()
    session.reset()
    render()
  }
  el('change').onclick = () => {
    session.changeVersion()
    update('版本已更新，请重新核对正文')
  }
  el('invalidate').onclick = () => {
    if (!ticket) return
    session.changeVersion()
    dismiss()
    update('版本已变化，旧确认已失效。请重新核对正文。')
    action.focus()
  }
  action.onclick = () => {
    const { phase } = session.state()
    if (phase === 'done') return el('history').click()
    if (phase === 'received') {
      session.startReturn()
      render()
      el('options').querySelector('input').focus()
      return
    }
    ticket = session.prepare()
    if (ticket) show('确认发送给' + ticket.to + '？', [ticket])
  }
  el('approve').onclick = () => {
    const sent = session.confirm(ticket)
    dismiss()
    render()
    if (!sent) update('预览已失效，请重新核对')
  }
  render()
})()
