// 改版复核意见的反例：直接渲染组件，看写坏的命令、历史版本、失联和差异展开时界面显示什么。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const out = await build({
  stdin: {
    contents: `export * from './diff'
export * from './runs'
export { taskForDisplay } from './repo'
export * from './panes'
export { Overview } from './overview'
export { SettingsPage } from './settings'
export { AgentPending, ChangesPane, RepoAcceptance, RepoApproval, ReviewsPane, RunActions } from './repo'
export { ChatTab, mentionFile } from './chat'
export { TerminalButton } from './interactive'
export { drafts as chatDrafts, recipients } from './chat-drafts'
export { mentionAt, choices as mentionChoices, ConsultResult } from './consult'
export { memberActivity, operationState, consultationState, askProgress } from './role-progress'
export { TaskCenter } from './task-center'
export { deliveryOf, fragments, reworkText } from './delivery'
export { NextTurns } from './next-turn'
export { mark, sections, Sidebar } from './sidebar'
export { Assistant, DeliveryLibrary, InboxPanel, UsagePanel } from './desk'
export { taskQueue, inboxTarget, matchesInbox } from './task-queue'
export { ReviewFiles } from './task-center-files'
export { WorkflowEditor } from './workflow-editor'
export { choices, ModelPicker, roleProblem, roleOption } from './model-picker'
export { SettingsPage as ServiceSettings } from './settings'
export { executorLabel as serviceExecutorLabel } from './repo'
export { WorkflowSetup } from './workflow-run'
export { ParallelPage } from './parallel'
export { HandoffButton, HandoffCenter } from './handoff'
export { NewTask, executorLabel } from './repo'
export { SettingsPage as CliSettings } from './settings'
export { AgentCenter } from './agent-center'
export { SkillsPage, pickSkill, applyPendingPick, draftSkills } from './skills'
export { createElement } from 'react'
export { renderToStaticMarkup } from 'react-dom/server'`,
    resolveDir: path.resolve(import.meta.dirname, '../src'),
    loader: 'ts',
  },
  bundle: true,
  format: 'cjs',
  platform: 'node',
  jsx: 'automatic',
  write: false,
  loader: { '.svg': 'dataurl', '.css': 'empty' },
  define: { __CORVIX_VERSION__: '"测试"' },
})
const mod = { exports: {} }
vm.runInThisContext('(function(module,exports,require){' + out.outputFiles[0].text + '\n})')(mod, mod.exports, createRequire(import.meta.url))
const ui = mod.exports
const render = (C, props) => ui.renderToStaticMarkup(ui.createElement(C, { go() {}, skills: { list: [], project: '', error: '', ready: true, reload: async () => {} }, manage() {}, ...props }))
const plainText = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
const button = (html, text) => [...html.matchAll(/<button([^>]*)>([\s\S]*?)<\/button>/g)].find(([, , body]) => plainText(body).trim() === text)

const version = (n, more = {}) => ({ hash: 'hash-' + n, criteria: 1, head: 'abcdef' + n + '000', ref: 'corvix/x', diff: [], untracked: [], ...more })
function model(task = {}, more = {}) {
  const t = {
    id: 't1', title: '示例', mode: 'chat', state: '对话中', goal: '目标', conditions: [], events: [], evidence: [], decisions: [], operations: [], reviews: [], results: [], versions: [version(1), version(2)],
    repo: { source: '/repo/demo', workspace: '/work/t1', branch: 'corvix/x', baseline: 'base0000000' }, chat: { access: 'write', grants: [] }, ...task,
  }
  const n = more.n ?? t.versions.length
  return { t, v: t.versions[n - 1], n, history: false, unverified: false, failure: '', lost: false, send() {}, locked: false, results: t.results, state: t.state, executor: '内置智能体', ...more }
}
const data = (items = []) => ({ tasks: [], selected: 't1', settings: { executor: { kind: 'cli', tool: 'codex' }, reviewer: null, profiles: [] }, chatTarget: { ok: true, granted: true, kind: 'api', host: 'h', model: 'm', bind: 'b' }, chat: { task: 't1', items, earlier: 0 } })
const calls = (...list) => list.flatMap(([args, result], i) => [
  { id: 'a' + i, kind: 'assistant', at: 1, text: '', calls: [{ id: 'call_0', name: 'run_command', args }] },
  ...(result === undefined ? [] : [{ id: 'r' + i, kind: 'tool', at: 1, call: 'call_0', text: result }]),
])

test('切换终端工具后保留每轮原署名，已退出的对话可以继续输入', () => {
  const operations = ['dsh','claude'].map(name => ({ id:name, kind:'chat', ended:2, phase:'正常退出', tool:{name} }))
  const d = data(operations.map(({id})=>({id,op:id,kind:'assistant',text:'历史回复',at:1})))
  d.chatTarget = {...d.chatTarget,kind:'claude',name:'Claude Code'}
  const html = render(ui.ChatTab,{m:model({operations},{executor:'Claude Code'}),data:d,mentioned:0})
  assert.deepEqual([...html.matchAll(/class="desk-author".*?<b>([^<]*)<\/b>/g)].map(m=>m[1]),['DeepSeek Harness','Claude Code'])
  assert.match(html,/placeholder="发消息给 Claude Code"/)
  assert.doesNotMatch(html,/等待本轮结束/)
})

test('对话单轮、输入框和概况区分已报零、缺失和估算，历史版不显示累计', () => {
  const page = (list, history = false) => {
    const operations = list.map((usage, i) => ({ id: 'op' + i, kind: 'chat', phase: '正常退出', consumed: 1, ended: 2, usage }))
    const items = operations.map((o) => ({ id: 'a' + o.id, op: o.id, kind: 'assistant', at: 2, text: '收到' }))
    const props = { m: model({ operations }, { history }), data: data(items) }
    return [plainText(render(ui.ChatTab, { ...props, error: '', mentioned: 0, configure() {} })), plainText(render(ui.Overview, props))]
  }
  const half = { input: null, output: 7, usd: 0, priced: 'billed' }
  const [chat, overview] = page([half])
  assert.match(chat, /输入 未知 输出 7 扣费 \$0.*已用 未知 \/ 7 tokens/)
  assert.match(overview, /累计用量 输入 未知，输出 7.*金额 扣费 \$0/)
  const complete = { input: 10, cached: 5, output: 0 }
  const [mixed, total] = page([complete, half])
  assert.match(mixed, /输入 10 缓存命中 50% 输出 0.*已用 未知 \/ 7 tokens/)
  assert.match(total, /累计用量 输入 未知，输出 7.*缓存命中 50%/)
  const [estimated, approximate] = page([{ input: 5, output: null, estimated: true }])
  assert.match(estimated, /输入 约 5 输出 未知.*已用 约 5 \/ 未知 tokens/)
  assert.match(approximate, /累计用量 输入 约 5，输出 未知/)
  assert.match(page([{ input: 0, output: 0 }])[0], /输入 0 输出 0.*已用 0 \/ 0 tokens/)
  assert.match(page([complete, undefined])[1], /累计用量 输入 未知，输出 未知/)
  assert.doesNotMatch(page([{ input: 0, output: 0, requests: 0 }]).join(' '), /累计用量|已用|输入 0|输出 0/)
  assert.doesNotMatch(page([complete], true).join(' '), /累计用量|已用/)
})

test('协作记录和工作流节点同时标出估算的输入和输出', () => {
  const role = { id: 'q', role: 'qa', title: '测试员', access: 'read' }
  const op = { id: 'op', consumed: 1, ended: 2, usage: { input: 12, output: 3, estimated: true } }
  const turn = { id: op.id, task: 'part', role: role.role, round: 1, phase: '正常退出', at: 1, version: 1, text: '核对' }
  const flow = { title: '测试', version: 1, approvals: [], resets: [], nodes: [
    { id: 'n1', title: '核对', kind: 'step', roles: ['qa'], needs: [] },
    { id: 'n2', title: '人工确认', kind: 'approval', roles: [], needs: ['n1'] },
  ] }
  for (const workflow of [false, true]) {
    const team = { at: 1, limit: 1, people: [role], flow: workflow ? flow : undefined }
    const tasks = [model({ team }).t, model({ id: 'part', parentTeam: 't1', operations: [op] }).t]
    const teams = [{ id: 't1', status: '待验收', stage: 'accept', round: 1, turns: [workflow ? { ...turn, node: 'n1' } : turn],
      rows: workflow ? [{ id: 'n1', status: 'rework' }, { id: 'n2', status: 'blocked' }] : undefined }]
    const html = render(ui.TaskCenter, { data: { tasks, teams }, chosen: 't1', send: assert.fail })
    assert.match(plainText(html), /输入 约 12 \/ 输出 约 3 tokens/)
  }
})

test('同仓并行在没有协作任务时仍有入口，目录异常和只读空状态不提供回收动作', () => {
  const page = (report) => render(ui.TaskCenter, { data: { tasks: [], teams: [], parallel: report }, chosen: '', send() {} })
  assert.ok(button(page(), '同仓并行'))
  assert.match(page({ loading: true }), /正在核对/)
  assert.match(page({ error: '核对失败' }), /核对失败/)
  assert.match(page({ at: 1, trees: [], pairs: [] }), /还没有可核对的工作树/)
  const missing = page({ at: 1, trees: [{ id: 'x', invalid: true, changes: [], reasons: ['目录身份待核实'] }], pairs: [], incomplete: true })
  assert.match(missing, /核对不完整/)
  assert.doesNotMatch(missing, /本次未发现路径重叠|可进入人工复查|确认删除/)
})

test('单工作树索引冲突独立预警，重叠文件能定位双方任务', () => {
  const trees = ['a', 'b'].map((id) => ({ id, group: 'demo', name: '订单仓库', branch: 'corvix/' + id, baseline: '12345678',
    changes: [{ file: 'src/export.ts', stages: ['未暂存'] }], reasons: [] }))
  trees[0].changes.push({ file: 'docs/order.md', stages: ['未解决'] })
  const report = { at: 1, trees, pairs: [{ a: 'a', b: 'b', file: 'src/export.ts', other: 'src/export.ts', kind: 'clean', reason: '试算没有冲突' }] }
  const html = render(ui.ParallelPage, { report, data: { tasks: [{ id: 'a', title: '修正列名' }, { id: 'b', title: '补充导出' }] }, send() {} })
  assert.match(plainText(html), /1 项冲突预警/)
  assert.match(plainText(html), /docs\/order.md.*Git 未解决/)
  assert.match(plainText(html), /src\/export.ts.*仅路径重叠.*修正列名.*补充导出/)
  const solo = render(ui.ParallelPage, { report: { ...report, pairs: [], trees: [trees[0]] }, data: { tasks: [{ id: 'a', title: '修正列名' }] }, send() {} })
  assert.match(plainText(solo), /重叠与冲突 1 .*1 项冲突预警/)
  assert.doesNotMatch(plainText(solo), /只有一项任务|未发现路径重叠/)
})

test('只读交接界面区分不可用、外发核对、结果未知与本地交回', () => {
  const target = { id: 'r', name: '测试岗', service: '甲服务', host: 'a.example', model: 'demo', rev: 2, bind: 'bind-a' }
  const panel = (changes) => render(ui.HandoffCenter, {
    h: { task: 't', title: '订单', rev: 1, version: 2, targets: [], rows: [], records: [], ...changes },
    blocked: false, error: '', send() {},
  })
  assert.match(panel({}), /没有可用的 API 岗位/)
  assert.match(button(panel({ targets: [target] }), '预览交接')[1], /disabled/)
  const confirm = panel({ preview: { target, text: '核对字段', bytes: 200, body: '完整文本' } })
  assert.match(plainText(confirm), /测试岗.*甲服务.*a.example.*demo.*完整文本.*金额未知/)
  assert.ok(button(confirm, '仅批准本次发送'))
  const item = { id: 'r', title: '测试岗', status: 'unknown', version: 2 }
  const unknown = panel({ records: [item] })
  assert.match(unknown, /可能|核实结果与账单/)
  assert.doesNotMatch(unknown, /仅批准本次发送|预览交接/)
  const local = panel({ returning: true, records: [{ ...item, status: 'ready' }], preview: { text: '保留空值', bytes: 12 } })
  assert.match(plainText(local), /仅本地保存.*保留空值.*确认交回/)
  assert.doesNotMatch(local, /仅批准本次发送/)
  const closed = panel({ closed: true, records: [{ ...item, status: 'returned', result: { text: '原交接结果' } }] })
  assert.match(plainText(closed), /已结束.*原交接结果/)
  assert.doesNotMatch(closed, /新建交接|仅批准本次发送|确认交回/)
})

test('对话中断时保留排队文字，不承诺继续转交或提示插话', () => {
  const queued = [{ id: 'q1', text: '保留甲' }, { id: 'q2', text: '保留乙' }]
  const show = (op, more) => render(ui.ChatTab, {
    m: model({ op: { id: 'run', kind: 'chat', pid: 91, phase: '执行中', queued, ...op } }, more),
    data: data(), error: '', mentioned: 0, configure() {},
  })
  assert.match(plainText(show({})), /保留甲 排队中.*保留乙 排队中/)
  assert.match(show({}), /title="插话/)
  for (const [op, more, reason] of [
    [{ phase: '重启待核实' }, {}, /核实/],
    [{ phase: '状态未知 · 停止未确认', stopping: true }, {}, /核实/],
    [{ phase: '正在停止', stopping: true }, {}, /正在停止/],
    [{}, { lost: true, failure: '调度失联' }, /未确认/],
    [{}, { failure: '无法保存' }, /未确认/],
  ]) {
    const html = show(op, more)
    const hints = [...html.matchAll(/class="bubble mine waiting">.*?<span class="small">(.*?)<\/span>/g)]
    assert.equal(hints.length, 2)
    for (const [, hint] of hints) assert.match(hint, reason)
    assert.match(plainText(html), /保留甲.*保留乙/)
    assert.doesNotMatch(html, /下一步之前|title="插话/)
  }
})

test('从技能页新建对话期间切换接收方，必须重新选择技能', () => {
  const pending = { skill: { id: 's', name: '核对' }, bind: 'a' }
  assert.equal(ui.applyPendingPick('new-chat', pending, 'b'), false)
  assert.deepEqual(ui.draftSkills('new-chat', 'b'), [])
  assert.equal(ui.applyPendingPick('new-chat', { ...pending, bind: '' }, ''), false)
  assert.equal(ui.applyPendingPick('new-chat', pending, 'a'), true)
  assert.deepEqual(ui.draftSkills('new-chat', 'a'), [pending.skill])
})

test('技能页选用的草稿重挂后只属于当时的接收方，换服务保留文字，不能沿用技能', () => {
  const id = 'draft-switch'
  const show = (bind, granted = true) => {
    const d = data()
    d.chat.task = id
    return render(ui.ChatTab, { m: model({ id }), data: { ...d, chatTarget: { ...d.chatTarget, bind, granted } }, error: '', mentioned: 0, configure() {} })
  }
  ui.mentionFile(id, 'orders.csv')
  ui.pickSkill(id, { id: 'audit', name: '甲专用清单' }, 'a')
  assert.match(show('a'), /甲专用清单/)
  assert.doesNotMatch(show('b', false), /甲专用清单/)
  assert.match(show('a'), /甲专用清单/)
  for (const html of [show('b'), show('b')]) {
    assert.match(html, /orders\.csv/)
    assert.doesNotMatch(html, /甲专用清单/)
  }
  ui.pickSkill(id, { id: 'check', name: '乙专用清单' }, 'b')
  assert.match(show('b'), /乙专用清单/)
  assert.doesNotMatch(show('a'), /乙专用清单/)
})

test('工具结果缺失时，只有当前仍在运行的这一轮可以显示进行中', () => {
  const attempt = (id, op) => ({
    id, op, kind: 'assistant', at: 1, text: '',
    calls: [{ id: 'call_0', name: 'propose_patch', args: JSON.stringify({ summary: id }) }],
  })
  const list = [attempt('上轮中断', 'before'), attempt('旧版记录'), attempt('本轮操作', 'now')]
  const view = (op, more) => {
    const html = render(ui.ChatTab, { m: model({ op }, more), data: data(list), error: '', mentioned: 0, configure() {} })
    return [...html.matchAll(/<details class="step"><summary>(.*?)<\/summary>/g)].map(m => plainText(m[1]).trim())
  }
  const current = { id: 'now', kind: 'chat', phase: '执行中', pid: 9 }
  const old = ['补丁 上轮中断 结果未知', '补丁 旧版记录 结果未知']
  const none = [...old, '补丁 本轮操作 结果未知']
  assert.deepEqual(view(current), [...old, '补丁 本轮操作 进行中'])
  assert.deepEqual(view(undefined), none)
  assert.deepEqual(view({ ...current, phase: '重启待核实' }), none)
  assert.deepEqual(view({ ...current, phase: '失联 · 只读' }), none)
  assert.deepEqual(view({ ...current, phase: '状态未知 · 停止未确认' }), none)
  assert.deepEqual(view(current, { failure: '数据库写入失败 · 结果未知' }), none)
  assert.deepEqual(view(current, { lost: true, failure: '调度失联 · 只读' }), none)
  list.push({ id: 'done', op: 'now', kind: 'tool', call: 'call_0', at: 2, text: '{"rejected":true}' })
  assert.deepEqual(view(current), [...old, '补丁 本轮操作 已拒绝'])
})

test('切换 API 显示接收方和发送范围，只有原服务有效时才显示取消入口', () => {
  const target = { ...data().chatTarget, granted: false, name: '乙服务', host: 'api.example', model: '乙模型' }
  const show = (previous) => render(ui.ChatTab, {
    m: model({ chat: { access: 'read', grant: { bind: 'a', host: 'api.example' } } }),
    data: { ...data(), chatTarget: { ...target, previous } }, error: '', mentioned: 0, configure() {},
  })
  const html = show({ name: '甲服务', bind: 'a', role: { kind: 'api', profile: 'a', model: '甲模型' } })
  assert.match(plainText(html), /乙服务.*api\.example.*乙模型/)
  assert.match(plainText(html), /主机相同.*授权标识.*a → b/)
  assert.match(plainText(html), /不会立即发送.*历史消息.*公开回复.*操作摘要.*不转交.*命令输出.*技能正文或附件.*重新选用/)
  assert.ok(button(html, '取消切换，回到 甲服务 · 甲模型'))
  assert.ok(button(html, '同意，继续'))
  assert.doesNotMatch(show(), /取消切换/)
})

test('新建任务和概况只用选中 Codex 的检测结果，不套用自动路径的版本', () => {
  const d = data()
  d.tools = { status: 'runnable', version: '自动版', path: '/auto' }
  const page = () => plainText(render(ui.NewTask, { data: d, send: assert.fail, close: assert.fail }))
  assert.match(page(), /可运行 · 自动版/)
  const selected = { id: 'codex-alt', tool: 'codex', path: '/chosen', models: ['m'] }
  d.settings.cliCatalog = [{ id: 'codex', tool: 'codex', models: [] }, selected]
  d.settings.executor = { kind: 'cli', tool: 'codex', cliId: selected.id, model: 'm' }
  assert.doesNotMatch(page(), /自动版|可运行/)
  assert.match(page(), /未检测.*检测全部本机 CLI/)
  const check = { tool: 'codex', status: 'login-unknown', path: selected.path, version: '手选版' }
  d.settings.clis = { codex: d.tools, [selected.id]: check }
  assert.match(page(), /手选版.*登录未知/)
  assert.doesNotMatch(page(), /自动版|codex login/)
  assert.match(ui.executorLabel(d), /手选版.*m/)
  const overridden = (executor) => ui.executorLabel(d, { chat: { executor } })
  assert.match(overridden({ kind: 'cli', tool: 'codex', cliId: 'codex' }), /自动版/)
  assert.match(overridden({ kind: 'cli', tool: 'codex', path: '/chosen' }), /手选版/)
  assert.doesNotMatch(overridden({ kind: 'cli', tool: 'codex', path: '/old' }), /自动版|手选版/)
  assert.doesNotMatch(overridden({ kind: 'cli', tool: 'codex', cliId: 'missing' }), /自动版|手选版/)
  d.settings.clis[selected.id] = { ...check, path: undefined, status: 'runnable' }
  assert.match(page(), /未检测/)
  assert.doesNotMatch(page(), /自动版|手选版/)
  d.settings.clis[selected.id] = { ...check, path: '/previous' }
  assert.match(page(), /未检测/)
  assert.doesNotMatch(page(), /自动版|手选版/)
  d.settings.clis[selected.id] = { tool: 'codex', status: 'missing', reason: '无法运行', path: selected.path }
  assert.match(page(), /无法运行/)
  assert.doesNotMatch(page(), /未找到|安装 ChatGPT/)
  d.settings.clis[selected.id] = { tool: 'codex', status: 'missing', reason: '不应回显' }
  assert.match(page(), /未找到.*手选路径/)
  assert.doesNotMatch(page(), /自动版|安装 ChatGPT|不应回显/)
  d.settings.executor = { kind: 'cli', tool: 'codex', cliId: 'codex' }
  d.tools = { status: 'missing', reason: '无法运行' }
  assert.match(page(), /无法运行.*重新检测/)
})

test('交互终端入口按旧对话的路径关联备用工具，主项状态不影响它',()=>{
  const d=data()
  d.chatTarget={...d.chatTarget,kind:'codex'}
  d.settings.cliCatalog=[{id:'codex',tool:'codex',disabled:true,models:[]},
    {id:'codex-alt',tool:'codex',models:[],path:'/opt/cli'}]
  const page=()=>render(ui.TerminalButton,{role:{kind:'cli',tool:'codex',path:'/opt/cli'},data:d,send:assert.fail})
  assert.match(page(),/打开 Codex 交互终端/)
  d.settings.cliBusy={'codex-alt':'终端正在使用'}
  assert.match(page(),/disabled=/)
  d.settings.cliCatalog[1].disabled=true
  assert.equal(page(),'')
})

test('本机 CLI 区分路径不存在和版本检测失败，提示只重检已保存的路径', () => {
  const d = data()
  d.settings.clis = {
    codex: { tool: 'codex', status: 'missing' },
    claude: { tool: 'claude', status: 'missing', path: '/custom', reason: '无法运行' },
  }
  const html = render(ui.CliSettings, { data: d, initialTab: 'cli', error: '', send: assert.fail, close: assert.fail })
  assert.match(plainText(html), /重新检测.*已保存.*Codex 未找到.*Claude Code 无法运行/)
})

test('Antigravity 只出现在项目对话，模型必须连接后读取，不能充当执行、复核或常驻岗位', () => {
  const d = data()
  d.settings.cliCatalog = [{ id: 'agy', tool: 'agy', models: ['demo'] }]
  const list = usage => ui.choices(d.settings, usage)
  assert.deepEqual(list('chat'), [])
  d.settings.cliCatalog[0].link = 'connected'
  assert.deepEqual(list('chat').map(g => g.label), ['Antigravity'])
  assert.deepEqual(list('chat')[0].choices.map(o => o.label), ['demo'])
  for (const use of ['executor', 'reviewer', 'agent']) assert.equal(list(use).length,0)
  d.settings.clis = { agy: { tool: 'agy', status: 'login-unknown', version: '1.5.32' } }
  const html = render(ui.CliSettings, { data: d, initialTab: 'cli', cliId: 'agy', error: '', send: assert.fail, close: assert.fail })
  assert.match(plainText(html), /Antigravity.*项目对话 · CLI.*文字聊天使用独立空目录.*重新连接并刷新模型/)
  assert.doesNotMatch(html,/codex login|claude auth|<textarea/)
  d.settings.cliCatalog[0].disabled = true
  assert.equal(list('chat').length,0)
})

test('DeepSeek 和 Claude 各自一次连接，仅展示已启用且适配的用途', () => {
  const d = data()
  const tools = d.settings.cliCatalog = [
    {tool:'dsh',id:'dsh',models:['["local","flash"]','["cloud","flash"]']},
    {tool:'claude',id:'claude',models:['sonnet']},
  ]
  const choices = usage => ui.choices(d.settings,usage)
  assert.equal(choices('chat').length,0)
  tools.forEach(t => t.link='connected')
  assert.deepEqual(choices('chat')[0].choices.map(o=>o.label),['local / flash','cloud / flash'])
  assert.deepEqual(choices('chat')[1].choices.map(o=>o.label),['工具默认模型','sonnet'])
  assert.deepEqual(choices('agent'),[])
  const panel = render(ui.CliSettings,{data:d,initialTab:'cli',cliId:'claude',error:'',send:assert.fail,close:assert.fail})
  assert.match(plainText(panel), /Claude Agent Teams 暂未接入.*任务中心/)
  assert.doesNotMatch(panel,/data-cli="claude-teams"|aria-label="启用 Claude Agent Teams"/)
  for (const usage of ['executor','reviewer']) assert.deepEqual(choices(usage).map(t=>t.id),['claude'])
  tools[0].disabled=true
  assert.equal(choices('chat').length,1)
})

test('终端智能体按用途选用，已停用只保留设置和原绑定', () => {
  const d = data()
  const cli = { kind: 'cli', tool: 'codex', cliId: 'codex' }
  d.settings.executor = cli
  d.settings.cliCatalog = [
    { tool: 'codex', id: 'codex', models: ['demo'], disabled: true },
    { tool: 'claude', id: 'claude', models: [] },
  ]
  for (const usage of ['agent','chat','executor','reviewer']) {
    assert.deepEqual(ui.choices(d.settings, usage).map(g => g.id), ['agent','chat'].includes(usage) ? [] : ['claude'])
  }
  assert.match(ui.roleProblem(d, cli), /已停用/)
  assert.match(ui.executorLabel(d), /已停用/)
  const html = render(ui.CliSettings, { data: d, initialTab: 'cli', cliId: 'codex', error: '', send: assert.fail, close: assert.fail })
  assert.match(html, /role="switch"[^>]+aria-checked="false"/)
  assert.match(plainText(html), /已停用.*执行遵循任务授权.*只读/)
  assert.doesNotMatch(html, /dangerously|dsh-tui|一键更新/)
  const draft = render(ui.AgentCenter, { data: d, developerFor: true, blocked: false, send: assert.fail })
  assert.match(plainText(draft), /请选择已配置的模型，或在终端智能体中启用 Codex/)
  assert.doesNotMatch(draft, /智能体的模型或工具 · Codex/)
  assert.match(ui.roleProblem(d, { kind: 'cli', tool: 'codex', path: '/moved' }), /已停用|已移除/)
})

test('仓库任务和项目对话：失效预览只显示原因和恢复入口，新预览仍需批准', () => {
  for (const [mode, kind] of [['chat', 'review'], [undefined, 'review'], [undefined, 'implement'], [undefined, 'rework']]) {
    const preview = { kind, body: '旧正文', prompt: '旧提示词', url: '旧地址', tool: { path: '旧路径' } }
    const show = (staleReason) => render(ui.RepoApproval, { m: model({ mode, preview: { ...preview, staleReason } }) })
    const html = show('接收方配置已变化')
    assert.match(html, /预览已失效/)
    assert.match(html, /接收方配置已变化/)
    assert.doesNotMatch(html, /旧正文|旧提示词|旧地址|旧路径|仅批准|class="primary approve"/)
    for (const label of ['取消', '重新预览']) assert.doesNotMatch(button(html, label)[1], /disabled/)
    assert.match(show(), /仅批准本次/)
  }
})

test('重新预览期间拦截取消和关闭，仅在本次命令失败后显示原因并恢复操作', () => {
  let reply, request
  let rejects = 0
  const preview = { id: 'old', kind: 'review', staleReason: '接收方已变化', body: '旧正文' }
  const m = model({ preview }, { send(type, extra) {
    if (type === 'reject') {
      rejects++
      return
    }
    assert.equal(type, 'preview')
    assert.equal(extra.item, 'review')
    assert.equal(extra.retry, true)
    assert.ok(extra.id)
    assert.equal(request, undefined, '同帧连点只发起一次重新预览')
    request = extra.id
  } })
  // 和任务中心一样，在一次服务端渲染内触发按钮并模拟命令回执。
  function Scenario() {
    const dialog = ui.RepoApproval({ m })
    const tree = dialog.type(dialog.props)
    const actions = tree.props.children.find((c) => c?.props?.className === 'actions')
    const cancel = actions.props.children.find((c) => c.props.children === '取消')
    const retry = actions.props.children.find((c) => c.props.children === '重新预览')
    if (!request) {
      retry.props.onClick()
      retry.props.onClick()
      tree.props.close()
      assert.equal(rejects, 0)
      reply({ id: 'other', error: '其他命令失败' })
    } else if (retry.props.disabled) {
      assert.equal(cancel.props.disabled, true)
      cancel.props.onClick()
      // 关闭按钮和 Esc 共用 Modal 的 close 回调。
      tree.props.close()
      assert.equal(rejects, 0)
      assert.ok(reply)
      reply({ id: request, error: '未配置复核服务' })
    } else {
      cancel.props.onClick()
    }
    return tree
  }
  const previous = globalThis.window
  globalThis.window = { workbench: { subscribe(cb) { reply = cb; return () => { reply = undefined } } } }
  try {
    const html = render(Scenario)
    assert.equal(reply, undefined)
    assert.equal(rejects, 1)
    assert.match(html, /role="alert"[^>]*>未配置复核服务/)
    assert.doesNotMatch(html, /其他命令失败|旧正文|仅批准/)
    for (const label of ['取消', '重新预览']) assert.doesNotMatch(button(html, label)[1], /disabled/)
  } finally {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
})

test('未启动的工具命令不计入概况，超时、失联和未确认进程退出不能显示成功', () => {
  const list = calls(
    ['{"cmd":"missing"}', '{"code":null,"error":"无法启动 · ENOENT","durationMs":1,"groupGone":true}'],
    ['{"cmd":"late"}', '{"code":null,"notStarted":true,"error":"总时长已到，命令没有启动"}'],
    ['{"cmd":"slow"}', '{"code":0,"timedOut":true}'],
    ['{"cmd":"lost"}', '{"interrupted":true}'],
    ['{"cmd":"child"}', '{"code":0,"groupGone":false}'],
    ['{"cmd":"long"}', JSON.stringify({ code: 0, timedOut: false, stdout: '{"notStarted":true,"timedOut":true}' + 'x'.repeat(3000) }).slice(0, 2000)],
  )
  assert.deepEqual(ui.chatRuns(list), [
    { text: 'slow', result: '超时', ok: false }, { text: 'lost', result: '结果未知', ok: false },
    { text: 'child', result: '待核实', ok: false }, { text: 'long', result: '正常', ok: true },
  ])
  const chat = render(ui.ChatTab, { m: model(), data: data(list), error: '', mentioned: 0, configure() {} })
  const labels = [...chat.matchAll(/<summary>(.*?)<\/summary>/g)].map((m) => plainText(m[1]).trim())
  assert.deepEqual(labels, ['运行 missing 无法启动 · ENOENT', '运行 late 总时长已到，命令没有启动', '运行 slow 超时', '运行 lost 结果未知', '运行 child 待核实', '运行 long 退出码 0'])
  assert.equal(chat.match(/class="mark green"/g)?.length, 1)
  const overview = plainText(render(ui.Overview, { m: model(), data: data(list) }))
  assert.match(overview, /运行过的命令 4 次/)
  assert.doesNotMatch(overview, /missing|late/)
})

test('Codex 拒绝的命令保留在对话里，失败和中断不因退出码为零而显示正常', () => {
  const step = (status, exit) => ({ id: status, kind: 'step', name: 'command', at: 1, title: status, status, exit, text: '' })
  const list = [step('declined', null), step('failed', 0), step('interrupted', 0), step('completed', 0)]
  assert.deepEqual(ui.chatRuns(list), [
    { text: 'failed', result: '失败', ok: false }, { text: 'interrupted', result: '已中断', ok: false },
    { text: 'completed', result: '正常', ok: true },
  ])
  const chat = plainText(render(ui.ChatTab, { m: model(), data: data(list), error: '', mentioned: 0, configure() {} }))
  assert.match(chat, /declined 已拒绝.*failed 失败.*interrupted 已中断.*completed 退出码 0/)
  assert.deepEqual(ui.chatRuns([step('failed', 2)]), [{ text: 'failed', result: '退出码 2', ok: false }])
  assert.deepEqual(ui.chatRuns([step('inProgress', null), step('unrecognized', 0)]), [{ text: 'unrecognized', result: '结果未知', ok: false }])
  const file = { ...step('__proto__', null), name: 'file', files: [{ action: 'modify', path: 'note.txt' }] }
  const unknown = render(ui.ChatTab, { m: model(), data: data([file]), error: '', mentioned: 0, configure() {} })
  assert.match(plainText(unknown), /修改.*note.txt.*结果未知/)
})

test('单任务缺退出码时保留未知记录，失败和超时不同时标为正常', () => {
  const events = ['命令结束 · 退出码 无 · 0 秒 · missing', '命令结束 · 退出码 0（超时） · 120 秒 · slow', '命令失败 · 退出码 0 · fail']
    .map((title) => ({ kind: 'command', title }))
  const text = plainText(render(ui.Overview, { m: model({ mode: 'task', events }), data: data() }))
  assert.match(text, /命令记录 3 条 fail 失败 slow 超时 missing 结果未知/)
  assert.doesNotMatch(text, /运行过的命令|正常/)
})

test('写坏的命令参数：概况和对话照常显示，只列真正运行过的命令', () => {
  const bad = '{"error":"args 必须是字符串数组"}'
  const list = calls(
    ['{"cmd":"cat","args":{}}', bad], ['null', bad], ['[]', bad], ['"x"', bad], ['{"cmd":5}', bad], ['{"cmd":"ls","args":"-l"}', bad], ['', bad],
    ['{"cmd":"rm","args":["a"]}', '{"rejected":true,"status":"未运行"}'], ['{"cmd":"sleep"}', '{"halted":true}'], ['{"cmd":"date"}', undefined],
    ['{"cmd":"node","args":["--test",1]}', '{"code":0,"signal":null,"timedOut":false}'], ['{"cmd":"npm","args":["test"]}', '{"code":2}'], ['{"cmd":"yes"}', '{"code":null,"timedOut":true}'], ['{"cmd":"who"}', '{"interrupted":true}'],
    ['{"cmd":"late"}', '{"code":null,"notStarted":true,"error":"没有启动"}'],
  )
  assert.deepEqual(ui.chatRuns(list), [
    { text: 'node --test 1', result: '正常', ok: true }, { text: 'npm test', result: '退出码 2', ok: false }, { text: 'yes', result: '超时', ok: false }, { text: 'who', result: '结果未知', ok: false },
  ])
  // 结果对了但参数形状不对（旧数据）也不能让界面崩掉。
  assert.deepEqual(ui.chatRuns(calls(['{"cmd":"cat","args":{}}', '{"code":0}'])), [])
  assert.match(plainText(render(ui.Overview, { m: model(), data: data(list) })), /运行过的命令 4 次/)
  assert.match(plainText(render(ui.ChatTab, { m: model(), data: data(list), error: '', mentioned: 0, configure() {} })), /参数无效的命令/)
  // 过长的参数在投影里会被截断。
  assert.equal(ui.commandText('{"cmd":"node","args":["-e","' + 'x'.repeat(300)), 'node …')
})

test('对话里有无法转成文字的命令参数时，仍可打开对话和概况，保留其余命令', () => {
  const list = calls(
    ['{"cmd":"echo","args":[{"toString":"bad"}]}', '{"code":0}'],
    ['{"cmd":"echo","args":[[{"toString":null}]]}', undefined],
    ['{"cmd":"node","args":["--version"]}', '{"code":0}'],
  )
  const chat = plainText(render(ui.ChatTab, { m: model(), data: data(list), error: '', mentioned: 0, configure() {} }))
  assert.equal(chat.match(/参数无效的命令/g)?.length, 2)
  assert.match(chat, /node --version/)
  assert.deepEqual(ui.chatRuns(list), [{ text: 'node --version', result: '正常', ok: true }])
  const overview = plainText(render(ui.Overview, { m: model(), data: data(list) }))
  assert.match(overview, /运行过的命令 1 次 node --version/)
  assert.doesNotMatch(overview, /echo/)
})

test('工具名与对象自带属性重名时按未知操作显示，后面的正常步骤仍可见', () => {
  const names = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'other_tool']
  const list = calls(...names.map(() => ['{}', '{"error":"未知工具"}']), ['{"cmd":"pwd"}', '{"code":0}'])
  names.forEach((name, i) => { list[i * 2].calls[0].name = name })
  const chat = plainText(render(ui.ChatTab, { m: model(), data: data(list), error: '', mentioned: 0, configure() {} }))
  for (const name of names) assert.ok(chat.includes('操作 ' + name + ' 未知工具'), name)
  assert.match(chat, /运行 pwd 退出码 0/)
})

test('历史验收：显示当时的条件原文；原文没有保存时不配现在的文字', () => {
  const now = [{ id: 'C1', text: '检查退款列' }]
  const evidence = [{ item: 'C1', version: 1, hash: 'hash-1', criteria: 1, source: 'manual', passed: true, at: 1, note: '订单列已通过', reference: 'a' }]
  const see = (text) => {
    const m = model({ conditions: now, evidence }, { n: 1, history: true, locked: true, results: [{ item: 'C1', status: '通过', text }] })
    return plainText(render(ui.RepoAcceptance, { m })) + plainText(render(ui.Overview, { m, data: data() }))
  }
  const kept = see('检查订单列')
  assert.ok(kept.includes('检查订单列') && !kept.includes('检查退款列'))
  // 原文没有保存：不写比例，不挂“通过”，只留编号、当时的人工结论和依据。
  const unknown = (evidence, results) => {
    const m = model({ conditions: now, evidence, lostConditions: true }, { n: 1, history: true, locked: true, results })
    assert.equal(ui.paneList(m).find(([k]) => k === 'accept')[2], undefined)
    return [plainText(render(ui.Overview, { m, data: data() })), plainText(render(ui.RepoAcceptance, { m }))]
  }
  const [over, page] = unknown(evidence, [{ item: 'C1', status: '无法核实' }])
  assert.ok(!/\d+\/\d+/.test(over) && !over.includes('通过') && over.includes('无法核实'), over)
  assert.ok(page.includes('无法核实') && page.includes('人工核实 通过') && page.includes('订单列已通过'), page)
  for (const x of unknown([], [])) assert.ok(x.includes('原条件无法核实，也没有找到核实记录') && !x.includes('还没有验收条件'), x)
  const lost = see(undefined)
  assert.ok(lost.includes('当时的条件原文没有保存') && lost.includes('订单列已通过') && !lost.includes('检查退款列'))
})

test('补测更正：被后来的核实取代的记录留着，并写明', () => {
  const row = (passed, note, source = 'manual') => ({ item: 'C1', version: 1, hash: 'hash-1', criteria: 1, source, passed, at: 1, note, reference: 'a' })
  const page = (evidence) => plainText(render(ui.RepoAcceptance, { m: model({ conditions: [{ id: 'C1', text: '导出正确' }], evidence }, { n: 1, results: [{ item: 'C1', status: '通过', text: '导出正确' }] }) }))
  const both = page([row(false, '点错了'), row(true, '重新看过')])
  assert.equal(both.split('已被后来的核实取代').length, 2)
  assert.ok(both.indexOf('已被后来的核实取代') < both.indexOf('点错了') && both.includes('重新看过'))
  assert.ok(!page([row(false, '点错了')]).includes('已被后来的核实取代'))
})

test('历史版本：页签、概况和复核页只数这个版本的；整项任务的累计不当成当时的现场', () => {
  const review = { id: 'r', version: 2, hash: 'hash-2', model: '复核模型', status: 'done', findings: [], at: 1, files: [] }
  const task = {
    reviews: [review], plan: [{ id: 'S1', title: '第一步标题', goal: '', conditions: [], status: 'done', commit: 'c0ffee1234' }],
    operations: [{ id: 'o', kind: 'chat', usage: { input: 777, output: 1 } }], repo: { source: '/repo/demo', workspace: '/w', branch: 'corvix/x', baseline: 'newbase000', origin: 'oldbase000' },
  }
  const run = calls(['{"cmd":"node"}', '{"code":0}'])
  const old = model(task, { n: 1, history: true, locked: true })
  const count = (m) => Object.fromEntries(ui.paneList(m).map(([k, , c]) => [k, c]))
  assert.equal(count(old).reviews, undefined)
  const html = plainText(render(ui.Overview, { m: old, data: data(run) }))
  for (const x of ['复核模型', '第一步标题', '777', 'newbase', '运行过的命令']) assert.ok(!html.includes(x), x)
  assert.match(html, /基线 没有记录/)
  assert.match(plainText(render(ui.ReviewsPane, { m: old })), /v1\.1 没有对应的复核记录/)
  const own = model(task, { n: 2, history: true, locked: true })
  assert.equal(count(own).reviews, 1)
  assert.ok(plainText(render(ui.Overview, { m: own, data: data() })).includes('复核模型'))
  // 随版本保存过基线的，显示当时的。
  const kept = model({ ...task, versions: [version(1, { baseline: 'oldbase000' }), version(2)] }, { n: 1, history: true, locked: true })
  assert.match(plainText(render(ui.Overview, { m: kept, data: data() })), /基线 oldbase/)
  assert.match(plainText(render(ui.ChangesPane, { m: kept })), /oldbase →/)
  const current = plainText(render(ui.Overview, { m: model(task), data: data(run) }))
  for (const x of ['复核模型', '第一步标题', '777', 'newbase', '运行过的命令']) assert.ok(current.includes(x), x)
})

test('失联后保留整段超长草稿，提示先复制，核实恢复后也要缩短才能发', () => {
  const id = 'offline-draft'
  const d = data()
  d.chat.task = id
  for (let i = 0; i < 120; i++) ui.mentionFile(id, '文件夹/' + '甲'.repeat(170) + i + '.txt')
  ui.mentionFile(id, '最后一个😀.txt')
  for (const lost of [true, false]) {
    const m = model({ id }, { lost, failure: lost ? '调度失联' : '' })
    const html = render(ui.ChatTab, { m, data: d, error: '', mentioned: 0, configure() {} })
    assert.ok(html.includes('最后一个😀.txt') && html.includes('分段发送'))
    assert.equal(html.includes('关闭窗口后未发送'), lost)
    assert.ok(!/<textarea[^>]*maxlength/i.test(html))
    assert.ok(/<button[^>]*class="primary send"[^>]*disabled/.test(html))
  }
})

test('停止后重开仍有占用时可手动核实，普通停止期间不提前显示核实按钮', () => {
  const op = { id: 'o', kind: 'chat', pid: 9, stopping: true, phase: '正在停止' }
  const page = (op, more = {}) => {
    const t = ui.taskForDisplay({ op, state: op.phase })
    const m = model(t, { locked: true, ...more })
    return render(ui.ChatTab, { m, data: data(), error: '', mentioned: 0, configure() {} })
  }
  assert.equal(button(page(op), '核实进程与磁盘'), undefined)
  for (const observation of [{ leader: false, group: false, child: false }, { leader: true, group: true, child: null }]) {
    const recovered = { ...op, observation }
    const html = page(recovered)
    assert.ok(button(html, '核实进程与磁盘'))
    assert.match(html, /停止后待核实/)
    assert.doesNotMatch(html, /正在工作，可以随时补充|重试这一轮/)
    assert.equal(button(html, '停止'), undefined)
    assert.equal(button(html, '请求停止'), undefined)
    const pending = { id: 'old', kind: 'patch', files: [], at: 1, summary: '旧请求' }
    const withPending = { ...recovered, pending }
    const display = ui.taskForDisplay({ op: withPending, state: op.phase })
    assert.equal(display.state, '停止后待核实')
    assert.equal(display.op.id, op.id)
    assert.equal(display.op.pending, undefined)
    const interrupted = page(withPending)
    assert.ok(button(interrupted, '核实进程与磁盘'))
    assert.equal(button(interrupted, '仅批准这一次'), undefined)
    assert.equal(button(interrupted, '拒绝'), undefined)
    assert.equal(withPending.pending.id, 'old', '不能改写原投影')
    assert.equal(button(page(recovered, { history: true }), '核实进程与磁盘'), undefined)
    assert.equal(button(page(recovered, { lost: true, failure: '调度失联' }), '核实进程与磁盘'), undefined)
  }
  const lost = { id: 'o', kind: 'chat', pid: 9, phase: '失联 · 只读' }
  const active = { ...lost, phase: '执行中' }
  assert.match(page(active), /可以随时补充/)
  const offline = page(active, { lost: true, failure: '调度失联' })
  assert.doesNotMatch(offline, /可以随时补充/)
  assert.match(offline, /复制草稿/)
  assert.doesNotMatch(page(active, { failure: '数据库错误' }), /可以随时补充/)
  for (const running of [true, false]) {
    const html = page({ ...lost, observation: { leader: running, group: running, child: false } })
    assert.equal(!!button(html, '请求停止'), running)
    assert.equal(button(html, '停止'), undefined)
    assert.ok(button(html, '核实进程与磁盘'))
  }
})

test('失联：批准、拒绝、停止、重试都不能点；数据库故障但调度在线时仍能停止', () => {
  const pendings = [
    { id: 'p', kind: 'patch', at: 1, files: [{ path: 'a', action: 'create', bytes: 1, diff: '+a' }] }, { id: 'p', kind: 'command', at: 1, cmd: 'ls', args: [], cwd: '/w' },
    { id: 'p', kind: 'escalate', at: 1, cmd: 'curl' }, { id: 'p', kind: 'conflict', at: 1, results: [] }, { id: 'p', kind: 'limit', at: 1, reason: '上限' },
  ]
  for (const pending of pendings) {
    const op = { id: 'o', kind: 'chat', phase: '执行中', pid: 9, pending }
    const [yes, no] = ['conflict', 'limit'].includes(pending.kind) ? ['继续', '停止'] : ['仅批准这一次', '拒绝']
    for (const [failure, off] of [['', false], ['调度失联 · 只读', true], ['数据库写入失败', true]]) {
      const html = render(ui.AgentPending, { m: model({ op }, { failure }) })
      for (const x of [yes, no]) assert.equal(/ disabled/.test(button(html, x)[1]), off, pending.kind + ' ' + x + ' ' + failure)
    }
  }
  const op = { id: 'o', kind: 'chat', phase: '执行中', pid: 9 }
  const stop = (more) => button(render(ui.ChatTab, { m: model({ op }, { locked: true, ...more }), data: data(), error: '', mentioned: 0, configure() {} }), '停止')[1]
  assert.doesNotMatch(stop({}), / disabled/)
  assert.doesNotMatch(stop({ failure: '数据库写入失败' }), / disabled/)
  assert.match(stop({ failure: '调度失联 · 只读', lost: true }), / disabled/)
  const retry = (more) => button(render(ui.ChatTab, { m: model({}, more), data: { ...data([{ id: 'u', kind: 'user', at: 1, text: '你好' }]), chat: { task: 't1', earlier: 0, retry: true, items: [] } }, error: '', mentioned: 0, configure() {} }), '重试这一轮')[1]
  assert.doesNotMatch(retry({}), / disabled/)
  assert.match(retry({ failure: '调度失联 · 只读', lost: true }), / disabled/)
  const single = (more) => render(ui.RunActions, { m: model({ mode: 'task', op }, more) })
  assert.ok(button(single({ failure: '数据库写入失败' }), '请求停止'))
  assert.equal(single({ failure: '调度失联 · 只读', lost: true }), '')
})

test('侧栏按会话显示下一轮待发，保留审批、执行和失联标识', (t) => {
  const previous = globalThis.window
  globalThis.window = { workbench: {} }
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  const op = { id: 'o', kind: 'chat', phase: '执行中', pid: 10 }
  const normal = model({ title: '普通', nextCount: 2, op: { ...op, pending: { id: 'p', kind: 'patch', at: 1 } } }).t
  const role = model({ id: 'role', title: '岗位', chat: { agent: { id: 'dev', title: '开发' } }, nextCount: 1, op }).t
  const tasks = [normal, role, model({ id: 'zero', title: '空队列', nextCount: 0 }).t, model({ id: 'old', title: '旧会话' }).t]
  const sidebar = (chosen, failure = '') => render(ui.Sidebar, { page: '', tasks, agents: [], chosen, state: '执行中', lost: !!failure, failure })
  for (const chosen of [normal, role]) {
    const html = sidebar(chosen)
    assert.ok(button(html, '普通 待发 2 等你批准'))
    assert.ok(button(html, '岗位 待发 1 执行中'))
    assert.ok(button(html, '空队列'))
    assert.ok(button(html, '旧会话'))
  }
  assert.ok(button(sidebar(role, '调度失联'), '普通 待发 2 失联'))
})

test('重启或停止后，留在记录里的旧请求不再提示批准，只有新请求可处理', () => {
  const pending = { id: 'p', kind: 'patch', at: 1, files: [{ path: 'a', action: 'create', bytes: 1, diff: '+a' }] }
  const page = (m) => render(ui.ChatTab, { m, data: data(), error: '', mentioned: 0, configure() {} })
  for (const phase of ['重启待核实', '失联 · 只读', '状态未知 · 停止未确认', '正在停止', '等待进程组退出']) {
    const op = { id: '原操作', kind: 'chat', phase, pid: 9, pending }
    const m = model({ state: phase, op }, { locked: true })
    assert.equal(render(ui.AgentPending, { m }), '', phase)
    assert.notEqual(ui.mark(m.t).text, '等你批准', phase)
    const html = page(m)
    assert.doesNotMatch(html, /批准这一次|等待你批准|拒绝/)
    if (/待核实|失联|未知/.test(phase)) assert.ok(button(html, '核实进程与磁盘'), phase)
  }
  const op = { id: '新操作', kind: 'chat', phase: '执行中', pid: 10, pending: { ...pending, id: '新请求' } }
  const m = model({ state: op.phase, op }, { locked: true })
  assert.equal(ui.mark(m.t).text, '等你批准')
  assert.ok(button(page(m), '仅批准这一次'))
  assert.ok(button(page(m), '拒绝'))
  assert.doesNotMatch(page({ ...m, history: true }), /批准这一次|拒绝/)
  assert.notEqual(ui.mark(m.t, '历史只读').text, '等你批准')
})

test('协作主进程已结束时不再提示停止，重启后能看见保存的退出回执', () => {
  const op = { id: 'o', kind: 'chat', pid: 9, teamExit: { version: 2, hash: 'hash-2' } }
  for (const phase of ['等待进程组退出', '重启待核实']) {
    const html = render(ui.RunActions, { m: model({ op: { ...op, phase } }, { locked: true }) })
    assert.ok(button(html, '核实进程与磁盘'))
    assert.equal(button(html, '请求停止'), undefined)
    if (phase === '重启待核实') assert.match(html, /退出回执已保存/)
  }
  const interrupted = { id: 'o', kind: 'chat', pid: 9, phase: '状态未知 · 待核实', observation: { leader: false, child: false, group: false } }
  const html = render(ui.RunActions, { m: model({ op: interrupted }, { locked: true }) })
  assert.ok(button(html, '核实进程与磁盘'))
  assert.equal(button(html, '请求停止'), undefined)
  assert.doesNotMatch(html, /重启|回执已保存/)
})

test('多层差异的行数与正文分类一致，空行、文件头和末尾换行不改变增删数', () => {
  const lines = ['diff --git a/a b/a', '--- a/a', '+++ b/a', '@@ -1,2 +1,3 @@', '+++新增', '---删除', '', ' 上下文',
    'diff --git a/b b/b', 'index 0000..0001', '+++ b/b', '@@ -0,0 +1 @@', '+😀', '']
  for (const tail of ['', '\n']) {
    const text = lines.join('\n') + tail
    const n = lines.length - (tail ? 0 : 1)
    assert.equal(ui.lineCount(text), '+2 −1')
    assert.equal(ui.diffLines(text).length, n)
    assert.deepEqual([...ui.openFirst([['a', text], ['b', ''], ['c', '+x']], n)], ['a', 'b'])
    assert.deepEqual([...ui.openFirst([['a', text], ['b', '']], n - 1)], [])
  }
  assert.equal(ui.lineCount(''), '')
  assert.equal(ui.lineCount('+a\r\n-b\r\n'), '+1 −1')
})

test('差异默认展开：累计不超过 400 行，结尾有没有换行结果一样', () => {
  const body = (n, tail) => Array.from({ length: n }, () => '+x').join('\n') + tail
  for (const tail of ['', '\n']) {
    for (const [n, open] of [[399, true], [400, true], [401, false]]) assert.equal(ui.openFirst([['a', body(n, tail)]]).has('a'), open, n + JSON.stringify(tail))
    for (const [n, open] of [[199, true], [200, true], [201, false]]) assert.deepEqual([...ui.openFirst([['a', body(200, tail)], ['b', body(n, tail)]])], open ? ['a', 'b'] : ['a'])
  }
  assert.equal(ui.diffLines('+a\n\n').length, 2, '正文末尾的空行仍算一行')
  assert.deepEqual(ui.diffLines(''), [])
  const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- 原来是 SQL 注释\n+++ 新的\n'
  assert.deepEqual(ui.diffLines(diff).map(([, k]) => k), ['meta', 'meta', 'meta', 'hunk', 'del', 'add'])
  assert.equal(ui.lineCount(diff), '+1 −1')
  const files = [{ layer: '未暂存', file: 'x', text: body(400, '\n') }]
  assert.match(render(ui.ChangesPane, { m: model({ versions: [version(1, { diff: files })] }) }), /<details open/)
})

test('内容相同的两个版本：后来那次复核不算到前一个头上；当前版本仍按内容判断', () => {
  const review = { id: 'r', version: 3, hash: 'same', model: '复核模型', host: 'h', status: 'done', findings: [{ id: 'F1', file: 'a', line: 1, severity: 'minor', title: '问题标题', detail: '' }], at: 1, sent: 1, files: [] }
  const versions = [version(1, { hash: 'same' }), version(2), version(3, { hash: 'same' })]
  const see = (n, history, list = versions) => {
    const m = model({ versions: list, reviews: [review], conditions: [{ id: 'C1', text: '条件' }] }, { n, history, locked: history })
    const pages = [ui.Overview, ui.ReviewsPane, ui.ChangesPane, ui.RepoAcceptance].map((C) => plainText(render(C, { m, data: data() })))
    return [ui.paneList(m).find(([k]) => k === 'reviews')[2], pages]
  }
  const [none, first] = see(1, true)
  assert.equal(none, undefined)
  for (const x of first) assert.ok(!x.includes('复核模型') && !x.includes('问题标题') && !x.includes('已有 1 次复核'), x)
  const [one, own] = see(3, true)
  assert.equal(one, 1)
  assert.ok(own[0].includes('复核模型') && own[1].includes('问题标题') && own[2].includes('已有 1 次复核') && own[3].includes('问题标题'))
  // 当前是第 4 版，内容又改回来：之前那次复核仍然有效。
  const [again, now] = see(4, false, [...versions, version(4, { hash: 'same' })])
  assert.equal(again, 1)
  assert.ok(now[2].includes('已有 1 次复核') && now[3].includes('问题标题') && !now[0].includes('其他版本'))
})

test('最后一个模型服务已删除但旧密钥待清理时，重开设置仍有重试入口', () => {
  const page = (pendingDelete, error = '') => {
    const d = data()
    d.settings.pendingDelete = pendingDelete
    return render(ui.SettingsPage, { data: d, initialTab: 'profiles', send: assert.fail, close: assert.fail, error })
  }
  for (const count of [1, 2]) {
    const html = page(count, '上次删除未成功')
    assert.ok(plainText(html).includes('有 ' + count + ' 个已解除绑定的旧密钥'))
    assert.match(plainText(html), /上次刷新时.*后台.*重试.*确认当前状态/)
    assert.match(html, /role="alert">上次删除未成功/)
    assert.ok(button(html, '重试删除旧密钥'))
    assert.ok(button(html, '新增'))
    assert.equal(button(html, '保存服务'), undefined)
  }
  for (const count of [0, undefined]) {
    const html = page(count)
    assert.ok(button(html, '保存服务'))
    assert.equal(button(html, '重试删除旧密钥'), undefined)
  }
})

test('解绑后的旧密钥读不到：设置里告警，列出条目名，能重新读取', () => {
  const page = (lockedDelete) => {
    const d = data()
    Object.assign(d.settings, { pendingDelete: 1, lockedDelete })
    return render(ui.SettingsPage, { data: d, initialTab: 'profiles', send: assert.fail, close: assert.fail })
  }
  const html = page(['p-0a1b2c3d-k-4e5f6a7b'])
  assert.match(plainText(html), /已停止向模型服务和本机 CLI 发送.*1 个已解除绑定.*local\.quhor\.corvix\.p-0a1b2c3d-k-4e5f6a7b/)
  assert.ok(button(html, '重新读取密钥'))
  for (const none of [[], undefined]) assert.equal(button(page(none), '重新读取密钥'), undefined)
})

test('只有连着三条以上的设置变更才合成一行；提醒、报错和旧记录单独显示，内容一条不少', () => {
  const note = (id, tone) => ({ id, kind: 'note', at: 1, text: '提示' + id, tone, setup: true })
  const user = { id: 'u', kind: 'user', at: 1, text: '你好' }
  const ids = (list, keep) => ui.foldNotes(list, keep).map((g) => g.map((x) => x.id).join(''))
  assert.deepEqual(ids([note('a'), note('b'), note('c'), user, note('d'), note('e')]), ['abc', 'u', 'd', 'e'])
  assert.deepEqual(ids([note('a'), note('b'), note('x', 'error'), note('c'), note('d'), note('e')]), ['a', 'b', 'x', 'cde'])
  assert.deepEqual(ids([note('a'), note('b'), note('c'), note('d')], (x) => x.id === 'd'), ['abc', 'd'])
  assert.deepEqual(ids([]), [])
  // 没有标记的（工作树范围、自动拒绝、旧记录）一律单独显示。
  const plain = (id) => ({ id, kind: 'note', at: 1, text: '提醒' + id })
  assert.deepEqual(ids([plain('p'), plain('q'), plain('r')]), ['p', 'q', 'r'])
  assert.deepEqual(ids([plain('p'), note('a'), note('b'), note('c'), plain('q')]), ['p', 'abc', 'q'])
  const text = plainText(render(ui.ChatTab, { m: model(), data: data([note('a'), note('b'), note('c'), user]), error: '', mentioned: 0, configure() {} }))
  assert.match(text, /提示c，另有 2 条变更/)
  for (const x of ['提示a', '提示b', '你好']) assert.ok(text.includes(x), x)
})

test('同名模型服务显示主机和端口，四个入口仍按服务编号选择，工具限制不变', () => {
  const service = (id, host, name = '演示站') => ({
    id, name, host, baseUrl: 'https://' + host + '/private-route', model: 'demo', keySet: true, check: { ok: true, tools: false },
  })
  const profiles = [service('one', 'old.example'), service('two', 'new.example:8080'), service('three', 'new.example:8090'), service('four', 'other.example', '单独服务')]
  const value = { kind: 'api', profile: 'two', model: 'demo' }
  const settings = { ...data().settings, profiles, executor: value }
  for (const usage of ['chat', 'agent', 'executor', 'reviewer']) {
    const groups = ui.choices(settings, usage)
    assert.equal(groups[0].label, 'Codex')
    assert.deepEqual(groups.slice(-4).map((g) => g.label), ['演示站 · old.example', '演示站 · new.example:8080', '演示站 · new.example:8090', '单独服务'])
    const option = groups.find((g) => g.id === 'two').choices[0]
    assert.deepEqual(option.value, value)
    assert.equal(option.reason, usage === 'reviewer' ? '' : '不支持工具调用')
    const html = render(ui.ModelPicker, { settings: { ...settings, profiles: [...profiles].reverse() }, usage, label: '模型', value })
    assert.match(html, /title="演示站 · new.example:8080 · demo"/)
    assert.doesNotMatch(html, /private-route|old\.example|8090/)
  }
  assert.equal(ui.serviceExecutorLabel({ settings }), '内置智能体 · 演示站 · new.example:8080 · demo')
})

test('同名同主机的服务按设置列表位置区分，选项、设置和删除按钮可以核对', () => {
  const base = { name: '同名', host: 'same.example', model: 'demo', keySet: true }
  const profiles = ['one', 'two', 'three'].map((id) => ({ ...base, id, baseUrl: 'https://same.example/' + id }))
  profiles[0].model = ''
  const settings = { ...data().settings, profiles, executor: { kind: 'api', profile: 'two', model: 'demo' } }
  const groups = ui.choices(settings, 'chat')
  assert.deepEqual(groups.slice(-2).map((g) => g.label), ['同名 · same.example · 第 2 项', '同名 · same.example · 第 3 项'])
  const page = (initialTab) => render(ui.ServiceSettings, { data: { settings }, initialTab, error: '' })
  assert.match(page('profiles'), /<strong>同名 · same.example · 第 2 项<\/strong>/)
  assert.match(page('profiles'), /aria-label="删除 同名 · same.example · 第 3 项"/)
  assert.match(page('roles'), /模型服务 · 同名 · same.example · 第 2 项 · demo/)
})

test('差异不重复显示文件头，但新增、删除、改名、改权限要看得到', () => {
  const show = (t) => ui.shown(ui.diffLines(t)).map(([line]) => line)
  assert.deepEqual(show('diff --git a/x b/x\nindex 1..2 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- 正文\n+++ 正文\n'), ['@@ -1 +1 @@', '--- 正文', '+++ 正文'])
  assert.deepEqual(show('diff --git a/x b/y\nsimilarity index 90%\nrename from x\nrename to y\n'), ['similarity index 90%', 'rename from x', 'rename to y'])
  assert.deepEqual(show('diff --git a/x b/x\nold mode 100644\nnew mode 100755\n'), ['old mode 100644', 'new mode 100755'])
  assert.deepEqual(show('diff --git a/x b/x\ndeleted file mode 100644\nindex 1..0\n--- a/x\n+++ /dev/null\n@@ -1 +0,0 @@\n-旧\n'), ['deleted file mode 100644', '@@ -1 +0,0 @@', '-旧'])
})

test('Skills 页面：内容只当文字显示；坏的说明原因且不能启用；没打开项目时没有“这个项目”', () => {
  const skill = (name, more = {}) => ({ id: name, name, description: '用途', origin: 'mine', enabled: true, warnings: [], files: [{ path: 'SKILL.md', bytes: 10 }], hash: 'h', place: '~/.agents/skills/' + name, ...more })
  const list = [skill('good', { description: '<img src=x onerror=alert(1)>' }), skill('bad', { enabled: false, error: '缺少用途说明' }), skill('moved', { origin: 'project', enabled: false, changed: true })]
  const page = (more = {}, library = {}) => render(ui.SkillsPage, { library: { list, project: 'demo', error: '', ready: true, reload: async () => {}, ...library }, task: 't1', blocked: false, chosen: 'good', choose() {}, use() {}, menu: null, ...more })
  const html = page()
  assert.ok(!html.includes('<img'), '技能里的标签不能变成页面内容')
  const toggle = (h, name) => new RegExp('<button[^>]*aria-label="启用 ' + name + '"[^>]*>').exec(h)[0]
  assert.match(toggle(html, 'good'), /aria-checked="true"/)
  assert.match(toggle(html, 'bad'), /disabled/)
  assert.match(plainText(html), /缺少用途说明/)
  assert.match(plainText(html), /内容变了/)
  assert.match(plainText(html), /这个项目 1/)
  const paused = plainText(page({ chosen: 'own' }, { list: [skill('own', { enabled: false, unsaved: true })] }))
  assert.match(paused, /暂时停用/)
  assert.match(paused, /请检查磁盘空间，存上后会自动恢复/)
  assert.doesNotMatch(plainText(page({}, { project: '', list: [list[0]] })), /这个项目/)
  // 失联时都不能点。
  assert.match(toggle(page({ blocked: true }), 'good'), /disabled/)
  assert.match(button(page({ blocked: true }), '新建技能')[1], /disabled/)
  assert.match(plainText(page({}, { list: [], ready: true })), /把常用的做法写成技能/)
})

test('调度失联后释放常规协作和工作流的派发预览，恢复后仍以当前投影为准', () => {
  const flow = { title: '验收流程', version: 1, approvals: [], resets: [], nodes: [
    { id: 'qa', title: '验证', kind: 'step', roles: ['qa'], needs: [] },
    { id: 'ok', title: '核对', kind: 'approval', roles: [], needs: ['qa'] },
  ] }
  for (const workflow of [undefined, flow]) {
    const team = { at: 1, limit: 1, people: [{ id: 'q', role: 'qa', title: '测试员' }], flow: workflow }
    const tasks = [model({ team }).t]
    const preview = { id: 'p', kind: 'check', round: 1, packets: [{ node: 'qa', role: 'qa', text: '本轮核对材料', bytes: 18 }] }
    const teams = [{ id: 't1', status: '待开始', stage: 'check', round: 1, turns: [], rows: [], preview }]
    const page = blocked => render(ui.TaskCenter, { data: { tasks, teams }, chosen: 't1', blocked, notice: blocked ? '调度失联' : '', send: assert.fail })
    const online = page(false)
    assert.match(online, /<dialog[^>]*核对.*派发/)
    assert.match(online, /本轮核对材料/)
    const offline = page(true)
    assert.match(offline, /调度失联.*核实派发结果/)
    assert.match(offline, /tc-detail/)
    assert.doesNotMatch(offline, /<dialog|本轮核对材料/)
    assert.equal(page(false), online)
    if (workflow) {
      teams[0] = { ...teams[0], preview: undefined, next: [{ node: 'qa', role: 'qa' }] }
      const field = blocked => page(blocked).match(/<textarea[^>]*aria-label="本批补充"[^>]*>/)?.[0]
      assert.doesNotMatch(field(false), /maxlength|readonly/i)
      assert.match(field(true), /readonly/i)
    }
  }
})

test('准备只能勾选启用的原 API 岗位，过期未知项可单独归档，建议不会产生验收入口', () => {
  const qa = { id: 'test', version: 'v1', role: 'qa', title: '订单测试', access: 'read' }
  const people = [{ id: 'dev', role: 'dev', title: '客户端开发', access: 'write' }, qa]
  const team = { at: 1, limit: 1, people }
  const teams = [{ id: 't1', status: '待开始', turns: [], round: 1, stage: 'dev' }]
  const item = { role: 'qa', title: qa.title, consumed: 1, ended: 2, status: 'unknown' }
  const page = (change, archived) => {
    const agents = [{ ...qa, rev: 2, enabled: true, executor: { kind: 'api' }, ...change }]
    const preparations = [{ id: 'old', round: 1, expired: true, items: [{ ...item, archived }] },
      { id: 'new', round: 1, items: [{ ...item, status: 'ready', summary: '核对空备注' }] }]
    const tasks = [model({ team, preparations }).t]
    return render(ui.TaskCenter, { data: { tasks, teams, agents }, chosen: 't1', send: assert.fail })
  }
  const checkbox = (html) => html.match(/<input[^>]+type="checkbox"[^>]*>/)[0]
  const active = page()
  assert.doesNotMatch(checkbox(active), /disabled|checked/)
  for (const change of [{ enabled: false }, { executor: { kind: 'cli' } }, { version: 'v2' }])
    assert.match(checkbox(page(change)), /disabled/)
  assert.match(plainText(active), /仅供参考 · 未执行.*核对空备注.*已过期.*账单待核实/)
  assert.ok(button(active, '核实并归档 · 待核实用例'))
  assert.doesNotMatch(active, /确认验收/)
  const archived = page({}, 3)
  assert.match(archived, /已人工核实并归档/)
  assert.doesNotMatch(archived, /核实并归档 · 待核实用例|账单待核实/)
})

test('任务中心收到缺失 ID、未关联主任务或缺失子记录的摘要时，不显示错误审批且其余任务可用', () => {
  const team = { at: 1, limit: 1, people: [{ role: 'dev', id: 'd', title: '开发', access: 'read' }] }
  const good = { id: 't1', round: 1, status: '待开始', stage: 'dev', turns: [] }
  const incomplete = [
    { ...good, id: undefined }, { ...good, id: 'removed' }, { ...good, id: 'ordinary' },
    { ...good, id: 'bad', turns: [{ id: 'old', task: 'missing' }] },
    { ...good, id: 'bad', turns: [null] },
  ].map((row) => ({ ...row, preview: { id: 'wrong', packets: [] } }))
  const tasks = [model({ team, title: '可用订单任务' }).t, model({ id: 'ordinary' }).t, model({ id: 'bad', team }).t]
  for (const teams of [incomplete, [...incomplete, good]]) {
    const html = render(ui.TaskCenter, { data: { tasks, teams }, chosen: 'bad', send: assert.fail })
    assert.match(html, /部分协作任务信息不完整/)
    assert.equal(button(html, '确认派发'), undefined)
    assert.doesNotMatch(html, /<dialog|核对派发/)
    if (teams.includes(good)) assert.match(html, /可用订单任务/)
  }
})

test('协作重开后旧审批改为核实，其他岗位仍在等待的请求不受影响', () => {
  const team = { at: 1, limit: 1, people: [{ role: 'dev', id: 'd', title: '开发岗' }, { role: 'qa', id: 'q', title: '检查岗' }] }
  const tasks = [model({ team, op: { id: 'old' } }).t, model({ id: 'part', parentTeam: 't1', op: { id: 'live' } }).t]
  const view = { id: 't1', round: 1, status: '待审批', label: '等待操作审批' }
  const live = { id: 'live', task: 'part', role: 'qa', active: true, pending: true, phase: '执行中', at: 2 }
  for (const phase of ['重启待核实', '状态未知 · 停止未确认', '失联 · 只读']) {
    const old = { id: 'old', task: 't1', role: 'dev', active: true, pending: true, phase, at: 1 }
    for (const turns of [[old], [old, live], [live, old]]) {
      const data = { tasks, teams: [{ ...view, turns }] }
      const original = structuredClone(data)
      const queue = ui.taskQueue(data)
      const both = turns.length === 2
      assert.equal(queue.items.get('t1').label, both ? '待批准' : '待核实')
      assert.equal(queue.teams[0].label, both ? '等待操作审批' : '执行结果待核实')
      const html = render(ui.TaskCenter, { data, queue, chosen: 't1', send: assert.fail })
      assert.ok(button(html, '开发岗 · 核实执行结果'))
      assert.equal(button(html, '开发岗 · 查看审批请求'), undefined)
      assert.equal(!!button(html, '检查岗 · 查看审批请求'), both)
      assert.deepEqual(data, original)
    }
  }
})

test('停止后重启留下进程观察记录时，任务中心恢复核实入口，普通停止不提前催办', () => {
  const team = { at: 1, limit: 1, people: [{ role: 'dev', id: 'd', title: '开发岗' }] }
  const turn = { id: 'o', task: 't1', role: 'dev', active: true, pending: false, phase: '正在停止', at: 1 }
  const view = { id: 't1', round: 1, status: '执行中', label: '开发进行中', turns: [turn] }
  for (const observation of [undefined, { leader: false, group: false }, { leader: true, group: true }]) {
    const op = { id: 'o', kind: 'chat', phase: turn.phase, stopping: true, observation }
    const tasks = [model({ team, op }).t]
    const data = { tasks, teams: [view] }
    const queue = ui.taskQueue(data)
    const html = render(ui.TaskCenter, { data, queue, chosen: 't1', send: assert.fail })
    assert.equal(queue.items.get('t1')?.label, observation ? '待核实' : undefined)
    assert.equal(queue.teams[0].status, observation ? '待审批' : '执行中')
    assert.equal(!!button(html, '开发岗 · 核实执行结果'), !!observation)
    assert.equal(queue.teams[0].label, observation ? '执行结果待核实' : '开发进行中')
    assert.equal(turn.phase, '正在停止')
    assert.equal(view.status, '执行中')
  }
})

test('在途重启与工具审批在工作流图和操作栏保持一致，不提示重复派发', () => {
  const flow = { title: '测试计划', version: 1, approvals: [], resets: [], nodes: [
    { id: 'n1', title: '核对结果', kind: 'step', roles: ['qa'], needs: [] },
    { id: 'n2', title: '人工确认', kind: 'approval', roles: [], needs: ['n1'] },
  ] }
  const team = { people: [{ id: 'q', role: 'qa', title: '测试员' }], limit: 1, at: 1, flow }
  const tasks = [model({ team }).t, model({ id: 'part', parentTeam: 't1', op: { id: 'op' } }).t]
  for (const [pending, phase] of [[false, '重启待核实'], [true, '执行中'], [true, '重启待核实']]) {
    const turn = { role: 'qa', id: 'op', node: 'n1', task: 'part', round: 1, at: 1, active: true, pending, phase }
    const rows = [{ id: 'n1', status: 'running' }, { id: 'n2', status: 'blocked' }]
    const teams = [{ id: 't1', status: '待审批', turns: [turn], rows, round: 1 }]
    const html = render(ui.TaskCenter, { data: { tasks, teams }, chosen: 't1', send: assert.fail })
    assert.ok(button(html, phase === '执行中' ? '测试员 · 处理审批' : '测试员 · 核实执行结果'))
    assert.match(html, phase === '执行中' ? /data-state="待审批"/ : /data-state="待核实"/)
    assert.doesNotMatch(html, /预览派发|确认通过|退回返工/)
    for (const fault of [{ turns: [null] }, { gate: 'other' }, { next: [{ node: 'n1', role: 'dev' }] },
      { preview: { packets: [{ node: 'missing', role: 'qa' }] } }]) {
      const broken = [{ ...teams[0], ...fault }]
      const fallback = render(ui.TaskCenter, { data: { tasks, teams: broken }, chosen: 't1', send: assert.fail })
      assert.match(fallback, /部分协作任务信息不完整/)
      assert.doesNotMatch(fallback, /核对工作流派发|核实执行结果/)
    }
    for (const incomplete of [{ ...team, people: [] }, { ...team, flow: { ...flow, nodes: flow.nodes.slice(1) } }]) {
      const broken = [{ ...tasks[0], team: incomplete }, tasks[1]]
      const fallback = render(ui.TaskCenter, { data: { tasks: broken, teams }, chosen: 't1', send: assert.fail })
      assert.match(fallback, /部分协作任务信息不完整/)
      assert.doesNotMatch(fallback, /预览派发|核实执行结果/)
    }
  }
})

test('工作流只绑定用到的岗位，保留独立空间和已配 CLI，不要求输入模型凭据', () => {
  const agent = { id: 'qa1', name: '测试岗', enabled: true, directory: '', plain: true, executor: { kind: 'cli', tool: 'codex' } }
  const draft = { name: '预检', version: 1, nodes: [
    { id: 'qa', kind: 'step', roles: ['qa'], needs: [], title: '检查' },
    { id: 'ok', kind: 'approval', roles: [], needs: ['qa'], title: '确认' },
  ] }
  const html = render(ui.WorkflowSetup, { list: [agent], draft, create: assert.fail })
  assert.equal(html.match(/<select/g).length, 2)
  assert.match(html, /selected=""[^>]*>测试岗/)
  assert.match(plainText(html), /Codex CLI/)
  assert.doesNotMatch(plainText(html), /API Key|Base URL|还需选择/)
  const empty = render(ui.WorkflowSetup, { list: [], draft, create: assert.fail })
  assert.match(plainText(empty), /还需选择测试/)
  assert.match(button(empty, '创建工作流任务')[1], /disabled/)
})

test('离线模板不依赖真实岗位或调度连接，存储不可用时仍可预览，禁止覆盖', () => {
  const page = render(ui.TaskCenter, { data: { tasks: [], teams: [], agents: [] }, blocked: true, send: assert.fail })
  assert.doesNotMatch(button(page, '流程模板')[1], /disabled/)
  const html = render(ui.WorkflowEditor, { close: assert.fail })
  const text = plainText(html)
  assert.match(text, /无法读取本地模板/)
  assert.match(text, /常规研发.*缺陷修复/)
  assert.match(text, /并行分工.*人工确认/)
  assert.match(text, /依赖校验通过.*4 个阶段.*5 个节点/)
  assert.match(button(html, '保存副本')[1], /disabled/)
  assert.doesNotMatch(button(html, '预览计划')[1], /disabled/)
  assert.doesNotMatch(text, /确认派发|开始执行|同意授权|运行流程/)
})

// 在同一次服务端渲染中依次触发控件回调，保留 TaskCenter 的本地状态。
function center(...steps) {
  const backend = { id: 'backend', role: 'dev', title: 'Java 后端', access: 'write' }
  const qa = { id: 'qa', role: 'qa', title: '支付测试', access: 'read' }
  const people = [
    [{ id: 'app', role: 'dev', title: '客户端开发', access: 'write' }],
    [backend, qa],
    [{ id: 'web', role: 'dev', title: '前端开发', access: 'write' }],
  ]
  const tasks = ['旧任务', '订单API 导出', '订单api 修复'].map((title, i) =>
    model({ id: 't' + i, title, team: { at: i + 1, limit: 1, people: people[i] } }).t)
  const teams = tasks.map(({ id }, i) => ({ id, status: i === 1 ? '执行中' : '待开始', turns: [], round: 1, stage: 'dev' }))
  teams[0].status = '待审批'
  teams[0].preview = { id: 'preview-0', kind: 'dev', round: 1, packets: [{ role: 'dev', text: '旧任务派发正文', bytes: 21 }] }
  tasks.push(model({ id: 'child', parentTeam: 't1', operations: [{ id: 'op' }] }).t)
  teams[1].turns.push({ id: 'op', task: 'child', role: 'dev', kind: 'ask', round: 1, at: 1, version: 1, text: '核实库存', summary: '库存充足' })
  const data = { tasks, teams, agents: [{ id: 'ops', enabled: true, name: '运维专家' }] }
  let chosen = 't0'
  function find(node, match, path) {
    if (Array.isArray(node)) {
      for (const child of node) {
        const found = find(child, match, path)
        if (found) return found
      }
    } else if (node?.props) {
      path?.push(node.props)
      const found = match(node.props) ? node.props : find(node.props.children, match, path)
      if (!found) path?.pop()
      return found
    }
  }
  function Scenario() {
    const tree = ui.TaskCenter({ data, chosen, choose(id) { chosen = id }, send: assert.fail })
    const step = steps.shift()
    if (step) step((match, path) => find(tree, match, path))
    return tree
  }
  const html = render(Scenario)
  assert.equal(steps.length, 0)
  return html
}
const isTaskSearch = (p) => p['aria-label'] === '搜索任务标题或岗位名称'
const searchTasks = (value) => (get) => get(isTaskSearch).onChange({ target: { value } })
const statusTab = (name) => (get) => get((p) => 'aria-pressed' in p && p.children[0] === name).onClick()

test('待我处理与状态筛选、关键词和任务跳转共用同一份有效记录', () => {
  const inbox = statusTab('待我处理')
  assert.match(plainText(center(inbox)), /待我处理 2/)
  const one = center(inbox, searchTasks('导出'))
  assert.match(plainText(one), /待我处理 0/)
  assert.doesNotMatch(one, /核对派发|旧任务派发正文/)
  const two = center(inbox, searchTasks('修复'))
  assert.match(plainText(two), /待我处理 1/)
  assert.match(two, /<h2>订单api 修复<\/h2>/)
  const team = { at: 1, people: [{ id: 'test', role: 'dev', title: '开发' }] }
  const tasks = [model({ team }).t]
  const teams = [{ id: 't1', stage: 'reply', status: '待审批', turns: [] },
    { id: 'missing', stage: 'dev', status: '待开始', turns: [] }]
  const queue = ui.taskQueue({ tasks, teams })
  assert.equal(queue.incomplete, true)
  assert.deepEqual([...queue.items.keys()], ['t1'])
  assert.equal(queue.items.get('t1').label, '待答复')
})

function quickCreation(stage) {
  const previous = globalThis.window
  let reply, phase = 0, chosen = 'old'
  const requests = []
  const data = { serial: 1, tasks: [], teams: [], agents: [{ id: 'a', enabled: true }] }
  globalThis.window = { workbench: { subscribe(cb) { reply = cb; return () => { reply = undefined } } } }
  function find(node, test) {
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = find(child, test)
        if (hit) return hit
      }
    } else if (node?.props) return test(node.props) ? node.props : find(node.props.children, test)
  }
  function Scenario() {
    const tree = ui.TaskCenter({ data, chosen, choose(id) { chosen = id }, send(type, req) { requests.push({ type, ...req }) } })
    if (phase === 0) {
      phase++
      find(tree, (p) => p.children?.includes?.('一句话新建')).onClick()
    } else if (phase === 1) {
      phase++
      const { create } = find(tree, (p) => typeof p.create === 'function')
      create({ goal: '新增备注' })
      create({ goal: '新增备注' })
      assert.equal(requests.length, 1)
      reply({ id: 'other', data: { ...data, serial: 2 } })
      assert.equal(requests.length, 1)
      if (stage === 'outage') reply({ data: { ...data, serial: 3, outage: '数据库只读' } })
      if (stage === 'lost') reply({ lost: true })
      const created = { serial: stage === 'stale' ? 2 : 4, epoch: 7, selected: 'new', tasks: [{ id: 'new', team: { flow: {} } }],
        teams: [{ id: 'new', rev: 'pinned', next: [{ node: 'n1' }] }] }
      reply?.({ id: requests[0].id, data: stage === 'unrelated' ? { ...data, serial: 4 } : created })
      if (stage !== 'success') return tree
      assert.equal(chosen, 'new')
      assert.deepEqual(requests.map((r) => r.action), ['create', 'prepare'])
      assert.equal(requests[1].teamId, 'new')
      assert.equal(requests[1].teamRev, 'pinned')
      assert.equal(requests[1].epoch, 7)
      reply({ id: requests[1].id, error: '工作树已变化' })
    }
    return tree
  }
  try {
    const html = render(Scenario)
    assert.equal(reply, undefined)
    return { html, chosen, actions: requests.map((r) => r.action) }
  } finally { globalThis.window = previous }
}

test('快速新建双击只创建一次，使用新任务回执预览，预览失败不重建或派发', () => {
  const { actions } = quickCreation('success')
  assert.deepEqual(actions, ['create', 'prepare'])
})

test('新建时失联、只读、过期或没有新任务的回执不收走输入，不请求派发预览', () => {
  for (const stage of ['outage', 'lost', 'stale', 'unrelated']) {
    const { html, chosen, actions } = quickCreation(stage)
    assert.deepEqual(actions, ['create'], stage)
    assert.equal(chosen, 'old')
    assert.match(plainText(html), /核实创建结果/)
    assert.match(html, /<textarea[^>]*readonly/i)
    assert.match(button(html, '创建并预览')[1], /disabled/)
    assert.doesNotMatch(button(html, '取消')[1], /disabled/)
  }
})

test('多个可写仓库下先提示选择开发岗位，不预选另一个项目或误报仓库冲突', () => {
  const list = ['客户端开发', '服务端开发', '测试岗', '架构岗'].map((name, i) => ({
    id: 'role-' + i, name, directory: i === 1 ? '/two' : '/one', access: i < 2 ? 'write' : 'read',
    executor: { kind: 'api', model: 'demo' }, enabled: true,
  }))
  let initial = true
  function Scenario() {
    const tree = ui.WorkflowSetup({ list, create: assert.fail })
    if (initial) {
      initial = false
      const label = tree.props.children.find((c) => c?.type === 'label')
      label.props.children[1].props.onChange({ target: { value: '新增订单备注' } })
    }
    return tree
  }
  const html = render(Scenario)
  assert.match(html, /请选择开发岗位|请先选择开发岗位/)
  assert.doesNotMatch(html, /请选择同一仓库|独立对话空间/)
  assert.match(button(html, '创建并预览')[1], /disabled/)
})

test('复验时全选只改变新增文件，保留已主动排除的差异', () => {
  const files = ['old', 'new-a', 'new-b'].map((file) => ({ file, layer: file === 'old' ? '已提交' : '新文件' }))
  for (const [selected, expected] of [[[], [1, 2]], [[0, 1], [0, 1, 2]], [[1, 2], []]]) {
    let result
    function Scenario() {
      const tree = ui.ReviewFiles({ files, tracked: 1, selected, change: (v) => { result = v } })
      tree.props.children[1].props.onClick()
      return tree
    }
    render(Scenario)
    assert.deepEqual(result, expected)
  }
})

test('任务搜索：排除待审批任务后切换详情或显示空结果，不保留派发控件', () => {
  const pending = center()
  assert.match(pending, /<h2>旧任务<\/h2>/)
  assert.match(plainText(pending), /待审批 1/)
  assert.doesNotMatch(button(pending, '确认派发')[1], /disabled/)
  const switched = center(searchTasks('导出'))
  assert.match(switched, /<h2>订单API 导出<\/h2>/)
  const empty = center(searchTasks('不存在'))
  assert.match(empty, /未找到匹配的任务/)
  for (const html of [switched, empty]) {
    assert.match(plainText(html), /待审批 0/)
    assert.doesNotMatch(html, /旧任务|核对派发|确认派发|<dialog/)
  }
})

test('任务搜索：中文输入法回车确认候选词不会审批或派发', () => {
  // 服务端渲染没有 DOM 事件传播，沿搜索框路径调用捕获和冒泡回调。任何 send 都会使测试失败。
  function searchEvents(get, target) {
    const path = []
    assert.ok(get(isTaskSearch, path))
    return (name, fields) => {
      const event = { target, nativeEvent: fields, ...fields, preventDefault() {}, stopPropagation() { this.stopped = true } }
      for (const p of path) if (!event.stopped) p[name + 'Capture']?.(event)
      for (const p of path.toReversed()) if (!event.stopped) p[name]?.(event)
    }
  }
  const compose = (target) => center(
    (get) => {
      const dispatch = searchEvents(get, target)
      dispatch('onCompositionStart', { data: '' })
      dispatch('onCompositionUpdate', { data: target.value })
      dispatch('onChange', { isComposing: true })
    },
    (get) => {
      const dispatch = searchEvents(get, target)
      dispatch('onKeyDown', { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true })
      dispatch('onCompositionEnd', { data: target.value })
      dispatch('onKeyUp', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false })
    },
  )
  assert.ok(button(compose({ value: '旧' }), '确认派发'))
  const html = compose({ value: '订单' })
  assert.match(html, /<h2>订单api 修复<\/h2>/)
  assert.doesNotMatch(html, /旧任务|核对派发|确认派发/)
})

test('任务标题搜索：中文、大小写、首尾空白、状态计数和详情同步切换', () => {
  const search = searchTasks('  订单Api　')
  const html = center(search, statusTab('执行中'))
  assert.match(plainText(html), /全部 2 待开始 1 执行中 1 待审批 0 已完成 0 失败 0/)
  assert.match(html, /<h2>订单API 导出<\/h2>/)
  assert.doesNotMatch(html, /旧任务|订单api 修复/)
  assert.match(center(search, (get) => get((p) => p['aria-label'] === '清空搜索').onClick()), /<h2>旧任务<\/h2>/)
  assert.match(plainText(center(searchTasks('　 '))), /全部 3/)
})

test('任务搜索：无命中时隐藏操作，能恢复全部，新建成功清除两种筛选', () => {
  const miss = searchTasks('目标')
  const html = center(miss)
  assert.match(html, /未找到匹配的任务，请检查任务标题或岗位名称/)
  assert.doesNotMatch(html, /旧任务|订单|打开工作区|终止任务|预览开发任务|核对派发/)
  const running = statusTab('执行中')
  assert.match(center(running, searchTasks('旧任务')), /没有匹配的“执行中”协作任务/)
  assert.match(center(running, miss, (get) => get((p) => p.children === '查看全部').onClick()), /<h2>旧任务<\/h2>/)
  const created = center(running, miss, (get) => get((p) => p['aria-label'] === '新建协作').onClick(),
    (get) => get((p) => p.created).created({ selected: 't2' }))
  assert.match(created, /<h2>订单api 修复<\/h2>/)
})

test('任务搜索：每个关键词可分别命中同一任务的标题和已分配岗位', () => {
  for (const query of ['支付测试', '订单 导出', '订单 java', '后端 支付', '  测试　订单  JAVA  ']) {
    const html = center(searchTasks(query))
    assert.match(plainText(html), /全部 1 待开始 0 执行中 1/, query)
    assert.match(html, /<h2>订单API 导出<\/h2>/, query)
    assert.doesNotMatch(html, /旧任务|订单api 修复/, query)
  }
})

test('任务搜索：排除跨任务组合、未分配岗位、对话、路径和回复', () => {
  for (const query of ['订单 不存在', '前端 支付', '运维专家', '核实库存', '/repo/demo', '库存充足']) {
    const html = center(searchTasks(query))
    assert.match(html, /未找到匹配的任务，请检查任务标题或岗位名称/, query)
    assert.doesNotMatch(html, /<h2>|终止任务|核对派发/, query)
  }
})

test('浅色工作台保留独立 Skills，收件箱、首页和资料库不将残缺的协作投影当成交付', () => {
  assert.deepEqual(ui.sections.map(([key]) => key), ['home', 'sessions', 'teams', 'library', 'workspace', 'agents', 'skills', 'templates', 'canvas'])
  const tasks = [model({ team: { people: [], at: 1 }, title: '残缺交付' }).t]
  const queue = ui.taskQueue({ tasks, teams: [{ id: 't1', turns: [{ task: 'missing' }] }] })
  assert.equal(queue.incomplete, true)
  assert.equal(queue.items.size, 0)
  const home = plainText(render(ui.Assistant, { queue, value: '', blocked: false }))
  const inbox = plainText(render(ui.InboxPanel, { queue, blocked: true }))
  const records = plainText(render(ui.DeliveryLibrary, { queue, tasks }))
  assert.match(home, /今天想一起做什么/)
  assert.match(inbox, /部分协作记录不完整/)
  assert.match(records, /还没有项目记录/)
  assert.doesNotMatch(home + inbox + records, /残缺交付/)
})

test('浅色用量工具不把缺失的回执计成零，不展示命令、提示词和服务地址', () => {
  const base = { consumed: 1, ended: 2, kind: 'chat', prompt: '隐藏的输入', url: 'https://internal.invalid', lastMessage: '隐藏的输出' }
  const tasks = [model({ operations: [
    { ...base, id: 'a', usage: { model: 'demo', input: 15, output: 6, usd: 0, priced: 'billed' } },
    { ...base, id: 'b' },
  ] }).t]
  const page = plainText(render(ui.UsagePanel, { tasks }))
  assert.match(page, /输入 未知 输出 未知/)
  assert.match(page, /扣费 \$0，另有 1 轮未知/)
  assert.match(page, /金额未知/)
  assert.doesNotMatch(page, /隐藏的输入|隐藏的输出|internal\.invalid/)
})

test('浅色交付摘要只显示本轮未跳过的岗位结果，不复用旧轮通过结论', () => {
  const rows = [{ id: 'first', task: 't1', role: 'qa', round: 1, verdict: '通过', summary: '旧验收通过' },
    { id: 'second', task: 't1', role: 'qa', round: 2, skipped: true, summary: '未派发检查' }]
  const people = [{ id: 'test', title: '测试岗', role: 'qa' }]
  const tasks = [model({ team: { people, at: 1 }, operations: rows.map(({ id }) => ({ id, ended: 2 })) }).t]
  const queue = ui.taskQueue({ tasks, teams: [{ id: 't1', round: 2, turns: rows, status: '待开始' }] })
  const page = plainText(render(ui.Assistant, { queue, value: '', blocked: false }))
  assert.match(page, /测试岗 等待安排/)
  assert.doesNotMatch(page, /旧验收通过|未派发检查/)
})

test('只读资料和协作摘要隔离咨询、跳过、原始提示词及过期轮次', () => {
  const turns = [
    { id: 'check', kind: 'check', summary: '正式复验', verdict: '通过' },
    { id: 'ask', kind: 'ask', summary: '私下咨询', verdict: '咨询' },
    { id: 'skip', kind: 'check', skipped: true, summary: '未派发结果' },
    { id: 'missing', kind: 'check', round: 1, text: '不可回显的原文', phase: '超时' },
  ].map(v => ({ role: 'qa', task: 't1', round: 2, ...v }))
  const team = { people: [{ role: 'qa', id: 'qa', title: '测试' }], at: 1 }
  const tasks = [model({ team, operations: turns.map(({ id }) => ({ id })) }).t]
  const queue = ui.taskQueue({ tasks, teams: [{ id: 't1', round: 2, turns, status: '执行中' }] })
  const library = render(ui.DeliveryLibrary, { queue, tasks, blocked: true })
  const home = plainText(render(ui.Assistant, { queue, value: '' }))
  assert.match(home, /正式复验/)
  assert.match(library, /正式复验/)
  assert.doesNotMatch(home + library, /私下咨询|未派发结果|不可回显的原文/)
  assert.match(button(library, '打开原任务')[1], /disabled/)
  assert.match(library, /<button[^>]*ac-history[^>]*disabled/)
})

test('收件箱单独展示返工到限和验收后漂移，活动人员区分待批与待核实', () => {
  const team = { people: [{ role: 'dev', id: 'd', title: '开发' }], at: 1 }
  for (const closed of [undefined, { accepted: true, at: 2 }, { accepted: false, at: 2 }]) {
    const tasks = [model({ team: { ...team, closed } }).t]
    const queue = ui.taskQueue({ tasks, teams: [{ id: 't1', status: '失败', turns: [], label: '需检查' }] })
    const text = plainText(render(ui.InboxPanel, { queue }))
    assert.match(text, /失败/)
    assert.doesNotMatch(text, /进行中|最近完成/)
  }
  for (const [phase, pending, expected] of [['等待批准',true,'待批准'],['停止后待核实',false,'待核实']]) {
    const tasks = [model({ team, op: { id: 'op' } }).t]
    const turn = { id: 'op', task: 't1', role: 'dev', active: true, pending, phase, round: 1 }
    const queue = ui.taskQueue({ tasks, teams: [{ id: 't1', turns: [turn], round: 1 }] })
    const home = plainText(render(ui.Assistant, { queue, value: '' }))
    assert.match(home, new RegExp(expected))
    assert.doesNotMatch(home, /进行中/)
  }
})

test('在途、未知提前准备和独立复核都进入工作台用量，不计未发送的预览', () => {
  const tasks = [model({
    op: { id: 'live', phase: '重启待核实', consumed: 1, kind: 'chat' },
    preparations: [{ id: 'p', items: [{ role: 'qa', status: 'unknown', consumed: 2 }] }],
    reviews: [{ id: 'r', at: 3, ended: 4, status: 'done', usage: { input: 3, output: 2, usd: 0.5, priced: 'billed' } }],
    preview: { id: 'pending', kind: '未确认请求', usage: { usd: 100 } },
  }).t]
  const text = plainText(render(ui.UsagePanel, { tasks }))
  assert.match(text, /重启待核实/)
  assert.match(text, /提前准备/)
  assert.match(text, /独立复核/)
  assert.match(text, /扣费 \$0\.50/)
  assert.doesNotMatch(text, /未确认请求|还没有用量记录/)
})

test('任务中心只在普通复验再次派发时提示接收方和计费，独立咨询预览不冒充重试', () => {
  const people = ['dev', 'qa', 'arch'].map(role => ({ role, id: role, title: role, access: 'read' }))
  const team = { at: 1, limit: 1, people }
  const turns = [
    { id: 'pass', kind: 'check', role: 'arch', task: 'arch', round: 2, phase: '正常退出', verdict: '通过' },
    { id: 'fail', kind: 'check', role: 'qa', task: 'qa', round: 2, phase: '超时' },
  ]
  const tasks = [model({ team }).t, ...turns.map(x => model({ id: x.task, operations: [{ id: x.id, ended: 3 }] }).t)]
  const page = update => {
    const teams = [{ id: 't1', status: '待审批', label: '复验缺少结论', stage: 'check', roles: ['qa'], round: 2, turns, ...update }]
    return render(ui.TaskCenter, { data: { ...data(), tasks, teams }, chosen: 't1', send: assert.fail })
  }
  const first = page({ turns: [], label: '交付待复验' })
  assert.ok(button(first, '预览复验材料'))
  assert.doesNotMatch(first, /再次计费/)
  const retry = page({})
  assert.match(plainText(retry), /待核实 第 2 轮/)
  assert.match(plainText(retry), /本次复验仅发给测试。.*核对.*账单.*再次计费/)
  assert.doesNotMatch(button(retry, '预览复验重试')[1], /disabled/)
  const question = page({ turns: [{ ...turns[1], phase: '正常退出', verdict: '提问' }] })
  assert.match(plainText(question), /测试.*待答复.*再次计费/)
  assert.match(plainText(question), /待答复 第 2 轮/)
  assert.equal(plainText(question).match(/等待你答复/g)?.length, 2)
  assert.doesNotMatch(question, /复验缺少结论/)
  assert.match(button(question, '预览复验答复')[1], /disabled/)
  assert.match(question, /填写给复验岗位的答复/)
  const modal = kind => plainText(page({ preview: { kind, round: 2, packets: [{ role: 'qa', text: '补充核对', access: 'read', bytes: 12 }] } })
    .match(/<dialog[\s\S]*?<\/dialog>/)[0])
  assert.match(modal('check'), /再次计费/)
  assert.doesNotMatch(modal('ask'), /再次计费|复验重试/)
  const skipped = page({ turns: [{ ...turns[1], skipped: true }], label: '交付待复验' })
  assert.match(plainText(skipped), /未派发.*预览内容/)
  assert.doesNotMatch(skipped, /发出的内容|tokens|金额未知|再次计费/)
})

test('新版工作台：普通复验的待答复与待核实在首页、收件箱和任务中心一致', () => {
  const people = ['dev','qa','arch'].map(role => ({ id: role, role, title: role, access: 'read' }))
  const team = { people, limit: 2, at: 1 }
  const tasks = [model({ team, operations: ['qa','arch','ask'].map(id => ({ id, ended: 4 })) }).t]
  const turn = { id: 'qa', kind: 'check', task: 't1', role: 'qa', round: 1, phase: '正常退出', verdict: '提问' }
  for (const question of [true, false]) {
    const turns = [
      { ...turn, role: 'arch', id: 'arch', verdict: '通过' },
      question ? turn : { ...turn, phase: '执行超时', verdict: undefined },
      { ...turn, id: 'ask', kind: 'ask', summary: '别把咨询当成正式复验' },
    ]
    const teams = [{ id: 't1', turns, status: '待审批', stage: 'check', roles: ['qa'], round: 1, label: '复验缺少结论' }]
    const queue = ui.taskQueue({ tasks, teams })
    const home = plainText(render(ui.Assistant, { queue, value: '' }))
    const inbox = plainText(render(ui.InboxPanel, { queue }))
    const center = plainText(render(ui.TaskCenter, { data: { ...data(), tasks, teams }, queue, chosen: 't1', send: assert.fail }))
    for (const page of [home, inbox, center]) assert.match(page, question ? /待答复/ : /待核实/)
    for (const page of [inbox, center]) {
      assert.match(page, question ? /等待你答复/ : /复验缺少结论/)
      if (question) assert.doesNotMatch(page, /复验缺少结论/)
    }
    assert.doesNotMatch(home + inbox, /别把咨询当成正式复验/)
    assert.match(center, /本次复验仅发给测试。.*再次计费/)
  }
})

test('协作会话按原派发记录展示简报，正式结论只能来自同一操作，普通消息不被识别为派发', () => {
  const agent = { id: 'architect', title: '技术架构师' }
  const hash = 'a'.repeat(64)
  const task = model({ id: 'parent', title: '订单导出', goal: '请验证原有列顺序', conditions: [{ id: 'C1', text: '空值仍可导出' }],
    team: { at: 1, people: [{ ...agent, role: 'arch' }] } }).t
  const text = '订单导出\n\n需求\n请验证原有列顺序\n\n验收条件\nC1 空值仍可导出\n\n第 1 轮 · v1.2 · ' + hash + '\n\n内部派发正文'
  const op = { id: 'op2', kind: 'chat', phase: '正常退出', consumed: 3, ended: 4 }
  const turn = { ...op, role: 'arch', kind: 'check', task: 'child', round: 1, version: 2, hash, text, verdict: '通过', summary: '检查完成。\n[通过]' }
  const messages = [{ id: 'q', at: 1, kind: 'user', text }, { id: 'r', op: op.id, at: 3, kind: 'assistant', text: turn.summary }]
  const show = (changes = {}, linked = true) => {
    const m = model({ id: 'child', chat: { agent }, operations: [op], parentTeam: linked ? task.id : undefined })
    return render(ui.ChatTab, { m, data: { ...data(), chat: { task: m.t.id, items: messages }, tasks: [task,m.t] },
      collaboration: linked ? { task, view: { id: task.id, turns: [{ ...turn, ...changes }] } } : undefined, error: '', mentioned: 0 })
  }
  const page = show()
  assert.match(page, /class="dispatch-brief"/)
  assert.match(page, /<details[^>]*>[\s\S]+?内部派发正文[\s\S]+?<\/details>/)
  assert.doesNotMatch(page.replace(/<details[\s\S]*?<\/details>/g, ''), /内部派发正文|a{64}|\[通过\]/)
  assert.match(page, /class="turn-verdict good"/)
  messages[0].skills = ['导出检查', '接口兼容']
  const withSkills = show()
  assert.match(withSkills, /class="dispatch-brief"/)
  assert.match(plainText(withSkills), /导出检查 接口兼容/)
  assert.doesNotMatch(withSkills, /class="bubble mine"/)
  assert.match(show({}, false), /class="bubble mine"/)
  delete messages[0].skills
  for (const changes of [{ skipped: true }, { active: true }, { kind: 'ask' }, { id: 'another' }, { task: 'other' }, { phase: '非零退出' }, { summary: '不同的回复' }]) {
    assert.doesNotMatch(show(changes), /class="turn-verdict good"/)
  }
  assert.doesNotMatch(show({}, false), /class="dispatch-brief"|class="turn-verdict/)
  assert.match(show({}, false), /内部派发正文/)
})

test('带系统提示或超长节选的正式复核，只在本次最后一条完整模型回复上显示结论', () => {
  const task = model({ id: 'parent', team: { people: [], at: 1 } }).t
  const op = { id: 'arch', kind: 'chat', ended: 3, phase: '正常退出' }
  const m = model({ id: 'review', parentTeam: task.id, operations: [op] })
  const show = (len, trailing, mismatch = false) => {
    const text = '核'.repeat(len - 5) + '\n[通过]'
    const summary = len > 4000 ? text.slice(0, 3960) + '\n（节选，完整回复见对话）' : text
    const turn = { task: m.t.id, id: op.id, kind: 'check', role: 'arch', phase: '正常退出', verdict: '通过', summary: mismatch ? '不同内容' + summary : summary }
    const answer = { kind: 'assistant', id: 'answer', at: 1, op: op.id, text }
    const items = [{ ...answer, id: 'first', text: '早先片段' }, answer, { id: 'tail', kind: trailing, at: 3, op: op.id, text: '附加记录' }]
    return render(ui.ChatTab, { m, data: { ...data(), chat: { task: m.t.id, items } }, collaboration: { task, view: { id: task.id, turns: [turn] } } })
  }
  for (const [len, tail] of [[4000,'note'], [4001,'note'], [8192,'step']]) {
    const page = show(len, tail)
    assert.equal((page.match(/turn-verdict good/g) ?? []).length, 1)
    assert.doesNotMatch(plainText(page), /\[通过\]/)
    assert.equal((page.match(/class="usage"/g) ?? []).length, 1)
  }
  assert.doesNotMatch(show(5000, 'note', true), /turn-verdict good/)
  for (const kind of ['assistant','tool','user']) assert.doesNotMatch(show(200, kind), /turn-verdict good/)
})

test('协作正文相同时按操作编号优先、无编号按顺序配对，跳过的批准只占位并标注未派发', () => {
  const task = model({ id: 'parent', team: { people: [], at: 1 } }).t
  const text = '完全相同的派发内容'
  const turns = [1,2].map(round => ({ task: task.id, text, id: 'op' + round, kind: 'dev', role: 'dev', round, version: round, phase: '正常退出' }))
  const show = (ops, rounds, earlier = 0) => {
    const items = ops.map((op,i) => ({ op, id: 'user-' + i, text, kind: 'user', at: i }))
    return render(ui.ChatTab, { m: model(task), data: { ...data(), chat: { task: task.id, items, earlier } }, collaboration: { task, view: { id: task.id, turns: rounds } } })
  }
  const count = html => (html.match(/class="dispatch-brief"/g) ?? []).length
  const skipped = [{ ...turns[0], skipped: true }, turns[1]]
  const page = show([undefined,undefined], skipped)
  assert.equal(count(page), 1)
  assert.match(plainText(page), /未派发.*第 2 轮/)
  assert.match(plainText(show(['op2','op1'], turns)), /第 2 轮.*第 1 轮/)
  assert.equal(count(show(['op1','op1'], turns)), 1)
  assert.equal(count(show([undefined,'op2'], turns)), 2)
  assert.equal(count(show(['other'], turns)), 0)
  assert.equal(count(show(['op1'], [{ ...turns[0], text: '内容不匹配' }])), 0)
  assert.match(plainText(show([undefined], skipped, 10)), /第 2 轮/)
  const workflow = show(['op1'], [{ ...turns[0], kind: 'check', node: 'research', role: 'analyst' }])
  assert.match(plainText(workflow), /只读步骤/)
  assert.doesNotMatch(plainText(workflow), /只读复验/)
})

test('收件箱一个协作只计一次，优先定位活动审批，迟到回执不能沿用其他岗位或旧版本', () => {
  const people = [{ role: 'qa', id: 'a', title: '回归测试' }, { role: 'arch', id: 'b', title: '架构复核' }]
  const tasks = [
    model({ id: 'parent', team: { at: 12, people } }).t,
    model({ id: 'other', team: { at: 48, people } }).t,
    model({ id: 'test', parentTeam: 'parent', op: { id: 'one', phase: '执行中', generation: 3, pending: { id: 'p' } } }).t,
    model({ id: 'design', parentTeam: 'parent', op: { id: 'two', phase: '重启待核实' } }).t,
  ]
  const view = { id: 'parent', rev: 'r1', round: 2, status: '待审批', turns: [
    { id: 'two', role: 'arch', active: true, round: 2, task: 'design', phase: '重启待核实' },
    { id: 'one', role: 'qa', active: true, pending: true, round: 2, task: 'test', phase: '执行中' },
  ] }
  const teams = [{ id: 'other', rev: 'r2', round: 1, stage: 'accept', turns: [], status: '待审批' }, view]
  const data = { tasks, teams, selected: 'test' }
  const queue = ui.taskQueue(data)
  assert.equal(queue.items.size, 2)
  assert.deepEqual(queue.pending.map(t => t.id), ['parent','other'])
  const target = ui.inboxTarget(queue, view.id)
  assert.deepEqual(target.people, ['回归测试'])
  assert.equal(target.task, 'test')
  assert.equal(target.direct, true)
  assert.equal(ui.matchesInbox(data, target), true)
  for (const changed of [{ selected: 'design' }, { history: 2 }, { outage: '失联' }, { teams: [] },
    { teams: [{ ...view, round: 3 }] }, { teams: [{ ...view, rev: 'later' }] },
    { tasks: tasks.map(t => t.id === 'parent' ? { ...t, versions: [version(7)] } : t) },
    { tasks: tasks.map(t => t.op?.pending ? { ...t, op: { ...t.op, masked: 'p' } } : t) },
    { tasks: tasks.map(t => t.op?.pending ? { ...t, op: { ...t.op, phase: '正在停止' } } : t) },
    { tasks: tasks.map(t => t.op?.pending ? { ...t, op: { ...t.op, pending: { id: 'replaced' } } } : t) }]) {
    assert.equal(ui.matchesInbox({ ...data, ...changed }, target), false)
  }
  const unknown = ui.inboxTarget(ui.taskQueue({ tasks, teams: [{ ...view, turns: [view.turns[0]] }] }), 'parent')
  assert.equal(unknown.task, 'design')
  const acceptance = ui.inboxTarget(queue, 'other')
  assert.equal(acceptance.task, 'other')
  assert.equal(acceptance.direct, false)
  assert.equal(ui.inboxTarget(queue, 'missing'), undefined)
  const html = render(ui.InboxPanel, { queue, blocked: true })
  assert.ok(html.includes('回归测试') && html.includes('v1.2'))
  assert.match(html, /<section>.*?<button disabled=""/)
})

test('账单核实独立于后台历史版本，恢复已发送结果时保留提示且不能套用到另一份需求', () => {
  const agent = { id: 'test', rev: 2, name: '测试岗', enabled: true, executor: { kind: 'api' } }
  const previous = { scope: 'submitted', goal: '检查导出', mode: 'suggest', agentId: agent.id, agentRev: 1 }
  const setup = (advice, off = false) => render(ui.WorkflowSetup, {
    list: [], off, initialGoal: '新任务', create: assert.fail,
    assistance: { data: { history: 1, agents: [agent], advice }, send: assert.fail, previous },
  })
  const unknown = { status: 'unknown', id: 'record', error: '请核实账单' }
  assert.doesNotMatch(button(setup(unknown), '已核实上次请求，不重发')[1], /disabled/)
  assert.match(button(setup(unknown, true), '已核实上次请求，不重发')[1], /disabled/)
  const old = { scope: previous.scope, mode: 'suggest', status: 'ready', summary: '检查首行' }
  const html = setup(old)
  assert.match(plainText(html), /仅供核对.*检查首行.*金额未知/)
  assert.equal(button(html, '添加到验收条件'), undefined)
  for (const status of ['expired', 'failed']) assert.match(plainText(setup({ ...old, status, error: '已变化' })), /已变化/)
  assert.doesNotMatch(plainText(setup({ ...old, scope: 'different' })), /检查首行/)
  assert.equal(button(setup({ ...old, status: 'preview' }), '确认发送一次'), undefined)
})

test('@ 菜单识别中英文输入，邮箱不弹出，重名、越权、CLI 和停用不可误选', () => {
  assert.deepEqual(ui.mentionAt('请帮忙，＠测试', 7), { from: 4, to: 7, query: '测试' })
  assert.equal(ui.mentionAt('a@example.com',13), null)
  assert.equal(ui.mentionAt('hi @qa result', 6).query, 'qa')
  const role = { id:'a', name:'QA', enabled:true, executor:{kind:'api'} }
  const rows = ui.mentionChoices([role, {...role, id:'b', name:'qa'}, {...role, name:'停用', enabled:false},
    {...role,name:'别的仓库',directory:'/two'}, {...role,name:'终端',executor:{kind:'cli'}}, {...role,name:'同项目',directory:'/one'}],'/one')
  assert.deepEqual(rows.map(r => r.reason), ['重名，请先改名','重名，请先改名','已停用','无此项目权限','CLI 请用协作计划',''])
})

test('岗位占用按当前操作判断，失联、重启、停止观察均不能显示空闲或等待批准', () => {
  for (const [phase, expected] of [['已批准','排队中'],['已登记派发','排队中'],['执行中','执行中'],
    ['等待进程组退出','等待进程退出'],['重启待核实','待核实'],['失联 · 只读','待核实'],['新状态','待核实']]) {
    assert.equal(ui.operationState({phase},true,false),expected)
  }
  const op = { phase:'执行中', pending:{id:'pending'} }
  assert.equal(ui.operationState(op,true,false),'等批准')
  assert.equal(ui.operationState(op,true,true),'待核实')
  assert.equal(ui.operationState({...op,stopping:true,observation:{leader:true}},true,false),'待核实')
  assert.equal(ui.operationState({phase:'正常退出'},false,false),'已结束')
  const t=model({ chat:{ agent:{id:'qa',title:'测试'} }, op:{id:'now',...op}, operations:[{id:'old',kind:'chat',phase:'正常退出'}] }).t
  const activity=ui.memberActivity([t],false).get('qa')
  assert.deepEqual(activity.map(x=>x.id),['now'])
  assert.equal(activity[0].path,'/work/t1')
  assert.equal(ui.memberActivity([t],true).get('qa')[0].state,'待核实')
})

test('咨询卡片仅展示每岗最后一次尝试，待核实不补问，伪造通过标记不产生验收结论', () => {
  const m = model()
  const old = { id:'first', agentId:'qa', status:'failed', title:'测试', error:'上次出错' }
  const ok = { ...old, id:'second',status:'ready', error:undefined, summary:'[通过]' }
  const lost = { id:'unsure', agentId:'architecture', status:'unknown', title:'架构', error:'未收到完整回复' }
  const batch = { id:'ask', text:'检查订单', version:2, hash:version(2).hash, items:[old,ok,lost] }
  const page = b => render(ui.ConsultResult,{m,batch:b})
  const html = page(batch)
  assert.match(plainText(html), /已答复 1\/2.*仅供参考|仅供参考.*已答复 1\/2/)
  assert.doesNotMatch(html,/上次出错|只补问|turn-verdict/)
  assert.ok(button(html,'核实请求'))
  assert.equal(ui.consultationState({status:'sending'},true),'待核实')
  assert.equal(ui.consultationState({status:'unknown'},false),'待核实')
  const checked = { ...batch,items:[ok,{...lost,checked:123}] }
  assert.ok(button(page(checked),'只补问架构'))
  assert.doesNotMatch(page({...checked,version:1}),/只补问/)
})

test('旧批次晚于新批次补问，成员详情仍优先显示最新尝试和未知占用', () => {
  const old = { agentId:'qa',title:'测试',id:'first',at:1,status:'failed' }
  const running = {...old,id:'retry',at:4,status:'sending'}
  const t=model({ consults:[{items:[old,running]},{items:[{...old,id:'other',at:3,status:'ready'}]}] }).t
  const rows = ui.memberActivity([t],false).get('qa')
  assert.equal(rows.length,1)
  assert.equal(rows[0].id,'retry')
  assert.equal(rows[0].state,'咨询中')
  assert.equal(ui.memberActivity([t],true).get('qa')[0].state,'待核实')
})

test('收件人显示 @ 名称，失联时不可改选，粘贴不同大小写的岗位名不能误发给对话模型', () => {
  const id = 'consult-guard'
  const member = { id:'qa', rev:1, name:'QA', enabled:true, executor:{kind:'api'} }
  const page = (failure = '') => render(ui.ChatTab, { m:model({id},{failure}), data:{...data(),agents:[member]}, error:'' })
  try {
    for (const text of ['@qa 请核对','＠Qa 检查空值','麻烦 @QA 看看']) {
      ui.chatDrafts.set(id,{text})
      assert.match(page(), /disabled="" aria-label="发送"/)
    }
    ui.chatDrafts.set(id,{text:'核对订单'})
    ui.recipients.set(id,[member])
    assert.ok(button(page(),'@QA'))
    const blocked = page('调度失联')
    for (const label of ['替换QA','移除QA']) assert.match(blocked, new RegExp('disabled="" aria-label="' + label + '"'))
  } finally {
    ui.chatDrafts.delete(id)
    ui.recipients.delete(id)
  }
})

test('时钟回拨后在途及未核实咨询仍优先，已核实与拒绝项保留明细且不污染已知用量', () => {
  const ok = { id:'ok', title:'测试', agentId:'qa', status:'ready', at:60, ended:70, usage:{ input:123, output:45, requests:1 } }
  const fail = { id:'refused', title:'测试', agentId:'qa', status:'failed', at:5, ended:6 }
  const lost = { id:'lost', title:'测试', agentId:'qa', status:'unknown', at:9 }
  const task = row => model({ consults:[{items:[ok]},{items:[fail,row]}] }).t
  const panel = row => plainText(render(ui.UsagePanel,{tasks:[task(row)]}))
  for (const item of [lost, {...lost,status:'sending'}]) {
    const row = ui.memberActivity([task(item)],false).get('qa')[0]
    assert.equal(row.id,'lost')
    assert.ok(row.live || row.check)
    assert.match(panel(item),/另有 1 项在途或待核实/)
  }
  const checked = panel({...lost,checked:12})
  assert.match(checked,/输入 123.*输出 45/)
  assert.match(checked,/2 项咨询被拒绝或已核实/)
  assert.doesNotMatch(checked,/项在途或待核实/)
})

test('交付核对仅采用当轮同版本的正式结果，开发记录按交付版本关联，旧版和单独咨询不参与', () => {
  const t=model().t
  const delivery={version:2,hash:'hash-2'}
  const turn={id:'review',kind:'check',round:2,role:'qa',verdict:'通过',...delivery}
  const turns=[{id:'dev',round:2,role:'dev',kind:'dev',version:1,hash:'hash-1',delivered:delivery},
    {...turn,round:1,id:'old'},turn,{...turn,id:'ask',kind:'ask'}, {...turn,id:'stale',version:1},
    {...turn,id:'drift',hash:'other'},{...turn,id:'skip',skipped:true}]
  assert.deepEqual(ui.deliveryOf(t,{round:2,turns}).turns.map(x=>x.id),['dev','review'])
  assert.deepEqual(ui.deliveryOf(t,{round:3,turns}).turns,[])
  const groups=ui.fragments('diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n@@ -5,2 +5,3 @@\n+c')
  assert.equal(groups.length,2)
  assert.match(groups[1].body,/\+c/)
  assert.equal(ui.fragments('@@ -1 +1 @@\n@@ -2 +2 @@','新文件').length,1)
  assert.equal(ui.reworkText(2,3,[{label:'C1',text:'列顺序'},{label:'导出文件',text:'修复引号'}],'加测试'),
    '第 2 轮 · v1.3 返工意见\n1. C1 · 列顺序\n2. 导出文件 · 修复引号\n3. 加测试')
})

test('下一轮待发与实际在途互不替代，不能在运行中、历史或失联状态批准下一条', () => {
  const t={nextMessages:[{id:'x',text:'草稿'}],queueRev:1}
  const page=(task,extra={})=>render(ui.NextTurns,{m:model({...t,...task},extra),data:data()})
  assert.match(plainText(page({})),/仅保存在本机.*不会自动发送/)
  assert.doesNotMatch(button(page({}),'预览第一条')[1],/disabled/)
  for(const p of [page({reviews:[{status:'sending'}]}),page({op:{id:'op'}}),page({},{failure:'失联'}),page({chat:{unsent:{id:'id',text:'插话'}}})])
    assert.match(button(p,'预览第一条')[1],/disabled/)
  assert.equal(page({},{history:true}),'')
})

test('首次配置只采用当前工具的检测结果，能识别未登录、失效和仅文本服务', () => {
  const cli = { kind: 'cli', tool: 'codex', cliId: 'codex' }
  const secondary = { ...cli, cliId: 'codex-alt' }
  const api = { kind: 'api', profile: 'a', model: 'demo' }
  const p = { id: 'a', name: '同名', model: 'demo', keySet: true }
  const data = { tools: { status: 'missing' }, settings: {
    profiles: [p, { ...p, id: 'b', check: { ok: true, tools: true } }],
    cliCatalog: [{ id: 'codex', tool: 'codex', models: [] }, { id: 'codex-alt', tool: 'codex', models: [], path: '/opt/demo' }],
    clis: { 'codex-alt': { tool: 'codex', path: '/opt/demo', status: 'runnable' } },
  } }
  assert.match(ui.roleProblem(data, cli), /未找到/)
  assert.equal(ui.roleProblem(data, secondary), '')
  assert.equal(ui.roleOption(data, { kind: 'cli', tool: 'codex', path: '/opt/demo' }).value.cliId, 'codex-alt')
  data.tools.status = 'login-unknown'
  assert.match(ui.roleProblem(data, cli), /codex login/)
  assert.equal(ui.roleOption(data, { kind: 'api', profile: 'a' }).value.model, 'demo')
  assert.match(ui.roleProblem(data, api), /未检测/)
  p.check = { ok: false, stage: '鉴权' }
  assert.match(ui.roleProblem(data, api), /检测未通过/)
  p.check = { ok: true, tools: false }
  assert.match(ui.roleProblem(data, api), /不支持工具/)
  assert.equal(ui.roleProblem(data, { ...api, profile: 'b' }), '')
  assert.match(ui.roleProblem(data, { ...api, profile: 'gone' }), /移除/)
  p.check.tools = true
  assert.equal(ui.roleProblem(data, api), '')
  p.keySet = false
  assert.match(ui.roleProblem(data, api), /密钥/)
})
