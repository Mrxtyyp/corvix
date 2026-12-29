const fs = require('node:fs')
const path = require('node:path')
const windows = process.platform === 'win32'

// Windows 的盘符相对路径、网络目录和设备路径不能充当本机应用目录。
function localDrive(dir) {
  return typeof dir === 'string' && /^[A-Za-z]:[\\/][^\\/]/.test(dir) && safeWindowsPath(dir.slice(3))
}

function safeWindowsPath(file) {
  return file.replace(/[\\/]$/, '').split(/[\\/]/).every(part => part === '.' || (
    part && !/[:<>"|?*\x00-\x1f]|[. ]$/.test(part) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\s*\.|$)/i.test(part)
  ))
}

// Windows 的 stat 不提供 POSIX 属主。只使用当前用户的本机目录，另核对文件 ID、链接和目录标记。
function owned(stat) {
  return windows ? stat.ino > 0 && !stat.isSymbolicLink() : stat.uid === (typeof stat.uid === 'bigint' ? BigInt(process.getuid()) : process.getuid())
}

function systemEnv(env = process.env) {
  if (!windows) return {}
  const names = ['SystemRoot', 'WINDIR', 'ProgramFiles']
  return Object.fromEntries(names.filter(key => env[key]).map(key => [key, env[key]]))
}

// 只为指定用途映射用户目录。受控命令的 home 是本轮独立工作目录，不能继承桌面用户目录。
function commandHome(home) {
  if (!windows) return {}
  return { USERPROFILE:home, LOCALAPPDATA:home, APPDATA:home, TEMP:home, TMP:home }
}

// Windows 上按路径查询与按句柄查询的设备标识可能不同。需要和 fstat 比对时
// 以同种句柄读取文件身份，仍须先拒绝符号链接和重定向的父目录。
function fileStat(file, options) {
  const stat = fs.lstatSync(file, options)
  if (!windows || !stat.isFile()) return stat
  if (fs.realpathSync.native(file) !== path.resolve(file)) throw Error('文件位置已更换')
  const fd = fs.openSync(file, 'r')
  try { return fs.fstatSync(fd, options) } finally { fs.closeSync(fd) }
}

function executable(file) {
  try {
    const s = fs.statSync(file)
    return s.isFile() && (windows ? localDrive(file) && /\.exe$/i.test(file) : !!(s.mode & 0o111))
  } catch {
    return false
  }
}

function windowsDirs(search) {
  const dirs = []
  let quoted = false, start = 0
  for (let i = 0; i <= search.length; i++) {
    if (search[i] === '"') quoted = !quoted
    if (!quoted && (i === search.length || search[i] === ';')) {
      const raw = search.slice(start, i)
      const dir = /^"[^"]+"$/.test(raw) ? raw.slice(1,-1) : raw
      if (localDrive(dir)) dirs.push(dir)
      start = i + 1
    }
  }
  return dirs
}

function findTool(name, search) {
  const dirs = windows ? windowsDirs(search || '') : (search || '').split(path.delimiter).filter(path.isAbsolute)
  return dirs.map(d => path.join(d, windows ? name + '.exe' : name)).find(executable)
}

// 不在工作树或当前目录搜索 Git。只从系统安装目录和启动时提供的绝对 PATH 定位 git.exe。
function gitLocation() {
  if (!windows) return '/usr/bin/git'
  const program = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd', 'git.exe')
  if (executable(program)) return program
  return findTool('git', process.env.CORVIX_USER_PATH || process.env.PATH) || program
}
const gitBin = gitLocation()
const gitEnv = {
  ...systemEnv(),
  PATH: windows ? path.dirname(gitBin) + ';' + path.join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin',
  HOME: windows ? process.env.SystemRoot : '/var/empty',
  LC_ALL: 'C',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: '',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_NO_LAZY_FETCH: '1',
}
module.exports = { windows, windowsDirs, localDrive, safeWindowsPath, fileStat, owned, systemEnv, commandHome, executable, findTool, gitBin, gitEnv }
