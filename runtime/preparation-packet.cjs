'use strict'

const { request, answers } = require('./handoff-packet.cjs')

const prompts = new Map([
  ['qa', '你负责测试准备，只列出待核实的测试用例。'],
  ['arch', '你负责架构准备，只列出待核实的架构风险。'],
])
const rules = '只提供未验证的短清单，每项单独一行，最多 20 条，每条最多 500 字。不加加减号，不代为执行，不给出验收结论，不使用流程标记。'

function check(ok) {
  if (!ok) throw new Error('准备材料无效、超限或含敏感内容')
}

function validate(unsafe, build) {
  check(typeof unsafe === 'function')
  try {
    return build(text => /\[(?:交付|返工|通过|提问)\]/.test(text) || unsafe(text))
  } catch {
    // 外部检测器的异常可能包含原文，统一隔离。
    check(false)
  }
}

function makePacket(role, input, model, unsafe) {
  return validate(unsafe, detect => {
    check(prompts.has(role) && input && typeof input === 'object' && !Array.isArray(input))
    const { title, goal, note, conditions, extra } = input
    check(Array.isArray(conditions) && conditions.length >= 1 && conditions.length <= 10)

    const parts = []
    function add(label, value, max, optional = false) {
      check(typeof value === 'string' && value.length <= max)
      if (optional && value === '') return
      // 单独校验原值，避免标签掩盖行首限制或影响敏感内容匹配。
      answers(value, detect)
      parts.push(label + '：' + value)
    }
    add('标题', title, 80)
    add('目标', goal, 2000)
    add('约束', note, 1000, true)
    for (let i = 0; i < conditions.length; i++) add('验收条件 ' + (i + 1), conditions[i], 300)
    add('本次补充', extra, 1600, true)
    return request(model, prompts.get(role) + '\n' + rules, parts.join('\n'), detect)
  })
}

function parseSuggestions(content, unsafe) {
  return validate(unsafe, detect => {
    // 只归一化完整的 CRLF。先查原文，再让交接校验检查归一化后的敏感值和控制符。
    check(typeof content === 'string' && content.length <= 12000 && detect(content) === false)
    content = content.replaceAll('\r\n', '\n')
    const rows = answers(content, detect)
    // 按原始非空行限量，重复项和首尾空格也计入预算。
    const lines = content.split('\n').filter(line => line.trim())
    check(lines.length <= 20 && lines.every(line => line.length <= 500))
    return rows.map(({ text }) => ({ text }))
  })
}

module.exports = { makePacket, parseSuggestions }
