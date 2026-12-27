// 大差异默认折叠时只显示摘要。仅在离线窗口注入合成投影，所有命令留在测试进程。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-change-view-'))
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
  const lines = (n, name) => Array.from({ length: n }, (_, i) => '+' + name + (i + 1)).join('\n')
  const tracked = lines(30000, 'tracked-')
  const created = lines(8000, 'new-')
  const version = {
    hash: 'first', head: 'abcd1234', criteria: 1,
    diff: [
      { file: 'same.txt', layer: '已暂存', text: lines(400, 'first-') + '\n' },
      { file: 'same.txt', layer: '未暂存', text: tracked },
    ],
    untracked: [
      { file: 'new.txt', text: created, bytes: created.length },
      { file: 'large.txt', skipped: '超过 1 MB，不生成差异正文', bytes: 2 ** 21 },
    ],
  }
  const task = {
    id: 'demo', type: 'repo', rev: 1, title: '核对长差异', state: '待复核', versions: [version],
    repo: { source: 'sample', baseline: 'abcd0000' }, goal: '核对样例', conditions: [{ id: 'C1', text: '文件可读' }],
    operations: [], events: [], results: [], reviews: [], evidence: [], decisions: [],
  }
  const data = { serial: 1, epoch: 1, selected: task.id, tasks: [task], history: 0, settings: { theme, profiles: [] } }
  const small = theme === 'ink'
  const win = new BrowserWindow({
    width: small ? 720 : 1200, height: small ? 520 : 800, show: false, useContentSize: true, webPreferences,
  })
  const wc = win.webContents
  const requests = []
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') wc.send('projection', { data })
    else if (!['canvas', 'skills'].includes(req.type)) requests.push(req.type)
  }
  ipcMain.on('command', command)
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  async function until(fn) {
    for (let i = 0; i < 250; i++) {
      if (await fn()) return
      await wait(20)
    }
    assert.fail('等待超时 ' + fn)
  }
  const snapshot = () => run(() => [...document.querySelectorAll('.layer details')].map(d => {
    const box = d.querySelector('summary input')
    return { open: d.open, checked: box?.checked, disabled: box?.disabled, rows: d.querySelectorAll('pre.diff > div').length,
      last: d.querySelector('pre.diff > div:last-child')?.textContent, summary: d.querySelector('summary')?.textContent }
  }))
  async function toggle(i, open) {
    await run(i => document.querySelectorAll('.layer details summary')[i].click(), i)
    await until(() => run((i, open) => {
      const d = document.querySelectorAll('.layer details')[i]
      return d.open === open && (!open || !!d.querySelector('pre.diff, p.muted'))
    }, i, open))
    await run(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await until(() => run(t => document.documentElement.dataset.theme === t && !!document.querySelector('main header'), theme))
    if (small) await run(() => document.querySelector('[aria-label=展开右栏]').click())
    await until(() => run(() => !!document.querySelector('.overview')))
    const metrics = await run(async () => {
      const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      await frame()
      const start = performance.now()
      const button = [...document.querySelectorAll('.panel nav button')].find(b => b.textContent.includes('变更'))
      button.click()
      await frame()
      const open = performance.now() - start
      const check = document.querySelector('.layer summary input')
      const elapsed = []
      for (let i = 0; i < 6; i++) {
        const t = performance.now()
        check.click()
        await frame()
        elapsed.push(performance.now() - t)
      }
      return { open, elapsed, mounted: document.querySelectorAll('.diff > div').length }
    })
    console.log(theme, '38400 行，初始正文节点', metrics.mounted, '打开 ms', metrics.open.toFixed(1),
      '勾选 ms', metrics.elapsed.map(x => x.toFixed(1)).join(' '))
    const first = await snapshot()
    assert.deepEqual(first.map(x => x.open), [true, false, false, false])
    assert.deepEqual(first.map(x => x.checked), [true, true, false, false])
    assert.match(first[1].summary, /\+30000/)
    assert.equal(first[3].disabled, true)
    assert.equal(first[0].last, '+first-400')
    if (process.argv.includes('--measure')) return
    assert.deepEqual(first.map(x => x.rows), [400, 0, 0, 0])
    await toggle(1, true)
    assert.equal((await snapshot())[1].last, '+tracked-30000')
    await run(() => document.querySelectorAll('.layer summary input')[1].click())
    await until(async () => (await snapshot()).slice(0, 2).every(x => !x.checked && x.open))
    await toggle(1, false)
    assert.equal((await snapshot())[1].rows, 0)
    await toggle(2, true)
    assert.equal((await snapshot())[2].last, '+new-8000')
    await toggle(0, false)
    await toggle(3, true)
    assert.ok(await run(() => document.querySelectorAll('.layer details')[3].innerText.includes('不能纳入复核')))
    // 内容投影改变但版本未变时，应保留展开位置并更新正文。
    const updated = { ...version, untracked: [{ ...version.untracked[0], text: '+新显示' }, version.untracked[1]] }
    wc.send('projection', { data: { ...data, serial: 2, tasks: [{ ...task, versions: [updated] }] } })
    await until(async () => (await snapshot())[2]?.last === '+新显示')
    assert.deepEqual((await snapshot()).map(x => x.open), [false, false, true, true])
    await toggle(2, false)
    assert.deepEqual((await snapshot()).map(x => x.rows), [0, 0, 0, 0])
    const next = { ...version, hash: 'next', diff: [{ ...version.diff[0], text: '+第二版' }], untracked: [] }
    wc.send('projection', { data: { ...data, serial: 3, tasks: [{ ...task, versions: [version, next] }] } })
    await until(async () => (await snapshot())[0]?.last === '+第二版')
    wc.send('projection', { data: { ...data, serial: 4, history: 1, tasks: [{ ...task, versions: [version, next] }] } })
    await until(async () => (await snapshot())[0]?.last === '+first-400')
    assert.equal(await run(() => document.querySelectorAll('.layer summary input').length), 0)
    await toggle(2, true)
    assert.equal((await snapshot())[2].last, '+new-8000')
    assert.deepEqual(requests, [])
    console.log(theme, '展开与释放、同路径多层、增量刷新、跳过项、换版和历史只读通过')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  offline()
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) await check(theme)
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
