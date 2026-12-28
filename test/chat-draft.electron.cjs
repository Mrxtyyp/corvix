// npm run build 后执行 node_modules/.bin/electron test/chat-draft.electron.cjs
// 把发送请求停在消息桥，等用户继续编辑后再交给真实测试调度器。只用回环模型。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-draft-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})

async function check(theme) {
  const { openChat, idle, items } = await import('./helpers/chat.mjs')
  const { put } = await import('./helpers/skills.mjs')
  const { until } = await import('./helpers/harness.mjs')
  const cleanup = []
  const t = { after: f => cleanup.unshift(f) }
  const sends = []
  let win, listen
  try {
    const { w, h, seen } = await openChat(t, (_, n) => n === 1 ? new Promise(() => {}) : { content: '收到' },
      { env: { ELECTRON_RUN_AS_NODE: '1', CORVIX_CLAUDE_PATH: '/dev/null' } })
    for (const name of ['first', 'second']) put(path.join(h.dir, '.agents', 'skills'), name)
    await w.command('settings', { action: 'set-theme', theme })
    win = new BrowserWindow({
      width: theme === 'blade' ? 1280 : 720, height: 730, show: false, useContentSize: true,
      webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
        contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    })
    const wc = win.webContents
    listen = (e, req) => {
      if (e.sender !== wc) return
      if (req.type === 'read') wc.send('projection', { data: w.data })
      if (req.type === 'skills' && req.kind === 'list') w.child.send(req)
      if (req.type === 'select' || req.type === 'next-turn') w.child.send(req)
      if (req.type === 'chat-send') sends.push(req)
    }
    ipcMain.on('command', listen)
    w.child.on('message', m => { if (!win.isDestroyed() && (m.data || m.skills)) wc.send('projection', m) })
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
    const wait = fn => wc.executeJavaScript(`new Promise((resolve, reject) => {
      let left = 300
      const ready = ${fn}
      function check() {
        if (ready()) requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))
        else if (--left) requestAnimationFrame(check)
        else reject(Error('超时 ' + ready))
      }
      check()
    })`)
    const edit = async text => {
      await js(() => document.querySelector('.composer textarea').select())
      await wc.insertText(text)
      assert.equal(await draft(), text)
    }
    const draft = () => js(() => document.querySelector('.composer textarea').value)
    const submit = async text => {
      await edit(text)
      const index = sends.length
      await js(() => document.querySelector('.composer .send').click())
      await until(() => sends.length > index)
      assert.equal(sends[index].text, text.trim())
      assert.equal(await js(() => document.querySelector('.composer .send').disabled), true)
      return sends[index]
    }
    const choose = async name => {
      await edit('/' + name)
      await wait(() => document.querySelectorAll('#skill-options button').length === 1)
      await js(() => document.querySelector('#skill-options button').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
      await wait(() => !document.querySelector('#skill-options'))
    }
    await wait(() => !!document.querySelector('.composer textarea'))
    const sidebar = async () => {
      if (theme !== 'ink') return
      await js(() => document.querySelector('.mobile').click())
      await wait(() => !!document.querySelector('aside.sidebar.opened'))
    }
    const leave = async () => {
      await sidebar()
      await js(() => [...document.querySelectorAll('.skills-entry')].find(b => b.textContent.includes('Skills')).click())
      await wait(() => !document.querySelector('.composer textarea'))
    }
    const back = async () => {
      await sidebar()
      const serial = w.data.serial
      await js(() => document.querySelector('.sidebar .tasks .item').click())
      await until(() => w.data.serial > serial)
      await wait(() => !!document.querySelector('.composer textarea'))
    }
    const addLater = async text => {
      await edit(text)
      await js(() => document.querySelector('.enqueue').click())
      await wait(() => !!document.querySelector('.next-turns') && !document.querySelector('.composer textarea').value)
    }
    await addLater('保留输入与顺序')
    await js(() => document.querySelector('.next-turns summary').click())
    await js(() => document.querySelector('.next-turns .row button').click())
    await wait(() => !!document.querySelector('.next-preview'))
    await js(() => document.querySelector('.next-turns dialog .actions button').click())
    await wait(() => !document.querySelector('.next-preview'))
    assert.equal(seen.length, 0)
    const first = await submit('第一条')
    await edit('正在另写的草稿 📝')
    w.child.send(first)
    await until(() => seen.length === 1)
    await wait(() => !!document.querySelector('.talk .mine'))
    assert.equal(await draft(), '正在另写的草稿 📝')

    await addLater('下一轮再问')
    assert.equal(seen.length, 1)
    await js(() => document.querySelector('[aria-label=上移第2条]').click())
    await wait(() => document.querySelector('.next-list p')?.innerText === '下一轮再问')
    await js(() => document.querySelector('[aria-label=撤回第2条]').click())
    await wait(() => document.querySelectorAll('.next-list p').length === 1)
    assert.equal(w.task().nextMessages[0].text, '下一轮再问')
    const queued = await submit('先补充一句')
    await edit('还有下一条')
    w.child.send(queued)
    await wait(() => !!document.querySelector('.waiting'))
    assert.equal(await draft(), '还有下一条')
    const another = await submit('切页后退回')
    await leave()
    w.child.send(another)
    await until(() => w.task().op?.queued?.length === 2)
    await w.command('stop')
    await idle(w)
    await back()
    await wait(() => !document.querySelector('.waiting'))
    assert.equal(await draft(), '先补充一句\n\n切页后退回', '刚才的插话只退回一次')

    assert.ok(w.task().chat.unsent)
    await js(() => document.querySelector('.composer .enqueue').click())
    await wait(() => !document.querySelector('.next-returned') && !document.querySelector('.composer textarea').value)
    assert.equal(w.task().chat.unsent, undefined)
    assert.equal(w.task().nextMessages[1].text,'先补充一句\n\n切页后退回')
    assert.equal(seen.length,1)
    // 让调度器拒绝已变更的接收方。未获确认时保留草稿，可手动再发送。
    const failed = await submit('尚未发出')
    w.child.send({ ...failed, bind: '已变更' })
    await wait(() => !document.querySelector('.composer .send').disabled)
    assert.equal(await draft(), '尚未发出')
    assert.equal(seen.length, 1)

    await choose('first')
    const changed = await submit('只带第一个技能')
    await choose('second')
    await edit('下一条要用新技能')
    w.child.send(changed)
    await until(() => seen.length === 2)
    await idle(w)
    await wait(() => !document.querySelector('.composer .send').disabled)
    assert.equal(await draft(), '下一条要用新技能')
    assert.deepEqual(await js(() => [...document.querySelectorAll('.composer .chip code')].map(c => c.textContent)), ['second'])
    assert.match(seen[1].messages.at(-1).content, /<skill name="first">/)
    assert.doesNotMatch(seen[1].messages.at(-1).content, /<skill name="second">/)

    // 手动移除、重新选入，再重写相同文字。不能仅根据文字或技能编号清理。
    const repeat = await submit('保留同名技能')
    await js(() => document.querySelector('.composer .chip button').click())
    await choose('second')
    await edit('保留同名技能')
    w.child.send(repeat)
    await until(() => seen.length === 3)
    await idle(w)
    await wait(() => !document.querySelector('.composer .send').disabled)
    assert.equal(await draft(), '保留同名技能')
    assert.equal(await js(() => document.querySelector('.composer .chip code')?.textContent), 'second')
    const last = await submit('  确认后清空  ')
    w.child.send(last)
    await until(() => seen.length === 4)
    await idle(w)
    await wait(() => !document.querySelector('.composer .chip') && !document.querySelector('.composer textarea').value)
    assert.equal(last.skills.length, 1)
    assert.deepEqual(last.skills, repeat.skills)
    assert.deepEqual(items(w, 'user').map(x => x.text), ['第一条', '只带第一个技能', '保留同名技能', '确认后清空'])
    // 切到技能页后输入框会被卸载。回执到达时，原草稿和新草稿仍要分清。
    await choose('first')
    const away = await submit('切页时已送达')
    await leave()
    w.child.send(away)
    await until(() => seen.length === 5)
    await idle(w)
    await back()
    assert.equal(await draft(), '', '回到对话时不能留下已送达的原文')
    assert.ok(await js(() => !document.querySelector('.composer .chip')))
    const altered = await submit('切页前的发送')
    await choose('second')
    await edit('切页后要保留')
    await leave()
    w.child.send(altered)
    await until(() => seen.length === 6)
    await idle(w)
    await back()
    assert.equal(await draft(), '切页后要保留')
    assert.equal(await js(() => document.querySelector('.composer .chip code')?.textContent), 'second')

    // 发送未确认就返回时不能重复提交。拒绝回执即使晚于选中任务的回执，也能恢复输入。
    const pending = await submit('先等原请求')
    await leave()
    await back()
    assert.ok(await js(() => document.querySelector('.composer .send').disabled))
    await js(() => document.querySelector('.composer .send').click())
    w.child.send({ ...pending, bind: '已变更' })
    await wait(() => !document.querySelector('.composer .send').disabled)
    assert.equal(await draft(), '先等原请求')
    assert.equal(await js(() => document.querySelector('.composer .chip code')?.textContent), 'second')
    assert.equal(sends.length, 10)
    assert.equal(seen.length, 6)
    console.log(theme, '普通发送、排队与退回、拒绝、换技能、原样清空和切页恢复通过')
  } finally {
    if (listen) ipcMain.off('command', listen)
    if (win && !win.isDestroyed()) win.destroy()
    for (const f of cleanup) await f()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) await check(theme)
}).finally(() => fs.rmSync(dir, { recursive: true, force: true })).then(() => app.exit(0), e => {
  console.error(e)
  app.exit(1)
})
