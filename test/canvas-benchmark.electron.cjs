// npm run build 后用 Electron 运行。默认使用内存色块，--compare-media 读取临时目录的合成 PNG。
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

// --selection-keys：先选卡再点连线，键盘只能操作当前选区。
async function selectionKeys({ wc, js, frame, click, point, doc }) {
  const key = async (keyCode, modifiers = []) => {
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode, modifiers })
    await frame(() => true)
  }
  const counts = () => js(() => ['[data-card]', '[data-edge]', '.cv-card.on', '[data-edge].on']
    .map(s => document.querySelectorAll(s).length))
  const cards = doc.cards.length, edges = doc.edges.length
  const edge = '[data-edge="c0-0 c1-0"]'
  const pick = async () => {
    click(await point(edge))
    await frame(() => !!document.querySelector('[data-edge="c0-0 c1-0"].on'))
  }
  await pick()
  const picked = await counts()
  await key('A', ['control'])
  const selected = await counts()
  await key('Backspace')
  assert.deepEqual({ picked, selected, deleted: await counts() }, {
    picked: [cards, edges, 0, 1], selected: [cards, edges, cards, 0], deleted: [0, 0, 0, 0],
  })
  await key('Z', ['control'])
  assert.deepEqual(await counts(), [cards, edges, 0, 0])
  await pick()
  await key('Delete')
  assert.equal(await js(s => !!document.querySelector(s), edge), false)
  assert.deepEqual(await counts(), [cards, edges - 1, 0, 0])
  await key('Z', ['control'])
  assert.deepEqual(await counts(), [cards, edges, 0, 0])
  console.log('selection-keys', cards, 'cards,', edges, 'edges')
}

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
  // 只让第一张卡片的旧版本缺失，当前版本和其他卡片仍然能加载。
  if (process.argv.includes('--missing-version')) runs[0].files[0].media = 'f'.repeat(64) + '.png'
  const doc = tidy({ title: '连线基准', cards, edges, view: { x: 0, y: 0, z: 1 } })
  return { doc: { ...doc, rev: 1 }, runs }
}

async function measure(layers, rows, edges, mediaWidth) {
  const { doc, runs } = fixture(layers, rows)
  const gallery = mediaWidth && require('./helpers/canvas-media.cjs').create(dir, mediaWidth, rows, doc, runs)
  // 保持公共边和全部卡片、版本不变，单独改变 SVG 连线数。
  if (edges) doc.edges = doc.edges.slice(0, edges)
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, webPreferences })
  const wc = win.webContents
  const views = []
  const unexpected = []
  // 只投影虚构服务，让右栏实际显示候选素材。卡片没有绑定服务，不加载模型。
  const profiles = process.argv.includes('--with-service') ? [{ id: 'demo', name: '离线样例', keySet: true }] : []
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return wc.send('projection', { data: { serial: 1, tasks: [], settings: { theme: 'blade', profiles } } })
    if (req.type !== 'canvas') return
    const { kind, id } = req
    if (gallery && ['list', 'open', 'save'].includes(kind)) {
      return wc.send('projection', { canvas: { id, kind, ...gallery.reply(req) } })
    }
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
    if (gallery) {
      await gallery.check({ js, frame, point, click })
      assert.deepEqual(unexpected, [])
      return
    }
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
    if (process.argv.includes('--missing-version')) {
      await frame(() => document.querySelector('[data-card=c0-0] img')?.naturalWidth === 32)
      click(await point('[data-card=c0-0] header'))
      await frame(() => !!document.querySelector('.cv-card.on'))
      click(await point('.cv-panel nav button:nth-child(2)'))
      await frame(() => !!document.querySelector('.cv-files .cv-lost'))
      const switchToOther = async () => click(await point('.cv-files li:not(.on) .row button:first-child'))
      const missing = () => !!document.querySelector('.cv-files .on .cv-lost') && !!document.querySelector('.cv-card.on .cv-lost')
      const restored = () => {
        const img = document.querySelector('.cv-card.on img')
        return img?.naturalWidth === 32 && img.src === document.querySelector('.cv-files .on img')?.src
      }
      await switchToOther()
      await frame(missing)
      await switchToOther()
      await frame(() => !!document.querySelector('.cv-files .on img'))
      assert.ok(await js(() => !!document.querySelector('.cv-card.on img')), '切回可用版本后卡片仍提示文件缺失')
      await frame(restored)
      click(await point('[aria-label=撤销]'))
      await frame(missing)
      click(await point('[aria-label=重做]'))
      await frame(restored)
      // 展示下游的素材栏，不给卡片绑定服务。保持下游选中，改变上游版本。
      wc.send('projection', { data: { serial: 2, tasks: [], settings: { theme: 'blade',
        profiles: [{ id: 'demo', name: '离线样例', keySet: true }] } } })
      click(await point('[data-card=c1-0] header'))
      const references = () => document.querySelectorAll('.cv-refs img').length === 2 &&
        [...document.querySelectorAll('.cv-refs img')].every(img => img.naturalWidth === 32)
      await frame(references)
      click(await point('[aria-label=撤销]'))
      await frame(() => !!document.querySelector('.cv-refs .cv-lost'))
      click(await point('[aria-label=重做]'))
      await frame(references)
      assert.deepEqual(unexpected, [])
      console.log('missing-version', doc.cards.length, 'cards')
      return
    }
    await frame(() => document.querySelector('[data-card=c0-0] img')?.naturalWidth === 32)
    if (process.argv.includes('--box-select')) {
      const selected = () => js(() => [...document.querySelectorAll('.cv-card.on')].map(c => c.dataset.card))
      const start = await js(() => {
        const r = document.querySelector('.board').getBoundingClientRect()
        return { x: Math.round(r.left + 30), y: Math.round(r.top + 30) }
      })
      const near = await point('[data-card=c0-0] header')
      const far = await point('[data-card=c1-0] header')
      const begin = () => wc.sendInputEvent({ type: 'mouseDown', ...start, button: 'left', clickCount: 1, modifiers: ['shift', 'leftButtonDown'] })
      const expand = async () => {
        begin()
        mouse('mouseMove', far)
        await frame(() => document.querySelector('.cv-box') && document.querySelectorAll('.cv-card.on').length === 3)
      }
      click(await point('[data-card=c1-1] header'))
      await frame(() => !!document.querySelector('[data-card=c1-1].on'))
      for (const cancel of ['Escape', 'pointercancel']) {
        await expand()
        if (cancel === 'Escape') await js(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
        else await js(() => document.querySelector('.board').dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })))
        await frame(() => !document.querySelector('.cv-box'))
        mouse('mouseUp', far)
        await frame(() => true)
        assert.deepEqual(await selected(), ['c1-1'], cancel + ' 后应保留框选前的卡片')
      }
      // 松手时框选区域可能比上一帧更小或更大。两次都从同一张选中卡片开始。
      await expand()
      mouse('mouseUp', near)
      await frame(() => !document.querySelector('.cv-box'))
      assert.deepEqual(await selected(), ['c0-0', 'c1-1'], '收回选框时应排除松手范围外的卡片')
      click(await point('[data-card=c1-1] header'))
      await frame(() => document.querySelectorAll('.cv-card.on').length === 1)
      begin()
      mouse('mouseMove', near)
      await frame(() => document.querySelectorAll('.cv-card.on').length === 2)
      mouse('mouseUp', far)
      await frame(() => !document.querySelector('.cv-box'))
      assert.deepEqual(await selected(), ['c0-0', 'c1-0', 'c1-1'], '放大选框时应包含松手范围内的卡片')
      click(await point('[data-card=c1-1] header'))
      await frame(() => document.querySelectorAll('.cv-card.on').length === 1)
      const times = []
      begin()
      for (let i = -4; i < 20; i++) {
        const t = performance.now()
        mouse('mouseMove', i % 2 ? far : near)
        await frame(i % 2
          ? () => document.querySelectorAll('.cv-card.on').length === 3
          : () => document.querySelectorAll('.cv-card.on').length === 2)
        if (i >= 0) times.push(performance.now() - t)
      }
      mouse('mouseUp', far)
      await frame(() => !document.querySelector('.cv-box'))
      assert.deepEqual(await selected(), ['c0-0', 'c1-0', 'c1-1'])
      assert.deepEqual(unexpected, [])
      times.sort((a, b) => a - b)
      console.log('box-select', doc.cards.length, 'cards, p50/p95 ms', times[9].toFixed(1), times[18].toFixed(1))
      return
    }
    assert.deepEqual(await js(() => ['[data-card]', '[data-edge]'].map(s => document.querySelectorAll(s).length)), [doc.cards.length, doc.edges.length])
    if (process.argv.includes('--drag-link')) {
      // 从第二层拉线，在可连的同层卡和会形成环的上游卡之间移动。
      const source = await point('[data-card=c1-0] [data-out]')
      const valid = await point('[data-card=c1-1] header')
      const upstream = await point('[data-card=c0-0] header')
      mouse('mouseDown', source)
      await frame(() => !!document.querySelector('.cv-wires .draft'))
      const connected = doc.edges.some(e => e.from === 'c1-0' && e.to === 'c2-0')
      assert.equal(await js(() => !!document.querySelector('[data-card=c2-0].aim-no')), connected)
      const times = []
      for (let i = -4; i < 20; i++) {
        const start = performance.now()
        mouse('mouseMove', i % 2 ? upstream : valid)
        await frame(i % 2
          ? () => !!document.querySelector('[data-card=c0-0].aim-no') && !document.querySelector('.aim-ok')
          : () => !!document.querySelector('[data-card=c1-1].aim-ok'))
        if (i >= 0) times.push(performance.now() - start)
      }
      mouse('mouseUp', upstream)
      await frame(() => !document.querySelector('.draft, .aim-no, .aim-ok'))
      assert.match(await js(() => document.querySelector('main [role=alert]')?.textContent), /绕成一圈/)
      assert.equal(await js(() => document.querySelectorAll('[data-edge]').length), doc.edges.length)
      // 错误提示会移动画布，重新定位端口和目标。
      const target = await point('[data-card=c1-1] header')
      mouse('mouseDown', await point('[data-card=c1-0] [data-out]'))
      await frame(() => !!document.querySelector('.cv-wires .draft'))
      mouse('mouseMove', target)
      await frame(() => !!document.querySelector('[data-card=c1-1].aim-ok'))
      mouse('mouseUp', target)
      await frame(() => !!document.querySelector('[data-edge="c1-0 c1-1"]'))
      // 增加连线后重新拖动，原先的可用目标应变成不可重复连接。
      mouse('mouseDown', await point('[data-card=c1-0] [data-out]'))
      await frame(() => !!document.querySelector('[data-card=c1-1].aim-no'))
      mouse('mouseUp', await point('[data-card=c1-1] header'))
      await frame(() => !document.querySelector('.cv-wires .draft'))
      assert.equal(await js(() => document.querySelectorAll('[data-edge]').length), doc.edges.length + 1)
      assert.deepEqual(unexpected, [])
      times.sort((a, b) => a - b)
      console.log('drag-link', doc.cards.length, 'cards', doc.edges.length, 'edges, n', times.length,
        'p50/p95 ms', times[9].toFixed(1), times[18].toFixed(1))
      return
    }
    const a = '[data-card=c0-0]', b = '[data-card=c1-0]'
    if (process.argv.includes('--selection-keys')) {
      click(await point(a + ' header'))
      await frame(() => !!document.querySelector('[data-card=c0-0].on'))
      await selectionKeys({ wc, js, frame, click, point, doc })
      assert.deepEqual(unexpected, [])
      return
    }
    click(await point(a + ' header'))
    if (process.argv.includes('--drop-position')) {
      await frame(() => !!document.querySelector('[data-card=c0-0].on'))
      const geometry = () => js(() => {
        const el = document.querySelector('[data-card=c0-0]')
        const matrix = new DOMMatrix(el.style.transform)
        return [matrix.e, matrix.f, el.offsetWidth]
      })
      const [x, y, width] = await geometry()
      const drag = async (handle, cancel = false) => {
        const start = await point(a + handle)
        mouse('mouseDown', start)
        mouse('mouseMove', { x: start.x + 8, y: start.y + 8 })
        await frame(() => true)
        if (cancel) {
          for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Escape' })
          await frame(() => true)
        }
        // 松手比上一帧预览更远，期间没有额外的 mouseMove。
        mouse('mouseUp', { x: start.x + 32, y: start.y + 24 })
        await frame(() => true)
        return geometry()
      }
      const moved = await drag(' header')
      const resized = await drag(' [data-size]')
      assert.deepEqual({ moved, resized }, {
        moved: [x + 32, y + 24, width], resized: [x + 32, y + 24, width + 32],
      })
      for (const expected of [moved, [x, y, width]]) {
        click(await point('[aria-label=撤销]'))
        await frame(() => true)
        assert.deepEqual(await geometry(), expected)
      }
      for (const handle of [' header', ' [data-size]']) {
        assert.deepEqual(await drag(handle, true), [x, y, width])
        click(await point(a + handle))
        await frame(() => true)
        assert.ok(await js(() => document.querySelector('[aria-label=撤销]').disabled), '取消和单击不应写入历史')
      }
      click(await point('[aria-label=缩小]'))
      await frame(() => document.querySelector('.cv-zoom').textContent.includes('80%'))
      // 32 / 0.8 = 40，24 / 0.8 = 30，纵向吸附到最近的 8 像素网格。
      assert.deepEqual(await drag(' header'), [x + 40, y + 32, width])
      assert.deepEqual(await drag(' [data-size]'), [x + 40, y + 32, width + 40])
      assert.deepEqual(unexpected, [])
      console.log('drop-position', doc.cards.length, 'cards')
      return
    }
    await frame(() => !!document.querySelector('.cv-card.on'))
    if (profiles.length) await frame(() => !!document.querySelector('.cv-add option:not([value=""])'))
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
  protocol.handle('corvix-media', req => {
    const png = images.get(new URL(req.url).pathname.slice(1))
    return png ? new Response(png, { headers: { 'content-type': 'image/png' } }) : new Response(null, { status: 404 })
  })
  console.log(process.platform, process.arch, os.cpus()[0].model, 'Electron', process.versions.electron, 'Chromium', process.versions.chrome)
  if (process.argv.includes('--compare-media')) {
    const media = require('../runtime/media-files.cjs')
    protocol.unhandle(media.SCHEME)
    protocol.handle(media.SCHEME, req => media.serve(path.join(dir, 'canvases'), req))
    for (const width of [32, 1024]) await measure(20, 24, 912, width)
    return
  }
  if (process.argv.includes('--compare-edges')) {
    for (const edges of [1, 240, 912]) await measure(20, 24, edges)
    return
  }
  for (const [layers, rows] of [[4, 4], [10, 12], [20, 24]]) await measure(layers, rows)
}).then(() => app.exit(0), (err) => {
  console.error(err)
  app.exit(1)
})
// 等退出时再清理，允许 Chromium 在关窗后写完最后的会话状态。
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
