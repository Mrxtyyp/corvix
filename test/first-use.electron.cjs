// 首次使用：真实调度器和渲染器，本机回环服务。不会打开个人项目或系统钥匙串。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-first-use-'))
for (const k of ['userData','sessionData','crashDumps']) app.setPath(k, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { force: true, recursive: true, maxRetries: 4 }))

async function run() {
  const { harness, makeRepo, tempDir, mockReview, KEY } = await import('./helpers/harness.mjs')
  const { chat, call } = await import('./helpers/agent.mjs')
  const cleanup = []
  const t = { after: fn => cleanup.unshift(fn) }
  let win
  try {
    const service = await mockReview(t, raw => {
      const request = JSON.parse(raw)
      const msg = !request.tools ? { content: 'OK' } : request.messages.some(m => m.role === 'tool') ?
        { content: '收到 7' } : call('echo_number', { n: 7 })
      return { text: chat(msg) }
    })
    const repo = makeRepo(t)
    const w = harness(t, { env: { ELECTRON_RUN_AS_NODE: '1', CORVIX_CODEX_PATH: '/dev/null', CORVIX_CLAUDE_PATH: '/dev/null' } }).launch()
    await w.ready()
    const first = w.data.settings.executor
    win = new BrowserWindow({ width: 1280, height: 810, show: false, useContentSize: true, titleBarStyle: 'hiddenInset',
      webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true,
        nodeIntegration: false, backgroundThrottling: false } })
    const wc = win.webContents
    const post = msg => { if (!win.isDestroyed()) wc.send('projection', msg) }
    ipcMain.handle('account', () => ({}))
    ipcMain.on('command', (e, req) => {
      if (e.sender !== wc) return
      if (req.type === 'read') return post({ data: w.data })
      if (req.type === 'skills' || req.type === 'canvas') return post({ [req.type]: { id: req.id, kind: req.kind, list: [] } })
      if (['settings','chat-executor','chat-grant','agent-profile','select','open-repo','new'].includes(req.type)) w.child.send(req)
    })
    w.child.on('message', post)
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
    const frame = () => js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
    async function until(fn, label) {
      for (let n = 0; n < 200; n++) {
        if (await fn()) { await frame(); return }
        await wait(30)
      }
      throw Error('等待界面超时 ' + label)
    }
    const shown = selector => until(() => js(s => !!document.querySelector(s), selector), selector)
    const click = (text, scope = 'body') => until(() => js((s, name) => {
      const target = [...document.querySelectorAll(s + ' button:enabled')].find(el =>
        el.getClientRects().length && (el.textContent.trim() === name || el.getAttribute('aria-label') === name))
      if (target) target.click()
      return !!target
    }, scope, text), text)
    const fill = async (s, text) => {
      await shown(s)
      await js(sel => { const field = document.querySelector(sel); field.focus(); field.select() }, s)
      await wc.insertText(text)
      await frame()
    }
    await shown('.first-use')
    await w.command('settings', { action: 'toggle-cli', cliId: 'codex', enabled: false })
    await click('智能体管理')
    await click('从空白开始')
    await until(() => js(() => document.querySelector('.ac-editor')?.innerText.includes('在终端智能体中启用 Codex')), '停用后未预填')
    await click('管理模型与工具')
    await shown('[data-cli=codex] .cli-path')
    await click('启用 Codex')
    await until(() => js(() => document.querySelector('[data-cli=codex] [role=switch]:enabled')?.getAttribute('aria-checked') === 'true'), '启用后检测结束')
    await click('关闭', 'dialog')
    await until(() => js(() => {
      const editor = document.querySelector('.ac-editor')
      return editor && !editor.innerText.includes('在终端智能体中启用 Codex') &&
        editor.querySelector('.model-choice')?.innerText.includes('选择已配置的模型或工具')
    }), '恢复后指引已更新，不替用户选择')
    await click('取消', '.ac-footer')
    await click('对话与 Corvix 助手')
    await click('连接模型服务', '.first-use')
    await shown('.service-editor')
    const order = () => js(() => [...document.querySelectorAll('.service-heading h3')].map(x => x.textContent))
    assert.deepEqual(await order(), ['对话模型','画布模型'])
    win.setContentSize(720, 520)
    await until(() => js(() => innerHeight === 520), '小窗口')
    assert.ok(await js(() => {
      const field = document.querySelector('.service-chat textarea').getBoundingClientRect()
      return field.bottom <= document.querySelector('.service-editor .actions').getBoundingClientRect().top
    }), '首次填写时，保存按钮不能挡住对话模型 ID')
    win.setContentSize(1280, 810)
    await until(() => js(() => innerHeight === 810), '常规窗口')
    await click('取消', '.service-editor')
    await click('画布')
    await click('模型服务')
    await shown('.service-editor')
    assert.deepEqual(await order(), ['画布模型','对话模型'])
    await click('取消', '.service-editor')
    await click('对话与 Corvix 助手')
    await w.command('open-repo', { path: repo })
    await w.command('new', { item: 'chat', path: repo })
    await shown('.sidebar .item')
    await js(() => document.querySelector('.sidebar .item').click())
    await click('检查本机 CLI', '.composer')
    await shown('.cli-entry')
    assert.equal(w.data.tools.status, 'missing')
    await click('模型服务', '.service-tabs')
    await shown('.service-editor')
    await fill('.service-endpoint label:last-child input', service.base)
    await fill('.service-editor input[type=password]', KEY)
    await fill('.service-chat textarea', 'demo-chat')
    await click('保存服务', '.service-editor')
    await shown('.service-list article')
    assert.equal(service.requests.length, 0)
    assert.ok(!await js(() => document.body.innerText.includes('用于当前对话')))
    await click('远程检测', '.service-list')
    await click('确认检测', 'dialog dialog')
    await click('用于当前对话', '.service-list')
    await until(() => w.data.chatTarget.ok && !w.data.chatTarget.granted, '核对接收方')
    assert.equal(w.data.chatTarget.model, 'demo-chat')
    await click('同意，继续', '.composer')
    await shown('.composer textarea')
    assert.deepEqual(w.data.settings.executor, first)
    assert.equal(service.requests.length, 3)
    await fill('.composer textarea', '实现订单导出并验证顺序')
    await click('协作计划', '.composer')
    await click('补充开发岗')
    await shown('.ac-permissions')
    assert.equal(await js(() => document.querySelector('input[name=ac-access]').checked), true)
    await click('保存智能体')
    await click('返回计划')
    await shown('[aria-label=任务需求]')
    assert.equal(await js(() => document.querySelector('[aria-label=任务需求]').value), '实现订单导出并验证顺序')
    const profile = w.data.agents.at(-1)
    assert.equal(profile.directory, repo)
    assert.equal(profile.access, 'read')
    assert.equal(profile.executor.profile, w.data.settings.profiles[0].id)
    assert.ok(await js(() => document.body.innerText.includes('写入权限')))
    assert.equal(service.requests.length, 3)
    await click('取消', 'dialog')
    // 旧单模型引用不含 model。普通文件夹不能被带入开发岗，需明确选择可用的工作目录。
    const folder = tempDir(t, 'cx-first-plain-')
    await w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'api', profile: profile.executor.profile } })
    await w.command('open-repo', { path: folder, plain: true })
    await w.command('new', { item: 'chat', path: folder })
    await w.command('chat-grant', { bind: w.data.chatTarget.bind })
    await w.command('agent-profile', { action: 'toggle', agentId: profile.id, agentRev: profile.rev, enabled: false })
    await fill('.composer textarea', '实现一个新的对话入口')
    await click('协作计划', '.composer')
    await click('补充开发岗')
    await shown('.ac-permissions')
    assert.ok(await js(() => document.body.innerText.includes('原对话是普通文件夹')))
    assert.equal(await js(() => document.querySelector('.ac-footer button.primary').disabled), true)
    assert.equal(await js(() => document.querySelector('[aria-label=仓库路径]').value), '')
    await click('独立对话空间')
    await click('保存智能体')
    await click('返回计划')
    await shown('[aria-label=任务需求]')
    const restored = w.data.agents.find(a => a.enabled)
    assert.notEqual(restored.name, profile.name)
    assert.equal(restored.executor.model, 'demo-chat')
    assert.equal(restored.directory, '')
    assert.equal(restored.access, 'read')
    assert.equal(service.requests.length, 3)
    console.log('空档入口、对话和画布顺序、本机工具、回环检测、接收方授权、只读补岗和原计划恢复通过')
  } finally {
    if (win && !win.isDestroyed()) win.destroy()
    for (const close of cleanup) await close()
  }
}
app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  await run()
}).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
