// 数据只取自固定映射，任何输入都不会传给文件系统或外部程序。
const files = new Map([
  ['记录/检查.txt', Array.from({ length: 120 }, (_, i) => '第 ' + (i + 1) + ' 项检查')],
  ['src/orders.ts', [
    'type Order = { total: number }',
    '',
    'export function total(orders: Order[]) {',
    '  if (!orders.length) return 0',
    '  return orders.reduce((sum, order) => sum + order.total, 0)',
    '}',
  ]],
  ['说明/验收 示例.md', ['# 核对订单', '空订单列表应返回 0。', '多笔订单需要逐笔累加。']],
])
const field = document.querySelector('input')
const statusLine = document.querySelector('#feedback')
const preview = document.querySelector('pre')
const cite = document.querySelector('#cite')
const output = document.querySelector('output')
let selected = ''

function clear(message, error = false) {
  selected = ''
  output.textContent = ''
  cite.disabled = true
  preview.replaceChildren()
  statusLine.classList.toggle('error', error)
  statusLine.textContent = message
  field.setAttribute('aria-invalid', String(error))
  if (error) field.focus()
}

function locate(moveFocus = true) {
  const match = /^([^:\\?#\x00-\x1f]+):([1-9]\d*)$/.exec(field.value)
  if (!match) return clear('请输入相对路径和正整数行号，例如 src/orders.ts:4。', true)
  const [, file, number] = match
  if (file.split('/').some(s => !s || s === '.' || s === '..')) return clear('只允许当前工作树内的相对路径。', true)
  const lines = files.get(file)
  if (!lines) return clear('样例中找不到该文件。请重新选择文件。', true)
  if (Number(number) > lines.length) return clear('文件共 ' + lines.length + ' 行，请修改行号。', true)
  clear(file + '　·　第 ' + number + ' 行，共 ' + lines.length + ' 行')
  lines.forEach((text, i) => {
    const line = document.createElement('span')
    line.dataset.line = String(i + 1)
    line.textContent = text
    if (i + 1 === Number(number)) line.setAttribute('aria-current', 'location')
    preview.append(line)
  })
  if (moveFocus) {
    preview.focus({ preventScroll: true })
    preview.querySelector('[aria-current]').scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  selected = file + ':' + number
  cite.disabled = false
}

document.querySelector('form').onsubmit = e => { e.preventDefault(); locate() }
field.oninput = () => clear('位置已更改，按回车重新定位。')
for (const button of document.querySelectorAll('[data-ref]')) {
  button.onclick = () => { field.value = button.dataset.ref; locate() }
}
cite.onclick = () => { if (selected) output.textContent = '引用　' + selected }
preview.onkeydown = e => {
  if (e.key === 'Escape' && !e.isComposing) field.focus()
}
locate(false)
