// 用合成任务驱动正式工作台。搜索和打开任务均不应触发文件读取、审批或岗位派发。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const projects = process.argv.includes('--projects')
const manual = process.argv.includes('--manual')
const runnerCleanup = process.argv.includes('--runner-cleanup')
if (runnerCleanup) {
  assert.equal(process.platform, 'win32')
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.match(path.basename(require('node:os').tmpdir()), /^cx-search-[a-f0-9-]{36}$/i)
}
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cx-search-'))
for (const key of ['userData','sessionData','crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
// Windows 上 Chromium 退出期间仍可能占用缓存，由创建临时目录的 CI 步骤在其退出后回收。
if (!runnerCleanup) process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const now = Date.now()
const executor = { kind: 'cli', cliId: 'codex', tool: 'codex' }
const agents = [['dev','客户端开发','code'], ['qa','测试工程师','check'], ['arch','技术架构师','layers'], ['writer','文档编辑','bot']]
  .map(([id,name,icon]) => ({ id, name, icon, rev:1, version:'1', prompt:'仅限演示', enabled:true, skills:[], executor, access:'read', directory:'' }))
function sample(id, title, roles) {
  const people = agents.filter(a => roles.includes(a.id)).map(a => ({ ...a, title:a.name, role:a.id }))
  return {
    id, title, rev:1, type:'repo', goal:'保留原有字段顺序', team:{ at:now-Number(id)*60000, limit:1, people },
    repo:{ source:'orders', branch:'main', plain:true }, versions:[{ hash:'demo', head:'abcdef0', diff:[], untracked:[] }],
    operations:[], conditions:[], reviews:[], results:[], events:[], decisions:[], evidence:[],
  }
}
async function run() {
  console.log('开始验证全局搜索', process.platform)
  session.defaultSession.enableNetworkEmulation({ offline:true })
  session.defaultSession.webRequest.onBeforeRequest((r,cb) => cb({ cancel: !/^(file|data):/.test(r.url) }))
  const win = new BrowserWindow({ width:1380, height:850, useContentSize:true, show:manual, titleBarStyle:'hiddenInset',
    webPreferences:{ preload:path.resolve(__dirname,'../runtime/preload.cjs'), sandbox:true, contextIsolation:true, backgroundThrottling:false, nodeIntegration:false } })
  const wc = win.webContents
  const tasks = [
    sample('1','订单导出 · 旧模板兼容',['dev','qa']),
    sample('2','订单导出 · 批量下载与权限校验',['dev','qa','arch']),
    sample('3','发票导出 · CSV 字段与编码',['dev','arch']),
    sample('4','订单同步 · 核对失败重试',['dev','arch']),
  ]
  const long = sample('5','报表 · ' + '兼容性回归'.repeat(12),['dev','qa'])
  long.team.people[1].title = '跨平台' + '客户端'.repeat(12)
  tasks.push(long)
  if (projects) {
    const cases = [
      ['f015b6a9','订单导出','/Users/demo/工作/商城','商城订单 · 核对金额'],
      ['02ad23e2','订单导出','C:\\Users\\demo\\工作\\门店','门店订单 · 核对行序'],
      ['da245718','发票校验','D:\\工作\\门店','核对发票字段'],
      ['15c209a2','同步库存','/Users/demo/工作/华东/orders','华东仓库'],
      ['15c209b4','同步库存','/Users/demo/工作/华南/orders','华南仓库'],
      ['880a0203','报表导入','/Users/demo/'+'演示项目'.repeat(18),'长名称'],
      ['794ff8a3','发布前检查','/Users/demo/agent-spaces/hidden123','逐项核对更新清单'],
      ['a321dfee','统计回执','D:/演示/独立空间','项目回执'],
      ['a321dfaa','统计回执','/Users/demo/agent-spaces/mock','个人回执'],
    ]
    tasks.length = 0
    for (const [id, title, source, goal] of cases) {
      const row = sample(id, title, ['dev','qa','arch'])
      row.repo.source = source
      row.team.at = now - tasks.length * 60000
      row.goal = goal
      tasks.push(row)
    }
  }
  const data = { epoch:1, serial:1, history:0, tasks, agents, settings:{ profiles:[], executor, cliCatalog:[{ ...executor,id:'codex',models:[] }] },
    teams:tasks.map(t => ({ id:t.id, rev:'1', status:'待开始', stage:'dev', roles:['dev'], round:1, label:'等待确认计划', turns:[] })) }
  const unexpected = [], selections = []
  ipcMain.handle('account', () => ({}))
  ipcMain.on('command',(e,r) => {
    if (e.sender !== wc) return
    if (r.type === 'read') return wc.send('projection',{ data })
    if (['canvas','skills'].includes(r.type) && r.kind === 'list') return wc.send('projection',{ [r.type]:{ id:r.id,kind:r.kind,list:[] } })
    if (projects && r.type === 'select') {
      selections.push(r.task)
      data.serial++
      data.selected = r.task
      data.history = r.history
      return wc.send('projection',{id:r.id,data})
    }
    unexpected.push(r.type)
  })
  const js = (fn, ...args) => wc.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')', true)
  const tick = () => js(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
  async function see(fn,...args) {
    for (let n=0;n<120;n++) { if (await js(fn,...args)) return; await wait(50) }
    throw Error('等待超时 '+fn)
  }
  const open = async () => {
    await js(() => document.querySelector('.desk-global').click())
    await see(() => !!document.activeElement?.matches('.desk-palette input'))
  }
  // Windows 隐藏窗口的动画帧可能被限速。等待输入事件生效，结果仍由各场景逐项核对。
  const filter = async (selector,text) => {
    await js(s => document.querySelector(s).select(),selector)
    await wc.insertText(text)
    await see((s,value) => document.querySelector(s)?.value===value,selector,text)
  }
  const query = async text => {
    await filter('.desk-palette input',text)
    return js(() => [...document.querySelectorAll('.desk-palette button')].map(b => b.innerText))
  }
  try {
    await win.loadFile(path.resolve(__dirname,'../dist/index.html'))
    await see(() => !!document.querySelector('.desk-global'))
    if (manual) {
      console.log('本地样例已就绪',process.pid)
      await new Promise(r => win.once('closed',r))
    } else if (projects) {
      const rows = selector => js(s => [...document.querySelectorAll(s)].map(el => el.innerText),selector)
      const click = async (selector,i=0) => {
        await js((s,n)=>document.querySelectorAll(s)[n].click(),selector,i)
        await tick()
      }
      const shot = async name => {
        if (!process.env.CX_SHOTS) return
        await wait(250)
        fs.writeFileSync(path.join(process.env.CX_SHOTS,'desk-project-'+name+'.png'),(await wc.capturePage()).toPNG())
      }
      await open()
      const both = await query('导出 架构')
      assert.equal(both.length,2)
      assert.match(both[0],/商城/)
      assert.match(both[1],/门店/)
      await shot('search')
      const spaces = await query('独立空间 架构 检查')
      assert.equal(spaces.length,1)
      assert.ok(['发布前检查','独立空间','技术架构师'].every(s=>spaces[0].includes(s)))
      await shot('independent')
      assert.deepEqual(await query('独立空间 订单'),[])
      assert.deepEqual(await query('hidden123'),[])
      const copies = await query('独立空间 统计')
      assert.equal(copies.length,2)
      assert.match(copies[0],/#a321dfe/)
      assert.match(copies[1],/#a321dfa/)
      await shot('disambiguate')
      assert.deepEqual(await query('#a321dfa'),[copies[1]])
      assert.deepEqual(await query('订单导出').then(a=>a.map(s=>s.includes('门店'))),[false,true])
      assert.deepEqual(await query('  架构　商城 导出 '),[both[0]])
      assert.equal((await query('门店')).length,2)
      assert.equal((await query('商城 发票')).length,0)
      for (const deny of ['demo','工作/商城','华东','核对行序','C:']) assert.deepEqual(await query(deny),[])
      const twins = await query('同步库存')
      assert.equal(new Set(twins).size,2)
      assert.match(twins[0],/#15c209a/)
      assert.deepEqual(await query('#15c209b'),[twins[1]])
      await query('门店 架构 订单')
      await js(()=>document.querySelector('.desk-palette input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})))
      await see(()=>document.querySelector('.tc-copy')?.textContent==='门店订单 · 核对行序')
      if (!await js(()=>!!document.querySelector('.desk-inbox'))) await click('[aria-label="收件箱"]')
      await see(()=>document.querySelectorAll('.desk-inbox section button').length===9)
      const inbox = await rows('.desk-inbox section button')
      assert.ok(inbox[0].includes('商城') && inbox[1].includes('门店'))
      assert.ok(!inbox[2].includes('门店'),'不重名时不增加项目提示')
      assert.ok(inbox[3].includes('#15c209a') && inbox[4].includes('#15c209b'))
      await shot('inbox')
      await click('.desk-inbox section button')
      await see(()=>document.querySelector('.tc-copy')?.textContent==='商城订单 · 核对金额')
      assert.deepEqual(selections,[tasks[0].id])
      await click('[data-section=library]')
      await see(()=>!!document.querySelector('.desk-record'))
      const library = async text => {
        await filter('.ac-search input',text)
        return rows('.ac-list .ac-person')
      }
      const records = await library('导出')
      assert.ok(records[0].includes('商城') && records[1].includes('门店'))
      await click('.ac-list .ac-person',1)
      assert.doesNotMatch((await rows('.desk-record > small'))[0],/Users|demo|C:/)
      await shot('library')
      assert.deepEqual(await library('商城 发票'),[])
      assert.deepEqual(await library('架构 门店 订单'),[records[1]])
      assert.deepEqual(await library('华南'),[])
      const independent = await library('架构 检查 独立空间')
      assert.equal(independent.length,1)
      assert.match(independent[0],/发布前检查/)
      assert.match((await rows('.desk-record > small'))[0],/独立空间/)
      assert.deepEqual(await library('hidden123'),[])
      assert.equal((await library('独立空间 统计 #a321dfe')).length,1)
      assert.match((await rows('.desk-record > small'))[0],/#a321dfe/)
      win.setContentSize(720,620)
      await see(()=>innerWidth<=720)
      await library('演示项目')
      assert.ok(await js(()=>document.querySelector('.desk-version')?.scrollWidth <= document.querySelector('.desk-version')?.clientWidth))
      await open()
      assert.equal((await query('演示项目 架构')).length,1)
      assert.ok(await js(()=>[...document.querySelectorAll('.desk-palette button')].every(b=>b.scrollWidth<=b.clientWidth)))
      console.log('跨项目搜索、收件箱、资料库和窄窗口检查通过')
    } else {
      await open()
      const matches=await query('导出 架构')
      console.log('组合查询命中数', matches.length)
      assert.deepEqual(matches.map(x=>x.split('\n')[0]),tasks.slice(1,3).map(t=>t.title))
      assert.ok(matches.every(x=>x.includes('技术架构师')))
      if (process.env.CX_SHOTS) {
        await wait(250)
        fs.writeFileSync(path.join(process.env.CX_SHOTS,'desk-search-roles.png'),(await wc.capturePage()).toPNG())
      }
      assert.equal((await query('导出 文档编辑')).length,0)
      assert.equal((await query('导出 保留原有字段')).length,0)
      assert.equal((await query('导出 失败重试')).length,0)
      assert.equal((await query('订单导出')).length,2)
      assert.ok((await query('技术架构师'))[0].includes('成员'))
      win.setContentSize(720,620)
      await see(() => innerWidth <= 720)
      assert.equal((await query('跨平台 报表')).length,1)
      const size = await js(() => {
        const row = document.querySelector('.desk-palette button')
        const name = row.querySelector('span'), hint = row.querySelector('small')
        return [row.scrollWidth <= row.clientWidth, name.clientWidth > hint.clientWidth,
          hint.scrollWidth > hint.clientWidth, hint.title]
      })
      assert.deepEqual(size,[true,true,true,long.team.people[1].title])
      console.log('窄窗口长名称检查通过')
      assert.deepEqual(await query('  架构   导出 '),matches)
      assert.ok(await js(() => [...document.querySelectorAll('.desk-palette button')].every(b=>b.scrollWidth<=b.clientWidth)))
      const key = (key, composing = false) => js((key,isComposing) =>
        document.querySelector('.desk-palette input').dispatchEvent(new KeyboardEvent('keydown',{key,isComposing,bubbles:true})),key,composing)
      await key('Enter',true)
      await tick()
      assert.ok(await js(() => !!document.querySelector('.desk-palette')))
      await key('ArrowDown')
      await tick()
      await key('Enter')
      await see(() => !!document.querySelector('.tc-item[aria-current]'))
      assert.equal(await js(()=>document.querySelector('.tc-item[aria-current] b').innerText),tasks[2].title)
      // 在任务中心原地跳转时，旧的局部筛选可能把这次选择藏起来，甚至仍显示另一任务。
      const current = () => js(() => document.querySelector('.tc-item[aria-current] b')?.innerText)
      await js(() => document.querySelector('.tc-search input').focus())
      await wc.insertText('旧模板')
      await see(() => document.querySelectorAll('.tc-item').length === 1)
      assert.equal(await current(),tasks[0].title)
      await open()
      await query('发票 架构')
      await key('Enter')
      await tick()
      assert.equal(await current(),tasks[2].title)
      await js(() => [...document.querySelectorAll('.tc-tabs button')].find(b => b.innerText.includes('已完成')).click())
      await see(() => !document.querySelector('.tc-item'))
      await open()
      await query('订单 架构 导出')
      await js(() => document.querySelector('.desk-palette button').click())
      await tick()
      assert.equal(await current(),tasks[1].title)
      await js(() => document.querySelector('.tc-search input').focus())
      await wc.insertText('订单')
      await open()
      await query('同步 架构')
      await key('Enter')
      await tick()
      assert.equal(await current(),tasks[3].title)
      assert.equal(await js(() => document.querySelector('.tc-search input').value),'订单')
      // 仍在编写的协作计划应保留，不允许搜索跳转静默卸载表单。
      await js(() => document.querySelector('button[aria-label="新建协作"]').click())
      await see(() => !!document.querySelector('input[placeholder="例如，订单明细导出"]'))
      await js(() => document.querySelector('input[placeholder="例如，订单明细导出"]').focus())
      await wc.insertText('保留草稿')
      await open()
      await query('发票 架构')
      await key('Enter')
      await tick()
      assert.equal(await js(() => document.querySelector('input[placeholder="例如，订单明细导出"]')?.value),'保留草稿')
      assert.ok(await js(() => document.body.innerText.includes('请先完成或取消当前操作')))
    }
    assert.deepEqual(unexpected,[])
    console.log('全局搜索检查完成',process.platform,'意外命令',unexpected.length)
  } finally { if (!win.isDestroyed()) win.destroy() }
}
const timer = manual ? null : setTimeout(() => {
  console.error('全局搜索窗口超过 60 秒未完成')
  app.exit(1)
}, 60000)
app.whenReady().then(run).then(() => {
  clearTimeout(timer)
  app.quit()
}, e => { console.error(e);app.exit(1) })
