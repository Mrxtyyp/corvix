// 两个真实临时仓库、同一窗口和回环服务。延迟提交仅用于测试已切换的对话能否收到旧请求。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const manual = process.argv.includes('--manual')
const runner = process.argv.includes('--runner-cleanup')
const temp = require('node:os').tmpdir()
if (runner) {
  assert.equal(process.platform,'win32')
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
  assert.match(path.basename(temp),/^cx-isolation-[a-f0-9-]{36}$/i)
}
const dir = fs.mkdtempSync(path.join(temp,'cx-isolation-'))
for (const key of ['userData','sessionData','crashDumps']) app.setPath(key,dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed',()=>{})
if (!runner) process.once('exit',()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}))

async function run() {
  const { pair, select } = await import('./helpers/project-isolation.mjs')
  const { say } = await import('./helpers/chat.mjs')
  const { ask, find } = await import('./helpers/skills.mjs')
  const { until } = await import('./helpers/harness.mjs')
  const cleanup = []
  const t = {after:fn=>cleanup.unshift(fn)}
  session.defaultSession.enableNetworkEmulation({offline:true})
  session.defaultSession.webRequest.onBeforeRequest((r,cb)=>cb({cancel: !/^(file|data):/.test(r.url)}))
  let win
  try {
    // Windows Electron 删除带只读 Git 对象的源目录会报 EPERM。仅 CI 临时源仓库由外层在退出后清理。
    // 回环服务与调度器依然使用 t 的关闭钩子，桌面本机和 Node 测试也保留原有清理路径。
    const sourceScope = runner ? { after() {} } : t
    const {a,b,w,profile,seen,mock} = await pair(t,(_,i)=>({
      content:i===1?'商城订单按支付时间排序。':'门店订单按取货时间排序。',
    }), {skills:true,sourceScope,env:{ELECTRON_RUN_AS_NODE:'1',CORVIX_CLAUDE_PATH:path.join(dir,'missing.exe')}})
    if (runner) for (const row of [a,b]) assert.equal(path.dirname(path.dirname(row.source)),fs.realpathSync.native(temp))
    for (const row of [a,b]) {
      await select(w,row)
      const skill=await find(w,'audit')
      await ask(w,'toggle',{skill:skill.id,on:true,hash:skill.hash})
      row.skill=skill.id
      await say(w,row.tag+' · 订单导出')
      fs.writeFileSync(path.join(row.dir,row.tag+'字段.md'),row.tag+'文件正文')
    }
    assert.notEqual(a.skill,b.skill)
    await w.command('agent-profile',{action:'save',profile:{
      name:'字段复核',prompt:'检查字段顺序',access:'read',directory:'',skills:[],executor:{kind:'api',profile,model:'chat-m'},
    }})
    await select(w,a)
    const before=mock.requests.length
    assert.equal(seen.length,2)
    const held=[],unexpected=[],rejected=new Set()
    win=new BrowserWindow({width:1320,height:820,useContentSize:true,show:manual,titleBarStyle:'hiddenInset',
      webPreferences:{preload:path.resolve(__dirname,'../runtime/preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
    const wc=win.webContents
    ipcMain.handle('account',()=>({}))
    ipcMain.on('command',(e,r)=>{
      if(e.sender!==wc)return
      if(r.type==='read')return wc.send('projection',{data:w.data})
      if(r.type==='canvas'&&r.kind==='list')return wc.send('projection',{canvas:{id:r.id,kind:r.kind,list:[]}})
      if(r.type==='select'||(r.type==='skills'&&r.kind==='list')||
        (r.type==='handoff'&&['open','close','prepare','cancel'].includes(r.action)))return w.child.send(r)
      if(!manual&&r.type==='chat-send')return held.push(r)
      unexpected.push(r.type)
    })
    w.child.on('message',msg=>{
      if(msg.id&&msg.error&&held.some(x=>x.id===msg.id))rejected.add(msg.id)
      if(!win.isDestroyed()&&(msg.data||msg.skills))wc.send('projection',msg)
    })
    const js=(fn,...args)=>wc.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true)
    async function see(fn,...args){
      for(let i=0;i<170;i++){if(await js(fn,...args))return;await wait(50)}
      throw Error('等待窗口超时 '+fn)
    }
    async function click(s){
      await see(x=>!!document.querySelector(x+':enabled'),s)
      await js(x=>document.querySelector(x).click(),s)
    }
    async function edit(s,text){
      await js(x=>document.querySelector(x).select(),s)
      await wc.insertText(text)
      await see((x,value)=>document.querySelector(x)?.value===value,s,text)
    }
    const switchTo=async row=>{
      await js(tag=>[...document.querySelectorAll('.sidebar .tasks .item')].find(b=>b.textContent.includes(tag)).click(),row.tag)
      await until(()=>w.data.selected===row.id)
      await see(tag=>document.querySelector('.sidebar .item[aria-current]')?.textContent.includes(tag)&&
        !!document.querySelector('.composer textarea')&&!document.querySelector('dialog[open]'),row.tag)
    }
    const composer='.composer textarea'
    const verify=(text,chip)=>see((value,picked)=>document.querySelector('.composer textarea')?.value===value&&
      !!document.querySelector('.composer .chip')===picked,text,chip)
    await win.loadFile(path.resolve(__dirname,'../dist/index.html'))
    await see(()=>!!document.querySelector('.composer textarea'))
    if(manual){
      console.log('跨项目隔离测试就绪',process.pid)
      await new Promise(resolve=>win.once('closed',resolve))
    }else{
      await edit(composer,'/audit')
      await see(()=>document.querySelectorAll('#skill-options button').length===1)
      await js(()=>document.querySelector('#skill-options button').dispatchEvent(new MouseEvent('mousedown',{bubbles:true})))
      await see(()=>!!document.querySelector('.composer .chip'))
      await edit(composer,'青柠待发送的草稿')
      await click('.composer .send')
      await until(()=>held.length===1)
      assert.equal(held[0].task,a.id)
      assert.deepEqual(held[0].skills,[a.skill])
      await switchTo(b)
      await verify('',false)
      await edit(composer,'蓝莓未发送的草稿')
      // 甲的发送请求此时才抵达真实测试调度器，必须被拒，不能清空任一草稿。
      w.child.send(held[0])
      await until(()=>rejected.has(held[0].id))
      await verify('蓝莓未发送的草稿',false)
      await switchTo(a)
      await verify('青柠待发送的草稿',true)
      await see(()=>!document.querySelector('.composer .send').disabled)
      await click('.ho-open')
      await see(()=>!!document.querySelector('#ho-note'))
      await js(()=>[...document.querySelectorAll('.ho-grid label')].find(x=>x.innerText.includes('青柠字段.md')).querySelector('input').click())
      await click('.ho-grid input[type=radio]')
      await edit('#ho-note','核对商城订单的字段')
      await click('.ho-footer .primary')
      await see(()=>!!document.querySelector('.ho-frame pre'))
      const preview=await js(()=>document.querySelector('.ho-frame').textContent)
      assert.match(preview,/青柠字段.md/)
      assert.doesNotMatch(preview,/蓝莓|文件正文|待发送的草稿|支付时间排序|专用核对步骤/)
      await click('.ho-footer button:first-child')
      await see(()=>!!document.querySelector('#ho-note'))
      await click('dialog [aria-label=关闭]')
      await switchTo(b)
      await verify('蓝莓未发送的草稿',false)
      await click('.ho-open')
      await see(()=>!!document.querySelector('#ho-note'))
      assert.deepEqual(await js(()=>[document.querySelector('#ho-note').value,document.querySelectorAll('.ho-grid input:checked').length]),['',0])
      const panel=await js(()=>document.querySelector('.ho-frame').innerText)
      assert.match(panel,/蓝莓字段.md/)
      assert.doesNotMatch(panel,/青柠|核对商城订单/)
      await click('dialog [aria-label=关闭]')
      await switchTo(a)
      await verify('青柠待发送的草稿',true)
      if(process.env.CX_SHOTS){
        await wait(250)
        fs.writeFileSync(path.join(process.env.CX_SHOTS,'desk-project-isolation.png'),(await wc.capturePage()).toPNG())
      }
      assert.equal(held.length,1)
      assert.equal(rejected.size,1)
    }
    assert.deepEqual(unexpected,[])
    assert.equal(mock.requests.length,before)
    console.log('跨项目窗口通过',process.platform,'额外请求',mock.requests.length-before,'迟到请求已拒',rejected.size)
  }finally{
    if(win&&!win.isDestroyed())win.destroy()
    for(const close of cleanup)await close()
  }
}
const timer=manual?null:setTimeout(()=>app.exit(1),100000)
app.whenReady().then(run).then(()=>{clearTimeout(timer);app.quit()},e=>{console.error(e);app.exit(1)})
