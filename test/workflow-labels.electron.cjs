// 真实窗口输入，仅读写临时档内的流程模板。窗口命令只记录，不转交。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-workflow-labels-'))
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
  const small = theme === 'ink'
  const win = new BrowserWindow({
    show: false, width: small ? 720 : 1280, height: small ? 520 : 810, useContentSize: true, webPreferences,
  })
  const wc = win.webContents
  const data = { serial: 1, epoch: 1, tasks: [], teams: [], agents: [], settings: { theme, profiles: [] } }
  const sent = []
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') wc.send('projection', { data })
    else if (!['canvas', 'skills'].includes(req.type)) sent.push(req.type)
  }
  ipcMain.on('command', command)
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  const click = async text => {
    assert.ok(await run(t => {
      const b = [...document.querySelectorAll('button:enabled')].find(el => el.textContent.trim() === t)
      b?.click()
      return !!b
    }, text), theme + ' 找不到按钮 ' + text)
    await frame()
  }
  const paste = async (sel, value) => {
    assert.ok(await run((s, text) => {
      const f = document.querySelector(s)
      f.focus()
      f.select()
      return document.execCommand('insertText', false, text)
    }, sel, value))
    await frame()
  }
  const stored = () => run(() => JSON.parse(localStorage.getItem('corvix.workflow.v1') || '[]'))
  const title = '.wf-bar input'
  const node = '.wf-inspector input[type=text]'
  const copy = '.wf-copy input'
  const exact = '校'.repeat(34) + '𠮷'
  const step = '步'.repeat(36)
  const copied = '副'.repeat(36)
  async function checkLong(sel, value, label) {
    const before = await stored()
    await paste(sel, value)
    const result = await run((s, copying) => {
      const f = document.querySelector(s)
      f.select()
      const text = f.value.slice(f.selectionStart, f.selectionEnd)
      const hint = document.getElementById(f.getAttribute('aria-describedby'))
      const buttons = [...document.querySelectorAll(copying ? 'dialog .actions .primary' : '.wf-top button')]
      const locked = buttons.length === (copying ? 1 : 4) && buttons.every(b => b.disabled)
      const dialog = f.closest('dialog')
      return { text, hint: hint?.innerText, invalid: f.getAttribute('aria-invalid'), locked,
        overflow: dialog.scrollWidth - dialog.clientWidth }
    }, sel, sel === copy)
    assert.ok(result.text === value, theme + ' ' + label + ' 应保留 ' + value.length + '，实际 ' + result.text.length)
    assert.ok(result.invalid === 'true' && result.hint?.includes('36') && result.locked && result.overflow <= 1, label)
    assert.deepEqual(await stored(), before)
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    for (let i = 0; i < 160; i++) {
      if (await run(t => document.documentElement.dataset.theme === 'light' && !!document.querySelector('.sidebar [data-section=teams]'), theme)) break
      await wait(25)
    }
    await run(() => {
      localStorage.removeItem('corvix.workflow.v1')
      document.querySelector('.sidebar [data-section=teams]').click()
    })
    await frame()
    const dev = { id: 'd', rev: 1, version: 'v1', updatedAt: 1, name: '开发', enabled: true, description: '客户端', icon: 'code',
      prompt: '研发', executor: { kind: 'cli', tool: 'codex', cliId: 'codex' }, skills: [], directory: '/Projects/demo', access: 'read', commands: false }
    wc.send('projection', { data: { ...data, serial: 2, agents: [dev] } })
    await frame()
    await click('流程模板')
    // 用户按缺岗提示离开时，编辑中的流程和建任务表单都要带回来。
    await click('插入节点')
    await click('使用此流程')
    const fields = ['.wf-setup input[type=text]', '[aria-label=任务需求]', '[aria-label=验收条件]']
    const values = ['新增导出备注', '请保留现有列顺序', '空内容不影响行数']
    await run(() => { document.querySelector('.wf-setup details').open = true })
    await frame()
    for (const [i, field] of fields.entries()) await paste(field, values[i])
    const valuesNow = () => run(ss => ss.map(s => document.querySelector(s).value), fields)
    await click('返回编辑')
    await click('使用此流程')
    assert.deepEqual(await valuesNow(), values)
    assert.equal(await run(() => document.querySelector('.wf-bind select').value), 'd')
    await run(() => document.querySelector('.wf-setup input[type=checkbox]').click())
    await click('智能体中心')
    wc.send('projection', { data: { ...data, serial: 3, agents: [{ ...dev, rev: 2, version: 'v2', access: 'write' }] } })
    await frame()
    await click('返回计划')
    assert.equal(await run(() => document.querySelector('.wf-bind select').value), '')
    assert.match(await run(() => document.querySelector('.wf-setup').innerText), /流程或岗位有变化/)
    assert.equal(await run(() => !!document.querySelector('.wf-setup input[type=checkbox]:checked')), false)
    assert.deepEqual(await valuesNow(), values)
    assert.match(await run(() => document.querySelector('.wf-setup').innerText), /6 个节点/)
    await click('返回编辑')
    await click('插入节点')
    await click('使用此流程')
    assert.match(await run(() => document.querySelector('.wf-setup').innerText), /流程或岗位有变化/)
    assert.deepEqual(await valuesNow(), values)
    await click('返回编辑')
    await click('保存副本')
    await paste(copy, '带未提交任务的副本')
    await click('确认保存副本')
    await click('使用此流程')
    assert.deepEqual(await valuesNow(), values, '保存模板不能抹去尚未创建的任务')
    await click('返回编辑')
    await click('新建模板')
    await click('放弃更改')
    await run(() => document.querySelector('dialog [aria-label=关闭]').click())
    await frame()
    await click('放弃更改')
    await run(() => localStorage.removeItem('corvix.workflow.v1'))
    await click('流程模板')
    await click('新建模板')
    await click('使用此流程')
    assert.equal((await valuesNow())[1], '')
    await click('返回编辑')
    await checkLong(title, exact + '甲', '模板名称')
    await paste(title, exact)
    await checkLong(node, step + '乙', '节点名称')
    await run(() => document.querySelectorAll('.wf-node')[1].click())
    await frame()
    assert.ok(await run(() => !document.querySelector('.wf-top button:enabled')))
    await run(() => document.querySelector('.wf-node').click())
    await frame()
    assert.equal(await run(s => document.querySelector(s).value, node), step + '乙')
    await paste(node, step)
    assert.ok(await run(() => !document.querySelector('.wf input[aria-invalid=true]')))
    await click('保存模板')
    const [original] = await stored()
    assert.equal(original.name, exact)
    assert.equal(original.nodes[0].title, step)
    await click('保存副本')
    await checkLong(copy, copied + '丙', '副本名称')
    await paste(copy, exact)
    await click('确认保存副本')
    assert.ok(await run(() => document.querySelector('dialog [role=alert]').innerText.includes('已存在')))
    assert.deepEqual(await stored(), [original])
    await paste(copy, copied)
    await click('确认保存副本')
    assert.deepEqual(await stored(), [original, { ...original, name: copied }])
    await click('预览计划')
    assert.equal(await run(() => document.querySelector('.wf-preview h3').textContent), copied)
    await click('返回编辑')
    await click('使用此流程')
    assert.ok(await run(() => !!document.querySelector('.wf-setup')))
    await run(() => document.querySelector('dialog [aria-label=关闭]').click())
    await frame()
    assert.equal(await run(s => document.querySelector(s).value, title), copied)
    await paste(title, copied + '甲')
    await run(() => document.querySelector('dialog [aria-label=关闭]').click())
    await frame()
    await click('取消')
    assert.equal(await run(s => document.querySelector(s).value, title), copied + '甲')
    assert.deepEqual(await stored(), [original, { ...original, name: copied }])
    // 页面异常卸载后不能让残留的补岗入口或表单劫持下一次新建。
    await run(() => document.querySelector('.sidebar [data-section=agents]').click())
    await frame()
    assert.equal(await run(() => document.body.innerText.includes('返回计划')), false)
    await run(() => document.querySelector('.sidebar [data-section=templates]').click())
    await frame()
    await click('使用此流程')
    assert.equal((await valuesNow())[1], '')
    assert.deepEqual(sent, [])
    console.log(theme, '长名称可复制，缩短后才能保存、预览和使用，副本不覆盖原模板')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  offline()
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) await check(theme)
}).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
