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

async function check(theme, count = 0) {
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
  if (count) {
    version.diff = [{ file: 'tracked.txt', layer: '未暂存', text: '+核对' }]
    version.untracked = Array.from({ length: count }, (_, i) => ({
      file: '示例/' + String(i).padStart(5, '0') + '.txt', text: '+新增 ' + i, bytes: 12,
    }))
    version.untracked[count - 2].text = ''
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
  const reviews = []
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') wc.send('projection', { data })
    else if (req.type === 'preview' && req.item === 'review') reviews.push(req.files)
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
      return { open, elapsed, mounted: document.querySelectorAll('.diff > div').length,
        summaries: document.querySelectorAll('.layer summary').length }
    })
    if (count) {
      const memory = app.getAppMetrics().find(m => m.pid === wc.getOSProcessId()).memory
      console.log(theme, JSON.stringify({ count, ...metrics, workingSetKiB: memory.workingSetSize }))
      assert.deepEqual(requests, [])
      if (process.argv.includes('--measure')) return
      assert.equal(metrics.summaries, 251, '文件过多时不应一次构造全部摘要')
      const first = version.untracked[0].file
      const last = version.untracked.at(-1).file
      const filter = async text => {
        await run(value => {
          const f = document.querySelector('.layer [aria-label="筛选新文件路径"]')
          f.focus()
          f.select()
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, value)
          f.dispatchEvent(new Event('input', { bubbles: true }))
        }, text)
      }
      const range = async page => {
        await run(i => {
          const s = document.querySelector('.layer [aria-label="新文件显示范围"]')
          s.selectedIndex = i < 0 ? s.options.length - 1 : i
          s.dispatchEvent(new Event('change', { bubbles: true }))
        }, page)
      }
      const mark = name => run(s => [...document.querySelectorAll('.layer summary input')].find(f => f.ariaLabel === '纳入复核 ' + s).click(), name)
      await toggle(1, false)
      await mark(first)
      await range(-1)
      await until(() => run(name => [...document.querySelectorAll('.layer summary code')].at(-1).textContent === name, last))
      assert.ok(await run(() => [...document.querySelectorAll('.layer summary input')].at(-2).disabled))
      await mark(last)
      await filter('不存在')
      await until(() => run(() => document.querySelectorAll('.layer summary').length === 1))
      assert.ok(await run(() => document.querySelector('.layer [role=status]')?.innerText.includes('2 个未显示')))
      await filter(first.toUpperCase())
      await until(() => run(() => document.querySelectorAll('.layer summary').length === 2))
      const [trackedRow, firstRow] = await snapshot()
      assert.ok(trackedRow.checked && firstRow.checked && !firstRow.open)
      await filter('')
      await until(() => run(() => document.querySelectorAll('.layer summary').length === 251))
      await range(-1)
      assert.ok(await run(() => [...document.querySelectorAll('.layer summary input')].at(-1).checked))
      assert.ok(await run(() => [...document.querySelectorAll('.layer')].every(x => x.scrollWidth <= x.clientWidth + 1)))
      await run(() => document.querySelector('.layer [aria-label="只看已选新文件"]').click())
      await until(() => run(() => document.querySelectorAll('.layer summary').length === 3))
      assert.deepEqual(await run(() => [...document.querySelectorAll('.layer summary code')].map(x => x.textContent)),
        ['tracked.txt', first, last])
      await mark(first)
      await until(() => run(() => document.querySelectorAll('.layer summary').length === 2))
      await run(() => document.querySelector('.layer [aria-label="只看已选新文件"]').click())
      await until(() => run(() => document.querySelectorAll('.layer summary').length === 251))
      await mark(first)
      await run(() => document.querySelector('.pane-body > .actions .primary').click())
      await until(() => reviews.length > 0)
      assert.deepEqual(reviews, [['tracked.txt', last, first]])
      const next = { ...version, hash: 'second' }
      wc.send('projection', { data: { ...data, serial: 2, tasks: [{ ...task, versions: [version, next] }] } })
      await until(() => run(name => {
        const rows = document.querySelectorAll('.layer summary')
        return rows[1]?.querySelector('code').textContent === name && !rows[1].querySelector('input')?.checked
      }, first))
      wc.send('projection', { data: { ...data, serial: 3, history: 1, tasks: [{ ...task, versions: [version, next] }] } })
      await until(() => run(() => !document.querySelector('.layer input[type=checkbox]')))
      await filter(last)
      await until(() => run(() => document.querySelectorAll('.layer summary').length === 2))
      const files = Array.from({ length: 251 }, (_, i) => ({ file: '变更-' + i, layer: '已暂存', text: '+核实' }))
      const many = { ...version, hash: 'third', diff: [...files, { ...files[250], layer: '未暂存' }], untracked: [] }
      wc.send('projection', { data: { ...data, serial: 4, tasks: [{ ...task, versions: [version, next, many] }] } })
      await until(() => run(() => !!document.querySelector('[aria-label="已暂存显示范围"]') &&
        document.querySelector('.pane-body .actions .primary')?.innerText.includes('251 个文件')))
      assert.ok(await run(() => {
        const range = document.querySelector('[aria-label="已暂存显示范围"]')
        const checked = [...document.querySelectorAll('.layer summary input')].every(x => x.checked)
        const one = document.querySelector('.layer [role=status]').innerText.includes('1 个未显示')
        range.selectedIndex = 1
        range.dispatchEvent(new Event('change', { bubbles: true }))
        return checked && one
      }))
      await until(() => run(() => document.querySelectorAll('.layer summary input').length === 2))
      await mark(files[250].file)
      await until(() => run(() => [...document.querySelectorAll('.layer summary input')].every(x => !x.checked)))
      assert.ok(await run(() => document.querySelector('.pane-body .actions .primary').innerText.includes('250 个文件')))
      assert.deepEqual(requests, [])
      assert.equal(reviews.length, 1)
      console.log(theme, '跨页勾选、只看已选、历史只读和同路径两层共用选择通过')
      return
    }
    console.log(theme, '38400 行，初始正文节点', metrics.mounted, '打开 ms', metrics.open.toFixed(1),
      '勾选 ms', metrics.elapsed.map(x => x.toFixed(1)).join(' '))
    const first = await snapshot()
    assert.ok(await run(() => !document.querySelector('.change-range')))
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
    assert.deepEqual(reviews, [])
    console.log(theme, '展开与释放、同路径多层、增量刷新、跳过项、换版和历史只读通过')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  offline()
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) {
    if (process.argv.includes('--files')) await check(theme, 10000)
    else {
      await check(theme)
      if (!process.argv.includes('--measure')) await check(theme, 502)
    }
  }
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
