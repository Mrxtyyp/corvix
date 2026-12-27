// 同一模型编号在不同服务可有不同名称和能力。离线拦截目录、报价和保存，不生成。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-canvas-models-'))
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
  const id = 'demo/film'
  const doc = {
    rev: 1, title: '目录隔离', edges: [], view: { x: 0, y: 0, z: 1 },
    cards: [
      { id: 'input', kind: 'gen-image', profile: 'p', model: id, text: '素材', w: 220, x: 40, y: 80 },
      { id: 'target', kind: 'gen-video', profile: 'p', model: id, text: '视频', w: 260, x: 360, y: 80 },
    ],
  }
  const win = new BrowserWindow({ width: 1440, height: 900, useContentSize: true, show: false, webPreferences })
  const wc = win.webContents
  let serial = 0
  const profile = (id, host, keySet = true) => ({
    id, host, name: '媒体', keySet, baseUrl: 'https://' + host + '/v1', videoModel: 'demo/film', model: '',
  })
  function settings(host, on = true) {
    const profiles = [profile('p', host, on), profile('q', 'other.invalid')]
    wc.send('projection', { data: { serial: ++serial, epoch: 1, tasks: [], settings: { theme, profiles } } })
  }
  let pick
  const catalogs = [], saved = [], unexpected = []
  const reply = ({ id, kind, profile }, payload) => wc.send('projection', { canvas: { id, kind, profile, ...payload } })
  function answer(index, name, refs = true) {
    const common = { id, resolution: [], aspect: [], refs: { min: 0, max: refs ? 3 : 0 } }
    reply(catalogs[index], { models: [
      { ...common, kind: 'image', name: name + '图' },
      { ...common, kind: 'video', name: name + '片', frames: refs ? [] : ['first_frame'] },
    ] })
  }
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') return settings('old.invalid')
    if (req.type === 'skills') return
    if (req.type !== 'canvas') return unexpected.push(req.type)
    switch (req.kind) {
      case 'list': return reply(req, { list: [{ id: 'demo', title: doc.title, cards: 2, at: 1700000000000 }] })
      case 'open': return reply(req, { doc, runs: [] })
      case 'quote': return reply(req, { error: '离线报价' })
      case 'models': return catalogs.push(req)
      case 'pick': return void (pick = req)
      case 'save':
        saved.push(req.doc)
        return reply(req, { rev: req.rev + 1 })
      default: unexpected.push(req.kind)
    }
  }
  ipcMain.on('command', command)
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  async function until(fn) {
    for (let i = 0; i < 250; i++) {
      if (await fn()) return
      await wait(20)
    }
    assert.fail('等待超时 ' + fn)
  }
  const paint = () => js(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
  const point = selector => js(s => {
    const el = document.querySelector(s)
    const r = el.getBoundingClientRect()
    const x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2)
    if (!el.contains(document.elementFromPoint(x, y))) throw Error('目标被挡住 ' + s)
    return { x, y }
  }, selector)
  async function drag(from, to = from) {
    const start = await point(from), end = await point(to)
    const mouse = (type, pos) => wc.sendInputEvent({ type, ...pos, button: 'left', clickCount: 1,
      modifiers: type === 'mouseUp' ? [] : ['leftButtonDown'] })
    mouse('mouseDown', start)
    if (from !== to) mouse('mouseMove', end)
    mouse('mouseUp', end)
    await paint()
  }
  const labels = () => js(() => [...document.querySelectorAll('[data-card] footer span:first-of-type')].map(el => el.textContent))
  const selected = () => js(() => document.querySelectorAll('.cv-form select')[1]?.selectedOptions[0]?.textContent)
  const error = () => js(() => document.querySelector('.cv-form .conflict')?.textContent)
  const mismatch = []
  async function expect(label, actual, expected) {
    try { assert.deepEqual(await actual, expected) } catch (err) { mismatch.push(label + ' ' + err.message) }
  }
  const target = '[data-card=target] header', input = '[data-card=input] header'
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await until(() => js(() => !!document.querySelector('.sidebar .skills-entry[title*="卡片"]')))
    await js(() => document.querySelector('.sidebar .skills-entry[title*="卡片"]').click())
    await until(() => js(() => !!document.querySelector('.boards li button')))
    await js(() => document.querySelector('.boards li button').click())
    await until(() => js(() => !!document.querySelector('[data-card=target]')))
    assert.equal(catalogs.length, 0)
    await drag(target)
    await until(() => catalogs.length === 1)
    answer(0, '旧', false)
    await until(async () => await selected() === '旧片')
    await paint()
    await expect('首次到达', labels(), ['旧图', '旧片'])
    settings('new.invalid')
    await until(() => catalogs.length === 2)
    await expect('换地址等待期间', labels(), ['film', 'film'])
    answer(1, '新')
    await until(async () => await selected() === '新片')
    await paint()
    await expect('新地址', labels(), ['新图', '新片'])
    await drag('[data-card=input] [data-out]', target)
    await until(() => saved.length > 0)
    await expect('新服务只支持参考图', saved.at(-1).edges, [{ from: 'input', to: 'target', role: 'ref' }])

    // 旧地址成功晚于新地址失败，不能吞掉当前错误和重试入口。
    settings('slow.invalid')
    await until(() => catalogs.length === 3)
    settings('current.invalid')
    await until(() => catalogs.length === 4)
    reply(catalogs[3], { error: '当前目录暂不可用' })
    await until(async () => (await error())?.includes('当前目录暂不可用'))
    answer(2, '迟到')
    await paint()
    await expect('旧成功不能覆盖当前错误', (await error())?.includes('当前目录暂不可用'), true)
    if (await error()) {
      await js(() => document.querySelector('.cv-form .conflict button').click())
      await until(() => catalogs.length === 5)
      assert.equal(catalogs[4].fresh, true)
      reply(catalogs[4], { error: '仍未读到目录' })
      await until(async () => (await error())?.includes('仍未读到目录'))
      await js(() => document.querySelector('.cv-form .conflict button').click())
      await until(() => catalogs.length === 6)
      assert.equal(catalogs[5].fresh, true)
      answer(5, '重试')
      await until(async () => await selected() === '重试片')
      await expect('重试', labels(), ['重试图', '重试片'])
    }

    // 切卡后又读同一地址。先回新请求，后回旧请求，再一次独立投影刷新。
    const start = catalogs.length
    settings('latest.invalid')
    await until(() => catalogs.length === start + 1)
    await drag(input)
    await until(() => catalogs.length === start + 2)
    answer(start + 1, '最新')
    await until(async () => await selected() === '最新图')
    answer(start, '已放弃')
    await paint()
    settings('latest.invalid')
    await paint()
    await expect('同一地址的旧回执', selected(), '最新图')
    await expect('同一地址刷新', labels(), ['最新图', '最新片'])
    assert.equal(catalogs.length, start + 2)
    settings('latest.invalid', false)
    await paint()
    await expect('停用后不使用旧目录', labels(), ['film', 'film'])
    await expect('当前服务无 Key', selected(), '当前服务没有 Key，请更换服务')
    await expect('停用后不保留模型选项', js(() => document.querySelectorAll('.cv-form select')[1]?.disabled), true)
    assert.equal(catalogs.length, start + 2)
    settings('latest.invalid')
    await until(() => catalogs.length === start + 3)
    answer(start + 2, '恢复')
    await until(async () => await selected() === '恢复图')
    // 读取本地图片时仍可收到设置投影。导入完成后按当前目录连到原来的目标。
    await drag(target)
    await js(() => document.querySelector('.cv-refs button[title="断开连线"]').click())
    await until(() => saved.at(-1).edges.length === 0)
    await js(() => [...document.querySelectorAll('.cv-dock button')].find(b => b.textContent.includes('导入图片')).click())
    await until(() => !!pick)
    const before = catalogs.length
    settings('frames.invalid')
    await until(() => catalogs.length === before + 1)
    answer(before, '首帧', false)
    await until(async () => await selected() === '首帧片')
    reply(pick, { pictures: [{ media: 'a'.repeat(64) + '.png', name: '模拟图' }] })
    await until(() => saved.at(-1).cards.length === 3)
    await expect('导入中切地址', saved.at(-1).edges.at(-1).role, 'first')
    await drag(input)
    await js(() => [...document.querySelectorAll('.cv-dock button')].find(b => b.textContent.includes('生成视频')).click())
    await until(() => saved.at(-1).cards.length === 4)
    await expect('新卡使用当前目录', saved.at(-1).edges.at(-1).role, 'first')
    // 同名服务互换，回到已缓存的首个服务时不再读。另一个服务的迟到错误应被忽略。
    const changeService = id => js(value => {
      const s = document.querySelector('.cv-form select')
      s.value = value
      s.dispatchEvent(new Event('change', { bubbles: true }))
    }, id)
    const next = catalogs.length
    assert.ok(catalogs.every(r => r.profile === 'p'))
    await changeService('q')
    await until(() => catalogs.length === next + 1)
    assert.equal(catalogs[next].profile, 'q')
    await changeService('p')
    await until(async () => await selected() === '首帧片')
    reply(catalogs[next], { error: '迟到的错误' })
    await paint()
    assert.equal(catalogs.length, next + 1)
    assert.equal(await error(), undefined)
    assert.equal(await selected(), '首帧片')
    await changeService('q')
    await until(() => catalogs.length === next + 2)
    answer(next + 1, '同名')
    await until(async () => await selected() === '同名片')
    assert.deepEqual(await labels(), ['首帧图', '首帧片', '同名片'])
    await changeService('p')
    await until(async () => await selected() === '首帧片')
    assert.equal(catalogs.length, next + 2)
    assert.ok(catalogs.every(r => !('baseUrl' in r) && !('key' in r)))
    assert.deepEqual(unexpected, [])
    assert.deepEqual(mismatch, [])
    console.log(theme, '改地址、重试、切卡、乱序、停用、同名服务、卡面、连线与导入通过，生成请求 0')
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
