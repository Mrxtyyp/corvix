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
  const unexpected = []
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return wc.send('projection', { data: { serial: 1, tasks: [], settings: { theme: 'blade', profiles: [] } } })
    if (req.type !== 'canvas') return
    const { kind, id } = req
    let payload
    if (kind === 'list') payload = { list: [{ id: 'demo', title: doc.title, cards: doc.cards.length, at: 1700000000000 }] }
    else if (kind === 'open') payload = { doc, runs }
    else if (kind === 'save') payload = { rev: req.rev + 1 }
    else if (kind === 'quote') payload = { error: '离线' }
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
    await js(() => document.querySelector('.boards li button').click())
    await frame(() => document.querySelector('[data-card=c0-0] img')?.naturalWidth === 32)
    assert.deepEqual(await js(() => ['[data-card]', '[data-edge]'].map(s => document.querySelectorAll(s).length)), [doc.cards.length, doc.edges.length])
    const a = '[data-card=c0-0]', b = '[data-card=c1-0]'
    click(await point(a + ' header'))
    await frame(() => !!document.querySelector('.cv-card.on'))
    const values = { drag: [], zoom: [], select: [], version: [] }
    if (process.argv.includes('--drag-keys')) {
      const key = async (keyCode, modifiers = []) => {
        for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode, modifiers })
        await frame(() => true)
      }
      const start = await point(a + ' [data-out]')
      const end = await point('[data-card=c0-1] header')
      mouse('mouseDown', start)
      mouse('mouseMove', end)
      await frame(() => !!document.querySelector('.cv-wires .draft'))
      await key('Backspace')
      assert.ok(await js(() => !!document.querySelector('.board')), '拖线时删除导致画布退出')
      assert.ok(await js(() => !!document.querySelector('[data-card=c0-0]')), '拖线时删除了起点')
      await key('Escape')
      mouse('mouseUp', end)
      await frame(() => !document.querySelector('.cv-wires .draft'))
      assert.equal(await js(() => document.querySelectorAll('[data-edge]').length), doc.edges.length)
      // 复制卡片后马上从副本拖线。撤销会移除起点，等松手后才能执行。
      await key('D', ['control'])
      const copy = await js(() => document.querySelector('.cv-card.on').dataset.card)
      assert.ok(!doc.cards.some(c => c.id === copy))
      const port = await point('.cv-card.on [data-out]')
      mouse('mouseDown', port)
      mouse('mouseMove', end)
      await frame(() => !!document.querySelector('.cv-wires .draft'))
      await key('Z', ['control'])
      assert.equal(await js(() => document.querySelector('.cv-card.on')?.dataset.card), copy)
      await key('Delete')
      assert.equal(await js(() => document.querySelector('.cv-card.on')?.dataset.card), copy)
      mouse('mouseUp', end)
      await frame(() => !document.querySelector('.cv-wires .draft'))
      assert.ok(await js(id => [...document.querySelectorAll('[data-edge]')].some(e => e.dataset.edge === id + ' c0-1'), copy))
      await key('Z', ['control'])
      assert.equal(await js(() => document.querySelectorAll('[data-edge]').length), doc.edges.length)
      await key('Z', ['control'])
      assert.equal(await js(() => document.querySelectorAll('[data-card]').length), doc.cards.length)
      mouse('mouseDown', await point(a + ' [data-out]'))
      await frame(() => !!document.querySelector('.cv-wires .draft'))
      await key('Z', ['control', 'shift'])
      assert.equal(await js(() => document.querySelectorAll('[data-card]').length), doc.cards.length)
      await key('Escape')
      mouse('mouseUp', end)
      await key('Z', ['control', 'shift'])
      assert.equal(await js(() => document.querySelectorAll('[data-card]').length), doc.cards.length + 1)
      assert.deepEqual(unexpected, [])
      console.log('drag-keys', doc.cards.length, 'cards')
      return
    }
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
