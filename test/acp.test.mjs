import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import test from 'node:test'
import {harness, makeRepo, until, tempDir, alive} from './helpers/harness.mjs'
import {randomUUID} from 'node:crypto'
import state from '../runtime/state.cjs'
import settings from '../runtime/settings.cjs'
import {idle,items} from './helpers/chat.mjs'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
import acp from '../runtime/acp.cjs'

const win = process.platform === 'win32'
const choice = (model='demo-a') => ({ kind:'cli', tool:'agy', cliId:'agy', model })
const select = (w,model,error) => w.command('chat-executor',{value:choice(model)},error)
const grant = w => w.command('chat-grant',{bind:w.data.chatTarget.bind})
const send = (w,text,extra={},error) => w.command('chat-send',{text,bind:w.data.chatTarget.bind,...extra},error)

function fixture(t) {
  const dir=tempDir(t,'corvix acp 离线-')
  const bin=path.join(dir,win?'agy.exe':'agy')
  const log=path.join(dir,'calls.jsonl')
  const script=path.join(import.meta.dirname,'fixtures','fake-acp.mjs')
  if(win){
    const source=path.join(dir,'Fixture.cs')
    const quote=s=>JSON.stringify(s)
    fs.writeFileSync(source,'\ufeffusing System.Diagnostics;class Fixture { static int Main(string[] args) { var p=new ProcessStartInfo('+quote(process.execPath)+', '+quote('"'+script+'" "'+log+'" ')+'+string.Join(" ",args)); p.UseShellExecute=false; var c=Process.Start(p);c.WaitForExit();return c.ExitCode;} }')
    const csc=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
    const r=spawnSync(csc,['/nologo','/target:exe','/out:'+bin,source],{encoding:'utf8'})
    assert.equal(r.status,0,r.stdout)
  } else fs.writeFileSync(bin,'#!/bin/sh\nexec "'+process.execPath+'" "'+script+'" "'+log+'" "$@"\n',{mode:0o755})
  const calls=method=>(fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse):[]).filter(x=>x.method===method)
  const mode=s=>fs.writeFileSync(log+'.mode',s)
  return {bin,calls,mode,log}
}
async function setup(t) {
  const f=fixture(t)
  const h=harness(t,{env:{CORVIX_CLAUDE_PATH:path.join(import.meta.dirname,'missing-claude.exe')}})
  const w=h.launch()
  await w.ready()
  const repo=makeRepo(t)
  await w.command('open-repo',{path:repo})
  await w.command('new',{item:'chat',path:repo})
  await w.command('settings',{action:'save-cli',cliId:'agy',path:f.bin,models:[]})
  const link=(error)=>w.command('settings',{action:'connect-agy',confirm:true,cliId:'agy',path:f.bin},error)
  return {...f,w,h,link}
}

test('ACP · 发现与连接分开，显式选择、单独授权、当前模型与有限文字上下文',async t=>{
  const {w,h,link,calls,bin}=await setup(t)
  await w.command('settings',{action:'detect'})
  assert.equal(w.data.settings.clis.agy.path,bin)
  assert.equal(calls('initialize').length,0)
  await w.command('settings',{action:'connect-agy',cliId:'agy',path:bin},/核对/)
  await link()
  assert.deepEqual(w.data.settings.cliCatalog.find(c=>c.id==='agy').models,['demo-a','demo-b'])
  assert.equal(calls('session/prompt').length,0)
  for(const role of ['executor','reviewer'])await w.command('settings',{action:'set-role',role,value:choice()},/无效/)
  await w.command('agent-profile',{action:'save',profile:{name:'拒绝',prompt:'无',access:'read',executor:choice()}},/Codex/)
  await select(w,'unknown',/不在设置/)
  await select(w,'demo-b')
  assert.equal(w.data.chatTarget.granted,false)
  await send(w,'不能偷发',{},/同意/)
  await grant(w)
  await w.command('chat-access',{access:'write'},/文字/)
  await send(w,'技能',{skills:['fake']},/文字/)
  await send(w,'错授权',{bind:'wrong'},/接收方/)
  await send(w,'记住青柠')
  await idle(w)
  assert.equal(items(w,'assistant').at(-1)?.text,'已收到文字',JSON.stringify(items(w,'note').slice(-3)))
  assert.equal(w.task().operations.at(-1).phase,'正常退出')
  assert.equal(calls('session/set_config_option')[0].params.value,'demo-b')
  assert.equal(calls('session/prompt')[0].params.prompt[0].text,'记住青柠')
  assert.notEqual(calls('session/new').at(-1).params.cwd,w.task().repo.workspace)
  assert.ok(!fs.existsSync(calls('session/new').at(-1).params.cwd))
  await w.close()
  const x=h.launch()
  await x.ready()
  await send(x,'权限')
  await idle(x)
  assert.equal(items(x,'assistant').at(-1)?.text,'未执行')
  assert.match(calls('session/prompt')[1].params.prompt[0].text,/青柠/)
  await select(x,'demo-a')
  assert.equal(x.data.chatTarget.granted,false)
  await grant(x)
  await send(x,'其他模型')
  await idle(x)
  assert.equal(calls('session/prompt')[2].params.prompt[0].text,'其他模型')
  await x.command('settings',{action:'toggle-cli',cliId:'agy',enabled:false})
  assert.equal(x.data.chatTarget.ok,false)
  await x.command('chat-send',{text:'绕过'},/停用/)
})

test('ACP · 不兼容、登录、模式与选择失败均不发送，重连不复用旧同意',async t=>{
  const {w,link,calls,mode}=await setup(t)
  for(const [scenario,error] of [['protocol',/v1/],['auth',/登录/],['auto',/Default/]]){
    mode(scenario)
    await link(error)
    assert.ok(!JSON.stringify(w.data).includes('/private/stub'))
  }
  mode('wrong')
  await link()
  await select(w,'demo-b')
  await grant(w)
  await send(w,'测试')
  await idle(w)
  assert.equal(calls('session/prompt').length,0)
  assert.equal(w.task().operations.at(-1).phase,'非零退出')
  mode('elevate')
  await send(w,'拒绝提权')
  await idle(w)
  assert.equal(calls('session/prompt').length,0)
  await link()
  assert.equal(w.data.chatTarget.granted,false)
})

test('ACP · 断线无回执不重派，授权必须对应本轮，不透传原始错误',async t=>{
  const {w,h,link,calls}=await setup(t)
  await link()
  await select(w)
  await grant(w)
  await send(w,'断线')
  await idle(w)
  assert.equal(w.data.chat.retryUnknown,w.task().operations.at(-1).id)
  await w.command('chat-send',{retry:true,bind:w.data.chatTarget.bind},/确认/)
  await w.close()
  const x=h.launch()
  await x.ready()
  assert.equal(calls('session/prompt').length,1)
  await send(x,'失败')
  await idle(x)
  assert.ok(!JSON.stringify(x.data).includes('private-error-token'))
  await send(x,'错误帧')
  await idle(x)
  assert.ok(x.data.chat.retryUnknown)
  assert.equal(calls('session/prompt').length,3)
  await select(x,'demo-b')
  await grant(x)
  assert.equal(x.data.chat.retry,false)
  await x.command('chat-send',{retry:true,bind:x.data.chatTarget.bind},/没有可以重试/)
})

test('ACP · 旧连接与新路径隔离，变更工具后不能直接沿用授权',async t=>{
  const {w,bin,link,calls}=await setup(t)
  await link()
  await select(w)
  await grant(w)
  const bind=w.data.chatTarget.bind
  await link()
  assert.equal(w.data.chatTarget.granted,false)
  await w.command('chat-grant',{bind},/接收方/)
  await grant(w)
  fs.renameSync(bin,bin+'.previous')
  await send(w,'不要发送',{},/路径|工具/)
  assert.equal(calls('session/prompt').length,0)
})

test('ACP · 在途保护与取消回执，停止后重连',async t=>{
  const {w,link,calls}=await setup(t)
  await link()
  await select(w)
  await grant(w)
  await send(w,'等待')
  await until(()=>calls('session/prompt').length===1 && w.task().op?.child)
  await w.command('settings',{action:'toggle-cli',cliId:'agy',enabled:false},/正在使用/)
  await send(w,'插话',{},/处理中/)
  await w.command('stop')
  await idle(w)
  assert.equal(calls('session/cancel').length,1)
  assert.equal(w.task().operations.at(-1).phase,'已停止')
  await send(w,'继续')
  await idle(w)
  assert.equal(calls('session/prompt').at(-1).params.prompt[0].text,'继续')
})

test('ACP · 断包、错误编号、越界输出与不支持的能力',async()=>{
  for (const scenario of ['broken','id','size','method']) {
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
    const client=acp.connect(child,{timeout:1000})
    const pending=client.open('/demo')
    const write=value=>child.stdout.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n')
    if(scenario==='broken')child.stdout.write('not-json\n')
    if(scenario==='id')write({id:51,result:{}})
    if(scenario==='size')child.stdout.write('x'.repeat(1048577))
    if(scenario==='method'){
      write({method:'terminal/create',id:'x',params:{}})
      assert.match(child.stdin.read().toString(),/Unsupported client capability/)
      child.stdout.end()
    }
    await assert.rejects(pending,/ACP/)
    await client.close()
  }
})

for (const mode of ['hang-connect','hang-turn']) test('ACP · 在途取消回收继承管道的孙进程与临时目录 '+mode, {timeout:25000}, async t=>{
  const {w,bin,link,log,mode:setMode}=await setup(t)
  if(mode==='hang-turn'){
    await link()
    await select(w)
    await grant(w)
    setMode(mode)
    await send(w,'不回应取消')
  }else{
    setMode(mode)
    w.child.send({protocol:1,type:'settings',id:randomUUID(),action:'connect-agy',confirm:true,cliId:'agy',path:bin})
  }
  const mark=log+'.inner'
  await until(()=>fs.existsSync(mark)&&fs.statSync(mark).size>0)
  const {pid,dir}=JSON.parse(fs.readFileSync(mark))
  assert.ok(alive(pid))
  if(mode==='hang-turn'){
    await w.command('stop')
    await until(()=>!w.task().op,12000)
    assert.ok(!w.data.settings.cliBusy.agy)
    assert.equal(w.data.chat.retryUnknown,w.task().operations.at(-1).id)
  }else{
    assert.equal(w.data.settings.connectingAgy,true)
    await w.close()
  }
  await until(()=>!alive(pid)&&!fs.existsSync(dir),3000)
})

for(const previous of [false,true])test('ACP · 未消费批准重启后仅重试最后一次原文，含先前完成轮='+previous,async t=>{
  const {h,w,link,calls}=await setup(t)
  await link()
  await select(w)
  await grant(w)
  if(previous){
    await send(w,'第一条已完成消息')
    await idle(w)
  }
  const taskId=w.task().id
  const target=w.data.chatTarget
  await w.close()
  // 只在本次临时库构造“已批准、未派发”的真实事务边界。
  const db=state.open(h.root)
  const text='这一条尚未派发'
  try {
    const item=db.get(taskId), id=randomUUID()
    item.op={id:randomUUID(),kind:'chat',access:'read',tool:{name:'agy',cliId:'agy',bind:target.bind,model:target.model},
      approved:Date.now(),version:item.versions.length,hash:item.versions.at(-1).hash,phase:'已批准',acpUser:id}
    db.save(item,null,'acquire',[{id,kind:'user',body:{role:'user',content:text},at:Date.now()}])
  }finally{db.db.close()}
  const x=h.launch()
  await x.ready()
  assert.equal(x.task().operations.at(-1).phase,'批准失效')
  assert.equal(x.data.chat.retry,true)
  assert.equal(calls('session/prompt').length,Number(previous))
  await x.command('chat-send',{retry:true,bind:x.data.chatTarget.bind})
  await idle(x)
  const prompt=calls('session/prompt').at(-1).params.prompt[0].text
  assert.equal(prompt.split('\n').at(-1),text)
  assert.equal(calls('session/prompt').length,Number(previous)+1)
})

test('ACP · CRLF 空行、写入前关闭和未接到首帧时不得报告已发出',async()=>{
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()})
  const client=acp.connect(child,{timeout:1000})
  const start=client.open('/demo')
  child.stdout.write('\r\n{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\r\n')
  await new Promise(resolve=>setImmediate(resolve))
  child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:2,result:{sessionId:'s',modes:{currentModeId:'default'},
    configOptions:[{id:'model',currentValue:'demo-a',options:[{value:'demo-a'}]}]}})+'\n')
  const catalog=await start
  child.stdin.end()
  let sent=false
  await assert.rejects(client.prompt('demo-a',catalog,'测试',()=>{sent=true}),/关闭/)
  assert.equal(sent,false)
  await client.close()
  const r=spawnSync(process.execPath,[path.join(import.meta.dirname,'../runtime/acp-chat-runner.cjs'),randomUUID(),'worker'],{input:'',encoding:'utf8',timeout:5000})
  assert.equal(r.status,1)
  assert.equal(JSON.parse(r.stdout).done.submitted,false)
  const raw={kind:'cli',tool:'agy'}
  const s=settings.normalize({executor:raw,reviewer:{...raw,path:path.resolve('other.exe')}})
  assert.deepEqual(s.cliCatalog.filter(c=>c.tool==='agy'),[{id:'agy',tool:'agy',models:[]}])
  assert.equal(s.executor.kind,'invalid')
})
