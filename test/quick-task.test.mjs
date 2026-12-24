import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { build } from 'esbuild'
import { analyze } from '../runtime/workflow-plan.cjs'

const out = await build({
  entryPoints: [path.resolve(import.meta.dirname, '../src/quick-task.ts')],
  bundle: true, write: false, platform: 'browser', format: 'esm',
})
const { quickPlans, suggestFlow, suggestTitle, recommend } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'))

test('一句话只做本地建议，每条流程保留人工出口；只读要求优先于修改关键词', () => {
  for (const plan of quickPlans) {
    assert.deepEqual(analyze(plan).issues, [])
    assert.equal(plan.nodes.at(-1).kind, 'approval')
  }
  assert.equal(suggestFlow('新增订单导出').name, '快速研发')
  assert.equal(suggestFlow('修复空备注导致的错位').name, '缺陷修复')
  for (const goal of ['先看看', '只读复核新增功能', '修复的方案先不改代码', '不要改文件，分析新增报表', 'Read-only review of a fix',
    '帮我检查新增功能', '请先分析修复方案', '现在是否支持开发模式', '如何新增订单', 'Please review the fix']) {
    const plan = suggestFlow(goal)
    assert.equal(plan.name, '只读复核')
    assert.ok(plan.nodes.every((n) => !n.roles.includes('dev')))
  }
  assert.equal(suggestTitle('  订单导出。保留备注'), '订单导出')
  assert.equal(suggestTitle('标题\n补充需求'), '标题')
  assert.equal(suggestTitle('字'.repeat(46) + '𠮷后缀'), '字'.repeat(46) + '…')
})

test('自动推荐不借用停用、其他项目或重复的岗位；有多个可写仓库时不替用户决定', () => {
  const agent = (id, name, directory = '/one', access = 'read') => ({
    id, name, access, directory, plain: !directory, enabled: true, executor: { kind: 'cli', tool: 'codex' },
  })
  const list = [
    agent('test', '测试开发工程师'), agent('off', '架构师'), agent('other', '架构师', '/two'),
    agent('arch', '架构师', ''), agent('code', '客户端开发', '/one', 'write'),
  ]
  list[1].enabled = false
  const roles = ['dev', 'qa', 'arch']
  assert.deepEqual(recommend(roles, list), { dev: 'code', qa: 'test', arch: 'arch' })
  list.push(agent('code2', '另一个开发', '/two', 'write'))
  assert.deepEqual(recommend(roles, list), { arch: 'arch' })
  assert.deepEqual(recommend(roles, list, { dev: 'code' }), { dev: 'code', qa: 'test', arch: 'arch' })
  assert.deepEqual(recommend(roles, list, { dev: 'code2' }), { dev: 'code2', arch: 'other' })
  assert.equal(recommend(roles, list, { dev: '' }).dev, '')
  assert.deepEqual(recommend(['dev', 'qa'], [list[0]]), { qa: 'test' })
})
