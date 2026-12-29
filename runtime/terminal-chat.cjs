// 终端文字对话只使用每轮独立的空目录。程序路径、参数、协议和凭据范围均由主机确定。
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
// Electron 默认把其他桌面应用的 app.asar 当成虚拟目录。发现与接收方校验必须取磁盘文件的真实属性。
const fs = process.versions.electron ? require('original-fs') : require('node:fs')
const path = require('node:path')
const { windows, windowsDirs, findTool, executable, localDrive } = require('./platform.cjs')
const codex = require('./codex.cjs')
const claude = require('./claude-chat.cjs')
const { connect, AcpError } = require('./acp.cjs')

const isText = tool => ['agy','dsh','claude'].includes(tool)

// 桌面版原生入口复用随应用安装的 CLI。Windows 不解析或执行 PATH 中的 .cmd。
function desktopFiles(bin) {
  if (!bin) return
  if (windows && path.basename(bin).toLowerCase() === 'deepseek harness.exe') {
    const resources = path.join(path.dirname(bin),'resources')
    return [bin, path.join(resources,'app.asar'), path.join(resources,'runtime','cli','bin','dsh.cmd')]
  }
  if (!windows && bin.endsWith('/Contents/Resources/runtime/cli/bin/dsh')) {
    const resources = path.resolve(path.dirname(bin),'../../..')
    return [path.join(resources,'../MacOS/DeepSeek Harness'), path.join(resources,'app.asar'), bin]
  }
}
function bundled(bin) {
  const files = desktopFiles(bin)
  return files && executable(files[0]) && files.every(file => fs.statSync(file,{throwIfNoEntry:false})?.isFile())
}
function locate(env, explicit, tool) {
  const own = explicit || (tool === 'claude' && env.CORVIX_CLAUDE_PATH)
  if (own) return path.isAbsolute(own) && executable(own) ? own : null
  const name = tool + (windows ? '.exe' : '')
  const found = findTool(tool, env.CORVIX_USER_PATH)
  if (found) return found
  const home = env.CORVIX_USER_HOME
  const local = home && path.join(home, '.local', 'bin', name)
  if (local && executable(local)) return local
  if (tool !== 'dsh') return null
  const roots = []
  if (windows) {
    for (const dir of windowsDirs(env.CORVIX_USER_PATH || '')) {
      if (/\\resources\\runtime\\cli\\bin\\?$/i.test(path.normalize(dir))) roots.push(path.resolve(dir, '../../../..'))
    }
    if (home) roots.push(path.join(home,'AppData','Local','Programs','DeepSeek Harness'))
    if (env.ProgramFiles) roots.push(path.join(env.ProgramFiles,'DeepSeek Harness'))
  } else {
    roots.push('/Applications')
    if (home) roots.push(path.join(home,'Applications'))
  }
  return roots.map(root => path.join(root, windows ? 'DeepSeek Harness.exe' :
    'DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh')).find(bin => {
      try { return executable(bin) && bundled(bin) } catch { return false }
    }) || null
}

// 不读取脚本内容或凭据。更新启动器、应用宿主或资源包都要重新确认接收方。
function identity(file, tool) {
  try {
    if (!file || !executable(file)) return
    const real = fs.realpathSync.native(file)
    if (!executable(real)) return
    const files = tool === 'dsh' && desktopFiles(real)
    if (files && !bundled(real)) return
    const hash = createHash('sha256')
    for (const source of files || [file]) {
      const target = fs.realpathSync.native(source)
      const s = fs.statSync(target, { bigint: true })
      hash.update([source,target,s.dev,s.ino,s.size,s.mtimeNs].join('\0'))
    }
    if (files) hash.update(file)
    return hash.digest('hex')
  } catch { return }
}
function environment(source) {
  const env = codex.env(source)
  delete env.CODEX_HOME
  return env
}
function launch(bin, tool, env, args) {
  if (tool === 'claude') {
    return {args,env:{...env,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1'}}
  }
  if (tool !== 'dsh') return {env,args}
  env = {...env,DSH_PERMISSION_MODE:'read-only'}
  // 用户可能选中桌面 EXE 的别名。识别、指纹和启动必须指向同一个真实文件。
  if (windows) {
    const file = fs.realpathSync.native(bin)
    if (!localDrive(file) || !executable(file)) throw new AcpError('请核对 DeepSeek Harness 安装位置')
    if (!desktopFiles(file)) return {file,env,args}
    if (!bundled(file)) throw new AcpError('请核对 DeepSeek Harness 安装目录')
    const cli = path.join(path.dirname(file),'resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')
    return {file,args:['--expose-internals',cli,...args],env:{...env,ELECTRON_RUN_AS_NODE:'1'}}
  }
  return {env,args}
}
// 不能无限等 close。外层包装器先退出时，下层进程仍可能占住管道。
async function dispose(child, closed, client, interrupted) {
  const wait = async ms => {
    let timer
    try {
      return await Promise.race([closed, new Promise(resolve => { timer = setTimeout(() => resolve(false), ms) })])
    } finally { clearTimeout(timer) }
  }
  const groupAlive = () => {
    if (!child.pid || windows) return false
    try { process.kill(-child.pid, 0); return true } catch (e) { return e.code !== 'ESRCH' }
  }
  // 只向本次 detached 创建的组或持有的 Job 句柄发信号，不使用持久化的旧 PID。
  const terminate = signal => {
    if (windows) child.kill(signal)
    else if (child.pid) {
      try { process.kill(-child.pid, signal) } catch (e) { if (e.code !== 'ESRCH') throw e }
    }
  }
  await client.close()
  if (!interrupted && await wait(750) && !groupAlive()) return
  terminate('SIGTERM')
  if (!await wait(450) || groupAlive()) terminate('SIGKILL')
  if (!await wait(1000)) {
    child.stdout.destroy()
    child.stdin.destroy()
    child.unref()
    throw new AcpError('无法确认 ACP 进程退出，请核实')
  }
  for (let i = 0; i < 20 && groupAlive(); i++) await new Promise(resolve => setTimeout(resolve, 40))
  if (groupAlive()) throw new AcpError('仍有 ACP 子进程，请核实')
}


function inspectAccount(child, hooks, version) {
  return new Promise((resolve,reject) => {
    let raw = '', finished = false
    const fail = () => finish(new AcpError(version ? '无法确认 Claude Code 版本，请更新工具' : '请先在终端运行 claude auth login，核对订阅登录'))
    function finish(error) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(raw.trim())
    }
    const timer = setTimeout(fail, 12000)
    child.on('error',fail)
    child.stdin.on('error',fail)
    child.stdout.on('error',fail)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      if (finished) return
      if (raw.length + chunk.length > 65536) return fail()
      raw += chunk
    })
    // 包装器可能已退出，孙进程却仍握住输出管道。给尾帧短暂排空时间后回收进程组。
    child.once('exit', () => setTimeout(fail, 300).unref())
    child.once('close', (code, signal) => code === 0 && !signal ? finish() : fail())
    hooks.started?.(child.pid,fail)
    child.stdin.end()
  })
}

async function run({ bin, fingerprint, env, tool, model, text, account }, hooks = {}) {
  const parent = windows ? (env.TEMP || path.join(env.HOME, 'AppData','Local','Temp')) : '/private/tmp'
  const cwd = fs.mkdtempSync(path.join(parent, 'corvix-chat-'))
  const start = windows ? require('./windows-host.cjs').run : spawn
  async function execute(argv, callback) {
    if (!fingerprint || identity(bin, tool) !== fingerprint) throw new AcpError('工具已更换，请重新连接')
    const spec = launch(bin, tool, env, argv)
    const child = start(spec.file || bin, spec.args, {cwd, env:spec.env, detached:!windows, windowsHide:true, stdio:['pipe','pipe','ignore']})
    const closed = new Promise(resolve => child.once('close', () => resolve(true)))
    let finished = false
    let client = { close: () => child.stdin.end() }
    try {
      const result = await callback(child, value => { client = value })
      finished = true
      return result
    } finally {
      await dispose(child, closed, client, !finished)
    }
  }
  try {
    if (tool === 'claude') {
      if (!text) {
        const version = await execute(['--version'], child => inspectAccount(child, hooks, true))
        if (!require('./clis.cjs').versionAtLeast(version, '2.1.268')) throw new AcpError('Claude Code 对话需要 2.1.268 或更高版本')
      }
      // 每轮检查账号，避免用户在终端切换登录后直接转交旧对话。
      const id = claude.account(await execute(['auth','status','--json'], child => inspectAccount(child, hooks, false)))
      if (!text) return {account:id}
      if (!account || id !== account) throw new AcpError('Claude 登录账号已变化，请重新验证并确认接收方')
      const session = claude.newSession()
      return await execute(claude.args(model,session), child => claude.exchange(child,{text,session,hooks}))
    }
    if (!['dsh','agy'].includes(tool)) throw new AcpError('不支持的工具')
    const dsh = tool === 'dsh'
    const args = dsh ? ['--profile','acp'] : ['acp','--sandbox','--include-default-customizations=false','--disable-telemetry']
    return await execute(args, async (child, register) => {
      const client = connect(child,{...hooks,dsh})
      register(client)
      hooks.started?.(child.pid, client.cancel)
      const catalog = await client.open(cwd)
      if (!model) return {models:catalog.ids}
      return client.prompt(model,catalog,text,hooks.submitted)
    })
  } finally {
    try { fs.rmSync(cwd,{recursive:true,force:true}) } catch { hooks.cleanupFailed?.() }
  }
}

module.exports = { locate, identity, environment, launch, run, isText }
