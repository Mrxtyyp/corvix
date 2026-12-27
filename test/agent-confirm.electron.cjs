// 构建后运行 node_modules/.bin/electron test/agent-confirm.electron.cjs。
// 只在真实窗口里回放虚构岗位和延迟回执，所有请求均在窗口边界截住。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-confirm-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const executor = { kind: 'cli', tool: 'codex', cliId: 'codex' }
const [a, b] = ['甲', '乙'].map((name, i) => ({
  id: 'role-' + i, name, rev: 3, icon: 'bot', prompt: '检查示例', executor,
  enabled: true, skills: [], directory: '/demo/' + i, access: 'read',
}))
async function check(theme, stage) {
  const small = theme === 'ink'
  const win = new BrowserWindow({ show: false, width: small ? 720 : 1280, height: small ? 520 : 800, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  const requests = []
  let serial = 0
  const project = (agents = [a, b], extra = {}) => wc.send('projection', {
    ...extra, data: { serial: ++serial, epoch: 1, tasks: [], agents, settings: { theme, executor, profiles: [] } },
  })
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') project()
    if (req.type === 'agent-start' || req.type === 'agent-profile') requests.push(req)
  }
  ipcMain.on('command', command)
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  const until = async fn => {
    for (let i = 0; i < 160; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('等待超时 ' + fn)
  }
  const click = async selector => {
    await until(() => run(s => !!document.querySelector(s + ':enabled'), selector))
    await run(s => document.querySelector(s).click(), selector)
    await frame()
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) await click('.mobile')
    await click('.sidebar .skills-entry:nth-of-type(2)')
    const disable = stage.startsWith('disable')
    if (disable) await click('.ac-actions button:last-child')
    else {
      await click('.ac-heading .primary')
      await until(() => requests.length === 1)
      assert.equal(requests[0].agentId, a.id)
      assert.equal(requests[0].withoutChanges, false)
      if (stage === 'switch') await click('.ac-person:last-child')
      if (stage === 'filter') {
        await run(() => document.querySelector('.ac-list input').focus())
        await wc.insertText('乙')
        await until(() => run(() => document.querySelector('.ac-heading h2')?.textContent === '乙'))
      }
      project([a, b], { id: requests[0].id, error: '源仓库有 1 处未提交改动' })
    }
    const dialog = () => run(() => !!document.querySelector('dialog[open]'))
    if (!['switch', 'filter'].includes(stage)) await until(dialog)
    if (stage === 'update' || stage === 'disable-update') project([{ ...a, rev: a.rev + 1 }, b])
    if (stage === 'remove' || stage === 'disable-remove') project([b])
    if (stage === 'disconnect') wc.send('projection', { lost: true })
    if (stage === 'refresh' || stage === 'disable-refresh') project()
    await frame()
    const before = requests.length
    const label = await run(() => {
      const d = document.querySelector('dialog[open]')
      if (!d) return ''
      d.querySelector('.primary')?.click()
      return d.ariaLabel + d.textContent
    })
    await frame()
    const expected = stage.endsWith('refresh')
    const actual = requests.slice(before).map(r => [r.agentId, r.agentRev, r.action ?? r.withoutChanges])
    assert.deepEqual(actual, expected ? [[a.id, a.rev, disable ? 'toggle' : true]] : [], '确认只能作用于原岗位及原版本')
    if (expected) assert.ok(label.includes(a.name), '确认应写明岗位名')
    else {
      assert.equal(label, '', '原确认已经失效')
      project()
      await frame()
      assert.equal(await dialog(), false, '原岗位重新出现也不能复用旧确认')
    }
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}
app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  const failures = []
  for (const theme of ['blade', 'ink']) {
    for (const stage of ['switch', 'filter', 'update', 'remove', 'disconnect', 'refresh', 'disable-update', 'disable-remove', 'disable-refresh']) {
      try {
        await check(theme, stage)
        console.log(theme, stage, '通过')
      } catch (error) {
        console.error(theme, stage, error)
        failures.push(error)
      }
    }
  }
  assert.equal(failures.length, 0)
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
