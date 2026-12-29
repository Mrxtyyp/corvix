// 仅按用户请求在后台线程核查调度器登记的 Git 工作树。不给线程传任务正文、密钥或可执行指令。
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { parentPort, workerData } = require('node:worker_threads')
const { git, gitEnv, resolveWorkspace } = require('./repo.cjs')
const { identity, sha, requireThat: guard } = require('./repository.cjs')
const { excludedDir, excludedFile } = require('./agent-tools.cjs')
const { compare } = require('./parallel-compare.cjs')

const MAX_FILES = 2000
const MAX_PAIRS = 100
const MAX_BYTES = 256 * 1024
const nul = (s) => s.split('\0').filter(Boolean)
const exact = { env: { GIT_LITERAL_PATHSPECS: '1' } }
const read = (dir, ...args) => git(dir, args, { ...exact, timeout: 5000 })
const hash = (s) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s)
const head = (dir) => read(dir, 'rev-parse', '--verify', 'HEAD').trim()
const common = (dir) => fs.realpathSync.native(path.resolve(dir, read(dir, 'rev-parse', '--git-common-dir').trim()))
const conflicts = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
// 只试算已知文本类型。任意可打印字节也可能来自二进制协议。
const textFile = (name) => /^(?:Makefile|Dockerfile|README|LICENSE|CHANGELOG|\.gitignore|\.gitattributes)$/i.test(path.basename(name)) ||
  /\.(?:[cm]?[jt]sx?|json[cl]?|mdx?|txt|csv|tsv|html?|css|s[ac]ss|less|xml|vue|svelte|py|go|rs|java|kt|swift|m|mm|cs|c|cpp|h|hpp|sql|ya?ml|toml|ini|sh|bash|rb|php|dart|properties|gradle|graphql|proto)$/i.test(name)
const privateName = (file) => file.split('/').some((s) => excludedDir(s) || excludedFile(s))
const validPath = (file) => file.length <= 1024 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufffd\\]/.test(file) &&
  file.split('/').every((s) => s && s !== '.' && s !== '..' && s.toLowerCase() !== '.git')

// 只读取明确列在交集中的普通文件，不跟随中间目录或最终文件的链接。
function current(dir, file) {
  const full = path.join(dir, file)
  try {
    guard(fs.realpathSync.native(full) === full)
    const s = require('./platform.cjs').fileStat(full, { bigint: true })
    guard(s.isFile() && s.nlink === 1n && s.size <= BigInt(MAX_BYTES))
    const fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const now = () => fs.fstatSync(fd, { bigint: true })
      const same = (v) => v.dev === s.dev && v.ino === s.ino && v.size === s.size && v.ctimeNs === s.ctimeNs && v.isFile()
      guard(same(now()))
      const data = Buffer.alloc(Number(s.size))
      guard(fs.readSync(fd, data, 0, data.length, 0) === data.length && same(now()))
      return data
    } finally { fs.closeSync(fd) }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    // 断链或路径中途被替换，不能当作删除。
    let p = dir
    for (const part of file.split('/')) {
      p = path.join(p, part)
      const s = fs.lstatSync(p, { throwIfNoEntry: false })
      if (!s) return null
      guard(!s.isSymbolicLink())
    }
    throw e
  }
}

function original(dir, baseline, file) {
  const raw = read(dir, 'ls-tree', '-z', '-l', baseline, '--', file)
  if (!raw) return null
  const [mode, type, oid, size] = raw.slice(0, raw.indexOf('\t')).split(/\s+/)
  guard(/^100(644|755)$/.test(mode) && type === 'blob' && hash(oid) && Number(size) <= MAX_BYTES)
  const r = spawnSync(require('./platform.cjs').gitBin, ['cat-file', 'blob', oid], { windowsHide: true, cwd: dir, env: gitEnv, maxBuffer: MAX_BYTES, timeout: 5000 })
  guard(!r.error && r.status === 0 && r.stdout.length === Number(size))
  return r.stdout
}

function inspect({ id, repo }, root) {
  guard(/^[0-9a-f-]{36}$/.test(id) && hash(repo.baseline))
  guard(repo.workspace === path.join(root, 'worktrees', id) && repo.branch === 'corvix/' + id.slice(0, 8))
  const dir = resolveWorkspace(repo)
  const source = repo.source
  guard(fs.realpathSync.native(source) === source && identity(source) === repo.sourceId)
  const gitRoot = common(source)
  guard(gitRoot === common(dir) && path.normalize(read(dir, 'rev-parse', '--show-toplevel').trim()) === dir)
  guard(path.normalize(read(source, 'rev-parse', '--show-toplevel').trim()) === source)
  const gitDir = path.normalize(read(dir, 'rev-parse', '--absolute-git-dir').trim())
  guard(path.dirname(gitDir) === path.join(gitRoot, 'worktrees') && fs.realpathSync.native(gitDir) === gitDir)
  const link = path.join(gitDir, 'gitdir')
  const marker = fs.lstatSync(link)
  guard(marker.isFile() && marker.size <= 8192)
  guard(fs.realpathSync.native(path.resolve(gitDir, fs.readFileSync(link, 'utf8').trim())) === path.join(dir, '.git'))
  const ref = read(dir, 'symbolic-ref', '-q', 'HEAD').trim()
  guard(ref === 'refs/heads/' + repo.branch)
  // git status 可能运行本地配置的 clean 过滤器。发现外部程序就不对该工作树做推断。
  const filters = git(dir, ['config', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process)$'], { ok: [0, 1] })
  guard(!filters)
  const commit = head(dir)
  const sourceHead = head(source)
  guard(hash(commit) && hash(sourceHead))
  const reasons = []
  if (!git(source, ['symbolic-ref', '-q', 'HEAD'], { ok: [0, 1] }).startsWith('refs/heads/')) reasons.push('来源仓库未在本地分支上')
  const ancestor = (a, b) => git(dir, ['merge-base', a, b], { ok: [0, 1], timeout: 5000 }).trim() === a
  const diverged = commit !== repo.baseline && !ancestor(repo.baseline, commit)
  if (diverged) reasons.push('任务分支偏离创建基线')
  if (commit !== sourceHead && !ancestor(commit, sourceHead)) reasons.push('当前提交未合入来源 HEAD')
  for (const name of ['locked', 'index.lock', 'MERGE_HEAD', 'REBASE_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START']) {
    if (fs.lstatSync(path.join(gitDir, name), { throwIfNoEntry: false })) {
      reasons.push(name === 'locked' ? 'Git 工作树已锁定' : 'Git 操作尚未完成')
      break
    }
  }
  const index = nul(read(dir, 'ls-files', '-v', '--stage', '-z'))
  const indexHash = sha(index.map((row) => row.slice(2) + '\0').join(''))
  const special = index.some((s) => /^[a-zS] |^. 160000 /.test(s))
  if (special) reasons.push('包含子模块或跳过检查的索引项')
  const files = new Map()
  function add(file, stage) {
    guard(validPath(file))
    if (!files.has(file)) files.set(file, new Set())
    files.get(file).add(stage)
    guard(files.size <= MAX_FILES)
  }
  if (repo.baseline !== commit) {
    for (const file of nul(read(dir, 'diff-tree', '--no-ext-diff', '--no-textconv', '--no-renames', '-r', '--name-only', '-z', repo.baseline, commit)))
      add(file, '已提交')
  }
  let dirty = 0, ignored = 0, unmerged = 0
  const status = nul(read(dir, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=all'))
  for (const item of status) {
    const xy = item.slice(0, 2)
    const file = item.slice(3)
    if (xy === '!!') { ignored++; continue }
    dirty++
    if (conflicts.has(xy)) { add(file, '未解决'); unmerged++ }
    else if (xy === '??') add(file, '未跟踪')
    else {
      guard(/^[ MTAD]{2}$/.test(xy) && xy !== '  ')
      if (xy[0] !== ' ') add(file, '已暂存')
      if (xy[1] !== ' ') add(file, '未暂存')
    }
  }
  if (unmerged) reasons.push('Git 仍有未解决冲突')
  if (dirty) reasons.push('有未提交或未跟踪的变更')
  if (ignored) reasons.push('存在 Git 忽略的本地内容')
  guard(commit === head(dir) && sourceHead === head(source) && resolveWorkspace(repo) === dir)
  guard(read(dir, 'symbolic-ref', '-q', 'HEAD').trim() === ref && indexHash === sha(read(dir, 'ls-files', '--stage', '-z')))
  const changes = [...files].map(([file, stages]) => ({ file, stages: [...stages] }))
  return { id, commit, sourceHead, baseline: repo.baseline, branch: repo.branch, changes, dirty, ignored, unmerged, reasons, diverged, special,
    group: sha(gitRoot + '\0' + identity(gitRoot)), name: path.basename(gitRoot) === '.git' ? path.basename(path.dirname(gitRoot)) : path.basename(source) }
}

function checkPair(a, b, dirs, root) {
  const unknown = (reason) => ({ kind: 'unknown', reason })
  const file = a.change.file
  if (a.change.stages.includes('未解决') || b.change.stages.includes('未解决'))
    return { kind: 'unmerged', reason: 'Git 索引存在未合并项' }
  // 同时存在两层本地变化时，不能用最终磁盘内容替暂存结果下结论。
  if ([a, b].some(({ change: { stages } }) => stages.includes('已暂存') &&
    (stages.includes('未暂存') || stages.includes('未跟踪'))))
    return unknown('索引与工作区内容不一致，请分别核对')
  if (file !== b.change.file) return unknown('路径大小写或 Unicode 形式不同')
  if (a.tree.baseline !== b.tree.baseline) return unknown('基线不同，请先核对共同祖先')
  if (a.tree.diverged || b.tree.diverged) return unknown('分支偏离创建基线')
  if (a.tree.special || b.tree.special) return unknown('包含特殊或被忽略的索引项')
  if (privateName(file)) return unknown('敏感或排除路径，不读取内容')
  if (!textFile(file)) return unknown('未确认是文本文件，仅提示路径重叠')
  try {
    const [left, right] = [a, b].map(({ tree }) => dirs.get(tree.id))
    for (const dir of [left, right]) {
      const attr = nul(read(dir, 'check-attr', '-z', 'diff', 'merge', 'filter', 'working-tree-encoding', 'eol', '--', file))
      if (attr.length !== 15 || attr.some((s, i) => i % 3 === 2 && s !== 'unspecified')) return unknown('使用自定义 Git 属性')
    }
    return compare(original(left, a.tree.baseline, file), current(left, file), current(right, file), root)
  } catch {
    return unknown('文件过大、不是普通文件或检查时发生变化')
  }
}

// 工作树信息与交集分开返回，避免在 IPC 中夹带原文、绝对目录或 Git 的 stderr。
function scan(tasks, root) {
  const trees = [], dirs = new Map(), byFile = new Map(), pairs = []
  const deadline = Date.now() + 30000
  let count = 0
  let partial = false
  for (const task of tasks) {
    let tree
    try {
      guard(Date.now() < deadline)
      tree = inspect(task, root)
      tree.rev = task.rev
      count += tree.changes.length
      guard(count <= 5000)
    } catch {
      trees.push({ id: task.id, rev: task.rev, reasons: ['目录、分支或 Git 状态无法核实'], changes: [], invalid: true })
      continue
    }
    dirs.set(tree.id, task.repo.workspace)
    for (const change of tree.changes) {
      const key = tree.group + ':' + change.file.normalize('NFC').toLowerCase()
      if (!byFile.has(key)) byFile.set(key, [])
      byFile.get(key).push({ tree, change })
    }
    trees.push(tree)
  }
  for (const group of byFile.values()) {
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i], b = group[j]
        if (a.tree.id === b.tree.id) continue
        if (pairs.length === MAX_PAIRS || Date.now() >= deadline) { partial = true; break }
        pairs.push({ a: a.tree.id, b: b.tree.id, file: a.change.file, other: b.change.file, ...checkPair(a, b, dirs, root) })
      }
      if (partial) break
    }
    if (partial) break
  }
  for (const tree of trees) for (const change of tree.changes) if (privateName(change.file)) change.file = '（排除路径）'
  for (const pair of pairs) if (privateName(pair.file) || privateName(pair.other)) pair.file = pair.other = '（排除路径）'
  return { trees, pairs, partial }
}

module.exports = { scan }
if (parentPort) parentPort.postMessage(scan(workerData.tasks, workerData.root))
