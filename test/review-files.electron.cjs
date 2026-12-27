// 临时仓库的变更只允许预览和取消，禁止批准或向服务发送。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-review-files-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, temp)
app.setAppLogsPath(temp)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }))

async function check(theme) {
  const { harness, makeRepo, newTask, mockReview, git, KEY } = await import('./helpers/harness.mjs')
  const cleanup = []
  const t = { after: fn => cleanup.unshift(fn) }
  const repo = makeRepo(t)
  const mock = await mockReview(t, () => ({ status: 400, text: '{}' }))
  const h = harness(t, { env: {
    ELECTRON_RUN_AS_NODE: '1', CORVIX_USER_PATH: '/usr/bin:/bin', CORVIX_CLAUDE_PATH: '/dev/null',
    CORVIX_REVIEW_BASE_URL: mock.base, CORVIX_REVIEW_MODEL: 'demo', CORVIX_REVIEW_API_KEY: KEY,
  } })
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
  const requests = []
  let simulate = false
  const post = msg => wc.send('projection', msg)
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return post({ data: w.data })
    if (req.type === 'canvas' || req.type === 'skills') return
    requests.push(req)
    if (simulate || req.task !== w.task()?.id) return
    if (req.type === 'reject' || (req.type === 'preview' && req.item === 'review' &&
        req.files.length <= 200 && JSON.stringify(req).length <= 8192)) w.child.send(req)
  }
  const submit = '.pane-body > .actions button.primary'
  const state = () => run(s => {
    const pane = document.querySelector('.pane-body')
    const button = document.querySelector(s)
    const selected = [...pane.querySelectorAll('summary input:checked')].map(b => b.getAttribute('aria-label'))
    return {
      count: new Set(selected).size, checked: selected.length, text: button?.innerText, enabled: !!button && !button.disabled,
      warning: pane.querySelector('[role=alert]')?.innerText ?? '', overflow: pane.scrollWidth - pane.clientWidth,
    }
  }, submit)
  const mark = async name => {
    assert.ok(await run(name => {
      const b = [...document.querySelectorAll('.layer summary input:enabled')].find(b => b.getAttribute('aria-label') === '纳入复核 ' + name)
      b?.click()
      return !!b
    }, name))
    await frame()
  }
  async function blocked(label, count, message) {
    const n = requests.length
    const info = await state()
    assert.equal(info.count, count)
    assert.ok(info.overflow <= 1)
    await run(s => document.querySelector(s).click(), submit)
    await frame()
    assert.equal(requests.length, n, label + '不能发出预览请求')
    assert.equal(info.enabled, false)
    assert.match(info.warning, message)
    assert.equal(w.task().preview, undefined)
    console.log(theme, label, '通过')
  }
  async function preview(files, rows) {
    const n = requests.length
    const info = await state()
    assert.equal(info.warning, '')
    assert.equal(info.count, files.length)
    assert.ok(info.enabled)
    await click(submit)
    await until(() => run(() => !!document.querySelector('dialog[aria-label="确认外发复核"]')), '显示预览')
    assert.equal(requests.length, n + 1)
    assert.equal(requests[n].item, 'review')
    assert.deepEqual(requests[n].files.toSorted(), files.toSorted())
    assert.equal(w.task().preview.files.length, rows)
    assert.ok(await run((count, rows) => {
      const dialog = document.querySelector('dialog[open]')
      return dialog.innerText.includes(count + ' 个文件') && dialog.innerText.includes(rows + ' 份差异')
    }, files.length, rows), '预览应分别统计文件与差异层')
    assert.deepEqual([...new Set(w.task().preview.files.map(f => f.path))].sort(), files.toSorted())
    assert.equal(mock.requests.length, 0)
    await click('dialog [aria-label=关闭]')
    await until(() => run(() => !document.querySelector('dialog')))
    assert.equal(requests.at(-1).type, 'reject')
    assert.equal((await state()).count, files.length)
    assert.equal(mock.requests.length, 0)
  }
  try {
    await newTask(w, repo)
    await w.command('settings', { action: 'set-theme', theme })
    const dir = w.task().repo.workspace
    const short = Array.from({ length: 201 }, (_, n) => 'case-' + n + '.txt')
    const long = Array.from({ length: 80 }, (_, n) => 'path-' + n + '-' + 'x'.repeat(104) + '".txt')
    const stage = files => {
      for (const name of files) fs.writeFileSync(path.join(dir, name), '合成变更\n')
      git(dir, 'add', '--', ...files)
      fs.writeFileSync(path.join(dir, files[0]), '未暂存的第二层\n')
    }
    stage(short)
    fs.writeFileSync(path.join(dir, 'extra.txt'), '另行选择的内容\n')
    await w.command('refresh')
    w.child.on('message', post)
    ipcMain.on('command', command)
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) await click('[aria-label=展开右栏]')
    await until(() => run(() => {
      const b = [...document.querySelectorAll('.panel nav button')].find(x => x.textContent.includes('变更'))
      if (b?.getAttribute('aria-current') === 'true') return !!document.querySelector('.layer summary')
      b?.click()
      return false
    }))
    await frame()
    assert.equal((await state()).checked, 202, '同一路径跨层联动，新增文件默认不选')
    await blocked('201 个文件', 201, /200/)
    await mark(short.at(-1))
    await preview(short.slice(0, -1), 201)
    console.log(theme, '200 个文件、201 层和取消通过')
    for (const file of short) fs.unlinkSync(path.join(dir, file))
    git(dir, 'add', '-u')
    stage(long)
    await w.command('refresh')
    await until(async () => (await state()).count === long.length, '更新大仓库版本')
    await blocked('路径合计过长', long.length, /路径.*(太长|过长|超出)/)
    await click('.pane-body button[aria-label="清空复核选择"]')
    assert.equal((await state()).count, 0)
    assert.equal((await state()).enabled, false)
    await mark(long[0])
    await mark('extra.txt')
    assert.equal((await state()).checked, 3)
    await w.command('read')
    await frame()
    await preview([long[0], 'extra.txt'], 3)
    console.log(theme, '保留跨层勾选、新文件与无关刷新通过')
    // 在投影中构造文件系统不便测试的单条路径和完整消息长度边界。
    simulate = true
    w.child.off('message', post)
    const data = w.data
    const task = w.task()
    const version = task.versions.length + 1
    const header = { protocol: 1, type: 'preview', id: '0'.repeat(36), epoch: data.epoch, task: task.id, version, rev: task.rev, item: 'review' }
    let serial = data.serial
    async function project(files, props = {}) {
      const diff = files.map(file => ({ file, layer: '已暂存', text: '+片段' }))
      const v = { ...task.versions.at(-1), hash: 'revision' + ++serial, diff, untracked: [] }
      const current = { ...task, versions: [...task.versions, v], ...props }
      post({ data: { ...data, serial, tasks: [current] } })
      await frame()
      await frame()
    }
    await project(['x'.repeat(1025)])
    await blocked('单条路径过长', 1, /1024/)
    assert.ok(await run(() => document.querySelector('.layer summary')?.innerText.includes('路径过长') &&
      document.querySelector('.layer summary code')?.title.length === 1025))
    await project(['x'.repeat(1024)])
    assert.ok((await state()).enabled)
    const files = Array.from({ length: 10 }, (_, i) => i + '名'.repeat(730) + '"'.repeat(10))
    const gap = 8192 - JSON.stringify({ ...header, files }).length
    assert.ok(gap > 0 && gap < 1023)
    files.push('末'.repeat(gap - 3))
    assert.equal(JSON.stringify({ ...header, files }).length, 8192)
    await project(files.map((p, i) => i === 0 ? p + '1' : p))
    await blocked('8193 字符', files.length, /路径/)
    await project(files)
    await click(submit)
    assert.deepEqual(requests.at(-1).files, files)
    assert.equal(JSON.stringify(requests.at(-1)).length, 8192)
    await project(files, { locked: true })
    assert.equal((await state()).enabled, false)
    assert.equal(await run(() => !!document.querySelector('.layer input:enabled')), false)
    const review = { id: 'review', at: Date.now(), host: 'example.invalid', model: 'demo', version: task.versions.length,
      hash: task.versions.at(-1).hash, status: 'done', findings: [], truncated: true, sentBytes: 100,
      files: [
        { path: 'a.txt', layer: '已暂存', bytes: 40, sent: 40 },
        { path: 'a.txt', layer: '未暂存', bytes: 80, sent: 60 },
        { path: 'b.txt', layer: '新文件', bytes: 20, sent: 0, omitted: true },
      ] }
    post({ data: { ...data, serial: ++serial, tasks: [{ ...task, reviews: [review] }] } })
    await frame()
    await until(() => run(() => {
      const b = [...document.querySelectorAll('.panel nav button')].find(x => x.textContent.includes('复核'))
      if (b?.getAttribute('aria-current') === 'true') return !!document.querySelector('article.review')
      b?.click()
      return false
    }))
    const summary = await run(() => document.querySelector('article.review').innerText)
    assert.match(summary, /2 个文件.*3 份差异.*1 份未纳入正文/)
    assert.match(summary, /截断/)
    console.log(theme, '复核记录中 2 个文件、3 份差异、1 份未纳入正文通过')
    assert.equal(requests.filter(req => req.type === 'preview').length, 3)
    assert.equal(requests.filter(req => req.type === 'reject').length, 2)
    assert.deepEqual([...new Set(requests.map(req => req.type))], ['preview', 'reject'])
    assert.equal(mock.requests.length, 0)
    console.log(theme, '1024、8192、锁定、复核服务零请求通过')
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
  for (const theme of ['blade', 'ink']) await check(theme)
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
