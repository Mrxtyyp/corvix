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
    return {}
  })
  let hold = false, held
  ipcMain.on('command', (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return update()
    if (req.type === 'skills' && req.kind === 'list') return wc.send('projection', { skills: { id: req.id, kind: req.kind, list: skills } })
    if (req.type === 'canvas' && req.kind === 'list') return wc.send('projection', { canvas: { id: req.id, kind: req.kind, list: [{ id: 'sample', title: board.title, at: now, cards: 4 }] } })
    if (req.type === 'canvas' && req.kind === 'open') return wc.send('projection', { canvas: { id: req.id, kind: req.kind, doc: board, runs: [] } })
    if (req.type === 'select') {
      if (hold) { held = req; return }
      data.selected = req.task
      data.history = req.history
      data.chat = { task: task.id, items: [{ id: 'one', kind: 'user', text: goal, at: now }, { id: 'two', kind: 'assistant', text: '我会先对照现有的 CSV 导出格式，核对默认关闭时的列顺序。', at: now }], earlier: 0 }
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
    await rail('agents')
    await see('.ac-person')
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
    await click('.composer textarea')
    await wc.insertText('保留草稿')
    await click('[aria-label=收件箱]')
    await click('[aria-label=关闭收件箱]')
    await click('[aria-label=用量与费用]')
    await click('[aria-label=关闭用量]')
    assert.equal(await js(() => document.querySelector('.composer textarea').value), '保留草稿')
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
