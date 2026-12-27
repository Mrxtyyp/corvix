// 构建后用 Electron 运行。只注入合成投影，在消息桥核对请求，不转发给任何服务。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-chat-limit-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

async function check(theme) {
  const win = new BrowserWindow({
    show: false, width: theme === 'ink' ? 720 : 1280, height: theme === 'ink' ? 520 : 800, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const wc = win.webContents
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => js(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  const skill = { id: 'skill-' + 'a'.repeat(48), name: 'test', description: '演示', enabled: true, origin: 'mine' }
  const target = { ok: true, granted: true, kind: 'api', host: 'example.invalid', model: 'demo', bind: 'b'.repeat(64) }
  const executor = { kind: 'cli', cliId: 'codex', tool: 'codex' }
  const task = {
    id: 'draft-test', type: 'repo', title: '消息长度', mode: 'chat', state: '对话中', rev: 101,
    repo: { source: '项目' }, versions: [{ hash: '0123456789ab', diff: [] }], chat: { access: 'read' },
    events: [], operations: [], conditions: [], goal: '核对消息',
  }
  const data = {
    serial: 1, epoch: 111, selected: task.id, tasks: [task], opened: [], chatTarget: target,
    settings: { theme, executor, profiles: [], cliCatalog: [{ ...executor, id: 'codex', models: ['demo'] }] },
    chat: { task: task.id, items: [], earlier: 0 },
  }
  const sent = []
  const listen = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') wc.send('projection', { data })
    if (req.type === 'skills') wc.send('projection', { skills: { id: req.id, kind: req.kind, list: [skill] } })
    if (req.type === 'chat-send') sent.push(req)
  }
  async function until(fn) {
    for (let i = 0; i < 160; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('超时 ' + fn)
  }
  async function fill(text) {
    await js(() => document.querySelector('.composer textarea').select())
    await wc.insertText(text)
    await frame()
    const actual = await js(() => document.querySelector('.composer textarea').value)
    assert.ok(actual === text, '输入应完整保留，共 ' + text.length + '，实际 ' + actual.length)
  }
  async function blocked(text, pattern) {
    await fill(text)
    const before = sent.length
    const state = await js(() => {
      const box = document.querySelector('.composer textarea')
      const button = document.querySelector('.composer .send')
      const warning = document.querySelector('.composer [role=alert]')
      button.click()
      box.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter' }))
      return {
        disabled: button.disabled, message: warning?.innerText || '',
        linked: box.getAttribute('aria-invalid') === 'true' && box.getAttribute('aria-describedby') === warning?.id,
        visible: warning?.getBoundingClientRect().bottom <= innerHeight && button.getBoundingClientRect().bottom <= innerHeight &&
          document.documentElement.scrollWidth <= innerWidth,
      }
    })
    await frame()
    assert.equal(sent.length, before, '超限不能提交')
    assert.ok(state.disabled && state.linked && state.visible)
    assert.match(state.message, pattern)
    assert.ok(await js(s => document.querySelector('.composer textarea').value === s, text))
  }
  async function submit(text) {
    await fill(text)
    const before = sent.length
    assert.ok(await js(() => !document.querySelector('.composer [role=alert]') && !document.querySelector('.composer .send').disabled))
    await js(() => document.querySelector('.composer .send').click())
    await until(() => sent.length > before)
    assert.equal(sent.length, before + 1)
    assert.ok(sent.at(-1).text === text.trim())
    return sent.at(-1)
  }
  ipcMain.on('command', listen)
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await until(() => js(() => !!document.querySelector('.composer textarea')))
    await blocked('甲'.repeat(19999) + '😀末尾', /20003.*20000.*分段/)
    const regular = await submit('乙'.repeat(19998) + '😀')
    data.serial++
    data.chat.items = [{ id: regular.id, kind: 'user', text: regular.text, at: 1 }]
    task.op = { id: 'task-running', generation: 1123, kind: 'chat', phase: '执行中', pid: 123 }
    wc.send('projection', { id: regular.id, data })
    await until(() => js(() => !document.querySelector('.composer textarea').value))

    // 使用已观测的命令，补齐运行中或选技能时的字段。ESC 每个编码为六个单元。
    for (const extra of [{ op: task.op.id, generation: task.op.generation }, { skills: [skill.id] }]) {
      if (extra.skills) {
        await fill('/test')
        await until(() => js(() => !!document.querySelector('#skill-options button')))
        await js(() => document.querySelector('#skill-options button').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
        await until(() => js(() => !!document.querySelector('.composer .chip')))
      }
      const remaining = 65536 - JSON.stringify({ ...regular, ...extra, text: '' }).length
      const limit = '\u001b'.repeat(Math.floor(remaining / 6)) + '末'.repeat(remaining % 6)
      await blocked(limit + '多', /特殊字符|转义|消息过大/)
      const req = await submit('  ' + limit + '  ')
      assert.equal(JSON.stringify(req).length, 65536)
      assert.deepEqual(req.skills, extra.skills)
      assert.equal(req.op, extra.op)
      if (!extra.skills) {
        data.serial++
        data.chat.items.push({ id: req.id, kind: 'user', text: req.text, at: 2 })
        delete task.op
        wc.send('projection', { id: req.id, data })
        await until(() => js(() => !document.querySelector('.composer textarea').value))
      }
    }
    assert.equal(sent.length, 3)
    console.log(theme, '超长保留全文，正常消息、插话和带技能发送均通过')
  } finally {
    ipcMain.off('command', listen)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) await check(theme)
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
