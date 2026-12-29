const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { identity, requireThat: guard } = require('./repository.cjs')
const { checkDir, checkRoot } = require('./faults.cjs')

const { windows, localDrive, owned } = require('./platform.cjs')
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
  guard(s?.isFile() && s.nlink === 1 && owned(s), '数据文件缺失或身份不符')
  return s.size
}

// 只迁移位置登记。移动目录或复制旧库会改变 Git 工作树路径或 inode，使历史任务失联。
function inspect(data, integrity = false) {
  checkDir(data)
  const root = path.join(data, 'local')
  guard(stat(root), '缺少正式数据子目录 local，请确认选择的是原安装版的 CorvixData。')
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
    // 仅在接续时额外检查页损坏。日常重开由调度器开库时检查，避免主进程重复扫描。
    if (integrity) guard(check.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok', '数据库完整性检查失败')
  } finally {
    check.close()
  }
  return { data, id: identity(data), local: identity(root), db: fs.lstatSync(db, { bigint: true }).ino.toString() }
}

function verify(ref, integrity = false) {
  guard(path.isAbsolute(ref.data) && path.normalize(ref.data) === ref.data)
  const actual = inspect(ref.data, integrity)
  guard(actual.id === ref.id && actual.local === ref.local && actual.db === ref.db, '数据目录已更换')
}

function installed(home, parent, localAppData) {
  const profile = fs.realpathSync.native(home)
  let library
  if (windows) {
    guard(localDrive(localAppData), '请使用当前用户的本地应用数据目录。')
    const given = path.resolve(localAppData)
    library = fs.realpathSync.native(given)
    guard(!fs.lstatSync(given).isSymbolicLink() && !path.relative(given, library) &&
      library.toLowerCase().startsWith(profile.toLowerCase() + path.sep), '请使用当前用户的本地应用数据目录。')
  } else library = directory(profile, 'Library')
  const support = windows ? library : directory(library, 'Application Support')
  const base = path.join(support, 'Corvix')
  const logs = windows ? directory(library, 'Corvix Logs') : directory(directory(library, 'Logs'), 'Corvix')
  const file = path.join(base, 'location.json')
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
  function write(file, record) {
    fs.writeFileSync(file, JSON.stringify(record), { flag: 'wx', mode: 0o600, flush: true })
  }
  if (!stat(base)) {
    // 在同一卷准备好整套初始目录再发布。磁盘满、校验中断或并发首启都不能留下半套正式数据。
    const legacy = !windows && stat(adjacent)
    const inherited = legacy && (parent !== '/Applications' || owned(legacy))
      ? inspect(adjacent, true) : null
    const stage = fs.mkdtempSync(path.join(support, '.corvix-init-'))
    let published = false
    try {
      fs.writeFileSync(path.join(stage, '.corvix-local'), identity(stage), { flag: 'wx', mode: 0o600 })
      if (!inherited) {
        const local = ownDir(stage, 'local')
        ownDir(local, 'samples')
        require('./state.cjs').open(local).db.close()
      }
      const active = inherited ?? { ...inspect(stage), data: base }
      write(path.join(stage, 'location.json'), {
        version: 1, base: identity(stage), active, standard: inherited ? null : active,
      })
      try {
        fs.renameSync(stage, base)
        published = true
      } catch (error) {
        // 另一进程已抢先发布完整目录时，只能读回并核验胜出的那份记录。
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error
      }
    } finally {
      if (!published) fs.rmSync(stage, { recursive: true, force: true })
    }
  }
  const record = read()
  const root = path.join(record.active.data, 'local')
  // 切换不搬动数据，不打断正在运行的任务。确认后仅在正常退出时登记下次启动的位置。
  function prepare(data) {
    guard(data === base ? record.standard?.data === base : path.basename(data) === 'CorvixData',
      '请选择旧应用旁的 CorvixData 文件夹')
    const next = data === base ? record.standard : inspect(data, true)
    if (data === base) verify(next, true)
    guard(next.local !== record.active.local, '这已经是正在使用的数据')
    return () => {
      guard(JSON.stringify(read()) === JSON.stringify(record), '数据位置已变化，请重新核对')
      verify(next, true)
      const tmp = path.join(base, '.location-' + randomUUID())
      try {
        write(tmp, { ...record, active: next })
        fs.renameSync(tmp, file)
      } finally {
        fs.rmSync(tmp, { force: true })
      }
    }
  }
  return { root, logs, prepare, standard: record.standard && record.active.data !== base ? base : null }
}

function locations({ packaged, parent, profile, home, localAppData = process.env.LOCALAPPDATA }) {
  if (packaged && !profile) return installed(home, parent, localAppData)
  if (profile) checkRoot(profile, path.join(parent, 'CorvixData', 'test-' + profile), true)
  const root = ownDir(ownDir(parent, 'CorvixData'), profile ? 'test-' + profile : 'development')
  return { root, logs: ownDir(root, 'logs') }
}

// 菜单确认和退出之间仍可能派发新任务，因此两个时点都核对一次。
function maySwitch(latest, lost) {
  const sending = batch => batch.items?.some(item => item.status === 'sending')
  const probing = profile => profile.check?.stage === '检测中' || profile.extra?.some(p => p.check?.stage === '检测中')
  return !lost && !latest?.outage && Array.isArray(latest?.tasks) && latest.advice?.status !== 'sending' &&
    !latest.terminal && !latest.canvasBusy && !latest.settings?.profiles?.some(probing) &&
    !latest.handoff?.records?.some(r => r.status === 'sending') &&
    !latest.tasks.some(t => t.op || t.handoffStatus === 'sending' || t.handoffs?.at(-1)?.status === 'sending' ||
      t.reviews?.some(r => r.status === 'sending') || t.consults?.some(sending) || t.preparations?.some(sending))
}

function mayRestart(data, lost) {
  const unknown = r => r.status === 'unknown' && !r.checked && !r.archived
  return maySwitch(data, lost) && !['unknown', 'blocked'].includes(data.advice?.status) &&
    // 已落结束时间的失联复核和已关闭协作的交接只留历史，不改写其计费结论。
    !data.tasks.some(t => (!t.team?.closed && (t.handoffStatus === 'unknown' || t.handoffs?.at(-1)?.status === 'unknown')) ||
      t.reviews?.some(r => unknown(r) && !r.ended) || t.consults?.some(b => b.items?.some(unknown)) ||
      t.preparations?.some(b => b.items?.some(unknown)))
}

module.exports = { locations, ownDir, maySwitch, mayRestart }
