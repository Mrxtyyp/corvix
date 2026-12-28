// 在沙箱里回放工作台投影。只允许读取列表与切换任务，确保导航、搜索和取消不会派发。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session, protocol } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-light-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
protocol.registerSchemesAsPrivileged([{ scheme: 'corvix-media', privileges: { standard: true, secure: true } }])
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const executor = { kind: 'cli', cliId: 'codex', tool: 'codex' }
const now = Date.now()
const people = [
  ['dev','code','开发工程师','实现需求与修正问题'],
  ['qa','check','测试工程师','回归测试与验收'],
  ['arch','layers','技术架构师','接口与架构复核'],
]
const agents = people.map(([id,icon,name,description]) => ({
  id, icon, name, description, rev: 1, enabled: true, access: id === 'dev' ? 'write' : 'read',
  prompt: description, skills: [], directory: '', executor,
}))
const settings = { theme: 'ink', profiles: [], executor, cliCatalog: [{ ...executor, id: 'codex', models: ['demo'] }] }
const title = '订单导出 · 兼容旧模板'
const goal = '给订单导出增加可选的备注列，保持旧模板兼容，改完请测试和架构分别复验。'
const version = { hash: 'abcdef0123456789', head: '8b2d4e6', diff: [{ file: 'src/export.ts', layer: '未暂存', text: '@@ -1 +1 @@\n-exportRows()\n+exportRows(options)' }] }
const task = {
  id: 'conversation', type: 'repo', title: '核查旧模板兼容性', mode: 'chat', state: '对话中', rev: 1,
  repo: { source: 'order-service', branch: 'feature/export-note' }, versions: [version], chat: { access: 'read' },
  events: [], operations: [], conditions: [], results: [], reviews: [], decisions: [], evidence: [],
}
const team = { at: now, limit: 2, people: agents.map(a => ({ ...a, title: a.name, role: a.id })) }
const parent = { ...task, mode: undefined, chat: undefined, id: 'delivery', title, goal, team, operations: agents.map(a => ({ id: a.id, ended: now, phase: '正常退出' })) }
const view = {
  id: parent.id, rev: 'demo', stage: 'accept', round: 1, status: '待验收', label: '两岗复验通过',
  turns: agents.map((a,i) => ({ id: a.id, role: a.id, task: parent.id, phase: '正常退出', at: now,
    round: 1, hash: version.hash, version: 1, verdict: i ? '通过' : '交付',
    summary: ['备注列已加入，默认关闭','18 项回归用例全部通过','接口兼容，无阻断问题'][i] })),
}
const skills = ['文档检查', '回归测试', '提交前复核'].map((name, i) => ({
  id: 'skill-' + i, name, enabled: true, origin: 'mine', description: ['核对中英文使用说明','整理回归范围与验收结果','检查待提交的文件与差异'][i],
  warnings: [], files: [], license: '',
}))

async function check() {
  const board = {
    title: '山谷月色 · 分镜设计', rev: 1, view: { x: 0, y: 0, z: 1 },
    cards: [
      { id: 'moon', kind: 'image', media: 'moon.png', name: '山湖 · 色彩参考', x: 72, y: 132, w: 278 },
      { id: 'scene', kind: 'text', text: '月光洒在湖面上，松林的倒影延伸到远处。', x: 72, y: 478, w: 278 },
      { id: 'frame', kind: 'gen-image', text: '沿用参考图构图，保留远山轮廓。', x: 436, y: 280, w: 252 },
      { id: 'film', kind: 'gen-video', text: '镜头沿水面缓缓推进，水中的倒影自然流动。', x: 772, y: 280, w: 256 },
    ],
    edges: [{ from: 'moon', to: 'frame' }, { from: 'scene', to: 'frame' }, { from: 'frame', to: 'film', role: 'first' }],
  }
  // 只映射随客户端交付的演示插画，不接受动态文件路径。
  protocol.handle('corvix-media', req => req.url === 'corvix-media://sample/moon.png'
    ? new Response(fs.readFileSync(path.resolve(__dirname, '../src/sign-in.png')), { headers: { 'content-type': 'image/png' } })
    : new Response(null, { status: 404 }))
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:', 'corvix-media:'].includes(new URL(d.url).protocol) }))
  const win = new BrowserWindow({ width: 1536, height: 960, useContentSize: true, titleBarStyle: 'hiddenInset',
    show: false, webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const wc = win.webContents
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => js(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  wc.on('render-process-gone', (_, details) => console.error('渲染进程退出', details))
  const forbidden = []
  let serial = 0
  let data = { tasks: [], agents, settings, epoch: 1, history: 0 }
  const update = (id, error) => wc.send('projection', { id, error, data: { ...data, serial: ++serial } })
  const accountReads = []
  ipcMain.handle('account', (_, action) => {
    if (['status', 'providers'].includes(action)) accountReads.push(action)
    else forbidden.push('account')
    return action === 'status' ? { site: 'https://corvix.cc' } : {}
  })
  let hold = false, held, longChat
  const plans = []
  const asks = []
  ipcMain.on('command', (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return update()
    if (req.type === 'skills' && req.kind === 'list') return wc.send('projection', { skills: { id: req.id, kind: req.kind, list: skills } })
    if (req.type === 'canvas' && req.kind === 'list') return wc.send('projection', { canvas: { id: req.id, kind: req.kind, list: [{ id: 'sample', title: board.title, at: now, cards: 4 }] } })
    if (req.type === 'canvas' && req.kind === 'open') return wc.send('projection', { canvas: { id: req.id, kind: req.kind, doc: board, runs: [] } })
    if (req.type === 'consult') {
      asks.push(req.action)
      if (req.action === 'prepare') {
        assert.deepEqual(req.agents.map(a => a.id), ['qa','arch'])
        data.consult = { id: 'question', task: task.id, text: req.text, version: 1, hash: version.hash,
          packets: req.agents.map(({id}) => ({ agentId: id, title: agents.find(a => a.id === id).name, icon: agents.find(a => a.id === id).icon,
            billing: '自备 API', detail: '本机演示 · studio-chat · https://example.invalid/v1',
            body: JSON.stringify({ model: 'studio-chat', messages: [{role:'user', content:req.text}] }) })) }
      } else if (req.action === 'cancel') data.consult = undefined
      else if (req.action === 'approve') {
        assert.equal(req.preview, 'question')
        const { packets, ...b } = data.consult
        const consult = { ...b, items: packets.map((p,i) => ({ ...p, id:'attempt'+i, agentRev: 1, at:now-4100, ended:now, status:'ready',
          usage: { requests: 1, input: 314, output: 52 },
          summary: i ? '建议将备注列设为可选，默认沿用旧模板的列顺序。' : '建议覆盖空备注、引号转义和重复订单号三个场景。' })) }
        data.consult = undefined
        data.tasks = data.tasks.map(t => t.id === task.id ? { ...t, consults:[consult] } : t)
        data.chat = { ...data.chat, items:[...data.chat.items, { id: b.id, kind: 'note', text: '岗位咨询', at: now, consult }] }
      } else forbidden.push(req.action)
      return update(req.id)
    }
    if (req.type === 'plan-advice') {
      plans.push(req.action)
      if (req.action === 'preview') data.advice = {
        id: 'advice-id', scope: req.scope, agentId: req.agentId, agentRev: req.agentRev, mode: req.mode, status: 'preview',
        agent: '架构顾问', service: '本机演示', model: 'demo', host: 'example.invalid', baseUrl: 'https://example.invalid/v1', billing: '自备 API',
        body: JSON.stringify({ model: 'demo', messages: [{role:'system', content:'只梳理需求，不调用工具。'}, {role:'user', content:req.goal}] }),
      }
      else if (req.action === 'cancel') data.advice = undefined
      else if (req.action === 'approve') {
        assert.equal(req.preview, 'advice-id')
        assert.equal(req.confirm, true)
        data.advice = { ...data.advice, status: 'sending' }
      } else forbidden.push(req.action)
      return update(req.id)
    }
    if (req.type === 'select') {
      if (hold) { held = req; return }
      data.selected = req.task
      data.history = req.history
      data.chat = { task: task.id, items: [{ id: 'one', kind: 'user', text: goal, at: now }, { id: 'two', kind: 'assistant', text: '我会先对照现有的 CSV 导出格式，核对默认关闭时的列顺序。', at: now }], earlier: 0 }
      if (longChat && req.task === task.id) data.chat = longChat
      data.chatTarget = { ok: true, granted: true, kind: 'codex', name: 'Codex', host: 'OpenAI', model: 'demo', bind: 'demo' }
      return update(req.id)
    }
    forbidden.push(req.type + '/' + req.kind)
  })
  const see = async sel => {
    for (let i = 0; i < 120; i++) {
      if (await js(s => !!document.querySelector(s)?.getClientRects().length, sel)) return
      await wait(20)
    }
    throw Error('未显示 ' + sel + ' / ' + await js(() => document.body.innerText.slice(0, 380)))
  }
  const click = async sel => {
    await see(sel)
    await js(s => {
      const b = document.querySelector(s)
      b.scrollIntoView({ block: 'nearest' })
      const r = b.getBoundingClientRect()
      if (b.disabled || !b.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))) throw Error('控件被遮挡 ' + s)
      b.focus()
      b.click()
    }, sel)
    await frame()
  }
  const shot = async name => {
    await frame()
    if (!process.env.CX_SHOTS) return
    await wait(140)
    const image = await wc.capturePage()
    fs.writeFileSync(path.join(process.env.CX_SHOTS, name + '.png'), image.toPNG())
  }
  const rail = key => click('[data-section=' + key + ']')
  const close = () => click('dialog[open] button[aria-label=关闭]')
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await see('.desk-greeting')
    assert.equal(await js(() => document.documentElement.dataset.theme), 'light')
    assert.equal(await js(() => document.querySelectorAll('.desk-rail nav button').length), 9)
    await shot('start')
    await js(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true })))
    await frame()
    assert.equal(await js(() => document.querySelector('.desk-list').offsetWidth), 0)
    await click('[aria-label=切换列表]')
    await see('.desk-list')
    // 模拟从任务中心打开只读复验会话，原文只能按需展开，伪造的标记不能替代调度结论。
    const checks = ['列顺序与原始订单一致', '检查空值和重复行'].map((text, i) => ({ id: 'C' + (i + 1), text }))
    const origin = { ...parent, conditions: checks, goal: '复验导出结果，确保新增备注列后仍保留原始行序。' }
    const header = [title, '需求\n' + origin.goal, '验收条件\n' + checks.map(x => x.id + ' ' + x.text).join('\n')]
    const text = [...header, '第 1 轮 · v1.1 · ' + version.hash, '只读复验。核对接口兼容性。'].join('\n\n')
    const summary = '已核对字段与兼容性。未开启备注时，导出列与旧模板一致。\n[通过]'
    const op = { id: 'check-arch', kind: 'chat', phase: '正常退出', approved: now - 2000, consumed: now - 1900,
      ended: now, usage: { input: 100, output: 20 }, tool: { name: 'agent', model: 'official/chat' } }
    const child = { ...task, id: 'arch-check', parentTeam: parent.id, operations: [op],
      chat: { access: 'read', agent: { id: 'arch', title: '技术架构师' } } }
    const turn = { ...view.turns[2], id: op.id, task: child.id, kind: 'check', text, summary }
    const previous = data
    data = { ...data, selected: child.id, tasks: [origin, child], teams: [{ ...view, turns: [turn] }],
      chat: { task: child.id, earlier: 0, items: [
        { id: 'packet', kind: 'user', text, at: now - 2000, skills: ['接口兼容检查'] },
        { id: 'reply', kind: 'assistant', text: summary, at: now, op: op.id },
      ] } }
    update()
    await see('.dispatch-brief')
    await see('.turn-verdict.good')
    assert.equal(await js(() => document.querySelector('.dispatch-brief .chip')?.innerText), '接口兼容检查')
    const checkBrief = () => js(() => {
      const list = document.querySelector('.team-talk')
      return [list.innerText.includes('只读复验。核对接口'), list.scrollWidth <= list.clientWidth + 1,
        list.innerText.includes('检查空值和重复行'), list.innerText.includes('[通过]')]
    })
    assert.deepEqual(await checkBrief(), [false, true, true, false])
    await shot('team-chat')
    await click('.dispatch-brief summary')
    assert.equal(await js(() => document.querySelector('.dispatch-brief pre').innerText), text)
    await click('.dispatch-brief summary')
    win.setContentSize(720, 520)
    await frame()
    assert.deepEqual(await checkBrief(), [false, true, true, false])
    assert.ok(await js(() => {
      const bounds = document.querySelector('.team-talk').getBoundingClientRect()
      const top = document.querySelector('.dispatch-meta').getBoundingClientRect().top
      const end = document.querySelector('.turn-verdict').getBoundingClientRect().bottom
      return top >= bounds.top && end <= bounds.bottom
    }), '窄窗口首屏可见派发轮次及回复结论')
    await shot('team-chat-narrow')
    win.setContentSize(1536, 960)
    data = previous
    update()
    await see('.desk-greeting')
    data.advice = { id: 'unknown-advice', status: 'unknown', error: '上一次建议请求的结果未知，可能已计费。' }
    update()
    await see('.desk-home .advice-notice')
    await click('[aria-label=用量与费用]')
    await see('.desk-usage .advice-notice')
    await click('.desk-usage .advice-notice')
    await see('dialog .advice-review')
    assert.match(await js(() => document.querySelector('.advice-review').innerText), /结果未知.*可能已计费/)
    assert.equal(plans.length, 0)
    await close()
    await rail('home')
    data.advice = undefined
    update()
    await see('.desk-greeting')
    const proposal = '新增订单导出备注'
    await click('.desk-compose textarea')
    await wc.insertText(proposal)
    await click('[aria-label=预览协作计划]')
    await see('textarea[aria-label=任务需求]')
    assert.equal(await js(() => document.querySelector('[aria-label=任务需求]').value), proposal)
    await close()
    await rail('home')
    assert.equal(await js(() => document.querySelector('.desk-compose textarea').value), proposal)
    data = { ...data, tasks: [task, parent], teams: [view] }
    update()
    await see('.desk-delivery')
    await click('[aria-label=收件箱]')
    await see('.desk-inbox')
    await shot('inbox')
    await click('.desk-inbox section button')
    await see('.tc-item')
    await shot('teams')
    const currentTeam = data
    // 开发岗和交付工作区共用一个任务编号。点“查看审批请求”要直接进入待决定的补丁。
    const patch = { id:'review-patch',kind:'patch',summary:'新增说明',at:now,files:[{path:'example.md',action:'create',bytes:3,diff:'+abc'}] }
    const active = { ...parent, mode:'chat', chat:{agent:{id:'dev',title:'开发工程师'},access:'write'},
      op:{ id:'active-dev',kind:'chat',phase:'执行中',version:1,generation:2,pending:patch,approved:now } }
    const activeView = { ...view, stage:'',status:'待审批',label:'等待操作审批',turns:[
      {id:'active-dev',task:parent.id,role:'dev',kind:'dev',round:1,active:true,pending:true,phase:'执行中',at:now},
    ] }
    data = { ...data,tasks:[task,active],teams:[activeView] }
    update()
    await see('.tc-next button')
    await click('.tc-next button')
    await see('.talk .pending')
    assert.ok(await js(() => document.querySelector('.talk .pending').innerText.includes('example.md')))
    assert.equal(forbidden.length,0)
    await click('[aria-label=返回任务中心]')
    await see('.tc-detail')
    data = currentTeam
    update()
    await frame()
    const delivery = { ...parent, conditions: [{id:'C1',text:'保留原列顺序'},{id:'C2',text:'空备注导出为空白'}] }
    const currentView = { ...view, stage: 'repair', status: '待审批', label: '有问题待返工', roles: ['dev'], turns:view.turns.map((t,i) => ({ ...t, kind:i ? 'check':'dev',
      hash: version.hash, ...(i === 1 ? { verdict: '返工', summary:'空备注导出后应保持空白，不能显示 null。' } : {}), delivered:i ? undefined : {hash:version.hash,version:1}, text:'请核对备注列与旧模板兼容性。' })) }
    data = { ...data, tasks: [task,delivery], teams:[currentView] }
    update()
    await frame()
    await click('.tc-detail .review-delivery')
    await see('.delivery')
    await click('.delivery-turn .add-feedback')
    await click('.delivery-grid section:last-child .add-feedback')
    await js(() => document.querySelector('.feedback label:last-of-type textarea').focus())
    await wc.insertText('请在导出时保留旧列顺序，并验证空备注。')
    await frame()
    assert.ok(await js(() => document.querySelectorAll('.delivery .feedback label').length === 2))
    await click('.feedback summary')
    await js(() => { document.querySelector('dialog:has(.delivery)').scrollTop = 0 })
    await shot('delivery-feedback')
    await close()
    data = currentTeam
    update()
    await frame()
    // 同一份调度投影在答复与超时之间切换，不让收件箱沿用上一次的副标题。
    for (const question of [true, false]) {
      const turns = view.turns.map(t => t.role === 'qa' ? { ...t, kind: 'check', summary: '',
        phase: question ? '正常退出' : '执行超时', verdict: question ? '提问' : undefined } : t)
      data.teams = [{ ...view, turns, status: '待审批', label: '复验缺少结论', stage: 'check', roles: ['qa'] }]
      update()
      await frame()
      await click('[aria-label=收件箱]')
      await see('.desk-inbox section button')
      const [inbox, detail] = await js(() => ['.desk-inbox', '.tc-next'].map(s => document.querySelector(s).innerText))
      assert.match(inbox, question ? /待答复[\s\S]*等待你答复/ : /待核实[\s\S]*复验缺少结论/)
      assert.match(detail, question ? /预览复验答复/ : /预览复验重试/)
      assert.match(detail, /本次复验仅发给测试。/)
      await click('[aria-label=关闭收件箱]')
    }
    data.teams = [view]
    update()
    await frame()
    await rail('agents')
    await see('.ac-person')
    assert.equal(await js(() => !!document.querySelector('.tc-notice')), false, '不补弹已在任务中心看过的消息')
    await shot('agents')
    await rail('templates')
    await see('.wf-node')
    await shot('workflow')
    await close()
    await rail('library')
    await see('.desk-record')
    await shot('library')
    await rail('skills')
    await see('.skill-list')
    await shot('skills')
    await rail('canvas')
    await click('.boards li button')
    await see('.cv-card img')
    await frame()
    assert.equal(await js(() => document.querySelectorAll('.cv-card').length), 4)
    assert.ok(await js(() => document.querySelector('.cv-card img').naturalWidth > 0))
    await shot('canvas')
    await click('.foot [aria-label=模型与工具]')
    await see('.service-tabs')
    await shot('models')
    await close()
    assert.deepEqual(accountReads, [])
    await click('.account-entry')
    await see('.account-login')
    assert.ok(await js(() => document.querySelector('.account-box').innerText.includes('https://corvix.cc')))
    await shot('login')
    await close()
    assert.ok(accountReads.includes('status'))
    await js(() => document.dispatchEvent(new KeyboardEvent('keydown', { key:'k', metaKey:true })))
    await see('.desk-palette input')
    assert.ok(await js(() => document.activeElement.matches('.desk-palette input')), '全局搜索应可直接输入')
    await wc.insertText('核查旧模板')
    await frame()
    await shot('search')
    await click('.desk-palette button')
    await see('.composer textarea')
    assert.ok(await js(() => document.querySelector('.composer').innerText.includes('OpenAI')))
    await shot('chat')
    const previousChat = data
    const nextMessages = [{id:'queued-1', text:'补一条空备注的导出测试。'},{id:'queued-2',text:'复核旧模板的列顺序，列出兼容风险。'}]
    data = { ...data, tasks: data.tasks.map(t => t.id === task.id ? { ...t, nextMessages, nextCount:2, queueRev:2 } : t) }
    update()
    await frame()
    await click('.next-turns summary')
    await see('.next-list p')
    await shot('next-turn')
    const withQueue = data
    data = { ...data, tasks: [...data.tasks, { ...task, id:'approval-counter', title:'等待补丁的长会话标题'.repeat(5), nextCount:10,
      op: { id:'held-patch', kind:'chat', phase:'执行中', pending:{id:'sample-patch',kind:'patch',at:now} } }] }
    update()
    win.setContentSize(720,520)
    await wait(100)
    await frame()
    await click('.mobile')
    await see('.sidebar.opened .item')
    assert.deepEqual(await js(() => {
      const item = [...document.querySelectorAll('.sidebar.opened .item')].find(b => b.innerText.includes('等待补丁'))
      item.scrollIntoView({ block:'center' })
      const rect=item.getBoundingClientRect()
      if (!item.contains(document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2))) return []
      return [...item.querySelectorAll('.mark')].map(x => [x.textContent,x.clientWidth >= x.scrollWidth && x.clientWidth > 0])
    }), [['待发 10',true], ['等你批准',true]])
    await shot('next-turn-narrow')
    await click('.shade')
    win.setContentSize(1536,960)
    await wait(100)
    data = withQueue
    update()
    await frame()
    assert.ok(await js(() => document.querySelectorAll('.next-list p').length === 2))
    data = previousChat
    update()
    await frame()
    const service = { id:'local', name:'本机演示', model:'studio-chat', host:'example.invalid', keySet:true, check:{ ok:true, tools:true } }
    data = { ...data, settings: { ...settings, profiles:[service] },
      agents: agents.map(a => ({ ...a, executor: { kind: 'api', model:'studio-chat', profile:'local' } })) }
    update()
    await frame()
    const key = async name => {
      await js(k => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:k, bubbles:true, cancelable:true})), name)
      await frame()
    }
    await click('.composer textarea')
    await wc.insertText('@')
    await see('#person-options')
    await key('ArrowDown')
    await key('Enter')
    await see('[aria-label=替换测试工程师]')
    assert.equal(await js(() => document.querySelector('[aria-label=替换测试工程师]').textContent), '@测试工程师')
    await wc.insertText('＠')
    await see('#person-options')
    await shot('consult-picker')
    await key('Enter')
    await click('[aria-label=替换开发工程师]')
    await see('#person-options')
    await key('Enter')
    await see('[aria-label=移除技术架构师]')
    await key('Backspace')
    await click('.role-trigger, .consult-chips > button')
    await see('#person-options')
    await key('ArrowDown')
    await key('Enter')
    await see('[aria-label=移除技术架构师]')
    await click('.composer textarea')
    const question = '新增备注列会影响旧模板吗？请分别给出测试重点和兼容建议。'
    await wc.insertText(question)
    await frame()
    await click('.consult-compose .primary')
    await see('.consult-preview')
    await shot('consult-preview')
    await close()
    assert.equal(await js(() => document.querySelector('.composer textarea').value), question)
    assert.deepEqual(asks, ['prepare','cancel'])
    await click('.consult-compose .primary')
    await click('.consult-preview .primary')
    await see('.consult-result')
    assert.deepEqual(asks, ['prepare','cancel','prepare','approve'])
    assert.equal(await js(() => document.querySelector('.composer textarea').value), '')
    await click('.consult-result .role-summary')
    await see('.role-metrics')
    assert.match(await js(() => document.querySelector('.role-metrics').innerText), /314 tokens/)
    await shot('consult-replies')
    await rail('agents')
    await click('.ac-list .ac-person:nth-of-type(2)')
    await see('.desk-activity .role-summary')
    assert.match(await js(() => document.querySelector('.ac-heading').innerText), /1 个对话/)
    await click('.desk-activity .role-summary')
    await see('.desk-activity .role-metrics')
    await shot('member-progress')
    await click('.desk-activity .role-jump')
    await see('.composer textarea')
    win.setContentSize(720,520)
    await wait(90)
    await frame()
    assert.ok(await js(() => document.documentElement.scrollWidth <= innerWidth))
    await click('.role-trigger')
    await see('#person-options')
    await key('Escape')
    win.setContentSize(1536,960)
    await wait(100)
    data = previousChat
    update()
    await frame()
    await click('.composer textarea')
    await wc.insertText(goal)
    longChat = { ...data.chat, items: Array.from({ length: 65 }, (_, i) => ({
      kind: i % 2 ? 'user' : 'assistant', text: '核对原始顺序 · ' + i, id: 'history-' + i, at: now,
    })) }
    data = { ...data, chat: longChat, agents: [...agents.map(a => ({ ...a, directory: '/demo/order-service' })), {
      ...agents[2], id: 'adviser', name: '架构顾问', executor: { kind: 'api', profile: 'demo', model: 'demo' },
    }] }
    update()
    await frame()
    await js(() => { document.querySelector('.talk').scrollTop = 532 })
    await frame()
    await click('.plan-from-chat')
    await see('.plan-setup')
    assert.equal(await js(() => document.querySelector('[aria-label=任务需求]').value), goal)
    await click('.plan-advice summary')
    await js(() => {
      const a = document.querySelector('[aria-label=规划助手]')
      a.value = 'adviser'
      a.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click('.plan-prepare')
    await see('.advice-review .primary')
    assert.deepEqual(plans, ['preview'])
    await shot('advice-preview')
    await click('.advice-review .row button:first-child')
    assert.deepEqual(plans, ['preview','cancel'])
    await click('.plan-prepare')
    await click('.advice-review .primary')
    await see('.plan-advice [role=status]')
    await close()
    await see('.composer textarea')
    // 调度器只返回请求编号，断开时没有 scope，不能把别的入口的草稿带进来。
    const submitted = data.advice
    data.advice = { id: submitted.id, status: 'unknown', error: '模拟断开，可能已经计费' }
    update()
    await frame()
    await click('[aria-label=收件箱]')
    await see('.desk-inbox .advice-notice')
    await click('.desk-inbox .advice-notice')
    await see('.plan-setup .advice-review')
    assert.equal(await js(() => document.querySelector('[aria-label=任务需求]').value), goal)
    assert.deepEqual(plans, ['preview','cancel','preview','approve'])
    await close()
    await see('.composer textarea')
    data.advice = { ...submitted, status: 'ready', summary: '验证空值和引号\n检查列顺序' }
    update()
    await frame()
    await click('.plan-from-chat')
    await see('.plan-response')
    assert.match(await js(() => document.querySelector('.advice-review').innerText), /金额未知/)
    // 回复不会因改稿而消失，但过期建议也不能直接应用。
    const revise = async value => {
      await js(text => {
        const el = document.querySelector('[aria-label=任务需求]')
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,text)
        el.dispatchEvent(new Event('input',{bubbles:true}))
      }, value)
      await frame()
    }
    await revise('改为只读核查')
    assert.match(await js(() => document.querySelector('.advice-review').innerText), /仅供核对/)
    assert.ok(await js(() => !document.querySelector('.advice-review button')))
    await revise(goal)
    await click('.advice-review .row button.end')
    await see('textarea[aria-label=验收条件]')
    assert.match(await js(() => document.querySelector('[aria-label=验收条件]').value), /检查列顺序/)
    await close()
    await see('.composer textarea')
    await click('.plan-from-chat')
    await see('textarea[aria-label=验收条件]')
    assert.equal(await js(() => document.querySelector('[aria-label=验收条件]').value), '验证空值和引号\n检查列顺序')
    await see('.plan-response')
    await click('.plan-advice summary')
    await shot('plan-draft')
    await close()
    await see('.composer textarea')
    assert.deepEqual(plans, ['preview','cancel','preview','approve'])
    assert.equal(await js(() => document.querySelector('.composer textarea').value), goal)
    data.teams = [{ ...view, status: '待审批', stage: 'check', roles: ['qa'], label: '复验缺少结论',
      turns: view.turns.map(t => t.role === 'qa' ? { ...t, kind: 'check', verdict: '提问' } : t) }]
    update()
    await see('.tc-notice')
    assert.match(await js(() => document.querySelector('.tc-notice').innerText), /等待你答复/)
    // 通知显示时右侧收件箱仍需可点击。

    await click('[aria-label=收件箱]')
    const before = await js(() => document.querySelector('.talk').scrollTop)
    assert.ok(before > 0 && before < 1000, '应保留进入计划前的阅读位置')
    await click('.desk-inbox section button')
    await see('.tc-next')
    await see('[aria-label=返回原对话]')
    await shot('inbox-focus')
    await click('[aria-label=返回原对话]')
    await see('.composer textarea')
    await frame()
    assert.equal(await js(() => document.querySelector('.composer textarea').value), goal)
    assert.ok(Math.abs(await js(() => document.querySelector('.talk').scrollTop) - before) < 3, '回跳后继续阅读同一条消息')
    await click('[aria-label=用量与费用]')
    await click('[aria-label=关闭用量]')
    assert.equal(await js(() => document.querySelector('.composer textarea').value), goal)
    await rail('workspace')
    await see('.workspace main > .panel')
    await see('.workspace .layer')
    await shot('workspace')
    await rail('library')
    await click('.desk-record .ac-history')
    await see('.workspace main > .panel')
    const versionPicker = '[aria-label=切换版本]'
    assert.equal(await js(s => document.querySelector(s).value, versionPicker), '1')
    await js(s => {
      const pick = document.querySelector(s)
      pick.value = '0'
      pick.dispatchEvent(new Event('change', { bubbles: true }))
    }, versionPicker)
    await frame()
    await see('.workspace main > .panel')
    assert.equal(await js(s => document.querySelector(s).value, versionPicker), '0')
    await rail('library')
    await click('.ac-list .ac-person:last-child')
    hold = true
    await click('.desk-record .ac-history')
    await see('dialog[aria-label=正在打开任务]')
    assert.equal(held.task, parent.id)
    update('other')
    await frame()
    assert.ok(await js(() => !!document.querySelector('dialog[aria-label=正在打开任务]') && !document.querySelector('.composer')))
    update(held.id, '模拟选择失败')
    await see('main [role=alert]')
    assert.ok(await js(() => !document.querySelector('.composer') && document.body.innerText.includes('模拟选择失败')))
    hold = false
    await rail('home')
    for (const [width, height] of [[1280,810],[1024,720],[720,520]]) {
      win.setContentSize(width, height)
      await wait(80)
      await frame()
      await shot('home-' + width)
      assert.equal(await js(() => document.documentElement.scrollWidth <= innerWidth), true)
      if (width === 720) await click('.mobile')
      await rail('skills')
      await see('.center.skills')
      if (width === 720) await click('.mobile')
      await rail('home')
    }
    // 720 窗口里通知不能遮挡收件箱。无关回执、同任务进入下一轮都不能放行旧审批。
    hold = true
    await click('[aria-label=切换收件箱]')
    await see('.desk-inbox section button')
    assert.equal(await js(() => !!document.querySelector('.tc-notice')), false)
    await click('.desk-inbox section button')
    assert.equal(held.task, parent.id)
    await see('dialog[aria-label=正在打开任务]')
    data.selected = parent.id
    update('unrelated')
    await frame()
    await see('dialog[aria-label=正在打开任务]')
    data.teams = data.teams.map(t => ({ ...t, round: t.round + 1 }))
    update(held.id)
    await see('main [role=alert]')
    assert.equal(await js(() => !document.querySelector('.tc-next') && document.body.innerText.includes('待办状态或版本已变化')), true)
    assert.deepEqual(forbidden, [])
    console.log('工作台通过：兼容旧主题、九项导航、计划预览与取消、收件箱、搜索、草稿与四档尺寸，账号状态仅使用本地替身，无模型请求')
  } catch (e) {
    if (!wc.isDestroyed()) await shot('failure')
    throw e
  } finally {
    win.destroy()
    // 等这个测试档的存储操作结束再退出，避免 Chromium 在清理之后重建会话目录。
    const storage = session.defaultSession.storagePath
    assert.ok(storage && fs.realpathSync(storage) === fs.realpathSync(dir), '工作台测试会话目录不匹配')
    await session.defaultSession.clearStorageData()
  }
}
app.whenReady().then(check).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
