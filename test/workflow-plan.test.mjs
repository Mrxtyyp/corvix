import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = readFileSync(new URL('../src/workflow-plan.ts', import.meta.url), 'utf8')
const js = stripTypeScriptTypes(source)
const { analyze } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

const step = (id, needs = [], roles = ['dev']) => ({ id, title: '开发', kind: 'step', roles, needs })
const approval = (needs, id = 'ok') => ({ id, title: '负责人确认', kind: 'approval', roles: [], needs })
const flow = (...nodes) => ({ version: 1, name: '交付', nodes })
const simple = () => flow(step('a'), approval(['a']))

function rejects(input, id) {
  const { levels, issues } = analyze(input)
  assert.deepEqual(levels, [])
  assert.ok(issues.length)
  for (const issue of issues) assert.match(issue.message, /\p{Script=Han}/u)
  if (id !== undefined) assert.ok(issues.some(issue => issue.node === id), JSON.stringify(issues))
  return issues
}

test('顺序流程只输出 ID，不修改或复用输入数组', () => {
  const input = simple()
  for (const node of input.nodes) {
    Object.freeze(node.roles)
    Object.freeze(node.needs)
    Object.freeze(node)
  }
  Object.freeze(input.nodes)
  Object.freeze(input)
  const expected = { levels: [['a'], ['ok']], issues: [] }
  const result = analyze(input)
  assert.deepEqual(result, expected)
  result.levels[0].push('x')
  assert.deepEqual(analyze(input), expected)
})

test('多个起点、乱序分支与并行岗位按最早层汇合，允许多个确认出口', () => {
  const input = flow(
    approval(['join']), step('join', ['left', 'right', 'b']),
    { ...step('right', ['a'], ['qa', 'arch']), kind: 'parallel' },
    step('b'), step('left', ['b']), step('a', [], ['analyst']), approval(['a'], 'review'),
  )
  assert.deepEqual(analyze(input), {
    levels: [['b', 'a'], ['right', 'left', 'review'], ['join'], ['ok']], issues: [],
  })
})

test('拒绝非法结构、字段和权限，访问器不应执行', () => {
  const input = simple()
  for (const value of [null, undefined, false, 1, '流程', [], {}, flow(), { ...input, version: '1' },
    { ...input, version: 2 }, { ...input, nodes: {} }, { ...input, permissions: [] },
    flow(null), flow(...Array(17).fill(step('a'))), flow(...Array(2)),
    { ...input, get name() { throw Error('不应调用') } }]) rejects(value)
  for (const key of Object.keys(input.nodes[0])) {
    const copy = simple()
    delete copy.nodes[0][key]
    rejects(copy, key === 'id' ? undefined : 'a')
  }
  for (const change of [{ kind: 'worker' }, { grants: [] }, { roles: 'dev' }, { needs: null },
    { needs: [1] }, { roles: Array(1) }, { roles: ['admin'] }, { roles: [null] }]) {
    rejects(flow({ ...step('a'), ...change }, approval(['a'])), 'a')
  }
})

test('拒绝缺失或自定义数组原型，不执行输入提供的迭代器', () => {
  for (const get of [v => v.nodes, v => v.nodes[0].roles, v => v.nodes[0].needs]) {
    for (const proto of [null, { entries: assert.fail, every: assert.fail, [Symbol.iterator]: assert.fail }]) {
      const input = simple()
      Object.setPrototypeOf(get(input), proto)
      rejects(input)
    }
  }
})

test('普通字段错误不掩盖可定位的循环和悬空依赖', () => {
  const input = flow(step('a', ['a'], []), approval(['missing']))
  input.name = ''
  const issues = rejects(input)
  assert.ok(issues.some((x) => x.node === 'a' && /岗位/.test(x.message)))
  assert.ok(issues.some((x) => x.node === 'a' && /循环/.test(x.message)))
  assert.ok(issues.some((x) => x.node === 'ok' && /不存在/.test(x.message)))
})

test('名称和标题按原始 UTF-16 长度校验，拒绝空白与控制符', () => {
  const text = '😀'.repeat(18)
  const input = simple()
  input.name = input.nodes[0].title = text
  assert.deepEqual(analyze(input).issues, [])
  for (const value of ['', '  ', 42, null, text + ' ', 'a\nb', 'a\u0000', 'a\u0085']) {
    rejects({ ...simple(), name: value })
    rejects(flow({ ...step('a'), title: value }, approval(['a'])), 'a')
  }
})

test('允许 16 个节点和 32 位 ID，拒绝超限、非法或重复 ID', () => {
  const ids = Array.from({ length: 15 }, (_, i) => ('A_-' + i).padEnd(32, 'x'))
  const input = flow(...ids.map(id => step(id)), approval(ids))
  assert.deepEqual(analyze(input), { levels: [ids, ['ok']], issues: [] })
  rejects(flow(...input.nodes, approval(ids, 'more')))
  for (const id of ['', '2a', '_a', '-a', 'a.b', 'a中', 'a\n', 'a'.repeat(33)]) {
    rejects(flow(step(id), approval([id])), id)
  }
  rejects(flow(step(1), approval([])))
  rejects(flow(step('a'), step('a'), approval(['a'])), 'a')
})

test('岗位数量、分工和人工确认岗位必须符合节点类型', () => {
  for (const [kind, roles] of [['step', []], ['step', ['dev', 'qa']], ['parallel', []],
    ['parallel', ['dev']], ['parallel', ['dev', 'qa', 'dev']], ['approval', ['arch']]]) {
    rejects(flow(step('start'), { ...step('a', ['start'], roles), kind }, approval(['a'])), 'a')
  }
})

test('拒绝悬空或重复依赖、纯确认流程和任一未经确认的出口', () => {
  rejects(flow(step('a'), approval(['a', 'missing'])), 'ok')
  rejects(flow(step('a'), approval(['a', 'a'])), 'ok')
  rejects(flow(approval([])))
  rejects(flow(step('a'), approval(['a']), step('b', ['a'])), 'b')
  rejects(flow(step('a'), approval(['a']), step('b', ['ok'])), 'b')
})

test('自环及相交环只定位环内节点，排除下游和独立起点', () => {
  const self = rejects(flow(step('a', ['a']), approval(['a'])), 'a')
  assert.deepEqual(self.map(issue => issue.node), ['a'])
  const issues = rejects(flow(step('down', ['a']), step('a', ['b', 'c']), step('b', ['a']),
    step('c', ['b']), step('start'), approval(['down', 'start'])))
  assert.deepEqual(issues.map(issue => issue.node).sort(), ['a', 'b', 'c'])
  for (const issue of issues) assert.match(issue.message, /环/)
})
