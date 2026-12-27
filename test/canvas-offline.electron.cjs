// 构建后用 Electron 运行。只使用合成投影，保存、停止和生成请求均不转交。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-board-offline-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, root)
app.setAppLogsPath(root)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})

async function check(theme, dirty) {
  const win = new BrowserWindow({ width: theme === 'ink' ? 720 : 1440, height: 740, show: false, useContentSize: true, webPreferences: {
    preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
    contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } })
  const wc = win.webContents
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const see = async (fn, ...args) => {
    for (let i = 0; i < 200; i++) {
      if (await js(fn, ...args)) return
      await wait(25)
    }
    assert.fail('等待超时 ' + fn)
  }
  const click = async s => {
    await see(s => !!document.querySelector(s + ':enabled'), s)
    await js(s => document.querySelector(s).click(), s)
  }
  const project = msg => wc.send('projection', msg)
  const profile = { id: 'p', name: '离线', keySet: true, baseUrl: 'https://example.invalid' }
  const task = { id: 't', type: 'repo', title: '合成任务', state: '待开始', repo: { source: '项目' },
    versions: [{ hash: '0123456789ab', diff: [] }], events: [], operations: [], conditions: [] }
  const data = { serial: 1, tasks: [task], selected: task.id, opened: [], settings: { theme, profiles: [profile] } }
  const doc = { rev: 1, title: '草稿', view: { x: 0, y: 0, z: 1 }, cards: [
    { id: 'a', kind: 'text', x: 20, y: 80, w: 200, text: '原文' },
    { id: 'b', kind: 'gen-video', x: 280, y: 80, w: 210, profile: 'p', model: 'test', text: '第二段' },
  ], edges: [{ from: 'a', to: 'b' }] }
  const run = { id: 'r', card: 'b', kind: 'video', at: 1, prompt: '旧提示词', params: {}, images: [], sent: true,
    cost: null, status: dirty ? 'stopped' : 'working', resumable: dirty, name: '测试', host: 'example.invalid' }
  const after = [], before = []
  let lost = false, held
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return project({ data })
    if (req.type !== 'canvas') return
    const { id, kind } = req
    if (lost) {
      after.push(kind)
      return project({ lost: true })
    }
    before.push(kind)
    if (kind === 'save') return void (held = req)
    const reply = kind === 'list' ? { list: [{ id: 'board', title: doc.title, cards: 2, at: 1 }] } :
      kind === 'open' ? { doc, runs: [run] } : { error: '本机替身' }
    project({ canvas: { id, kind, ...reply } })
  }
  ipcMain.on('command', command)
  const canvas = '.sidebar [title*=生成图片]'
  const fields = () => js(() => [...document.querySelectorAll('.cv-title, .cv-card textarea')].map(el => [el.value, el.readOnly]))
  const choose = async () => {
    await js(() => document.querySelector('[data-card=b] textarea').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    if (!await js(() => !!document.querySelector('.cv-panel'))) await click('[aria-label=展开右栏]')
    await see(() => !!document.querySelector('.cv-panel nav button:nth-child(2)'))
  }
  const mouse = (type, x, y) => wc.sendInputEvent({ type, x, y, button: 'left', clickCount: 1, modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'] })
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await click(canvas)
    await click('.boards li button')
    await see(() => !!document.querySelector('[data-card=a] textarea'))
    const position = () => js(() => document.querySelector('[data-card=a]').style.transform)
    const initial = await position()
    const [x, y] = await js(() => {
      const box = document.querySelector('[data-card=a] header').getBoundingClientRect()
      return [Math.round(box.x + 25), Math.round(box.y + 12)]
    })
    if (dirty) {
      await js(() => document.querySelector('[data-card=a] textarea').select())
      await wc.insertText('未确认的文字🌱')
      for (let i = 0; i < 200 && !held; i++) await wait(25)
      assert.equal(held?.doc.cards[0].text, '未确认的文字🌱')
      mouse('mouseDown', x, y)
      mouse('mouseMove', x + 72, y)
      await see(old => document.querySelector('[data-card=a]').style.transform !== old, initial)
    } else {
      await choose()
      project({ data: { ...data, serial: 2, outage: '数据库写入失败，可以停止' } })
      await see(() => document.querySelector('main [role=alert]')?.textContent.includes('数据库'))
      await click('.cv-go')
      for (let i = 0; i < 200 && !before.includes('stop'); i++) await wait(25)
      assert.equal(before.filter(k => k === 'stop').length, 1)
      project({ canvas: { event: 'run', canvas: 'board', run } })
      await see(() => document.querySelector('.sidebar [title*=生成图片]').textContent.includes('生成中'))
    }
    lost = true
    project({ lost: true })
    await see(() => document.querySelector('main [role=alert]')?.textContent.includes('调度失联'))
    if (dirty) mouse('mouseUp', x + 120, y)
    if (held) project({ canvas: { kind: 'save', id: held.id, rev: 2 } })
    project({ canvas: { event: 'run', canvas: 'board', run: { ...run, status: 'done', cost: 0 } } })
    assert.equal(await position(), initial)
    const expected = [['草稿', true], [dirty ? '未确认的文字🌱' : '原文', true], ['第二段', true]]
    const start = await fields()
    await js(() => document.querySelector('.cv-title').select())
    await wc.insertText('不能替换标题')
    await js(() => {
      const el = document.querySelector('.board')
      el.focus()
      for (const key of ['a', 'd', 'z', 'ArrowDown', 'Delete']) el.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: key.length === 1, bubbles: true }))
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', '不能新增文字')
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }))
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File(['合成'], '图片.png', { type: 'image/png' }))
      el.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }))
      document.querySelector('[aria-label=放大]').click()
    })
    await wait(650)
    const edited = await fields()
    await js(() => {
      const back = document.querySelector('.entry [title*=失联]')
      if (back) back.click()
      else document.querySelector('.sidebar .skills-entry:nth-of-type(2)').click()
    })
    await see(() => !document.querySelector('.board'))
    await click(canvas)
    await see(() => !!document.querySelector('main [role=alert]'))
    const restored = await fields()
    assert.deepEqual(start, expected)
    assert.deepEqual(edited, expected)
    assert.deepEqual(restored, expected)
    assert.match(await js(() => document.querySelector('main [role=alert]').textContent), /只读.*复制/)
    assert.match(await js(() => document.querySelector('main [role=status]').textContent), dirty ? /保存待核实/ : /已保存/)
    assert.equal(await js(() => {
      const el = document.querySelector('[data-card=a] textarea')
      el.select()
      return el.value.slice(el.selectionStart, el.selectionEnd)
    }), expected[1][0])
    await choose()
    await see(() => !!document.querySelector('.cv-panel textarea[readonly]'))
    assert.equal(await js(() => document.querySelector('.cv-panel textarea').value), '第二段')
    await click('.cv-panel nav button:nth-child(2)')
    await see(() => !!document.querySelector('.cv-panel details'))
    assert.equal(await js(() => document.querySelectorAll('.cv-panel .pane :is(button,select):enabled').length), 0)
    if (dirty) assert.match(await js(() => document.querySelector('.cv-panel .pane').innerText), /费用未确认/)
    else {
      for (const target of ['[data-card=b] .mark', '.cv-run .mark', canvas]) {
        assert.match(await js(s => document.querySelector(s).textContent, target), /待核实/)
      }
      assert.equal(await js(() => !!document.querySelector('.cv-bar')), false)
    }
    assert.equal(await js(() => {
      window.confirm = text => { window.prompted = text; return false }
      return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    }), dirty)
    await wait(300)
    if (dirty) {
      assert.match(await js(() => window.prompted), /放弃未保存的修改/)
      assert.deepEqual(await fields(), expected)
    }
    assert.deepEqual(after, [])
    assert.equal(before.filter(k => k === 'save').length, dirty ? 1 : 0)
    assert.equal(before.some(k => k === 'run' || k === 'grant'), false)
    console.log(theme, dirty ? '暂扣保存、拖动中失联、取消关窗保留文字' : '数据库故障可停止，失联后标为待核实', '切页保留只读画布，失联后画布请求为零')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) for (const dirty of [true, false]) await check(theme, dirty)
}).finally(() => fs.rmSync(root, { recursive: true, force: true })).then(() => app.exit(0), err => {
  console.error(err)
  app.exit(1)
})
