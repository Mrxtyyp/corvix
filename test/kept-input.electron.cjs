// 离线窗口回放：新建协作和编辑成员离开页面后，输入还在。数据全部虚构，命令只留在测试进程。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-kept-input-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const executor = { kind: 'cli', tool: 'codex', cliId: 'codex' }
const agents = ['开发甲', '测试甲'].map((name, i) => ({ id: 'role-' + i, name, description: '', rev: 3, version: 'v', icon: i ? 'check' : 'code', prompt: '检查示例',
  executor, enabled: true, skills: [], directory: '', access: 'read', commands: false }))
async function check(theme, small) {
  const win = new BrowserWindow({ show: false, width: small ? 720 : 1280, height: small ? 520 : 800, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  const requests = []
  let serial = 0
  const profile = { id: 'p', name: '演示服务', baseUrl: 'https://a.example/v1', host: 'a.example', model: 'm1', keySet: true }
  let members = agents
  let teams = []
  let tasks = []
  const data = () => ({ serial: ++serial, epoch: 1, tasks, teams, agents: members, settings: { theme, executor, profiles: [profile], cliCatalog: [{ ...executor, id: 'codex', models: ['demo'] }] }, tools: { codex: { ok: true, version: '1' } } })
  const project = () => wc.send('projection', { data: data() })
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') project()
    if (['team', 'agent-profile'].includes(req.type)) requests.push(req)
    if (req.type === 'skills') wc.send('projection', { skills: { id: req.id, kind: req.kind, list: [] } })
  }
  ipcMain.on('command', command)
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const until = async (fn) => {
    for (let i = 0; i < 160; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('等待超时 ' + fn)
  }
  const click = async (selector, label) => {
    await until(() => run((s, l) => [...document.querySelectorAll(s)].some((b) => !b.disabled && b.textContent.includes(l)), selector, label))
    await run((s, l) => [...document.querySelectorAll(s)].find((b) => !b.disabled && b.textContent.includes(l)).click(), selector, label)
  }
  const shot = async (name) => {
    if (!process.env.CX_SHOTS) return
    await wait(400)
    await wc.capturePage(undefined, { stayHidden: true })
    await wait(200)
    fs.writeFileSync(path.join(process.env.CX_SHOTS, `${name}-${theme}-${small ? 'small' : 'wide'}.png`), (await wc.capturePage(undefined, { stayHidden: true })).toPNG())
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    const visit = async (section) => {
      if (small) await click('.mobile', '')
      await click('[data-section=' + section + ']', '')
    }
    const write = async (selector, text) => {
      await until(() => run((s) => !!document.querySelector(s), selector))
      await run((s) => { const x = document.querySelector(s); x.focus(); x.select() }, selector)
      await wc.insertText(text)
      await until(() => run((s, v) => document.querySelector(s)?.value === v, selector, text))
    }
    const values = (scope) => run((s) => [...document.querySelectorAll(s + ' :is(input, textarea, select)')].map((x) => x.type === 'checkbox' || x.type === 'radio' ? x.checked : x.value), scope)
    const restored = (text) => run((t) => [...document.querySelectorAll('[role=status]')].some((x) => x.textContent.includes(t)), text)

    // 新建协作
    await visit('teams')
    await click('.ac-blank button', '新建协作')
    assert.equal(await restored('已恢复'), false)
    await write('.tc-plan label:nth-of-type(1) input', '订单导出')
    await write('.tc-plan label:nth-of-type(2) textarea', '第一段需求\n第二段需求')
    await run(() => { const s = [...document.querySelectorAll('.tc-plan select')].at(-1); s.value = '3'; s.dispatchEvent(new Event('change', { bubbles: true })) })
    const plan = await values('.tc-plan')
    await visit('agents')
    await until(() => run(() => !!document.querySelector('.ac-list')))
    await visit('teams')
    await click('.ac-blank button', '新建协作')
    assert.deepEqual(await values('.tc-plan'), plan, '切到别的页面再回来')
    assert.equal(await restored('已恢复上次没有创建的内容'), true)
    await shot('plan')
    await click('.ac-footer button', '取消')
    await click('.ac-blank button', '新建协作')
    assert.deepEqual(await values('.tc-plan'), plan, '取消以后再打开')
    // 点了创建马上离开：成功后不能再恢复出来。
    await write('.tc-plan label:nth-of-type(3) textarea', '保留顺序')
    await click('.ac-footer .primary', '生成计划')
    await until(() => requests.length === 1)
    await visit('agents')
    wc.send('projection', { id: requests[0].id, data: data() })
    await until(() => run(() => !!document.querySelector('.ac-list')))
    await visit('teams')
    await click('.ac-blank button', '新建协作')
    assert.equal(await restored('已恢复'), false, '创建成功后草稿清掉')
    assert.equal((await values('.tc-plan'))[0], '')
    await write('.tc-plan label:nth-of-type(1) input', '又一次')
    await click('.ac-footer button', '取消')
    await click('.ac-blank button', '新建协作')
    await click('.tc-plan [role=status] button', '清空重填')
    assert.equal((await values('.tc-plan'))[0], '')
    assert.equal(await restored('已恢复'), false)

    // 编辑成员
    await visit('agents')
    await click('.ac-actions button', '编辑')
    const prompt = '.ac-editor textarea'
    await write(prompt, '改了一半的长提示词')
    await visit('teams')
    await visit('agents')
    await click('.ac-actions button', '编辑')
    assert.equal(await run((s) => document.querySelector(s).value, prompt), '改了一半的长提示词')
    assert.equal(await restored('已恢复上次没有保存的内容'), true)
    await shot('member')
    await click('.ac-footer button', '取消')
    // 另一位成员和新建不受影响。
    await click('.ac-person', '测试甲')
    await click('.ac-actions button', '编辑')
    assert.equal(await run((s) => document.querySelector(s).value, prompt), '检查示例')
    await click('.ac-footer button', '取消')
    await click('header button', '创建智能体')
    assert.equal(await run((s) => document.querySelector(s).value, prompt), '')
    await click('.ac-footer button', '取消')
    // 资料在别处改过，旧草稿不再套上去。
    members = [{ ...agents[0], rev: 4, prompt: '别处改过' }, agents[1]]
    project()
    await click('.ac-person', '开发甲')
    await until(() => run(() => document.querySelector('.ac-instructions p').textContent === '别处改过'))
    await click('.ac-actions button', '编辑')
    assert.equal(await run((s) => document.querySelector(s).value, prompt), '别处改过')
    await write(prompt, '改好了')
    await click('.ac-footer .primary', '保存')
    await until(() => requests.length === 2)
    assert.equal(requests[1].profile.prompt, '改好了')
    wc.send('projection', { id: requests[1].id, data: data() })
    await until(() => run(() => !document.querySelector('.ac-editor')))
    await click('.ac-actions button', '编辑')
    assert.equal(await restored('已恢复'), false, '保存成功后草稿清掉')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}
app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  await check('ink', true)
  await check('blade', false)
  console.log('表单草稿窗口检查通过')
  app.exit(0)
}).catch((e) => {
  console.error(e)
  app.exit(1)
})
