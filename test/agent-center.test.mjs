// A11：真实调度器、独立任务库、临时 Git 仓库，Codex 和 API 只使用本机替身。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { harness, makeRepo, tempDir, until } from './helpers/harness.mjs'
import { openChat, say, items, call, idle } from './helpers/chat.mjs'
import { ask, put, md } from './helpers/skills.mjs'
import { waitPending, decideOn } from './helpers/agent.mjs'

const draft = { name: '架构师', description: '核对依赖', prompt: '先列出证据再作结论。', access: 'read', executor: { kind: 'cli', tool: 'codex', model: 'demo-codex' } }
const link = (a) => ({ agentId: a.id, agentRev: a.rev })
const save = (w, fields = {}, before, error) => w.command('agent-profile', { action: 'save', profile: { ...draft, ...fields }, ...(before ? link(before) : {}) }, error)
const start = (w, a, error, extra) => w.command('agent-start', { ...link(a), ...extra }, error)
const toggle = (w, a, error) => w.command('agent-profile', { action: 'toggle', ...link(a), enabled: !a.enabled }, error)
const grant = (w) => w.command('chat-grant', { bind: w.data.chatTarget.bind })
async function setup(t) {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await w.command('settings', { action: 'save-cli', cliId: 'codex', models: ['demo-codex'] })
  return { w, h }
}

test('创建、复制、停用、重启和编辑：身份独立、拒绝过期改动，历史只读', async (t) => {
  const { w, h } = await setup(t)
  assert.deepEqual(w.data.agents, [])
  await save(w)
  const a = w.data.agents[0]
  await save(w, { ...a, name: '架构师副本' })
  const copy = w.data.agents[1]
  assert.notEqual(a.id, copy.id)
  assert.equal(copy.prompt, a.prompt)
  await save(w, {}, null, /同名/)
  await start(w, a)
  await grant(w)
  await say(w, '记住青柠')
  const old = w.task()
  await toggle(w, a)
  await start(w, w.data.agents[0], /已停用/)
  await w.command('chat-send', { text: '继续' }, /已停用/)
  await toggle(w, a, /刚刚变更/)
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(next.data.agents[0].enabled, false)
  assert.equal(next.data.agents[1].enabled, true)
  assert.equal(next.task().id, old.id)
  await toggle(next, next.data.agents[0])
  await say(next, '暗号是什么')
  assert.match(items(next, 'assistant').at(-1).text, /青柠/)
  await save(next, { prompt: '只看性能' }, next.data.agents[0])
  await next.command('chat-send', { text: '旧对话' }, /配置已更新/)
  assert.equal(next.data.chatTarget.ok, false)
  await start(next, copy)
  assert.notEqual(next.task().repo.workspace, old.repo.workspace)
  assert.equal(next.data.chatTarget.granted, false)
  assert.deepEqual(items(next, 'user'), [])
})

test('Codex 独立模型、岗位指令、隔离工作树和只读上限不能由界面伪造覆盖', async (t) => {
  const { w, h } = await setup(t)
  const repo = makeRepo(t)
  await save(w, { directory: repo })
  await start(w, w.data.agents[0], undefined, { path: '/tmp', access: 'write', baseRef: '假的分支' })
  assert.equal(w.task().repo.source, repo)
  assert.notEqual(w.task().repo.workspace, repo)
  await w.command('chat-send', { text: '发送' }, /还没有同意/)
  await w.command('chat-access', { access: 'write' }, /只允许读取/)
  await w.command('chat-executor', { value: { kind: 'cli', tool: 'codex' } }, /智能体配置/)
  await grant(w)
  await say(w, '研究依赖')
  const rpc = (kind) => h.calls().find((c) => c.rpc === kind).params
  assert.match(rpc('thread/start').developerInstructions, /先列出证据/)
  assert.equal(rpc('thread/start').model, 'demo-codex')
  assert.equal(rpc('turn/start').sandboxPolicy.type, 'readOnly')
  assert.equal(rpc('thread/start').cwd, w.task().repo.workspace)
  assert.equal(w.data.settings.executor.model, undefined)
})

test('Codex 可写岗位仍先只读，用户打开写入后只改独立工作树', async (t) => {
  const { w } = await setup(t)
  const repo = makeRepo(t)
  await save(w, { access: 'write', directory: repo })
  await start(w, w.data.agents[0])
  assert.equal(w.task().chat.access, 'read')
  await grant(w)
  await w.command('chat-access', { access: 'write' })
  await say(w, '写 hello.txt 你好')
  assert.equal(fs.readFileSync(path.join(w.task().repo.workspace, 'hello.txt'), 'utf8'), '你好\n')
  assert.ok(!fs.existsSync(path.join(repo, 'hello.txt')))
})

test('目录身份、仓库脏状态、普通文件夹和空白输入校验', async (t) => {
  const { w } = await setup(t)
  const dir = tempDir(t, 'cx-agent-folder-')
  const folder = path.join(dir, 'notes')
  fs.mkdirSync(folder)
  await save(w, { prompt: '  ' }, null, /提示词/)
  await save(w, { access: 'write', directory: folder }, null, /Git/)
  await save(w, { directory: folder })
  const a = w.data.agents[0]
  fs.renameSync(folder, folder + '-old')
  fs.mkdirSync(folder)
  await start(w, a, /身份或类型/)
  const repo = makeRepo(t)
  await save(w, { directory: repo }, a)
  fs.writeFileSync(path.join(repo, 'unsaved'), '不准外发')
  await start(w, w.data.agents[0], /未提交/)
  await start(w, w.data.agents[0], undefined, { withoutChanges: true })
  assert.ok(!fs.existsSync(path.join(w.task().repo.workspace, 'unsaved')))
})

test('API 对话带岗位和限定技能，独立授权，伪造未绑定技能被拒，技能更新后不再发出', async (t) => {
  const { w, h, seen, profile, key } = await openChat(t, () => ({ content: '查完了' }))
  const executor = { kind: 'api', profile, model: 'chat-m' }
  await save(w, { executor, prompt: '绝不保存 ' + key }, null, /密钥/)
  await save(w, { executor: { ...executor, model: 'ghost' } }, null, /模型不存在/)
  const home = path.join(h.dir, '.agents', 'skills')
  const skillDir = put(home, 'quality', { 'SKILL.md': md('quality', { body: '只核对事务和锁' }) })
  put(home, 'hidden')
  const { list } = await ask(w, 'agent-list')
  const chosen = list.find((s) => s.name === 'quality')
  await save(w, { executor, skills: [{ ...chosen, hash: 'old' }] }, null, /内容已经变化/)
  await save(w, { executor, skills: [chosen] })
  await start(w, w.data.agents[0])
  assert.equal(w.data.chatTarget.granted, false)
  await grant(w)
  await w.command('chat-send', { text: '看', skills: [list.find((s) => s.name === 'hidden').id] }, /只能使用绑定/)
  await say(w, '第一轮')
  await say(w, '第二轮')
  assert.equal(seen[0].model, 'chat-m')
  assert.match(seen[0].messages[0].content, /先列出证据再作结论/)
  assert.match(seen[0].messages[1].content, /只核对事务和锁/)
  assert.equal(seen[1].messages.filter((m) => m.content.includes('只核对事务和锁')).length, 1)
  assert.ok(!JSON.stringify(seen).includes(key))
  await w.command('next-turn', { action:'add', queueRev:0, text:'待发的第三轮' })
  const item = w.task().nextMessages[0].id
  await w.command('next-turn', { action:'prepare', item, queueRev:1 })
  const preview = w.data.nextPreview.id
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), md('quality', { body: '变化后' }))
  await w.command('refresh')
  assert.equal(w.data.nextPreview, undefined)
  for (const action of ['approve','prepare']) {
    await w.command('next-turn', { action, item, queueRev:1, preview, confirm:true }, /技能已变化|失效/)
  }
  assert.equal(w.task().nextCount,1)
  await w.command('chat-send', { text: '第三轮' }, /技能已停用/)
  const count = w.data.tasks.length
  await start(w, w.data.agents[0], /技能已停用/)
  assert.equal(w.data.tasks.length, count)
  assert.equal(seen.length, 2)
})

test('API 可改文件但禁止命令：伪造命令也不能执行，运行中不能停用或换提示词', async (t) => {
  const { w, repo, profile, seen } = await openChat(t, (_, n) => n === 1 ? call('run_command', { cmd: 'touch', args: ['wrong'] }) : n === 2 ? call('propose_patch', { summary: '说明', files: [{ path: 'review.txt', action: 'create', content: 'ok' }] }) : { content: '完成' })
  await save(w, { executor: { kind: 'api', profile, model: 'chat-m' }, directory: repo, access: 'write' })
  const a = w.data.agents[0]
  await start(w, a)
  await grant(w)
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '改说明' })
  await waitPending(w, 'patch')
  assert.ok(!seen[0].tools.some((x) => x.function.name === 'run_command'))
  assert.match(seen[1].messages.at(-1).content, /岗位禁止运行命令/)
  await toggle(w, a, /正在执行/)
  await save(w, {}, a, /正在执行/)
  await decideOn(w, 'approve')
  await idle(w)
  assert.ok(!fs.existsSync(path.join(w.task().repo.workspace, 'wrong')))
  assert.equal(fs.readFileSync(path.join(w.task().repo.workspace, 'review.txt'), 'utf8'), 'ok')
  assert.ok(!fs.existsSync(path.join(repo, 'review.txt')))
})

test('后补密钥触发提示词清理与停用，旧会话不再可发', async (t) => {
  const { w, h } = await setup(t)
  const key = 'role-test-' + randomUUID()
  await save(w, { prompt: '旧资料 ' + key })
  await start(w, w.data.agents[0])
  await w.command('settings', { action: 'save-profile', profile: { model: 'm', baseUrl: 'https://test.invalid/v1' }, key })
  assert.equal(w.data.agents[0].enabled, false)
  assert.ok(!JSON.stringify(w.data).includes(key))
  assert.ok(!fs.readFileSync(path.join(h.root, 'state.db')).includes(key))
  assert.equal(w.data.chatTarget.ok, false)
})

test('CLI 中央配置按引用复用，拦截伪造路径和模型，改路径需重新授权', async (t) => {
  const { w, h } = await setup(t)
  const cli = { kind: 'cli', tool: 'codex', cliId: 'codex', model: 'demo-codex' }
  const local = (extra) => w.command('settings', { action: 'save-cli', cliId: 'codex', models: ['demo-codex'], ...extra })
  const bin = path.join(h.dir, 'codex')
  await local({ path: bin })
  await save(w, { executor: { ...cli, path: '/bogus' } })
  assert.deepEqual(w.data.agents[0].executor, cli)
  await save(w, { name: '错误模型', executor: { ...cli, model: 'not-selected' } }, null, /配置 Codex/)
  await start(w, w.data.agents[0])
  await grant(w)
  await say(w, '测试路径')
  assert.equal(w.task().operations.at(-1).tool.path, bin)
  assert.equal(w.task().operations.at(-1).tool.model, cli.model)
  await local({ path: '' })
  assert.equal(w.data.chatTarget.granted, false)
  await w.command('chat-send', { text: '不可自动发送' }, /还没有同意/)
  await grant(w)
  await say(w, '新路径使用新会话')
  assert.equal(h.calls().filter((c) => c.rpc === 'thread/start').length, 2)
  assert.equal(h.calls().filter((c) => c.rpc === 'thread/resume').length, 0)
  await local({ models: [] })
  assert.equal(w.data.chatTarget.ok, false)
  await start(w, w.data.agents[0], /已失效/)
  await w.command('settings', { action: 'save-cli', cliId: 'codex', models: [], path: 'relative' }, /绝对路径/)
  await w.command('settings', { action: 'save-cli', cliId: 'codex', models: ['one\ntwo'] }, /换行/)
  await save(w, { name: '无效模型', executor: { ...cli, model: 3 } }, null, /配置 Codex/)
})

test('执行、复核、普通对话可分别选择同一个 CLI 的不同模型，重启保留并阻止错误移除', async (t) => {
  const { w, h } = await setup(t)
  await w.command('settings', { action: 'save-cli', cliId: 'codex', path: path.join(h.dir, 'codex'), models: ['a', 'b', 'c'] })
  const cli = (model) => ({ kind: 'cli', tool: 'codex', cliId: 'codex', model })
  for (const [role, model] of [['executor', 'a'], ['reviewer', 'b']]) await w.command('settings', { action: 'set-role', role, value: cli(model) })
  await w.command('settings', { action: 'save-cli', cliId: 'codex', models: ['a'] }, /请先更换选择/)
  const repo = makeRepo(t)
  await w.command('open-repo', { path: repo })
  await w.command('new', { path: repo, item: 'chat' })
  await w.command('chat-executor', { value: cli('c') })
  await grant(w)
  await say(w, '独立选择')
  assert.equal(w.task().operations[0].tool.model, 'c')
  await w.close()
  const x = h.launch()
  await x.ready()
  assert.deepEqual(x.data.settings.executor, cli('a'))
  assert.equal(x.data.settings.reviewer.model, 'b')
  assert.deepEqual(x.task().chat.executor, cli('c'))
  assert.equal(x.data.settings.cliCatalog[0].path, path.join(h.dir, 'codex'))
})

test('升级前缺少会话归属时，重新授权的新路径不得收到旧 thread 编号', async (t) => {
  const h = harness(t)
  const bin = path.join(h.dir, 'codex')
  const other = path.join(h.dir, 'other-codex')
  fs.copyFileSync(bin, other)
  const old = { kind: 'cli', tool: 'codex', path: bin, model: 'old-m' }
  fs.writeFileSync(path.join(h.root, 'settings.json'), JSON.stringify({
    version: 1, profiles: [], executor: old, reviewer: { ...old, path: other, model: 'rev-m' },
  }))
  const w = h.launch()
  await w.ready()
  const repo = makeRepo(t)
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  await grant(w)
  await say(w, '记住青柠')
  const id = w.task().id
  await w.close()
  // 仅在隔离测试库模拟升级前数据，保留原始会话编号和本地历史。
  const db = new DatabaseSync(path.join(h.root, 'state.db'))
  try {
    const task = JSON.parse(db.prepare('SELECT body FROM tasks WHERE id=?').get(id).body)
    assert.ok(task.chat.thread.id)
    delete task.chat.threadOwner
    db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(task), id)
  } finally {
    db.close()
  }
  const x = h.launch()
  await x.ready()
  await x.command('settings', { action: 'save-cli', cliId: 'codex', path: other, models: ['old-m'] })
  assert.equal(x.data.chatTarget.granted, false)
  await grant(x)
  await say(x, '暗号是什么')
  assert.equal(h.calls().filter((c) => c.rpc === 'thread/resume').length, 0)
  assert.equal(h.calls().filter((c) => c.rpc === 'thread/start').length, 2)
  assert.match(h.calls().filter((c) => c.rpc === 'turn/start').at(-1).params.input[0].text, /记住青柠/)
})

test('停用只阻断新发送与岗位选择，原对话和绑定在重启后仍能恢复', async t => {
  const { w, h } = await setup(t)
  await save(w)
  const a = w.data.agents[0]
  await start(w, a)
  await grant(w)
  await say(w, '记住青柠')
  const before = w.task().id
  const set = (x, enabled) => x.command('settings', { action: 'toggle-cli', cliId: 'codex', enabled })
  await set(w, false)
  assert.match(w.data.chatTarget.reason, /已停用/)
  await w.command('chat-send', { text: '不能发送' }, /已停用/)
  await start(w, a, /已失效|已停用/)
  await save(w, { name: '停用期间新增' }, null, /配置 Codex/)
  await w.close()
  const next = h.launch()
  await next.ready()
  assert.equal(next.task().id, before)
  assert.deepEqual(next.data.agents[0].executor, a.executor)
  assert.match(next.data.chatTarget.reason, /已停用/)
  await set(next, true)
  await say(next, '暗号是什么')
  assert.equal(h.calls().filter(x => x.rpc === 'turn/start').length, 2)
})

test('备用路径失效不创建工作树，发送失败不污染健康的默认工具', async (t) => {
  const h = harness(t)
  const other = path.join(h.dir, '备用工具')
  const old = { kind: 'cli', tool: 'codex' }
  fs.writeFileSync(path.join(h.root, 'settings.json'), JSON.stringify({
    version: 1, profiles: [], executor: old, reviewer: { ...old, path: other },
  }))
  const w = h.launch()
  await w.ready()
  await save(w, { name: '主工具', executor: { ...old, cliId: 'codex' } })
  const directory = makeRepo(t)
  await save(w, { name: '备用工具', executor: { ...old, cliId: 'codex-alt' }, directory })
  const [primary, alternate] = w.data.agents
  await w.command('settings', { action: 'detect' })
  assert.equal(w.data.settings.clis['codex-alt'].status, 'missing')
  assert.equal(w.data.settings.clis.codex.status, 'runnable')
  await start(w, alternate, /未找到 Codex/)
  assert.equal(w.data.tasks.length, 0)
  fs.copyFileSync(path.join(h.dir, 'codex'), other)
  await start(w, alternate)
  await grant(w)
  fs.renameSync(other, other + '.off')
  await w.command('chat-send', { text: '工具已下线' }, /未找到 Codex/)
  await start(w, primary)
  await grant(w)
  await say(w, '主工具正常发送')
  assert.equal(w.task().operations.at(-1).tool.path, path.join(h.dir, 'codex'))
})

test('执行和复核仅接收目录引用，拒绝直接指定路径或未登记的模型', async (t) => {
  const { w, h } = await setup(t)
  const before = fs.readFileSync(path.join(h.root, 'settings.json'), 'utf8')
  for (const role of ['executor', 'reviewer']) {
    for (const extra of [{}, { path: '/tmp/arbitrary', model: 'unregistered' }, { cliId: 'codex', path: '/tmp/arbitrary' }, { cliId: 'codex', model: 'unregistered' }]) {
      await w.command('settings', { action: 'set-role', role, value: { kind: 'cli', tool: 'codex', ...extra } }, /已登记|无效的接入方式/)
    }
  }
  assert.equal(fs.readFileSync(path.join(h.root, 'settings.json'), 'utf8'), before)
})

test('按原服务选择非默认 API 模型，岗位与项目对话互不改动', async (t) => {
  const { w, profile, mock, seen } = await openChat(t, () => ({ content: '验证成功' }))
  await w.command('settings', { action: 'save-profile', profile: { id: profile, name: '模拟服务', baseUrl: mock.base, models: ['chat-m', 'other-m'] } })
  await save(w, { executor: { kind: 'api', profile, model: 'other-m' } })
  await start(w, w.data.agents[0], /远程检测/)
  assert.equal(w.data.tasks.length, 1)
  await w.command('settings', { action: 'check-profile', profile, model: 'other-m', confirm: true })
  await until(() => w.data.settings.profiles[0].extra[0].check?.tools)
  await start(w, w.data.agents[0])
  await grant(w)
  await say(w, '验证')
  assert.equal(seen[0].model, 'other-m')
  assert.equal(w.data.settings.profiles[0].model, 'chat-m')
  assert.deepEqual(w.data.settings.executor, { kind: 'api', profile })
  await w.command('settings', { action: 'unbind-key', profile })
  await start(w, w.data.agents[0], /绑定 API Key/)
  await w.command('chat-send', { text: '不能回退到其他模型' }, /绑定 API Key/)
  assert.equal(seen.length, 1)
})
