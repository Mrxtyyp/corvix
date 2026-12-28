const { execFile, execFileSync } = require('node:child_process')
const { promisify } = require('node:util')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { requireThat: guard } = require('./repository.cjs')

const ID = 'local.quhor.corvix.offline.alpha'
const run = promisify(execFile)
const options = { timeout: 120000, maxBuffer: 256 * 1024, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' } }
const plist = bundle => JSON.parse(execFileSync('/usr/bin/plutil',
  ['-convert', 'json', '-o', '-', path.join(bundle, 'Contents/Info.plist')], options))
const inode = dir => {
  const s = fs.lstatSync(dir, { bigint: true })
  guard(s.isDirectory() && fs.realpathSync.native(dir) === dir, '应用位置已变化，请重新安装。')
  return String(s.ino)
}

function currentApp(bundle) {
  const info = plist(bundle)
  const pkg = JSON.parse(fs.readFileSync(path.join(bundle, 'Contents/Resources/app/package.json'), 'utf8'))
  guard(info.CFBundleIdentifier === ID && info.CFBundleExecutable === 'Corvix' &&
    typeof pkg.version === 'string' && pkg.version.split('-')[0] === info.CFBundleShortVersionString &&
    typeof pkg.buildCommit === 'string' && pkg.buildCommit === info.CorvixCommit, '无法核对安装信息')
  return { version: pkg.version, build: info.CFBundleVersion, commit: info.CorvixCommit }
}

function matches(bundle, expected) {
  const meta = currentApp(bundle)
  return ['commit', 'build', 'version'].every(key => meta[key] === expected[key])
}

function requirement(team, id) {
  guard(/^[A-Z0-9]{10}$/.test(team), '当前应用没有有效的 Developer ID，请使用公证安装包。')
  return '-R=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists ' +
    'and certificate leaf[field.1.2.840.113635.100.6.1.13] exists ' +
    'and certificate leaf[subject.OU] = "' + team + '" and identifier "' + id + '"'
}

async function checkCode(file, team, image = false) {
  const verify = ['--verify', '--strict', '--all-architectures']
  if (!image) verify.push('--deep')
  // 子进程标识不同，先深验全部代码完整性，再单独要求外层团队和应用标识。
  await run('/usr/bin/codesign', [...verify, file], options)
  await run('/usr/bin/codesign', ['--verify', '--strict', requirement(team, ID + (image ? '.dmg' : '')), file], options)
  const policy = image ? ['open', '--context', 'context:primary-signature'] : ['execute']
  await run('/usr/sbin/spctl', ['--assess', '--type', ...policy, file], options)
}

async function verifyImage(file, release, team) {
  const s = fs.lstatSync(file)
  guard(s.isFile() && s.nlink === 1 && s.size === release.size, '安装包已变化，请重新下载。')
  const hash = createHash('sha256')
  for await (const b of fs.createReadStream(file, { flags: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW })) hash.update(b)
  guard(hash.digest('hex') === release.sha256, '安装包摘要不符，请重新下载。')
  await checkCode(file, team, true)
}

// 只回收上一轮成功交换留下的目录。新进程未加载工作台、目录被动过或有额外文件时保留现场。
async function retire(root, bundle, trash) {
  const marker = path.join(root, 'update-previous-' + inode(bundle) + '.json')
  const stat = fs.lstatSync(marker, { throwIfNoEntry: false })
  if (!stat) return
  guard(stat.isFile() && stat.nlink === 1 && stat.size < 1024)
  const record = JSON.parse(fs.readFileSync(marker, 'utf8'))
  guard(/^\.corvix-update-[a-zA-Z0-9]{6}$/.test(record.name) && inode(bundle) === record.next)
  const stage = path.join(path.dirname(bundle), record.name)
  const previous = path.join(stage, 'Corvix.app')
  guard(inode(stage) === record.stage && inode(previous) === record.original &&
    fs.readdirSync(stage).length === 1 && matches(previous,record.current))
  await trash(stage)
  fs.unlinkSync(marker)
}

function installer(bundle, current, root) {
  guard(path.basename(bundle) === 'Corvix.app', '应用已改名，请恢复原名后再更新。')
  const original = inode(bundle)
  const helper = path.join(bundle, 'Contents/Helpers/CorvixSwap')
  async function prepare(file, release, signal) {
    const { stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=4', bundle], options)
    const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(stderr)?.[1]
    guard(team && fs.existsSync(helper), '此版本不支持自动安装，请使用已公证的新版安装包。')
    await checkCode(bundle, team)
    signal?.throwIfAborted()
    await verifyImage(file, release, team)
    signal?.throwIfAborted()
    const mount = fs.mkdtempSync(path.join(path.dirname(file), 'volume-'))
    const stage = fs.mkdtempSync(path.join(path.dirname(bundle), '.corvix-update-'))
    const stageId = inode(stage)
    const incoming = path.join(stage, 'Corvix.app')
    let swapped = false
    function discard() {
      if (swapped) return
      try {
        if (inode(stage) === stageId) fs.rmSync(stage, { recursive: true, force: true })
      } catch { /* 清理不能阻断退出，也不能对变化后的目录重试 */ }
    }
    try {
      await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, file], options)
      try {
        const source = path.join(mount, 'Corvix.app')
        signal?.throwIfAborted()
        inode(source)
        await checkCode(source, team)
        signal?.throwIfAborted()
        await run('/usr/bin/ditto', [source, incoming], { ...options, signal })
      } finally {
        await run('/usr/sbin/diskutil', ['eject', mount], options)
      }
      signal?.throwIfAborted()
      const next = inode(incoming)
      await checkCode(incoming, team)
      guard(matches(incoming, release), '安装包和更新说明的版本不一致。')
      return {
        discard,
        apply(relaunch) {
          // 一旦开始最终校验，任何失败都需要全新检查。忙碌等可重试情况在调用前处理。
          this.invalid = true
          guard(inode(bundle) === original && inode(incoming) === next &&
            matches(bundle, current) && matches(incoming, release), '应用已变化，请重新检查。')
          // 最后核对在主进程同步完成，核对与交换之间不再接收新的界面命令。
          for (const candidate of [bundle, incoming]) {
            execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', candidate], options)
            execFileSync('/usr/bin/codesign', ['--verify', '--strict', requirement(team, ID), candidate], options)
          }
          const exchange = (from, to) => execFileSync(helper, [bundle, incoming, from, to], options)
          const marker = root && path.join(root, 'update-previous-' + next + '.json')
          let recorded = false
          exchange(original, next)
          swapped = true
          try {
            if (marker) fs.writeFileSync(marker,
              JSON.stringify({ name: path.basename(stage), stage: stageId, next, original, current }),
              { flag: 'wx', mode: 0o600, flush: true })
            recorded = !!marker
            relaunch()
          } catch (error) {
            // 新版本尚未启动和写库，此时可安全交换回去。启动后禁止自动降级。
            execFileSync(path.join(incoming, 'Contents/Helpers/CorvixSwap'), [bundle, incoming, next, original], options)
            swapped = false
            if (recorded) fs.rmSync(marker, { force: true })
            throw error
          }
        },
      }
    } catch (error) {
      discard()
      throw error
    }
  }
  return { prepare }
}

module.exports = { currentApp, requirement, verifyImage, checkCode, installer, retire }
