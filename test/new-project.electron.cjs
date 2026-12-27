// 构建后运行 node_modules/.bin/electron test/new-project.electron.cjs。
// 只向临时调度器转交样例目录的打开请求和明确放行的创建请求，不打开系统目录选择器。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-create-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

async function check(theme, item, stage) {
  const { harness, makeRepo } = await import('./helpers/harness.mjs')
  const cleanup = []
  const t = { after: f => cleanup.unshift(f) }
  const repo = makeRepo(t)
  const w = harness(t, { env: { ELECTRON_RUN_AS_NODE: '1', CORVIX_USER_PATH: '/usr/bin:/bin', CORVIX_CLAUDE_PATH: '/dev/null' } }).launch()
  const chat = item === 'chat'
  const small = theme === 'ink'
  const win = new BrowserWindow({ show: false, width: small ? 720 : 1280, height: small ? 520 : 800, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  const requests = []
  const send = m => wc.send('projection', m)
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') return send({ data: w.data })
    if (['skills', 'canvas'].includes(req.type)) return
    requests.push(req)
    if (req.type === 'open-repo' && req.path === repo) w.child.send(req)
  }
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  const until = async fn => {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('等待超时 ' + fn)
  }
  const click = async selector => {
    await until(() => run(s => !!document.querySelector(s + ':enabled'), selector))
    await run(s => document.querySelector(s).click(), selector)
  }
  const input = async (selector, value) => {
    await run(s => { const f = document.querySelector(s); f.focus(); f.select() }, selector)
    await wc.insertText(value)
    await until(() => run((s, v) => document.querySelector(s)?.value === v, selector, value))
  }
  const submit = 'dialog .actions .primary'
  const created = () => requests.filter(r => r.type === 'new')
  const draft = () => run(() => [...document.querySelectorAll('dialog input:not([type=checkbox]), dialog textarea')].map(f => f.value))
  try {
    await w.ready()
    await w.command('settings', { action: 'set-theme', theme })
    let existing
    if (stage === 'existing') {
      // 让回执切回已有的另一项，确保仅凭选中项变化不能认定创建成功。
      await w.command('open-repo', { path: repo })
      const fields = { item, path: repo, title: '已有任务', goal: '原目标', conditions: ['原条件'] }
      await w.command('new', fields)
      existing = w.data
      await w.command('new', { ...fields, title: '当前任务' })
      assert.notEqual(w.data.selected, existing.selected)
    }
    w.child.on('message', send)
    ipcMain.on('command', command)
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) await click('.mobile')
    await click(chat ? '.sidebar .entry button:first-child' : '.sidebar .entry button:last-child')
    await until(() => run(() => !!document.querySelector('dialog[open] input')))
    await input('dialog .row input', repo)
    await click('dialog .row input + button')
    if (!chat) {
      await input('dialog .field input', '任务标题')
      await input('dialog textarea', '核对订单')
      await input('dialog .conditions input', '保留表头')
    }
    await until(() => run(s => !!document.querySelector(s + ':enabled'), submit))
    const original = await draft()
    assert.deepEqual(original, chat ? [repo] : [repo, '任务标题', '核对订单', '保留表头'])
    if (stage === 'paste') {
      const values = []
      for (const [selector, name, cap] of [
        ['dialog .field input', '标题', 80],
        ['dialog textarea', '目标', 2000],
        ['dialog .conditions input', 'C1', 300],
      ]) {
        const exact = '甲'.repeat(cap - 2) + '😀'
        const long = exact + '保留末尾'
        await run(s => document.querySelector(s).select(), selector)
        await wc.insertText(long)
        await frame()
        const shown = await run(s => {
          const field = document.querySelector(s)
          const button = document.querySelector('dialog .actions .primary')
          const warning = document.querySelector('dialog [role=alert]')
          field.select()
          button.click()
          return { value: field.value, copied: field.selectionEnd - field.selectionStart, invalid: field.getAttribute('aria-invalid'),
            disabled: button.disabled, warning: warning?.textContent || '', linked: warning?.id === field.getAttribute('aria-describedby'),
            overflow: document.querySelector('dialog').scrollWidth - document.querySelector('dialog').clientWidth }
        }, selector)
        await frame()
        assert.equal(created().length, 0, name + '超限不能按截短后的内容创建任务')
        assert.equal(shown.value.length, long.length)
        assert.ok(shown.value === long && shown.copied === long.length && shown.disabled && shown.linked && shown.overflow <= 1)
        assert.equal(shown.invalid, 'true')
        assert.ok(shown.warning.includes(name) && shown.warning.includes(String(cap)))
        await input(selector, exact)
        await frame()
        assert.ok(await run(() => !!document.querySelector('dialog .actions .primary:enabled') && !document.querySelector('dialog [aria-invalid=true], dialog [role=alert]')))
        values.push(exact)
      }
      await click(submit)
      await until(() => created().length === 1)
      const [req] = created()
      assert.deepEqual([req.title, req.goal, ...req.conditions], values)
      w.child.send(req)
      await until(() => !!w.task() && run(() => !document.querySelector('dialog')))
      assert.deepEqual([w.task().title, w.task().goal, w.task().conditions[0].text], values)
      return
    }
    if (stage === 'long') {
      // 单个字段均不超限，转义后的整条消息超过主进程的长度上限。
      await input('dialog textarea', '\\'.repeat(2000))
      for (let i = 1; i <= 10; i++) {
        if (i > 1) await click('dialog .conditions > button')
        await input('[aria-label="验收条件 C' + i + '"]', '\\'.repeat(300))
      }
      await click(submit)
      await frame()
      assert.equal(created().length, 0, '主进程会忽略过大的请求')
      assert.match(await run(() => document.querySelector('dialog [role=alert]')?.textContent), /太长/)
      assert.equal((await draft())[2].length, 2000)
      await input('dialog textarea', '缩短后重试')
      await click(submit)
      await until(() => created().length === 1)
      assert.ok(JSON.stringify(created()[0]).length <= 8192)
      return
    }
    if (['retry', 'pending', 'stale', 'existing'].includes(stage)) {
      await click(submit)
      await until(() => created().length === 1)
      const req = created()[0]
      assert.equal(req.path, repo)
      assert.equal(req.item, item)
      assert.equal(req.openReq, w.data.opened.req)
      if (stage === 'retry') {
        // 打开之后仓库又变化，调度器会拒绝按干净仓库创建。
        const marker = path.join(repo, 'new.txt')
        fs.writeFileSync(marker, '样例改动', { flag: 'wx' })
        w.child.send(req)
        await until(() => w.data.opened.dirty)
        await frame()
        assert.deepEqual(await draft(), original, '创建被拒后应保留输入')
        await until(() => run(() => document.querySelector('dialog [role=alert]')?.textContent.includes('未提交')))
        fs.unlinkSync(marker)
        await click('dialog .row input + button')
        await until(() => w.data.opened.req !== req.openReq)
        await click(submit)
        await until(() => created().length === 2)
        const retry = created()[1]
        assert.notEqual(retry.id, req.id)
        assert.equal(retry.openReq, w.data.opened.req)
        assert.equal(retry.path, repo)
        w.child.send(retry)
        await until(() => !!w.task() && run(() => !document.querySelector('dialog')))
        assert.equal(w.data.tasks.length, 1)
        assert.equal(w.task().mode === 'chat', chat)
        if (!chat) assert.deepEqual([w.task().title, w.task().goal, w.task().conditions[0].text], original.slice(1))
        return
      }
      await w.command('read')
      await frame()
      assert.deepEqual(await draft(), original, '无关投影不能关掉创建窗口')
      assert.ok(await run(() => {
        const d = document.querySelector('dialog')
        d.querySelector('.primary').click()
        d.dispatchEvent(new Event('cancel', { cancelable: true }))
        return !d.querySelector('button:enabled') && d.querySelector('input').readOnly
      }), '等待回执时不能重复提交、改写或误关')
      await frame()
      assert.equal(created().length, 1)
      if (stage === 'stale' || stage === 'existing') {
        const data = existing
          ? { ...w.data, selected: existing.selected, chat: existing.chat, serial: w.data.serial + 1 }
          : { ...w.data, serial: w.data.serial - 1 }
        send({ id: req.id, data })
        await frame()
        assert.deepEqual(await draft(), original, '没有新增任务时不能关闭创建表单')
        await until(() => run(() => document.querySelector('dialog [role=alert]')?.textContent.includes('核实')))
        assert.ok(await run(s => !!document.querySelector(s + ':disabled'), submit))
        await click('dialog [aria-label=关闭]')
        await until(() => run(() => !document.querySelector('dialog')))
        return
      }
    }
    send(stage === 'outage' ? { data: { ...w.data, serial: w.data.serial + 1, outage: '数据库只读' } } : { lost: true })
    await until(() => run(() => !!document.querySelector('.sidebar .entry button:disabled')))
    await frame()
    const count = requests.length
    const result = await run(() => {
      const d = document.querySelector('dialog')
      const hint = d?.querySelector('[role=alert]')?.textContent || ''
      const fields = [...d.querySelectorAll('input:not([type=checkbox]),textarea')]
      const copy = fields.every(f => { f.select(); return f.readOnly && f.selectionEnd === f.value.length })
      for (const b of d.querySelectorAll('.form button, .actions .primary')) b.click()
      return { hint, copy }
    })
    await frame()
    assert.deepEqual(requests.slice(count).map(r => r.type), [], '故障后不能再打开、检测或创建')
    assert.match(result.hint, /失联|数据库只读/)
    assert.ok(result.copy)
    assert.deepEqual(await draft(), original)
    if (stage === 'pending') {
      assert.match(result.hint, /核实/)
      send({ id: created()[0].id, data: { ...w.data, serial: w.data.serial + 2 } })
      await frame()
      assert.deepEqual(await draft(), original)
    }
    await click('dialog [aria-label=关闭]')
    await until(() => run(() => !document.querySelector('dialog')))
    assert.equal(w.data.tasks.length, 0)
  } finally {
    ipcMain.off('command', command)
    w.child.off('message', send)
    win.destroy()
    for (const f of cleanup) await f()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  const failures = []
  for (const theme of ['blade', 'ink']) for (const item of ['repo', 'chat']) for (const stage of ['paste', 'long', 'lost', 'outage', 'pending', 'stale', 'existing', 'retry']) {
    if (['long', 'paste'].includes(stage) && item === 'chat') continue
    try {
      await check(theme, item, stage)
      console.log(theme, item, stage, '通过')
    } catch (error) {
      console.error(theme, item, stage, error)
      failures.push(error)
    }
  }
  assert.equal(failures.length, 0)
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
