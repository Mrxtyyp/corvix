// npm run build 后运行 node_modules/.bin/electron test/files.electron.cjs
// 真实渲染包、预加载脚本和调度器。窗口只允许读取投影和文件，绝不转发聊天请求。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-files-'))
app.setPath('userData', dir)
app.setPath('sessionData', dir)
app.setAppLogsPath(dir)
app.setPath('crashDumps', dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  const { harness, makeRepo, until } = await import('./helpers/harness.mjs')
  const cleanup = []
  const t = { after: (fn) => cleanup.unshift(fn) }
  const repo = makeRepo(t)
  const h = harness(t, { env: { ELECTRON_RUN_AS_NODE: '1' } })
  const w = h.launch()
  let win
  const sends = []
  let reads = 0
  const command = (event, req) => {
    if (event.sender !== win.webContents) return
    if (req.type === 'read') event.sender.send('projection', { data: w.data })
    else if (req.type === 'files') {
      reads++
      w.child.send(req)
    }
    else if (req.type === 'chat-send') sends.push(req.id)
  }
  try {
    await w.ready()
    await w.command('open-repo', { path: repo })
    await w.command('new', { item: 'chat', path: repo })
    await w.command('chat-grant', { bind: w.data.chatTarget.bind })
    const tree = w.task().repo.workspace
    const long = '资料/会议 纪要-' + '长文件名'.repeat(14) + '.md'
    fs.mkdirSync(path.join(tree, '资料'))
    fs.writeFileSync(path.join(tree, long), '第一行\n第二行')
    fs.writeFileSync(path.join(tree, 'data.bin'), Buffer.from([0, 1, 2]))
    fs.writeFileSync(path.join(h.dir, 'outside.txt'), '界面不应出现的外部正文')
    fs.symlinkSync(path.join(h.dir, 'outside.txt'), path.join(tree, 'outside'))
    await w.command('refresh')

    win = new BrowserWindow({
      width: 1360, height: 860, show: false,
      webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
        contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    })
    ipcMain.on('command', command)
    let holdReads = false
    const held = []
    w.child.on('message', (m) => {
      if (holdReads && m.files?.kind === 'read') return held.push(m)
      if (!win.isDestroyed() && (m.files || m.data)) win.webContents.send('projection', m)
    })
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    const js = (expr) => win.webContents.executeJavaScript(expr, true)
    async function see(expr) {
      for (let i = 0; i < 300; i++) {
        if (await js('Boolean(' + expr + ')')) return
        await wait(25)
      }
      assert.fail('等待界面超时 ' + expr)
    }
    const click = async (expr) => {
      await see(expr)
      await js('(' + expr + ').click()')
    }
    const node = (name) => 'Array.from(document.querySelectorAll(".tree button")).find(b => b.title === ' + JSON.stringify(name) + ')'
    const draft = 'document.querySelector(".composer textarea")'
    const text = 'document.querySelector("dialog .filetext pre:last-child")?.textContent'
    const close = async () => {
      await click('document.querySelector(\'dialog button[aria-label="关闭"]\')')
      await see('!document.querySelector("dialog")')
    }
    await see(draft)
    await js(draft + '.focus()')
    await win.webContents.insertText('请核对')
    await click('document.querySelector("[aria-label=展开右栏]")')
    await click('Array.from(document.querySelectorAll(".panel nav button")).find(b => b.textContent === "文件")')
    await click(node('资料'))
    await click(node(long))
    await see(text + ' === "第一行\\n第二行"')
    assert.equal(await js('document.querySelector("dialog h2").textContent'), long)
    await click('document.querySelector("dialog button.primary")')
    const expected = '请核对 `' + long + '` '
    await see(draft + '.value === ' + JSON.stringify(expected))
    assert.ok(await js('document.activeElement === ' + draft))
    console.log('中文长路径预览、相对路径追加和输入框焦点通过')

    await click(node('orders.csv'))
    await see(text + '?.includes("A001")')
    assert.ok(!(await js(text)).includes('第一行'))
    // 等真实调度器重读，但先不投递结果，核对等待期间不能引用旧文件。
    holdReads = true
    fs.unlinkSync(path.join(tree, 'orders.csv'))
    await w.command('refresh')
    await until(() => held.length)
    await see(node('orders.csv') + '?.disabled')
    assert.match(await js(node('orders.csv') + '.textContent'), /删除/)
    await see('document.querySelector("dialog .muted")?.textContent.includes("正在读取")')
    assert.equal(await js(text), undefined)
    assert.equal(await js('document.querySelectorAll("dialog .actions button").length'), 0)
    holdReads = false
    for (const reply of held) win.webContents.send('projection', reply)
    for (const [name, reason] of [['orders.csv', '文件不存在'], ['outside', '符号链接指向工作树外'], ['data.bin', '二进制文件']]) {
      if (name !== 'orders.csv') await click(node(name))
      await see('document.querySelector("dialog .conflict")?.textContent.includes(' + JSON.stringify(reason) + ')')
      assert.equal(await js(text), undefined)
      assert.doesNotMatch(await js('document.querySelector("dialog").innerText'), /A001|界面不应出现的外部正文|在对话里提到它|看改动/)
      await close()
      assert.equal(await js(draft + '.value'), expected)
    }
    assert.ok(fs.existsSync(path.join(repo, 'orders.csv')))
    assert.deepEqual(sends, [])
    assert.equal(w.task().operations.length, 0)
    console.log('切换文件、预览中删除、越界链接与二进制提示通过，零发送')

    // 暂扣有效的预览结果，模拟读取途中断开。主进程在失联后不会再回复文件查询。
    held.length = 0
    holdReads = true
    await click(node(long))
    await until(() => held.length > 0)
    assert.equal(held[0].files.content, '第一行\n第二行')
    await see('document.querySelector("dialog .muted")?.textContent.includes("正在读取")')
    const count = reads
    win.webContents.send('projection', { lost: true })
    await see('document.querySelector("main")?.textContent.includes("调度失联")')
    assert.match(await js('document.querySelector("dialog").innerText'), /调度失联.*重开/)
    for (const reply of held) win.webContents.send('projection', reply)
    await js('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    assert.doesNotMatch(await js('document.querySelector("dialog").innerText'), /正在读取|第一行|在对话里提到它|看改动/)
    await close()
    assert.match(await js('document.querySelector(".explorer").innerText'), /调度失联/)
    assert.equal(await js('document.querySelectorAll(".explorer button:enabled").length'), 0)
    for (const name of ['概况', '文件']) {
      await click('Array.from(document.querySelectorAll(".panel nav button")).find(b => b.textContent === "' + name + '")')
    }
    await see('document.querySelector(".explorer")')
    assert.doesNotMatch(await js('document.querySelector(".explorer").innerText'), /正在读取/)
    assert.equal(reads, count)
    assert.equal(await js(draft + '.value'), expected)
    assert.deepEqual(sends, [])
    console.log('失联后不采用迟到的预览，切回文件页不再请求，保留对话草稿')
  } finally {
    ipcMain.off('command', command)
    if (win && !win.isDestroyed()) win.destroy()
    for (const fn of cleanup) await fn()
  }
}).then(() => app.exit(0), (error) => {
  console.error(error)
  app.exit(1)
})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
