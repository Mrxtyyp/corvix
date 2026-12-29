import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { git, harness, makeRepo, newTask, until } from './helpers/harness.mjs'
import { project } from '../runtime/parallel.cjs'

const write = (dir, name, text) => {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const open = async (t) => {
  const repo = makeRepo(t)
  const h = harness(t)
  const w = h.launch()
  const a = await newTask(w, repo)
  const b = await newTask(w, repo)
  return { h, w, repo, a, b, left: a.repo.workspace, right: b.repo.workspace }
}
async function scan(w) {
  await w.command('parallel', { action: 'scan' })
  await until(() => w.data.parallel && !w.data.parallel.loading, 30000)
  assert.ok(!w.data.parallel.error, w.data.parallel.error)
  return w.data.parallel
}
const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function evidence(dir) {
  const index = path.resolve(dir, git(dir, 'rev-parse', '--git-path', 'index'))
  return [digest(index), git(dir, 'rev-parse', 'HEAD'), git(dir, 'show-ref'), git(dir, 'worktree', 'list', '--porcelain'),
    git(dir, 'diff', '--no-ext-diff', 'HEAD'), git(dir, 'ls-files', '--stage')]
}

test('只读实测：同源路径交集、各层状态、异仓和同名不同目录隔离，核对前后引用和文件一致', async (t) => {
  const { w, repo, left, right } = await open(t)
  const other = await newTask(w, makeRepo(t))
  write(left, 'orders.csv', 'id,quantity\nA001,1\n')
  git(left, 'add', 'orders.csv')
  write(right, 'orders.csv', 'id,count\nA001,1\n')
  write(other.repo.workspace, 'orders.csv', 'id,qty\nA001,2\n')
  for (const dir of [left, right]) write(dir, '中文 路径/新文件.txt', 'PRIVATE_FILE_MARKER')
  write(left, 'one/different.txt', 'alpha')
  write(right, 'two/different.txt', 'beta')
  const dirs = [repo, left, right, other.repo.workspace]
  const before = dirs.map(evidence)
  const fresh = [left, right].map((d) => digest(path.join(d, '中文 路径/新文件.txt')))
  const result = await scan(w)
  assert.ok(!fs.readdirSync(path.dirname(path.dirname(left))).some(name => name.startsWith('corvix-compare-')))
  assert.equal(result.incomplete, false, JSON.stringify(result))
  assert.equal(result.trees.length, 3)
  assert.equal(new Set(result.trees.map((x) => x.group)).size, 2)
  assert.deepEqual(result.pairs.map((p) => [p.file, p.kind]).sort(), [['orders.csv', 'conflict'], ['中文 路径/新文件.txt', 'same']])
  const stages = result.trees.flatMap(x => x.changes.flatMap(c => c.stages))
  for (const name of ['已暂存','未暂存','未跟踪']) assert.ok(stages.includes(name))
  assert.ok(!JSON.stringify(result).includes(repo))
  assert.ok(!JSON.stringify(result).includes('PRIVATE_FILE_MARKER'))
  assert.deepEqual(dirs.map(evidence), before)
  assert.deepEqual([left, right].map((d) => digest(path.join(d, '中文 路径/新文件.txt'))), fresh)
  await w.command('parallel', { action: 'remove' }, /只支持/)
  await w.command('parallel', { action: 'close' })
  assert.equal(w.data.parallel, undefined)
  assert.deepEqual(dirs.map(evidence), before)
})

test('双方新增、改名、锁定、忽略项、符号链接和二进制均保守处理', async (t) => {
  const { w, repo, left, right } = await open(t)
  git(left, 'mv', 'orders.csv', 'renamed.csv')
  write(right, 'orders.csv', 'id,qty,description\n')
  git(repo, 'worktree', 'lock', right)
  for (const dir of [left, right]) {
    write(dir, 'addition.txt', path.basename(dir))
    write(dir, 'blob.bin', Buffer.from([0, 1, 2]))
    write(dir, 'example.pb', Buffer.concat([Buffer.from([10, 32]), Buffer.alloc(32, 65)]))
    write(dir, 'plain.txt', 'P4 需求说明')
    write(dir, 'private.pem', 'unread')
    fs.symlinkSync('orders.csv', path.join(dir, 'alias.txt'))
  }
  write(left, '.gitignore', 'ignored/\n')
  write(left, 'ignored/output.txt', 'private')
  const d = await scan(w)
  const kind = (file) => d.pairs.find((x) => x.file === file)?.kind
  assert.equal(kind('orders.csv'), 'conflict')
  assert.ok(d.trees.some(x => x.changes.some(c => c.file === 'renamed.csv')))
  assert.equal(kind('addition.txt'), 'conflict')
  assert.equal(kind('blob.bin'), 'unknown')
  assert.equal(kind('example.pb'), 'unknown')
  assert.equal(kind('plain.txt'), 'same')
  assert.equal(kind('alias.txt'), 'unknown')
  assert.ok(!JSON.stringify(d).includes('private.pem'))
  assert.ok(d.trees.some(x => x.ignored && x.reasons.some(r => r.includes('忽略'))))
  assert.ok(d.trees.some(x => x.reasons.includes('Git 工作树已锁定')))
})

test('提交但未合入、不同基线和分支异常不能误报可回收', async (t) => {
  const { w, repo, left, right } = await open(t)
  write(left, 'orders.csv', 'id,value\n')
  git(left, 'commit', '-qam', 'left')
  write(repo, 'orders.csv', 'id,count\n')
  git(repo, 'commit', '-qam', 'base2')
  const third = await newTask(w, repo)
  write(third.repo.workspace, 'orders.csv', 'id,sum\n')
  const d = await scan(w)
  assert.equal(d.pairs[0].kind, 'unknown')
  assert.match(d.pairs[0].reason, /基线/)
  assert.ok(d.trees.some(x => x.changes.some(f => f.stages.includes('已提交')) &&
    x.reasons.some(r => r.includes('未合入'))))
  git(right, 'switch', '--detach')
  const current = await scan(w)
  assert.ok(current.incomplete && current.trees.find(x => x.invalid)?.reasons.length)
})

test('同一路径的索引与工作区分离时，即使磁盘内容相同也不能据此排除冲突', async (t) => {
  const { w, left, right } = await open(t)
  const original = fs.readFileSync(path.join(left, 'orders.csv'))
  write(right, 'orders.csv', 'id,quantity\n')
  write(left, 'orders.csv', 'id,count\n')
  git(left, 'add', 'orders.csv')
  write(left, 'orders.csv', original)
  for (const local of ['未暂存', '未跟踪']) {
    // 仅移除这个隔离样例的索引条目，不改磁盘文件。
    if (local === '未跟踪') git(left, 'update-index', '--force-remove', '--', 'orders.csv')
    const before = evidence(left)
    const report = await scan(w)
    assert.ok(report.trees.some((x) => x.changes.some((f) => f.stages.includes('已暂存') && f.stages.includes(local))))
    assert.equal(report.pairs[0].kind, 'unknown')
    assert.match(report.pairs[0].reason, /索引与工作区/)
    assert.deepEqual(fs.readFileSync(path.join(left, 'orders.csv')), original)
    assert.deepEqual(evidence(left), before)
  }
})

test('Git 索引中的真实未合并项与只读试算结果分开', async (t) => {
  const { w, left, right } = await open(t)
  write(left, 'orders.csv', 'id,quantity\n')
  git(left, 'commit', '-qam', 'one')
  write(right, 'orders.csv', 'id,count\n')
  git(right, 'commit', '-qam', 'two')
  // 仅在本用例的合成工作树预置冲突，产品检查前后不得改变任何索引阶段。
  git(right, 'read-tree', '-m', 'HEAD^', 'HEAD', git(left, 'rev-parse', 'HEAD'))
  const held = git(right, 'ls-files', '-u')
  assert.ok(held)
  const d = await scan(w)
  assert.equal(d.pairs[0].kind, 'unmerged')
  assert.equal(d.trees.find(x => x.unmerged)?.unmerged, 1)
  assert.equal(git(right, 'ls-files', '-u'), held)
})

test('回收预览要求明确结束、无占用、无审批和有效快照；只读子任务不能被单独列为候选', () => {
  const main = { id:'main', type:'repo', rev:3, repo:{dir:'one'}, decisions:[{version:1,hash:'h',label:'已验收'}],
    versions:[{hash:'h', head:'abc', ref:'corvix/task', baseline:'abc'}] }
  const lease = {workspace:'one',generation:0,owner:null}
  const snap = {trees:[{id:'main',rev:3,commit:'abc',baseline:'abc',branch:'corvix/task',reasons:[]}],pairs:[]}
  const reasons = (changes = {}, leases = [lease], pending = [], others = []) =>
    project(snap, [{...main,...changes}, ...others], leases, new Set(pending), '').trees[0].reasons
  assert.deepEqual(reasons(), [])
  assert.match(reasons({nextMessages:[{id:'n',text:'本机'}]}).join(''), /下一轮待发/)
  const consults = (...items) => ({ consults: [{ items }] })
  for (const status of ['sending','unknown'])
    assert.ok(reasons(consults({status})).some(x => x.includes('岗位咨询')))
  assert.deepEqual(reasons(consults({status:'ready'},{status:'failed'},{status:'unknown',checked:2})), [])
  const prep = (...items) => ({ preparations: [{ items }] })
  assert.ok(reasons(prep({ status: 'sending', archived: 1 })).length)
  assert.ok(reasons(prep({ status: 'unknown' }, { status: 'unknown', archived: 2 })).length)
  assert.deepEqual(reasons(prep({ status: 'ready' }, { status: 'unknown', archived: 2 })), [])
  assert.ok(reasons({ ...prep({ status: 'unknown', archived: 2 }), op: { phase: '执行中' } }).length)
  for (const update of [{decisions:[]}, {issue:'异常'}, {rev:4}, {op:{phase:'重启待核实'}}, {preview:{}},
    {handoffs:[{status:'sending'}]}, {handoffs:[{status:'unknown'}]}, {reviews:[{status:'unknown'}]}]) assert.ok(reasons(update).length)
  for (const active of [[], [{...lease, generation: 2}], [{...lease, owner:'held'}]]) assert.ok(reasons({}, active).length)
  assert.ok(reasons({}, [lease], ['main']).length)
  assert.ok(reasons({}, [lease], [], [{id:'child',parentTeam:'main',repo:{dir:'two'},op:{}}]).length)
})

test('完成的干净任务仅可人工复查，外部生成忽略文件后刷新撤销建议', async (t) => {
  const repo = makeRepo(t)
  write(repo, '.gitignore', 'cache/*\n')
  git(repo, 'add', '.gitignore')
  git(repo, 'commit', '-qm', 'ignore')
  const w = harness(t).launch()
  const item = await newTask(w, repo, ['核对样例列名'])
  await w.command('manual', { item: 'C1', verdict: 'pass', reference: '模拟数据', note: '样例检查完成' })
  await w.command('accept')
  const [tree] = (await scan(w)).trees
  assert.deepEqual(tree.reasons, [])
  assert.equal(tree.occupancy, '当前无任务占用')
  write(item.repo.workspace, 'cache/local.txt', '不要删除')
  const changed = (await scan(w)).trees[0]
  assert.ok(changed.reasons.some((s) => s.includes('忽略')))
  assert.equal(fs.readFileSync(path.join(item.repo.workspace, 'cache/local.txt'), 'utf8'), '不要删除')
})

test('普通文件夹不列为受管工作树，不能通过请求指定其他扫描目录', async (t) => {
  const w = harness(t).launch()
  await w.ready()
  const dir = path.join(makeRepo(t), '..', 'plain')
  fs.mkdirSync(dir)
  await w.command('open-repo', { path: dir, plain: true })
  await w.command('new', { item: 'chat', path: dir })
  assert.ok(w.task().repo.plain)
  await w.command('parallel', { action: 'scan', path: makeRepo(t) })
  assert.deepEqual(w.data.parallel.trees, [])
  assert.equal(w.data.parallel.pairs.length, 0)
})

test('新保存的测试标记会从并行结果中及时遮蔽，检查记录不进入任务数据', async (t) => {
  const { w, left, right, h, repo } = await open(t)
  // 避免现有的活动任务轮询将测试文件记入版本，单独测并行核对的缓存。
  await newTask(w, repo)
  const marker = 'test-' + randomUUID()
  for (const dir of [left, right]) write(dir, marker + '.ts', 'fixture')
  const d = await scan(w)
  assert.ok(d.pairs[0].file.includes(marker))
  await w.command('settings', { action: 'save-profile', profile: { name: '模拟', baseUrl: 'https://example.invalid/v1', model: 'check' }, key: marker })
  assert.ok(!JSON.stringify(w.data.parallel).includes(marker))
  await w.close()
  const rebooted = h.launch()
  await rebooted.ready()
  assert.equal(rebooted.data.parallel, undefined)
  assert.ok(!JSON.stringify(await scan(rebooted)).includes(marker))
})

test('工作树被换成目录链接时保留待核实，不跟随替代目录取内容', async (t) => {
  const { w, left, right, a } = await open(t)
  fs.renameSync(left, left + '-moved')
  fs.symlinkSync(right, left, 'dir')
  const d = await scan(w)
  assert.equal(d.trees.find((x) => x.id === a.id).invalid, true)
  assert.equal(d.incomplete, true)
  assert.equal(d.pairs.length, 0)
  assert.ok(fs.lstatSync(left).isSymbolicLink())
})

test('相同路径的二进制属性和不同大小写不能自动判断为无冲突', async (t) => {
  const { w, left, right } = await open(t)
  write(left, '.gitattributes', 'orders.csv -diff\n')
  for (const dir of [left, right]) write(dir, 'orders.csv', '同一份数据')
  write(left, 'src/Value.ts', '1')
  write(right, 'src/value.ts', '1')
  const result = await scan(w)
  assert.equal(result.pairs.length, 2)
  assert.ok(result.pairs.every(p => p.kind === 'unknown'))
})

test('洁净外观下的隐藏索引标志和任务审批同样拦截回收', async (t) => {
  const { w, right, b } = await open(t)
  git(right, 'update-index', '--assume-unchanged', 'orders.csv')
  write(right, 'orders.csv', '未保存的隐藏变化')
  const report = await scan(w)
  assert.ok(report.trees.find(x => x.id === b.id).reasons.some(x => x.includes('跳过检查')))
  await w.command('preview', { item: 'implement' })
  assert.ok(w.data.parallel.stale)
  assert.ok(w.data.parallel.trees.find(x => x.id === b.id).reasons.includes('仍有待确认的操作'))
  const id = w.task().preview.id
  await scan(w)
  assert.equal(w.task().preview.id, id)
  assert.equal(w.task().operations.length, 0)
})
