// 给任务工作树拍快照。快照哈希是“版本”的唯一依据：批准、复核和人工证据都绑定在哈希上，哈希一变就属于旧版本。
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { git } = require('./repo.cjs')

const sha = (data) => createHash('sha256').update(data).digest('hex')
const DIFF_OPTIONS = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames']
const MAX_UNTRACKED = 1024 * 1024
// 存进任务记录的差异正文上限。哈希按完整正文计算，展示时超出部分截断并标明。
const MAX_STORED = 2 * 1024 * 1024

function split(layer, raw, into) {
  for (const part of raw.split(/(?=^diff --git )/m).filter(Boolean)) {
    const file = part.split('\n')[0].split(' b/').pop()
    into.push({ layer, file, bytes: Buffer.byteLength(part), text: part })
  }
}

function snapshot(dir, baseline, criteria) {
  const head = git(dir, ['rev-parse', '--verify', 'HEAD']).trim()
  const ref = git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], { ok: [0, 1] }).trim()
  const layers = []
  if (head !== baseline) split('已提交', git(dir, ['diff', ...DIFF_OPTIONS, baseline, head, '--']), layers)
  split('已暂存', git(dir, ['diff', ...DIFF_OPTIONS, '--cached', head, '--']), layers)
  split('未暂存', git(dir, ['diff', ...DIFF_OPTIONS, '--']), layers)
  // 只列未被 .gitignore 排除的新文件。大文件和非普通文件只记名称，不读内容。
  const untracked = git(dir, ['ls-files', '--others', '--exclude-standard', '-z'])
    .split('\0')
    .filter(Boolean)
    .map((file) => {
      const stat = fs.lstatSync(path.join(dir, file))
      if (!stat.isFile()) return { file, bytes: stat.size, sha: null, skipped: '非普通文件' }
      if (stat.size > MAX_UNTRACKED) return { file, bytes: stat.size, sha: null, skipped: '超过 1 MB' }
      const text = git(dir, ['diff', ...DIFF_OPTIONS, '--no-index', '--', '/dev/null', file], { ok: [0, 1] })
      return { file, bytes: stat.size, sha: sha(fs.readFileSync(path.join(dir, file))), text }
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
      untracked: untracked.map((u) => [u.file, u.bytes, u.sha, u.skipped ?? '']),
    }),
  )
  return { hash, head, ref, index, layers, untracked }
}

// 转成任务记录里的版本。正文超过上限时只保留前面的部分，哈希仍是完整正文的哈希。
function version(snap, criteria) {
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
  const diff = snap.layers.map(({ layer, file, bytes, text }) => ({ layer, file, bytes, text: keep(text) }))
  const untracked = snap.untracked.map(({ text, ...rest }) => ({ ...rest, text: text ? keep(text) : undefined }))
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

module.exports = { snapshot, version, sha }
