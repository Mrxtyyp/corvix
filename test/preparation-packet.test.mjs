import assert from 'node:assert/strict'
import test from 'node:test'
import { makePacket, parseSuggestions } from '../runtime/preparation-packet.cjs'

const input = { title: '订单', goal: '导出表头', note: '', conditions: ['兼容旧版'], extra: '' }
const model = 'local/model'
const allow = () => false
const packet = changes => makePacket('qa', { ...input, ...changes }, model, allow)
const reject = fn => assert.throws(fn, { message: '准备材料无效、超限或含敏感内容' })

test('固定岗位，只发送模型和两条消息，不访问其他字段', () => {
  const data = {
    ...input, note: '保持列序', extra: '关注空值', prompt: '自定义岗位', history: ['历史'],
    get files() { assert.fail('不应读取文件字段') },
  }
  for (const [role, expected, excluded] of [
    ['qa', /待核实的测试用例/, /架构风险/],
    ['arch', /待核实的架构风险/, /测试用例/],
  ]) {
    const body = JSON.parse(makePacket(role, data, model, allow))
    const system = body.messages[0].content
    assert.match(system, expected)
    assert.doesNotMatch(system, excluded)
    assert.match(system, /未验证.*单独一行.*不加加减号.*不代为执行.*不给出验收结论/)
    assert.equal(system, JSON.parse(makePacket(role, input, model, allow)).messages[0].content)
    assert.deepEqual(body, { model, messages: [
      { role: 'system', content: system },
      { role: 'user', content: '标题：订单\n目标：导出表头\n约束：保持列序\n验收条件 1：兼容旧版\n本次补充：关注空值' },
    ] })
  }
})

test('拒绝未知角色、空需求、非字符串和稀疏条件', () => {
  for (const role of ['dev', 'QA', 'constructor', '__proto__', ['qa'], null])
    reject(() => makePacket(role, input, model, allow))
  for (const data of [null, {}, [], '订单']) reject(() => makePacket('qa', data, model, allow))
  for (const key of Object.keys(input)) {
    for (const value of [undefined, null, 1, {}, '  ', ...(key === 'note' || key === 'extra' ? [] : [''])])
      reject(() => packet({ [key]: value }))
  }
  for (const conditions of ['条件', [], Array(1), [''], ['甲', ' '], [{ text: '甲' }], [1], Array(11).fill('甲')])
    reject(() => packet({ conditions }))
})

test('五类材料同时达到上限可发送，任一原值超长即拒绝', () => {
  const limits = { title: 80, goal: 2000, note: 1000, extra: 1600 }
  const data = { conditions: Array(10).fill('验'.repeat(300)) }
  for (const [key, max] of Object.entries(limits)) {
    data[key] = '字'.repeat(max)
    reject(() => packet({ [key]: data[key] + ' ' }))
  }
  assert.ok(JSON.parse(packet(data)).messages[1].content.includes('验收条件 10：' + data.conditions[9]))
  reject(() => packet({ conditions: ['甲', data.conditions[0] + ' '] }))
})

test('双向整包拒绝路径、敏感值、增删行和流程标记，不回显', () => {
  for (const bad of ['查看/Users/a/x', '/tmp/a', 'C:\\private', 'D:/tmp', '***', 'Bearer example',
    '+新增', '> -删除', '说明\n+补丁', '建议[交付]', '[返工]', '1. [通过]', '[提问]内容']) {
    for (const key of Object.keys(input))
      reject(() => packet({ [key]: key === 'conditions' ? ['甲', bad] : bad }))
    reject(() => parseSuggestions('检查列序\n' + bad, allow))
  }
  for (const value of ['', '模型\n指令', '[通过]', '/tmp/model'])
    reject(() => makePacket('qa', input, value, allow))
})

test('强制检测原值、完整请求及回包，检测异常不泄露', () => {
  for (const unsafe of [undefined, null, () => undefined, () => { throw new Error('私密原文') },
    s => s === '兼容旧版']) {
    reject(() => makePacket('qa', input, model, unsafe))
    reject(() => parseSuggestions('甲\n 兼容旧版 ', unsafe))
  }
  reject(() => makePacket('qa', input, model, s => s.startsWith('{')))
  reject(() => parseSuggestions('甲\n乙', s => s === '甲\n乙'))
})

test('只返回去重后的建议文本，保留顺序，不生成验收状态', () => {
  assert.deepEqual(parseSuggestions(' 复查列序 \n\n检查空值\n复查列序', allow),
    [{ text: '复查列序' }, { text: '检查空值' }])
})

test('允许 CRLF 分隔两条满长建议，保留单独回车和敏感内容防护', () => {
  const a = '甲'.repeat(500)
  const b = '乙'.repeat(500)
  assert.deepEqual(parseSuggestions(a + '\r\n' + b, allow), [{ text: a }, { text: b }])
  reject(() => parseSuggestions(a + '\r' + b, allow))
  reject(() => parseSuggestions(a + ' \r\n' + b, allow))
  for (const separator of ['\r\n', '\n'])
    reject(() => parseSuggestions('甲\r\n乙', s => s === '甲' + separator + '乙'))
})

test('最多 20 条各 500 字，在去重和裁剪空白前限制原值', () => {
  const lines = Array.from({ length: 20 }, (_, i) => String(i).padStart(500, '字'))
  assert.deepEqual(parseSuggestions(lines.join('\n'), allow), lines.map(text => ({ text })))
  for (const value of [null, [], '', ' \n ', lines[0] + ' ', [...lines, '多余'].join('\n'), Array(21).fill('甲').join('\n')])
    reject(() => parseSuggestions(value, allow))
})
