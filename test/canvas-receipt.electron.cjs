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
  let rejectSave = mode === '核对前保存失败'
  let quotes = 0, grants = 0, heldSave
  let win, worker, held
  const send = (m) => win && !win.isDestroyed() && win.webContents.send('projection', m)
  const command = (event, req) => {
    if (event.sender !== win.webContents) return
    if (req.type === 'read') return send({ data: worker.data })
    if (req.type !== 'canvas') return
    if (req.kind === 'save' && rejectSave) return send({ canvas: { id: req.id, kind: req.kind, error: '模拟保存失败' } })
    if (req.kind === 'save' && mode === '等待保存时取消') return void (heldSave = req)
    if (req.kind === 'quote' && ++quotes >= 2 && mode === '核对中失联') return send({ lost: true })
    if (req.kind === 'grant') grants++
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
  async function open(first = false) {
    worker = h.launch()
    await worker.ready()
    if (first && mode === '视图恢复') {
      const cards = ['A', 'B', 'C'].map((id, i) => ({ id, kind: 'text', text: id, x: 80 + i * 270, y: 120, w: 225 }))
      data.save(canvas, 1, { title: '视图恢复', cards, edges: [] })
    } else if (first) {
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
    if (rejectSave || mode === '等待保存时取消') {
      await js('document.querySelector(".cv-title").select()')
      await win.webContents.insertText('未保存的新名称')
      await visible('document.querySelector(".cv-title").value === "未保存的新名称"')
    }
  }
  async function restart() {
    win.close()
    await until(() => win.isDestroyed())
    await worker.close()
    await open()
  }
  async function checkView() {
    const view = () => js(`(() => {
      const m = new DOMMatrix(document.querySelector('.board-in').style.transform)
      // 存储坐标保留两位小数，DOMMatrix 的缩放读数有单精度误差。
      return { x: Math.round(m.e * 100) / 100, y: Math.round(m.f * 100) / 100, z: Number(m.a.toFixed(6)) }
    })()`)
    const verify = async (expected, rev) => {
      await restart()
      const saved = data.doc(canvas)
      assert.equal(saved.rev, rev)
      assert.deepEqual(saved.view, expected)
      assert.deepEqual(await view(), expected)
    }
    const pan = async cancel => {
      const start = await js(`(() => {
        const r = document.querySelector('.board').getBoundingClientRect()
        return { x: Math.round(r.left + 24), y: Math.round(r.top + 24) }
      })()`)
      const mouse = (type, dx, dy) => win.webContents.sendInputEvent({
        type, x: start.x + dx, y: start.y + dy, button: 'left', clickCount: 1,
        modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'],
      })
      const original = await view()
      mouse('mouseDown', 0, 0)
      mouse('mouseMove', 12, 10)
      await visible(`Math.abs(new DOMMatrix(document.querySelector('.board-in').style.transform).e - ${original.x + 12}) < 0.01`)
      if (cancel) {
        for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: 'Escape' })
      }
      mouse('mouseUp', 52, 36)
      await js('new Promise(resolve => requestAnimationFrame(() => resolve(true)))')
    }
    const rev = data.doc(canvas).rev
    await pan(false)
    await verify({ x: 52, y: 36, z: 1 }, rev + 1)
    // 不等自动保存定时器，关窗时必须把缩放和偏移一起写入。
    await js('document.querySelector("[aria-label=缩小]").click()')
    const zoomed = await view()
    assert.equal(zoomed.z, 0.8)
    await verify(zoomed, rev + 2)
    await pan(true)
    assert.deepEqual(await view(), zoomed)
    await verify(zoomed, rev + 2)
    assert.equal(calls.length, 0)
    assert.equal(service.posts().length, 0)
    console.log('视图恢复通过，三次重启，平移、缩放各保存一次，取消不增加修订号，零提交')
  }
  ipcMain.on('command', command)
  protocol.handle(media.SCHEME, (req) => media.serve(data.base, req))
  try {
    await open(true)
    if (mode === '视图恢复') return await checkView()
    await js('Array.from(document.querySelectorAll("main>header button")).find(b => b.textContent.includes("运行没生成")).click()')
    if (mode === '等待保存时取消') {
      await until(() => heldSave)
      await visible('!!document.querySelector("dialog[open]")')
      await js('document.querySelector("dialog [aria-label=关闭]").click()')
      await visible('!document.querySelector("dialog")')
      worker.child.send(heldSave)
      await visible('document.querySelector("main [role=status]").textContent.includes("已保存")')
      assert.equal(data.doc(canvas).title, '未保存的新名称')
      assert.equal(quotes + grants + calls.length + service.posts().length, 0)
      console.log(mode, '通过，修改已保存，没有继续核对或生成')
      return
    }
    if (rejectSave || mode === '核对中失联' || mode === '确认前失联') {
      if (mode === '确认前失联') {
        await visible('!!document.querySelector("dialog button.primary:enabled")')
        send({ lost: true })
      }
      await visible('!!document.querySelector("main > [role=alert]")')
      await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
      const text = await js('document.querySelector("dialog").innerText')
      assert.match(text, /本批尚未提交/)
      assert.match(text, rejectSave ? /没有保存/ : /调度失联/)
      assert.doesNotMatch(text, /正在核对|同意并生成|以实际扣费为准/)
      assert.equal(quotes, rejectSave ? 0 : mode === '核对中失联' ? 2 : 3)
      await js('document.querySelector("dialog .actions button").click()')
      await visible('!document.querySelector("dialog")')
      if (rejectSave) {
        assert.equal(data.doc(canvas).title, '回执测试')
        rejectSave = false
        await js('document.querySelector("main > [role=alert] button").click()')
        await visible('document.querySelector("main [role=status]").textContent.includes("已保存")')
        assert.equal(data.doc(canvas).title, '未保存的新名称')
        await js('Array.from(document.querySelectorAll("main>header button")).find(b => b.textContent.includes("运行没生成")).click()')
        await visible('!!document.querySelector("dialog button.primary:enabled")')
        assert.equal(quotes, 3)
      }
      assert.equal(grants, 0)
      assert.equal(calls.length, 0)
      assert.equal(service.posts().length, 0)
      assert.equal(data.runs(canvas).runs.length, 0)
      console.log(mode, '通过，没有授权或生成')
      return
    }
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
    await restart()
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
  if (process.argv.includes('--view-restart')) return check('视图恢复')
  for (const mode of ['调度失联', '超时前关窗', '静默丢回执', '停止后面的']) await check(mode)
  for (const mode of ['等待保存时取消', '核对前保存失败', '核对中失联', '确认前失联']) await check(mode)
}).then(() => app.exit(0), (e) => {
  console.error(e)
  app.exit(1)
})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
