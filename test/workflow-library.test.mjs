import assert from 'node:assert/strict'
import { build } from 'esbuild'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 只打包纯模块，若模板模型开始引用调度器、文件等 Node 能力，浏览器目标的测试构建会失败。
const out = await build({
  stdin: { contents: "export * from './workflow-library'; export * from './workflow-plan'",
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)) },
  platform: 'browser', format: 'esm', bundle: true, write: false,
})
const { analyze, analyzeDraft, examples, blank, insert, withoutNode, readLibrary, updateLibrary, unused } =
  await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'))

function local(raw = null) {
  const stored = { raw, writes: 0 }
  return Object.assign(stored, {
    getItem() { return stored.raw },
    setItem(key, value) { assert.equal(key, 'corvix.workflow.v1'); stored.raw = value; stored.writes++ },
  })
}

test('两套示例均可独立生成计划，常规研发在负责人确认前汇合，缺陷修复保留中间确认', () => {
  assert.equal(examples.length, 2)
  assert.deepEqual(analyze(examples[0]).levels, [['spec'], ['code'], ['review', 'docs'], ['accept']])
  assert.deepEqual(analyze(examples[1]).levels, [['repro'], ['scope'], ['fix'], ['verify'], ['accept']])
  for (const item of examples) {
    assert.equal(item.nodes.at(-1).kind, 'approval')
    assert.ok(item.nodes.some((n) => n.kind === 'parallel' && n.roles.length >= 2))
  }
  assert.equal(examples[1].nodes[1].kind, 'approval')
})

test('串行插入保留分支和汇合，删除明确移除依赖，未确认出口会重新报错', () => {
  const original = structuredClone(examples[0])
  const { nodes } = examples[0]
  const fork = insert(nodes, nodes[1])
  const join = insert(fork, fork.at(-1))
  assert.deepEqual(analyze({ ...examples[0], nodes: join }).levels,
    [['spec'], ['code'], ['s1'], ['review', 'docs'], ['s2'], ['accept']])
  const removed = withoutNode(join, 's2')
  assert.deepEqual(removed.at(-1).needs, [])
  const result = analyze({ ...examples[0], nodes: removed })
  assert.deepEqual(result.levels, [])
  assert.deepEqual(result.issues.map((x) => x.node), ['review', 'docs'])
  assert.deepEqual(original, examples[0])
})

test('显式保存才写入，可在本机重开、复制、改名和删除，内置模板不可覆盖', () => {
  const storage = local()
  const first = readLibrary(storage)
  assert.equal(storage.writes, 0)
  assert.throws(() => updateLibrary(first, null, examples[0], storage))
  assert.throws(() => updateLibrary(first, examples[0].name, null, storage))
  const mine = blank('新流程')
  const saved = updateLibrary(first, null, mine, storage)
  const second = readLibrary(storage)
  assert.deepEqual(second, saved)
  assert.equal(unused('新流程', second.items), '新流程 2')
  const copy = updateLibrary(second, null, { ...mine, name: '新流程 2' }, storage)
  const edited = updateLibrary(copy, '新流程', { ...mine, name: '新要求' }, storage)
  assert.throws(() => updateLibrary(edited, '新要求', { ...mine, name: ' 新流程 2 ' }, storage))
  updateLibrary(edited, '新流程 2', null, storage)
  assert.deepEqual(readLibrary(storage).items, [blank('新要求')])
  assert.equal(storage.writes, 4)
})

test('只接受合法结构，不落盘凭据样例、路径、额外执行配置或无效计划', () => {
  const storage = local()
  const library = readLibrary(storage)
  const item = blank('测试')
  for (const patch of [{ name: '/tmp/name' }, { name: 'sk-example-value' }, { name: 'abc\u202edef' }, { version: 2 },
    { prompt: '未批准' }, { nodes: [] }, { nodes: item.nodes.map((n) => ({ ...n, executor: 'cli' })) }]) {
    assert.throws(() => updateLibrary(library, null, { ...item, ...patch }, storage))
  }
  assert.equal(storage.writes, 0)
})

test('本地损坏、未知版本、超限、并发更新或写入拒绝均保留旧数据', () => {
  const item = blank('测试')
  for (const raw of ['{', '{}', ' '.repeat(512001), JSON.stringify([item, item]),
    JSON.stringify([{ ...item, version: 2 }]), JSON.stringify([{ ...item, token: '禁止字段' }])]) {
    const storage = local(raw)
    const state = readLibrary(storage)
    assert.ok(state.error)
    assert.deepEqual(state.items, [])
    assert.throws(() => updateLibrary(state, null, blank('新模板'), storage))
    assert.equal(storage.raw, raw)
  }
  const store = local()
  const stale = readLibrary(store)
  const saved = updateLibrary(stale, null, item, store)
  assert.throws(() => updateLibrary(stale, null, blank('并发模板'), store))
  store.setItem = () => { throw new Error('内部存储错误') }
  assert.throws(() => updateLibrary(saved, '测试', null, store), /本地存储不可用/)
  assert.deepEqual(readLibrary(store).items, [item])
})

test('一次提示全部非法名称，副本名前缀截断不留空格或半个字符', () => {
  const draft = blank('测试/流程')
  draft.nodes[0].title = '分析/任务'
  draft.nodes[1].title = '确认/结果'
  const { levels, issues } = analyzeDraft(draft)
  assert.deepEqual(levels, [])
  assert.deepEqual(issues.map((x) => x.node), [undefined, 'start', 'end'])
  const prefix = '名'.repeat(25)
  assert.equal(unused(prefix + ' 后缀', [], true), prefix + ' 副本')
  assert.equal(unused(prefix + '𠮷', [blank(prefix + ' 副本')], true), prefix + ' 副本 2')
})

test('长名称只报一处长度问题，收短到 36 个 UTF-16 单元后才可保存', () => {
  const name = '模'.repeat(34) + '𠮷'
  const draft = blank(name + '末')
  draft.nodes[0].title = name + '尾'
  const { levels, issues } = analyzeDraft(draft)
  assert.deepEqual(levels, [])
  assert.deepEqual(issues.map(issue => issue.node), [undefined, 'start'])
  assert.ok(issues.every(issue => issue.message.includes('36')))
  const storage = local()
  const library = readLibrary(storage)
  assert.throws(() => updateLibrary(library, null, draft, storage))
  assert.equal(storage.writes, 0)
  draft.name = draft.nodes[0].title = name
  assert.deepEqual(analyzeDraft(draft).issues, [])
  updateLibrary(library, null, draft, storage)
  assert.deepEqual(readLibrary(storage).items, [draft])
})

test('最多保存 24 个个人模板，达到上限仍可替换或删除已有项', () => {
  const storage = local()
  let state = readLibrary(storage)
  for (let i = 0; i < 24; i++) state = updateLibrary(state, null, blank('模板' + i), storage)
  assert.throws(() => updateLibrary(state, null, blank('新增'), storage), /24/)
  state = updateLibrary(state, '模板0', blank('已更新'), storage)
  assert.equal(updateLibrary(state, '已更新', null, storage).items.length, 23)
})
