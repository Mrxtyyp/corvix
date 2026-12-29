import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import test from 'node:test'
import {harness, makeRepo, until, tempDir} from './helpers/harness.mjs'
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
  return {bin,calls,mode}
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
