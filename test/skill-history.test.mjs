// node --test test/skill-history.test.mjs。只用临时技能和回环服务，检查换模型时实际收到的请求。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { budgetHandoffs } from '../runtime/handoff-budget.cjs'
import { attach } from '../runtime/skills.cjs'
import { call, openChat, say } from './helpers/chat.mjs'
import { until } from './helpers/harness.mjs'
import { ask, find, md, put } from './helpers/skills.mjs'

const active = [
  { label: 'columns', body: '列名核对 📦\n保持原始列顺序', files: [] },
  { label: 'totals', body: '分组汇总\n单独列出空值', files: [{ path: 'totals.md' }] },
]
const demand = '核对导出'
const withSkills = attach(demand, active)

test('仅余一个码元时整条省略多技能需求，重试只单列一次，空选择不产生技能块', () => {
  assert.equal(attach(demand, []), demand)
  // 为最短提示、段头、两个分隔符留位，最近的回复占满其余空间，只剩 1 个码元。
  const answer = '近'.repeat(72000 - '（略）\n\n乙\n\n'.length - 1)
  const history = [
    { header: '甲', turns: [{ user: withSkills }] },
    { header: '乙', turns: [{ answer }] },
  ]
  const clipped = budgetHandoffs(history)
  assert.deepEqual(clipped.texts, ['', '（略）\n\n乙\n\n' + answer])
  assert.equal(clipped.request, undefined)
  const retry = budgetHandoffs([{ header: '甲', retry: true, turns: [{ user: withSkills, answer }] }])
  assert.equal(retry.request, withSkills)
  assert.doesNotMatch(retry.texts.join(''), /skill|核对导出|列名核对|分组汇总/)
})

test('长历史换模型只保留一份完整多技能指令，已读的停用附件不随交接发送', async (t) => {
  const attachment = '仅旧模型可见的附件正文'
  const model = 'second-m'
  const { h, w, mock, profile, seen } = await openChat(t, (body, n) => {
    if (n === 1 || (body.model === model && body.messages.at(-1).role === 'user'))
      return call('read_skill_file', { skill: 'legacy', path: 'reference.md' })
    return { content: '回复' + n + '长'.repeat(15000) }
  })
  const mine = path.join(h.dir, '.agents', 'skills')
  // 仍有可读附件，确保新模型确实能调用读取工具，再验证停用项被单独拒绝。
  for (const { label, body, files } of active) {
    put(mine, label, { 'SKILL.md': md(label, { body }), ...Object.fromEntries(files.map((f) => [f.path, '汇总说明'])) })
  }
  put(mine, 'legacy', { 'SKILL.md': md('legacy', { body: '旧版核对指令' }), 'reference.md': attachment })
  put(mine, 'empty', { 'SKILL.md': md('empty', { body: '' }) })
  const empty = await find(w, 'empty')
  await w.command('chat-send', { text: '空技能', bind: w.data.chatTarget.bind, skills: [empty.id] }, /没有正文/)
  assert.equal(seen.length, 0)

  // 同一服务的两个模型，避免跨服务的隔离规则把所有技能都去掉。
  await w.command('settings', { action: 'save-profile',
    profile: { id: profile, name: '模拟服务', baseUrl: mock.base, models: ['chat-m', model] } })
  await w.command('settings', { action: 'check-profile', profile, model, confirm: true })
  const checked = () => w.data.settings.profiles.find((p) => p.id === profile).extra.find((m) => m.model === model).check
  await until(() => checked() && checked().stage !== '检测中')

  const legacy = await find(w, 'legacy')
  await say(w, '检查旧版', { skills: [legacy.id] })
  assert.equal(seen[1].messages.at(-1).role, 'tool')
  assert.ok(seen[1].messages.at(-1).content.includes(attachment))
  await ask(w, 'toggle', { skill: legacy.id, on: false })
  for (let i = 0; i < 4; i++) await say(w, '普通轮次' + i, { skills: [] })
  const skills = await Promise.all(active.map(async (s) => (await find(w, s.label)).id))
  await say(w, demand, { skills })
  await w.command('chat-executor', { value: { kind: 'api', profile, model } })
  await say(w, '接着核对')

  const received = seen.filter((b) => b.model === model)
  assert.equal(received.length, 2)
  const [packet, afterRead] = received
  assert.ok(packet.tools.some((tool) => tool.function.name === 'read_skill_file'))
  const history = packet.messages.slice(1, -1).map((m) => m.content).join('')
  assert.ok(history.length <= 72000)
  assert.match(history, /部分记录已省略/)
  assert.match(history, /检查旧版[\s\S]*legacy 已停用或内容变了，没有附上/)
  assert.ok(history.includes(withSkills))
  assert.equal(history.match(/<skill name=/g)?.length, 2)
  assert.equal(history.match(/<\/skill>/g)?.length, 2)
  for (const marker of [demand, ...active.map((s) => s.body)]) assert.equal(history.split(marker).length, 2)
  assert.doesNotMatch(JSON.stringify(packet), /旧版核对指令|仅旧模型可见的附件正文|reference\.md/)
  const result = afterRead.messages.at(-1)
  assert.equal(result.role, 'tool')
  assert.match(result.content, /legacy 已停用或内容变了/)
  assert.ok(!JSON.stringify(afterRead).includes(attachment))
})
