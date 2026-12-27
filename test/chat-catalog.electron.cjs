// 构建后运行 node_modules/.bin/electron test/chat-catalog.electron.cjs。拦截合成目录，未接入任何服务。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-chat-catalog-'))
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

async function check(theme) {
  const small = theme === 'ink'
  const win = new BrowserWindow({
    show: false, width: small ? 720 : 1280, height: small ? 520 : 810, useContentSize: true, webPreferences,
  })
  const wc = win.webContents
  const profile = { id: 'demo', name: '演示', host: 'example.invalid', baseUrl: 'https://example.invalid/v1', model: 'origin', keySet: true }
  const shared = 'x'.repeat(195)
  const ids = [...Array.from({ length: 201 }, (_, i) => 'a' + String(i).padStart(3, '0') + '/fast'),
    'fast', shared + 'A', shared + 'B'].sort()
  let reads = 0
  const edits = []
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') wc.send('projection', { data: {
      serial: 1, epoch: 1, tasks: [], settings: { theme, profiles: [profile] },
    } })
    if (req.kind === 'chat-catalog') {
      assert.equal(req.confirm, true)
      wc.send('projection', { canvas: { id: req.id, kind: req.kind, ids: ++reads === 1 ? ids : ['replacement'] } })
    } else if (req.type === 'settings') edits.push({ action: req.action, models: req.profile?.models })
    else if (!['read', 'skills'].includes(req.type) && req.kind !== 'list') edits.push({ action: req.type })
  }
  ipcMain.on('command', command)
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  async function until(check) {
    for (let i = 0; i < 160; i++) {
      if (await check()) return
      await wait(25)
    }
    assert.fail('等待界面状态超时 ' + check)
  }
  const click = async s => {
    await until(() => run(selector => !!document.querySelector(selector + ':enabled'), s))
    await run(selector => document.querySelector(selector).click(), s)
    await frame()
  }
  const catalog = async () => {
    await click('.service-media + p + .service-heading button')
    assert.equal(reads, 0)
    await click('dialog dialog .actions button.primary')
    await until(() => run(() => !!document.querySelector('.model-catalog input')))
  }
  const filter = async value => {
    await run(() => {
      const el = document.querySelector('.model-catalog input')
      el.focus()
      el.select()
    })
    await wc.insertText(value)
    await frame()
  }
  const page = () => run(() => {
    const box = document.querySelector('.model-catalog')
    const list = [...box.querySelectorAll('button[aria-pressed]')]
    const dialog = box.closest('dialog')
    return {
      shown: list.map(b => b.textContent.slice(2)),
      selected: list.filter(b => b.ariaPressed === 'true').map(b => b.textContent.slice(2)),
      clipped: list.some(b => b.scrollWidth > b.clientWidth + 1 || b.scrollHeight > b.clientHeight + 1),
      extra: dialog.scrollWidth - dialog.clientWidth,
      draft: document.querySelector('.service-chat textarea').value,
      range: box.querySelector('[role=status]')?.textContent,
    }
  })
  const first = '.model-catalog button[aria-pressed]:first-child'
  const next = '.model-catalog nav button:last-child'
  const prev = '.model-catalog nav button:first-of-type'
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) await click('.mobile')
    await click('.sidebar .foot > button')
    await click('.service-list article .actions button')
    await catalog()
    assert.deepEqual((await page()).shown, ids.slice(0, 100))
    await filter('fast')
    const found = await page()
    assert.ok(found.shown.includes('fast'), '输入完整 ID 时，精确匹配的模型不应被一百项上限隐藏')
    assert.equal(found.shown[0], 'fast')
    assert.match(found.range, /1.100.*202/)
    assert.ok(await run(s => document.querySelector(s).disabled, prev))
    await click(first)
    await run(() => { document.querySelector('.model-catalog > div').scrollTop = 1000 })
    await click(next)
    assert.equal(await run(() => document.querySelector('.model-catalog > div').scrollTop), 0)
    await click(first)
    const middle = await page()
    assert.deepEqual(middle.shown, ids.slice(99, 199))
    assert.equal(middle.draft, 'origin\nfast\n' + ids[99])
    await click(prev)
    assert.deepEqual((await page()).selected, ['fast'])
    await click(next)
    await click(next)
    assert.deepEqual((await page()).shown, ids.slice(199, 201))
    assert.ok(await run(s => document.querySelector(s).disabled, next))
    await filter('找不到')
    assert.deepEqual((await page()).shown, [])
    await filter(shared)
    const long = await page()
    assert.deepEqual(long.shown, ids.slice(-2))
    assert.ok(!long.clipped && long.extra <= 1, '相同前缀的长模型要能看到结尾')
    await click('.model-catalog button[aria-pressed]:last-child')
    await filter('  FAST  ')
    assert.equal((await page()).shown[0], 'fast')
    await run(() => {
      const el = document.querySelector('.service-chat textarea')
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
    const extra = Array.from({ length: 16 }, (_, i) => 'custom' + i)
    await wc.insertText('\n' + extra.join('\n'))
    await frame()
    assert.ok(await run(() => [...document.querySelectorAll('.model-catalog button[aria-pressed]')]
      .every(b => b.disabled === (b.ariaPressed === 'false'))))
    await click(first)
    assert.equal((await page()).draft.split('\n').length, 19)
    await click(first)
    await click(next)
    assert.equal(reads, 1)
    await click('.service-media + p + .service-heading button')
    await click('dialog dialog .actions button.primary')
    await until(() => reads === 2)
    await frame()
    assert.deepEqual((await page()).shown, ['replacement'])
    assert.deepEqual(edits, [])
    await click('.service-editor > .actions .primary')
    await until(() => edits.length > 0)
    assert.deepEqual(edits, [{ action: 'save-profile', models: ['origin', ids[99], shared + 'B', ...extra, 'fast'] }])
    assert.equal(reads, 2)
    console.log(theme, '完整 ID、跨页选择、长编号、刷新与保存通过')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  offline()
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) await check(theme)
}).then(() => app.exit(0), err => { console.error(err); app.exit(1) })
