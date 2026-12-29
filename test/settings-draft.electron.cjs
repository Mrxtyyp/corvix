// 在临时 Electron 窗口模拟设置回执和失联，只记录请求编号和类型，不转交调度器。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-settings-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

async function check(theme, stage) {
  const small = theme === 'ink'
  const win = new BrowserWindow({
    width: small ? 720 : 1200, height: small ? 520 : 800, useContentSize: true, show: false,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const wc = win.webContents
  const executor = { kind: 'cli', tool: 'codex', cliId: 'codex' }
  const service = { id: 'one', name: '演示服务', host: 'example.invalid', baseUrl: 'https://example.invalid/v1', model: 'demo', keySet: true }
  if (stage === 'legacy') Object.assign(service, { legacyOfficial: true, keySet: false })
  const data = { serial: 1, epoch: 1, tasks: [], settings: { theme, profiles: [service], executor, clis: {} } }
  const send = msg => wc.send('projection', msg)
  const requests = []
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return send({ data })
    if (req.type === 'settings' || (req.type === 'canvas' && /catalog/.test(req.kind))) {
      requests.push({ id: req.id, action: req.action || req.kind })
    }
  }
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  async function until(fn) {
    for (let i = 0; i < 180; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('等待超时 ' + fn)
  }
  async function click(selector) {
    await until(() => run(s => !!document.querySelector(s + ':enabled'), selector))
    await run(s => document.querySelector(s).click(), selector)
    await frame()
  }
  async function paste(selector, value) {
    await run(s => { const f = document.querySelector(s); f.focus(); f.select() }, selector)
    await wc.insertText(value)
    await frame()
  }
  async function input(selector, value) {
    await paste(selector, value)
    await until(() => run((s, v) => document.querySelector(s)?.value === v, selector, value))
  }
  const submit = '.service-editor .actions .primary'
  const cli = stage === 'cli' || stage === 'long-path' || stage === 'pick-cli'
  let picked
  if (stage === 'pick-cli') ipcMain.handle('pick-cli', () => new Promise(resolve => { picked = resolve }))
  const fields = {
    'long-path': ['.cli-entry input', '/tmp/'.padEnd(1024, 'a')],
    'long-base': ['.service-endpoint label:last-child input', 'https://example.invalid/'.padEnd(500, 'a')],
    'long-name': ['.service-endpoint input', '示'.repeat(60)],
    'long-key': ['input[type=password]', 'x'.repeat(512)],
    'long-image': ['.service-media label:first-child input', 'i'.repeat(200)],
    'long-video': ['.service-media label:last-child input', 'v'.repeat(200)],
  }
  const checkOnly = stage === 'check' || stage === 'roles'
  const adding = stage === 'new' || stage === 'duplicate'
  const pending = adding || ['pending', 'stale', 'reject', 'success', 'unbound', 'wrong'].includes(stage)
  const changed = { ...service, name: '改名草稿', model: '模型甲', extra: [{ model: '模型乙' }] }
  if (adding) data.settings.profiles = [changed]
  try {
    ipcMain.on('command', command)
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) await click('.mobile')
    await click('.sidebar .foot > button')
    if (cli) {
      await click('.service-tabs button:nth-child(2)')
      await click('.cli-entry .cli-summary')
      if (stage === 'pick-cli') {
        await click('.cli-path button')
        await until(() => !!picked)
        await input('.cli-entry textarea', '保留模型')
        picked('/tmp/测试程序')
        await until(() => run(() => document.querySelector('.cli-entry input').value === '/tmp/测试程序'))
        assert.equal(await run(() => document.querySelector('.cli-entry textarea').value), '保留模型')
        await click('.cli-entry .actions button')
        assert.equal(await run(() => document.querySelector('.cli-entry textarea').value), '')
        picked = null
        await click('.cli-path button')
        await until(() => !!picked)
        send({ data: { ...data, serial: 2, settings: { ...data.settings, cliBusy: { codex: '开发任务' } } } })
        await until(() => run(() => document.querySelector('.cli-path button').disabled))
        picked('/tmp/迟到路径')
        await frame()
        assert.equal(await run(() => document.querySelector('.cli-entry input').value), '')
        assert.equal(requests.length, 0)
        return
      }
      await input('.cli-entry input', '/tmp/演示工具')
      await input('.cli-entry textarea', '演示甲\n演示乙')
    } else if (stage === 'roles') {
      await click('.service-tabs [data-section=roles]')
      await click('.model-choice')
    } else if (checkOnly) {
      await click('.service-list .models button')
    } else {
      await click(adding ? '.service-list h3 button' : '.service-list article .actions button')
      if (stage === 'legacy') {
        const paused = () => run(() => !!document.querySelector('input[type=password]:disabled') &&
          !document.querySelector('input[type=password]').value &&
          document.querySelectorAll('.service-heading button:disabled').length === 2 &&
          !!document.querySelector('.service-editor .actions .primary:disabled'))
        assert.ok(await paused())
        await input('.service-endpoint label:last-child input', 'https://new.example.invalid/v1')
        await input('input[type=password]', 'synthetic-test-value')
        await input('.service-endpoint label:last-child input', service.baseUrl)
        assert.ok(await paused())
        assert.equal(requests.length, 0)
        return
      }
      if (adding) await input('.service-endpoint label:last-child input', service.baseUrl)
      await input('.service-endpoint input', '改名草稿')
      await input('.service-chat textarea', '模型甲\n模型乙')
      await input('input[type=password]', 'synthetic-test-value')
      if (stage === 'long-lost') await input('input[type=password]', 'x'.repeat(513))
      if (stage === 'long-host') {
        await input('.service-endpoint label:last-child input', 'https://' + 'a'.repeat(61) + '.invalid/v1')
        await input('.service-endpoint input', ' ')
        assert.ok(await run(s => !!document.querySelector(s + ':disabled') &&
          document.querySelector('.service-endpoint input').getAttribute('aria-invalid') === 'true', submit))
        await input('.service-endpoint input', '短名称')
        await click(submit)
        await until(() => requests.length === 1)
        assert.deepEqual(requests.map(r => r.action), ['save-profile'])
        return
      }
      if (stage === 'catalog') await click('.service-editor .service-read-chat')
      if (pending) {
        await click(submit)
        await until(() => requests.length > 0)
        assert.deepEqual(requests.map(r => r.action), ['save-profile'])
        assert.ok(await run(() => !document.querySelector('input[type=password]').value))
        send({ data: { ...data, serial: 3 } })
        await frame()
        assert.ok(await run(s => !!document.querySelector(s + ':disabled'), submit))
        const id = requests[0].id
        if (stage === 'reject') {
          send({ id, error: '合成拒绝', data: { ...data, serial: 4 } })
          await until(() => run(s => !!document.querySelector(s + ':enabled'), submit))
          assert.ok(await run(() => document.querySelector('.service-chat textarea').value === '模型甲\n模型乙' &&
            !document.querySelector('.service-chat textarea').readOnly && document.querySelector('dialog').textContent.includes('合成拒绝')))
          return
        }
        if (stage === 'success' || stage === 'new') {
          const profiles = adding ? [changed, { ...changed, id: 'two' }] : [changed]
          send({ id, data: { ...data, serial: 4, settings: { ...data.settings, profiles } } })
          await until(() => run(n => document.querySelector('.service-saved') && document.querySelectorAll('.service-list article').length === n &&
            document.querySelector('.service-list article strong')?.textContent.startsWith('改名草稿'), profiles.length))
          return
        }
      }
    }
    if (fields[stage]) {
      const [field, valid] = fields[stage]
      const full = valid + (stage === 'long-key' ? 'y' : '/other')
      const save = cli ? '.cli-entry .primary' : submit
      await paste(field, full)
      const checkCatalog = stage === 'long-base' || stage === 'long-key'
      const result = await run((s, v, b, catalog, limit) => {
        const f = document.querySelector(s)
        const d = f.closest('dialog')
        const button = document.querySelector(b)
        const buttons = [...d.querySelectorAll('.service-heading button')]
        const blocked = !catalog || (buttons.length === 2 && buttons.every(el => el.disabled))
        const ok = f.value === v && f.getAttribute('aria-invalid') === 'true' &&
          d.innerText.includes(String(limit)) && !d.innerText.includes(v.slice(0, 40))
        button.click()
        return { ok, blocked, disabled: button.disabled }
      }, field, full, save, checkCatalog, valid.length)
      await frame()
      assert.deepEqual(requests.map(r => r.action), [], stage + ' 不应保存被截短的内容')
      assert.deepEqual(result, { ok: true, blocked: true, disabled: true })
      await input(field, valid)
      if (checkCatalog) {
        await click('.service-editor .service-read-chat')
        assert.equal(await run(() => document.querySelectorAll('dialog[open]').length), 2)
        await click('dialog[open] dialog[open] .actions button')
      }
      await click(save)
      await until(() => requests.length === 1)
      assert.deepEqual(requests.map(r => r.action), [cli ? 'save-cli' : 'save-profile'])
      return
    }
    if (stage === 'catalog' || checkOnly) assert.equal(await run(() => document.querySelectorAll('dialog[open]').length), 2)
    if (stage === 'stale') send({ id: requests[0].id, data: { ...data, serial: 2 } })
    else if (['duplicate', 'unbound', 'wrong'].includes(stage)) {
      const profile = stage === 'unbound' ? { ...changed, keySet: false } : stage === 'wrong' ? { ...changed, id: 'two' } : changed
      send({ id: requests[0].id, data: { ...data, serial: 4, settings: { ...data.settings, profiles: [profile] } } })
    } else send({ lost: true })
    await frame()
    if (pending) {
      send({ id: requests[0].id, data: { ...data, serial: 5 } })
      await frame()
    }
    const state = await run(() => {
      const d = document.querySelector('dialog[open]')
      if (!d) return null
      const fields = [...d.querySelectorAll('input:not([type=password]),textarea')]
      const copy = fields.every(f => {
        f.focus()
        f.select()
        return document.activeElement === f && f.readOnly && f.selectionEnd === f.value.length
      })
      return { copy, fields: fields.map(f => f.value), secret: !!d.querySelector('input[type=password]')?.value,
        dialogs: document.querySelectorAll('dialog[open]').length, text: d.innerText, overflow: d.scrollWidth - d.clientWidth }
    })
    assert.ok(state, '失联不应直接关闭设置')
    assert.equal(state.dialogs, 1)
    assert.equal(state.secret, false)
    assert.doesNotMatch(state.text, /服务已保存|正在保存|synthetic-test-value/)
    assert.ok(!state.text.includes('x'.repeat(40)))
    assert.match(state.text, /核实/)
    assert.ok(state.overflow <= 1)
    if (!checkOnly) {
      assert.ok(state.copy)
      assert.ok(state.fields.includes(cli ? '/tmp/演示工具' : '改名草稿'))
      assert.ok(state.fields.includes(cli ? '演示甲\n演示乙' : '模型甲\n模型乙'))
    }
    await run(() => {
      for (const b of document.querySelectorAll('dialog button:enabled')) {
        if (b.ariaLabel !== '关闭' && !/关闭|取消|完成/.test(b.textContent)) b.click()
      }
    })
    await frame()
    assert.deepEqual(requests.map(r => r.action), pending ? ['save-profile'] : [])
    await click('dialog [aria-label=关闭]')
    await until(() => run(() => !document.querySelector('dialog[open]')))
  } finally {
    if (stage === 'pick-cli') ipcMain.removeHandler('pick-cli')
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  const failed = []
  for (const theme of ['blade', 'ink']) for (const stage of [
    'legacy', 'edit', 'catalog', 'check', 'roles', 'cli', 'pick-cli', 'pending', 'stale', 'duplicate', 'wrong', 'unbound', 'reject', 'success', 'new',
    'long-path', 'long-base', 'long-name', 'long-key', 'long-image', 'long-video', 'long-lost', 'long-host',
  ]) {
    try {
      await check(theme, stage)
      console.log(theme, stage, '通过')
    } catch (error) {
      console.error(theme, stage, error.message)
      failed.push([theme, stage])
    }
  }
  assert.deepEqual(failed, [])
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
