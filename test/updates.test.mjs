import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { tempDir, harness, until } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const { latest, validate, newer, download } = require('../runtime/update-feed.cjs')
const { create, preferences } = require('../runtime/updates.cjs')
const { mayRestart, maySwitch } = require('../runtime/install-data.cjs')
const { requirement } = require('../runtime/update-macos.cjs')

const bytes = Buffer.from('public test only')
const tag = 'v0.2.0-beta.2-build.200.6.12'
const fileName = 'Corvix-200.6.12-aaaaaaa-arm64-notarized.dmg'
const record = {
  available: true, approved: true, platform: 'darwin', arch: 'arm64', channel: 'beta',
  version: '0.2.0-beta.2', build: '200.6.12', publishedAt: '2026-12-28T15:29:27Z',
  commit: 'a'.repeat(40), fileName, tag,
  downloadUrl: 'https://github.com/iquhe/corvix/releases/download/' + tag + '/' + fileName,
  size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  releaseNotes: ['升级前核对'], releaseNotesEn: ['Review'],
}
const current = { version: '0.2.0-beta.1', build: '200.6.3' }

test('匿名检查固定官网，不跟随跳转，不发路径、用户信息或凭据', async () => {
  const release = await latest('beta', new AbortController().signal, async (url, opts) => {
    assert.equal(url, 'https://corvix.cc/api/releases/latest?platform=darwin&arch=arm64&channel=beta')
    assert.equal(opts.redirect, 'error')
    assert.equal(opts.credentials, 'omit')
    assert.equal(opts.headers, undefined)
    return Response.json(record)
  })
  assert.equal(release.downloadUrl, record.downloadUrl)
  assert.equal(validate({ available: false }, 'beta'), null)
  for (const value of [{ available: false, downloadUrl: 'unknown' }, null, {}]) assert.throws(() => validate(value,'beta'))
})

test('校验通道、来源、大小、版本、标记、提交及摘要，拒绝伪造字段', () => {
  for (const [name, v] of Object.entries({
    version:'0.2.0', channel:'stable', approved:false, commit:'../bad', tag:'v0.2.0-beta.2', arch:'x64',
    platform:'linux', fileName:'../app', downloadUrl:record.downloadUrl+'?to=other', size:2**31,
    sha256:'a'.repeat(63), publishedAt:'invalid', releaseNotes:[], releaseNotesEn:[null],
  })) assert.throws(() => validate({...record,[name]:v},'beta'), name)
  assert.throws(() => validate(record,'stable'))
  assert.throws(() => requirement('badteam', 'id'))
})

test('版本和构建号分别按数字比较，切换通道也不得降级', () => {
  assert.ok(newer(record,current))
  for (const v of ['0.2.0-beta.10','0.2.0-rc.1','0.2.0','1.0.0-beta.2']) {
    assert.ok(!newer(record, {...current,version:v}))
  }
  assert.ok(!newer(record,{...current,build:record.build}))
  assert.ok(!newer(record,{...current,build:'201.0.0'}))
  assert.ok(newer({...record, version:'0.2.0'},current))
  assert.ok(newer({...record, version:current.version},current))
})

test('离线、摘要不符、中断、超长响应及非 GitHub 跳转不会被当作可安装文件', async t => {
  const signal = new AbortController().signal
  for (const response of [new Response('fail',{status:503}), Response.json({data:'x'.repeat(40000)}), new Response('<html>')])
    await assert.rejects(latest('beta',signal,async()=>response))
  for (const r of [new Response('short'),new Response(Buffer.alloc(bytes.length)),new Response(Buffer.alloc(bytes.length+1)),
    Response.redirect('https://release-assets.githubusercontent.com.evil.invalid/'),Response.redirect('http://release-assets.githubusercontent.com/')]) {
    await assert.rejects(download(record,tempDir(t,'cx-stop-'),signal,()=>{},async()=>r))
  }
  const requests = []
  const file = await download(record,tempDir(t,'cx-ready-'),signal,()=>{},async(url,opt)=>{
    requests.push(url)
    assert.equal(opt.credentials,'omit')
    return requests.length===1?Response.redirect('https://release-assets.githubusercontent.com/test'):new Response(bytes)
  })
  assert.equal(requests.length,2)
  assert.deepEqual(fs.readFileSync(file),bytes)
})

function fixture(t, override={}) {
  const prefs=preferences(tempDir(t,'cx-preferences-'))
  const events=[]
  const f={ data:record, applied:0, discarded:0, confirm:false, prefs, events }
  const service=create({
    current,prefs,notify:s=>events.push(s), confirm:()=>f.confirm,
    request:async url=>url===record.downloadUrl?new Response(bytes):Response.json(f.data),
    install:{prepare:async file=>{
      assert.deepEqual(fs.readFileSync(file),bytes)
      return { discard(){f.discarded++} }
    }},
    commit:async()=>{f.applied++}, ...override,
  })
  t.after(()=>service.close())
  return Object.assign(f,service)
}

test('手动检查、下载、取消重启与再次确认，不重入、不自动安装',async t=>{
  const f=fixture(t)
  assert.deepEqual(f.prefs.read(),{channel:'stable',auto:false})
  assert.equal(f.events.length,0)
  await f.action('channel','beta')
  assert.equal((await f.action('check')).phase,'available')
  await Promise.all([f.action('download'),f.action('download')])
  assert.equal(f.view().phase,'ready')
  assert.equal(f.events.filter(x=>x.phase==='verifying').length,1)
  await f.action('install')
  assert.equal(f.applied,0)
  f.confirm=true
  await Promise.all([f.action('install'),f.action('install')])
  assert.equal(f.applied,1)
})

test('已下载后上游暂停或换包，重新检查前不能重启',async t=>{
  for(const data of [{available:false},{...record,sha256:'b'.repeat(64)}]){
    const f=fixture(t)
    await f.action('channel','beta');await f.action('check');await f.action('download')
    f.confirm=true
    f.data=data
    assert.equal((await f.action('install')).phase,'error')
    assert.equal(f.applied,0)
    assert.equal(f.discarded,1)
  }
})

test('取消或切换通道时丢弃迟到的下载和旧检查',async t=>{
  let resolve
  const f=fixture(t,{request:async()=>new Promise(done=>{resolve=done})})
  await f.action('channel','beta')
  const first=f.action('check')
  await f.action('channel','stable')
  resolve(Response.json(record))
  await first
  assert.equal(f.view().phase,'idle')
  await f.action('channel','beta')
  const second=f.action('check')
  resolve(Response.json(record));await second
  const fetching=f.action('download')
  await f.action('cancel')
  resolve(new Response(bytes));await fetching
  assert.equal(f.view().phase,'idle')
  assert.equal(f.applied,0)
  await f.action('auto',true)
  assert.deepEqual(f.prefs.read(),{channel:'beta',auto:true})
  await f.action('auto',false)
  assert.equal(f.prefs.read().auto,false)
})

test('切库和重启都拦截后台复核、交接、检测、画布和未知状态',()=>{
  for(const data of [
    {tasks:[{reviews:[{status:'sending'}]}]}, {tasks:[{handoffStatus:'sending'}]},
    {tasks:[{handoffs:[{status:'sending'}]}]}, {tasks:[],canvasBusy:true},
    {tasks:[],settings:{profiles:[{extra:[{check:{stage:'检测中'}}]}]}},
    {tasks:[],settings:{profiles:[{check:{stage:'检测中'}}]}}, {tasks:[{op:{}}]},
  ]) {
    assert.ok(!maySwitch(data,false))
    assert.ok(!mayRestart(data,false))
  }
  assert.ok(!mayRestart({tasks:[{reviews:[{status:'unknown'}]}]},false))
  assert.ok(!mayRestart({tasks:[]},true))
  assert.ok(mayRestart({tasks:[]},false))
})

test('真实调度器只对内部安装握手返回空闲回执',async t=>{
  const w=harness(t).launch()
  await w.ready()
  const result=[]
  w.child.on('message',m=>{if(m.updateIdle)result.push(m)})
  w.child.send({type:'update-idle',id:'probe'})
  await until(()=>result.length>0)
  assert.deepEqual(result,[{updateIdle:'probe',idle:true}])
})

test('macOS 同卷交换只接受原目录身份，失败保留现场并可在启动前换回', {skip: process.platform!=='darwin'}, t=>{
  const dir=tempDir(t,'cx-swap-')
  const tool=path.join(dir,'CorvixSwap')
  execFileSync('/usr/bin/xcrun',['swiftc',path.resolve(import.meta.dirname,'../scripts/macos/swap.swift'),'-o',tool])
  const paths=[path.join(dir,'Corvix.app'),path.join(dir,'.corvix-update-test/Corvix.app')]
  for(const [i,p] of paths.entries()) { fs.mkdirSync(p,{recursive:true});fs.writeFileSync(path.join(p,'version'),String(i)) }
  const ids=paths.map(p=>String(fs.statSync(p,{bigint:true}).ino))
  const read=()=>paths.map(p=>fs.readFileSync(path.join(p,'version'),'utf8'))
  assert.throws(()=>execFileSync(tool,[...paths,'0','0']))
  assert.deepEqual(read(),['0','1'])
  execFileSync(tool,[...paths,...ids])
  assert.deepEqual(read(),['1','0'])
  execFileSync(tool,[...paths,...ids.reverse()])
  assert.deepEqual(read(),['0','1'])
})
