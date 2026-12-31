// 给任务工作树拍快照。快照哈希是“版本”的唯一依据：批准、复核和人工证据都绑定在哈希上，哈希一变就属于旧版本。
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { git } = require('./repo.cjs')
const { requireThat: guard } = require('./repository.cjs')

const sha = (data) => createHash('sha256').update(data).digest('hex')
// 子模块里有没提交的改动也要显示出来，不受仓库自己的忽略设置影响。
const DIFF_OPTIONS = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--ignore-submodules=none']
// 新文件超过 1 MB 不生成差异正文（不进复核材料），但仍参与版本判断。
const MAX_UNTRACKED = 1024 * 1024
// 不超过 16 MB 的新文件按完整内容算摘要；更大的文件按大小、修改时间、变更时间和 inode 算摘要，任何写入都会改变它们。
const MAX_CONTENT_HASH = 16 * 1024 * 1024
// 存进任务记录的差异正文上限。哈希按完整正文计算，展示时超出部分截断并标明。
const MAX_STORED = 2 * 1024 * 1024

// 文件路径取自 Git 的 NUL 分隔列表，不从差异头里截取，避免“目录名含 ' b/'”之类的路径被截错。
// 列表与差异块按同一顺序一一对应，数量对不上就拒绝核实。
function layer(dir, name, args, into) {
  const files = git(dir, ['diff', ...DIFF_OPTIONS, '--name-only', '-z', ...args]).split('\0').filter(Boolean)
  const parts = git(dir, ['diff', ...DIFF_OPTIONS, ...args]).split(/(?=^diff --git )/m).filter(Boolean)
  guard(files.length === parts.length, '差异与文件列表对不上，无法核实当前版本')
  files.forEach((file, i) => into.push({ layer: name, file, bytes: Buffer.byteLength(parts[i]), text: parts[i] }))
}

function fileDigest(full, stat) {
  if (stat.size <= MAX_CONTENT_HASH) return { sha: sha(fs.readFileSync(full)), basis: 'content' }
  const sig = [stat.size, stat.mtimeNs, stat.ctimeNs, stat.ino].join(':')
  return { sha: sha('stat:' + sig), basis: 'stat' }
}

// 新文件的差异正文，格式和 git diff --no-index /dev/null <文件> 相同。自己生成，不为每个文件启动一次 git：
// 几百个新文件时逐个启动要好几秒，后台又会反复扫，界面会一直卡住。正文和摘要取自同一次读到的内容。
// 名称里的引号、反斜杠和控制字符按 git 的写法转义；两个 Unicode 换行符也转义，免得被当成换行。其他文字保持原样。
const ESCAPES = { 7: 'a', 8: 'b', 9: 't', 10: 'n', 11: 'v', 12: 'f', 13: 'r', 34: '"', 92: '\\' }
const octal = (c) => [...Buffer.from(c)].map((b) => '\\' + b.toString(8).padStart(3, '0')).join('')
function quoted(name) {
  const out = name.replace(/["\\\x00-\x1f\x7f\u2028\u2029]/g, (c) => (ESCAPES[c.charCodeAt(0)] ? '\\' + ESCAPES[c.charCodeAt(0)] : octal(c)))
  return out === name ? name : '"' + out + '"'
}
// binary：仓库的 .gitattributes 把它标成二进制（或不显示差异），和 git 一样只留一行提示。
function newFileDiff(file, buf, executable, binary = false) {
  const name = (p) => quoted(p + file)
  const blob = createHash('sha1').update('blob ' + buf.length + '\0').update(buf).digest('hex').slice(0, 7)
  const head = `diff --git ${name('a/')} ${name('b/')}\nnew file mode ${executable ? 100755 : 100644}\nindex 0000000..${blob}\n`
  if (!buf.length) return head
  if (binary || buf.subarray(0, 8000).includes(0)) return head + `Binary files /dev/null and ${name('b/')} differ\n`
  const lines = buf.toString('utf8').split('\n')
  const ended = lines.at(-1) === ''
  if (ended) lines.pop()
  // 名称里有空格时，git 会在 +++ 行末尾加一个制表符。
  const tab = file.includes(' ') ? '\t' : ''
  return head + `--- /dev/null\n+++ ${name('b/')}${tab}\n@@ -0,0 +1${lines.length > 1 ? ',' + lines.length : ''} @@\n+${lines.join('\n+')}\n${ended ? '' : '\\ No newline at end of file\n'}`
}

// 一次问完所有新文件的 diff 属性。输出是 名称、属性名、值 三个一组。
function binaryByAttribute(dir, files) {
  if (!files.length) return new Set()
  const out = git(dir, ['check-attr', '-z', '--stdin', 'diff'], { input: files.join('\0') + '\0' }).split('\0')
  const set = new Set()
  for (let i = 0; i + 2 < out.length; i += 3) if (out[i + 2] === 'unset') set.add(out[i])
  return set
}

function snapshot(dir, baseline, criteria) {
  const head = git(dir, ['rev-parse', '--verify', 'HEAD']).trim()
  const ref = git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], { ok: [0, 1] }).trim()
  const layers = []
  if (head !== baseline) layer(dir, '已提交', [baseline, head, '--'], layers)
  layer(dir, '已暂存', ['--cached', head, '--'], layers)
  layer(dir, '未暂存', ['--'], layers)
  // 只列未被 .gitignore 排除的新文件。非普通文件只记名称；所有普通文件都参与版本判断。
  const fresh = git(dir, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean)
  const binary = binaryByAttribute(dir, fresh)
  const untracked = fresh
    .map((file) => {
      const full = path.join(dir, file)
      const stat = fs.lstatSync(full, { bigint: true })
      const bytes = Number(stat.size)
      // 链接按它指向哪里判断版本：换了目标就是新版本。只读链接本身，不跟过去读文件。
      // 目标原文只用于判断和提交前检查；留档和显示的文字在 version 里遮蔽后生成。
      if (stat.isSymbolicLink()) {
        const raw = fs.readlinkSync(full, { encoding: 'buffer' })
        return { file, bytes, sha: sha(Buffer.concat([Buffer.from('link:'), raw])), skipped: '符号链接', target: raw.toString('utf8') }
      }
      if (!stat.isFile()) return { file, bytes, sha: sha('type:' + stat.mode), skipped: '非普通文件' }
      // 可执行位会进提交，改了也算新版本。
      const x = !!(stat.mode & 0o100n)
      const seal = (d) => (x ? { ...d, sha: d.sha + '+x' } : d)
      if (bytes > MAX_UNTRACKED) return { file, bytes, ...seal(fileDigest(full, stat)), skipped: '超过 1 MB，不生成差异正文' }
      const buf = fs.readFileSync(full)
      return { file, bytes, ...seal({ sha: sha(buf), basis: 'content' }), text: newFileDiff(file, buf, x, binary.has(file)) }
    })
  const index = sha(git(dir, ['ls-files', '--stage', '-z']))
  const hash = sha(
    JSON.stringify({
      baseline,
      head,
      ref,
      index,
      criteria,
      layers: layers.map((l) => [l.layer, l.file, l.text]),
      untracked: untracked.map((u) => [u.file, u.bytes, u.sha, u.basis ?? '', u.skipped ?? '']),
    }),
  )
  return { hash, head, ref, index, layers, untracked }
}

// 只看文件现在的内容，不管改动有没有暂存、提交。验收后只是把同一份内容提交进去，版本哈希会变，这个指纹不变。
// 提交时钩子改过文件、又动了别的文件，指纹都会变。
function content(dir, baseline) {
  const changed = git(dir, ['diff', ...DIFF_OPTIONS, '--name-only', '-z', baseline, '--']).split('\0')
  const fresh = git(dir, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0')
  const files = [...new Set([...changed, ...fresh])].filter(Boolean).sort()
  return sha(JSON.stringify([baseline, files.map((file) => {
    const full = path.join(dir, file)
    const stat = fs.lstatSync(full, { bigint: true, throwIfNoEntry: false })
    if (!stat) return [file, 'gone']
    if (stat.isSymbolicLink()) return [file, 'link', sha(fs.readlinkSync(full, { encoding: 'buffer' }))]
    // 子模块：内容由 Git 记录的提交和“有没有改动”表示。
    if (stat.isDirectory()) return [file, 'dir', git(dir, ['diff', ...DIFF_OPTIONS, baseline, '--', file], { env: { GIT_LITERAL_PATHSPECS: '1' } })]
    if (!stat.isFile()) return [file, 'type:' + stat.mode]
    return [file, !!(stat.mode & 0o100n), fileDigest(full, stat)]
  })]))
}
// 给定的文件里，哪些不归 Git 管却还在磁盘上。被忽略的也算；只改了大小写的改名由 Git 自己认，不算。
function untrackedOf(dir, files) {
  const here = files.filter((file) => fs.lstatSync(path.join(dir, file), { throwIfNoEntry: false }))
  const out = []
  // 分批传，免得命令行太长。
  for (let i = 0; i < here.length; i += 200)
    out.push(...git(dir, ['ls-files', '--others', '-z', '--', ...here.slice(i, i + 200)], { env: { GIT_LITERAL_PATHSPECS: '1' } }).split('\0').filter(Boolean))
  return out
}
// 暂存区或提交里有没有另一份内容：和基线不同，又和工作区不同。只看工作区发现不了，
// 例如暂存了 B，再把工作区改回验收过的 A，提交进去的就是 B。每处记一个指纹，不记文件名。
// 内容经过过滤程序（Git LFS 等）才进提交的文件，这里不运行过滤程序，无法证明是同一份，也算在内。
// 基线里就有的文件，提交或暂存区里已经删掉、磁盘上却还有同名文件的，同样算：别人检出时会缺这个文件。
// 普通的新文件不在此列，它们在基线里没有。
function strays(dir, baseline) {
  const list = (...args) => git(dir, ['diff', ...DIFF_OPTIONS, '-z', ...args, '--']).split('\0').filter(Boolean)
  const find = (layer, now, then) => {
    const differs = new Set(list('--name-only', ...then))
    const raw = list('--raw', '--no-abbrev', ...now)
    const out = []
    // 每项两段：“:旧权限 新权限 旧对象 新对象 状态” 和文件名。
    const gone = raw.filter((_, i) => i % 2 && raw[i - 1].endsWith(' D'))
    for (const file of untrackedOf(dir, gone)) differs.add(file)
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const [, mode, , blob] = raw[i].split(' ')
      if (differs.has(raw[i + 1])) out.push(sha(JSON.stringify([layer, raw[i + 1], mode, blob])).slice(0, 24))
    }
    return out
  }
  return [...find('提交', [baseline, 'HEAD'], ['HEAD']), ...find('暂存', ['--cached', baseline], [])].sort()
}
// 验收时和验收后各记一次，用来判断是不是同一份内容。
const seal = (dir, baseline) => ({ content: content(dir, baseline), strays: strays(dir, baseline) })
// 协作任务验收过的是不是现在这份内容。版本相同，或者只是暂存、提交了验收时的那份内容，都算。
// 暂存区或提交里多出验收时没有的另一份内容，就不算。
function accepted(t) {
  const closed = t.team?.closed
  const tip = t.versions.at(-1)
  if (!closed?.accepted || !tip) return false
  return (closed.version === t.versions.length && closed.hash === tip.hash) || (!!closed.content && closed.content === tip.content &&
    !!tip.strays && tip.strays.every((x) => closed.strays?.includes(x)))
}

// 转成任务记录里的版本。正文超过上限时只保留前面的部分，哈希仍是完整正文的哈希。
// redact 用于在正文落盘、进入界面之前遮蔽已知密钥（例如用户文件里恰好写着复核密钥）。版本判断不受影响。
function version(snap, criteria, redact = (s) => s) {
  let budget = MAX_STORED
  let truncated = false
  const keep = (text) => {
    if (budget <= 0) {
      truncated = true
      return ''
    }
    const out = text.length > budget ? text.slice(0, budget) : text
    if (out.length < text.length) truncated = true
    budget -= out.length
    return out
  }
  const diff = snap.layers.map(({ layer, file, bytes, text }) => ({ layer, file, bytes, text: redact(keep(text)) }))
  const untracked = snap.untracked.map(({ text, target, ...rest }) => ({
    ...rest,
    ...(target === undefined ? {} : { skipped: '符号链接，指向 ' + redact(target) }),
    text: text ? redact(keep(text)) : undefined,
  }))
  return {
    hash: snap.hash,
    marker: snap.hash,
    head: snap.head,
    ref: snap.ref,
    criteria,
    diff,
    untracked,
    truncated,
  }
}

// 不是 Git 仓库的文件夹没有版本可言，只对话不改动：用一个固定的空快照占位。
const plain = (criteria) => ({ hash: sha(JSON.stringify(['plain', criteria])), head: '', ref: '', index: '', layers: [], untracked: [] })

module.exports = { newFileDiff, snapshot, content, seal, accepted, plain, version, sha }
