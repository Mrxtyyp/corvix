// 打开用户的本地仓库，并为每个任务建立隔离工作树。
// 对用户仓库只做一件写操作：登记一个工作树和一个 corvix/ 分支。用户工作区里的文件和其他分支一概不碰。
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { identity, requireThat: guard, GuardError } = require('./repository.cjs')

// 与样例仓库相同的加固：不读用户全局配置（忽略规则除外，见 excludesFile），禁用钩子、外部 diff、textconv 和网络协议。
const { gitEnv, gitBin, windows, systemEnv, localDrive } = require('./platform.cjs')
const MAX_OUTPUT = 8 * 1024 * 1024

// 仓库自己的 .git/config 也能指定要运行的程序：过滤器（filter.*.clean 等）在 status、diff、add、检出时执行，
// Git 2.54 起还能写钩子（hook.*.command），core.hooksPath 管不到它，一次 git status 就会触发。
// 打开别人给的文件夹不等于同意运行里面的命令，所以先列出来，再用优先级更高的环境配置逐个关掉。
const PROGRAMS = '^(filter\\..*\\.(clean|smudge|process)|hook\\..*\\.(command|event|enabled))$'
// 确认过不会触发过滤器和钩子的命令，不必先列一遍（init 时还没有仓库可查）。没在这里的一律先列。
const PLAIN = new Set(['--version', 'init', 'config', 'rev-parse', 'symbolic-ref', 'show-ref', 'ls-files', 'ls-tree', 'cat-file', 'check-attr', 'merge-base', 'diff-tree', 'commit-tree'])
const MAX_NESTED = 200

// 列出仓库和它已检出的子模块里配置的程序：git status 和 diff 会进到子模块里面再运行一次。
// 列不全就抛错，不带着没关掉的程序继续。
function programs(dir, extra, seen = new Set()) {
  const found = new Set()
  const real = fs.realpathSync.native(dir)
  if (seen.has(real)) return found
  seen.add(real)
  guard(seen.size <= MAX_NESTED, '子模块过多，无法核对其中的 Git 配置')
  const ask = (args, ok) => {
    const r = raw(dir, args, 15000, extra, undefined, 64 * 1024 * 1024)
    guard(!r.error && ok.includes(r.status), '无法核对仓库的 Git 配置 · ' + (r.error?.code || firstLine(r.stderr)))
    return r.stdout.split('\0').filter(Boolean)
  }
  for (const key of ask(['config', '-z', '--name-only', '--get-regexp', PROGRAMS], [0, 1])) found.add(key)
  for (const line of ask(['ls-files', '--stage', '-z'], [0])) {
    if (!line.startsWith('160000 ')) continue
    const sub = path.join(dir, line.slice(line.indexOf('\t') + 1))
    if (fs.existsSync(path.join(sub, '.git'))) for (const key of programs(sub, undefined, seen)) found.add(key)
  }
  return found
}
// 关掉这些程序的环境配置。过滤器清空后按“没有过滤器”处理，文件保持仓库里存的原样。
function disarm(keys) {
  const pairs = new Map()
  for (const key of keys) {
    const name = key.slice(0, key.lastIndexOf('.'))
    if (key.startsWith('hook.')) pairs.set(name + '.enabled', 'false')
    else {
      for (const k of ['clean', 'smudge', 'process']) pairs.set(name + '.' + k, '')
      pairs.set(name + '.required', 'false')
    }
  }
  const env = {}
  let n = 0
  for (const [key, value] of pairs) {
    env['GIT_CONFIG_KEY_' + n] = key
    env['GIT_CONFIG_VALUE_' + n++] = value
  }
  return n ? { ...env, GIT_CONFIG_COUNT: String(n) } : {}
}

// 用户自己的忽略规则（core.excludesFile，没设时是 ~/.config/git/ignore）。不认它，.DS_Store 之类的文件会让
// 用户眼里干净的仓库变成“有未提交改动”，还会被提交进任务分支。只取这一项，全局配置里的别名、程序照旧不读。
const IGNORING = new Set(['status', 'ls-files', 'add'])
const excludes = new Map()
function excludesFile(dir) {
  const home = process.env.CORVIX_USER_HOME
  if (!home) return ''
  const had = excludes.get(dir)
  if (had && Date.now() - had.at < 10000) return had.file
  // 按用户在这个目录里实际生效的设置取，仓库自己的设置优先，和用户直接运行 git status 一致。
  const r = userConfig(dir, home, ['--type=path', '--get', 'core.excludesFile'])
  const file = r.status === 0 ? r.stdout.replace(/\n$/, '') : r.status === 1 ? path.join(home, '.config', 'git', 'ignore') : ''
  if (excludes.size > 200) excludes.clear()
  excludes.set(dir, { at: Date.now(), file })
  return file
}
// 用用户的主目录读 Git 配置。只读配置，不执行别的。
const userConfig = (dir, home, args) =>
  spawnSync(gitBin, ['config', ...args], { cwd: dir, timeout: 5000, encoding: 'utf8', windowsHide: true, env: { ...systemEnv(), PATH: gitEnv.PATH, HOME: home, LC_ALL: 'C' } })

function run(dir, args, timeout, extra, input) {
  let at = 0
  while (args[at] === '-c') at += 2
  if (IGNORING.has(args[at])) {
    const file = excludesFile(dir)
    if (file) return start(dir, ['-c', 'core.excludesFile=' + file, ...args], at + 2, timeout, extra, input)
  }
  return start(dir, args, at, timeout, extra, input)
}
function start(dir, args, at, timeout, extra, input) {
  return raw(dir, args, timeout, PLAIN.has(args[at]) ? extra : { ...extra, ...disarm(programs(dir, extra)) }, input)
}

function raw(dir, args, timeout, extra, input, maxBuffer = MAX_OUTPUT) {
  return spawnSync(
    gitBin,
    [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.quotePath=false',
      '-c',
      'color.ui=false',
      ...args,
    ],
    { windowsHide: true, cwd: dir, input, timeout, maxBuffer, encoding: 'utf8', env: extra ? { ...gitEnv, ...extra } : gitEnv },
  )
}

// ok 列出可以接受的退出码。输出超过上限时明确报错，不拿截断的结果继续核对。
function git(dir, args, { timeout = 15000, ok = [0], env, input } = {}) {
  const r = run(dir, args, timeout, env, input)
  if (r.error?.code === 'ENOBUFS') throw new GuardError('Git 输出超过 8 MB，无法完整核对')
  if (r.error) throw new GuardError('Git 无法运行 · ' + (r.error.code || r.error.message))
  guard(ok.includes(r.status), 'Git 命令失败 · ' + firstLine(r.stderr))
  return r.stdout
}

function firstLine(text) {
  return (text || '').trim().split('\n')[0].slice(0, 200) || '无输出'
}

function openRepo(input) {
  guard(typeof input === 'string' && path.isAbsolute(input) && input.length <= 1024, '请提供仓库的绝对路径')
  if (windows) guard(localDrive(input), '请选择本机磁盘上的项目文件夹')
  let real
  try {
    real = fs.realpathSync.native(input)
  } catch {
    throw new GuardError('目录不存在或无法访问')
  }
  if (windows) guard(localDrive(real), '链接目标必须是本机磁盘上的项目文件夹')
  guard(fs.statSync(real).isDirectory(), '请选择一个目录')
  if (windows) guard(!run(real, ['--version'], 5000).error, '请先安装 Git for Windows 并重开 Corvix')
  const top = run(real, ['rev-parse', '--show-toplevel'], 15000)
  guard(top.status === 0, '这个目录不是 Git 仓库')
  const root = fs.realpathSync.native(top.stdout.trim())
  guard(root === real, '请选择仓库的根目录：' + root)
  const head = git(real, ['rev-parse', '--verify', '-q', 'HEAD'], { ok: [0, 1] }).trim()
  guard(head, '仓库还没有任何提交')
  const branch = git(real, ['symbolic-ref', '--short', '-q', 'HEAD'], { ok: [0, 1] }).trim() || null
  const status = git(real, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { timeout: 30000 })
  // 只要 Git 报告了任何状态就算有改动，不靠白名单字母判断（例如类型变化 T 也算）。
  // 停用的过滤器告诉用户：Git LFS、git-crypt 之类的文件会按仓库里存的原样显示。
  const filters = [...new Set([...programs(real)].filter((k) => k.startsWith('filter.')).map((k) => k.slice(7, k.lastIndexOf('.'))))]
  return { path: real, id: identity(real), branch, head, dirty: status.length > 0, dirtyCount: countStatus(status), ...(filters.length ? { filters } : {}) }
}

// 打开一个不是 Git 仓库（或还没有任何提交）的文件夹：只能对话，不能改代码。对它不做任何写操作。
// 模型会自动读取里面的文件，所以范围太大或属于 Corvix 自己的目录一律不开：根目录、用户主目录及其上级、数据目录。
function openFolder(input, home, dataRoot) {
  guard(typeof input === 'string' && path.isAbsolute(input) && input.length <= 1024, '请提供文件夹的绝对路径')
  if (windows) guard(localDrive(input), '请选择本机磁盘上的项目文件夹')
  let real
  try {
    real = fs.realpathSync.native(input)
  } catch {
    throw new GuardError('目录不存在或无法访问')
  }
  if (windows) guard(localDrive(real), '链接目标必须是本机磁盘上的项目文件夹')
  guard(fs.statSync(real).isDirectory(), '请选择一个目录')
  guard(real !== path.parse(real).root, '不能打开整个磁盘，范围太大。请选择具体的项目文件夹')
  const within = (inner, outer) => {
    const rel = path.relative(outer, inner)
    return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
  }
  const mine = (() => {
    try {
      return fs.realpathSync.native(home)
    } catch {
      return home
    }
  })()
  guard(!within(mine, real), '不能打开整个用户主目录或它的上级目录，范围太大。请选择具体的项目文件夹')
  guard(!within(real, dataRoot) && !within(dataRoot, real), '不能打开 Corvix 自己的数据目录')
  const top0 = path.relative(mine,real).split(path.sep)[0]
  guard(!within(real, mine) || !(top0.startsWith('.') || top0 === 'Library' || (windows && top0.toLowerCase() === 'appdata')), '不能打开主目录里的隐藏目录或资源库，里面多是配置和凭据')
  // 版本库内部：路径里有 .git，或 Git 认得它却没有工作区（裸仓库、单独存放的版本库目录）。
  guard(!real.split(path.sep).some((x) => x.toLowerCase() === '.git'), '这是 Git 仓库的内部目录，不能打开。请选择仓库的根目录')
  if (windows) guard(!run(real, ['--version'], 5000).error, '请先安装 Git for Windows 并重开 Corvix')
  const top = run(real, ['rev-parse', '--show-toplevel'], 15000)
  if (top.status === 0) {
    const root = fs.realpathSync.native(top.stdout.trim())
    guard(root === real, '这个文件夹在一个 Git 仓库里，请选择仓库的根目录：' + root)
    guard(!git(real, ['rev-parse', '--verify', '-q', 'HEAD'], { ok: [0, 1] }).trim(), '这是一个 Git 仓库，请直接打开')
  }
  else guard(run(real, ['rev-parse', '--git-dir'], 15000).status !== 0, '这是 Git 仓库的内部目录，不能打开。请选择仓库的根目录')
  return { path: real, id: identity(real), plain: top.status === 0 ? '这个仓库还没有任何提交' : '这个文件夹不是 Git 仓库', branch: null, head: '', dirty: false, dirtyCount: 0 }
}

// 按 NUL 分隔的记录计数。重命名和复制（R、C）后面还跟一条原路径记录，要跳过。
function countStatus(raw) {
  const records = raw.split('\0')
  let n = 0
  for (let i = 0; i < records.length; i++) {
    if (!records[i]) continue
    n++
    if (/^[RC]|^.[RC]/.test(records[i])) i++
  }
  return n
}

function createWorkspace(source, root, taskId, baseRef = 'HEAD') {
  guard(/^[a-f0-9-]{36}$/.test(taskId), '任务编号无效')
  guard(typeof baseRef === 'string' && /^[\w./@^~-]{1,200}$/.test(baseRef) && !baseRef.startsWith('-'), '基线引用无效')
  const parent = path.join(root, 'worktrees')
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
  const dir = path.join(fs.realpathSync.native(parent), taskId)
  guard(!fs.existsSync(dir), '工作树目录已存在')
  const baseline = git(source.path, ['rev-parse', '--verify', baseRef + '^{commit}']).trim()
  const branch = 'corvix/' + taskId.slice(0, 8)
  const taken = run(source.path, ['show-ref', '--verify', '--quiet', 'refs/heads/' + branch], 15000)
  guard(taken.status === 1, '分支已存在：' + branch)
  // 先登记、再检出：配置可以写成只在某个工作树或分支里生效（includeIf），在新工作树里才列得全。
  git(source.path, ['worktree', 'add', '--quiet', '--no-checkout', '-b', branch, dir, baseline], { timeout: 120000 })
  try {
    git(dir, ['reset', '--hard', '--quiet', '--no-recurse-submodules'], { timeout: 120000 })
  } catch (e) {
    // 检出失败就撤掉刚登记的工作树和分支，都是上面这一步新建的。
    try {
      run(source.path, ['worktree', 'remove', '--force', dir], 60000)
      run(source.path, ['branch', '-D', branch], 15000)
    } catch {}
    throw e
  }
  const workspace = fs.realpathSync.native(dir)
  return {
    source: source.path,
    sourceId: source.id,
    workspace,
    dir: identity(workspace),
    branch,
    baseline,
  }
}

// 读取用户在源仓库里生效的 Git 身份（含全局配置和按目录区分的配置）。只读配置，不执行别的。读不到返回 null。
function author(source, home) {
  const read = (key) => {
    const r = userConfig(source, home, ['--get', key])
    return r.status === 0 ? r.stdout.trim() : ''
  }
  const [name, email] = [read('user.name'), read('user.email')]
  return name && email && !/[<>\n]/.test(name + email) ? { name, email } : null
}

// 把工作树的当前内容算成一个 Git 树对象，不动真正的暂存区。遵守 .gitignore。
// 从真正的暂存区复制一份开始，这样用 git mv 做的大小写改名等不会丢。
function worktreeTree(dir, index) {
  const env = { GIT_INDEX_FILE: index }
  try {
    const real = path.resolve(dir, git(dir, ['rev-parse', '--git-path', 'index']).trim())
    if (fs.existsSync(real)) fs.copyFileSync(real, index, fs.constants.COPYFILE_EXCL)
    else git(dir, ['read-tree', 'HEAD'], { env })
    git(dir, ['add', '-A', '--', '.'], { env, timeout: 60000 })
    return git(dir, ['write-tree'], { env }).trim()
  } finally {
    for (const f of [index, index + '.lock']) fs.rmSync(f, { force: true })
  }
}
const names = (raw) => raw.split('\0').filter(Boolean)
// 树和当前分支头相比，改动了哪些路径（逐字，不合并改名）。
const treeChanges = (dir, tree) => names(git(dir, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', 'HEAD', tree]))
// 改动里的子模块。
const submodules = (dir, files) => {
  const links = new Set(names(git(dir, ['ls-files', '--stage', '-z'])).filter((l) => l.startsWith('160000 ')).map((l) => l.slice(l.indexOf('\t') + 1)))
  return files.filter((f) => links.has(f))
}
// 只改了大小写、Git 按不区分大小写没认出来的文件：按区分大小写再列一遍，多出来的就是。
const caseRenames = (dir) => {
  const list = (flag) => names(git(dir, ['-c', 'core.ignorecase=' + flag, 'ls-files', '--others', '--exclude-standard', '-z']))
  const known = new Set(list('true'))
  return list('false').filter((f) => !known.has(f))
}
// 把一个树提交到任务分支。只动 corvix/ 分支：当前必须在这个分支上，且分支头没有被别人改过。不跑钩子，不签名，不推送。
// 内容和分支头相同时不产生空提交，直接返回分支头。
function commitTree(repo, tree, who, message) {
  const dir = repo.workspace
  guard(/^corvix\/[0-9a-f]{8}$/.test(repo.branch), '不是 Corvix 的任务分支，不能自动提交')
  const ref = git(dir, ['symbolic-ref', '-q', 'HEAD'], { ok: [0, 1] }).trim()
  guard(ref === 'refs/heads/' + repo.branch, '工作树已经不在任务分支 ' + repo.branch + ' 上，不能自动提交')
  const head = git(dir, ['rev-parse', '--verify', 'HEAD']).trim()
  if (git(dir, ['rev-parse', 'HEAD^{tree}']).trim() === tree) return head
  const env = { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email }
  const commit = git(dir, ['commit-tree', tree, '-p', head, '-m', message], { env }).trim()
  // 带上旧值：期间分支头变了就失败，不会盖掉别的提交。
  git(dir, ['update-ref', '-m', 'corvix: 步骤验收', ref, commit, head])
  // 暂存区对齐到新提交，工作树文件一个字节都不动。
  git(dir, ['read-tree', commit])
  git(dir, ['update-index', '-q', '--refresh'], { ok: [0, 1] })
  return commit
}

// 每次批准和派发前核对：工作树仍在原位置、没有被换成链接或另一个目录。
function resolveWorkspace(repo) {
  if (repo.plain) {
    let real
    try {
      real = fs.realpathSync.native(repo.workspace)
    } catch {
      throw new GuardError('文件夹不在原来的位置：' + repo.workspace)
    }
    guard(real === repo.workspace && identity(real) === repo.sourceId, '文件夹已经换成了另一个，不能继续')
    return real
  }
  let real
  try {
    real = fs.realpathSync.native(repo.workspace)
  } catch {
    throw new GuardError('工作树不存在')
  }
  guard(real === repo.workspace && identity(real) === repo.dir, '工作树身份已改变')
  // 工作树的 Git 数据存在源仓库里：源仓库被移走或删除后，这里直接说明原因，不把 Git 的原始报错丢给用户。
  guard(fs.existsSync(path.join(repo.source, '.git')), '源仓库不在原来的位置：' + repo.source)
  return real
}

module.exports = { git, author, worktreeTree, treeChanges, submodules, caseRenames, commitTree, openRepo, openFolder, createWorkspace, resolveWorkspace, countStatus, gitEnv }
