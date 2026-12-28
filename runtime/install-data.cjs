const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { identity, requireThat: guard } = require('./repository.cjs')
const { checkDir, checkRoot } = require('./faults.cjs')

const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false })

function directory(parent, name) {
  const dir = path.join(parent, name)
  try {
    fs.mkdirSync(dir, { mode: 0o700 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  guard(fs.realpathSync.native(dir) === dir, '不接受链接目录')
  identity(dir)
  return dir
}

function ownDir(parent, name) {
  const dir = path.join(parent, name)
  try {
    fs.mkdirSync(dir, { mode: 0o700 })
    fs.writeFileSync(path.join(dir, '.corvix-local'), identity(dir), { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  checkDir(dir)
  return dir
}

function fileSize(file) {
  const s = stat(file)
  guard(s?.isFile() && s.nlink === 1 && s.uid === process.getuid(), '数据文件缺失或身份不符')
  return s.size
}

// 只迁移位置登记。移动目录或复制旧库会改变 Git 工作树路径或 inode，使历史任务失联。
function inspect(data) {
  checkDir(data)
  const root = path.join(data, 'local')
  checkDir(root)
  checkDir(path.join(root, 'samples'))
  for (const name of ['profile', 'crashes']) {
    if (stat(path.join(root, name))) checkDir(path.join(root, name))
  }
  const db = path.join(root, 'state.db')
  guard(fileSize(db) >= 100, '本地任务库不完整')
  for (const ext of ['-shm', '-wal', '-journal']) {
    if (stat(db + ext)) fileSize(db + ext)
  }
  // 拒绝把损坏的文件或其他应用的 SQLite 库登记为下次启动位置。
  const { DatabaseSync } = require('node:sqlite')
  const check = new DatabaseSync(db, { readOnly: true })
  try {
    check.prepare('SELECT id,workspace,body FROM tasks LIMIT 0').all()
    check.prepare('SELECT workspace,generation,owner FROM leases LIMIT 0').all()
  } finally {
    check.close()
  }
  return { data, id: identity(data), local: identity(root), db: fs.lstatSync(db, { bigint: true }).ino.toString() }
}

function verify(ref) {
  guard(path.isAbsolute(ref.data) && path.normalize(ref.data) === ref.data)
  const actual = inspect(ref.data)
  guard(actual.id === ref.id && actual.local === ref.local && actual.db === ref.db, '数据目录已更换')
}

function installed(home, parent) {
  const library = directory(fs.realpathSync.native(home), 'Library')
  const base = directory(directory(library, 'Application Support'), 'Corvix')
  const logs = directory(directory(library, 'Logs'), 'Corvix')
  const file = path.join(base, 'location.json')
  const standard = path.join(base, 'local')
  const adjacent = path.join(parent, 'CorvixData')
  const read = () => {
    checkDir(base)
    guard(fileSize(file) < 32768, '位置记录异常')
    const record = JSON.parse(fs.readFileSync(file, 'utf8'))
    guard(record.version === 1 && record.base === identity(base), '位置记录不匹配')
    const data = record.active.data
    guard(data === base || path.basename(data) === 'CorvixData', '旧数据目录名称不符')
    verify(record.active)
    return record
  }
  function save(record, initial) {
    const tmp = path.join(base, '.location-' + randomUUID())
    fs.writeFileSync(tmp, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true })
    if (initial) {
      // 首次启动可能有两个进程，独占发布，任何一方都不能覆盖另一方选定的库。
      try {
        fs.linkSync(tmp, file)
      } finally {
        fs.unlinkSync(tmp)
      }
    } else fs.renameSync(tmp, file)
  }
  if (!stat(file)) {
    guard(!stat(path.join(base, '.corvix-local')) && !stat(standard), '找不到已有数据的位置记录')
    const legacy = stat(adjacent)
    const inherited = legacy && (parent !== '/Applications' || legacy.uid === process.getuid())
      ? inspect(adjacent) : null
    fs.writeFileSync(path.join(base, '.corvix-local'), identity(base), { flag: 'wx', mode: 0o600 })
    if (!inherited) {
      const local = ownDir(base, 'local')
      ownDir(local, 'samples')
      require('./state.cjs').open(local).db.close()
    }
    const active = inherited ?? inspect(base)
    save({ version: 1, base: identity(base), active, standard: inherited ? null : active }, true)
  }
  const record = read()
  const root = path.join(record.active.data, 'local')
  // 切换不搬动数据，不打断正在运行的任务。确认后仅在正常退出时登记下次启动的位置。
  function prepare(data) {
    guard(data === base ? record.standard?.data === base : path.basename(data) === 'CorvixData',
      '请选择旧应用旁的 CorvixData 文件夹')
    const next = data === base ? record.standard : inspect(data)
    verify(next)
    guard(next.local !== record.active.local, '这已经是正在使用的数据')
    return () => {
      guard(JSON.stringify(read()) === JSON.stringify(record), '数据位置已变化，请重新核对')
      verify(next)
      save({ ...record, active: next }, false)
    }
  }
  return { root, logs, prepare, standard: record.standard && record.active.data !== base ? base : null }
}

function locations({ packaged, parent, profile, home }) {
  if (packaged && !profile) return installed(home, parent)
  if (profile) checkRoot(profile, path.join(parent, 'CorvixData', 'test-' + profile), true)
  const root = ownDir(ownDir(parent, 'CorvixData'), profile ? 'test-' + profile : 'development')
  return { root, logs: ownDir(root, 'logs') }
}

module.exports = { locations, ownDir }
