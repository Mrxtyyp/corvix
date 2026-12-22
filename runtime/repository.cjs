const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { base, known } = require('./orders.cjs')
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
const sha = (data) => createHash('sha256').update(data).digest('hex')
class GuardError extends Error {}
function requireThat(ok, reason = '目录身份待核实') {
  if (!ok) throw new GuardError(reason)
}
// 目录身份：inode 加创建时间（纳秒）。不含设备号：macOS 每次开机都可能给同一个卷分配不同的设备号，
// 带上它，重启电脑后所有目录都会被误判成“已被换掉”。
function identity(dir) {
  const s = fs.lstatSync(dir, { bigint: true })
  requireThat(s.isDirectory() && s.uid === BigInt(process.getuid()))
  return [s.ino, s.birthtimeNs].join('-')
}
// 旧版本写下的身份是“设备号-inode-创建时间”，去掉设备号再比较；其他内容原样返回。
function stableId(id) {
  return typeof id === 'string' ? id.replace(/^\d+-(\d+-\d+)$/, '$1') : id
}
function single(file) {
  const stat = fs.lstatSync(file)
  requireThat(
    stat.isFile() && stat.nlink === 1 && stat.size <= 65536 && stat.uid === process.getuid(),
    '文件身份或大小超出样例范围',
  )
  return stat
}
function audit(root, row) {
  const file = path.join(root, 'audit.ndjson')
  if (fs.existsSync(file)) {
    const s = fs.lstatSync(file)
    requireThat(s.isFile() && s.nlink === 1)
  }
  fs.appendFileSync(file, JSON.stringify({ at: Date.now(), by: process.pid, ...row }) + '\n', {
    flag: fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW,
    mode: 0o600,
    flush: true,
  })
}
function git(dir, ...args) {
  const r = spawnSync(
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
    { cwd: dir, timeout: 2000, maxBuffer: 256 * 1024, encoding: 'utf8', env: gitEnv },
  )
  requireThat(r.status === 0 || (args.includes('--no-index') && r.status === 1), '无法核对 Git 基线或索引')
  return r.stdout
}
const lock = '{"name":"order-service","lockfileVersion":3,"packages":{}}\n'
function init(root, id) {
  const dir = path.join(root, 'samples', id)
  fs.mkdirSync(dir, { mode: 0o700 })
  git(dir, 'init', '-q', '-b', 'main', '--template=')
  fs.writeFileSync(dir + '/orders.cjs', base, { flag: 'wx' })
  fs.writeFileSync(dir + '/package-lock.json', lock, { flag: 'wx' })
  git(dir, 'add', '--', 'orders.cjs', 'package-lock.json')
  git(
    dir,
    '-c',
    'user.name=Corvix Fixture',
    '-c',
    'user.email=fixture@localhost.invalid',
    'commit',
    '-qm',
    'Synthetic orders baseline',
  )
  return {
    id,
    dir: identity(dir),
    git: identity(dir + '/.git'),
    config: sha(fs.readFileSync(dir + '/.git/config')),
    baseline: git(dir, 'rev-parse', 'HEAD').trim(),
  }
}
function resolve(root, repo, alias = false) {
  requireThat(/^[a-f0-9-]{36}$/.test(repo.id))
  const target = path.join(root, 'samples', repo.id)
  requireThat(
    fs.realpathSync.native(target) === target &&
      identity(target) === repo.dir &&
      identity(target + '/.git') === repo.git,
  )
  const real = fs.realpathSync.native(alias ? root + '/alias-' + repo.id : target)
  requireThat(real === target && identity(real) === repo.dir)
  return real
}
// 专用小仓只允许平铺文本和受控 Git 元数据。禁用用户 Git 配置、外部 diff、过滤器和钩子。
function stamp(root, repo) {
  const dir = resolve(root, repo)
  const files = fs
    .readdirSync(dir)
    .filter((name) => name !== '.git')
    .sort()
  requireThat(
    files.length <= 20 && files.every((n) => /^[\w][\w. -]{0,89}$/.test(n)),
    '路径超出样例范围。限 20 个平铺文件，名称以英文字母、数字或下划线开头，可含空格、点和短横线，最多 90 字符。',
  )
  const meta = fs.readdirSync(dir + '/.git', { recursive: true, withFileTypes: true })
  requireThat(
    meta.length < 300 &&
      meta.every(
        (e) =>
          (e.isDirectory() || e.isFile()) &&
          !['alternates', 'commondir', 'config.worktree', 'attributes', 'modules', 'worktrees'].includes(
            e.name,
          ),
      ),
    'Git 元数据异常',
  )
  single(dir + '/.git/config')
  requireThat(sha(fs.readFileSync(dir + '/.git/config')) === repo.config, 'Git 配置已变更')
  const entries = files.map((n) => [n, single(dir + '/' + n).mode, sha(fs.readFileSync(dir + '/' + n))])
  const fingerprint = meta
    .filter((e) => e.isFile())
    .map((e) => {
      const key = path.join(e.parentPath, e.name)
      single(key)
      return [key.slice(dir.length), sha(fs.readFileSync(key))]
    })
    .sort()
  return { dir, files, entries, marker: sha(JSON.stringify([entries, fingerprint])) }
}
function inspect(root, repo, criteria) {
  const { dir, files, entries, marker } = stamp(root, repo)
  const ref = git(dir, 'symbolic-ref', '--short', 'HEAD').trim()
  const head = git(dir, 'rev-parse', '--verify', 'HEAD').trim()
  const diff = []
  function add(layer, raw) {
    for (const part of raw.split(/(?=^diff --git )/m).filter(Boolean)) {
      const file = part.split('\n')[0].split(' b/').pop()
      diff.push({ layer, file, text: part })
    }
  }
  const opt = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames']
  if (head !== repo.baseline) add('已提交', git(dir, 'diff', ...opt, repo.baseline, head, '--'))
  add('已暂存', git(dir, 'diff', ...opt, '--cached', head, '--'))
  add('未暂存', git(dir, 'diff', ...opt, '--'))
  const extra = git(dir, 'ls-files', '--others', '-z').split('\0').filter(Boolean)
  for (const n of extra) {
    requireThat(files.includes(n))
    add('未跟踪', git(dir, 'diff', ...opt, '--no-index', '--', '/dev/null', n))
  }
  const index = git(dir, 'ls-files', '--stage', '-z')
  const code = files.includes('orders.cjs') ? fs.readFileSync(dir + '/orders.cjs', 'utf8') : ''
  const hash = sha(JSON.stringify({ criteria, baseline: repo.baseline, ref, head, index, entries, diff }))
  requireThat(stamp(root, repo).marker === marker, '扫描期间现场改变')
  return {
    hash,
    marker,
    ref,
    head,
    diff,
    criteria,
    code: sha(code),
    known: known.includes(code),
    clean:
      code === base &&
      !diff.length &&
      head === repo.baseline &&
      ref === 'main' &&
      files.length === 2 &&
      files.includes('package-lock.json') &&
      fs.readFileSync(dir + '/package-lock.json', 'utf8') === lock,
  }
}
module.exports = { init, inspect, stamp, resolve, audit, sha, identity, stableId, requireThat, GuardError }
