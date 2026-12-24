(() => {
  'use strict'

  const developer = '开发 · 林舟'
  const reviewer = '复核 · 周岚'
  const task = '订单导出新增 quantity 列'
  const groups = ['已完成事项', '未解决问题', '文件']

  function initialRows() {
    return [
      { group: 0, text: '在 CSV 表头末尾追加 quantity 列' },
      { group: 0, text: '将订单商品数量映射到导出行' },
      { group: 0, text: '补充多商品订单的导出用例' },
      { group: 1, text: '历史订单数量为空时，是否填 0？' },
      { group: 1, text: '旧版导入器能否兼容新增列？' },
      { group: 2, path: 'src/orders/export.ts', status: '已修改' },
      { group: 2, path: 'src/orders/columns.ts', status: '已修改' },
      { group: 2, path: 'test/orders/export.test.ts', status: '新增' },
    ]
  }

  // 复核侧只有本次收件和公开的处理结果，不能回查开发侧清单。
  function reviewRows(received) {
    return [
      { group: 0, text: '已核对交接清单，完成初步复核' },
      ...received.map(row => {
        if (row.group === 2) return { group: 2, path: row.path, status: row.status }
        if (row.group === 1) return { group: 1, text: '待确认：' + row.text }
        return { group: 0, text: '已审阅：' + row.text }
      }),
    ]
  }

  function create() {
    let phase, revision, rows, selected, pending, records

    function reset() {
      phase = 'send'
      revision = 1
      rows = initialRows()
      selected = new Set([0, 1, 3, 5, 6])
      pending = null
      records = []
    }
    reset()

    function editable() {
      return phase === 'send' || phase === 'return'
    }

    function select(index, checked) {
      if (!editable() || !Number.isInteger(index) || index < 0 || index >= rows.length ||
          typeof checked !== 'boolean' || selected.has(index) === checked) return false
      pending = null
      if (checked) selected.add(index)
      else selected.delete(index)
      return true
    }

    function changeVersion() {
      if (!editable()) return false
      pending = null
      revision++
      return true
    }

    function chosen() {
      return rows.filter((_, i) => selected.has(i))
    }

    // 只渲染已选行。跨岗位展示的唯一载荷是这段只读正文。
    function preview() {
      if (!editable() || !selected.size) return null
      const [from, to] = phase === 'send' ? [developer, reviewer] : [reviewer, developer]
      const version = 'v' + revision
      const items = chosen()
      const lines = [task, from + ' → ' + to, version + ' · 只读']
      groups.forEach((name, group) => {
        const section = items.filter(row => row.group === group)
        if (!section.length) return
        lines.push('', '【' + name + '】')
        for (const row of section) {
          lines.push('- ' + (group === 2 ? row.path + ' · ' + row.status : row.text))
        }
      })
      const body = lines.join('\n')
      return Object.freeze({ from, to, version, body, bytes: new TextEncoder().encode(body).length })
    }

    function prepare() {
      if (pending) return null
      // 用对象身份绑定本次确认，即使重置后正文和版本完全相同也无法重放。
      pending = preview()
      return pending
    }

    function cancel(ticket) {
      if (!pending || ticket !== pending) return false
      pending = null
      return true
    }

    function confirm(ticket) {
      if (!pending || ticket !== pending) return false
      records.push(pending)
      pending = null
      rows = phase === 'send' ? reviewRows(chosen()) : []
      phase = phase === 'send' ? 'received' : 'done'
      selected.clear()
      return true
    }

    function startReturn() {
      if (phase !== 'received') return false
      phase = 'return'
      revision++
      return true
    }

    function state() {
      return {
        phase, version: 'v' + revision, records: records.slice(),
        rows: editable() ? rows.map((row, i) => ({ ...row, checked: selected.has(i) })) : [],
      }
    }

    return { state, select, changeVersion, preview, prepare, cancel, confirm, startReturn, reset }
  }

  globalThis.CorvixHandoff = Object.freeze({ create, developer, reviewer, task, groups: Object.freeze(groups) })
})()
