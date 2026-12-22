// 分步对话（A8c）：计划由用户确认，一步一步做；每步单独复核、验收，验收后自动提交到 corvix/ 任务分支。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { decideOn, waitPending } from './helpers/agent.mjs'
import { idle, items, say } from './helpers/chat.mjs'
import { until } from './helpers/harness.mjs'
import { git, STEPS, block, patch, worker, setup, start, stepOne, verify, accept } from './helpers/steps.mjs'

const plans = createRequire(import.meta.url)('../runtime/plan.cjs')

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

test('回看历史版本：条件、证据和分母都是当时的；改条件、完成一步之后不变', async (t) => {
  const { w } = await stepOne(t)
  const see = async (n) => {
    await w.command('select', { task: w.task().id, history: n })
    const r = w.task().results.map((x) => [x.item, x.text, x.status, x.list.length])
    await w.command('select', { task: w.task().id, history: 0 })
    return r
  }
  await verify(w)
  const first = w.task().versions.length
  const old = [['C1', 'columns.txt 存在', '通过', 1]]
  assert.deepEqual(w.task().results.map((x) => [x.item, x.text, x.status, x.list.length]), old)
  // 改名并增加一条：旧版本仍是原来那一条的结论，新版本从头核实。
  await w.command('chat-conditions', { goal: '换个目标', conditions: ['检查退款列', '再加一条'] })
  const second = w.task().versions.length
  assert.ok(second > first)
  assert.deepEqual(w.task().results.map((x) => [x.text, x.status]), [['检查退款列', '待验证'], ['再加一条', '待验证']])
  assert.deepEqual(await see(first), old)
  await w.command('accept', { author: w.task().chat.author }, /验收条件已变化/)
  const base = w.task().repo.baseline
  await verify(w)
  await accept(w)
  // 完成一步后条件清空、基线前移：两个旧版本都还是当时的样子。
  assert.deepEqual(w.task().results, [])
  assert.deepEqual(await see(first), old)
  assert.deepEqual(await see(second), [['C1', '检查退款列', '通过', 1], ['C2', '再加一条', '通过', 1]])
  assert.notEqual(w.task().repo.baseline, base)
  assert.equal(w.task().versions[second - 1].baseline, base)
})

test('早先没有随版本保存条件的数据：编号对不上就只列证据，不配现在的文字，也不下结论', () => {
  const { assessment, view } = createRequire(import.meta.url)('../runtime/state.cjs')
  const e = { item: 'C1', version: 1, hash: 'a', criteria: 1, source: 'manual', passed: true, note: '订单列已通过', reference: 'cat', verdict: 'pass' }
  const make = (criteria) => ({ type: 'repo', criteria, conditions: [{ id: 'C1', text: '检查退款列' }, { id: 'C2', text: '新增' }], versions: [{ hash: 'a', criteria: 1 }, { hash: 'b', criteria }], evidence: [e], decisions: [] })
  const lost = assessment(make(2), 1)
  assert.deepEqual(lost.results.map((r) => [r.item, r.text, r.status]), [['C1', undefined, '无法核实']])
  assert.equal(lost.passed, false)
  // 投影里区分“条件未知”和“当时没有条件”；当前版本不受影响。
  const seen = (task, history) => {
    const r = view({ operations: [], reviews: [], repo: {}, ...task }, history)
    return [r.lostConditions, r.results.map((x) => [x.item, x.status])]
  }
  assert.deepEqual(seen(make(2), 1), [true, [['C1', '无法核实']]])
  assert.deepEqual(seen({ ...make(2), evidence: [] }, 1), [true, []])
  assert.deepEqual(seen(make(2), 0), [undefined, [['C1', '待验证'], ['C2', '待验证']]])
  const none = make(2)
  none.versions[0].conditions = []
  assert.deepEqual(seen({ ...none, evidence: [] }, 1), [undefined, []])
  // 条件从没改过：现在的条件就是当时的。
  assert.deepEqual(assessment(make(1), 1).results.map((r) => [r.item, r.text, r.status]), [['C1', '检查退款列', '通过'], ['C2', '新增', '待验证']])
})
