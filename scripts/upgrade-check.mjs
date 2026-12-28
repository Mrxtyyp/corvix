// 在完整 Git 检出中单独运行 node --test scripts/upgrade-check.mjs。
// 从指定的历史提交写入一次性测试数据，只让当前源码接手。不会启动已安装的应用或读取日常数据。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { alive, git, tempDir, until } from '../test/helpers/harness.mjs'
import { call, items, say } from '../test/helpers/chat.mjs'
import { waitPending } from '../test/helpers/agent.mjs'
import { studio } from '../test/helpers/media.mjs'

const root = path.resolve(import.meta.dirname, '..')
// #43 正文中的早期构建，以及维护者随后交给第二台 Mac 验收的构建。
const sources = ['7ae87b12d928827c8e6f321852d4b49655c1f870', '4d6132968679bc67c77a23bbda00e1cc1dd4d569']

function scenario(name, check, versions = sources) {
  for (const source of versions) {
    test(source.slice(0, 7) + ' → 当前源码：' + name, async (t) => check(t, await legacy(t, source)))
  }
}

async function legacy(t, source) {
  const dir = tempDir(t, 'cx-legacy-')
  const env = { PATH: process.env.PATH, HOME: dir, GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const input = execFileSync('git', ['--no-replace-objects', 'archive', source, 'runtime', 'test/helpers', 'test/fixtures/fake-codex.mjs', 'test/fixtures/fake-app-server.mjs'], { cwd: root, env, maxBuffer: 4 * 1024 * 1024 })
  execFileSync('tar', ['-xf', '-'], { cwd: dir, env, input })
  const helper = (name) => import(pathToFileURL(path.join(dir, 'test/helpers', name + '.mjs')))
  return { ...await helper('harness'), ...await helper('chat') }
}

// 只替换临时调度器，保留测试档、数据库、工作树和凭据替身的位置。
function upgrade(h) {
  const runtime = path.join(h.dir, 'runtime')
  assert.ok(fs.lstatSync(runtime).isDirectory())
  assert.equal(path.relative(h.dir, h.root), path.join('installs', 'CorvixData', 'test-h'))
  fs.renameSync(runtime, path.join(h.dir, 'previous'))
  fs.cpSync(path.join(root, 'runtime'), runtime, { recursive: true })
}

async function exited(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid > 1)
  await until(() => !alive(pid))
}

function lease(h, task) {
  const db = new DatabaseSync(path.join(h.root, 'state.db'), { readOnly: true })
  try {
    return { ...db.prepare('SELECT generation,owner FROM leases JOIN tasks USING(workspace) WHERE tasks.id=?').get(task) }
  } finally {
    db.close()
  }
}

scenario('补丁待批准时退出，升级与再次重启不写入、不重发，核实后才能手动重试', async (t, old) => {
  const { w, h, repo, seen, key } = await old.openChat(t, (_, n) => {
    if (n === 1) return { content: '原来的答复' }
    if (n === 2) return call('propose_patch', { summary: '新建', files: [{ action: 'create', path: 'draft.txt', content: '待批准' }] })
    return { content: '核实完成' }
  })
  await say(w, '第一问')
  await w.command('chat-access', { access: 'write' })
  await w.command('chat-send', { text: '第二问' })
  await waitPending(w, 'patch')
  const { id, op, versions, repo: saved } = w.task()
  const held = { generation: op.generation, owner: op.id }
  assert.deepEqual(lease(h, id), held)
  await w.close()
  await exited(op.pid)
  upgrade(h)
  for (const first of [true, false]) {
    const next = h.launch()
    await next.ready()
    await next.command('select', { task: id, history: 0 })
    assert.deepEqual(lease(h, id), held)
    assert.equal(next.task().op.id, op.id)
    assert.equal(next.task().op.phase, '重启待核实')
    assert.deepEqual(next.task().versions.map((v) => v.hash), versions.map((v) => v.hash))
    assert.equal(next.task().repo.workspace, saved.workspace)
    assert.equal(items(next, 'assistant')[0].text, '原来的答复')
    assert.equal(next.data.settings.profiles[0].keySet, true)
    assert.ok(!JSON.stringify(next.data).includes(key))
    await next.command('agent-decide', { pending: op.pending.id, decision: 'approve' }, /已不在运行|已处理或已失效/)
    assert.equal(seen.length, 2)
    assert.equal(fs.existsSync(path.join(saved.workspace, 'draft.txt')), false)
    if (!first) {
      await next.command('verify')
      assert.deepEqual(lease(h, id), { generation: held.generation, owner: null })
      assert.equal(next.task().operations.at(-1).phase, '已核实退出 · 原结果未知')
      assert.equal(next.data.chat.retry, true)
      assert.equal(seen.length, 2)
      // 旧版遗留的未知请求也必须由用户核对原轮与当前目标，不能沿用无确认的旧命令。
      assert.equal(next.data.chat.retryUnknown, op.id)
      await next.command('chat-send', { retry: true }, /重新确认重试/)
      assert.equal(seen.length, 2)
      await say(next, undefined, { retry: true, confirm: true, retryOf: op.id,
        bind: next.data.chatTarget.bind, model: next.data.chatTarget.model })
      assert.equal(seen.length, 3)
      assert.match(seen[2].messages.at(-1).content, /运行中断/)
      assert.equal(items(next, 'assistant').at(-1).text, '核实完成')
      await next.command('chat-send', { retry: true }, /没有可以重试/)
      assert.equal(seen.length, 3)
    }
    await next.close()
  }
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.equal(git(saved.workspace, 'status', '--porcelain'), '')
})

scenario('回环服务超时，迟到答复不能补成成功，跨两次启动不自动重发', async (t, old) => {
  const late = Promise.withResolvers()
  const { w, h, seen } = await old.openChat(t, (_, n) => n === 1 ? late.promise : { content: '重试结果' },
    { env: { CORVIX_AGENT_LIMITS: JSON.stringify({ requestMs: 1000 }) } })
  try {
    await say(w, '核对一次')
  } finally {
    late.resolve({ content: '迟到的答复' })
  }
  const { id, operations } = w.task()
  assert.equal(operations.length, 1)
  assert.equal(operations[0].usage.usd, undefined)
  assert.match(items(w, 'note').map((x) => x.text).join(' '), /可能已经处理并计费/)
  assert.equal(w.data.chat.retry, true)
  await w.close()
  upgrade(h)
  for (const first of [true, false]) {
    const next = h.launch()
    await next.ready()
    await next.command('select', { task: id, history: 0 })
    assert.equal(lease(h, id).owner, null)
    assert.equal(next.data.chat.retry, true)
    assert.equal(seen.length, 1)
    assert.deepEqual(next.task().operations.map((o) => o.id), [operations[0].id])
    assert.equal(next.task().operations[0].usage.usd, undefined)
    assert.equal(items(next, 'assistant').length, 0)
    if (!first) {
      await say(next, undefined, { retry: true })
      assert.equal(seen.length, 2)
      assert.equal(items(next, 'assistant').at(-1).text, '重试结果')
      assert.ok(!JSON.stringify(seen[1]).includes('迟到的答复'))
      assert.equal(next.data.chat.retry, false)
    }
    await next.close()
  }
})

scenario('同一项目的两条只读对话按原会话接续，选择和重开不主动派发', async (t, old) => {
  const h = old.harness(t)
  const repo = old.makeRepo(t)
  const w = h.launch()
  await w.ready()
  const rpc = (name) => h.calls().filter((r) => r.rpc === name).map((r) => r.params)
  const chats = []
  for (const mark of ['青柠', '海棠']) {
    await w.command('open-repo', { path: repo })
    await w.command('new', { item: 'chat', path: repo })
    await w.command('chat-grant', { bind: w.data.chatTarget.bind })
    await say(w, '记住' + mark)
    const thread = rpc('turn/start').at(-1).threadId
    assert.ok(typeof thread === 'string' && thread.length > 0)
    chats.push({ mark, task: w.task().id, workspace: w.task().repo.workspace, thread })
  }
  assert.notEqual(chats[0].thread, chats[1].thread)
  assert.notEqual(chats[0].workspace, chats[1].workspace)
  await w.close()
  upgrade(h)
  for (const [i, chat] of chats.entries()) {
    const next = h.launch()
    await next.ready()
    await next.command('select', { task: chat.task, history: 0 })
    assert.equal(next.task().repo.workspace, chat.workspace)
    assert.deepEqual(items(next, 'user').map((x) => x.text), ['记住' + chat.mark])
    assert.equal(rpc('turn/start').length, 2 + i)
    await say(next, '暗号是什么')
    assert.equal(items(next, 'assistant').at(-1).text, '你让我记住的是 ' + chat.mark)
    assert.equal(rpc('thread/resume').at(-1).threadId, chat.thread)
    assert.deepEqual(rpc('turn/start').at(-1).sandboxPolicy, { type: 'readOnly', networkAccess: false })
    await next.close()
  }
  assert.equal(rpc('thread/start').length, 2)
  assert.equal(rpc('thread/resume').length, 2)
  assert.deepEqual(rpc('turn/start').map((p) => p.input[0].text), ['记住青柠', '记住海棠', '暗号是什么', '暗号是什么'])
  assert.equal(git(repo, 'status', '--porcelain'), '')
})

scenario('常规协作并行复验中断，升级后只补验缺少结论的岗位', (t, old) => interruptedReview(t, old, false))
// 7ae87b1 还没有工作流，不能把该版本的普通协作当作工作流升级证据。
scenario('工作流并行复验中断，升级后只补验缺少结论的岗位', (t, old) => interruptedReview(t, old, true), [sources[1]])

async function interruptedReview(t, old, flow) {
  // 两种任务各换一个中断的岗位，不依赖两个请求到达的先后顺序。
  const missing = flow ? 'qa' : 'arch'
  const late = Promise.withResolvers()
  const roles = []
  const { w, h, repo, profile, seen } = await old.openChat(t, b => {
    const role = b.messages[0].content.split('职责为').at(-1).trim()
    roles.push(role)
    if (role === 'dev') return { content: '已交付样例\n[交付]' }
    if (role === missing && roles.filter(r => r === missing).length === 1) return late.promise
    return { content: '已核对样例\n[通过]' }
  })
  const board = worker => worker.data.teams[0]
  const team = (worker, action, extra, error) => worker.command('team', {
    teamId: board(worker)?.id, teamRev: board(worker)?.rev, action, ...extra,
  }, error)
  const approve = worker => team(worker, 'approve', { preview: board(worker).preview.id })
  const people = {}
  for (const name of ['dev', 'qa', 'arch']) {
    await w.command('agent-profile', { action: 'save', profile: {
      name, prompt: '职责为' + name, access: name === 'dev' ? 'write' : 'read', directory: repo,
      executor: { kind: 'api', profile, model: 'chat-m' },
    } })
    const { id, rev } = w.data.agents.at(-1)
    people[name] = { id, rev }
  }
  const workflow = flow ? { version: 1, name: '升级检查', nodes: [
    { id: 'build', title: '提交材料', kind: 'step', needs: [], roles: ['dev'] },
    { id: 'check', title: '并行检查', kind: 'parallel', needs: ['build'], roles: ['qa', 'arch'] },
    { id: 'final', title: '人工确认', kind: 'approval', needs: ['check'], roles: [] },
  ] } : undefined
  await team(w, 'create', { title: '协作升级', goal: '核对样例', conditions: ['保留原文件'], limit: 1, people, workflow })
  assert.equal(Array.isArray(board(w).rows), flow)
  await team(w, 'prepare')
  await approve(w)
  await until(() => board(w).turns[0]?.verdict === '交付')
  const pin = board(w).turns[0].delivered
  const workspace = w.task().repo.workspace
  await team(w, 'prepare')
  await approve(w)
  try {
    await until(() => roles.length === 3 && board(w).turns.some(x => x.verdict === '通过'))
    const active = board(w).turns.find(x => x.active)
    assert.equal(active.role, missing)
    assert.deepEqual([...roles].sort(), ['arch', 'dev', 'qa'])
    await w.command('select', { task: active.task, history: 0 })
    const { id, pid, generation } = w.task().op
    const held = { generation, owner: id }
    assert.deepEqual(lease(h, active.task), held)
    await w.close()
    await exited(pid)
    late.resolve({ content: '迟到的旧结论\n[通过]' })
    upgrade(h)
    const reopen = async () => {
      const next = h.launch()
      await next.ready()
      await next.command('select', { task: active.task, history: 0 })
      assert.equal(seen.length, 3)
      assert.equal(Array.isArray(board(next).rows), flow)
      assert.deepEqual(board(next).turns[0].delivered, pin)
      assert.equal(board(next).turns.filter(x => x.verdict === '通过').length, 1)
      return next
    }
    const prepareRetry = async next => {
      assert.deepEqual(lease(h, active.task), { generation, owner: null })
      assert.equal(next.task().op, undefined)
      assert.equal(next.task().operations.at(-1).phase, '已核实退出 · 原结果未知')
      assert.equal(board(next).turns.find(x => x.id === id).verdict, undefined)
      if (flow) {
        assert.equal(board(next).gate, undefined)
        await team(next, 'confirm-node', { node: board(next).rows.at(-1).id, confirm: true }, /未到/)
      } else await team(next, 'accept', {}, /尚未/)
      await team(next, 'prepare')
      const { packets } = board(next).preview
      assert.deepEqual(packets.map(x => [x.role, x.access]), [[missing, 'read']])
      assert.equal(seen.length, 3)
    }

    // 升级后先人工核实，第一次预览不批准。
    const first = await reopen()
    assert.deepEqual(lease(h, active.task), held)
    assert.equal(first.task().op.id, id)
    assert.equal(board(first).label, '执行结果待核实')
    await team(first, 'prepare', {}, /任务状态/)
    await first.command('verify', { generation: generation + 1 }, /占用已改变/)
    assert.deepEqual(lease(h, active.task), held)
    await first.command('verify')
    await prepareRetry(first)
    const previous = board(first).preview.id
    await first.close()

    // 再次启动必须重新确认，保留同轮已通过的记录。
    const next = await reopen()
    assert.equal(board(next).preview, undefined)
    await team(next, 'approve', { preview: previous }, /失效/)
    await prepareRetry(next)
    await approve(next)
    await until(() => board(next).turns.length === 4 && board(next).turns.every(x => !x.active))
    const retry = board(next).turns.at(-1)
    assert.deepEqual([retry.role, retry.hash, retry.verdict], [missing, pin.hash, '通过'])
    assert.equal(board(next).round, 1)
    assert.equal(roles[3], missing)
    assert.ok(!JSON.stringify(seen[3]).includes('迟到的旧结论'))
    for (const b of seen.slice(1)) assert.deepEqual(b.tools.map(tool => tool.function.name).sort(), ['list_dir', 'read_file', 'search'])
    if (flow) await team(next, 'confirm-node', { node: board(next).gate, confirm: true })
    else await team(next, 'accept')
    assert.equal(board(next).status, '已完成')
    await next.close()
    assert.equal(seen.length, 4)
    assert.equal(git(workspace, 'status', '--porcelain'), '')
    assert.equal(git(repo, 'status', '--porcelain'), '')
  } finally { late.resolve({ content: '结束模拟' }) }
}

function canvas(w, kind, extra) {
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const done = (err, data) => {
      clearTimeout(timer)
      w.child.off('message', receive)
      err ? reject(Error(err)) : resolve(data)
    }
    const receive = ({ canvas }) => { if (canvas?.id === id) done(canvas.error, canvas) }
    const timer = setTimeout(() => done('画布请求超时 ' + kind), 15000)
    w.child.on('message', receive)
    w.child.send({ protocol: 1, type: 'canvas', id, kind, ...extra })
  })
}

scenario('已提交的视频只按旧编号续取，费用与画布在再次重启后保留', async (t, old) => {
  const s = await studio(t, { polls: ['in_progress'] })
  const h = old.harness(t, { env: { CORVIX_MEDIA_EVERY: '80' } })
  const w = h.launch()
  await w.ready()
  const key = 'sk-video-' + randomUUID()
  await w.command('settings', { action: 'save-profile', key, profile: { name: '视频替身', baseUrl: s.base, model: 'm' } })
  const profile = w.data.settings.profiles[0].id
  const title = '升级样例'
  const { canvas: id } = await canvas(w, 'create', { title })
  const board = { canvas: id }
  const { doc } = await canvas(w, 'open', board)
  const cards = [{ id: 'v', kind: 'gen-video', x: 30, y: 20, w: 240, profile, model: 'acme/film', text: '测试片段' }]
  await canvas(w, 'save', { ...board, rev: doc.rev, doc: { title, cards, edges: [] } })
  const card = { ...board, card: 'v' }
  const { quote } = await canvas(w, 'quote', card)
  await canvas(w, 'grant', { ...card, bind: quote.bind })
  const { run } = await canvas(w, 'run', { ...card, hash: quote.hash })
  const dir = path.join(h.root, 'canvases', id)
  const record = () => JSON.parse(fs.readFileSync(path.join(dir, 'runs.json'), 'utf8')).runs[0]
  await until(() => record().job === 'job-1' && s.seen.some((x) => x.at === '/videos/job-1'))
  const pid = Number(fs.readFileSync(path.join(dir, 'work', run.id, 'alive'), 'utf8'))
  const saved = (await canvas(w, 'open', board)).doc
  assert.equal(record().cost ?? null, null)
  await w.close()
  await exited(pid)
  const count = s.seen.length
  s.jobs.set('job-1', ['completed'])
  upgrade(h)
  for (const first of [true, false]) {
    const next = h.launch()
    await next.ready()
    if (first) await until(() => record().status === 'done')
    else assert.equal(record().status, 'done')
    const view = await canvas(next, 'open', board)
    assert.equal(view.doc.title, title)
    assert.deepEqual(view.doc.cards, saved.cards)
    assert.equal(view.runs.length, 1)
    const current = view.runs[0]
    assert.deepEqual([current.id, current.job, current.status, current.cost], [run.id, 'job-1', 'done', 0.6])
    assert.ok(!JSON.stringify(view).includes(key))
    await next.close()
  }
  assert.equal(s.posts().length, 1)
  assert.deepEqual(s.seen.slice(count).map((r) => r.at), ['/videos/job-1', '/videos/job-1/content?index=0'])
})
