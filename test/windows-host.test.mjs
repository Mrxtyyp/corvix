import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
const require=createRequire(import.meta.url)
const secrets=require('../runtime/secrets.cjs')
const win=process.platform==='win32'

test('凭据仅走标准输入，后端拒绝、缺失与未知状态分开',()=>{
  const entries = new Map()
  const secret = 'test-' + randomUUID()
  const vault = secrets.windowsVault((args, input)=>{
    assert.ok(!JSON.stringify(args).includes(secret))
    const [op,key]=args
    if(op==='save')entries.set(key,input)
    if(op==='remove')entries.delete(key)
    if(op==='get' || op==='lookup')return entries.has(key) ? {status:0,stdout:entries.get(key)} : {status:44}
    return {status:0}
  })
  assert.throws(()=>vault.set('../bad',secret))
  assert.throws(()=>vault.set('test','short'))
  vault.set('test',secret)
  assert.equal(vault.get('test'),secret)
  vault.remove('test')
  assert.equal(vault.get('test'),null)
  const blocked=secrets.windowsVault(()=>({status:1,stdout:secret}))
  assert.equal(blocked.lookup('test'),'unknown')
  assert.throws(()=>blocked.set('test',secret), e=>!e.message.includes(secret))
  assert.throws(()=>blocked.remove('test'))
})

test('Windows 当前用户的合成凭据跨进程读写、覆盖和删除', {skip:!win},()=>{
  const ref='test-'+randomUUID()
  const a=secrets.backend()
  assert.equal(a.lookup(ref),'absent')
  const value=randomUUID()
  try {
    a.set(ref,value)
    assert.equal(secrets.backend().get(ref),value)
    a.set(ref,value+'-2')
    assert.equal(a.get(ref),value+'-2')
  } finally {a.remove(ref)}
  assert.equal(a.lookup(ref),'absent')
})

test('Windows 受控工作进程保持参数和管道，收到退出时后代也已结束', {skip:!win,timeout:20000},async t=>{
  const host = require('../runtime/windows-host.cjs')
  const strange=['','中文 文件夹','a"b','ab\\','a\\\\"b','&& exit']
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cx-group-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}))
  // 后代脱离 Node 自身的生命周期，单独验证外层 Job 在父进程退出后仍等待它完成。
  const descendant="setTimeout(()=>require('node:fs').writeFileSync('complete','ok'),400)"
  const script="const s=require('node:fs').readFileSync(0,'utf8');console.log(JSON.stringify([s,...process.argv.slice(1)]));const c=require('node:child_process').spawn(process.execPath,['-e',"+JSON.stringify(descendant)+"],{detached:true,windowsHide:true,stdio:'ignore'});c.unref()"
  const child=host.run(process.execPath,['-e',script,...strange],{cwd:dir,stdio:['pipe','pipe','pipe']})
  const watchdog=setTimeout(()=>child.kill(),10000)
  t.after(()=>{clearTimeout(watchdog);if(child.exitCode===null)child.kill()})
  const started=Date.now()
  let out=''
  child.stdout.on('data',b=>out+=b)
  child.stdin.end('offline')
  let stderr=''
  child.stderr.on('data',b=>stderr+=b)
  const [code]=await once(child,'close')
  if(code!==0) console.error('runner exit',code,stderr.slice(0,300),out.length)
  assert.equal(code,0)
  assert.deepEqual(JSON.parse(out),['offline',...strange])
  assert.equal(fs.readFileSync(path.join(dir,'complete'),'utf8'),'ok')
  assert.ok(Date.now()-started>=400)
})

test('Windows 命令超时只停止自己创建的任务树', {skip:!win,timeout:20000},async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cx-win-'))
  t.after(()=>fs.rmSync(root,{force:true,recursive:true,maxRetries:5}))
  const {runCommand}=require('../runtime/agent-tools.cjs')
  const script="const c=require('node:child_process').spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{detached:true,windowsHide:true,stdio:'ignore'});console.log(c.pid);c.unref();setTimeout(()=>{},30000)"
  const r=await runCommand(root,{cmd:process.execPath,args:['-e',script]},{timeout:2500,home:root})
  assert.equal(r.timedOut,true)
  assert.ok(r.groupGone)
  const pid=Number(r.stdout.trim())
  assert.ok(pid>1)
  await wait(300)
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'})
})

test('Windows 离线派发，批准、隔离写入、退出回执与重开', {skip:!win,timeout:60000},async t=>{
  const {harness,makeRepo,newTask,implement}=await import('./helpers/harness.mjs')
  const repo=makeRepo(t)
  const h=harness(t)
  const w=h.launch()
  const task=await newTask(w,repo)
  const op=await implement(w)
  assert.equal(op.phase,'正常退出')
  assert.equal(op.toolExit,0)
  assert.equal(op.session,'offline-01')
  const received=h.calls().filter(c=>c.prompt)
  assert.equal(received.length,1)
  assert.match(received[0].prompt,/notes\.txt/)
  assert.equal(fs.existsSync(path.join(repo,'notes.txt')),false)
  assert.equal(fs.readFileSync(path.join(task.repo.workspace,'notes.txt'),'utf8'),'A')
  await w.close()
  const next=h.launch()
  await next.ready()
  assert.equal(next.task().versions.length,2)
  assert.ok(!next.task().op)
})

test('Windows 离线派发，停止仍在运行的本机替身后才释放占用', {skip:!win,timeout:60000},async t=>{
  const {harness,makeRepo,newTask,until}=await import('./helpers/harness.mjs')
  const repo=makeRepo(t)
  const w=harness(t,{vars:{FAKE_CODEX_SCENARIO:'slow'}}).launch()
  const task=await newTask(w,repo)
  await w.command('preview',{item:'implement'})
  await w.command('approve')
  await until(()=>!!w.task().op?.child)
  const {pid,child}=w.task().op
  await w.command('stop')
  await until(()=>!w.task().op)
  for(const p of [pid,child])assert.throws(()=>process.kill(p,0),{code:'ESRCH'})
  assert.ok(!fs.existsSync(path.join(task.repo.workspace,'notes.txt')))
})

test('Windows 受控工作只使用本次 home，隔离 CLI 不读取宿主用户目录', {skip:!win},async t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'cx-user-')))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}))
  const {runCommand}=require('../runtime/agent-tools.cjs')
  const keys=['USERPROFILE','LOCALAPPDATA','APPDATA','TEMP','TMP','HOME']
  const probe='console.log(JSON.stringify('+JSON.stringify(keys)+'.map(k=>process.env[k])))'
  const r=await runCommand(root,{cmd:process.execPath,args:['-e',probe]},{home:root})
  assert.equal(r.code,0)
  assert.ok(JSON.parse(r.stdout).every(d=>d===root))
  const codex=require('../runtime/codex.cjs')
  const env=codex.env({...process.env,CORVIX_USER_HOME:root,CORVIX_USER_TMPDIR:root})
  assert.ok(keys.every(k=>env[k]===root || env[k].startsWith(root+path.sep)))
})
