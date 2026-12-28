// npm run build 后执行 node_modules/.bin/electron test/account-oauth.electron.cjs
// 使用真实界面、预加载脚本和账号模块。官网和系统浏览器都是替身，不联网，不读写钥匙串。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const { createAccount } = require('../runtime/account.cjs')
const { LEGACY } = require('../runtime/official-site.cjs')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-oauth-'))
app.setPath('userData', dir)
app.setPath('sessionData', dir)
app.setAppLogsPath(dir)
app.setPath('crashDumps', dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app.enableSandbox()
// 关掉最后一个窗口时还要等测试调度器退出。让下方的清理流程决定退出时机。
app.on('window-all-closed', () => {})

const [token, late] = ['T', 'L'].map((c) => c.repeat(43))
const json = (v, status = 200) => new Response(JSON.stringify(v), { status })
const saved = new Map(), opened = [], revoked = []
let starts = 0, poll = () => json({ pending: true }, 202)
let profile = { id: 8, name: '演示账号', credits: 12, models: [], email: 'private@example.test', verified: false }
const old = { id: 'p-aabb1122', name: 'Corvix 官方 · 8', baseUrl: LEGACY + '/v1', model: 'studio/chat' }
const oldLogin = 'desktop-' + require('node:crypto').createHash('sha256').update(JSON.stringify([LEGACY, dir])).digest('hex').slice(0, 32)
let issued = 0
const account = createAccount({
  root: dir, openExternal: (url) => opened.push(url), profiles: () => [old],
  install(p, key, id) {
    assert.equal(p.baseUrl, 'https://corvix.cc/v1')
    assert.equal(id, old.id)
    assert.equal(key.length, 43)
  },
  vault: { get: (k) => saved.get(k), set: (k, v) => saved.set(k, v), remove: (k) => saved.delete(k),
    lookup: k => k === oldLogin || saved.has(k) ? 'present' : 'absent' },
  request: async (url, opts) => {
    assert.equal(new URL(url).origin, 'https://corvix.cc')
    if (url.endsWith('/model-key')) { issued++; return json({ key: 'M'.repeat(43) }) }
    if (url.endsWith('/options')) return json({ google: '', github: '' })
    if (url.endsWith('/start')) return json({ device_code: 'D'.repeat(43), user_code: 'ABCD-222' + (++starts + 1), expires_in: 600 })
    if (url.endsWith('/poll')) return poll()
    if (url.endsWith('/logout')) { revoked.push(opts.headers.Authorization); return json({ ok: true }) }
    if (url.endsWith('/me')) return json(profile)
    throw Error('unexpected ' + url)
  },
})

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', (_, op, input) => account(op, input))
  const { harness } = await import('./helpers/harness.mjs')
  const cleanup = []
  const w = harness({ after: (fn) => cleanup.unshift(fn) }, { env: { ELECTRON_RUN_AS_NODE: '1' } }).launch()
  try {
    await w.ready()
    ipcMain.on('command', (event, req) => req.type === 'read' && event.sender.send('projection', { data: w.data }))
    const win = new BrowserWindow({ width: 1280, height: 860, show: false, webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    const js = (x) => win.webContents.executeJavaScript(x, true)
    const text = () => js('document.querySelector(".account-box")?.innerText ?? ""')
    const see = async (pattern) => {
      for (let i = 0; i < 300; i++) {
        if (pattern.test(await text())) return
        await wait(25)
      }
      assert.fail('等待界面超时 ' + pattern + ' · ' + (await text()))
    }
    const click = async (label) => {
      const find = `Array.from(document.querySelectorAll(".account-box button")).find((b) => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`
      for (let i = 0; i < 300 && !(await js('!!' + find)); i++) await wait(25)
      assert.ok(await js('!!' + find), '按钮不可用 ' + label)
      await js(find + '.click()')
    }
    for (let i = 0; i < 300 && !(await js('!!document.querySelector(".account-entry")')); i++) await wait(25)
    await js('document.querySelector(".account-entry").click()')
    await see(/官网已迁移至 corvix.cc/)
    assert.equal(await js('document.documentElement.dataset.theme'), 'light')
    assert.equal(await js('document.activeElement?.name'), 'login')
    assert.ok(await js('!!document.querySelector(".login-intro")?.offsetWidth'))
    assert.doesNotMatch(await text(), /103\.171\.35\.27|p-aabb1122/)
    await click('前往官网注册')
    assert.equal(opened.at(-1), 'https://corvix.cc/register')

    // 取消在途查询，再用另一种方式重新开始；迟到的批准不改动新的授权页。
    await click('Google 登录')
    await see(/ABCD-2222/)
    assert.match(opened.at(-1), /\/device\?via=google$/)
    let release
    poll = () => new Promise((done) => { release = done })
    await click('我已授权')
    while (!release) await wait(10)
    await click('取消')
    await see(/已取消浏览器授权，没有登录/)
    poll = () => json({ pending: true }, 202)
    await click('GitHub 登录')
    await see(/ABCD-2223/)
    release(json({ token: late }))
    while (!revoked.length) await wait(10)
    await wait(200)
    assert.match(await text(), /ABCD-2223/)
    assert.doesNotMatch(await text(), /演示账号|已取消/)
    assert.deepEqual([revoked, saved.size], [['Bearer ' + late], 0])
    console.log('取消与迟到批准，通过')

    // 暂时断网保留授权码，恢复后可以继续。
    poll = () => json({}, 500)
    await click('我已授权')
    await see(/暂时无法查询授权，正在重试[^]*ABCD-2223/)
    poll = () => json({}, 410)
    await click('我已授权')
    await see(/已被取消、过期或使用过，请重新获取授权码[^]*用户名或邮箱/)
    console.log('断网重试与授权失效，通过')

    await click('浏览器授权登录')
    await see(/ABCD-2224/)
    poll = () => json({ token })
    await click('我已授权')
    await see(/演示账号[^]*12 积分/)
    assert.deepEqual([...saved.values()], [token])
    console.log('重新授权后正常登录，通过')
    assert.match(await text(), /邮箱未验证/)
    assert.doesNotMatch(await text(), /private@example|邮箱已验证/)
    const refresh = () => js(`document.querySelector('.account-box [aria-label="刷新账号"]').click()`)
    profile = { ...profile, verified: true, credits: 13 }
    await refresh()
    await see(/13 积分/)
    assert.match(await text(), /邮箱已验证/)
    assert.doesNotMatch(await text(), /private@example|邮箱未验证/)
    delete profile.verified
    profile.credits = 14
    await refresh()
    await see(/14 积分/)
    assert.doesNotMatch(await text(), /private@example|邮箱已验证|邮箱未验证/)
    profile = { ...profile, models: [{ id: old.model, points: 5 }] }
    await refresh()
    await see(/更新旧版授权/)
    await click('更新旧版授权')
    await see(/换绑到 https:\/\/corvix.cc\/v1/)
    await click('取消')
    assert.equal(issued, 0)
    await click('更新旧版授权')
    await click('确认更新，不立即调用')
    await see(/已保存。请到/)
    assert.equal(issued, 1)
    assert.doesNotMatch(await text(), /更新旧版授权|p-aabb1122/)
    console.log('旧版提示、注册、取消与同模型换绑通过')
    await click('退出登录')
    await see(/已退出/)
    assert.doesNotMatch(await text(), /演示账号|邮箱已验证|邮箱未验证/)
    console.log('刷新邮箱验证状态、兼容旧服务与退出，通过')
    win.destroy()
  } finally {
    for (const fn of cleanup) await fn()
  }
}).then(() => app.exit(0), (e) => {
  console.error(e)
  app.exit(1)
})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
