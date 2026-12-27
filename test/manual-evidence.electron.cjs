// 仅转交临时仓库当前任务的人工核实记录，其他命令留在测试主进程。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-manual-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, temp)
app.setAppLogsPath(temp)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }))

async function check(theme, stage) {
  const { harness, makeRepo, newTask } = await import('./helpers/harness.mjs')
  const cleanup = []
  const t = { after: fn => cleanup.unshift(fn) }
  const repo = makeRepo(t)
  const h = harness(t, { env: { ELECTRON_RUN_AS_NODE: '1', CORVIX_USER_PATH: '/usr/bin:/bin', CORVIX_CLAUDE_PATH: '/dev/null' } })
  const w = h.launch()
  const small = theme === 'ink'
  const win = new BrowserWindow({
    width: small ? 720 : 1200, height: small ? 520 : 800, useContentSize: true, show: false,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const wc = win.webContents
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  async function until(fn, label = '') {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('等待超时 ' + (label || fn))
  }
  async function click(selector) {
    await until(() => run(s => !!document.querySelector(s + ':enabled'), selector), selector)
    await run(s => document.querySelector(s).click(), selector)
    await frame()
  }
  const input = async (selector, value) => {
    await run(s => { const f = document.querySelector(s); f.focus(); f.select() }, selector)
    await wc.insertText(value)
    await until(() => run((s, v) => document.querySelector(s)?.value === v, selector, value))
  }
  const paste = stage.startsWith('paste-')
  const source = paste ? '临时记录'.padEnd(118, '甲') + '🔎' : '本机核对'
  const note = paste ? '核对结果'.padEnd(298, '乙') + '📄' : '新增备注文件内容一致'
  const submit = 'dialog .actions .primary'
  const close = 'dialog [aria-label=关闭]'
  const requests = []
  const post = m => wc.send('projection', m)
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return post({ data: w.data })
    if (!['canvas', 'skills'].includes(req.type)) requests.push(req)
  }
  const fields = () => run(() => {
    const d = document.querySelector('dialog[open]')
    if (!d) return null
    const values = [...d.querySelectorAll('input[type=text],textarea')]
    const copy = values.every(f => {
      f.focus()
      f.select()
      return f.readOnly && document.activeElement === f && f.selectionEnd === f.value.length
    })
    return { values: values.map(f => f.value), copy, submit: !!d.querySelector('.actions .primary:enabled'),
      verdict: !!d.querySelector('input[type=radio]:enabled'), alert: d.querySelector('[role=alert]')?.innerText ?? '',
      overflow: d.scrollWidth - d.clientWidth }
  })
  try {
    await w.ready()
    await w.command('settings', { action: 'set-theme', theme })
    await newTask(w, repo)
    if (['missing', 'repeat', 'accept'].includes(stage)) {
      await w.command('manual', { item: 'C1', reference: source, note, verdict: 'pass' })
    }
    if (stage === 'accept') await w.command('manual', { item: 'C2', reference: source, note, verdict: 'pass' })
    const task = w.task()
    const version = task.versions.length
    w.child.on('message', post)
    ipcMain.on('command', command)
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) await click('[aria-label=展开右栏]')
    // 首次选中任务时应用会回到概况。等这次渲染完成，再核对实际打开的页签。
    await until(() => run(() => !!document.querySelector('.panel nav button')))
    await frame()
    await until(() => run(() => {
      const b = [...document.querySelectorAll('.panel nav button')].find(b => b.textContent.includes('验收'))
      if (b?.getAttribute('aria-current') === 'true') return !!document.querySelector('.pane-body article')
      b?.click()
      return false
    }), '验收页')
    if (stage === 'risk' || stage === 'accept') {
      await click(stage === 'risk' ? '.pane-body > .actions button:nth-child(2)' : '.pane-body > .actions .primary')
      assert.ok(await run(title => document.querySelector('dialog')?.textContent.includes(title),
        stage === 'risk' ? '带风险结束' : '确认本版验收'))
      fs.writeFileSync(path.join(task.repo.workspace, 'revision.txt'), '新版本')
      await w.command('refresh')
      await frame()
      assert.ok(w.task().versions.length > version)
      assert.equal(await fields(), null)
      assert.equal(requests.length, 0)
      return
    }
    await click('.pane-body article .actions button')
    const fail = stage === 'fail'
    await click(fail ? 'dialog fieldset label:last-child input' : 'dialog input[type=radio]')
    await input('dialog input[type=text]', source)
    await input('dialog textarea', note)
    if (paste) {
      const [selector, value] = stage === 'paste-source' ? ['dialog input[type=text]', source] : ['dialog textarea', note]
      const full = value + '，仅核对样例'
      await run(s => { const f = document.querySelector(s); f.focus(); f.select() }, selector)
      await wc.insertText(full)
      await frame()
      await run(s => document.querySelector(s).click(), submit)
      await frame()
      assert.equal(requests.length, 0, selector + ' 不应提交截短的记录')
      const draft = await fields()
      assert.ok(!draft.submit && draft.values.includes(full) && draft.alert.includes(String(value.length)))
      assert.ok(draft.overflow <= 1)
      assert.ok(await run(s => document.querySelector(s).getAttribute('aria-invalid') === 'true', selector))
      await input(selector, value)
    }
    if (stage === 'cancel' || stage === 'switch') {
      if (stage === 'cancel') {
        await run(() => document.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true })))
      } else {
        const other = { ...task, id: 'other', title: '另一任务' }
        post({ data: { ...w.data, serial: w.data.serial + 1, selected: other.id, tasks: [task, other] } })
      }
      await frame()
      assert.equal(await fields(), null)
      assert.equal(requests.length, 0)
      return
    }
    const idle = ['edit', 'refresh', 'conditions', 'history', 'hash'].includes(stage)
    if (!idle) {
      await until(() => run(s => !!document.querySelector(s + ':enabled'), submit), '提交核实')
      await run(s => { const b = document.querySelector(s); b.click(); b.click() }, submit)
      await until(() => requests.length > 0)
      await frame()
      assert.equal(requests.length, 1)
      const req = requests[0]
      assert.deepEqual([req.type, req.task, req.version, req.item, req.reference, req.note, req.verdict],
        ['manual', task.id, version, 'C1', source, note, fail ? 'fail' : 'pass'])
    }
    const req = requests[0]
    if (stage === 'refresh' || stage === 'changed') {
      fs.writeFileSync(path.join(task.repo.workspace, 'revision.txt'), '新版本')
      if (idle) await w.command('refresh')
      else w.child.send(req)
      await until(() => w.task().versions.length > version)
      assert.equal(w.task().evidence.length, 0)
    } else if (paste || ['success', 'fail', 'repeat'].includes(stage)) {
      await w.command('read')
      await frame()
      const waiting = await fields()
      if (waiting) {
        assert.ok(waiting.copy && !waiting.submit && !waiting.verdict)
        await run(() => {
          document.querySelector('dialog [aria-label=关闭]').click()
          document.querySelector('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }))
        })
        await frame()
        assert.ok(await fields())
      }
      w.child.send(req)
      await until(() => w.task().evidence.length === task.evidence.length + 1)
      await until(() => run(() => !document.querySelector('dialog') && !!document.querySelector('.pane .evidence')))
      assert.equal(w.task().evidence.at(-1).note, note)
      assert.equal(w.task().evidence.at(-1).reference, source)
      assert.equal(w.task().evidence.at(-1).passed, !fail)
      assert.equal(requests.length, 1)
      assert.ok(waiting, '成功回执前不能关闭')
      return
    } else if (stage === 'reject') {
      let refusal
      const receive = msg => { if (msg.id === req.id) refusal = msg.error }
      w.child.on('message', receive)
      try {
        w.child.send({ ...req, verdict: 'invalid' })
        await until(() => !!refusal)
        assert.match(refusal, /填写来源/)
      } finally { w.child.off('message', receive) }
      await frame()
      const draft = await fields()
      assert.deepEqual(draft?.values, [source, note], '明确拒绝后应保留输入')
      assert.ok(draft.submit && draft.verdict && !draft.copy)
      assert.match(draft.alert, /填写来源/)
      await input('dialog textarea', note + '。')
      await click(submit)
      await until(() => requests.length === 2)
      assert.notEqual(requests[1].id, req.id)
      assert.equal(requests[1].type, 'manual')
      w.child.send(requests[1])
      await until(() => w.task().evidence.length === 1)
      await until(() => run(() => !document.querySelector('dialog')))
      assert.equal(w.task().evidence[0].note, note + '。')
      return
    } else if (stage === 'history') {
      await w.command('select', { task: task.id, history: version })
      assert.equal(w.data.history, version)
    } else if (stage === 'conditions' || stage === 'hash') {
      const updated = structuredClone(task)
      if (stage === 'conditions') updated.conditions[0].text = '核对另一份文件'
      else updated.versions.at(-1).hash += '1'
      post({ data: { ...w.data, serial: w.data.serial + 1, tasks: [updated] } })
    } else if (stage === 'no-data') {
      post({ id: req.id, error: '未能取得状态' })
    } else if (stage === 'outage') {
      post({ data: { ...w.data, serial: w.data.serial + 1, outage: '数据库不可写' } })
    } else if (['stale', 'missing', 'different', 'ambiguous'].includes(stage)) {
      const data = w.data
      const updated = structuredClone(task)
      if (stage !== 'missing') updated.evidence.push({ version, source: 'manual', item: 'C1',
        reference: source, note, passed: stage !== 'different', at: Date.now() })
      post({ data: { ...data, serial: data.serial + 2 } })
      await frame()
      post({ id: req.id, error: stage === 'ambiguous' ? '写入状态待核实' : undefined,
        data: { ...data, serial: data.serial + (stage === 'stale' ? 1 : 3), tasks: [updated] } })
    } else post({ lost: true })
    await frame()
    const draft = await fields()
    assert.ok(draft, '核实依据必须可以找回')
    assert.deepEqual(draft.values, [source, note])
    assert.ok(draft.copy && !draft.submit && !draft.verdict)
    assert.match(draft.alert, /复制/)
    assert.ok(draft.overflow <= 1)
    assert.ok(await run(text => document.querySelector('dialog').textContent.includes(text), task.conditions[0].text))
    if (stage === 'pending' || stage === 'outage') {
      post({ id: req.id, data: { ...w.data, serial: w.data.serial + 5 } })
      await frame()
      assert.ok((await fields())?.copy)
    }
    await click(close)
    assert.equal(await fields(), null)
    assert.equal(requests.length, idle ? 0 : 1)
    assert.equal(w.task().evidence.length, stage === 'missing' ? 1 : 0)
  } finally {
    ipcMain.off('command', command)
    w.child.off('message', post)
    win.destroy()
    for (const fn of cleanup) await fn()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  const failures = []
  for (const theme of ['blade', 'ink']) for (const stage of [
    'paste-source', 'paste-note', 'changed', 'refresh', 'edit', 'pending', 'outage', 'stale', 'missing', 'reject', 'success', 'risk',
    'fail', 'repeat', 'different', 'ambiguous', 'no-data', 'conditions', 'hash', 'history', 'cancel', 'switch', 'accept',
  ]) {
    try {
      await check(theme, stage)
      console.log(theme, stage, '通过')
    } catch (error) {
      console.error(theme, stage, error.message)
      failures.push([theme, stage])
    }
  }
  assert.deepEqual(failures, [])
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
