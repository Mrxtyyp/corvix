const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { execFileSync, spawn } = require('node:child_process')

const project = path.resolve(__dirname, '..')
const bundleId = 'local.quhor.corvix.offline.development'
const iconHash = '1e6b17dc2ac4945059ab9eb520872aa372f188b2885e774f038e667f29fdcd45'
const version = require('../package.json').devDependencies.electron
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const tool = (name, ...args) => execFileSync('/usr/bin/' + name, args, { encoding: 'utf8' })

function check(ok, reason) {
  if (!ok) throw Error(reason)
}

function checkCacheDir(dir, create = false) {
  if (create) {
    try {
      fs.mkdirSync(dir, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
  const stat = fs.lstatSync(dir)
  check(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & (create ? 0o022 : 0o077)) &&
    fs.realpathSync.native(dir) === dir, '不安全的开发缓存目录 ' + dir)
}

// 不跟随链接遍历。只接受 Electron 框架内部的相对链接，拒绝硬链接和特殊文件。
function fingerprint(app) {
  check(fs.realpathSync.native(app) === app, '应用目录位置不符 ' + app)
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  function visit(file) {
    const stat = fs.lstatSync(file)
    hash.update(JSON.stringify([path.relative(app, file), stat.mode, stat.isFile() ? stat.size : 0]))
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) visit(path.join(file, name))
    } else if (stat.isSymbolicLink()) {
      const link = fs.readlinkSync(file)
      check(!path.isAbsolute(link) && !link.split('/').includes('..') &&
        fs.realpathSync.native(file).startsWith(app + '/'), '应用内链接越界 ' + file)
      hash.update(JSON.stringify(link))
    } else {
      check(stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o6000), '应用文件异常 ' + file)
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      try {
        let bytes
        while ((bytes = fs.readSync(fd, buffer))) hash.update(buffer.subarray(0, bytes))
      } finally {
        fs.closeSync(fd)
      }
    }
  }
  visit(app)
  return hash.digest('hex')
}

function writeIcon(svg, dir, target) {
  const set = path.join(dir, 'corvix.iconset')
  fs.mkdirSync(set)
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const side = String(size * scale)
      const name = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'
      tool('sips', '-s', 'format', 'png', '-z', side, side, svg, '--out', path.join(set, name))
    }
  }
  tool('iconutil', '-c', 'icns', set, '-o', target)
  fs.rmSync(set, { recursive: true })
}

function info(app) {
  return JSON.parse(tool('plutil', '-convert', 'json', '-o', '-', app + '/Contents/Info.plist'))
}

function verify(app) {
  const plist = info(app)
  check(plist.CFBundleName === 'Corvix' && plist.CFBundleDisplayName === 'Corvix' &&
    plist.CFBundleIdentifier === bundleId && plist.CFBundleExecutable === 'Electron' &&
    plist.CFBundleIconFile === 'corvix.icns' && plist.CFBundleVersion === version, '开发宿主信息不符')
  tool('codesign', '--verify', '--deep', '--strict', '-R=identifier "' + bundleId + '"', app)
}

function build(source, svg, dir) {
  const app = path.join(dir, 'Corvix.app')
  // 复制独立文件，保留框架内相对链接。签名会改写 Mach-O，绝不能硬链接到原件。
  fs.cpSync(source, app, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE })
  fingerprint(app)
  const plist = app + '/Contents/Info.plist'
  const icon = app + '/Contents/Resources/corvix.icns'
  check(!fs.lstatSync(icon, { throwIfNoEntry: false }), '图标位置已占用')
  writeIcon(svg, dir, icon)
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: bundleId,
    CFBundleName: 'Corvix',
    CFBundleDisplayName: 'Corvix',
    CFBundleIconFile: 'corvix.icns',
  })) tool('plutil', '-replace', key, '-string', value, plist)
  tool('codesign', '--force', '--deep', '--sign', '-', '--timestamp=none', app)
  verify(app)
  fs.writeFileSync(path.join(dir, 'sha256'), fingerprint(app), { flag: 'wx', mode: 0o600 })
}

function macHost() {
  const source = path.join(project, 'node_modules/electron/dist/Electron.app')
  const svg = path.join(project, 'docs/assets/corvix-app-icon-macos.svg')
  check(fs.realpathSync.native(svg) === svg && sha(fs.readFileSync(svg)) === iconHash, 'macOS 应用图标校验失败')
  check(fs.existsSync(source), '缺少 Electron，请先执行 npm run runtime')
  const input = fingerprint(source)
  const plist = info(source)
  // Electron 根据可执行文件名判断开发态。仅变更系统显示身份，保留 Electron 和 default_app.asar。
  check(plist.CFBundleVersion === version && plist.CFBundleExecutable === 'Electron' &&
    plist.CFBundleIdentifier === 'com.github.Electron', 'Electron 宿主不符，请重新安装锁定依赖及运行时')
  const cache = path.join(project, '.cache')
  checkCacheDir(cache, true)
  const key = sha(JSON.stringify([input, iconHash, process.arch, sha(fs.readFileSync(__filename))]))
  const dir = path.join(cache, 'corvix-mac-' + key)
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) {
    // 同时冷启各自准备，只有完整且验签通过的目录参与原子发布，不替换在用副本。
    const staging = fs.mkdtempSync(path.join(cache, '.corvix-'))
    let published = false
    try {
      build(source, svg, staging)
      try {
        fs.renameSync(staging, dir)
        published = true
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error
      }
    } finally {
      if (!published) fs.rmSync(staging, { recursive: true, force: true })
    }
  }
  checkCacheDir(dir)
  const app = path.join(dir, 'Corvix.app')
  const digest = path.join(dir, 'sha256')
  const stat = fs.lstatSync(digest)
  check(stat.isFile() && stat.nlink === 1 && stat.size === 64 && fs.readFileSync(digest, 'utf8') === fingerprint(app),
    '开发缓存校验失败，请退出应用后移走该目录再重试 ' + dir)
  verify(app)
  return app + '/Contents/MacOS/Electron'
}

if (process.platform !== 'darwin') {
  if (process.platform === 'win32') require('./windows/build-host.cjs')()
  require('electron/cli.js')
} else {
  // 与锁定 Electron CLI 保持一致，参数原样传递，退出信号转给直接子进程。
  const exe = macHost()
  require('./macos/build-terminal.cjs')
  const child = spawn(exe, process.argv.slice(2), { stdio: 'inherit', windowsHide: false })
  child.on('close', (code, signal) => {
    if (signal) console.error(exe, 'exited with signal', signal)
    process.exit(code ?? 1)
  })
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGUSR2']) {
    process.on(signal, () => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal)
    })
  }
}
