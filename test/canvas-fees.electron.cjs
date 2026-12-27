// 使用临时画布文件和合成费用，核对列表与打开的画布。仅允许读取本机记录。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-canvas-fee-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})

function offline() {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
}

const webPreferences = {
  preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
  contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
}

process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const { create } = require('../runtime/canvas-store.cjs')

async function check(theme) {
  const store = create({ root: path.join(dir, theme), exposes: () => false })
  const ids = {}
  function board(title, costs) {
    const id = ids[title] = store.make(title)
    store.save(id, 1, { title, cards: [{ id: 'video', kind: 'gen-video', x: 80, y: 70, w: 240 }], edges: [] })
    store.change(id, all => {
      all.runs = costs.map((cost, i) => ({
        id: title + i, card: 'video', kind: 'video', at: 1700000000000 + i,
        host: 'example.invalid', name: '样例', service: '模拟', prompt: '', params: {}, images: [],
        status: cost == null ? 'stopped' : 'done', sent: true, cost, job: 'job-' + i, files: [],
      }))
    })
  }
  board('尚无记录', [])
  board('服务报零', [0])
  board('费用未回', [null])
  board('已知部分', [1234.56, null, null])
  const win = new BrowserWindow({ width: theme === 'ink' ? 720 : 1280, height: 740, useContentSize: true, show: false, webPreferences })
  const wc = win.webContents
  const requests = []
  let pause = false, held
  function command(e, r) {
    if (e.sender !== wc) return
    if (r.type === 'read') return wc.send('projection', { data: { serial: 1, epoch: 1, tasks: [], settings: { theme, profiles: [] } } })
    if (r.type === 'skills') return
    if (r.type !== 'canvas') return requests.push(r.type)
    requests.push(r.kind)
    const answer = payload => wc.send('projection', { canvas: { id: r.id, kind: r.kind, ...payload } })
    if (r.kind === 'open') answer({ canvas: r.canvas, doc: store.doc(r.canvas), runs: store.runs(r.canvas).runs })
    if (r.kind === 'list') {
      const list = store.list()
      if (pause) held = () => answer({ list })
      else answer({ list })
    }
  }
  ipcMain.on('command', command)
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  async function until(fn) {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return
      await wait(20)
    }
    assert.fail('等待超时 ' + fn)
  }
  const summary = () => js(() => Object.fromEntries([...document.querySelectorAll('.boards li button')].map(b => [b.querySelector('b').textContent, b.innerText])))
  const open = async name => {
    await js(name => [...document.querySelectorAll('.boards li button')].find(b => b.querySelector('b').textContent === name).click(), name)
    await until(() => js(() => !!document.querySelector('[aria-label=全部画布]')))
    const text = await js(() => document.querySelector('.cv-spent')?.textContent)
    await js(() => document.querySelector('[aria-label=全部画布]').click())
    await until(() => js(() => document.querySelectorAll('.boards li button').length === 4))
    return text
  }
  const count = () => requests.filter(k => k === 'list').length
  const emit = (cost, status, n) => {
    const canvas = ids.费用未回
    const run = store.change(canvas, all => Object.assign(all.runs[0], { cost, status }))
    for (let i = 0; i < n; i++) wc.send('projection', { canvas: { canvas, event: 'run', run: { ...run, now: String(i) } } })
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await until(() => js(() => !!document.querySelector('.sidebar .skills-entry[title*="卡片"]')))
    await js(() => document.querySelector('.sidebar .skills-entry[title*="卡片"]').click())
    await until(() => js(() => document.querySelectorAll('.boards li button').length === 4))
    const rows = await summary()
    const details = [await open('尚无记录'), await open('服务报零'), await open('费用未回'), await open('已知部分')]
    console.log(theme, rows, details)
    assert.doesNotMatch(rows.尚无记录 + rows.服务报零, /\$|已花|未知/)
    assert.match(rows.费用未回, /费用未知 1 次/)
    assert.doesNotMatch(rows.费用未回, /\$/)
    assert.match(rows.已知部分, /已花 \$1234\.56，另有 2 次未知/)
    assert.deepEqual(details, [undefined, '这张画布已花 $0', '这张画布有 1 次未知', '这张画布已花 $1234.56，另有 2 次未知'])
    assert.ok(await js(() => [...document.querySelectorAll('.boards li button span')].every(s => s.scrollWidth <= s.clientWidth + 1)))
    const layout = await js(() => [...document.querySelectorAll('.boards li button')].map(b => {
      const cover = b.querySelector('.cover').getBoundingClientRect()
      return { gap: b.clientWidth - cover.width, top: Math.round(b.getBoundingClientRect().top),
        title: Math.round(b.querySelector('b').getBoundingClientRect().top), height: b.offsetHeight }
    }))
    for (const item of layout) {
      assert.ok(Math.abs(item.gap) <= 1, JSON.stringify(layout))
      const first = layout.find(x => x.top === item.top)
      assert.equal(item.title, first.title)
      assert.equal(item.height, first.height)
    }
    // 相同费用的进度消息不重复扫描全部画布。旧列表比新列表晚返回时不能把金额改回未知。
    const before = count()
    pause = true
    emit(null, 'working', 40)
    await until(() => !!held)
    pause = false
    emit(null, 'working', 20)
    await wait(420)
    assert.equal(count(), before + 1)
    emit(0.6, 'done', 40)
    await until(async () => (await summary()).费用未回?.includes('已花 $0.60'))
    held()
    await wait(420)
    assert.equal(count(), before + 2)
    assert.doesNotMatch((await summary()).费用未回, /未知/)
    assert.equal(await open('费用未回'), '这张画布已花 $0.60')
    // 列表待刷新时失联，不能在只读状态继续查询。
    const stopped = count()
    emit(null, 'working', 1)
    wc.send('projection', { lost: true })
    await until(() => js(() => document.querySelector('.boards li button')?.disabled))
    await wait(420)
    assert.equal(count(), stopped)
    assert.match((await summary()).费用未回, /已花 \$0\.60/)
    assert.deepEqual([...new Set(requests)].sort(), ['list', 'open'])
    console.log(theme, '合并 100 条推送为两次本机列表读取，补报、迟到列表和失联取消通过，其他请求 0')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  offline()
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) await check(theme)
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
