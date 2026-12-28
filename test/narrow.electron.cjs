// 构建后用 Electron 运行。只注入虚构投影，批准、拒绝、保存均不转发。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-isolated-'))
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

const model = 'Demo' + 'VeryLongName'.repeat(10)
const error = '演示保存失败 ' + 'DEMO'.repeat(250)
const executor = { kind: 'cli', cliId: 'codex', tool: 'codex' }
const task = {
  id: 'demo', type: 'repo', title: '演示任务'.repeat(20), state: '待开始',
  repo: { source: '示例项目' }, versions: [{ hash: '0123456789ab', diff: [] }],
  events: [], operations: [], conditions: [], goal: '核对样例',
  preview: { kind: 'review', url: 'https://example.invalid', model, files: [], body: '{}' },
}

async function check(theme) {
  const host = ('a'.repeat(55) + '.').repeat(3) + 'example.test:8080'
  const profiles = ['old.example', host].map((address, i) => ({
    id: 'service-' + i, name: '同名服务', host: address, baseUrl: 'https://' + address + '/private-route', model: 'demo', keySet: true,
  }))
  const data = {
    serial: 1, epoch: 1, selected: task.id, tasks: [task], opened: [],
    settings: { theme, executor: { kind: 'api', profile: profiles[1].id, model: 'demo' }, profiles, cliCatalog: [{ ...executor, id: 'codex', models: [model] }] },
    agents: [{ id: 'role', name: '演示岗位'.repeat(10), executor, skills: [], directory: '',
      icon: 'bot', prompt: '核对示例', enabled: true, access: 'read' }],
  }
  const saves = []
  const win = new BrowserWindow({ show: false, width: 720, height: 520, useContentSize: true, titleBarStyle: 'hiddenInset', webPreferences })
  const wc = win.webContents
  let currentChat
  const decisions = []
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'select' || req.type === 'chat-send') decisions.push(req.type)
    if (req.type === 'select') wc.send('projection', { id: req.id, data: { ...currentChat, serial: 4, selected: req.task, history: req.history } })
    if (req.type === 'read') wc.send('projection', { data })
    if (req.type === 'reject') wc.send('projection', { data: { ...data, serial: 2, tasks: [{ ...task, preview: null }] } })
    if (req.type === 'agent-profile') saves.push(req)
  }
  ipcMain.on('command', command)
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  async function see(fn, ...args) {
    for (let i = 0; i < 160; i++) {
      if (await js(fn, ...args)) return
      await wait(25)
    }
    assert.fail(theme + ' 等待超时 ' + fn + ' ' + args)
  }
  async function click(sel) {
    await see(s => !!document.querySelector(s + ':enabled'), sel)
    await js(s => document.querySelector(s).click(), sel)
  }
  async function tab(from, to) {
    await js(s => document.querySelector(s).focus(), from)
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Tab' })
    await see(s => document.activeElement.matches(s), to)
    assert.ok(await js(s => {
      const b = document.querySelector(s)
      const r = b.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
        b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }, to), theme + ' 按钮不可见 ' + to)
  }
  async function shot(name) {
    if (!process.env.CX_SHOTS) return
    // 隐藏窗口的合成截图可能比 DOM 更新晚几帧。
    await wait(180)
    await js(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
    fs.mkdirSync(process.env.CX_SHOTS, { recursive: true })
    const image = await wc.capturePage()
    fs.writeFileSync(path.join(process.env.CX_SHOTS, theme + '-' + name + '.png'), image.resize({ width: 720 }).toPNG())
  }
  try {
    // 复制时必须保留完整字符，停用的岗位也占名。
    const base = '甲'.repeat(34)
    const cases = [
      [base + '𠮷乙', base + '𠮷乙 副本'],
      [base + '👩‍💻乙', base + ' 副本'],
      ['QA', 'QA 副本 3'],
      [base + '𠮷丙', base + ' 副本 2'],
    ]
    const taken = ['qa 副本', 'QA 副本 2', base + '𠮷丙 副本']
    for (const name of [...cases.map(x => x[0]), ...taken]) {
      data.agents.push({ ...data.agents[0], name, id: 'copy-' + data.agents.length, enabled: !taken.includes(name) })
    }
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await see(t => document.documentElement.dataset.theme === 'light' && !!document.querySelector('dialog[open]'), theme)
    assert.deepEqual(await js(() => [innerWidth, innerHeight]), [720, 520])
    await tab('dialog .actions button', 'dialog .approve')
    await shot('approval')
    await click('dialog .actions button')
    await see(() => !document.querySelector('dialog'))
    await click('.mobile')
    await see(() => !!document.querySelector('.sidebar.opened .tasks .item'))
    await tab('[data-section=home]', '[data-section=sessions]')
    await shot('sidebar')
    await click('.sidebar .foot > button')
    await click('.service-tabs [data-section=roles]')
    await see(() => !!document.querySelector('.model-choice'))
    assert.ok(await js(() => {
      const d = document.querySelector('dialog[open]')
      return d.scrollWidth <= d.clientWidth + 1
    }), theme + ' 同名服务的长主机名撑宽了设置')
    await click('.model-choice')
    await see(() => !!document.querySelector('dialog[open] .model-menu input'))
    await js(() => document.querySelector('.model-menu input').focus())
    await wc.insertText('example.test:8080')
    await see(() => document.querySelectorAll('.model-options section').length === 1)
    assert.ok(await js(host => {
      const list = document.querySelector('.model-options')
      return list.scrollWidth <= list.clientWidth + 1 && list.querySelector('h3')?.textContent.includes(host) &&
        !list.textContent.includes('private-route') && !!list.querySelector('[aria-pressed=true]')
    }, host), theme + ' 按主机搜索未保留原选择或暴露地址路径')
    await click('dialog .model-options button')
    await see(host => document.querySelector('.model-choice')?.title.includes(host), host)
    await click('dialog [aria-label="关闭"]')
    await see(() => !document.querySelector('dialog'))
    // 设置自动收起列表，重新呼出后仍可以点遮罩关闭。
    await see(() => !document.querySelector('.shade'))
    await click('.mobile')
    await click('.shade')
    await see(() => !document.querySelector('.sidebar.opened'))
    await click('.mobile')
    await click('.sidebar [data-section=agents]')
    await click('.ac-actions button')
    await click('.model-choice')
    await see(() => !!document.querySelector('dialog[open] .model-options'))
    await tab('.model-options button', '.model-options button:last-child')
    await shot('model')
    await click('dialog [aria-label="关闭"]')
    await click('.model-choice')
    await click('.model-options button:last-child')
    await see(m => document.querySelector('.model-choice')?.title.endsWith(m), model)
    // 不能按浏览器自动截短后的岗位指令保存。缩短到各自上限后，仍需用户点击。
    const values = {}
    for (const [key, sel, max] of [
      ['prompt', '.ac-editor textarea', 8000],
      ['name', '.ac-editor input[placeholder^="例如"]', 40],
      ['description', '.ac-editor input[placeholder^="用一句话"]', 120],
    ]) {
      const exact = '甲'.repeat(max - 2) + '😀'
      const long = exact + '仅核对'
      const fill = async value => {
        await js(s => { const f = document.querySelector(s); f.focus(); f.select() }, sel)
        await wc.insertText(value)
        await js(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
      }
      await fill(long)
      const state = await js(s => {
        const f = document.querySelector(s)
        const button = document.querySelector('.ac-footer .primary')
        const hint = document.getElementById(f.getAttribute('aria-describedby'))
        f.select()
        const selected = f.value.slice(f.selectionStart, f.selectionEnd)
        const off = button.disabled
        button.click()
        return { selected, off, invalid: f.getAttribute('aria-invalid'), warning: hint?.textContent }
      }, sel)
      assert.equal(state.selected.length, long.length, key + ' 末尾不能被丢弃')
      assert.ok(state.selected === long && state.off && state.invalid === 'true' && state.warning?.includes(String(max)))
      assert.equal(saves.length, 0)
      await fill(exact)
      await see(s => !document.querySelector(s).hasAttribute('aria-invalid') && !document.querySelector('.ac-footer .primary').disabled, sel)
      values[key] = exact
    }
    await tab('.ac-footer button', '.ac-footer .primary')
    await click('.ac-footer .primary')
    await see(() => document.querySelector('.ac-footer .primary')?.disabled)
    assert.equal(saves.length, 1)
    for (const [key, value] of Object.entries(values)) assert.ok(saves[0].profile[key] === value, key + ' 保存原文')
    // 延迟保存回执。期间的新输入不能在成功回执到达时被静默丢掉，原文仍可选中复制。
    const draft = await js(() => {
      const f = document.querySelector('.ac-editor textarea')
      f.focus()
      f.select()
      return f.value.slice(f.selectionStart, f.selectionEnd)
    })
    await wc.insertText('等待中误输入')
    assert.deepEqual(await js(() => {
      const f = document.querySelector('.ac-editor textarea')
      return [f.value, f.readOnly, document.querySelector('.model-choice').disabled]
    }), [draft, true, true])
    assert.equal(saves[0].profile.prompt, draft)
    wc.send('projection', { id: saves[0].id, error })
    await see(() => !!document.querySelector('.ac [role=alert]'))
    assert.ok(await js(() => !document.querySelector('.ac-editor textarea').readOnly && !document.querySelector('.model-choice').disabled))
    await shot('error')
    assert.ok(await js(() => {
      const a = document.querySelector('.ac [role=alert]')
      const line = document.createRange()
      line.setStart(a.firstChild, 0)
      line.setEnd(a.firstChild, 1)
      if (line.getBoundingClientRect().top < a.getBoundingClientRect().top) return false
      a.scrollTop = a.scrollHeight
      line.selectNodeContents(a)
      if (line.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom + 1) return false
      return a.scrollWidth <= a.clientWidth + 1 && a.scrollTop > 0 && document.querySelector('.ac-scroll').clientHeight > 100
    }), theme + ' 错误信息超宽或遮挡编辑区')
    await tab('.ac-footer button', '.ac-footer .primary')
    await click('.ac-footer button')
    await see(() => !!document.querySelector('.ac-actions'))
    const names = []
    for (const [i, [name]] of cases.entries()) {
      await js(index => document.querySelectorAll('.ac-person')[index + 1].click(), i)
      await see(text => document.querySelector('.ac-heading h2')?.textContent === text, name)
      await click('.ac-actions button:nth-child(2)')
      await see(() => !!document.querySelector('.ac-editor'))
      names.push(await js(() => document.querySelector('.ac-editor input[placeholder^="例如"]').value))
      await click('.ac-footer button')
      await see(() => !!document.querySelector('.ac-actions'))
    }
    assert.deepEqual(names, cases.map(x => x[1]), '建议名称不截断字符，也不与现有岗位重名')
    assert.equal(saves.length, 1, '打开副本不会自动保存')
    console.log(theme, '720×520 审批、侧栏、模型、岗位保存错误与取消通过')

    // 带着草稿去查技能，失联后应能仅在窗口内回到上一个对话，复制未发送的文字。
    const chat = { ...task, preview: null, mode: 'chat', chat: { access: 'read' }, title: '对话甲' }
    currentChat = { ...data, serial: 3, tasks: [chat, { ...chat, id: 'other', title: '对话乙' }],
      chat: { task: chat.id, items: [] }, chatTarget: { ok: true, kind: 'codex', name: '替身', model, bind: 'demo', granted: true } }
    wc.send('projection', { data: currentChat })
    await click('.mobile')
    await see(() => document.querySelectorAll('.tasks .item').length === 2)
    await click('.tasks .item[title^=对话甲]')
    await see(() => !!document.querySelector('.composer textarea'))
    await js(() => document.querySelector('.composer textarea').focus())
    await wc.insertText('待复制的草稿')
    await see(() => !document.querySelector('.composer .send').disabled)
    await click('.mobile')
    await click('.sidebar .skills-entry[title*=技能]')
    await see(() => !!document.querySelector('.center.skills') && !document.querySelector('.composer'))
    wc.send('projection', { lost: true })
    await see(() => document.querySelector('main')?.textContent.includes('调度失联'))
    await click('.mobile')
    await see(() => !!document.querySelector('.sidebar.opened'))
    assert.equal(await js(() => document.querySelectorAll('.tasks .item:enabled').length), 0)
    const back = await js(() => {
      const b = [...document.querySelectorAll('.sidebar button:enabled')].find(x => x.textContent.includes('返回对话'))
      if (!b) return false
      const r = b.getBoundingClientRect()
      if (!b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) return false
      b.click()
      return true
    })
    assert.ok(back, '侧栏没有可用的返回对话入口')
    await see(() => !!document.querySelector('.composer textarea') && !document.querySelector('.sidebar.opened'))
    assert.deepEqual(await js(() => {
      const draft = document.querySelector('.composer textarea')
      draft.select()
      const send = document.querySelector('.composer .send')
      draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      send.click()
      return [draft.value.slice(draft.selectionStart, draft.selectionEnd), send.disabled, document.querySelector('.tasks [aria-current] .name').textContent]
    }), ['待复制的草稿', true, '对话甲'])
    assert.deepEqual(decisions, ['select'])
    console.log(theme, '失联时从技能页返回，能选中原草稿，没有重新选任务或发送')

    // 一个新窗口周期中打开普通任务，再从智能体页返回。宽窗口不需要先打开抽屉。
    data.tasks = [{ ...task, preview: null }]
    win.setContentSize(1320, 820)
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    await see(() => !!document.querySelector('.sidebar .tasks .item[aria-current]') && innerWidth === 1320)
    await click('.sidebar [data-section=agents]')
    await see(() => !!document.querySelector('.ac-actions'))
    wc.send('projection', { lost: true })
    await see(() => !!document.querySelector('main [role=alert]') && !!document.querySelector('.desk-back')?.offsetWidth)
    await click('.desk-back')
    await see(title => document.querySelector('main header h1')?.textContent === title, task.title)
    assert.ok(await js(() => document.querySelector('[aria-label=切换版本]').disabled))
    assert.deepEqual(decisions, ['select'])
    console.log(theme, '宽窗口失联时能返回原任务，不能切换版本')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  offline()
  ipcMain.handle('account', () => ({}))
  const failures = []
  for (const theme of ['blade', 'ink']) {
    try { await check(theme) } catch (err) { failures.push(err) }
  }
  if (failures.length) throw new AggregateError(failures, '窄窗口检查未通过')
}).then(() => app.exit(0), (err) => {
  console.error(err)
  app.exit(1)
})
// 等退出时再清理，允许 Chromium 在关窗后写完最后的会话状态。
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
