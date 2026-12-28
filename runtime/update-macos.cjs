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
  guard(info.CFBundleIdentifier === ID && pkg.buildCommit === info.CorvixCommit, '无法核对安装信息')
  return { version: pkg.version, build: info.CFBundleVersion, commit: info.CorvixCommit }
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

function installer(bundle, current) {
  const original = inode(bundle)
  const helper = path.join(bundle, 'Contents/Helpers/CorvixSwap')
  async function prepare(file, release) {
    const { stderr } = await run('/usr/bin/codesign', ['--display', '--verbose=4', bundle], options)
    const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(stderr)?.[1]
    guard(team && fs.existsSync(helper), '此版本不支持自动安装，请使用已公证的新版安装包。')
    await checkCode(bundle, team)
    await verifyImage(file, release, team)
    const mount = fs.mkdtempSync(path.join(path.dirname(file), 'volume-'))
    const stage = fs.mkdtempSync(path.join(path.dirname(bundle), '.corvix-update-'))
    const incoming = path.join(stage, 'Corvix.app')
    let swapped = false
    function discard() {
      if (!swapped) fs.rmSync(stage, { recursive: true, force: true })
    }
    try {
      await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, file], options)
      try {
        const source = path.join(mount, 'Corvix.app')
        inode(source)
        await checkCode(source, team)
        await run('/usr/bin/ditto', [source, incoming], options)
      } finally {
        await run('/usr/sbin/diskutil', ['eject', mount], options)
      }
      const next = inode(incoming)
      await checkCode(incoming, team)
      const meta = currentApp(incoming)
      guard(['commit','build','version'].every(k => release[k] === meta[k]), '安装包和更新说明的版本不一致。')
      return {
        discard,
        apply(relaunch) {
          guard(inode(bundle) === original && inode(incoming) === next &&
            currentApp(bundle).commit === current.commit, '应用已变化，请重新检查。')
          // 最后核对在主进程同步完成，核对与交换之间不再接收新的界面命令。
          for (const candidate of [bundle, incoming]) {
            execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', candidate], options)
            execFileSync('/usr/bin/codesign', ['--verify', '--strict', requirement(team, ID), candidate], options)
          }
          const exchange = (from, to) => execFileSync(helper, [bundle, incoming, from, to], options)
          exchange(original, next)
          swapped = true
          try {
            relaunch()
          } catch (error) {
            // 新版本尚未启动和写库，此时可安全交换回去。启动后禁止自动降级。
            execFileSync(path.join(incoming, 'Contents/Helpers/CorvixSwap'), [bundle, incoming, next, original], options)
            swapped = false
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

module.exports = { currentApp, requirement, verifyImage, checkCode, installer }
