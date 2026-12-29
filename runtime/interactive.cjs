// 只桥接本机工具的交互终端。终端字节不进消息历史、任务回执或日志。
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { requireThat: guard } = require('./repository.cjs')
const { windows, executable, localDrive } = require('./platform.cjs')
const { validModel } = require('./claude-chat.cjs')
const terminal = require('./terminal-chat.cjs')
const codex = require('./codex.cjs')

// 仅对 Corvix 启动的 Claude CLI 声明关闭实验团队。环境和会话设置同时覆盖，不改写用户配置。
const singleClaude = { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0' }

const root = path.dirname(__dirname)
const installed = root.endsWith(path.join(windows ? 'resources' : 'Resources','app'))
const helper = installed
  ? windows ? path.join(__dirname,'CorvixHost.exe') : path.resolve(root,'../../Helpers/CorvixTerminal')
  : path.join(root,'.cache',windows ? 'CorvixHost.exe' : 'CorvixTerminal')

function size(cols,rows) {
  return Number.isInteger(cols) && Number.isInteger(rows) && cols >= 10 && cols <= 500 && rows >= 2 && rows <= 250
}
function describe(role, env) {
  const tool = role?.tool
  guard(role?.kind === 'cli' && ['codex','claude','agy'].includes(tool),'请选择支持交互终端的本机工具')
  const file = tool === 'codex' ? codex.locate(role.path ? {...env,CORVIX_CODEX_PATH:role.path} : env)
    : terminal.locate(env,role.path,tool)
  const fingerprint = file && terminal.identity(file, tool)
  guard(fingerprint && (!windows || localDrive(file)), '找不到程序，请在终端智能体设置中核对路径')
  guard(executable(helper), '终端组件不可用，请重新构建或安装客户端')
  guard(!role.model || validModel(role.model), '当前模型 ID 不支持交互终端，请重新选择')
  const args = tool === 'codex' ? ['--sandbox','workspace-write','--ask-for-approval','on-request']
    : tool === 'claude' ? ['--permission-mode','plan','--settings',JSON.stringify({env:singleClaude})]
    : ['--mode','plan','--sandbox','--no-server']
  if (role.model) args.push('--model',role.model)
  return {tool,cliId:role.cliId,model:role.model,bin:file,fingerprint,args}
}

function launch(spec,cols,rows,onOutput,onExit) {
  guard(size(cols,rows),'终端尺寸无效')
  const {bin,tool,args,cwd} = spec
  guard(terminal.identity(bin,tool) === spec.fingerprint,'本机工具已变化，请重新确认')
  const env = tool === 'codex' ? codex.env() : terminal.environment(process.env)
  if (tool === 'claude') Object.assign(env, singleClaude)
  Object.assign(env, {TERM:'xterm-256color',COLORTERM:'truecolor',TERM_PROGRAM:'Corvix'})
  const child = spawn(helper,[...(windows ? ['pty'] : []),String(cols),String(rows),bin,...args],{
    cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']
  })
  let stopped = false, failed = false, written = 0, read = 0
  function stop() {
    if (stopped) return
    stopped = true
    child.stdout.resume()
    child.stdin.end()
    // Mac 宿主捕获 TERM 后先清理自己的进程组。Windows 关闭宿主句柄时回收 Job。
    if (child.pid) child.kill()
  }
  function fail() { failed = true; stop() }
  child.once('error',fail)
  child.stdin.on('error',()=>{ if (!stopped && child.exitCode == null) fail() })
  child.stdout.on('error',()=>{ if (!stopped) fail() })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data',text=>{
    if (stopped || !text) return
    written += text.length
    if (written - read >= 256 * 1024) child.stdout.pause()
    onOutput({text,offset:written})
  })
  child.once('close',code=>onExit(failed ? 'failed' : stopped ? 'stopped' : code === 0 ? 'ended' : 'failed'))
  function io(msg) {
    if (stopped) return
    if (msg.op === 'ack') {
      if (Number.isSafeInteger(msg.offset) && msg.offset > read && msg.offset <= written) read = msg.offset
      if (written - read < 128 * 1024) child.stdout.resume()
      return
    }
    let data
    if (msg.op === 'resize' && size(msg.cols,msg.rows)) {
      data = Buffer.alloc(8)
      data.writeUInt16LE(msg.cols,4)
      data.writeUInt16LE(msg.rows,6)
    } else if (msg.op === 'write' && typeof msg.text === 'string' && msg.text && Buffer.byteLength(msg.text) <= 65536) {
      const bytes = Buffer.from(msg.text)
      data = Buffer.alloc(4+bytes.length)
      data.writeUInt32LE(bytes.length)
      bytes.copy(data,4)
    } else return
    if (!child.stdin.writable || child.stdin.writableLength > 128 * 1024) return fail()
    child.stdin.write(data)
  }
  return {stop,io}
}

// 一次只打开一个独立终端。预览令牌每次消费，重试不能复用批准。
function create({snapshot,output,changed}) {
  let state, active, prepared, expires
  function close() {
    prepared = undefined
    if (!active) state = undefined
    else {
      state.phase = 'stopping'
      active.stop()
    }
  }
  function command(req) {
    if (req.action === 'prepare') {
      guard(!active,'请先关闭正在使用的终端')
      close()
      const target = snapshot(req)
      prepared = target
      expires = Date.now()+300000
      const {task,tool,cliId,model,bin,cwd,project} = target
      state = {task,tool,cliId,model,bin,cwd,project,id:randomUUID(),phase:'preview'}
      return
    }
    guard(state && req.session === state.id && req.task === state.task,'终端已切换，请重新打开')
    if (req.action === 'close') return close()
    guard(req.action === 'start' && prepared && req.confirm === true && !active,'请先核对程序并确认启动')
    const before = prepared
    prepared = undefined
    state.phase = 'failed'
    const current = snapshot(req)
    guard(Date.now() < expires && JSON.stringify(before) === JSON.stringify(current),'终端或项目已变化，请重新打开')
    const id = state.id
    active = launch(current,req.cols,req.rows,chunk=>output({...chunk,id}),phase=>{
      active = undefined
      if (phase === 'stopped') state = undefined
      else state.phase = phase
      changed(current.task)
    })
    state.phase = 'running'
  }
  function unavailable(task) {
    state = {task,id:randomUUID(),phase:'unavailable'}
  }
  return {command, close, unavailable, view:()=>state && {...state}, busy:()=>active && state,
    io:msg=>{ if (active && state.phase === 'running' && state.id === msg.session) active.io(msg) }}
}
module.exports = { create, describe, launch, helper }
