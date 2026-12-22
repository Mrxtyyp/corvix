// 打开用户的本地仓库，并为每个任务建立隔离工作树。
// 对用户仓库只做一件写操作：登记一个工作树和一个 corvix/ 分支。用户工作区里的文件和其他分支一概不碰。
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { identity, requireThat: guard, GuardError } = require('./repository.cjs')

// 与样例仓库相同的加固：不读用户全局配置，禁用钩子、外部 diff、textconv 和网络协议。
const gitEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/var/empty',
  LC_ALL: 'C',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: '',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1',
}
const MAX_OUTPUT = 8 * 1024 * 1024

function run(dir, args, timeout) {
  return spawnSync(
    '/usr/bin/git',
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
    { cwd: dir, timeout, maxBuffer: MAX_OUTPUT, encoding: 'utf8', env: gitEnv },
  )
}

// ok 列出可以接受的退出码。输出超过上限时明确报错，不拿截断的结果继续核对。
function git(dir, args, { timeout = 15000, ok = [0] } = {}) {
  const r = run(dir, args, timeout)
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
  let real
  try {
    real = fs.realpathSync.native(input)
  } catch {
    throw new GuardError('目录不存在或无法访问')
  }
  guard(fs.statSync(real).isDirectory(), '请选择一个目录')
  const top = run(real, ['rev-parse', '--show-toplevel'], 15000)
  guard(top.status === 0, '这个目录不是 Git 仓库')
  const root = fs.realpathSync.native(top.stdout.trim())
  guard(root === real, '请选择仓库的根目录：' + root)
  const head = git(real, ['rev-parse', '--verify', '-q', 'HEAD'], { ok: [0, 1] }).trim()
  guard(head, '仓库还没有任何提交')
  const branch = git(real, ['symbolic-ref', '--short', '-q', 'HEAD'], { ok: [0, 1] }).trim() || null
  const status = git(real, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'], { timeout: 30000 })
  // 只要 Git 报告了任何状态就算有改动，不靠白名单字母判断（例如类型变化 T 也算）。
  return { path: real, id: identity(real), branch, head, dirty: status.length > 0, dirtyCount: countStatus(status) }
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
  git(source.path, ['worktree', 'add', '--quiet', '-b', branch, dir, baseline], { timeout: 120000 })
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

// 每次批准和派发前核对：工作树仍在原位置、没有被换成链接或另一个目录。
function resolveWorkspace(repo) {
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

module.exports = { git, openRepo, createWorkspace, resolveWorkspace, countStatus, gitEnv }
