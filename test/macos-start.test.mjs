import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync, execFileSync } from 'node:child_process'

const root = path.join(import.meta.dirname, '..')
const icon = 'docs/assets/corvix-app-icon-macos.svg'
const dist = 'node_modules/electron/dist/Electron.app'
const read = (name) => fs.readFileSync(path.join(root, name))

test('npm start 构建后通过开发启动器加载项目及指定 macOS 图源', () => {
  assert.equal(JSON.parse(read('package.json')).scripts.start, 'npm run build && node scripts/start.cjs .')
  assert.equal(createHash('sha256').update(read(icon)).digest('hex'),
    '1e6b17dc2ac4945059ab9eb520872aa372f188b2885e774f038e667f29fdcd45')
})

// 用 Electron 自带的 Node 模式检查真实可执行路径、参数及退出码，不打开窗口。
test('macOS 开发宿主签名、复用和缓存边界', {
  skip: process.platform !== 'darwin' || !fs.existsSync(path.join(root, dist)),
}, (t) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'corvix test-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const name of ['scripts/start.cjs', 'scripts/macos/build-terminal.cjs', 'scripts/macos/terminal.c', icon, dist]) {
    fs.cpSync(path.join(root, name), path.join(dir, name), {
      recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE,
    })
  }
  const pkg = JSON.parse(read('package.json'))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, main: 'check.cjs' }))
  fs.writeFileSync(path.join(dir, 'check.cjs'),
    'console.log(JSON.stringify([process.execPath, ...process.argv.slice(2)])); process.exitCode = 17')
  const args = ['--cx-test=sample', '--cx-fault=approved', 'a b']
  const start = () => spawnSync(process.execPath, ['scripts/start.cjs', '.', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  function rejects(pattern) {
    const result = start()
    assert.equal(result.status, 1)
    assert.match(result.stderr, pattern)
    assert.equal(result.stdout, '')
  }
  const cache = path.join(dir, '.cache')
  fs.symlinkSync(dir, cache)
  rejects(/不安全的开发缓存目录/)
  fs.unlinkSync(cache)
  const source = path.join(dir, dist, 'Contents')
  const link = path.join(source, 'Resources/escape')
  fs.symlinkSync(dir, link)
  rejects(/应用内链接越界/)
  fs.unlinkSync(link)
  const first = start()
  assert.equal(first.status, 17, first.stderr)
  fs.accessSync(path.join(cache,'CorvixTerminal'),fs.constants.X_OK)
  const [exe, ...received] = JSON.parse(first.stdout)
  assert.deepEqual(received, args)
  assert.ok(exe.startsWith(cache + path.sep))
  assert.ok(exe.endsWith('/Corvix.app/Contents/MacOS/Electron'))
  const app = path.resolve(exe, '../../..')
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', app + '/Contents/Info.plist']))
  assert.equal(plist.CFBundleName, 'Corvix')
  assert.equal(plist.CFBundleDisplayName, 'Corvix')
  assert.equal(plist.CFBundleIdentifier, 'local.quhor.corvix.offline.development')
  assert.equal(plist.CFBundleExecutable, 'Electron')
  assert.equal(plist.CFBundleIconFile, 'corvix.icns')
  assert.deepEqual(fs.readFileSync(source + '/Info.plist'), read(dist + '/Contents/Info.plist'))
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
  const icns = app + '/Contents/Resources/corvix.icns'
  const set = path.join(dir, 'test.iconset')
  execFileSync('/usr/bin/iconutil', ['-c', 'iconset', icns, '-o', set])
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'
      const png = fs.readFileSync(path.join(set, name))
      assert.equal(png.readUInt32BE(16), size * scale)
      assert.equal(png.readUInt32BE(20), size * scale)
    }
  }
  const stat = fs.statSync(exe)
  assert.equal(stat.nlink, 1)
  const next = start()
  assert.equal(next.status, 17, next.stderr)
  assert.equal(next.stdout, first.stdout)
  assert.equal(fs.statSync(exe).ino, stat.ino)
  fs.linkSync(icns, path.join(dir, 'alias'))
  rejects(/应用文件异常/)
  fs.unlinkSync(path.join(dir, 'alias'))
  fs.appendFileSync(icns, 'invalid')
  rejects(/开发缓存校验失败/)
  assert.equal(fs.statSync(exe).ino, stat.ino)
})
