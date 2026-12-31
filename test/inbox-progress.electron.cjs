// 调度器关闭时真实保留在途操作。重开后只允许选中对话和手工核实，不能补发任何岗位请求。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const { setTimeout: wait } = require('node:timers/promises')
const manual = process.argv.includes('--manual')
const runnerCleanup = process.argv.includes('--runner-cleanup')
if (runnerCleanup) {
  assert.equal(process.platform, 'win32')
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.match(path.basename(require('node:os').tmpdir()), /^cx-inbox-[a-f0-9-]{36}$/i)
}
const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cx-inbox-'))
const started = Date.now()
const trace = stage => console.log('Inbox', Date.now() - started, 'ms', stage)
const timer = manual ? null : setTimeout(() => {
  trace('等待收件箱测试超时')
  app.exit(1)
}, 150000)
for (const key of ['userData','sessionData','crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
if (!runnerCleanup) process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

async function run() {
  trace('初始化回环服务')
  const { openChat } = await import('./helpers/chat.mjs')
  const { until, makeRepo } = await import('./helpers/harness.mjs')
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((r, cb) => cb({ cancel: !/^(file|data):/.test(r.url) }))
  ipcMain.handle('account', () => ({}))
  const cleanup = []
  // Windows CI 用本步骤独享的 TEMP，退出后由外层回收整个目录。调度器与服务仍由 openChat 关闭。
  const sample = runnerCleanup ? makeRepo({ after() {} }) : undefined
  if (sample) assert.equal(path.dirname(path.dirname(sample)), fs.realpathSync.native(require('node:os').tmpdir()))
  let win
  try {
    const { w, h, seen, repo, profile } = await openChat({ after: f => cleanup.push(f) }, b => {
      const prompt = b.messages[0].content
      if (prompt.includes('职责为dev')) return { content: '已完成变更，请独立核对。\n[交付]' }
      const text = b.messages.at(-1).content
      if (prompt.includes('职责为qa')) {
        if (text.includes('旧模板')) return { content: '空备注应显示什么？\n[提问]' }
        if (text.includes('分页')) return { content: '已核对最后一页的导出顺序。\n[通过]' }
      }
      return new Promise(() => {})
    }, { repo: sample, env: { ELECTRON_RUN_AS_NODE: '1', CORVIX_CLAUDE_PATH: path.join(dir,'missing.exe') } })
    const first = w.data.selected
    const people = {}
    for (const [role,name,icon] of [['dev','客户端开发','code'],['qa','测试工程师','check'],['arch','技术架构师','layers']]) {
      await w.command('agent-profile', { action: 'save', profile: { name, icon, prompt:'职责为'+role,
        access: role === 'dev' ? 'write' : 'read', directory: repo, executor: { kind:'api', profile, model:'chat-m' } } })
      const { id, rev } = w.data.agents.at(-1)
      people[role] = { id, rev }
    }
    const workflow = { version:1, name:'导出复验', nodes:[
      { id:'build', title:'实现需求', kind:'step', roles:['dev'], needs:[] },
      { id:'check', title:'独立复验', kind:'parallel', roles:['qa','arch'], needs:['build'] },
      { id:'end', title:'人工验收', kind:'approval', roles:[], needs:['check'] },
    ] }
    for (const title of ['导出分页 · 核对行序','旧模板 · 空备注兼容','批量导出 · 核对筛选条件']) {
      trace('创建样例 ' + title)
      const view = () => w.data.teams.find(x => x.id === w.data.selected)
      const send = (action, extra) => w.command('team', { teamId:view()?.id, teamRev:view()?.rev, action, ...extra })
      const start = async () => {
        await send('prepare')
        await send('approve', { preview:view().preview.id })
      }
      const before = seen.length
      await send('create', { title, goal:title, conditions:['保留原订单号和列顺序'], limit:1, people,
        workflow: title.startsWith('旧模板') ? undefined : workflow })
      await start()
      await until(() => view().turns[0]?.verdict === '交付')
      await start()
      await until(() => seen.length === before + 3 && view().turns.filter(x => x.active).length === (title.startsWith('批量') ? 2 : 1))
    }
    trace('中断并重启调度器')
    await w.close()
    const live = h.launch()
    await live.ready()
    await live.command('select', { task:first, history:0 })
    const batch = () => live.data.teams.find(x => x.turns.filter(t => t.active).length === 2)
    const active = batch().turns.filter(x => x.active)
    const before = seen.length
    assert.equal(before, 9)
    win = new BrowserWindow({ show:manual, width:1380, height:860, useContentSize:true, titleBarStyle:'hiddenInset',
      webPreferences:{ preload:path.join(root,'runtime/preload.cjs'), sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false } })
    const wc = win.webContents
    const post = msg => { if (!win.isDestroyed()) wc.send('projection',msg) }
    const unexpected = []
    ipcMain.on('command', (event,r) => {
      if (event.sender !== wc) return
      if (r.type === 'read') return post({ data:live.data })
      if (r.type === 'skills' || r.type === 'canvas') return post({ [r.type]:{ id:r.id,kind:r.kind,list:[] } })
      if (['select','verify','refresh'].includes(r.type)) return live.child.send(r)
      unexpected.push(r.type)
    })
    live.child.on('message',post)
    trace('加载收件箱')
    await win.loadFile(path.join(root,'dist/index.html'))
    const js = fn => wc.executeJavaScript('('+fn+')()', true)
    async function see(test) {
      for (let i=0; i<180; i++) {
        if (await js(test)) return
        await wait(50)
      }
      throw Error('等待窗口超时 '+test)
    }
    if (manual) {
      console.log('隔离收件箱已就绪', process.pid)
      await new Promise(resolve => win.once('closed', resolve))
    } else {
      const open = async () => {
        await see(() => !!document.querySelector('[aria-label="收件箱"]'))
        await js(() => document.querySelector('[aria-label="收件箱"]').click())
        await see(() => document.querySelectorAll('.inbox-review').length === 6)
      }
      await see(() => !!document.querySelector('.desk-logo'))
      await js(() => document.querySelector('.desk-logo').click())
      await see(() => !!document.querySelector('.desk-delivery'))
      await open()
      const text = await js(() => document.querySelector('.desk-inbox').innerText)
      for (const label of ['待我处理 3','2 个岗位待核实','先核实','已通过','有提问']) assert.ok(text.includes(label),label)
      if (process.env.CX_SHOTS) {
        await wait(300)
        fs.writeFileSync(path.join(process.env.CX_SHOTS,'desk-inbox-progress.png'), (await wc.capturePage()).toPNG())
      }
      win.setContentSize(720,680)
      await see(() => innerWidth <= 720)
      assert.ok(await js(() => [...document.querySelectorAll('.inbox-review')].every(el => el.scrollWidth <= el.clientWidth)))
      for (const turn of active) {
        trace('核实 ' + turn.role)
        await js(() => [...document.querySelectorAll('.desk-inbox section button')].find(x => x.innerText.includes('批量导出')).click())
        await see(() => [...document.querySelectorAll('button')].some(b => b.innerText.includes('核实进程与磁盘')))
        assert.equal(live.data.selected, turn.task)
        await js(() => [...document.querySelectorAll('button')].find(b => b.innerText.includes('核实进程与磁盘')).click())
        await until(() => !live.task().op)
        await open()
        const remaining = await js(() => [...document.querySelectorAll('.desk-inbox section button')].find(x => x.innerText.includes('批量导出')).innerText)
        assert.match(remaining,/结果未知/)
        if (turn === active[0]) assert.match(remaining,/1 个岗位待核实[\s\S]*技术架构师[\s\S]*核实结果/)
        else assert.doesNotMatch(remaining,/岗位待核实|先核实|核实结果/)
      }
    }
    assert.equal(seen.length,before)
    assert.deepEqual(unexpected,[])
    console.log('收件箱无重复派发', process.platform, '回环请求', seen.length, '已核实', live.data.teams.flatMap(x => x.turns).filter(t => t.phase === '已核实退出 · 原结果未知').length)
  } finally {
    trace('关闭窗口和测试档')
    if (win && !win.isDestroyed()) win.destroy()
    for (const close of cleanup) await close()
  }
}
app.whenReady().then(run).then(() => {
  clearTimeout(timer)
  trace('结束')
  app.quit()
}, e => { console.error(e); app.exit(1) })
