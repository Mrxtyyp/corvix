// 构建后用 Electron 运行。只改临时测试库，重启调度器后从实际投影读取。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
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

function seed(root, task, size) {
  const db = new DatabaseSync(path.join(root, 'state.db'))
  try {
    const start = db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM chat WHERE task=?').get(task).n
    const add = db.prepare('INSERT INTO chat(task,seq,id,at,kind,body) VALUES(?,?,?,?,?,?)')
    db.exec('BEGIN')
    for (let i = 1; i <= size; i++) {
      const role = i % 2 ? 'user' : 'assistant'
      const content = '样例消息 ' + i + ' ' + '核对验收条件与边界。'.repeat(24)
      add.run(task, start + i, 'demo-' + i, 1700000000000 + i, role, JSON.stringify({ role, content }))
    }
    db.exec('COMMIT')
    return start + size
  } finally {
    db.close()
  }
}

// 只在 --heap 和 --hour 模式采样。每次采完即断开调试器，避免跨阶段保留节点引用。
async function sampleHeap(wc) {
  const client = wc.debugger
  client.attach()
  try {
    const used = async () => Math.round((await client.sendCommand('Runtime.getHeapUsage')).usedSize / 1024)
    const beforeKiB = await used()
    await client.sendCommand('HeapProfiler.collectGarbage')
    const afterKiB = await used()
    const { nodes, jsEventListeners } = await client.sendCommand('Memory.getDOMCounters')
    await client.sendCommand('DOM.enable')
    const { detachedNodes } = await client.sendCommand('DOM.getDetachedDomNodes')
    return { beforeKiB, afterKiB, nodes, jsEventListeners, detachedTrees: detachedNodes.length }
  } finally {
    client.detach()
  }
}

async function measure(size, { repeat = false, fixed = false, reopen = false, heap = false, hour = false } = {}) {
  const { harness, makeRepo } = await import('./helpers/harness.mjs')
  const cleanup = []
  const t = { after: fn => cleanup.unshift(fn) }
  const h = harness(t, { env: { ELECTRON_RUN_AS_NODE: '1' } })
  let win, reads = 0, sends = 0
  const command = (e, req) => {
    if (!win || win.isDestroyed() || e.sender !== win.webContents) return
    if (req.type === 'read') {
      reads++
      e.sender.send('projection', { data: worker.data })
    }
    if (req.type === 'chat-send') sends++
  }
  let worker = h.launch()
  try {
    const repo = makeRepo(t)
    await worker.ready()
    await worker.command('open-repo', { path: repo })
    await worker.command('new', { item: 'chat', path: repo })
    await worker.command('chat-grant', { bind: worker.data.chatTarget.bind })
    const task = worker.task().id
    await worker.close()
    const count = seed(h.root, task, size)
    const start = performance.now()
    worker = h.launch()
    await worker.ready()
    const ready = performance.now()
    const chat = worker.data.chat
    assert.equal(chat.task, task)
    assert.equal(chat.items.at(-1).id, 'demo-' + size)
    assert.equal(chat.items.length, Math.min(count, 300))
    assert.equal(chat.earlier, count - chat.items.length)
    ipcMain.on('command', command)
    const openWindow = async () => {
      win = new BrowserWindow({ width: 1280, height: 810, useContentSize: true, show: false, webPreferences })
      await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
      return win.webContents
    }
    let wc = await openWindow()
    const js = expr => wc.executeJavaScript(expr, true)
    const frame = check => js(`new Promise((resolve, reject) => {
      let tries = 180
      function next() {
        if (${check}) requestAnimationFrame(() => resolve(true))
        else if (--tries) requestAnimationFrame(next)
        else reject(Error('未观察到界面变化'))
      }
      requestAnimationFrame(next)
    })`)
    const talk = 'document.querySelector(".talk")'
    const draft = 'document.querySelector(".composer textarea")'
    await frame(`${draft} && ${talk}?.lastElementChild?.textContent.includes("样例消息 ${size} ")`)
    const shown = performance.now()
    assert.ok(await js(`${talk}.scrollHeight - ${talk}.clientHeight - ${talk}.scrollTop < 2`))
    if (chat.earlier) assert.ok(await js(`${talk}.firstElementChild.textContent.includes("更早的 ${chat.earlier} 条")`))
    const workingSet = () => app.getAppMetrics().find(m => m.pid === wc.getOSProcessId()).memory.workingSetSize
    const memory = workingSet()
    const samples = [memory]
    const phases = []
    const rounds = hour ? 3600 : repeat ? 1800 : 10
    const record = async phase => {
      const state = await js(`({
        elements: document.getElementsByTagName('*').length,
        messages: ${talk}.querySelectorAll('.bubble').length,
        draftLength: ${draft}.value.length
      })`)
      assert.equal(state.messages, chat.items.length)
      const sample = { phase, rendererKiB: workingSet(), ...state, ...(heap ? await sampleHeap(wc) : {}) }
      phases.push(sample)
      if (hour) console.log(phase, Math.round((performance.now() - shown) / 1000), '秒', sample.afterKiB, 'KiB', sample.detachedTrees, '棵脱离文档的节点树')
    }
    if (repeat) await record('initial')
    const scroll = [], input = []
    await js(draft + '.focus()')
    for (let i = 0; i < rounds + 2; i++) {
      const up = i % 2 === 0
      const from = performance.now()
      await js(talk + '.scrollTop = ' + (up ? '0' : talk + '.scrollHeight'))
      await frame(talk + '.scrollTop ' + (up ? '=== 0' : '> 0'))
      const scrolled = performance.now()
      if (fixed) await js(draft + '.select()')
      const moved = performance.now()
      const character = fixed && !up ? '试' : '测'
      await wc.insertText(character)
      await frame(fixed ? `${draft}.value === "${character}"` : `${draft}.value === "测".repeat(${i + 1})`)
      if (i >= 2) {
        scroll.push(scrolled - from)
        input.push(performance.now() - moved)
        if (repeat && input.length % 100 === 0) samples.push(workingSet())
        // 长时组每轮至少约一秒。等待和采样不计入交互耗时。
        if (hour) await new Promise(resolve => setTimeout(resolve, Math.max(0, 1000 - (performance.now() - from))))
        if (heap && input.length % 300 === 0 && input.length < rounds) await record('round-' + input.length)
      }
    }
    assert.ok(reads > 0)
    assert.equal(sends, 0)
    if (reopen) {
      const send = 'document.querySelector(".composer .send")'
      await frame(`!${send}.disabled`)
      // 模拟主进程在测试调度器退出后通知窗口。此时旧投影仍可读，草稿不能发出。
      await worker.close()
      wc.send('projection', { lost: true })
      await frame(`document.body.innerText.includes("调度失联") && ${send}.disabled`)
      await js(`${draft}.focus(); ${draft}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); ${send}.click()`)
      await frame(`${draft}.value === "测".repeat(12) && ${send}.disabled`)
      assert.equal(sends, 0)
      assert.equal(await js(`${talk}.querySelectorAll(".bubble").length`), chat.items.length)
      win.destroy()
      const priorReads = reads
      worker = h.launch()
      await worker.ready()
      assert.equal(worker.data.chat.task, task)
      assert.equal(worker.data.chat.earlier, chat.earlier)
      assert.deepEqual(worker.data.chat.items.map(item => item.id), chat.items.map(item => item.id))
      assert.ok(!worker.task().op)
      wc = await openWindow()
      await frame(`${draft} && ${talk}?.lastElementChild?.textContent.includes("样例消息 ${size} ")`)
      assert.ok(reads > priorReads)
      assert.equal(await js(`${talk}.querySelectorAll(".bubble").length`), chat.items.length)
      assert.ok(await js(`${talk}.firstElementChild.textContent.includes("更早的 ${chat.earlier} 条")`))
      assert.equal(await js('document.body.innerText.includes("调度失联")'), false)
      await js(draft + '.focus()')
      const before = await js(draft + '.value')
      await wc.insertText('新')
      await frame(`!${send}.disabled && ${draft}.value.length === ${before.length + 1}`)
      assert.equal(sends, 0)
      console.log('万条消息失联重开通过，原窗口禁止发送，新窗口恢复输入，零发送')
      return
    }
    const median = list => list.sort((a, b) => a - b)[Math.ceil(list.length / 2) - 1].toFixed(1)
    console.log({ size, earlier: chat.earlier, schedulerMs: (ready - start).toFixed(1),
      windowMs: (shown - ready).toFixed(1), rendererKiB: memory, scrollP50: median(scroll), inputP50: median(input) })
    if (repeat) {
      const idle = () => new Promise(resolve => setTimeout(resolve, 5000))
      await record('end')
      await idle()
      await record('idle')
      // 同一临时库反复重启，核对消息没有重复、丢失或意外发出。
      const ids = chat.items.map(item => item.id)
      const restarts = []
      for (let i = 0; i < 5; i++) {
        await worker.close()
        const at = performance.now()
        worker = h.launch()
        await worker.ready()
        restarts.push(Math.round(performance.now() - at))
        const next = worker.data.chat
        assert.equal(next.task, task)
        assert.equal(next.earlier, chat.earlier)
        assert.deepEqual(next.items.map(item => item.id), ids)
        assert.ok(!worker.task().op)
      }
      await record('restarted')
      await idle()
      await record('restarted-idle')
      assert.equal(await js(draft + '.value'), fixed ? '试' : '测'.repeat(input.length + 2))
      assert.equal(sends, 0)
      console.table(phases)
      console.log({ fixed, rounds: input.length, rendererSamplesKiB: samples, restartsMs: restarts, sends })
    }
  } finally {
    ipcMain.off('command', command)
    win?.destroy()
    for (const fn of cleanup) await fn()
  }
}

app.whenReady().then(async () => {
  offline()
  ipcMain.handle('account', () => ({}))
  if (process.argv.includes('--reopen')) await measure(10000, { reopen: true })
  else if (process.argv.includes('--hour')) await measure(10000, { repeat: true, heap: true, fixed: true, hour: true })
  else if (process.argv.includes('--heap')) await measure(10000, { repeat: true, heap: true, fixed: process.argv.includes('--fixed-draft') })
  else if (process.argv.includes('--fixed-draft')) await measure(10000, { repeat: true, fixed: true })
  else if (process.argv.includes('--repeat')) await measure(10000, { repeat: true })
  else for (const size of [100, 1000, 10000]) await measure(size)
}).finally(() => fs.rmSync(dir, { recursive: true, force: true })).then(() => app.exit(0), (err) => {
  console.error(err)
  app.exit(1)
})
