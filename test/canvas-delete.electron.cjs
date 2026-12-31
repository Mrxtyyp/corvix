// npm run build 后执行 node_modules/.bin/electron test/canvas-delete.electron.cjs
// 使用真实渲染包、预加载脚本和调度器，生成服务是本机替身：删除正在生成的卡片，以及更新前保存画布。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const gate = require('../runtime/command-gate.cjs')
const store = require('../runtime/canvas-store.cjs')
const media = require('../runtime/media-files.cjs')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-delete-'))
app.setPath('userData', dir)
app.setPath('sessionData', dir)
app.setAppLogsPath(dir)
app.setPath('crashDumps', dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app.enableSandbox()
app.on('window-all-closed', () => {})
const { protocol } = require('electron')
protocol.registerSchemesAsPrivileged([{ scheme: media.SCHEME, privileges: { standard: true, secure: true, stream: true } }])

async function check() {
  const { harness, until } = await import('./helpers/harness.mjs')
  const { studio, png } = await import('./helpers/media.mjs')
  const cleanup = []
  const t = { after: (fn) => cleanup.unshift(fn) }
  const held = []
  const service = await studio(t, { hook: ({ method, at }, end) => method === 'POST' && at === '/images' && !!held.push(() => end(200, { data: [{ b64_json: png().toString('base64') }], usage: { cost: 0.03 } })) })
  const h = harness(t, { env: { ELECTRON_RUN_AS_NODE: '1' } })
  const data = store.create({ root: h.root, exposes: () => false })
  const canvas = data.make('删除测试')
  const worker = h.launch()
  let win
  let refuse = ''
  const send = (m) => win && !win.isDestroyed() && win.webContents.send('projection', m)
  const command = (event, req) => {
    if (event.sender !== win.webContents) return
    if (req.type === 'read') return send({ data: worker.data })
    if (req.type !== 'canvas') return
    if (refuse && req.kind === 'save') return send(gate.reply(req, refuse))
    worker.child.send(req)
  }
  ipcMain.on('command', command)
  protocol.handle(media.SCHEME, (req) => media.serve(data.base, req))
  const js = (expression) => win.webContents.executeJavaScript(expression, true)
  const visible = async (expression) => {
    for (let i = 0; i < 400; i++) {
      if (await js(expression)) return
      await wait(25)
    }
    assert.fail('等待界面超时 ' + expression)
  }
  const button = (scope, label) => `[...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find((b) => !b.disabled && b.textContent.includes(${JSON.stringify(label)}))`
  const click = async (scope, label) => {
    await visible('!!' + button(scope, label))
    await js(button(scope, label) + '.click()')
  }
  const cards = () => js('[...document.querySelectorAll("[data-card]")].map((x) => x.dataset.card)')
  const run = (card) => data.runs(canvas).runs.find((r) => r.card === card)
  const pick = async (id) => {
    const p = await js(`(() => { const r = document.querySelector('[data-card=${id}]').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 8) } })()`)
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 })
    await visible(`document.querySelector('.cv-panel') && !!${button('.cv-panel', '删除卡片')}`)
  }
  const blank = async () => {
    const p = await js(`(() => { const r = document.querySelector('.board').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.bottom - 120) } })()`)
    for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 })
    await visible('!!document.querySelector(".cv-panel.idle")')
  }
  const shot = async (name) => {
    if (!process.env.CX_SHOTS) return
    await wait(400)
    await win.webContents.capturePage(undefined, { stayHidden: true })
    await wait(200)
    fs.writeFileSync(path.join(process.env.CX_SHOTS, name + '.png'), (await win.webContents.capturePage(undefined, { stayHidden: true })).toPNG())
  }
  try {
    await worker.ready()
    await worker.command('settings', { action: 'save-profile', profile: { name: '回环测试', baseUrl: service.base, model: 'x' }, key: randomUUID() })
    const profile = worker.data.settings.profiles[0].id
    const four = ['A', 'B', 'C', 'D'].map((id, i) => ({ id, kind: 'gen-image', text: id, profile, model: 'acme/paint', x: i * 230, y: 40, w: 200 }))
    data.save(canvas, 1, { title: '删除测试', cards: four, edges: [] })
    worker.child.on('message', send)
    win = new BrowserWindow({ width: 1440, height: 900, show: false,
      webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await visible('!!document.querySelector("button[title*=生成图片]")')
    await js('document.querySelector("button[title*=生成图片]").click()')
    await visible('!!document.querySelector(".boards li button")')
    await js('document.querySelector(".boards li button").click()')
    await visible('document.querySelectorAll("[data-card]").length === 4')
    await click('main>header', '运行没生成')
    await visible('!!document.querySelector("dialog button.primary:enabled")')
    await js('document.querySelector("dialog button.primary").click()')
    await until(() => held.length === 3 && run('D')?.status === 'queued')
    await click('dialog', '知道了').catch(() => {})
    await visible('!document.querySelector("dialog")')

    // 排队中的：先确认，取消就什么都不变；确认后停止并删除，不会发出请求。
    await pick('D')
    await click('.cv-panel', '删除卡片')
    await visible('/还在排队，没有发出/.test(document.querySelector("dialog")?.textContent)')
    await shot('delete-busy')
    await click('dialog', '取消')
    assert.equal((await cards()).length, 4)
    assert.equal(run('D').status, 'queued')
    await click('.cv-panel', '删除卡片')
    await click('dialog', '停止并删除')
    await visible('document.querySelectorAll("[data-card]").length === 3')
    assert.deepEqual([run('D').status, run('D').sent], ['stopped', false])
    // 进行中的：停下后可能已扣费。
    await pick('A')
    await click('.cv-panel', '删除卡片')
    await visible('/可能已经扣费/.test(document.querySelector("dialog")?.textContent)')
    await click('dialog', '停止并删除')
    await visible('document.querySelectorAll("[data-card]").length === 2')
    await until(() => run('A').status === 'stopped')
    held.splice(0).forEach((f) => f())
    await until(() => run('B').status === 'done' && run('C').status === 'done')
    assert.equal(service.posts().length, 3, '排队的那张没有发出')
    // 已经生成好的卡片直接删，不多问；记录留在概况里，能放回来。
    await pick('B')
    await click('.cv-panel', '删除卡片')
    await visible('document.querySelectorAll("[data-card]").length === 1')
    await blank()
    await visible('document.querySelectorAll(".cv-lone li").length === 3')
    await shot('orphans')
    assert.match(await js('document.querySelector(".cv-lone").textContent'), /已完成.*\$0\.03/)
    assert.ok(await js('document.querySelector(".cv-panel").scrollWidth <= document.querySelector(".cv-panel").clientWidth + 1'))
    await js('[...document.querySelectorAll(".cv-lone li")].find((x) => x.textContent.includes("已完成")).querySelector("button").click()')
    await visible('!!document.querySelector("[data-card=B] img")')
    assert.equal(await js('document.querySelector(".cv-panel nav").textContent.includes("版本1")'), true, '原来的版本接上了')

    // 更新前先存画布：刚改完、自动保存还没到时间也要写进去；存不进去就不能更新。
    const type = async (text) => {
      await js('document.querySelector(".cv-title").select()')
      await win.webContents.insertText(text)
      await visible(`document.querySelector(".cv-title").value === ${JSON.stringify(text)}`)
    }
    await type('更新前的名字')
    assert.equal(await gate.flushCanvases({ ipcMain, contents: win.webContents }), true)
    assert.equal(data.doc(canvas).title, '更新前的名字')
    refuse = '画布内容太多'
    await type('存不进去的名字')
    assert.equal(await gate.flushCanvases({ ipcMain, contents: win.webContents }), false)
    await visible('/没有保存 · 画布内容太多/.test(document.querySelector("main > [role=alert]")?.textContent)')
    refuse = ''
    await type('又能存了')
    await visible('document.querySelector("main [role=status]").textContent.includes("已保存")')
    assert.equal(data.doc(canvas).title, '又能存了', '被拒过一次，之后照常自动保存')
    console.log('删除正在生成的卡片、找回记录、更新前保存，窗口检查通过')
  } finally {
    ipcMain.off('command', command)
    protocol.unhandle(media.SCHEME)
    held.splice(0).forEach((f) => f())
    if (win && !win.isDestroyed()) win.destroy()
    for (const fn of cleanup) await fn()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:', media.SCHEME + ':'].includes(new URL(d.url).protocol) }))
  await check()
}).then(() => app.exit(0), (e) => {
  console.error(e)
  app.exit(1)
})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
