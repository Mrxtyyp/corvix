// 仅用合成投影操作正式渲染包。选择命令回传新投影，其他写入或派发一律判错。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const manual = process.argv.includes('--manual')
const runnerCleanup = process.argv.includes('--runner-cleanup')
const tmp = require('node:os').tmpdir()
if (runnerCleanup) {
  assert.equal(process.platform, 'win32')
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.match(path.basename(tmp), /^cx-inbox-[a-f0-9-]{36}$/i)
}
const dir = fs.mkdtempSync(path.join(tmp, 'cx-projects-'))
for (const key of ['userData','sessionData','crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
if (!runnerCleanup) process.once('exit', () => fs.rmSync(dir, { recursive:true, force:true, maxRetries:5 }))

const executor = { kind:'cli', tool:'codex', cliId:'codex' }
const agents = [['dev','客户端开发','code'],['qa','测试工程师','check'],['arch','技术架构师','layers']]
  .map(([id,name,icon]) => ({ id, name, icon, rev:1, version:'1', prompt:'合成样例', enabled:true, skills:[], executor, access:'read', directory:'' }))
const people = agents.map(a => ({ ...a, title:a.name, role:a.id, project:true }))
function samples() {
  const rows = [
    ['商城','核对退款明细','待开始'], ['商城','订单导出','待开始'], ['商城','配送规则','执行中'], ['商城','补全发票记录','失败'],
    ['门店','订单导出','待开始'], ['门店','对账汇总','执行中'], ['门店','库存预警','执行中'],
    ['移动端','修复列表滚动','失败'], ['文档中心','整理更新日志','执行中'], ['文档中心','示例校对','已完成'],
    ['商城','核对退款回执','失败'],
  ]
  const tasks = rows.map(([name,title],i) => ({
    id:'task-'+i, title, rev:1, type:'repo', goal:name+' · '+title,
    team:{at:Date.now()-i*60000,limit:1,people},repo:{source:'/demo/'+name,branch:'main',plain:true},
    versions:[{hash:'v1',head:'a012345',diff:[],untracked:[]}],operations:[],conditions:[],reviews:[],results:[],events:[],decisions:[],evidence:[],
  }))
  const teams = tasks.map(({id},i) => {
    const status=rows[i][2]
    return { id, status, rev:'r1', stage:status==='待开始'?'dev':'', roles:['dev'], round:1, turns:[],
      label:{待开始:'等待确认计划',执行中:'开发进行中',失败:'验收后版本变化',已完成:'已验收'}[status] }
  })
  // 较早的失败需要核实，较新的失败没有在途操作。顺序必须由待办分类决定。
  Object.assign(teams.at(-1), {stage:'retry', label:'执行结果待核实'})
  return { epoch:1,serial:1,history:0,tasks,teams,agents,settings:{profiles:[],executor,cliCatalog:[{...executor,id:'codex',models:[]}]}}
}

async function run() {
  session.defaultSession.enableNetworkEmulation({offline:true})
  session.defaultSession.webRequest.onBeforeRequest((r,cb)=>cb({cancel: !/^(file|data):/.test(r.url)}))
  const win = new BrowserWindow({width:1380,height:850,useContentSize:true,show:manual,titleBarStyle:'hiddenInset',
    webPreferences:{preload:path.resolve(__dirname,'../runtime/preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}})
  const wc=win.webContents
  const data=samples(), selected=[], unexpected=[]
  const post = id => wc.send('projection',{id,data:{...data,serial:++data.serial}})
  ipcMain.handle('account',()=>({}))
  ipcMain.on('command',(e,r)=>{
    if(e.sender!==wc)return
    if(r.type==='read')return post()
    if(['skills','canvas'].includes(r.type) && r.kind==='list') return wc.send('projection',{[r.type]:{id:r.id,kind:r.kind,list:[]}})
    if(r.type==='select') {
      selected.push(r.task)
      data.selected=r.task
      return post(r.id)
    }
    unexpected.push(r.type)
  })
  const js=(fn,...args)=>wc.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true)
  async function see(fn,...args) {
    for(let n=0;n<120;n++) {if(await js(fn,...args))return;await wait(40)}
    throw Error('等待窗口超时 '+fn+' '+args)
  }
  async function click(selector) {
    await see(s=>!!document.querySelector(s),selector)
    await js(s=>document.querySelector(s).click(),selector)
  }
  const cells='.project-group .project-line button'
  const cell=(name,state)=>'.project-line button[aria-label^="'+name+' · '+state+' "]'
  const show = async()=>{
    await click('button[aria-label="收件箱"]')
    await click('.desk-inbox nav button:last-child')
    await see(()=>document.querySelectorAll('.project-group').length===4)
  }
  try {
    await win.loadFile(path.resolve(__dirname,'../dist/index.html'))
    await see(()=>!!document.querySelector('.desk-global'))
    if(manual) {
      console.log('项目概览演示就绪',process.pid)
      await new Promise(done=>win.once('closed',done))
    } else {
      await show()
      assert.deepEqual(await js(()=>[...document.querySelectorAll('.project-group')].map(row=>[...row.querySelectorAll('.project-line > :not(b)')].map(el=>el.textContent))),[['1','2','2'],['2','1','0'],['0','0','1'],['1','0','0']])
      await click(cell('商城','异常'))
      await see(()=>document.querySelectorAll('.project-group section button').length===2)
      assert.deepEqual(await js(()=>[...document.querySelectorAll('.project-group section button')].map(b=>
        [b.querySelector('.badge').textContent,b.querySelector('b').textContent])),[['待核实','核对退款回执'],['失败','补全发票记录']])
      assert.deepEqual(selected,[])
      if(process.env.CX_SHOTS) {
        await wait(350)
        fs.writeFileSync(path.join(process.env.CX_SHOTS,'desk-project-verify.png'),(await wc.capturePage()).toPNG())
      }
      await click('.project-group section button')
      await see(()=>document.querySelector('.tc-copy')?.textContent==='商城 · 核对退款回执')
      assert.deepEqual(selected,['task-10'])
      await show()
      await click(cell('商城','待处理'))
      await see(()=>document.querySelectorAll('.project-group section button').length===2)
      assert.deepEqual(selected,['task-10'])
      assert.ok(await js(()=>[...document.querySelectorAll('.project-group section button')].every(b=>b.textContent.includes('订单导出') || b.textContent.includes('核对退款明细'))))
      if(process.env.CX_SHOTS) {
        await wait(350)
        fs.writeFileSync(path.join(process.env.CX_SHOTS,'desk-project-overview.png'),(await wc.capturePage()).toPNG())
      }
      await click('.project-group section button:nth-child(2)')
      await see(()=>document.querySelector('.tc-copy')?.textContent==='商城 · 订单导出')
      await show()
      await click(cell('门店','待处理'))
      await see(()=>document.querySelector('.tc-copy')?.textContent==='门店 · 订单导出')
      await show()
      await click(cell('移动端','异常'))
      await see(()=>document.querySelector('.tc-copy')?.textContent==='移动端 · 修复列表滚动')
      await show()
      await click(cell('商城','执行中'))
      await see(()=>document.querySelector('.tc-copy')?.textContent==='商城 · 配送规则')
      assert.deepEqual(selected,['task-10','task-1','task-4','task-7','task-2'])
      await click('[aria-label="新建协作"]')
      await see(()=>!!document.querySelector('.tc-plan input'))
      await js(()=>document.querySelector('.tc-plan input').focus())
      await see(()=>document.activeElement.matches('.tc-plan input'))
      await wc.insertText('保留编辑中的标题')
      await see(()=>document.querySelector('.tc-plan input').value==='保留编辑中的标题')
      await show()
      await click(cell('门店','待处理'))
      await see(()=>document.querySelector('.desk-inbox')?.innerText.includes('请先完成'))
      assert.equal(await js(()=>document.querySelector('.tc-plan input').value),'保留编辑中的标题')
      await click('[aria-label="关闭收件箱"]')
      await click('[aria-label="返回任务中心"]')
      await show()
      await click(cell('商城','待处理'))
      await see(()=>document.querySelectorAll('.project-group section button').length===2)
      Object.assign(data.teams[1],{status:'执行中',stage:''})
      post()
      await see(()=>!document.querySelector('.project-group section'))
      assert.equal(await js(s=>document.querySelector(s).textContent,cell('商城','执行中')),'2')
      win.setContentSize(720,600)
      data.tasks[0].repo.source='/demo/'+'测试长项目'.repeat(18)
      post()
      await see(()=>innerWidth<=720 && document.querySelectorAll('.project-group').length===5)
      assert.ok(await js(()=>[...document.querySelectorAll('.project-line')].every(r=>r.scrollWidth<=r.clientWidth)))
      const teams=data.teams
      data.teams=[]
      post()
      await see(()=>document.querySelector('.desk-clear')?.innerText.includes('暂无'))
      data.teams=teams
      post()
      await see(s=>!!document.querySelector(s),cells)
      wc.send('projection',{lost:true})
      await see(s=>[...document.querySelectorAll(s)].every(b=>b.disabled),cells)
      await click(cell('门店','待处理'))
      assert.equal(selected.length,5)
    }
    assert.deepEqual(unexpected,[])
    console.log('项目概览窗口检查完成',process.platform,'定位次数',selected.length,'意外命令',unexpected.length)
  } finally { if(!win.isDestroyed())win.destroy() }
}
const timer=manual?null:setTimeout(()=>app.exit(1),90000)
app.whenReady().then(run).then(()=>{clearTimeout(timer);app.quit()},e=>{console.error(e);app.exit(1)})
