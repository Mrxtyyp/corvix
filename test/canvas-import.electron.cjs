// npm run build 后用 Electron 运行。剪贴板和拖放事件只含合成数据，图片写入临时画布。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, nativeImage, protocol, session } = require('electron')
const media = require('../runtime/media-files.cjs')
const { create, MAX } = require('../runtime/canvas-store.cjs')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-import-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, root)
app.setAppLogsPath(root)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
protocol.registerSchemesAsPrivileged([{ scheme: media.SCHEME, privileges: { standard: true, secure: true } }])
const store = create({ root, exposes: () => false })

async function check(theme) {
  const canvas = store.make('导入 ' + theme)
  const api = require('../runtime/canvas-runs.cjs').create({ root, store })
  const win = new BrowserWindow({ width: theme === 'blade' ? 1360 : 720, height: 780, show: false, webPreferences: {
    preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
    contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } })
  const wc = win.webContents
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const until = async (fn, ...args) => {
    for (let i = 0; i < 240; i++) {
      if (await js(fn, ...args)) return
      await wait(25)
    }
    assert.fail('等待超时 ' + fn + ' ' + args)
  }
  const requests = []
  let picks = 0, hold = false, pending
  const { promise: canceled, resolve: didCancel } = Promise.withResolvers()
  const command = async (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') return wc.send('projection', { data: { serial: 1, tasks: [], settings: {
      theme, profiles: [{ id: 'demo', name: '离线占位', baseUrl: 'https://example.invalid', keySet: true }],
    } } })
    if (req.type !== 'canvas') return
    const { kind, id } = req
    if (kind === 'models') return wc.send('projection', { canvas: { id, kind, models: [] } })
    if (kind === 'quote') return wc.send('projection', { canvas: { id, kind, error: '测试画布未选择模型' } })
    assert.ok(['list', 'open', 'paste', 'pick', 'save'].includes(kind), kind)
    if (kind === 'paste') requests.push(Buffer.from(req.data, 'base64').length)
    let result
    if (kind === 'pick') {
      const file = store.mediaPath(canvas, store.doc(canvas).cards[0].media)
      result = ++picks === 1 ? { canceled: true } :
        await api.handle({ kind: 'import', canvas, paths: [path.join(root, '缺失.png'), file] })
    } else result = await api.handle(req).catch(err => ({ error: err.message }))
    const sendReply = () => { if (!win.isDestroyed()) wc.send('projection', { canvas: { id, kind, ...result } }) }
    if (hold && kind === 'paste') pending = sendReply
    else sendReply()
    if (result.canceled) didCancel()
  }
  ipcMain.on('command', command)
  const saved = n => until(count => document.querySelectorAll('[data-card]').length === count &&
    document.querySelector('main [role=status]').textContent.includes('已保存'), n)
  const warning = () => js(() => document.querySelector('main [role=alert]')?.textContent ?? '')
  const png = nativeImage.createFromBitmap(Buffer.alloc(32 * 24 * 4, 255), { width: 32, height: 24 }).toPNG()
  const send = (kind, names, text = '', target = '.board') => js((kind, names, text, target, encoded, limit) => {
    const data = new DataTransfer()
    if (text) data.setData('text/plain', text)
    for (const name of names) {
      const bytes = name === '大.png' ? new Uint8Array(limit + 1) : name === '坏.png' ? 'bad' :
        name === '空.png' ? '' : Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0))
      data.items.add(new File([bytes], name, { type: name.endsWith('png') ? 'image/png' : 'text/plain' }))
    }
    const el = document.querySelector(target)
    const box = el.getBoundingClientRect()
    const init = { bubbles: true, cancelable: true }
    const event = kind === 'paste' ? new ClipboardEvent(kind, { ...init, clipboardData: data }) :
      new DragEvent(kind, { ...init, dataTransfer: data, clientX: box.x + 60, clientY: box.y + 80 })
    return !el.dispatchEvent(event)
  }, kind, names, text, target, png.toString('base64'), MAX.picture)
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await until(() => !!document.querySelector('.sidebar button[title*=生成图片]'))
    await js(() => document.querySelector('.sidebar button[title*=生成图片]').click())
    await until(() => !!document.querySelector('.boards li button'))
    await js(() => document.querySelector('.boards li button').click())
    await until(() => !!document.querySelector('.board'))
    await js(() => {
      const read = FileReader.prototype.readAsDataURL
      FileReader.prototype.readAsDataURL = function (file) {
        if (file.name === '异常.png') throw Error('/private/本机路径')
        if (file.name === '失败.png') return queueMicrotask(() => this.dispatchEvent(new ProgressEvent('error')))
        read.call(this, file)
        if (file.name === '中止.png') this.abort()
      }
    })

    assert.ok(await send('drop', ['坏.png', '大.png', '跳过.txt', '甲.png']))
    await saved(1)
    assert.deepEqual(requests, [3, png.length])
    assert.deepEqual(store.doc(canvas).cards.map(c => c.name), ['甲.png'])
    const first = await warning()
    assert.match(first, /3 个文件/)
    assert.match(first, /25 MB/)
    assert.match(first, /PNG/)
    const pick = () => js(() => document.querySelector('.cv-dock button:nth-child(2)').click())
    await pick()
    await Promise.race([canceled, wait(6000, null, { ref: false }).then(() => assert.fail('没有收到取消操作'))])
    await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
    assert.equal(picks, 1)
    assert.equal(await warning(), first)

    assert.ok(await send('paste', ['失败.png', '中止.png', '异常.png', '空.png', '乙.png'], '替代文字'))
    await saved(2)
    assert.deepEqual(requests, [3, png.length, png.length])
    assert.match(await warning(), /4 个文件.*读取/)
    assert.doesNotMatch(await warning(), /private|本机路径/)
    assert.ok(await send('paste', ['丙.png']))
    await saved(3)
    assert.equal(await warning(), '')
    assert.deepEqual(store.doc(canvas).cards.map(c => c.name), ['甲.png', '乙.png', '丙.png'])
    for (const card of store.doc(canvas).cards) assert.deepEqual(store.readMedia(canvas, card.media, 'image'), png)
    await until(() => document.querySelector('.cv-card img')?.naturalWidth === 32)

    // 末尾的表情刚好跨过上限，不能留下半个字符，也不能替换原选区。
    const before = store.doc(canvas)
    const long = '文'.repeat(MAX.text - 1) + '🌱'
    assert.equal(await send('paste', [], '新标题', '.cv-title'), false)
    await js(() => document.body.appendChild(document.createElement('dialog')).showModal())
    assert.equal(await send('paste', ['丁.png'], long, 'dialog'), false)
    await js(() => document.querySelector('dialog').remove())
    assert.ok(await send('paste', [], long))
    await until(() => !!document.querySelector('main [role=alert]'))
    assert.match(await warning(), /20000.*分段/)
    assert.equal(await js(() => document.querySelector('.cv-card.on').dataset.card), before.cards.at(-1).id)
    assert.ok(await send('paste', [], long.slice(1)))
    await saved(4)
    assert.equal(await warning(), '')
    const after = store.doc(canvas)
    assert.deepEqual(after.cards.slice(0, 3), before.cards)
    assert.equal(after.cards.at(-1).text, long.slice(1))
    assert.deepEqual(requests, [3, png.length, png.length, png.length])
    await pick()
    await saved(5)
    assert.equal(picks, 2)
    assert.match(await warning(), /缺失.png/)
    const picked = store.doc(canvas)
    assert.equal(picked.cards[4].media, picked.cards[0].media)

    // 第一张回执返回前离开画布，不能继续读取第二张或操作已卸载的画布。
    await js(() => {
      window.failed = false
      window.addEventListener('unhandledrejection', () => { window.failed = true })
    })
    hold = true
    await send('paste', ['迟回.png', '后续.png'])
    for (let i = 0; !pending && i < 240; i++) await wait(25)
    assert.ok(pending)
    await js(() => document.querySelector('[aria-label=全部画布]').click())
    await until(() => !!document.querySelector('.boards li button'))
    pending()
    await js(() => document.querySelector('.boards li button').click())
    await saved(5)
    assert.equal(await js(() => window.failed), false)
    assert.deepEqual(store.doc(canvas), picked)
    assert.equal(requests.length, 5)
    // 合成 paste 没有浏览器默认动作。仅在未被取消时模拟编辑器插入，不读写系统剪贴板。
    const replace = async (selector, start, end, text) => {
      const prior = await js((s, a, b) => {
        const field = document.querySelector(s)
        field.focus()
        field.setSelectionRange(a, b)
        return field.value
      }, selector, start, end)
      const stopped = await send('paste', [], text, selector)
      if (!stopped) await wc.insertText(text)
      return { prior, stopped }
    }
    async function limit(selector, size, start, end, text, alert) {
      const { prior, stopped } = await replace(selector, start, end, text)
      assert.ok(stopped, selector + ' 不应替换原文或保存截短内容')
      await until((s, n) => document.querySelector(s)?.innerText.includes(String(n)), alert, size)
      assert.ok(await js((s, a, b, value) => {
        const f = document.querySelector(s)
        return f.value === value && f.selectionStart === a && f.selectionEnd === b
      }, selector, start, end, prior))
    }
    const source = '.cv-card.text textarea'
    await limit(source, MAX.text, MAX.text - 2, MAX.text, '甲🌱', 'main [role=alert]')
    assert.equal((await replace(source, MAX.text - 2, MAX.text, '🌸')).stopped, false)
    await saved(5)
    assert.equal(store.doc(canvas).cards[3].text, '文'.repeat(MAX.text - 2) + '🌸')
    await limit('.cv-title', MAX.title, 0, 2, '标'.repeat(MAX.title), 'main [role=alert]')
    const title = '标'.repeat(MAX.title - 2) + '🌱'
    assert.equal((await replace('.cv-title', 0, MAX.title, title)).stopped, false)
    await saved(5)
    assert.equal(store.doc(canvas).title, title)
    await js(() => document.querySelector('.cv-dock button:nth-child(3)').click())
    await saved(6)
    await js(() => { if (!document.querySelector('.cv-panel')) document.querySelector('.cv-open').click() })
    const prompt = '.cv-panel textarea'
    await until(s => !!document.querySelector(s), prompt)
    await limit(prompt, MAX.text, 0, 0, long, '.cv-panel [role=alert]')
    assert.equal((await replace(prompt, 0, MAX.text, '甲'.repeat(MAX.text - 2) + '\r\n乙')).stopped, false)
    await saved(6)
    assert.equal(store.doc(canvas).cards[5].text, '甲'.repeat(MAX.text - 2) + '\n乙')
    assert.ok(await js(() => !document.querySelector('.cv-panel [role=alert], main [role=alert]')))
    console.log(theme, '拖放、读取失败和中止、取消、混合粘贴、名称与提示词选区、文字上限和离开后迟到回执通过')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
    api.close()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:', media.SCHEME + ':'].includes(new URL(d.url).protocol) }))
  protocol.handle(media.SCHEME, req => media.serve(store.base, req))
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) await check(theme)
}).finally(() => fs.rmSync(root, { recursive: true, force: true })).then(() => app.exit(0), err => {
  console.error(err)
  app.exit(1)
})
