// npm run build 后执行 node_modules/.bin/electron test/skill-draft.electron.cjs。
// 只使用虚构列表和保存回执。不会读写本机技能、打开系统文件选择器或访问 GitHub。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-skill-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const text = '---\nname: demo\ndescription: 核对说明\n---\n\n原文'
const skill = { id: 'demo', name: 'demo', origin: 'mine', description: '核对说明', warnings: [], enabled: true,
  files: [{ path: 'SKILL.md', bytes: Buffer.byteLength(text) }], place: '示例', hash: 'v1' }

async function check(theme, action) {
  const win = new BrowserWindow({ width: theme === 'ink' ? 720 : 1280, height: theme === 'ink' ? 520 : 800,
    show: false, useContentSize: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, preload: path.resolve(__dirname, '../runtime/preload.cjs') } })
  const wc = win.webContents
  const send = msg => wc.send('projection', msg)
  const requests = []
  const reply = (req, fields) => send({ skills: { id: req.id, kind: req.kind, ...fields } })
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return send({ data: { serial: 1, epoch: 1, tasks: [], settings: { theme, profiles: [] } } })
    if (req.type !== 'skills') return
    requests.push(req)
    if (req.kind === 'list') reply(req, { list: [{
      ...skill, enabled: action !== 'enable', changed: action === 'enable',
      from: action === 'update' ? { repo: 'example/demo', sha: 'abcdef0', path: '' } : undefined,
    }] })
    if (req.kind === 'read') reply(req, { text, hash: skill.hash })
    if (req.kind === 'export-check') reply(req, { hash: skill.hash })
    if (req.kind === 'check-update') reply(req, { token: 'preview', changes: [], sha: 'abcdef1' })
    if (req.kind === 'pick') reply(req, { token: 'pick', items: [{ ...skill, path: 'demo' }] })
  }
  ipcMain.on('command', command)
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  async function until(fn) {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail(theme + ' ' + action + ' 等待超时 ' + fn)
  }
  const frame = () => run(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))
  const click = async (selector, label = '') => {
    await until(() => run((s, name) => {
      const b = [...document.querySelectorAll(s)].find(b => !b.disabled && (!name || b.textContent.trim() === name))
      if (b) b.click()
      return !!b
    }, selector, label))
  }
  const type = async (selector, value) => {
    await until(() => run(s => !!document.querySelector(s), selector))
    await run(s => { const f = document.querySelector(s); f.focus(); f.select() }, selector)
    await wc.insertText(value)
    await until(() => run((s, v) => document.querySelector(s)?.value === v, selector, value))
  }
  const write = async body => {
    await click('main header button', '新建技能')
    await type('dialog input.mono', 'new-skill')
    await type('dialog input:not(.mono)', '核对')
    await type('dialog textarea', body)
  }
  const save = async kind => {
    await click('dialog .actions .primary')
    await until(() => requests.some(r => r.kind === kind))
    return requests.find(r => r.kind === kind)
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (theme === 'ink') await click('.mobile')
    await click('.sidebar .skills-entry[title*=技能]')
    await click('.skill-list .line')
    await until(() => run(() => !!document.querySelector('.skill-text')))
    const draft = '草稿 · ' + theme
    const details = { remove: '移走', update: '检查更新', export: '分享', enable: '看过再启用' }
    if (action === 'paste-new' || action === 'paste-source') {
      const github = action === 'paste-source'
      if (github) await click('main header button', '从 GitHub 安装')
      else await write(draft)
      const short = 'https://github.com/example/demo/tree/main/'
      const fields = github ? [
        ['source', 'dialog input', short.padEnd(500, 'x')],
      ] : [
        ['body', 'dialog textarea', '甲'.repeat(39998) + '😀'],
        ['description', 'dialog input:not(.mono)', '乙'.repeat(1022) + '😀'],
        ['name', 'dialog input.mono', 'demo'.repeat(16)],
      ]
      const kind = github ? 'github' : 'create'
      for (const [key, selector, exact] of fields) {
        const long = exact + (github ? '/other' : key === 'name' ? 'x' : '保留末尾')
        await run(s => { const f = document.querySelector(s); f.focus(); f.select() }, selector)
        await wc.insertText(long)
        await frame()
        const state = await run(s => {
          const f = document.querySelector(s)
          const b = document.querySelector('dialog .actions .primary')
          const hint = document.getElementById(f.getAttribute('aria-describedby'))
          f.select()
          const value = f.value.slice(f.selectionStart, f.selectionEnd)
          const disabled = b.disabled
          b.click()
          document.querySelector('dialog form')?.requestSubmit()
          return { value, disabled, invalid: f.getAttribute('aria-invalid'), alert: hint?.innerText }
        }, selector)
        await frame()
        assert.equal(requests.filter(r => r.kind === kind).length, 0, key + ' 超限时不得发送截短的请求')
        assert.ok(state.value === long && state.disabled && state.invalid === 'true')
        assert.ok(state.alert?.includes(String(exact.length)), key + ' 需说明上限')
        await type(selector, exact)
        await until(() => run(() => !document.querySelector('dialog [aria-invalid=true]') && !document.querySelector('dialog .actions .primary').disabled))
      }
      if (github) await run(() => document.querySelector('dialog form').requestSubmit())
      else await click('dialog .actions .primary')
      await until(() => requests.some(r => r.kind === kind))
      const saved = requests.filter(r => r.kind === kind)
      assert.equal(saved.length, 1)
      for (const [key, , exact] of fields) assert.ok(saved[0][key] === exact, key + ' 缩短后应完整保留')
    } else if (action === 'github' || action === 'local' || details[action] || action === 'new') {
      const github = action === 'github'
      if (details[action]) await click('[aria-label=技能详情] button', details[action])
      else if (action === 'local') await click('main header button', '导入')
      else if (github) {
        await click('main header button', '从 GitHub 安装')
        await type('dialog input', 'example/demo')
      } else await write(draft)
      await until(() => run(() => !!document.querySelector('dialog .actions button:last-child:enabled')))
      await frame()
      const n = requests.length
      send({ lost: true })
      await until(() => run(() => document.querySelector('main')?.textContent.includes('失联')))
      const blocked = await run(() => {
        const button = document.querySelector('dialog .actions button:last-child')
        button.click()
        document.querySelector('dialog form')?.requestSubmit()
        window.dispatchEvent(new Event('focus'))
        return [button.disabled, document.querySelector('dialog').textContent.includes('失联')]
      })
      await frame()
      assert.deepEqual(requests.slice(n).map(r => r.kind), [], '失联后不能读写或继续安装')
      assert.deepEqual(blocked, [true, true])
      if (github || action === 'new') assert.deepEqual(await run(() => {
        const f = document.querySelector('dialog textarea') ?? document.querySelector('dialog input')
        return [f.value, f.readOnly]
      }), [github ? 'example/demo' : draft, true])
      await click('dialog [aria-label=关闭]')
      if (action === 'new') {
        await until(() => run(() => !!document.querySelector('dialog .warn')))
        await click('dialog [aria-label=关闭]')
      }
      await until(() => run(() => !document.querySelector('dialog')))
    } else if (action === 'long') {
      await click('[aria-label=技能详情] button', '编辑')
      await until(() => run(() => !!document.querySelector('dialog textarea')))
      // 转义后超出主进程的技能消息长度上限，不能无限等一个收不到的回执。
      await run(() => {
        const field = document.querySelector('dialog textarea')
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        set.call(field, '\u0001'.repeat(105000))
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click('dialog .actions .primary')
      await frame()
      assert.equal(requests.filter(r => r.kind === 'save').length, 0, '过大的消息会被主进程忽略')
      assert.deepEqual(await run(() => {
        const f = document.querySelector('dialog textarea')
        return [f.value.length, f.readOnly, document.querySelector('dialog').textContent.includes('太长')]
      }), [105000, false, true])
      await type('dialog textarea', text + '改短')
      const pending = await save('save')
      reply(pending, {})
      await until(() => run(() => !document.querySelector('dialog')))
    } else if (action === 'late') {
      await write('先前已提交')
      const pending = await save('create')
      assert.equal(pending.body, '先前已提交')
      await click('dialog [aria-label=关闭]')
      await until(() => run(() => !!document.querySelector('dialog .warn')))
      await click('dialog [aria-label=关闭]')
      await write(draft)
      const n = requests.length
      reply(pending, { made: 'previous' })
      await until(() => requests.length > n)
      await frame()
      assert.equal(await run(() => document.querySelector('dialog textarea')?.value), draft, '旧回执关闭了新的草稿')
    } else {
      await click('[aria-label=技能详情] button', '编辑')
      const value = text + '\n' + draft
      await type('dialog textarea', value)
      const pending = await save('save')
      assert.equal(pending.text, value)
      if (action === 'reject') {
        const locked = await run(() => document.querySelector('dialog textarea').readOnly)
        reply(pending, { error: '文件已更新' })
        await until(() => run(() => document.querySelector('dialog')?.textContent.includes('文件已更新')))
        assert.equal(await run(() => document.querySelector('dialog textarea').value), value)
        await type('dialog textarea', value + '继续修改')
        assert.equal(locked, true, '保存期间仍能输入会被旧回执丢弃的改动')
      } else {
        send({ lost: true })
        await until(() => run(() => document.querySelector('dialog')?.textContent.includes('失联')))
        const n = requests.length
        reply(pending, {})
        await run(() => {
          window.dispatchEvent(new Event('focus'))
          document.querySelector('dialog .primary')?.click()
        })
        await frame()
        assert.deepEqual(requests.slice(n).map(r => r.kind), [], '失联后不应重读或再次保存')
        assert.deepEqual(await run(() => {
          const f = document.querySelector('dialog textarea')
          f.select()
          return [f.value.slice(f.selectionStart, f.selectionEnd), f.readOnly, document.querySelector('dialog .primary').disabled]
        }), [value, true, true])
        await click('dialog [aria-label=关闭]')
        await until(() => run(() => !!document.querySelector('dialog .warn')))
        await click('dialog [aria-label=关闭]')
        await until(() => run(() => !document.querySelector('dialog')))
      }
    }
    console.log(theme, action, '通过')
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  const errors = []
  for (const theme of ['blade', 'ink']) for (const action of ['late', 'reject', 'lost', 'github', 'local', 'update', 'export', 'remove', 'enable', 'new', 'long', 'paste-new', 'paste-source']) {
    try { await check(theme, action) } catch (error) { errors.push(error) }
  }
  if (errors.length) throw new AggregateError(errors, '技能草稿检查未通过')
}).then(() => app.exit(0), error => {
  console.error(error)
  app.exit(1)
})
