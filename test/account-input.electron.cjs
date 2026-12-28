// 完全离线。账号调用在 IPC 边界截住，只检查合成值，不记录或打印字段内容。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-account-input-'))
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
  const login = '测'.repeat(252) + '𠮷'
  const secret = '合成'.repeat(126) + '组件' + '😀'
  const requests = []
  let release
  ipcMain.handle('account', (event, op, input) => {
    assert.equal(event.sender, wc)
    if (op === 'status' || op === 'providers') return {}
    requests.push({ op, matchesBoundary: input?.login === login && input?.password === secret })
    return new Promise(done => { release = () => done({ error: '模拟拒绝' }) })
  })
  const commands = []
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') wc.send('projection', { data: {
      serial: 1, epoch: 1, tasks: [], settings: { theme, profiles: [] },
    } })
    else if (!['canvas', 'skills'].includes(req.type)) commands.push(req.type)
  }
  ipcMain.on('command', command)
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  async function until(check) {
    for (let i = 0; i < 160; i++) {
      if (await check()) return
      await wait(25)
    }
    assert.fail('等待界面状态超时')
  }
  async function open() {
    await until(() => run(t => document.documentElement.dataset.theme === 'light' && !!document.querySelector('.account-entry'), theme))
    if (small) {
      await run(() => { if (!document.querySelector('.sidebar.opened')) document.querySelector('.mobile').click() })
      await until(() => run(() => !!document.querySelector('.sidebar.opened')))
    }
    await run(() => document.querySelector('.account-entry').click())
    await until(() => run(() => !!document.querySelector('.account-login button:enabled')))
  }
  const fill = async (key, value) => {
    assert.ok(await run(k => {
      const input = document.querySelector('.account-login').elements.namedItem(k)
      input.focus()
      input.select()
      return document.activeElement === input
    }, key), '输入框必须已获得焦点')
    await wc.insertText(value)
    await frame()
  }
  const state = () => run(marker => {
    const form = document.querySelector('.account-login')
    const password = form.elements.namedItem('password')
    return {
      lengths: [form.elements.namedItem('login').value.length, password.value.length],
      blocked: form.querySelector('button').disabled,
      masked: password.type === 'password' && !document.body.innerText.includes(marker) && !form.outerHTML.includes(marker),
      invalid: [...form.querySelectorAll('[aria-invalid=true]')].map(f => [f.name,
        document.getElementById(f.getAttribute('aria-describedby'))?.textContent]),
      overflow: form.scrollWidth - form.clientWidth,
    }
  }, '合成合成')
  const submit = async () => {
    await run(() => document.querySelector('.account-login').requestSubmit())
    await frame()
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    wc.on('will-navigate', e => { e.preventDefault(); commands.push('navigation') })
    await open()
    await fill('login', login + '甲')
    await fill('password', secret + '乙')
    await submit()
    assert.deepEqual(requests, [], '超长字段不能截短后发送')
    const over = await state()
    assert.deepEqual(over.lengths, [255, 257])
    assert.ok(over.blocked && over.masked && over.overflow <= 1)
    assert.deepEqual(over.invalid.map(([key]) => key), ['login', 'password'])
    assert.ok(over.invalid[0][1].includes('254') && over.invalid[1][1].includes('256'))
    await fill('login', login)
    await submit()
    assert.deepEqual(requests, [], '只修正登录名时仍然不能提交')
    assert.deepEqual((await state()).invalid.map(([key]) => key), ['password'])
    await fill('password', secret)
    assert.ok(!(await state()).blocked)
    await fill('login', login + '甲')
    await submit()
    assert.deepEqual(requests, [], '仅登录名过长也不能提交')
    await fill('login', login)
    // 自动填充不一定派发 input，提交时再核实当前字段。
    await run(() => { document.querySelector('.account-login [name=password]').value += '甲' })
    await submit()
    assert.deepEqual(requests, [])
    assert.ok((await state()).blocked)
    await run(value => {
      const field = document.querySelector('.account-login [name=password]')
      field.value = value
      // 隐藏窗口没有系统焦点，模拟自动填充修正后离开输入框。
      field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    }, secret)
    await frame()
    assert.ok(!(await state()).blocked, '自动填充修正后离开输入框应恢复登录')
    await run(() => document.querySelector('.account-login button').click())
    await until(() => !!release)
    await frame()
    assert.deepEqual(requests, [{ op: 'login', matchesBoundary: true }])
    const pending = await state()
    assert.deepEqual(pending.lengths, [254, 0])
    assert.ok(pending.blocked && pending.masked)
    await submit()
    assert.equal(requests.length, 1)
    release()
    await until(() => run(() => document.querySelector('.account-box')?.innerText.includes('模拟拒绝')))
    await fill('password', secret + '丙')
    await run(() => document.querySelector('dialog [aria-label=关闭]').click())
    await frame()
    await open()
    const again = await state()
    assert.deepEqual(again.lengths, [0, 0])
    assert.deepEqual(again.invalid, [])
    assert.ok(again.masked)
    assert.deepEqual(commands, [])
    assert.equal(requests.length, 1)
    console.log(theme, '超限不提交、边界完整、拒绝与重开清空检查通过')
  } finally {
    ipcMain.removeHandler('account')
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  offline()
  for (const theme of ['blade', 'ink']) await check(theme)
}).then(() => app.exit(0), err => { console.error(err); app.exit(1) })
