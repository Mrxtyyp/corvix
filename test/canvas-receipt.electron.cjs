// npm run build 后执行 node_modules/.bin/electron test/canvas-receipt.electron.cjs
// 使用真实渲染包、预加载脚本和调度器。只在消息桥截留 run 直接回执，进度消息照常送达。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const store = require('../runtime/canvas-store.cjs')
const media = require('../runtime/media-files.cjs')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-receipt-'))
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

async function check(mode) {
  const { harness, until } = await import('./helpers/harness.mjs')
  const { studio } = await import('./helpers/media.mjs')
  const cleanup = []
  const t = { after: (fn) => cleanup.unshift(fn) }
  const service = await studio(t)
  const h = harness(t, { env: { ELECTRON_RUN_AS_NODE: '1' } })
  const data = store.create({ root: h.root, exposes: () => false })
  const canvas = data.make('回执测试')
  const calls = []
  let win, worker, held
  const send = (m) => win && !win.isDestroyed() && win.webContents.send('projection', m)
  const command = (event, req) => {
    if (event.sender !== win.webContents) return
    if (req.type === 'read') return send({ data: worker.data })
    if (req.type !== 'canvas') return
    if (req.kind === 'run') calls.push(req.id)
    worker.child.send(req)
  }
  const js = (expression) => win.webContents.executeJavaScript(expression, true)
  async function visible(expression) {
    for (let i = 0; i < 400; i++) {
      if (await js(expression)) return
      await wait(25)
    }
    assert.fail('等待界面超时 ' + expression)
  }
  async function open() {
    worker = h.launch()
    await worker.ready()
    if (!held) {
      await worker.command('settings', { action: 'save-profile', profile: { name: '回环测试', baseUrl: service.base, model: 'x' }, key: randomUUID() })
      const profile = worker.data.settings.profiles[0].id
      const cards = ['A', 'B', 'C'].map((id, i) => ({ id, kind: 'gen-image', text: id, profile, model: 'acme/paint', x: i * 270, y: 80, w: 225 }))
      data.save(canvas, 1, { title: '回执测试', cards, edges: [] })
    }
    worker.child.on('message', (m) => {
      if (!held && m.canvas?.kind === 'run') held = m
      else send(m)
    })
    win = new BrowserWindow({
      width: 1440, height: 900, show: false,
      webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    })
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await visible('!!document.querySelector("button[title*=生成图片]")')
    await js('document.querySelector("button[title*=生成图片]").click()')
    await visible('!!document.querySelector(".boards li button")')
    await js('document.querySelector(".boards li button").click()')
    await visible('document.querySelectorAll("[data-card]").length === 3')
  }
  ipcMain.on('command', command)
  protocol.handle(media.SCHEME, (req) => media.serve(data.base, req))
  try {
    await open()
    await js('Array.from(document.querySelectorAll("main>header button")).find(b => b.textContent.includes("运行没生成")).click()')
    await visible('!!document.querySelector("dialog[open] button.primary:enabled")')
    await js('document.querySelector("dialog button.primary").click()')
    await until(() => held && data.runs(canvas).runs[0]?.status === 'done')
    assert.equal(held.canvas.id, calls[0])
    assert.equal(data.runs(canvas).runs[0].intent, calls[0])
    const dialog = () => js('document.querySelector("dialog").innerText')
    assert.doesNotMatch(await dialog(), /已受理 0 张|没有扣费/)
    if (mode === '调度失联') send({ lost: true })
    if (mode === '停止后面的') await js('Array.from(document.querySelectorAll("dialog button")).find(b => b.textContent === "停止后面的").click()')
    if (mode !== '超时前关窗') {
      await visible('document.querySelector("dialog")?.innerText.includes("知道了")')
      assert.match(await dialog(), /可能已扣费/)
      assert.doesNotMatch(await dialog(), /没有扣费|一张都没有发送/)
      send(held)
      await wait(250)
    }
    win.close()
    await until(() => win.isDestroyed())
    await worker.close()
    await open()
    await visible('!!document.querySelector("[role=alert]")')
    const notice = await js('document.querySelector("[role=alert]").innerText')
    assert.ok(notice.includes(calls[0].slice(0, 8)))
    assert.match(notice, /已完成.*\$0\.03/)
    assert.equal(calls.length, 1)
    assert.deepEqual(service.posts().map((r) => r.body.prompt), ['A'])
    assert.equal(data.runs(canvas).runs.length, 1)
    console.log(mode, '通过，A 提交一次，B、C 零次，重开按原编号查到费用')
  } finally {
    ipcMain.off('command', command)
    protocol.unhandle(media.SCHEME)
    if (win && !win.isDestroyed()) win.destroy()
    for (const fn of cleanup) await fn()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:', media.SCHEME + ':'].includes(new URL(d.url).protocol) }))
  for (const mode of ['调度失联', '超时前关窗', '静默丢回执', '停止后面的']) await check(mode)
}).then(() => app.exit(0), (e) => {
  console.error(e)
  app.exit(1)
})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
