// 同一场景用测试调度器和回环服务回放，在不同窗口确认问题、输入框及预览按钮均可见。
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {app,BrowserWindow,session,ipcMain}=require('electron')
const root=path.resolve(__dirname,'..')
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cx-inbox-'))
for(const field of ['userData','sessionData','crashDumps'])app.setPath(field,dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed',()=>{})
process.once('exit',()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}))
async function run(){
 const {openChat,say,idle}=await import('./helpers/chat.mjs')
 const {until}=await import('./helpers/harness.mjs')
 const {call,decideOn,waitPending}=await import('./helpers/agent.mjs')
 const cleanup=[]
 const t={after:f=>cleanup.unshift(f)}
 session.defaultSession.enableNetworkEmulation({offline:true})
 session.defaultSession.webRequest.onBeforeRequest((r,cb)=>cb({cancel: !/^(file|data):/.test(r.url)}))
 ipcMain.handle('account',()=>({}))
 let win
 const turns=[]
 try{
  const {w,seen,repo,profile}=await openChat(t,b=>{
    const role=b.messages[0].content.split('职责为').at(-1).trim()
    if(!b.tools)return {content:'1. 检查导出顺序\n2. 保留旧格式'}
    const last=b.messages.at(-1).content
    if(last.includes('演练限流'))return {status:429,text:'模拟限流明细'}
    if(!['arch','qa','dev'].includes(role))return {content:'建议先核对原始字段和空值，再检查导出的列顺序。点击原任务可以核对完整版本与差异。'}
    turns.push(role)
    if(role==='dev'){
      if(turns.filter(x=>x==='dev').length%2===1) return call('propose_patch',{
        summary:'导出说明',files:[{path:'export.md',action:'create',content:'空备注示例'}],
      })
      return {content:'已交付导出说明。\n[交付]'}
    }
    return {content:(role==='qa'?'空备注应显示空白还是短横线？':'旧模板如何读取？')+'\n请确认交付材料。\n再核对原有字段顺序。\n[提问]'}
  },{env:{ELECTRON_RUN_AS_NODE:'1',CORVIX_CLAUDE_PATH:'/dev/null',CORVIX_USER_PATH:'/usr/bin:/bin'}})
  const first=w.data.selected
  await say(w,'检查备注列导出兼容性，按原订单号排序。')
  const people={}
  for(const [role,name,icon] of [['dev','客户端开发','code'],['qa','测试开发工程师','check'],['arch','技术架构师','layers']]){
   await w.command('agent-profile',{action:'save',profile:{name,icon,prompt:'职责为'+role,access:role==='dev'?'write':'read',directory:repo,executor:{kind:'api',profile,model:'chat-m'}}})
   const {id,rev}=w.data.agents.at(-1)
   people[role]={id,rev}
  }
  const team=()=>w.data.teams[0]
  const cmd=(action,params={})=>w.command('team',{teamId:team()?.id,teamRev:team()?.rev,action,...params})
  const go=async write=>{
    await cmd('prepare')
    await cmd('approve',{preview:team().preview.id})
    if(write){
      await waitPending(w,'patch')
      await decideOn(w,'approve')
    }
    await until(()=>team().turns.length&&team().turns.every(x=>!x.active))
  }
  await cmd('create',{title:'订单导出 · 旧模板兼容性与空备注的交付核对',goal:'保留已有列顺序，输出空备注时不得丢失行，兼容读取旧模板的使用者。',limit:1,people,conditions:['空备注保留该行','原有字段顺序不变','双引号可以往返']})
  await go(true);await go(false)
  await cmd('create',{title:'文档校对 · 示例路径和快捷键',goal:'补齐帮助信息。',limit:1,people,conditions:['写清入口']})
  const workflow={version:1,name:'导出回归',nodes:[
    {id:'build',title:'实现需求',kind:'step',roles:['dev'],needs:[]},
    {id:'check',title:'复验备注列',kind:'parallel',roles:['qa','arch'],needs:['build']},
    {id:'accept',title:'确认结论',kind:'approval',roles:[],needs:['check']}]}
  await cmd('create',{title:'工作流 · 复验导出列',goal:'验证空备注兼容性',limit:1,people,conditions:['空备注保留行序','引号不丢失','兼容旧版本'],workflow})
  await go(true);await go(false)
  await w.command('select',{task:first,history:0})
  await w.command('next-turn',{queueRev:0,action:'add',text:'下次检查导出的引号。'})
  win=new BrowserWindow({width:1440,height:900,useContentSize:true,show:false,titleBarStyle:'hiddenInset',trafficLightPosition:{x:14,y:15},webPreferences:{preload:path.join(root,'runtime/preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
  const wc=win.webContents
  const post=msg=>{if(!win.isDestroyed())wc.send('projection',msg)}
  ipcMain.on('command',(e,r)=>{
   if(e.sender!==wc)return
   if(r.type==='read')return post({data:w.data})
   if(r.type==='skills'||r.type==='canvas')return post({[r.type]:{id:r.id,kind:r.kind,list:[]}})
   if(['select','consult','next-turn','team','chat-send','files','refresh'].includes(r.type)){
    if(w.child.connected)w.child.send(r)
   }
  })
  w.child.on('message',post)
  await win.loadFile(path.join(root,'dist/index.html'))
  const sample=async (fn,...args)=>wc.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true)
  const frame=()=>sample(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))
  const waitFor=async test=>{
    for(let n=0;n<120;n++){
      if(await sample(test)){await frame();return}
      await new Promise(r=>setTimeout(r,35))
    }
    throw Error('等待界面失败 '+test)
  }
  const click=async(sel,sub='')=>{
    const ok=await sample((s,l)=>{
      const el=[...document.querySelectorAll(s)].find(b=>!b.disabled&&b.getClientRects().length&&b.textContent.includes(l))
      if(!el)return false
      el.scrollIntoView({block:'nearest'})
      const b=el.getBoundingClientRect()
      if(!el.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))return false
      el.click();return true
    },sel,sub)
    if(!ok)throw Error('不可见或无法点击 '+sel+' '+sub)
    await frame()
  }
  const edit=async(sel,value)=>{
    await sample((s,v)=>{
      const el=document.querySelector(s)
      el.focus()
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,v)
      el.dispatchEvent(new Event('input',{bubbles:true}))
    },sel,value)
    await frame()
  }
  await waitFor(()=>!!document.querySelector('.composer textarea'))
  const seeded=seen.length
  for(const [title,workflow] of [['订单导出',false],['工作流 · 复验导出列',true]]){
    await click('[aria-label="收件箱"]')
    await waitFor(()=>!!document.querySelector('.desk-inbox'))
    await click('.desk-inbox section button',title)
    await waitFor(()=>!!document.querySelector('.answer-focus .reply-questions'))
    const base=await sample(()=>document.querySelector('.reply-questions').innerText)
    assert.match(base,/测试开发工程师/)
    assert.match(base,/空备注应显示空白还是短横线/)
    assert.match(base,/技术架构师/)
    await waitFor(()=>!!document.querySelector('.tc-review-files'))
    const answer='保留原行序。'.repeat(140)
    for(const [width,height] of [[720,520],[1024,720],[1280,810],[1359,810],[1360,810],[1366,768],[1440,900],[1536,960]]){
      win.setContentSize(width,height)
      await frame()
      for(const mode of ['empty','long']){
        // 不用 scrollIntoView 代替首屏命中，输入后也检查滚动位置。
        await edit('.tc-next textarea',mode==='long'?answer:'')
        const state=await sample(()=>{
          const targets=['.reply-questions','.tc-next textarea','.tc-next button.primary']
          const rects=targets.map(selector=>{
            const el=document.querySelector(selector)
            const b=el.getBoundingClientRect()
            const center=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2)
            return [Math.round(b.y),Math.ceil(b.bottom),el.contains(center)]
          })
          return {top:document.querySelector('.ac-scroll').scrollTop,width:innerWidth,height:innerHeight,rects,overflow:document.documentElement.scrollWidth-innerWidth}
        })
        console.log(workflow?'workflow':'standard',JSON.stringify({...state,mode}))
        assert.equal(state.top,0)
        assert.equal(state.width,width)
        assert.equal(state.height,height)
        assert.equal(state.overflow,0)
        assert.ok(state.rects.every(([top,bottom,visible])=>top>=0&&bottom<=height&&visible))
      }
    }
    win.setContentSize(720,520)
    await frame()
    await edit('.tc-next textarea',answer)
    // 输入法选词的回车不能打开派发确认，更不能发出任何请求。
    await sample(()=>{
      const field=document.querySelector('.tc-next textarea')
      field.focus()
      field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
      field.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:'Enter',isComposing:true,keyCode:229}))
      field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))
    })
    await frame()
    assert.equal(await sample(()=>!!document.querySelector('dialog[open]')),false)
    assert.equal(seen.length,seeded)
    // 工作流还有终止、返工按钮。仅用 Tab 移动，不能触发任何操作。
    for(let n=0;n<4;n++){
      for(const type of ['keyDown','keyUp'])wc.sendInputEvent({type,keyCode:'Tab'})
      await frame()
      if(await sample(()=>document.activeElement.matches('.tc-next .primary')))break
    }
    assert.ok(await sample(()=>{
      const el=document.activeElement
      const b=el.getBoundingClientRect()
      return el.matches('.tc-next .primary') && b.top>=0 && b.bottom<=innerHeight
    }),'用键盘可以到达可见的预览按钮')
    await click('.tc-next button.primary','预览')
    await waitFor(()=>!!document.querySelector('dialog[open] .actions .primary'))
    assert.ok(await sample(()=>{
      const el=document.querySelector('dialog[open] .actions .primary')
      const b=el.getBoundingClientRect()
      return b.top>=0 && b.bottom<=innerHeight && el.contains(document.elementFromPoint(b.left+3,b.top+5))
    }),'长文预览的确认入口需可见')
    await click('dialog .actions button','取消')
    await waitFor(()=>!document.querySelector('dialog[open]'))
    assert.equal(await sample(()=>document.querySelector('.tc-next textarea').value),answer)
    await click('.reply-questions button')
    await waitFor(()=>!!document.querySelector('[aria-label=返回任务中心]'))
    await click('[aria-label=返回任务中心]')
    await waitFor(()=>!!document.querySelector('.answer-focus .tc-next textarea'))
    assert.equal(await sample(()=>document.querySelector('.tc-next textarea').value),answer)
    await click('[aria-label=返回原对话]')
    await waitFor(()=>!!document.querySelector('.composer textarea'))
  }
  assert.equal(seen.length,seeded,'查看、预览和取消均不调用模型')
  await say(w,'演练限流')
  await w.command('chat-send',{retry:true})
  await idle(w)
  await frame()
  const report=await sample(()=>({
    title:document.querySelector('.rate-limit summary')?.innerText,
    count:document.querySelectorAll('.rate-limit').length,
    visible:document.body.innerText.includes('模拟限流明细'),
    rows:document.querySelectorAll('.rate-limit .note').length,
  }))
  assert.deepEqual([report.count,report.visible,report.rows],[1,false,4])
  assert.match(report.title,/429.*2 次/)
  await click('.rate-limit summary')
  assert.ok(await sample(()=>document.querySelector('.rate-limit').innerText.includes('模拟限流明细')))
  await click('.rate-limit summary')
  await click('[aria-label="用量与费用"]')
  await waitFor(()=>!!document.querySelector('.desk-usage'))
  assert.equal(await sample(()=>document.body.innerText.split('金额未知').length-1),1)
  await click('.usage-runs summary')
  assert.ok(await sample(()=>document.querySelector('.usage-runs').innerText.includes('金额未知')))
  assert.equal(seen.length,seeded+2,'展开错误或费用信息不重复发送')
  win.close()
 }finally{
  if(win&&!win.isDestroyed())win.destroy()
  for(const fn of cleanup)await fn()
 }
}
app.whenReady().then(run).then(()=>app.exit(0),e=>{console.error(e.message,e.stack?.split('\n')[1]);app.exit(1)})
