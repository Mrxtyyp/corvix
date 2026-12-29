import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import test from 'node:test'
import {harness, makeRepo, tempDir, until} from './helpers/harness.mjs'
import {idle,items} from './helpers/chat.mjs'
import terminal from '../runtime/terminal-chat.cjs'
import interactive from '../runtime/interactive.cjs'
import settings from '../runtime/settings.cjs'
import claudeChat from '../runtime/claude-chat.cjs'
import claudeTask from '../runtime/claude.cjs'
import review from '../runtime/cli-review.cjs'

const win=process.platform==='win32'
const pair=org=>JSON.stringify([org,'deepseek-v4-flash'])
const set=(w,action,params,err)=>w.command('settings',{action,...params},err)
const grant=w=>w.command('chat-grant',{bind:w.data.chatTarget.bind})
const pick=(w,tool,model,err)=>w.command('chat-executor',{value:{kind:'cli',tool,cliId:tool,model}},err)
const send=(w,text,err)=>w.command('chat-send',{text,bind:w.data.chatTarget.bind},err)
const done=async(w,text)=>{await send(w,text);await idle(w)}
function fixture(t,tool,desktop=false){
  const dir=tempDir(t,'工具 路径-')
  const log=path.join(dir,'log')
  const bin=path.join(dir,desktop?'DeepSeek Harness.exe':tool+(win?'.exe':''))
  const script=path.join(import.meta.dirname,'fixtures','fake-terminal.mjs')
  if(win){
    const src=path.join(dir,'Test.cs')
    // 逐个转交参数，包含两个刻意为空的 CLI 权限选项。
    fs.writeFileSync(src,'\ufeffusing System.Diagnostics;class Test {static int Main(string[] a){ var p=new ProcessStartInfo('+
      JSON.stringify(process.execPath)+','+JSON.stringify('"'+script+'" '+tool+' "'+log+'"')+');p.UseShellExecute=false;'+
      'p.EnvironmentVariables["CX_ARGC"]=a.Length.ToString();for(int i=0;i<a.Length;i++)p.EnvironmentVariables["CX_ARG"+i]="v"+a[i];'+
      'var c=Process.Start(p);c.WaitForExit();return c.ExitCode;}}')
    const csc=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
    const r=spawnSync(csc,['/nologo','/target:exe','/out:'+bin,src],{encoding:'utf8'})
    assert.equal(r.status,0,r.stdout)
  } else fs.writeFileSync(bin,'#!/bin/sh\nexec "'+process.execPath+'" "'+script+'" '+tool+' "'+log+'" "$@"\n',{mode:0o755})
  const mode=s=>fs.writeFileSync(log+'.mode',s)
  const calls=()=>fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[]
  return {mode,bin,dir,calls,prompts:()=>calls().filter(x=>x.prompt)}
}
async function setup(t,env={}){
  const dsh=fixture(t,'dsh'), claude=fixture(t,'claude')
  const h=harness(t,{env:{...env,CORVIX_CLAUDE_PATH:claude.bin,CORVIX_USER_PATH:dsh.dir}})
  const w=h.launch(),repo=makeRepo(t)
  await w.ready()
  await w.command('open-repo',{path:repo})
  await w.command('new',{item:'chat',path:repo})
  await set(w,'save-cli',{cliId:'claude',path:claude.bin,models:['sonnet']})
  await set(w,'save-cli',{cliId:'dsh',path:dsh.bin,models:[]})
  const link=(tool,err)=>set(w,'connect-terminal',{cliId:tool,path:tool==='dsh'?dsh.bin:claude.bin,confirm:true},err)
  return {w,h,dsh,claude,link}
}
test('DeepSeek 与 Claude · 服务商同名模型、多轮、重启及跨接收方隔离',async t=>{
  const {w,h,dsh,claude,link}=await setup(t)
  await set(w,'detect')
  assert.equal(w.data.settings.clis.dsh.version,'0.3.0-rc.2')
  await link('dsh')
  await link('claude')
  assert.equal(claude.prompts().length+dsh.prompts().length,0)
  assert.ok(!JSON.stringify(w.data).includes('example.invalid'))
  assert.equal(w.data.settings.cliCatalog.find(c=>c.id==='claude').account,undefined)
  assert.ok(!fs.readFileSync(path.join(h.root,'settings.json'),'utf8').includes('example.invalid'))
  await pick(w,'dsh',pair('lab'))
  assert.equal(w.data.chatTarget.host,'lab')
  await send(w,'不能偷发',/同意/)
  await grant(w)
  await w.command('chat-access',{access:'write'},/文字/)
  await done(w,'青柠')
  assert.equal(dsh.calls()[0].choice,pair('lab'))
  assert.equal(items(w,'assistant').at(-1)?.text,'DeepSeek 已收到文字')
  await done(w,'再问')
  assert.match(dsh.prompts()[1].prompt,/青柠/)
  await pick(w,'dsh',pair('studio'))
  assert.equal(w.data.chatTarget.granted,false)
  await grant(w)
  await done(w,'同名')
  assert.equal(dsh.prompts()[2].prompt,'同名')
  await pick(w,'claude','sonnet')
  assert.equal(w.data.chatTarget.granted,false)
  await grant(w)
  await done(w,'柚子')
  assert.equal(items(w,'assistant').at(-1)?.text,'Claude 已收到文字')
  assert.equal(claude.prompts()[0].prompt,'柚子')
  assert.equal(claude.prompts()[0].model,'sonnet')
  await w.close()
  const x=h.launch()
  await x.ready()
  await done(x,'继续')
  const [a,b]=claude.prompts()
  assert.notEqual(a.session,b.session)
  assert.match(b.prompt,/柚子/)
  assert.doesNotMatch(b.prompt,/青柠|同名/)
  for(const p of [...dsh.prompts(),a,b])assert.ok(!fs.existsSync(p.cwd))
  await pick(x,'claude')
  assert.equal(x.data.chatTarget.granted,false)
  await grant(x)
  await done(x,'默认')
  assert.equal(claude.prompts().at(-1).prompt,'默认')
  await set(x,'toggle-cli',{cliId:'claude',enabled:false})
  assert.equal(x.data.chatTarget.ok,false)
})

test('DeepSeek · 错误实现、模式放宽、模型替换未确认不得发出',async t=>{
  const {w,dsh,link}=await setup(t)
  dsh.mode('unknown')
  await link('dsh',/未识别/)
  dsh.mode('write')
  await link('dsh',/只读/)
  dsh.mode('wrong')
  await link('dsh')
  await set(w,'set-role',{role:'executor',value:{kind:'cli',tool:'dsh',cliId:'dsh',model:pair('lab')}},/无效/)
  await pick(w,'dsh',pair('lab'))
  await grant(w)
  await done(w,'不能发')
  assert.equal(dsh.prompts().length,0)
  assert.equal(w.task().operations.at(-1).phase,'非零退出')
})

test('Claude · 跟随默认执行者时，旧写权限会话及已授权待发消息都只能发文字',async t=>{
  const {w,claude,link}=await setup(t)
  const change=tool=>set(w,'set-role',{role:'executor',value:{kind:'cli',tool,cliId:tool}})
  await w.command('chat-access',{access:'write'})
  await link('claude')
  await change('claude')
  await grant(w)
  assert.equal(w.task().chat.access,'read')
  await done(w,'第一条')
  await change('codex')
  await w.command('chat-access',{access:'write'})
  await w.command('next-turn',{action:'add',queueRev:0,text:'第二条'})
  await change('claude')
  assert.equal(w.data.chatTarget.granted,true)
  const head={queueRev:w.task().queueRev,item:w.task().nextMessages[0].id}
  await w.command('next-turn',{action:'prepare',...head})
  const p=w.data.nextPreview
  assert.equal(p.access,'read')
  await w.command('next-turn',{action:'approve',...head,preview:p.id,confirm:true})
  await idle(w)
  assert.equal(w.task().chat.access,'read')
  assert.equal(w.task().operations.at(-1).access,'read')
  assert.equal(claude.prompts().length,2)
  assert.match(claude.prompts()[1].prompt,/第二条/)
})

test('Claude · 未登录、版本过低、API 凭据及账号变化均在发出前拦截',async t=>{
  const {w,claude,link}=await setup(t)
  await set(w,'save-cli',{cliId:'claude',path:claude.bin,models:['--help']},/模型 ID/)
  for(const m of ['out','old','api']){
    claude.mode(m)
    await link('claude',/登录|版本/)
  }
  await pick(w,'claude','sonnet',/已不在设置/)
  claude.mode('')
  await link('claude')
  await pick(w,'claude','sonnet')
  await grant(w)
  claude.mode('other')
  await done(w,'不应送达')
  assert.equal(claude.prompts().length,0)
  assert.equal(w.task().operations.at(-1).phase,'非零退出')
  await link('claude')
  assert.equal(w.data.chatTarget.granted,false)
  await set(w,'cli-mode',{cliId:'claude',cli:true})
  const entry=()=>w.data.settings.cliCatalog.find(c=>c.id==='claude')
  assert.equal(entry().openInCli,true)
  await set(w,'save-cli',{cliId:'claude',path:'',models:['sonnet']})
  assert.ok(!entry().link && !entry().openInCli)
})

test('Claude · 只收本会话成功终态，工具请求、错会话、断流、非零退出均不采纳',async t=>{
  const {w,claude,link}=await setup(t)
  await link('claude')
  await pick(w,'claude')
  await grant(w)
  const modes=['permission','tool_use','server_tool_use','mcp_tool_use','assistant-tool','foreign','lost','exit']
  for(const mode of modes){
    claude.mode(mode)
    await done(w,mode)
    assert.equal(w.data.chat.retryUnknown,w.task().operations.at(-1).id)
    assert.equal(items(w,'assistant').length,0)
    await w.command('chat-send',{retry:true,bind:w.data.chatTarget.bind},/确认/)
  }
  assert.equal(claude.prompts().length,modes.length)
})

for(const tool of ['dsh','claude'])test(tool+' · 停止与占用保护，退出后可重连',async t=>{
  const ctx=await setup(t)
  const {w,link}=ctx
  await link(tool)
  await pick(w,tool,tool==='dsh'?pair('studio'):undefined)
  await grant(w)
  ctx[tool].mode('slow')
  await send(w,'等待')
  await until(()=>ctx[tool].prompts().length>0)
  await set(w,'toggle-cli',{cliId:tool,enabled:false},/正在使用/)
  await w.command('stop')
  await idle(w)
  assert.ok(!w.data.settings.cliBusy[tool])
  assert.equal(w.task().operations.at(-1).phase,tool==='dsh'?'已停止':'已核实退出 · 原结果未知')
  ctx[tool].mode('')
  await done(w,'新问题')
  assert.equal(ctx[tool].prompts().at(-1).prompt,'新问题')
})

test('macOS · Claude 版本包装器先退出时及时回收仍占管道的同组进程',{skip:win,timeout:8000},async t=>{
  const c=fixture(t,'claude')
  c.mode('hold-pipe')
  const env=terminal.environment({CORVIX_USER_HOME:c.dir})
  await assert.rejects(terminal.run({tool:'claude',bin:c.bin,fingerprint:terminal.identity(c.bin,'claude'),env}),/版本/)
  assert.equal(c.prompts().length,0)
})

test('Windows · 识别桌面附带运行时，使用固定 CLI 入口且不执行 cmd', {skip:!win},async t=>{
  const d=fixture(t,'dsh',true)
  const {inspect}=await import('../runtime/clis.cjs')
  const failure=await inspect({tool:'dsh',path:d.bin},{...process.env,CORVIX_USER_HOME:d.dir})
  assert.equal(failure.status,'missing')
  assert.equal(failure.reason,'无法运行')
  const p=path.join(d.dir,'resources','runtime','cli','bin')
  fs.mkdirSync(p,{recursive:true})
  fs.writeFileSync(path.join(d.dir,'resources','app.asar'),'fixture')
  fs.writeFileSync(path.join(p,'dsh.cmd'),'exit /b 9')
  const bin=terminal.locate({CORVIX_USER_PATH:p},undefined,'dsh')
  assert.equal(bin,d.bin)
  assert.equal(terminal.locate({CORVIX_USER_PATH:p.replaceAll('\\','/')},undefined,'dsh'),d.bin)
  // 无需管理员权限创建链接。模拟系统将别名解析到同一真实文件。
  const alias=path.join(d.dir,'dsh.exe')
  fs.copyFileSync(bin,alias)
  const native=fs.realpathSync.native
  const redirect=t.mock.method(fs.realpathSync,'native',(file,...args)=>file===alias?bin:native(file,...args))
  assert.ok(terminal.identity(alias,'dsh'))
  const spec=terminal.launch(alias,'dsh',{},['--version'])
  assert.equal(spec.env.ELECTRON_RUN_AS_NODE,'1')
  assert.equal(spec.file,bin)
  assert.ok(spec.args[1].startsWith(path.join(d.dir,'resources','app.asar')))
  redirect.mock.restore()
  const fingerprint=terminal.identity(bin,'dsh')
  const result=await terminal.run({bin,tool:'dsh',env:terminal.environment({...process.env,CORVIX_USER_HOME:d.dir}),fingerprint})
  assert.deepEqual(result.models,[pair('studio'),pair('lab')])
  fs.appendFileSync(path.join(d.dir,'resources','app.asar'),'updated')
  assert.notEqual(terminal.identity(bin,'dsh'),fingerprint)
})

test('Agent Teams · 三条非交互通道不开放组队工具，设置不注册外部团队或成员',()=>{
  const commands=[
    [claudeTask.args(),'Read,Edit,Write,Glob,Grep'],
    [review.command({tool:'claude',scratch:'empty'}).args,''],
    [claudeChat.args('sonnet', 'test-session'),'']
  ]
  for(const [args,allowed] of commands){
    assert.equal(args[0],'-p')
    assert.ok(args.includes('--tools') && args.includes('--setting-sources') && args.includes('--settings'))
    assert.equal(args[args.indexOf('--tools')+1],allowed)
    assert.equal(args[args.indexOf('--setting-sources')+1],'')
    assert.deepEqual(JSON.parse(args[args.indexOf('--settings')+1]),{disableAllHooks:true})
    assert.ok(!args.some(s=>/^--(agents?|teammate-mode|team-name|resume|continue)$/.test(s)))
  }
  const normalized=settings.normalize({...settings.DEFAULTS,cliCatalog:[
    {id:'claude',tool:'claude',teams:true,teammateMode:'auto'},
    {id:'claude-teams',tool:'claude-teams',models:['demo']}
  ]})
  assert.equal(normalized.cliCatalog.some(c=>c.tool==='claude-teams'),false)
  assert.deepEqual(normalized.cliCatalog.find(c=>c.id==='claude'),{id:'claude',tool:'claude',models:[]})
  assert.equal(settings.role({kind:'cli',tool:'claude-teams',cliId:'claude-teams'},[],normalized.cliCatalog),null)
})

test('Agent Teams · 单终端不继承实验配置，伪造的团队输出不触发派发、不入账、不交付', {timeout:45000},async t=>{
  if(!win) await import('../scripts/macos/build-terminal.cjs')
  const {w,h,claude,link}=await setup(t,{
    CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS:'1',CLAUDE_CODE_TEAM_NAME:'foreign',CLAUDE_CODE_AGENT_ID:'other',
    CLAUDE_CONFIG_DIR:'outside'
  })
  if(!win){
    fs.mkdirSync(path.join(h.dir,'.cache'),{recursive:true})
    fs.copyFileSync(interactive.helper,path.join(h.dir,'.cache','CorvixTerminal'))
  }
  // 使用真实调度器与伪终端，只有程序本身由离线样例替代。
  await link('claude')
  await set(w,'cli-mode',{cliId:'claude',cli:true})
  await pick(w,'claude','sonnet')
  assert.equal(claude.calls().length,0)
  assert.ok(!w.data.terminal)
  assert.equal(w.data.chatTarget.granted,false)
  const before=structuredClone(w.data.teams)
  claude.mode('single-cli')
  let output=''
  w.child.on('message',m=>{if(m.terminalOutput)output+=m.terminalOutput.text})
  const prepare=async()=>{
    await w.command('terminal',{action:'prepare'})
    return w.data.terminal.id
  }
  const close=async session=>{
    await w.command('terminal',{action:'close',session})
    await until(()=>!w.data.terminal)
  }
  await close(await prepare())
  assert.equal(claude.calls().length,0)
  const session=await prepare()
  await w.command('terminal',{action:'start',session,confirm:true,cols:100,rows:25,
    args:['--teammate-mode','tmux'],env:{CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS:'1'}})
  try {
    await until(()=>output.includes('shutdown_request denied') || w.data.terminal?.phase==='failed',10000)
    assert.match(output,/TaskCompleted/)
    assert.equal(w.data.terminal.phase,'running')
    assert.match(w.data.settings.cliBusy.claude,/交互终端/)
    await w.command('terminal',{action:'prepare'},/终端/)
    assert.equal(w.task().operations.length,0)
    assert.deepEqual(w.data.teams,before)
    const [run]=claude.calls()
    assert.equal(run.flag,'0')
    assert.equal(run.inherited,false)
    assert.deepEqual(run.args,['--permission-mode','plan','--settings',
      JSON.stringify({env:{CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS:'0'}}),'--model','sonnet'])
  } finally { await close(session) }
  const pid=claude.calls()[0].pid
  assert.ok(pid>1)
  await until(()=>{try{process.kill(pid,0);return false}catch(e){return e.code==='ESRCH'}},8000)
  assert.equal(w.data.settings.cliBusy.claude,undefined)
  assert.equal(w.data.chatTarget.granted,false)
  assert.doesNotMatch(JSON.stringify(w.data),/TaskCompleted|shutdown_request/)
  await w.close()
  const next=h.launch()
  await next.ready()
  assert.ok(!next.data.terminal)
  assert.equal(next.data.chatTarget.granted,false)
  assert.doesNotMatch(JSON.stringify(next.data),/TaskCompleted|shutdown_request/)
  assert.deepEqual(next.data.teams,before)
  assert.equal(next.task().operations.length,0)
  assert.equal(claude.calls().length,1)
})
