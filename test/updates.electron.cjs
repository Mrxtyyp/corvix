// 真实打包界面和更新状态机。网络、安装副本及重启由本机替身提供。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session, dialog } = require('electron')
const { create, preferences } = require('../runtime/updates.cjs')
const { GuardError } = require('../runtime/repository.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'cx-update-ui-'))
for (const name of ['userData','sessionData','crashDumps']) app.setPath(name,dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
const visible = process.argv.includes('--visible')
const bytes = Buffer.alloc(2097152, 65)
const tag = 'v0.2.0-beta.2-build.200.5.26'
const fileName = 'Corvix-200.5.26-aaaaaaa-arm64-notarized.dmg'
const release = { available:true,approved:true,platform:'darwin',arch:'arm64',channel:'beta',
  version:'0.2.0-beta.2',build:'200.5.26',commit:'a'.repeat(40),tag,fileName,
  downloadUrl:'https://github.com/iquhe/corvix/releases/download/'+tag+'/'+fileName,
  size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),publishedAt:'2026-12-29T12:00:00Z',
  releaseNotes:['更新前检查运行中的任务，避免中断工作。','切换通道时清除已失效的安装包。'], releaseNotesEn:['Update test'] }
const data={ tasks:[], agents:[], epoch:1, serial:1, history:0, settings:{
  theme:'light',profiles:[],executor:{kind:'cli',tool:'codex'},cliCatalog:[],
} }
let service
app.on('window-all-closed',()=>{ if (visible) app.quit() })
app.on('will-quit',()=>service?.close())
process.once('exit',()=>fs.rmSync(dir,{force:true,recursive:true,maxRetries:4}))

async function run() {
  const win=new BrowserWindow({width:1150,height:760,useContentSize:true,titleBarStyle:'hiddenInset',show:visible,
    webPreferences:{preload:path.resolve(__dirname,'../runtime/preload.cjs'),sandbox:true,
      contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
  const wc=win.webContents
  session.defaultSession.enableNetworkEmulation({offline:true})
  let downloads=0,applied=0
  service=create({
    current:{version:'0.2.0-beta.1',build:'200.5.10'},prefs:preferences(dir),
    notify:s=>{if(!win.isDestroyed())wc.send('update',s)},
    request:async (url,options)=>{
      if(url===release.downloadUrl){
        downloads++
        if(visible) await wait(5000,undefined,{signal:options.signal})
        return new Response(bytes)
      }
      assert.ok(url.startsWith('https://corvix.cc/api/releases/latest?'))
      return Response.json(url.endsWith('=beta') ? release : {available:false})
    },
    confirm:()=>!visible || dialog.showMessageBoxSync(win,{buttons:['模拟安装','取消'],defaultId:1,cancelId:1,
      message:'更新演练',detail:'只验证运行中任务保护，不修改应用或退出。'})===0,
    install:{prepare:async f=>{
      assert.equal(fs.statSync(f).size,bytes.length)
      return {discard(){}}
    }},
    commit:async()=>{applied++;throw new GuardError('请先结束运行中的任务、生成与检测，核实未知结果后再更新。')},
  })
  ipcMain.on('update-read',e=>e.reply('update',service.view()))
  ipcMain.handle('update',(_e,op,v)=>service.action(op,v))
  ipcMain.handle('account',()=>({}))
  ipcMain.on('command',(_,req)=>{
    if(req.type==='read')wc.send('projection',{data})
    else if(['canvas','skills'].includes(req.type))wc.send('projection',{[req.type]:{id:req.id,kind:req.kind,list:[]}})
  })
  await win.loadFile(path.resolve(__dirname,'../dist/index.html'))
  if(visible)return
  const js=(fn,...args)=>wc.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true)
  async function until(fn) {for(let i=0;i<120;i++){if(await fn())return;await wait(35)}throw Error('更新窗口等待超时 '+fn)}
  const click=label=>until(()=>js(text=>{
    const el=[...document.querySelectorAll('button:enabled')].find(b=>b.getClientRects().length&&(b.textContent.trim()===text||b.getAttribute('aria-label')===text))
    if(el)el.click()
    return !!el
  },label))
  const has=label=>until(()=>js(t=>document.querySelector('.update-panel')?.textContent.includes(t),label))
  await click('模型与工具');await click('关于 Corvix')
  await has('检查更新')
  await click('检查更新');await has('当前通道还没有可用版本')
  await js(()=>{const input=document.querySelector('[aria-label="更新通道"]');input.value='beta';input.dispatchEvent(new Event('change',{bubbles:true}))})
  await has('内测版可能不稳定')
  await click('检查更新');await has('发现新版本')
  for (const [w,h] of [[1150,760],[720,520]]) {
    win.setContentSize(w,h)
    await until(()=>js(width=>innerWidth===width,w))
    await wait(150)
    assert.ok(await js(()=>{
      const dialog=document.querySelector('dialog'), panel=document.querySelector('.update-panel')
      const button=panel.querySelector('.primary').getBoundingClientRect()
      return panel.scrollWidth<=panel.clientWidth+1 && dialog.scrollWidth<=dialog.clientWidth+1 && button.bottom<innerHeight
    }))
    if(process.env.CX_UPDATE_SHOTS)fs.writeFileSync(path.join(process.env.CX_UPDATE_SHOTS,'update-'+w+'.png'),(await wc.capturePage()).toPNG())
  }
  await click('下载更新');await has('已验证，可安装')
  await click('关闭');await click('切换列表');await click('模型与工具');await has('已验证，可安装')
  await click('更新并重启');await has('请先结束运行中的任务')
  assert.equal(applied,1);assert.equal(downloads,1)
  await click('放弃更新');await has('检查更新')
  await js(()=>document.querySelector('[role=switch]').click())
  await until(()=>service.view().auto)
  console.log('更新面板：双尺寸、暂停、切换、下载、关闭重开、忙态、放弃与开关通过')
}

app.whenReady().then(run).then(() => { if (!visible) return finish(0) }, async error => {
  console.error(error)
  await finish(1)
}).catch(error => { console.error(error); app.exit(1) })

async function finish(code) {
  service?.close()
  for (const win of BrowserWindow.getAllWindows()) win.destroy()
  // 先等 Chromium 的会话写入结束，避免测试档在退出清理后又被创建。
  assert.equal(fs.realpathSync(session.defaultSession.storagePath), fs.realpathSync(dir))
  await session.defaultSession.clearStorageData()
  app.exit(code)
}
