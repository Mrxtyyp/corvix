import assert from 'node:assert/strict'
import test from 'node:test'
import { budgetHandoffs } from '../runtime/handoff-budget.cjs'

function fit(groups) {
  const before = structuredClone(groups)
  const result = budgetHandoffs(groups)
  assert.deepEqual(groups, before)
  assert.equal(result.texts.length, groups.length)
  assert.ok(result.texts.join('').length <= 72000)
  return result
}

test('空历史和短重试保持原顺序与格式', () => {
  assert.deepEqual(fit([]).texts, [])
  const { texts, request } = fit([{ header: '甲', retry: true, turns: [{ user: '继续', answer: '【助手】操作' }] }])
  assert.equal(request, undefined)
  assert.deepEqual(texts, ['甲\n\n【用户】继续\n\n【助手】操作\n\n最后这一轮没有完成，请接着完成用户最后的要求。'])
})

test('跨段精确计入段头、分隔、中文和代理对，刚好多一单位就整条省略', () => {
  const answer = '🧪'.repeat(35996)
  const groups = [{ header: '甲', turns: [{ answer: '旧文' }] }, { header: '乙', turns: [{ answer }] }]
  const exact = fit(groups).texts
  assert.equal(exact.join('').length, 72000)
  assert.deepEqual(exact, ['甲\n\n旧文', '乙\n\n' + answer])
  groups[0].header += '一'
  const over = fit(groups).texts.join('')
  assert.equal(over, '（略）\n\n乙\n\n' + answer)
  assert.equal(over.length, 72000)
})

test('短省略提示让位给最近完整轮次，不插入多余分界', () => {
  const answer = '新'.repeat(71950)
  const { texts } = fit([{ header: '早', turns: [{ user: '旧'.repeat(150) }] }, { header: '近', turns: [{ answer }] }])
  assert.equal(texts[0], '')
  assert.match(texts[1], /略/)
  assert.ok(texts[1].endsWith('近\n\n' + answer))
  assert.doesNotMatch(texts[1], /以下是最近/)
})

test('极端重试段头整体降级，仍保留操作和续做提示', () => {
  for (const n of [71900, 71920, 71940, 80000]) {
    const { texts, request } = fit([{ header: '头'.repeat(n), retry: true, turns: [{ user: '需求'.repeat(50), answer: '操作'.repeat(50) }] }])
    assert.equal(request, '需求'.repeat(50))
    assert.doesNotMatch(texts[0], /头/)
    assert.ok(texts[0].includes('操作'.repeat(50)))
    assert.match(texts[0], /最后这一轮没有完成/)
  }
})

test('三段共享额度，优先完整近轮，早期只补完整需求，不拆技能和工具', () => {
  const skill = '<skill>' + '甲'.repeat(26000) + '</skill>'
  const tool = '【助手】（操作）读取资料\n结果未知'
  const reply = '乙'.repeat(23000)
  const { texts } = fit([
    { header: '一', turns: [{ user: '早期', answer: '旧'.repeat(13000) }, { user: '带技能' + skill, answer: tool }] },
    { header: '二', turns: [{ user: '中间', answer: reply }] },
    { header: '三', turns: [{ user: '最近', answer: tool + reply }] },
  ])
  assert.match(texts[0], /省略.*优先[\s\S]*【用户】早期$/)
  assert.doesNotMatch(texts[0], /旧|带技能|skill|甲|操作/)
  assert.equal(texts[1], '二\n\n（以下是最近的完整记录）\n\n【用户】中间\n\n' + reply)
  assert.equal(texts[2], '三\n\n【用户】最近\n\n' + tool + reply)
})

test('长重试需求单列，不挤占历史，不重复，不截断工具记录', () => {
  const user = '重试' + '<skill>' + '文'.repeat(73000) + '</skill>'
  const answer = '（操作）' + '查'.repeat(71000) + '，没有成功'
  const groups = [{ header: '甲', retry: true, turns: [{ user, answer }] }]
  const result = fit(groups)
  assert.equal(result.request, user)
  assert.equal(result.texts[0], '甲\n\n' + answer + '\n\n最后这一轮没有完成，请接着完成用户最后的要求。')
  groups[0].turns[0].answer += '超'.repeat(1000)
  const over = fit(groups)
  assert.equal(over.request, user)
  assert.match(over.texts[0], /省略[\s\S]*最后这一轮没有完成/)
  assert.doesNotMatch(over.texts[0], /操作|查|超|skill/)
})

test('单段六轮中文长文保留全部短需求和最近三轮原文', () => {
  const turns = Array.from({ length: 6 }, (_, i) => ({ user: '要求' + i, answer: '回复' + i + '长回复'.repeat(6000) }))
  const [text] = fit([{ header: '甲', turns }]).texts
  assert.match(text, /较早的部分只保留用户说过的话[\s\S]*以下是最近的完整记录/)
  for (const [i, turn] of turns.entries()) {
    assert.ok(text.includes(turn.user))
    assert.equal(text.includes('回复' + i), i >= 3)
    if (i >= 3) assert.ok(text.includes(turn.answer))
  }
})

test('连续重试的末段只有工具操作时，前一段的当前需求仍独立保留', () => {
  const user = '当前要求'.repeat(5000)
  const result = fit([
    { header: '甲', turns: [{ user, answer: '原文'.repeat(31000) }] },
    { header: '乙', turns: [{ answer: '（操作）读取资料' }], retry: true },
  ])
  assert.equal(result.request, user)
  assert.ok(result.texts[0].endsWith('原文'.repeat(31000)))
  assert.doesNotMatch(result.texts.join(''), /当前要求|省略/)
  assert.match(result.texts[1], /（操作）读取资料\n\n最后这一轮没有完成/)
})
