import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {spawn} from 'node:child_process'
import path from 'node:path'
import {harness,makeRepo,tempDir,until} from './helpers/harness.mjs'
import {fixture} from './helpers/interactive.mjs'
import pty from '../runtime/interactive.cjs'
import tools from '../runtime/terminal-chat.cjs'

const win=process.platform==='win32'
if(!win) await import('../scripts/macos/build-terminal.cjs')
const open=w=>w.command('terminal',{action:'prepare'})
const start=(w,id=w.data.terminal.id,error)=>w.command('terminal',{action:'start',session:id,confirm:true,cols:90,rows:28},error)
const quit=w=>w.command('terminal',{action:'close',session:w.data.terminal.id})
const mode=(w,cli)=>w.command('settings',{action:'cli-mode',cliId:'codex',cli})
async function setup(t,plain=false){
  let current
  t.after(async()=>current?.close())
  const file=fixture(tempDir(t,'终端 工具-'))
  const h=harness(t,{env:{CORVIX_CODEX_PATH:file,CORVIX_REVIEW_API_KEY:'offline-sentinel',OPENAI_API_KEY:'offline-sentinel'}})
  if(!win){
    const dir=path.join(h.root,'../../..','.cache')
    fs.mkdirSync(dir,{recursive:true})
    fs.copyFileSync(pty.helper,path.join(dir,'CorvixTerminal'))
  }
  const w=h.launch(), repo=plain?tempDir(t,'plain-'):makeRepo(t)
  current=w
  await w.ready()
  await w.command('open-repo',{path:repo,plain})
  await w.command('new',{item:'chat',path:repo})
  let output=''
  const io=(op,body)=>w.child.send({type:'terminal-io',op,session:w.data.terminal?.id,...body})
  w.child.on('message',m=>{
    if(m.terminalOutput){
      output+=m.terminalOutput.text
      io('ack',{offset:m.terminalOutput.offset})
    }
  })
  // Windows 退出前不能删除正在运行的 EXE。先停会话，再交给临时目录清理器。
  const ready=async()=>{
    try {
      await until(()=>/TTY READY \d+/.test(output) || w.data.terminal?.phase!=='running',12000)
      assert.match(output,/TTY READY \d+/)
    } catch(e) {
      if (w.data.terminal?.phase==='running') await quit(w)
      throw Error('未收到演示程序就绪回执，终端状态 '+w.data.terminal?.phase+'，前缀 '+JSON.stringify(output.slice(0,280)),{cause:e})
    }
  }
  return {h,w,file,repo,io,ready,read:()=>output}
}
// 直接观察系统控制台，不依赖桌面、调度器或任何真实用户工具。
test('ConPTY · 区分控制台接入、首屏刷新和输入回执',{skip:!win},async t=>{
  const cwd=tempDir(t,'cx-tty-')
  const js=[
    "const fs=require('fs');const mark=s=>fs.appendFileSync('tty.txt',s+' ')",
    "mark('started');mark('tty='+[process.stdin.isTTY,process.stdout.isTTY,process.stderr.isTTY].map(Boolean).join(','))",
    "process.stdout.write('screen-ready\\r\\n');mark('printed')",
    "if(process.stdin.isTTY)process.stdin.setRawMode(true)",
    "process.stdin.once('data',()=>{mark('input');process.stdout.write('screen-done\\r\\n');setTimeout(()=>process.exit(0),180)})",
    "setTimeout(()=>process.exit(2),6000)"
  ].join(';')
  const proc=spawn(pty.helper,['pty','90','24',process.execPath,'-e',js],{cwd,windowsHide:true,stdio:'pipe'})
  let output='',closed=false
  proc.stdout.on('data',b=>{output+=b})
  proc.once('close',()=>{closed=true})
  proc.stdin.on('error',()=>{})
  try{
    await new Promise(r=>setTimeout(r,1600))
    const line=Buffer.from([2,0,0,0,65,13])
    if(!closed)proc.stdin.write(line)
    await until(()=>closed,7500)
  }finally{
    if(!closed)proc.kill()
    const marker=path.join(cwd,'tty.txt')
    const stages=fs.existsSync(marker)?fs.readFileSync(marker,'utf8'):'none'
    assert.match(stages,/started tty=true,true,true printed input/,JSON.stringify([stages,proc.exitCode,output.slice(0,180)]))
  }
  assert.equal(proc.exitCode,0)
  assert.match(output,/screen-ready/)
  assert.match(output,/screen-done/)
})

test('交互终端 · 原生宿主直接连接双向 TTY，不依赖包装器',async t=>{
  const cwd=tempDir(t,'cx-native-')
  const bin=process.execPath
  const spec={bin,cwd,tool:'codex',fingerprint:tools.identity(bin,'codex'),args:[path.resolve(import.meta.dirname,'fixtures/interactive.mjs')]}
  let output='',state
  const run=pty.launch(spec,80,25,frame=>{output+=frame.text},status=>{state=status})
  try {
    await until(()=>state || output.includes('TTY READY'),8000)
    assert.match(output,/TTY READY/)
    run.io({op:'write',text:'exit\r'})
    await until(()=>state,6000)
    assert.equal(state,'ended')
  } catch (e) {
    throw Error('原生终端 '+(state||'running')+' '+JSON.stringify(output.slice(0,280)),{cause:e})
  } finally { run.stop() }
})

test('macOS · 终端粘贴大量文字时持续回显，后续按键与缩放仍有效',{skip:win,timeout:22000},async t=>{
  const cwd=tempDir(t,'cx-paste-')
  const bin=process.execPath
  let screen='',state
  const run=pty.launch({bin,cwd,tool:'codex',fingerprint:tools.identity(bin,'codex'),
    args:[path.resolve(import.meta.dirname,'fixtures/interactive.mjs')]},90,26,frame=>{
      screen+=frame.text
      run.io({op:'ack',offset:frame.offset})
    },phase=>{state=phase})
  try {
    await until(()=>screen.includes('TTY READY'),4000)
    for (const text of ['a'.repeat(4096),'中文'.repeat(1350),'c'.repeat(63999)]) {
      run.io({op:'write',text:text+'\r'})
      await until(()=>screen.includes('已收到 · '+text),4000)
    }
    run.io({op:'resize',cols:85,rows:25})
    run.io({op:'write',text:'size\r'})
    await until(()=>screen.includes('SIZE 85x25') && screen.includes('已收到 · size'),4000)
    run.io({op:'write',text:'exit\r'})
    await until(()=>state,4000)
    assert.equal(state,'ended')
    assert.ok(!screen.includes('\ufffd'))
  } finally {
    run.stop()
    await until(()=>state,3000)
  }
})

test('交互终端 · 真 PTY 中文、缩放、按键、授权隔离和自然退出',{timeout:45000},async t=>{
  const {w,io,read,ready}=await setup(t)
  await open(w)
  const {id,bin,cwd}=w.data.terminal
  assert.equal(cwd,w.task().repo.workspace)
  assert.ok(bin.endsWith(win?'Example.exe':'Example'))
  assert.equal(read(),'')
  await start(w,'other',/已切换/)
  await w.command('terminal',{action:'start',session:id},/确认/)
  await start(w)
  await ready()
  assert.match(read(),/--sandbox workspace-write --ask-for-approval on-request/)
  assert.ok(w.data.settings.cliBusy.codex)
  await w.command('settings',{action:'toggle-cli',cliId:'codex',enabled:false},/终端/)
  await w.command('chat-send',{text:'不可并发'},/终端/)
  await start(w,id,/确认/)
  io('write',{session:'expired',text:'leak\r'})
  io('resize',{cols:77,rows:23})
  io('write',{text:'size\r'})
  await until(()=>read().includes('SIZE 77x23'),8000)
  io('write',{text:'打断\x03中文回显\r'})
  await until(()=>read().includes('已收到 · 中文回显'),8000)
  assert.doesNotMatch(read(),/leak/)
  io('write',{text:'exit\r'})
  await until(()=>w.data.terminal?.phase==='ended',10000)
  assert.equal(w.data.settings.cliBusy.codex,undefined)
  assert.equal(w.data.chatTarget.granted,false)
  assert.equal(w.task().operations.length,0)
  assert.doesNotMatch(JSON.stringify(w.data),/中文回显/)
  await quit(w)
  await start(w,id,/切换/)
})
test('交互终端 · 路径失效、重放、只改新会话的默认值和重启不自动派发',async t=>{
  const {h,w,file,repo,read}=await setup(t)
  await mode(w,true)
  assert.equal(w.data.settings.cliCatalog[0].openInCli,true)
  assert.ok(!w.data.terminal)
  await w.command('new',{item:'chat',path:repo})
  assert.equal(w.data.terminal?.phase,'preview')
  const id=w.data.terminal.id
  fs.utimesSync(file,1,1)
  await start(w,id,/变化/)
  await start(w,id,/确认/)
  assert.equal(read(),'')
  await quit(w)
  await w.close()
  const other=h.launch()
  await other.ready()
  assert.ok(!other.data.terminal)
  assert.equal(other.data.settings.cliCatalog[0].openInCli,true)
  fs.renameSync(file,file+'.moved')
  await other.command('open-repo',{path:repo})
  await other.command('new',{item:'chat',path:repo})
  assert.equal(other.data.terminal.phase,'unavailable')
  await quit(other)
  await other.command('settings',{action:'toggle-cli',cliId:'codex',enabled:false})
  await other.command('terminal',{action:'prepare'},/不可用/)
})
test('交互终端 · 普通文件夹不升级为可写执行',async t=>{
  const {w}=await setup(t,true)
  await w.command('terminal',{action:'prepare'},/Git/)
})
for(const action of ['stop','disconnect','crash'])test('交互终端 · '+action+' 回收进程且不把退出当成交付',{timeout:32000},async t=>{
  const {w,io,read,ready}=await setup(t)
  await open(w)
  await start(w)
  await ready()
  const pid=+read().match(/TTY READY (\d+)/)[1]
  if(action==='disconnect')await w.close()
  else{
    if(action==='stop')await quit(w)
    else io('write',{text:'crash\r'})
    await until(()=>action==='stop'?!w.data.terminal:w.data.terminal?.phase==='failed',8000)
    assert.equal(w.task().operations.length,0)
  }
  await until(()=>{try{process.kill(pid,0);return false}catch(e){return e.code==='ESRCH'}},8000)
})
test('交互终端 · 固定程序和参数，不把任意字符串送进 shell',()=>{
  for(const tool of ['dsh','other'])assert.throws(()=>pty.describe({kind:'cli',tool},{}),/本机工具/)
  const env={CORVIX_CODEX_PATH:process.execPath}
  assert.throws(()=>pty.describe({kind:'cli',tool:'codex',model:'--dangerous'},env),/模型 ID/)
  for (const tool of ['claude','agy']) {
    const x=pty.describe({kind:'cli',path:process.execPath,tool,model:'test-model'},env)
    assert.deepEqual(x.args.slice(-2),['--model','test-model'])
    assert.ok(x.args.includes('plan'))
  }
})
