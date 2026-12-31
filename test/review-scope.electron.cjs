// 接入正式调度器和离线回环服务，人工演示只允许预览与取消。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const manual = process.argv.includes('--manual')
const runner = process.argv.includes('--runner-cleanup')
const tmp = require('node:os').tmpdir()
if (runner) {
  assert.equal(process.platform,'win32')
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
  assert.match(path.basename(tmp),/^cx-review-[a-f0-9-]{36}$/i)
}
const dir=fs.mkdtempSync(path.join(tmp,'cx-review-'))
for(const key of ['userData','sessionData','crashDumps']) app.setPath(key,dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed',()=>{})
if(!runner)process.once('exit',()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}))

async function check(flow){
  const { mixedReview }=await import('./helpers/review-scope.mjs')
  const { makeRepo }=await import('./helpers/harness.mjs')
  const clean=[], unexpected=[]
  const sample=runner?makeRepo({after(){}}):undefined
  if(sample)assert.equal(path.dirname(path.dirname(sample)),fs.realpathSync.native(tmp))
  let win,listen
  try {
    const { w,team,sent,initial:count }=await mixedReview({after:f=>clean.unshift(f)},flow,'qa',{
      ELECTRON_RUN_AS_NODE:'1', CORVIX_CLAUDE_PATH:path.join(dir,'missing.exe'),
    },false,sample)
    win=new BrowserWindow({width:1360,height:900,useContentSize:true,show:manual,titleBarStyle:'hiddenInset',
      webPreferences:{preload:path.resolve(__dirname,'../runtime/preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
    const wc=win.webContents
    listen=(e,r)=>{
      if(e.sender!==wc)return
      if(r.type==='read')return wc.send('projection',{data:w.data})
      if(['skills','canvas'].includes(r.type)&&r.kind==='list')return wc.send('projection',{[r.type]:{id:r.id,kind:r.kind,list:[]}})
      if(r.type==='team'&&['prepare','cancel'].includes(r.action))return w.child.send(r)
      unexpected.push(r.type)
    }
    ipcMain.on('command',listen)
    w.child.on('message',m=>{if(!win.isDestroyed()&&m.data)wc.send('projection',m)})
    const js=(fn,...args)=>wc.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true)
    const see=async(fn,...args)=>{
      for(let i=0;i<150;i++){if(await js(fn,...args))return;await wait(40)}
      throw Error('窗口等待超时 '+fn+' '+args)
    }
    const click=async(s,label='')=>{
      await see((sel,l)=>[...document.querySelectorAll(sel)].some(x=>!x.disabled&&x.textContent.includes(l)),s,label)
      await js((sel,l)=>[...document.querySelectorAll(sel)].find(x=>!x.disabled&&x.textContent.includes(l)).click(),s,label)
    }
    const edit=async text=>{
      await js(()=>document.querySelector('.tc-next textarea').select())
      await wc.insertText(text)
      await see(v=>document.querySelector('.tc-next textarea').value===v,text)
    }
    await win.loadFile(path.resolve(__dirname,'../dist/index.html'))
    await click('[data-section=teams]')
    await see(()=>document.querySelectorAll('.review-choices button').length===2)
    const initial=await js(()=>document.querySelector('.tc-next').innerText)
    assert.match(initial,/待答复/)
    if(flow)assert.match(initial,/需求分析师.*已通过，不重发/)
    assert.match(initial,/重试.*技术架构师/)
    if(manual){
      console.log('拆分复验演示就绪',process.pid,flow?'工作流':'普通协作')
      await new Promise(resolve=>win.once('closed',resolve))
    }else{
      const answer='空备注保留为空，不补短横线。'
      const retry='重新核对字段类型。'
      await edit(retry)
      await click('.review-choices button','答复')
      await see(()=>document.querySelector('.tc-next textarea')?.value===''&&document.querySelector('.tc-next button.primary')?.disabled)
      assert.match(await js(()=>document.querySelector('.reply-questions').innerText),/空备注应显示什么/)
      await edit(answer)
      if(process.env.CX_SHOTS){
        await wait(300)
        // 普通协作的左侧交付区包含真实临时目录，公开样例只截右侧操作面板。
        const rect = !flow ? await js(()=>{
          const {x,y,width,height}=document.querySelector('.tc-next').getBoundingClientRect()
          return {x:Math.floor(x),y:Math.floor(y),width:Math.ceil(width),height:Math.ceil(height)}
        }) : undefined
        fs.writeFileSync(path.join(process.env.CX_SHOTS,'desk-review-scope-'+(flow?'flow':'standard')+'.png'),(await wc.capturePage(rect)).toPNG())
      }
      for(const [label,role,text,other] of [['答复','qa',answer,retry],['重试','arch',retry,answer]]){
        await click('.review-choices button',label)
        await see(v=>document.querySelector('.tc-next textarea')?.value===v,text)
        await click('.tc-next button.primary','预览复验'+label)
        await see(()=>!!document.querySelector('dialog[open] .review-notice'))
        const p=team().preview
        assert.deepEqual(p.packets.map(r=>r.role),[role])
        assert.ok(p.packets[0].text.includes(text)&&!p.packets[0].text.includes(other))
        const modal=await js(()=>document.querySelector('dialog[open] .review-notice').innerText)
        assert.ok(modal.includes(label)&&modal.includes(role==='qa'?'测试工程师':'技术架构师')&&modal.includes('再次计费'))
        await click('dialog[open] .actions button','取消')
        await see(()=>!document.querySelector('dialog[open]'))
      }
      win.setContentSize(720,600)
      await see(()=>innerWidth<=720)
      assert.ok(await js(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('.tc-next').scrollWidth<=document.querySelector('.tc-next').clientWidth))
      assert.ok(!team().preview)
    }
    assert.equal(sent.length,count)
    assert.deepEqual(unexpected,[])
    console.log('答复和重试分开预览通过',process.platform,flow?'工作流':'普通协作','新增请求 0')
  }finally{
    if(listen)ipcMain.off('command',listen)
    if(win&&!win.isDestroyed())win.destroy()
    for(const f of clean)await f()
  }
}
const timer=manual?null:setTimeout(()=>app.exit(1),150000)
app.whenReady().then(async()=>{
  session.defaultSession.enableNetworkEmulation({offline:true})
  session.defaultSession.webRequest.onBeforeRequest((r,cb)=>cb({cancel:!/^(file|data):/.test(r.url)}))
  ipcMain.handle('account',()=>({}))
  if(manual)await check(process.argv.includes('--flow'))
  else {await check(false);await check(true)}
  clearTimeout(timer)
  app.quit()
}).catch(e=>{console.error(e);app.exit(1)})
