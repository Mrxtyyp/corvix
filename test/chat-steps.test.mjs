// 分步对话（A8c）：计划由用户确认，一步一步做；每步单独复核、验收，验收后自动提交到 corvix/ 任务分支。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { decideOn, waitPending } from './helpers/agent.mjs'
import { call, idle, items, openChat, say } from './helpers/chat.mjs'
import { chatReply, until } from './helpers/harness.mjs'

const plans = createRequire(import.meta.url)('../runtime/plan.cjs')
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim()
const STEPS = [
  { title: '新建列定义', goal: '抽出 columns.txt', conditions: ['columns.txt 存在'] },
  { title: '补上备注列', goal: '支持 note', conditions: ['包含 note', '保留 id'] },
]
const block = (steps) => '建议分两步：\n\n```corvix-plan\n' + JSON.stringify({ steps }) + '\n```\n\n可以吗？'
const patch = (file, content, action = 'create') => call('propose_patch', { summary: '改 ' + file, files: [{ path: file, action, content }] })

// 按收到的步骤决定写什么；复核请求没有工具，一律回复没有问题。
const worker = (extra = {}) => (b) => {
  if (!b.tools) return { text: chatReply('{"findings":[]}') }
  const last = b.messages.at(-1)
  if (last.role === 'tool') return { content: '做好了' }
  for (const [k, v] of Object.entries(extra)) if (last.content.includes(k)) return v
  if (last.content.startsWith('开始第 1 步')) return patch('columns.txt', 'id\n')
  if (last.content.startsWith('开始第 2 步')) return patch('columns.txt', 'id\nnote\n', 'modify')
  return { content: block(STEPS) }
}
async function setup(t, answer = worker(), { identity = true } = {}) {
  const ctx = await openChat(t, answer)
  if (identity) for (const [k, v] of [['user.name', '测试者'], ['user.email', 'tester@example.invalid']]) git(ctx.repo, 'config', k, v)
  else for (const k of ['user.name', 'user.email']) try { git(ctx.repo, 'config', '--unset', k) } catch {}
  await ctx.w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile: ctx.profile } })
  await ctx.w.command('chat-access', { access: 'write' })
  return ctx
}
async function start(w, id) {
  await w.command('chat-send', { step: id })
  await waitPending(w, 'patch')
  await decideOn(w, 'approve')
  await idle(w)
}
async function verify(w) {
  for (const c of w.task().conditions) await w.command('manual', { item: c.id, verdict: 'pass', reference: 'cat', note: '实际看过了' })
}
const accept = (w, expected, author = w.task().chat.author) => w.command('accept', { author }, expected)

test('完整流程：模型给计划 → 用户确认 → 两步各自复核、验收、提交；每步只看自己的改动', async (t) => {
  const { w, repo, seen } = await setup(t)
  const main = git(repo, 'rev-parse', 'HEAD')
  await say(w, '想支持自定义列')
  const card = items(w, 'assistant').at(-1)
  assert.equal(card.text, '建议分两步：\n\n可以吗？')
  assert.deepEqual(card.plan.steps.map((s) => s.title), ['新建列定义', '补上备注列'])
  assert.equal(w.task().plan, undefined, '没确认之前不生效')
  await w.command('chat-plan', { steps: card.plan.steps, from: card.id })
  assert.equal(w.task().chat.planFrom, card.id)
  assert.deepEqual(w.task().plan.map((s) => [s.id, s.status]), [['S1', 'todo'], ['S2', 'todo']])
  await w.command('chat-send', { step: 'S2' }, /请按顺序进行/)

  await start(w, 'S1')
  assert.match(items(w, 'user').at(-1).text, /^开始第 1 步（共 2 步）：新建列定义[\s\S]*C1\. columns\.txt 存在/)
  assert.equal(w.task().state, '待复核')
  assert.equal(w.task().goal, '抽出 columns.txt')
  await w.command('chat-send', { step: 'S2' }, /还有一步没有验收/)
  await w.command('risk', {}, /不能带风险结束/)
  await w.command('preview', { item: 'review', files: ['columns.txt'] })
  await w.command('approve')
  await until(() => w.task().reviews.at(-1).status === 'done')
  await accept(w, /验收条件/)
  await verify(w)
  const wt = w.task().repo.workspace
  await accept(w)
  const [s1] = w.task().plan
  assert.equal(s1.status, 'done')
  assert.equal(git(wt, 'log', '--format=%H %P %an <%ae> %cn %s', '-1'), `${s1.commit} ${main} 测试者 <tester@example.invalid> 测试者 新建列定义`)
  assert.equal(git(wt, 'status', '--porcelain'), '')
  assert.equal(git(wt, 'show', '--stat', '--format=', 'HEAD').split('\n')[0].trim(), 'columns.txt | 1 +')
  assert.equal(w.task().repo.baseline, s1.commit)
  assert.equal(s1.until, w.task().reviews[0].version, '这一步的复核到此为止')
  assert.equal(w.task().repo.origin, main)
  assert.equal(w.task().state, '对话中')
  assert.deepEqual(w.task().versions.at(-1).diff, [])

  await start(w, 'S2')
  await w.command('preview', { item: 'review', files: ['columns.txt'] })
  const body = w.task().preview.body
  assert.ok(body.includes('+note') && !body.includes('+id'), '只复核第 2 步自己的改动')
  assert.ok(body.includes('支持 note') && !body.includes('抽出 columns.txt'))
  await w.command('approve')
  await until(() => w.task().reviews.at(-1).status === 'done')
  await verify(w)
  await accept(w)
  assert.equal(w.task().state, '计划完成')
  assert.equal(git(wt, 'rev-list', '--count', main + '..HEAD'), '2')
  // 用户自己的分支、工作区都没动，也没有推送目标。
  assert.equal(git(repo, 'rev-parse', 'main'), main)
  assert.equal(git(repo, 'status', '--porcelain'), '')
  assert.ok(seen[0].messages[0].content.includes('corvix-plan'))
})

test('计划：格式不对如实说明；可以自己写；只替换没开始的步骤', async (t) => {
  const { w } = await setup(t, worker({ 坏的: { content: '```corvix-plan\n{"steps": oops}\n```' }, 空的: { content: '```corvix-plan\n{"steps":[{"title":"x","goal":"y","conditions":[]}]}\n```' } }))
  await say(w, '给个坏的')
  assert.deepEqual(items(w, 'assistant').at(-1).plan, { error: '计划不是合法的 JSON' })
  await say(w, '给个空的')
  assert.deepEqual(items(w, 'assistant').at(-1).plan, { error: '第 1 步需要 1 到 10 条验收条件' })
  await w.command('chat-plan', { steps: [] }, /1 到 12 步/)
  await w.command('chat-plan', { steps: STEPS })
  await start(w, 'S1')
  await w.command('chat-plan', { steps: [{ title: '换一个', goal: '别的', conditions: ['一条'] }] })
  assert.deepEqual(w.task().plan.map((s) => [s.id, s.title, s.status]), [['S1', '新建列定义', 'doing'], ['S3', '换一个', 'todo']])
  // 改正在做的这一步的条件，计划里同步，旧证据过期。
  await verify(w)
  await w.command('chat-conditions', { goal: '新目标', conditions: ['新条件'] })
  assert.deepEqual([w.task().plan[0].goal, w.task().plan[0].conditions[0].text, w.task().passed], ['新目标', '新条件', false])
  await w.command('chat-plan', { steps: [] })
  assert.equal(w.task().plan.length, 1)
  assert.equal(plans.normalize(Array(13).fill(STEPS[0])).error, '计划需要 1 到 12 步')
})

test('只读讨论不能开始一步；没有 Git 身份、身份和显示的不一致，都不提交', async (t) => {
  const { w, repo } = await setup(t, worker(), { identity: false })
  await w.command('chat-plan', { steps: STEPS })
  await w.command('chat-access', { access: 'read' })
  await w.command('chat-send', { step: 'S1' }, /允许改代码/)
  assert.equal(w.task().plan[0].status, 'todo')
  await w.command('chat-access', { access: 'write' })
  await start(w, 'S1')
  await verify(w)
  const head = git(w.task().repo.workspace, 'rev-parse', 'HEAD')
  await accept(w, /没有读到 Git 身份/)
  git(repo, 'config', 'user.name', '甲')
  git(repo, 'config', 'user.email', 'a@example.invalid')
  await accept(w, /提交身份和界面上显示的不一致，已更新为 甲 <a@example\.invalid>/)
  assert.equal(w.task().chat.author, '甲 <a@example.invalid>')
  assert.equal(git(w.task().repo.workspace, 'rev-parse', 'HEAD'), head, '都没有提交')
  assert.equal(w.task().decisions.length, 0)
  await accept(w)
  assert.equal(git(w.task().repo.workspace, 'log', '-1', '--format=%an %ae'), '甲 a@example.invalid')
})

test('不该提交的情况：凭据类文件、已保存的密钥、分支被切走', async (t) => {
  const { w, repo, save } = await setup(t)
  await w.command('chat-plan', { steps: STEPS })
  await start(w, 'S1')
  const wt = w.task().repo.workspace
  const head = git(wt, 'rev-parse', 'HEAD')
  // 改动工作树，等后台扫描发现新版本，再核实和验收。
  const change = async (act) => {
    const n = w.task().versions.length
    act()
    await until(() => w.task().versions.length > n)
  }
  const again = async (act, expected) => {
    await change(act)
    await verify(w)
    await accept(w, expected)
    assert.equal(git(wt, 'rev-parse', 'HEAD'), head)
    assert.equal(w.task().plan[0].status, 'doing')
  }
  await again(() => fs.writeFileSync(path.join(wt, '.env.local'), 'A=1\n'), /凭据类文件，不能自动提交：\.env\.local/)
  await change(() => fs.rmSync(path.join(wt, '.env.local')))
  const key = 'sk-in-file-' + randomUUID()
  await save('乙', 'm2', key)
  await again(() => fs.writeFileSync(path.join(wt, 'conf.txt'), key + '\n'), /出现了已保存的密钥/)
  await change(() => fs.rmSync(path.join(wt, 'conf.txt')))
  // 二进制文件没有差异正文，也要查内容。
  await again(() => fs.writeFileSync(path.join(wt, 'data.bin'), Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(key)])), /出现了已保存的密钥/)
  await change(() => fs.rmSync(path.join(wt, 'data.bin')))
  await again(() => fs.writeFileSync(path.join(wt, 'big.bin'), Buffer.alloc(17 * 1024 * 1024)), /超过 16 MB/)
  await change(() => fs.rmSync(path.join(wt, 'big.bin')))
  await again(() => {
    git(wt, 'init', '-q', 'inner')
    fs.writeFileSync(path.join(wt, 'inner', 'a.txt'), 'a\n')
    git(path.join(wt, 'inner'), 'add', '.')
    git(path.join(wt, 'inner'), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'inner')
  }, /另一个 Git 仓库，不能自动提交：inner\//)
  await change(() => fs.rmSync(path.join(wt, 'inner'), { recursive: true }))
  await again(() => git(wt, 'switch', '-q', '-c', 'other'), /已经不在任务分支/)
  await change(() => git(wt, 'switch', '-q', w.task().repo.branch))
  await verify(w)
  await accept(w)
  assert.equal(git(repo, 'rev-parse', 'other'), head)
})

test('这一步没有改动：不产生空提交；钩子不会运行；.gitignore 里的不提交', async (t) => {
  const { w, repo } = await setup(t, worker({ '开始第 1 步': { content: '不用改' } }))
  const marker = path.join(repo, 'hook-ran')
  for (const h of ['pre-commit', 'commit-msg', 'post-commit', 'reference-transaction']) fs.writeFileSync(path.join(repo, '.git/hooks', h), '#!/bin/sh\ntouch "' + marker + '"\n', { mode: 0o755 })
  await w.command('chat-plan', { steps: [{ title: '看看', goal: '确认', conditions: ['看过'] }, STEPS[1]] })
  const wt = w.task().repo.workspace
  const head = git(wt, 'rev-parse', 'HEAD')
  await w.command('chat-send', { step: 'S1' })
  await idle(w)
  await verify(w)
  await accept(w)
  assert.equal(w.task().plan[0].commit, null)
  assert.equal(git(wt, 'rev-parse', 'HEAD'), head)
  fs.writeFileSync(path.join(wt, '.gitignore'), 'skip.log\n')
  fs.writeFileSync(path.join(wt, 'skip.log'), 'x')
  fs.writeFileSync(path.join(wt, 'columns.txt'), 'id\n')
  await start(w, 'S2')
  await verify(w)
  await accept(w)
  assert.deepEqual(git(wt, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['.gitignore', 'columns.txt'])
  assert.ok(!fs.existsSync(marker), '钩子没有运行')
  assert.ok(fs.existsSync(path.join(wt, 'skip.log')))
})

test('提交后任务库没写成：重新核实后再验收，不会重复提交', async (t) => {
  const { w, h } = await setup(t)
  await w.command('chat-plan', { steps: STEPS })
  await start(w, 'S1')
  await verify(w)
  const wt = w.task().repo.workspace
  const { DatabaseSync } = await import('node:sqlite')
  const run = (sql) => {
    const db = new DatabaseSync(path.join(h.root, 'state.db'))
    db.exec(sql)
    db.close()
  }
  run("CREATE TRIGGER block BEFORE INSERT ON chat BEGIN SELECT RAISE(ABORT, 'blocked'); END")
  await accept(w, /./)
  const commit = git(wt, 'rev-parse', 'HEAD')
  run('DROP TRIGGER block')
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  assert.equal(w2.task().plan[0].status, 'doing')
  assert.equal(w2.task().versions.at(-1).diff[0].layer, '已提交')
  await verify(w2)
  await accept(w2)
  assert.equal(git(wt, 'rev-parse', 'HEAD'), commit)
  assert.equal(w2.task().plan[0].commit, commit)
})

test('没有计划的对话和单个任务：验收仍然不提交', async (t) => {
  const { w } = await setup(t, worker({ 动手: patch('a.txt', '1\n') }))
  await w.command('chat-send', { text: '动手' })
  await waitPending(w, 'patch')
  await decideOn(w, 'approve')
  await idle(w)
  await w.command('chat-conditions', { goal: '有文件', conditions: ['a.txt 存在'] })
  await verify(w)
  const head = git(w.task().repo.workspace, 'rev-parse', 'HEAD')
  await w.command('accept')
  assert.equal(w.task().state, '已验收')
  assert.equal(git(w.task().repo.workspace, 'rev-parse', 'HEAD'), head)
})

// 开始第 1 步，等后台扫描到指定的改动后核实。
async function stepOne(t) {
  const ctx = await setup(t)
  const { w } = ctx
  await w.command('chat-plan', { steps: STEPS })
  await start(w, 'S1')
  const wt = w.task().repo.workspace
  const change = async (act) => {
    const n = w.task().versions.length
    act()
    await until(() => w.task().versions.length > n)
    await new Promise((r) => setTimeout(r, 1300))
    await verify(w)
  }
  return { ...ctx, wt, change, tree: () => git(wt, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'HEAD').split('\n') }
}

test('R 复核反例：git mv 的大小写改名、删除、可执行位都照原样提交，路径逐字一致', async (t) => {
  const { w, wt, change, tree } = await stepOne(t)
  await change(() => {
    git(wt, 'mv', 'orders.csv', 'Orders.csv')
    fs.writeFileSync(path.join(wt, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 })
    fs.writeFileSync(path.join(wt, 'staged.txt'), '暂存过\n')
    git(wt, 'add', 'staged.txt')
  })
  await accept(w)
  assert.equal(git(wt, 'status', '--porcelain'), '')
  assert.ok(tree().includes('Orders.csv') && !tree().includes('orders.csv'))
  assert.deepEqual(fs.readdirSync(wt).filter((f) => f !== '.git').sort(), tree().sort(), '提交里的路径和磁盘上逐字相同')
  assert.equal(git(wt, 'show', 'HEAD:staged.txt'), '暂存过')
  assert.match(git(wt, 'ls-tree', 'HEAD', 'run.sh'), /^100755/)
})

test('R 复核反例：暂存区和磁盘不一样、只改大小写没用 git mv：都不提交，内容原样留着', async (t) => {
  const { w, wt, change } = await stepOne(t)
  const head = git(wt, 'rev-parse', 'HEAD')
  await change(() => {
    fs.writeFileSync(path.join(wt, 'a.txt'), '暂存时\n')
    git(wt, 'add', 'a.txt')
    fs.writeFileSync(path.join(wt, 'a.txt'), '后来\n')
  })
  await accept(w, /暂存区和工作区的内容不一样，不能自动提交：a\.txt/)
  assert.equal(git(wt, 'show', ':a.txt'), '暂存时')
  await change(() => fs.rmSync(path.join(wt, 'a.txt')))
  await accept(w, /暂存区和工作区的内容不一样/)
  assert.equal(git(wt, 'show', ':a.txt'), '暂存时', '只在暂存区里的内容还在')
  await change(() => git(wt, 'rm', '-q', '--cached', 'a.txt'))
  fs.renameSync(path.join(wt, 'orders.csv'), path.join(wt, 'tmp'))
  fs.renameSync(path.join(wt, 'tmp'), path.join(wt, 'Orders.csv'))
  if (fs.existsSync(path.join(wt, 'orders.csv'))) {
    await new Promise((r) => setTimeout(r, 1500))
    await verify(w)
    await accept(w, /只改了名称的大小写，Git 没有认出来：Orders\.csv/)
    fs.renameSync(path.join(wt, 'Orders.csv'), path.join(wt, 'tmp'))
    fs.renameSync(path.join(wt, 'tmp'), path.join(wt, 'orders.csv'))
  }
  assert.equal(git(wt, 'rev-parse', 'HEAD'), head)
})

test('R 复核反例：链接换了目标就是新版本；子模块有改动时不提交', async (t) => {
  const { w, wt, change } = await stepOne(t)
  await change(() => fs.symlinkSync('alpha', path.join(wt, 'link')))
  const n = w.task().versions.length
  fs.rmSync(path.join(wt, 'link'))
  fs.symlinkSync('bravo', path.join(wt, 'link'))
  await until(() => w.task().versions.length > n)
  await accept(w, /验收条件/)
  assert.match(w.task().versions.at(-1).untracked.find((u) => u.file === 'link').skipped, /指向 bravo/)
  await verify(w)
  await accept(w)
  assert.equal(git(wt, 'cat-file', '-p', 'HEAD:link'), 'bravo')
  // 第 2 步：任务分支里已经有一个子模块，里面有没提交的改动。
  const sub = path.join(wt, 'sub')
  const inner = (...a) => git(sub, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a)
  git(wt, 'init', '-q', 'sub')
  fs.writeFileSync(path.join(sub, 'a.txt'), '1\n')
  inner('add', '.')
  inner('commit', '-qm', 'one')
  git(wt, 'add', 'sub')
  git(wt, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'add sub')
  await new Promise((r) => setTimeout(r, 1500))
  await start(w, 'S2')
  const head = git(wt, 'rev-parse', 'HEAD')
  await change(() => fs.writeFileSync(path.join(sub, 'a.txt'), '2\n'))
  fs.writeFileSync(path.join(sub, 'a.txt'), '3\n')
  await new Promise((r) => setTimeout(r, 1500))
  await accept(w, /改动涉及子模块，内容进不了这次提交，不能自动提交：sub/)
  assert.equal(git(wt, 'rev-parse', 'HEAD'), head)
  assert.equal(w.task().plan[1].status, 'doing')
})
