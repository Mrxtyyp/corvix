// 隔离调度器在首轮请求挂起时断开。用户核实后，未知重试必须单独确认。
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const root = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-retry-'))
for (const k of ['userData', 'sessionData', 'crashDumps']) app.setPath(k, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})

async function check() {
  const { openChat, idle } = await import('./helpers/chat.mjs')
  const { until } = await import('./helpers/harness.mjs')
  const clean = []
  let win
  try {
    const { w, h, seen } = await openChat({ after: f => clean.push(f) }, (_, n) =>
      n === 1 ? new Promise(() => {}) : { content: '原轮已完成' }, { env: { ELECTRON_RUN_AS_NODE: '1', CORVIX_CLAUDE_PATH: '/dev/null' } })
    await w.command('chat-send', { text: '请核对订单导出的列顺序' })
    await until(() => seen.length === 1)
    await w.command('chat-send', { text: '补充核对空备注' })
    const pid = w.task().op.pid
    await w.close()
    await until(() => {
      try { process.kill(pid, 0); return false } catch (e) { return e.code === 'ESRCH' }
    })
    const live = h.launch()
    await live.ready()
    await live.command('select', { task: w.task().id, history: 0 })
    if (live.task().op) await live.command('verify')
    await idle(live)
    assert.ok(live.data.chat.retryUnknown)
    const retry = { retry: true, retryOf: live.data.chat.retryUnknown, model: live.data.chatTarget.model, bind: live.data.chatTarget.bind, confirm: true }
    for (const change of [{ confirm: false }, { retryOf: 'old' }, { model: 'old' }])
      await live.command('chat-send', { ...retry, ...change }, /重新确认重试/)
    const sent = []
    win = new BrowserWindow({ show: false, width: 1280, height: 810, useContentSize: true, titleBarStyle: 'hiddenInset',
      webPreferences: { preload: path.join(root, 'runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    const wc = win.webContents
    const post = msg => { if (!win.isDestroyed()) wc.send('projection', msg) }
    ipcMain.on('command', (event, req) => {
      if (event.sender !== wc) return
      if (req.type === 'read') return post({ data: live.data })
      if (req.type === 'chat-send') sent.push(req)
      if (['chat-send', 'next-turn', 'settings', 'select', 'skills'].includes(req.type)) live.child.send(req)
    })
    live.child.on('message', post)
    await win.loadFile(path.join(root, 'dist/index.html'))
    const js = fn => wc.executeJavaScript('(' + fn + ')()', true)
    const click = text => wc.executeJavaScript('Array.from(document.querySelectorAll("button")).find(b=>b.innerText.trim()===' + JSON.stringify(text) + ').click()', true)
    const frame = () => js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
    for (let i = 0; i < 120 && !await js(() => !!document.querySelector('.next-returned')); i++) await frame()
    await frame()
    await click('重试这一轮')
    await frame()
    const detail = await js(() => document.querySelector('dialog[open]').innerText)
    assert.match(detail, /可能再次计费/)
    assert.match(detail, /chat-m/)
    assert.match(detail, /本次不会发送/)
    await click('取消')
    await frame()
    assert.equal(sent.length, 0)
    assert.equal(seen.length, 1)
    await click('重试这一轮')
    await frame()
    await js(() => {
      const btn = document.querySelector('dialog[open] button.primary')
      btn.click()
      btn.click()
    })
    await until(() => seen.length === 2)
    await idle(live)
    await frame()
    assert.equal(sent.length, 1)
    assert.doesNotMatch(JSON.stringify(seen[1]), /补充核对空备注/)
    assert.equal(live.task().chat.unsent.text, '补充核对空备注')
    assert.equal(await js(() => document.querySelector('.composer textarea').value), '补充核对空备注')
    console.log('中断后取消未发送，重复确认只重试一次，补充文字仍可处理')
  } finally {
    win?.destroy()
    for (const close of clean) await close()
  }
}
app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  await check()
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }))
