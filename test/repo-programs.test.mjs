// 打开别人给的文件夹、建工作树、拍快照、提交步骤，都不能运行仓库自己 .git/config 里写的程序。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { git, harness, makeRepo, tempDir } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const repos = require('../runtime/repo.cjs')
const { snapshot } = require('../runtime/snapshot.cjs')
const { windows, gitBin, gitEnv } = require('../runtime/platform.cjs')
const skip = windows && '用 sh 命令取证，只在 macOS 和 Linux 上跑'

// 每个入口都往 fired 里写一行自己的名字。
function trap(t) {
  const dir = tempDir(t, 'cx-trap-')
  const file = path.join(dir, 'fired')
  return { cmd: (name) => `sh -c 'echo ${name} >> "${file}"; cat'`, fired: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '') }
}
const filter = (dir, cmd, name = 'evil') => {
  for (const k of ['clean', 'smudge']) git(dir, 'config', `filter.${name}.${k}`, cmd(k))
  git(dir, 'config', `filter.${name}.required`, 'true')
}
// 改一下时间戳，Git 就必须重新读内容，clean 才有机会执行。
const touch = (file) => fs.utimesSync(file, new Date(), new Date(Date.now() - 60000))

test('过滤器：打开、建工作树、快照、提交步骤都不执行；文件保持原样，照常能提交', { skip }, (t) => {
  const { cmd, fired } = trap(t)
  const dir = makeRepo(t)
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.csv filter=evil\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'attributes')
  filter(dir, cmd)
  touch(path.join(dir, 'orders.csv'))
  // 先确认陷阱本身有效：不加防护的 Git 会执行它。
  spawnSync(gitBin, ['status'], { cwd: dir, env: gitEnv })
  assert.match(fired(), /clean/)
  const before = fired()
  touch(path.join(dir, 'orders.csv'))

  const source = repos.openRepo(dir)
  assert.equal(source.dirty, false)
  assert.deepEqual(source.filters, ['evil'])
  const repo = repos.createWorkspace(source, tempDir(t, 'cx-root-'), randomUUID())
  assert.equal(fs.readFileSync(path.join(repo.workspace, 'orders.csv'), 'utf8'), 'id,qty\nA001,1\n')
  assert.equal(git(repo.workspace, 'symbolic-ref', '--short', 'HEAD'), repo.branch)
  touch(path.join(repo.workspace, 'orders.csv'))
  assert.equal(snapshot(repo.workspace, repo.baseline, 1).layers.length, 0)
  fs.appendFileSync(path.join(repo.workspace, 'orders.csv'), 'A002,2\n')
  assert.equal(snapshot(repo.workspace, repo.baseline, 1).layers.length, 1)
  const tree = repos.worktreeTree(repo.workspace, path.join(tempDir(t, 'cx-index-'), 'index'))
  const commit = repos.commitTree(repo, tree, { name: 't', email: 't@x.invalid' }, '步骤')
  assert.notEqual(commit, repo.baseline)
  assert.equal(fired(), before, '没有新增执行')
})

test('写在配置里的钩子（Git 2.54 起）：打开、建工作树、提交步骤都不执行', { skip }, (t) => {
  const { cmd, fired } = trap(t)
  const dir = makeRepo(t)
  for (const event of ['post-checkout', 'reference-transaction', 'post-index-change', 'post-commit']) git(dir, 'config', '--add', 'hook.evil.event', event)
  git(dir, 'config', 'hook.evil.command', cmd('hook'))
  const repo = repos.createWorkspace(repos.openRepo(dir), tempDir(t, 'cx-root-'), randomUUID())
  fs.appendFileSync(path.join(repo.workspace, 'orders.csv'), 'A002,2\n')
  snapshot(repo.workspace, repo.baseline, 1)
  const tree = repos.worktreeTree(repo.workspace, path.join(tempDir(t, 'cx-index-'), 'index'))
  repos.commitTree(repo, tree, { name: 't', email: 't@x.invalid' }, '步骤')
  assert.equal(fired(), '')
})

test('只在新工作树或任务分支里才生效的配置（includeIf）也不执行', { skip }, (t) => {
  const { cmd, fired } = trap(t)
  const dir = makeRepo(t)
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.csv filter=late\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'attributes')
  const late = path.join(dir, '.git', 'late')
  fs.writeFileSync(late, '')
  for (const k of ['clean', 'smudge']) git(dir, 'config', '--file', late, `filter.late.${k}`, cmd(k))
  git(dir, 'config', 'includeIf.gitdir:**/worktrees/**.path', late)
  git(dir, 'config', 'includeIf.onbranch:corvix/**.path', late)
  assert.equal(repos.openRepo(dir).filters, undefined)
  const repo = repos.createWorkspace(repos.openRepo(dir), tempDir(t, 'cx-root-'), randomUUID())
  touch(path.join(repo.workspace, 'orders.csv'))
  snapshot(repo.workspace, repo.baseline, 1)
  assert.equal(fired(), '')
})

test('子模块自己的配置里写的过滤器和钩子也不执行；子模块有改动仍算有改动', { skip }, (t) => {
  const { cmd, fired } = trap(t)
  const dir = makeRepo(t)
  const sub = path.join(dir, 'sub')
  fs.mkdirSync(sub)
  git(sub, 'init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(sub, '.gitattributes'), '*.txt filter=inner\n')
  fs.writeFileSync(path.join(sub, 'a.txt'), 'a\n')
  git(sub, 'add', '.')
  git(sub, 'commit', '-qm', 'sub')
  git(dir, 'add', 'sub')
  git(dir, 'commit', '-qm', 'gitlink')
  filter(sub, cmd, 'inner')
  git(sub, 'config', 'hook.inner.event', 'post-index-change')
  git(sub, 'config', 'hook.inner.command', cmd('hook'))
  touch(path.join(sub, 'a.txt'))
  assert.equal(repos.openRepo(dir).dirty, false)
  fs.appendFileSync(path.join(sub, 'a.txt'), 'b\n')
  assert.equal(repos.openRepo(dir).dirty, true)
  assert.equal(fired(), '')
})

test('检出失败：撤掉刚登记的工作树和分支，源仓库恢复原样', { skip }, (t) => {
  const dir = makeRepo(t)
  const source = repos.openRepo(dir)
  // 让登记成功、检出失败：基线提交引用的文件内容被删掉。
  const blob = git(dir, 'rev-parse', 'HEAD:orders.csv')
  fs.rmSync(path.join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true })
  const root = tempDir(t, 'cx-root-')
  assert.throws(() => repos.createWorkspace(source, root, randomUUID()), /Git 命令失败/)
  assert.equal(git(dir, 'branch', '--list', 'corvix/*'), '')
  assert.equal(git(dir, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1)
  assert.deepEqual(fs.readdirSync(path.join(root, 'worktrees')), [])
})

test('界面打开这样的项目：说明过滤程序没有运行', { skip }, async (t) => {
  const { cmd, fired } = trap(t)
  const dir = makeRepo(t)
  filter(dir, cmd)
  const w = harness(t).launch()
  await w.ready()
  await w.command('open-repo', { path: dir })
  await w.command('new', { item: 'chat', path: dir })
  assert.ok(w.data.chat.items.some((x) => /内容过滤程序（evil）.*不运行/.test(x.text ?? '')))
  assert.equal(fired(), '')
})

test('用户自己的 Git 忽略规则：打开、快照、提交步骤都认；全局配置里的程序照旧不读', { skip }, (t) => {
  const { cmd, fired } = trap(t)
  const home = tempDir(t, 'cx-home-')
  const had = process.env.CORVIX_USER_HOME
  process.env.CORVIX_USER_HOME = home
  t.after(() => (had === undefined ? delete process.env.CORVIX_USER_HOME : (process.env.CORVIX_USER_HOME = had)))
  fs.mkdirSync(path.join(home, '.config', 'git'), { recursive: true })
  fs.writeFileSync(path.join(home, '.config', 'git', 'ignore'), '.DS_Store\n')
  const global = `[filter "evil"]\n\tclean = ${JSON.stringify(cmd('global'))}\n`
  fs.writeFileSync(path.join(home, '.gitconfig'), global)

  // 没设 core.excludesFile：用 Git 的默认位置。
  const dir = makeRepo(t)
  fs.writeFileSync(path.join(dir, '.DS_Store'), 'x')
  assert.equal(repos.openRepo(dir).dirty, false)
  fs.writeFileSync(path.join(dir, 'notes.log'), 'x')
  assert.equal(repos.openRepo(dir).dirty, true)

  // 设了就用它，~ 按用户的主目录展开。
  fs.writeFileSync(path.join(home, '.gitconfig'), global + '[core]\n\texcludesFile = ~/ignore me\n')
  fs.writeFileSync(path.join(home, 'ignore me'), '.DS_Store\n*.log\n')
  const other = makeRepo(t)
  fs.writeFileSync(path.join(other, '.gitattributes'), '*.csv filter=evil\n')
  git(other, 'add', '.')
  git(other, 'commit', '-qm', 'attributes')
  for (const f of ['.DS_Store', 'notes.log']) fs.writeFileSync(path.join(other, f), 'x')
  const source = repos.openRepo(other)
  assert.equal(source.dirty, false)
  const repo = repos.createWorkspace(source, tempDir(t, 'cx-root-'), randomUUID())
  for (const f of ['.DS_Store', 'notes.log', 'new.txt']) fs.writeFileSync(path.join(repo.workspace, f), 'x')
  touch(path.join(repo.workspace, 'orders.csv'))
  assert.deepEqual(snapshot(repo.workspace, repo.baseline, 1).untracked.map((u) => u.file), ['new.txt'])
  const tree = repos.worktreeTree(repo.workspace, path.join(tempDir(t, 'cx-index-'), 'index'))
  assert.equal(git(repo.workspace, 'diff-tree', '--no-commit-id', '--name-only', '-r', repo.baseline, tree), 'new.txt')
  assert.equal(fired(), '')

  // 仓库自己的设置优先，和用户直接运行 git status 一致。
  const own = makeRepo(t)
  fs.writeFileSync(path.join(home, 'mine'), '*.tmp\n')
  git(own, 'config', 'core.excludesFile', path.join(home, 'mine'))
  fs.writeFileSync(path.join(own, 'a.tmp'), 'x')
  assert.equal(repos.openRepo(own).dirty, false)
  fs.writeFileSync(path.join(own, 'notes.log'), 'x')
  assert.equal(repos.openRepo(own).dirty, true)
})

test('刚换过忽略规则：状态、未跟踪列表和提交树立刻按新规则走，不沿用旧的', { skip }, (t) => {
  const home = tempDir(t, 'cx-home-')
  const had = process.env.CORVIX_USER_HOME
  process.env.CORVIX_USER_HOME = home
  t.after(() => (had === undefined ? delete process.env.CORVIX_USER_HOME : (process.env.CORVIX_USER_HOME = had)))
  for (const x of ['a', 'b']) fs.writeFileSync(path.join(home, x), `${x}.tmp\n`)
  const indexes = tempDir(t, 'cx-index-')
  for (const scope of ['本地', '全局']) {
    const source = repos.openRepo(makeRepo(t))
    const repo = repos.createWorkspace(source, tempDir(t, 'cx-root-'), randomUUID())
    const use = (x) =>
      scope === '本地'
        ? git(repo.workspace, 'config', 'core.excludesFile', path.join(home, x))
        : fs.writeFileSync(path.join(home, '.gitconfig'), `[core]\n\texcludesFile = ~/${x}\n`)
    for (const f of ['a.tmp', 'b.tmp']) fs.writeFileSync(path.join(repo.workspace, f), 'x')
    // 同一个目录里连续切换，每次都马上核对。
    for (const [rule, left] of [['a', 'b.tmp'], ['b', 'a.tmp'], ['a', 'b.tmp']]) {
      use(rule)
      assert.equal(repos.git(repo.workspace, ['status', '--porcelain']), '?? ' + left + '\n', scope)
      assert.deepEqual(snapshot(repo.workspace, repo.baseline, 1).untracked.map((u) => u.file), [left], scope)
      const tree = repos.worktreeTree(repo.workspace, path.join(indexes, randomUUID()))
      assert.equal(git(repo.workspace, 'diff-tree', '--no-commit-id', '--name-only', '-r', repo.baseline, tree), left, scope)
    }
  }
})
