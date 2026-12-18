// 只执行包内已知的样例字节。即使工作树被替换，也不导入未知模块。
const vm = require('node:vm')
const base = `const orders = [
  ["A001", 1, ""],
  ["A002", 2, "加急,周五"],
  ["A003", 3, '请写"易碎"\\n轻放']
]

module.exports = function exportOrders(includeNotes = false) {
  if (includeNotes && typeof withNotes === "function") return withNotes(orders)
  return "订单号,数量\\n" + orders.map(([id, qty]) => id + "," + qty + "\\n").join("")
}
`
const patch = `
function withNotes(rows) {
  const escape = value => /[",\\r\\n]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"'
    : value
  return "订单号,数量,备注\\n" + rows.map(([id, qty, note]) =>
    [id, qty, escape(note)].join(",") + "\\n"
  ).join("")
}
`
function addition(mode) {
  if (mode === 'bad-default') return patch + 'module.exports = () => withNotes(orders)\n'
  if (mode === 'bad-newline') return patch.replace('escape(note)', 'escape(note.replace("\\n", ""))')
  return patch
}
const known = [base, ...['', 'bad-default', 'bad-newline'].map((mode) => base + addition(mode))]
const plain = '订单号,数量\nA001,1\nA002,2\nA003,3\n'
const notes = '订单号,数量,备注\nA001,1,\nA002,2,"加急,周五"\nA003,3,"请写""易碎""\n轻放"\n'
function check(source, item) {
  const index = known.indexOf(source)
  if (index === -1) throw Error('拒绝运行未知代码')
  const context = { module: {} }
  vm.runInNewContext(known[index], context, { timeout: 500 })
  const output = context.module.exports
  const actual = item === 'C1' ? [output(), output(false)] : [output(true)]
  const expected = item === 'C1' ? [plain, plain] : [notes]
  return {
    item,
    actual,
    expected,
    passed: actual.every((value, i) => Buffer.from(value).equals(Buffer.from(expected[i]))),
  }
}
module.exports = { base, addition, known, check }
