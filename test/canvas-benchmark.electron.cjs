// npm run build 后用 Electron 运行。只测交互，静态色块由内存协议提供。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-isolated-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})

function offline() {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:', 'corvix-media:'].includes(new URL(d.url).protocol) }))
}

const webPreferences = {
  preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
  contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
}

const { protocol, nativeImage } = require('electron')
const { tidy } = require('../runtime/canvas-store.cjs')
protocol.registerSchemesAsPrivileged([{ scheme: 'corvix-media', privileges: { standard: true, secure: true } }])
const images = new Map()

function fixture(layers, rows) {
  const cards = [], edges = [], runs = []
  const id = (x, y) => 'c' + x + '-' + y
  for (let x = 0; x < layers; x++) {
    for (let y = 0; y < rows; y++) {
      const card = id(x, y)
      cards.push({ id: card, kind: 'gen-image', text: '样例 ' + card, x: 80 + x * 270, y: 70 + y * 320, w: 210 })
      if (x) for (const row of [y, (y + 1) % rows]) edges.push({ from: id(x - 1, row), to: card })
      for (const [media, png] of images) {
        runs.push({ id: card + '-' + media[0], card, kind: 'image', status: 'done', at: 1700000000000 + runs.length,
          host: 'example.invalid', service: 'demo', name: '静态样例', params: {}, images: [], prompt: '', estimate: null,
          files: [{ media, type: 'png', bytes: png.length, w: 32, h: 24 }] })
      }
    }
  }
  const doc = tidy({ title: '连线基准', cards, edges, view: { x: 0, y: 0, z: 1 } })
  return { doc: { ...doc, rev: 1 }, runs }
}

async function measure(layers, rows) {
  const { doc, runs } = fixture(layers, rows)
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, webPreferences })
  const wc = win.webContents
  const views = []
  const unexpected = []
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return wc.send('projection', { data: { serial: 1, tasks: [], settings: { theme: 'blade', profiles: [] } } })
    if (req.type !== 'canvas') return
    const { kind, id } = req
    let payload
    if (kind === 'list') payload = { list: [{ id: 'demo', title: doc.title, cards: doc.cards.length, at: 1700000000000 }] }
    else if (kind === 'open') payload = { doc, runs }
    else if (kind === 'save') {
      views.push(req.doc.view)
      payload = { rev: req.rev + 1 }
    } else if (kind === 'quote') payload = { error: '离线' }
    else unexpected.push(kind)
    wc.send('projection', { canvas: { id, kind, ...payload } })
  }
  ipcMain.on('command', command)
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  // 在渲染进程内逐帧检查，避免主进程轮询间隔成为计时下限。
  const frame = (predicate) => wc.executeJavaScript(`new Promise((resolve, reject) => {
    const ready = ${predicate}
    let left = 240
    function next() {
      if (ready()) requestAnimationFrame(() => resolve(true))
      else if (--left) requestAnimationFrame(next)
      else reject(Error('超时 ' + ready))
    }
    requestAnimationFrame(next)
  })`)
  const point = (sel) => js(s => {
    const el = document.querySelector(s)
    if (!el) throw Error('缺少目标 ' + s)
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const r = el.getBoundingClientRect()
    const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
    if (!el.contains(document.elementFromPoint(x, y))) throw Error('按钮或卡片被遮挡 ' + s)
    return { x, y }
  }, sel)
  const mouse = (type, pos) => wc.sendInputEvent({ type, ...pos, button: 'left', clickCount: 1,
    modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'] })
  const click = pos => { mouse('mouseDown', pos); mouse('mouseUp', pos) }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await frame(() => !!document.querySelector('.sidebar .skills-entry[title*="卡片"]'))
    await js(() => document.querySelector('.sidebar .skills-entry[title*="卡片"]').click())
    await frame(() => !!document.querySelector('.boards li button'))
    if (process.argv.includes('--pan-release')) {
      await js(() => document.querySelector('.boards li button').click())
      await frame(() => document.querySelector('[data-card=c0-0] img')?.naturalWidth === 32)
      click(await point('[data-card=c0-0] header'))
      await frame(() => !!document.querySelector('.cv-card.on'))
      const view = () => js(() => {
        const m = new DOMMatrix(document.querySelector('.board-in').style.transform)
        return { x: m.e, y: m.f, z: m.a }
      })
      const start = await js(() => {
        const r = document.querySelector('.board').getBoundingClientRect()
        return { x: Math.round(r.left + 24), y: Math.round(r.top + 24) }
      })
      const end = { x: start.x + 52, y: start.y + 36 }
      const pan = async cancel => {
        const before = await view()
        mouse('mouseDown', start)
        mouse('mouseMove', { x: start.x + 12, y: start.y + 10 })
        await frame(() => true)
        assert.deepEqual(await view(), { x: before.x + 12, y: before.y + 10, z: before.z })
        if (cancel === 'Escape') {
          // 拖动时用方向键移动卡片并触发保存，临时视图不能跟着写入。
          const prior = views.length
          for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Right' })
          await frame(() => document.querySelector('.cv-card.on').style.transform.includes('88px'))
          await js(() => window.dispatchEvent(new Event('blur')))
          await frame(() => document.querySelector('main [role=status]').textContent.includes('已保存'))
          assert.ok(views.length > prior)
          assert.deepEqual(views.at(-1), before)
          for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' })
        } else if (cancel === 'pointercancel') {
          await js(() => document.querySelector('.board').dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })))
        }
        mouse('mouseUp', end)
        await frame(() => true)
        return view()
      }
      const initial = await view()
      const expected = { x: initial.x + 52, y: initial.y + 36, z: initial.z }
      const moved = await pan()
      const escaped = await pan('Escape')
      const interrupted = await pan('pointercancel')
      await js(() => window.dispatchEvent(new Event('blur')))
      await frame(() => document.querySelector('main [role=status]').textContent.includes('已保存'))
      assert.deepEqual({ moved, escaped, interrupted, saved: views.at(-1) }, {
        moved: expected, escaped: expected, interrupted: expected, saved: expected,
      })
      assert.ok(await js(() => !!document.querySelector('[data-card=c0-0].on')))
      assert.ok(views.every(v => v.x === expected.x && v.y === expected.y && v.z === expected.z))
      click(start)
      await frame(() => !document.querySelector('.cv-card.on'))
      assert.deepEqual(await view(), expected)
      assert.deepEqual(unexpected, [])
      console.log('pan-release', doc.cards.length, 'cards')
      return
    }
    await js(() => document.querySelector('.boards li button').click())
    await frame(() => document.querySelector('[data-card=c0-0] img')?.naturalWidth === 32)
    assert.deepEqual(await js(() => ['[data-card]', '[data-edge]'].map(s => document.querySelectorAll(s).length)), [doc.cards.length, doc.edges.length])
    const a = '[data-card=c0-0]', b = '[data-card=c1-0]'
    click(await point(a + ' header'))
    await frame(() => !!document.querySelector('.cv-card.on'))
    const values = { drag: [], zoom: [], select: [], version: [] }
    // 每对正反操作恢复初始位置和比例。先预热四轮。
    for (let i = -4; i < 20; i++) {
      const forward = i % 2 === 0
      async function time(key, send, ready) {
        const start = performance.now()
        send()
        await frame(ready)
        if (i >= 0) values[key].push(performance.now() - start)
      }
      const next = forward ? b : a
      const target = await point(next + ' header')
      await time('select', () => click(target), forward
        ? () => !!document.querySelector('[data-card=c1-0].on')
        : () => !!document.querySelector('[data-card=c0-0].on'))
      await js(() => document.querySelector('.cv-panel nav button:nth-child(2)').click())
      await frame(() => document.querySelectorAll('.cv-files img').length === 2)
      const pos = await point('.cv-files li:not(.on) .row button:first-child')
      const old = await js(() => document.querySelector('.cv-card.on img').src)
      await time('version', () => click(pos), `() => {
        const img = document.querySelector('.cv-card.on img')
        return img?.naturalWidth === 32 && img.src !== ${JSON.stringify(old)} && img.src === document.querySelector('.cv-files .on img')?.src
      }`)
      const start = await point(next + ' header')
      const end = { ...start, x: start.x + (Math.floor(i / 2) % 2 === 0 ? 24 : -24) }
      const before = await js(() => document.querySelector('.cv-card.on').style.transform)
      // 两个目标之间的公共边也必须跟随移动。
      const wire = () => document.querySelector('[data-edge="c0-0 c1-0"] path').getAttribute('d')
      const previousPath = await js(wire)
      mouse('mouseDown', start)
      await time('drag', () => mouse('mouseMove', end), `() =>
        document.querySelector('.cv-card.on').style.transform !== ${JSON.stringify(before)} &&
        (${wire})() !== ${JSON.stringify(previousPath)}`)
      mouse('mouseUp', end)
      await frame(() => true)
      assert.notEqual(await js(() => document.querySelector('.cv-card.on').style.transform), before)
      const zoom = await point(forward ? '[aria-label=放大]' : '[aria-label=缩小]')
      await time('zoom', () => click(zoom), forward
        ? () => document.querySelector('.cv-zoom').textContent.includes('125%')
        : () => document.querySelector('.cv-zoom').textContent.includes('100%'))
    }
    assert.deepEqual(unexpected, [])
    console.log({ layers, cards: doc.cards.length, edges: doc.edges.length, runs: runs.length })
    for (const [key, times] of Object.entries(values)) {
      times.sort((a, b) => a - b)
      const percentile = p => times[Math.ceil(p * times.length) - 1].toFixed(1)
      console.log(key, 'n', times.length, 'p50/p95 ms', percentile(.5), percentile(.95))
    }
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  offline()
  ipcMain.handle('account', () => ({}))
  for (const [key, color] of [['a', '884422ff'], ['b', '228844ff']]) {
    const bitmap = Buffer.from(color.repeat(32 * 24), 'hex')
    images.set(key.repeat(64) + '.png', nativeImage.createFromBitmap(bitmap, { width: 32, height: 24 }).toPNG())
  }
  protocol.handle('corvix-media', req => new Response(images.get(new URL(req.url).pathname.slice(1)), { headers: { 'content-type': 'image/png' } }))
  console.log(process.platform, process.arch, os.cpus()[0].model, 'Electron', process.versions.electron, 'Chromium', process.versions.chrome)
  for (const [layers, rows] of [[4, 4], [10, 12], [20, 24]]) await measure(layers, rows)
}).finally(() => fs.rmSync(dir, { recursive: true, force: true })).then(() => app.exit(0), (err) => {
  console.error(err)
  app.exit(1)
})
