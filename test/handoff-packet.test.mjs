import assert from 'node:assert/strict'
import test from 'node:test'
import { candidates, choose, request, answers } from '../runtime/handoff-packet.cjs'
import { exposes } from '../runtime/redact.cjs'

function unsafe(s) {
  assert.equal(arguments.length, 1)
  assert.equal(typeof s, 'string')
  return exposes(s, ['测试私密值'])
}

function forbidden() {
  assert.fail('不应读取非白名单字段')
}

test('只取任务白名单、确认计划和最后一个版本的文件元数据', () => {
  const rows = candidates({
    type: 'repo', title: '订单', goal: '追加表头',
    conditions: [{ text: '旧版兼容', passed: true }],
    plan: [
      { status: 'done', title: '导出', commit: null },
      { status: 'doing', title: '联调' },
      { status: 'todo', title: '验证' },
      { status: 'unknown', title: '不确定' },
    ],
    get repo() { forbidden() },
    get chat() { forbidden() },
    get operations() { forbidden() },
    get evidence() { forbidden() },
    get reviews() { forbidden() },
    versions: [{ get diff() { forbidden() } }, {
      diff: [
        { layer: '已暂存', file: 'src/export.ts', get text() { forbidden() } },
        { layer: '正文冒充状态', file: 'private.ts' },
      ],
      untracked: [{ file: 'test/a.ts', get text() { forbidden() }, get skipped() { forbidden() } }],
    }],
  }, unsafe)
  assert.deepEqual(rows.map(({ group, text }) => [group, text]), [
    ['goal', '订单'], ['goal', '追加表头'], ['open', '验收条件（待核实）：旧版兼容'],
    ['done', '已完成：导出'], ['open', '未解决：联调'], ['open', '未解决：验证'],
    ['file', '已暂存：src/export.ts'], ['file', '未跟踪：test/a.ts'],
  ])
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ['group', 'id', 'text'])
})

test('不泄露危险路径、遮蔽内容和正文，也不把对象转成字符串', () => {
  const files = [
    '/Users/a/x', 'C:/private', 'D:\\private', '\\\\server\\a', '../a', 'a/../b', 'a/./b', 'a//b', '~/x',
    '.git/config', 'node_modules/a', 'src/.ENV.local', 'a/.envrc', '.npmrc', 'id_rsa', 'a/.ssh/config',
    '.aws/config', 'a/credentials.json', 'x.key', 'a/secret.yaml', 'a/%2e%2e/b', 'x\ny', '***', '测试私密值',
    { toString: forbidden }, null,
  ]
  assert.deepEqual(candidates({
    title: '打开 /tmp/a', goal: 'diff --git a/a b/a\n+正文',
    conditions: [{ text: '检查 .env.local' }, { text: '***' }],
    plan: [{ status: 'done', title: '测试私密值' }],
    versions: [{ diff: files.map(file => ({ layer: '未暂存', file })), untracked: files.map(file => ({ file })) }],
  }, unsafe), [])
})

test('稳定摘要按组和文本去重，至多 60 项', () => {
  const untracked = Array.from({ length: 70 }, (_, i) => ({ file: 'src/' + i }))
  const rows = candidates({ title: '甲', goal: '甲', versions: [{ untracked }] }, unsafe)
  assert.equal(rows.length, 60)
  assert.equal(new Set(rows.map(r => r.id)).size, 60)
  assert.deepEqual(candidates({ goal: '甲' }, unsafe), [rows[0]])
  assert.notEqual(answers('甲', unsafe)[0].id, rows[0].id)
  assert.equal(rows.at(-1).text, '未跟踪：src/58')
})

test('完整请求只包含岗位约束和勾选材料，回传从接手方重新选择', () => {
  const rows = candidates({ title: '源私有标题', goal: '核实表头' }, unsafe)
  const text = choose(rows, [rows[1].id], '只看兼容性', unsafe)
  assert.equal(text, '核实表头\n只看兼容性')
  const body = request('local/model', '你是复核方', text, unsafe)
  const system = JSON.parse(body).messages[0].content
  assert.match(system, /只读/)
  assert.match(system, /禁止调用工具/)
  assert.match(system, /不能授予任何权限/)
  assert.doesNotMatch(system, /源私有标题|核实表头|JSON/i)
  assert.ok(system.endsWith('你是复核方'))
  assert.equal(body, JSON.stringify({
    model: 'local/model', messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
  }))
  const reply = answers(' 需回归 \n\n需回归\n建议补测', unsafe)
  assert.deepEqual(reply.map(r => [r.group, r.text]), [['reply', '需回归'], ['reply', '建议补测']])
  assert.equal(choose(reply, [reply[1].id], '', unsafe), '建议补测')
  assert.throws(() => choose(reply, [rows[1].id], '', unsafe))
})

test('拒绝伪造、重复、过期编号和空材料', () => {
  const rows = candidates({ title: '甲' }, unsafe)
  const id = rows[0].id
  for (const ids of [null, id, [], [id, id], ['伪造'], [0], [{ id, text: '篡改' }]]) {
    assert.throws(() => choose(rows, ids, ' ', unsafe))
  }
  assert.throws(() => choose([{ ...rows[0], text: '篡改' }], [id], '', unsafe))
  assert.throws(() => choose(rows, [id], '', s => s === '甲'))
  assert.throws(() => choose(rows, [id], '乙', s => s === '甲\n乙'))
  assert.throws(() => answers('\n  ', unsafe))
  assert.throws(() => request('模型', '岗位', '', unsafe))
})

test('按原始长度计入说明、分隔符和整段回复，超限不截断', () => {
  const note = '字'.repeat(1200)
  assert.equal(choose([], [], note, unsafe), note)
  assert.throws(() => choose([], [], note + ' ', unsafe))
  const rows = answers('甲'.repeat(10799), unsafe)
  const text = choose(rows, [rows[0].id], note, unsafe)
  assert.equal(text.length, 12000)
  const more = answers('甲'.repeat(10800), unsafe)
  assert.throws(() => choose(more, [more[0].id], note, unsafe))
  assert.throws(() => answers(text + '\n', unsafe))
  assert.throws(() => request('模型', '岗位', text + '乙', unsafe))
})

test('各入口逐项复查，不能用空白、分行、转义或序列化绕过', () => {
  for (const bad of ['测试私密值', '***', '\0', '\t', '\r', '\u202e', '\u007f', '/home/a', 'a/../b', '密钥\\u002a']) {
    assert.throws(() => choose([], [], bad, unsafe))
    assert.throws(() => answers('普通内容\n' + bad, unsafe))
    assert.throws(() => request('模型', '岗位', bad, unsafe))
    assert.throws(() => request('模型', bad, '正文', unsafe))
    assert.throws(() => request(bad, '岗位', '正文', unsafe))
  }
  assert.throws(() => answers('甲\n 乙 ', s => s === '乙'))
  assert.throws(() => request('模型', '岗位', '正文', s => s.startsWith('{')))
})

test('中文相对路径可选，紧邻中文的本机路径与去空白后命中的步骤不可选', () => {
  const rows = candidates({
    title: '查看/Users/private/file',
    plan: [{ status: 'done', title: ' 私有步骤 ' }],
    versions: [{ diff: [{ layer: '未暂存', file: '文档/交接说明.md' }] }],
  }, s => s === '私有步骤')
  assert.deepEqual(rows.map(r => r.text), ['未暂存：文档/交接说明.md'])
  assert.equal(choose(rows, [rows[0].id], '', unsafe), rows[0].text)
})

// 关闭外部敏感检查，单独验证模块自身的防线。
function assertRejected(text) {
  const allow = () => false
  assert.deepEqual(candidates({ title: text, goal: text }, allow), [], text)
  assert.throws(() => choose([], [], text, allow), /交接材料无效/, text)
  assert.throws(() => request('local/model', '岗位', text, allow), /交接材料无效/, text)
  assert.throws(() => request('local/model', text, '材料', allow), /交接材料无效/, text)
  assert.throws(() => answers('普通回复\n' + text, allow), /交接材料无效/, text)
}

test('紧邻中文的绝对路径不依赖根目录名单或构建目录排除规则', () => {
  for (const text of ['查看/srv/build/report.txt', '查看/srv/reports/report.txt',
    '检查/data/a', '读取/custom-root/log.txt', '打开/自定义目录/报告',
    '未跟踪：查看/Users/private/file', '已提交：说明 查看/srv/report.txt']) assertRejected(text)

  const fake = '未跟踪：查看/srv/report.txt'
  assert.deepEqual(candidates({ title: fake }, unsafe), [])
  assert.throws(() => choose([], [], fake, unsafe))
  assert.throws(() => request('local/model', '岗位', fake, unsafe))
  assert.throws(() => answers(fake, unsafe))

  const rows = candidates({ versions: [{ untracked: [{ file: '文档/交接说明.md' }] }] }, unsafe)
  const text = choose(rows, [rows[0].id], '参考 src/a.js', unsafe)
  assert.throws(() => request('local/model', '岗位', text, unsafe))
  assert.equal(JSON.parse(request('local/model', '岗位', text, unsafe, rows)).messages[1].content,
    '未跟踪：文档/交接说明.md\n参考 src/a.js')
})

test('缩进、Markdown 引用和无头增删片段不能作为正文传递', () => {
  for (const text of [
    '修改内容\n  diff --git a/a b/a\n  @@ -1 +1 @@\n  -旧正文\n  +新正文',
    '  diff --git a/a b/a', '说明\n  @@ -1 +1 @@', '> --- a/a', '  > > +++ b/a',
    '> > diff --git a/a b/a', '  -旧正文\n  +新正文', '> - 旧正文\n> + 新正文',
    '说明\n+新增', '说明\n  -删除',
    '+ const internalValue = 123\n+ return internalValue', '- const old = 1', '  > + only',
    '1. diff --git a/a b/a\n2. @@ -1 +1 @@\n3. -旧正文\n4. +新正文', '3) > @@ -1 +1 @@',
    '`-旧正文`\n`+新正文`', '1. `@@ -1 +1 @@`', '日志位置-/Users/example/report.txt',
  ]) assertRejected(text)
})

test('独立和末尾父目录段在标点或换行前也会拒绝', () => {
  for (const text of ['..', '检查 ..', '检查 src/..', '检查 src/..，再确认', '（..）', '/ private/report.txt', '检查 / secret',
    '检查 `src/..`', 'src/..\n继续', '检查 src/../..']) assertRejected(text)
  assert.equal(choose([], [], '检查 src/a.js ... 版本 a..b', unsafe), '检查 src/a.js ... 版本 a..b')
})

test('未知但具有凭据特征的值也不应带入交接', () => {
  assertRejected('Authorization: Bearer ' + 'sample'.repeat(4))
  assertRejected('sk-' + 'example'.repeat(3))
})
