// 构建后用 Electron 运行。只使用临时画布和测试调度器，不配置生成服务。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const store = require('../runtime/canvas-store.cjs')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-limits-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})

async function check(count, links, rejected, text = '') {
  const { harness } = await import('./helpers/harness.mjs')
  const cleanup = []
  const h = harness({ after: fn => cleanup.unshift(fn) }, { env: { ELECTRON_RUN_AS_NODE: '1' } })
  const data = store.create({ root: h.root, exposes: () => false })
  const canvas = data.make('容量测试')
  const cards = Array.from({ length: count }, (_, i) => ({
    id: 'c' + i, kind: 'gen-image', x: 80 + i % 25 * 270, y: 70 + Math.floor(i / 25) * 320, w: 210,
    ...(text && { text }),
  }))
  const edges = Array.from({ length: links }, (_, i) => ({
    from: 'c' + (i % 125), to: 'c' + (125 + Math.floor(i / 125)),
  }))
  const initial = data.save(canvas, 1, { title: '容量测试', cards, edges })
  const worker = h.launch()
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: {
    preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
    contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } })
  const wc = win.webContents
  const js = expression => wc.executeJavaScript(expression, true)
  const visible = async expression => {
    for (let i = 0; i < 300; i++) {
      if (await js(expression)) return
      await wait(25)
    }
    assert.fail('等待超时 ' + expression)
  }
  const key = code => {
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: code, modifiers: ['control'] })
  }
  let saves = 0
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') return wc.send('projection', { data: worker.data })
    if (req.type !== 'canvas') return
    assert.ok(['list', 'open', 'save', 'quote'].includes(req.kind), req.kind)
    if (req.kind === 'save') saves++
    worker.child.send(req)
  }
  try {
    await worker.ready()
    ipcMain.on('command', command)
    worker.child.on('message', m => { if (!win.isDestroyed()) wc.send('projection', m) })
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await visible('!!document.querySelector("button[title*=生成图片]")')
    await js('document.querySelector("button[title*=生成图片]").click()')
    await visible('!!document.querySelector(".boards li button")')
    await js('document.querySelector(".boards li button").click()')
    await visible('document.querySelectorAll("[data-card]").length === ' + count)
    await js('document.querySelector(".board").focus()')
    key('A')
    await visible('document.querySelectorAll(".cv-card.on").length === ' + count)
    key('D')
    if (rejected) {
      await visible('!!document.querySelector("main [role=alert]")')
      assert.equal(await js('document.querySelectorAll("[data-card]").length'), count)
      assert.equal(await js('document.querySelectorAll(".cv-card.on").length'), count)
      assert.match(await js('document.querySelector("main [role=alert]").textContent'), rejected)
      assert.ok(await js('document.querySelector("[aria-label=撤销]").disabled'))
      assert.equal(saves, 0)
      assert.deepEqual(data.doc(canvas), initial)
    } else {
      await visible('document.querySelectorAll("[data-card]").length === ' + count * 2)
      await visible('document.querySelector("main [role=status]").textContent.includes("已保存")')
      const saved = data.doc(canvas)
      assert.equal(saved.cards.length, count * 2)
      assert.equal(saved.edges.length, links * 2)
      assert.equal(saves, 1)
      if (text) {
        assert.ok(saved.cards.every(card => card.text === text))
      } else {
        // 满额时再新增一张，不能抢走选区或吃掉上一步的撤销。
        assert.equal(saved.cards.length, store.MAX.cards)
        assert.equal(saved.edges.length, store.MAX.edges)
        await js('document.querySelector(".cv-dock button").click()')
        await visible('document.querySelector("main [role=alert]")?.textContent.includes("500 张卡片")')
        assert.equal(await js('document.querySelectorAll(".cv-card.on").length'), count)
        assert.equal(await js('document.querySelectorAll("[data-card]").length'), store.MAX.cards)
        await js('document.querySelector("main [role=alert] button").click()')
      }
      key('Z')
      await visible('document.querySelectorAll("[data-card]").length === ' + count)
      await visible('document.querySelector("main [role=status]").textContent.includes("已保存")')
      assert.deepEqual(data.doc(canvas).cards, initial.cards)
      assert.deepEqual(data.doc(canvas).edges, initial.edges)
      assert.equal(saves, 2)
    }
    console.log(count, '卡', links, '线', rejected ? '超过上限，保留原选区和修订号' : '保存与撤销通过')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
    for (const fn of cleanup) await fn()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  await check(251, 1000, /500 张卡片/)
  await check(250, 1001, /2000 条连线/)
  await check(250, 1000)
  // 每张卡片两万个汉字。复制后，一个样例仍可落盘，另一个仅正文就超过 4 MiB。
  const text = '字'.repeat(store.MAX.text)
  await check(34, 0, null, text)
  await check(35, 0, /4 MiB/, text)
}).finally(() => fs.rmSync(dir, { recursive: true, force: true })).then(() => app.exit(0), err => {
  console.error(err)
  app.exit(1)
})
