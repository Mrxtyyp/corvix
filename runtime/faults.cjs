const fs = require('node:fs')
const path = require('node:path')
const { identity, stableId, requireThat: guard } = require('./repository.cjs')

const faults = [
  'approved',
  'intent',
  'written',
  'stopping',
  'orphan',
  'db-before',
  'db-after',
  'bad-default',
  'bad-newline',
]

// 子进程只接收这两项，不能把桌面上的其他启动参数透传给执行器。
function parse(args, desktop = false) {
  let profile, fault, userHome
  for (const arg of args) {
    guard(typeof arg === 'string', '启动参数无效')
    if (arg.startsWith('--cx-test=')) {
      const value = arg.slice('--cx-test='.length)
      guard(!profile && /^[a-zA-Z0-9-]{1,32}$/.test(value), '测试档名无效或重复')
      profile = value
    } else if (arg.startsWith('--cx-fault=')) {
      const value = arg.slice('--cx-fault='.length)
      guard(!fault && faults.includes(value), '测试故障无效或重复')
      fault = value
    } else if (arg.startsWith('--cx-user-home=')) {
      const value = arg.slice('--cx-user-home='.length)
      guard(!userHome && desktop && path.isAbsolute(value) && !value.includes('\u0000'), '测试用户目录位置不对或重复')
      userHome = value
    } else guard(desktop && !arg.startsWith('--cx-'), '未知启动参数')
  }
  guard(!fault || profile, '故障仅限指定测试档')
  return { profile, fault: fault ?? '' }
}

function argsFor(profile, fault) {
  const args = profile ? ['--cx-test=' + profile] : []
  if (fault) args.push('--cx-fault=' + fault)
  return args
}

// 以代码的安装位置为锚。开发态使用项目内 installs，打包态使用 .app 同级目录。
const appDir = path.resolve(__dirname, '..')
function installRoot() {
  if (process.platform === 'win32' && appDir.endsWith(path.sep + path.join('resources', 'app'))) return path.resolve(appDir, '../..')
  if (appDir.endsWith(path.sep + path.join('Contents', 'Resources', 'app'))) return path.resolve(appDir, '../../../..')
  return path.join(appDir, 'installs')
}
const install = installRoot()

function checkDir(dir) {
  guard(fs.realpathSync.native(dir) === dir, '数据目录位置不符')
  const id = identity(dir)
  const marker = path.join(dir, '.corvix-local')
  const stat = fs.lstatSync(marker)
  guard(stat.isFile() && stat.nlink === 1 && stableId(fs.readFileSync(marker, 'utf8')) === id)
}

function checkRoot(profile, root, creating = false) {
  if (!profile) return
  const data = path.join(install, 'CorvixData')
  const expected = path.join(data, 'test-' + profile)
  guard(root === expected && fs.realpathSync.native(install) === install, '测试档位置不符')
  for (const dir of [data, expected, path.join(expected, 'samples')]) {
    // 桌面首次启动允许创建缺失的目录。调度器、执行器只能使用已经创建并标记的目录。
    if (creating && !fs.lstatSync(dir, { throwIfNoEntry: false })) break
    checkDir(dir)
  }
}

module.exports = { parse, argsFor, checkDir, checkRoot }
