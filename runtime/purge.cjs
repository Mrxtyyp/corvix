// 用户把某段文字保存成密钥之后，清理它以前留在本机的痕迹：执行日志。任务库里的由 state.cjs 的 purge 处理。
const fs = require('node:fs')
const path = require('node:path')
const { exposes, traces, cleaner, residue, scrubLine } = require('./redact.cjs')

const LOG = /\.(jsonl?|ndjson|log)$/
// 逐行处理，JSON 行仍是合法 JSON。先写临时文件再替换，中途失败时原文件不动。返回是否改过。
function readable(line, keys) {
  if (!exposes(line, keys)) return false
  try {
    return residue(JSON.parse(line), keys, () => true).text > 0
  } catch {
    return true
  }
}
// keys：这次要找的；known：全部已知的，遮蔽时一起用。
function purgeFile(file, keys, known = keys) {
  const text = fs.readFileSync(file, 'utf8')
  const lines = text.split('\n')
  if (!lines.some((l) => traces(l, keys))) return false
  const clean = cleaner(known)
  const out = lines.map((l) => (traces(l, keys) ? scrubLine(l, clean) : l)).join('\n')
  // 逐行核对内容。日志自己的字段名和密钥同名时不算（例如 generation）。
  if (out.split('\n').some((l) => readable(l, keys))) throw Error('遮蔽后仍能读出密钥')
  if (out === text) return false
  const temp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(temp, out, { mode: 0o600, flag: 'wx' })
  fs.renameSync(temp, file)
  return true
}
// 清理一次操作的日志目录。home 是命令运行时的临时目录，不是我们的日志，不碰。返回没能清理的文件数。
function purgeRun(dir, keys, known = keys) {
  let failed = 0
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (e) {
    return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 0 : 1
  }
  for (const e of entries) {
    if (!e.isFile() || !LOG.test(e.name)) continue
    try {
      purgeFile(path.join(dir, e.name), keys, known)
    } catch {
      failed++
    }
  }
  return failed
}

module.exports = { purgeFile, purgeRun }
