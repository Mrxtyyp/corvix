// 只接收渲染层的确认命令。窗口离线，不转交调度器，不访问模型或钥匙串。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-remote-check-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

async function verify(theme) {
  const small = theme === 'ink'
  const win = new BrowserWindow({
    width: small ? 720 : 1180, height: small ? 520 : 800, useContentSize: true, show: false,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: false },
  })
  const wc = win.webContents
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  async function click(selector) {
    await until(() => run(s => !!document.querySelector(s + ':enabled'), selector))
    await run(s => document.querySelector(s).click(), selector)
  }
  async function until(fn) {
    for (let i = 0; i < 160; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('等待超时 ' + fn)
  }
  const old = { ok: true, at: 1, stage: '通过', message: '替身' }
  const service = { id: 'one', checkBind: 'binding', name: '演示服务', host: 'one.invalid', baseUrl: 'https://one.invalid/tenant-one/v1',
    keySet: true, model: 'alpha', extra: [{ model: 'beta', check: old }] }
  const other = { ...service, id: 'two', baseUrl: 'https://one.invalid/tenant-two/v1' }
  const checking = { ok: false, at: 2, stage: '检测中', message: '模拟检测' }
  const cases = [
    ['主机', [{ ...service, host: 'two.invalid', baseUrl: 'https://two.invalid/v1' }]],
    ['同主机路径', [{ ...service, baseUrl: other.baseUrl }]],
    ['服务移除', []],
    ['服务改名', [{ ...service, name: '其他用途' }]],
    ['删除后同名', [other]],
    ['移除附加模型', [{ ...service, extra: [] }]],
    ['换凭据', [{ ...service, checkBind: 'changed' }]],
    ['解除绑定', [{ ...service, keySet: false }]],
    ['目标检测中', [{ ...service, extra: [{ model: 'beta', check: checking }] }]],
    ['目标检测已更新', [{ ...service, extra: [{ model: 'beta', check: { ...old, at: 2 } }] }]],
    ['原检测已清除', [{ ...service, extra: [{ model: 'beta' }] }]],
    ['地址先改再恢复', [{ ...service, baseUrl: other.baseUrl }]],
    ['无关刷新', [other, { ...service, check: checking }], true],
    ['更改默认顺序', [{ ...service, model: 'beta', check: old, extra: [{ model: 'alpha' }] }], true],
  ]
  let serial = 0
  const refresh = profiles => wc.send('projection', { data: { serial: ++serial, epoch: 1, tasks: [], settings: { theme, profiles } } })
  const sent = []
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') refresh([service])
    if (req.type === 'settings') sent.push([req.action, req.profile, req.model, req.confirm, req.checkBind, req.checkedAt])
  }
  const dialog = 'dialog[aria-label="远程检测"]'
  const failures = []
  try {
    ipcMain.on('command', command)
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) { await click('.mobile'); await frame() }
    await click('.sidebar .foot > button')
    await until(() => run(() => !!document.querySelector('.service-list')))
    for (const [label, profiles, accepted = false] of cases) {
      refresh([service, other])
      await frame()
      await click('.service-list article:first-of-type .models li:last-child button')
      await until(() => run(s => !!document.querySelector(s + '[open]'), dialog))
      const shown = await run(s => document.querySelector(s).innerText, dialog)
      assert.ok(shown.includes(service.name) && shown.includes(service.baseUrl) && shown.includes('beta'))
      assert.match(shown, /最多三条固定样例.*可能产生少量费用/)
      assert.ok(!shown.includes(other.baseUrl))
      const before = sent.length
      refresh(profiles)
      await frame()
      if (label === '地址先改再恢复') {
        refresh([service])
        await frame()
      }
      const panel = await run(s => {
        const d = document.querySelector(s)
        const confirm = d?.querySelector('.actions .primary:enabled')
        const warning = !!d?.querySelector('[role=alert]')
        const overflow = d && d.scrollWidth - d.clientWidth
        if (confirm) { confirm.click(); confirm.click() }
        else d?.querySelector('[aria-label=关闭]').click()
        return { allowed: !!confirm, warning, overflow }
      }, dialog)
      await frame()
      const requests = sent.slice(before)
      if (panel.allowed !== accepted || panel.warning === accepted || panel.overflow > 1 ||
          requests.length !== Number(accepted)) failures.push([theme, label, panel, requests.length])
      if (accepted) assert.deepEqual(requests, [['check-profile', 'one', 'beta', true, 'binding', 1]])
      assert.equal(await run(s => !!document.querySelector(s + '[open]'), dialog), false)
      console.log(theme, label, '确认可用', panel.allowed, '检测命令', requests.length)
    }
    refresh([{ ...service, model: 'alpha', extra: [], baseUrl: 'https://one.invalid/' + 'a'.repeat(460) }])
    await frame()
    const before = sent.length
    await click('.service-list article .models button')
    await frame()
    const state = await run(s => {
      const d = document.querySelector(s)
      return { visible: d.textContent.includes('alpha'), overflow: d.scrollWidth - d.clientWidth }
    }, dialog)
    assert.ok(state.visible && state.overflow <= 1)
    await click(dialog + ' .actions button:first-child')
    await frame()
    assert.equal(sent.length, before)
    console.log(theme, '长路径默认模型取消，检测命令 0')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
  return failures
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  assert.deepEqual([...await verify('blade'), ...await verify('ink')], [])
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
