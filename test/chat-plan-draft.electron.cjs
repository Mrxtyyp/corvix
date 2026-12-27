// 只把重试成功和明确拒绝交给临时调度器。其余情况在本地模拟投影，不启动真实模型。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-chat-plan-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, temp)
app.setAppLogsPath(temp)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }))

async function check(theme) {
  const { harness, makeRepo } = await import('./helpers/harness.mjs')
  const cleanup = []
  const t = { after: fn => cleanup.unshift(fn) }
  const repo = makeRepo(t)
  const h = harness(t, { env: { ELECTRON_RUN_AS_NODE: '1', CORVIX_USER_PATH: '/usr/bin:/bin', CORVIX_CLAUDE_PATH: '/dev/null' } })
  const w = h.launch()
  const small = theme === 'ink'
  const win = new BrowserWindow({
    width: small ? 720 : 1200, height: small ? 520 : 800, useContentSize: true, show: false,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  })
  const wc = win.webContents
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  async function until(fn, label = '') {
    for (let i = 0; i < 200; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('等待超时 ' + (label || fn))
  }
  async function click(selector) {
    await until(() => run(s => !!document.querySelector(s + ':enabled'), selector), selector)
    await run(s => document.querySelector(s).click(), selector)
    await frame()
  }
  const submit = 'dialog .actions .primary'
  const requests = []
  let data
  let card
  const post = msg => {
    if (card && msg.data?.chat) {
      const chat = msg.data.chat
      msg = { ...msg, data: { ...msg.data, chat: { ...chat, items: [card, ...chat.items] } } }
    }
    wc.send('projection', msg)
  }
  const command = (event, req) => {
    if (event.sender !== wc) return
    if (req.type === 'read') return post({ data })
    if (!['canvas', 'skills'].includes(req.type)) requests.push(req)
  }
  async function press(text) {
    await until(() => run(label => {
      const b = [...document.querySelectorAll('button:enabled')].find(b => b.textContent.trim() === label)
      b?.click()
      return !!b
    }, text), text)
    await frame()
  }
  async function fill(values) {
    await run(list => {
      const inputs = [...document.querySelectorAll('dialog input[type=text],dialog textarea')]
      if (inputs.length !== list.length) throw Error('字段数量不符')
      for (const [i, f] of inputs.entries()) {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), 'value').set.call(f, list[i])
        f.dispatchEvent(new Event('input', { bubbles: true }))
      }
    }, values)
    await frame()
  }
  const fields = () => run(() => {
    const d = document.querySelector('dialog[open]')
    if (!d) return null
    const inputs = [...d.querySelectorAll('input[type=text],textarea')]
    const copy = inputs.every(f => {
      f.focus()
      f.select()
      return f.readOnly && document.activeElement === f && f.selectionEnd === f.value.length
    })
    return { values: inputs.map(f => f.value), copy, submit: !!d.querySelector('.actions .primary:enabled'),
      change: !!d.querySelector('.planstep button:enabled, .conditions button:enabled, .more:enabled'),
      alert: d.querySelector('[role=alert]')?.innerText ?? '', overflow: d.scrollWidth - d.clientWidth }
  })
  const step = { title: '分组核对', goal: '比对数据', conditions: [{ id: 'C1', text: '结果一致' }] }
  const proposal = { id: 'proposal', kind: 'assistant', text: '建议分两步', at: Date.now(), plan: { steps: [step] } }
  const condition = '检查输出'
  async function scenario(kind, stage) {
    requests.length = 0
    data = structuredClone(w.data)
    const task = data.tasks.find(t => t.id === data.selected)
    const goal = kind === 'goal'
    const long = '"'.repeat(2000)
    const lines = Array(10).fill('\\'.repeat(300))
    const draft = goal ? ['  本轮目标  ', condition] : [' 第一步 ', ' 本轮目标 ', '\n ' + condition + '\n']
    card = kind === 'card' ? proposal : null
    if (stage === 'oversize-card') card = { ...proposal, plan: { steps: Array(12).fill({
      ...step, goal: long, conditions: lines.map((text, i) => ({ id: 'C' + (i + 1), text })),
    }) } }
    if (stage === 'kept') task.plan = [{ ...step, id: 'S1', status: 'doing' }, { ...step, id: 'S2', status: 'todo' }]
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) await click('[aria-label=展开右栏]')
    await until(() => run(() => !!document.querySelector('.panel nav button')))
    await frame()
    if (stage === 'direct') {
      const selector = '.plan .actions .primary'
      await until(() => run(s => !!document.querySelector(s + ':enabled'), selector))
      await run(s => { const b = document.querySelector(s); b.click(); b.click() }, selector)
      await frame()
      assert.equal(requests.length, 1, '直接采用只能提交一次')
      const [req] = requests
      assert.deepEqual([req.type, req.from], ['chat-plan', card.id])
      await w.command('read')
      await frame()
      assert.equal(await run(() => !!document.querySelector('.plan .actions button:enabled')), false)
      post({ id: req.id, error: '请重新核对计划', data: { ...w.data, serial: w.data.serial + 1 } })
      await frame()
      assert.match(await run(() => document.querySelector('.plan [role=alert]')?.innerText ?? ''), /请重新核对计划/)
      await click(selector)
      await until(() => requests.length === 2)
      assert.notEqual(requests[1].id, req.id)
      return
    }
    if (stage === 'oversize-card') {
      await press('采用这个计划')
      assert.equal(requests.length, 0)
      assert.match(await run(() => document.body.innerText), /太长|过长|超出/)
      return
    }
    if (card) await press('先修改')
    else if (goal) await press(task.conditions?.length ? '修改目标和条件' : '写目标和验收条件')
    else {
      await press(task.plan?.length ? '调整后面的步骤' : '自己写计划')
      if (stage !== 'kept' && !task.plan?.length) await press('添加一步')
    }
    if (stage === 'kept') {
      assert.deepEqual((await fields()).values, [step.title, step.goal, step.conditions[0].text])
      assert.ok(await run(() => !!document.querySelector('dialog [aria-label="第 2 步标题"]')))
    }
    if (stage === 'oversize') {
      for (let i = 1; i < (goal ? 10 : 12); i++) await press(goal ? '添加条件' : '添加一步')
      const values = goal ? [long, ...lines] : Array(12).fill(['一步', long, lines.join('\n')]).flat()
      await fill(values)
      await click(submit)
      assert.equal(requests.length, 0, '超长请求不能交给主进程静默丢弃')
      const d = await fields()
      assert.ok(d && d.change && !d.copy && d.values.every((v, i) => v === values[i]))
      assert.match(d.alert, /太长|过长|超出/)
      // 在完整消息的长度边界上多放一个引号。它在原文中占一个位置，转义后占两个。
      const boundary = goal ? 8192 : 65536
      const header = { protocol: 1, id: '0'.repeat(36), type: goal ? 'chat-conditions' : 'chat-plan',
        epoch: data.epoch, task: task.id, rev: task.rev, version: task.versions.length }
      function sample(extra) {
        function field(n) {
          const count = Math.min(extra, n)
          extra -= count
          return '"'.repeat(count) + '字'.repeat(n - count)
        }
        function entry() {
          return { goal: field(2000), conditions: Array.from({ length: 10 }, () => field(300)) }
        }
        const steps = goal ? [] : Array.from({ length: 12 }, () => ({ title: '一步', ...entry() }))
        const input = goal ? entry() : { steps }
        return { size: JSON.stringify({ ...header, ...input }).length,
          fields: goal ? [input.goal, ...input.conditions] : steps.flatMap(s => [s.title, s.goal, s.conditions.join('\n')]) }
      }
      const delta = boundary - sample(0).size
      await fill(sample(delta + 1).fields)
      await click(submit)
      assert.equal(requests.length, 0)
      await fill(sample(delta).fields)
      assert.equal((await fields()).alert, '', '修改后应清除上次错误')
      await click(submit)
      await until(() => requests.length === 1)
      assert.equal(JSON.stringify(requests[0]).length, boundary)
      return
    }
    if (stage === 'paste') {
      const texts = goal ? ['目'.repeat(2001), '条'.repeat(301)] : ['标'.repeat(81), '目'.repeat(2001), '条'.repeat(301)]
      for (const [i, value] of texts.entries()) {
        await run(i => {
          const f = document.querySelectorAll('dialog input[type=text],dialog textarea')[i]
          f.focus()
          f.select()
        }, i)
        await wc.insertText(value)
      }
      await frame()
      const d = await fields()
      assert.deepEqual(d.values.map(x => x.length), texts.map(x => x.length), '保留长输入')
      assert.ok(!d.submit && !requests.length)
      assert.match(d.alert, /2000|300|80/)
      await fill(draft)
      assert.ok((await fields()).submit)
      return
    }
    if (stage === 'timeout') await run(() => {
      const later = window.setTimeout.bind(window)
      window.setTimeout = (fn, ms, ...args) => ms === 30000 ? (window.expire = fn, 0) : later(fn, ms, ...args)
    })
    await fill(draft)
    assert.deepEqual((await fields()).values, draft)
    const idle = ['history', 'inactive', 'revised', 'newer', 'switch', 'cancel', 'lost-before'].includes(stage)
    const send = async () => {
      await until(() => run(s => !!document.querySelector(s + ':enabled'), submit))
      await run((s, double) => { const b = document.querySelector(s); b.click(); if (double) b.click() }, submit, stage === 'lost')
      await frame()
      assert.equal(requests.length, 1)
      const req = requests[0]
      assert.deepEqual([req.type, req.task, req.rev], [goal ? 'chat-conditions' : 'chat-plan', task.id, task.rev])
      if (goal) assert.deepEqual([req.goal, req.conditions], ['本轮目标', [condition]])
      else {
        assert.equal(req.from, card?.id)
        assert.equal(req.steps.length, 1)
        const entry = req.steps[0]
        assert.deepEqual([entry.title.trim(), entry.goal.trim(), entry.conditions], ['第一步', '本轮目标', [condition]])
      }
      return req
    }
    const req = idle ? undefined : await send()
    const update = (extra = {}, msg = {}) => post({ ...msg, data: { ...data, serial: ++data.serial, ...extra } })
    if (stage === 'cancel' || stage === 'switch') {
      if (stage === 'cancel') await run(() => document.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true })))
      else {
        const other = { ...task, id: 'other', title: '另一个任务' }
        update({ selected: other.id, tasks: [task, other] })
      }
      await frame()
      assert.equal(await fields(), null)
      assert.equal(requests.length, 0)
      return
    }
    if (stage === 'reject') {
      let refusal
      const receive = msg => { if (msg.id === req.id) refusal = msg.error }
      w.child.on('message', receive)
      try {
        w.child.send({ ...req, epoch: req.epoch - 1 })
        await until(() => !!refusal)
        assert.match(refusal, /视图已切换/)
      } finally { w.child.off('message', receive) }
      await frame()
      const d = await fields()
      assert.deepEqual(d?.values, draft, '明确拒绝后保留原文')
      assert.ok(d.submit && d.change && !d.copy)
      assert.match(d.alert, /视图已切换/)
      const next = [...draft]
      next[goal ? 0 : 1] = '修改后的目标'
      await fill(next)
      await click(submit)
      await until(() => requests.length === 2)
      assert.notEqual(requests[1].id, req.id)
      await w.command('read')
      await frame()
      assert.ok((await fields())?.copy)
      await run(() => {
        document.querySelector('dialog [aria-label=关闭]').click()
        document.querySelector('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }))
      })
      await frame()
      assert.ok(await fields(), '成功回执前不能关闭')
      w.child.send(requests[1])
      await until(() => w.task().rev > task.rev)
      await until(() => run(() => !document.querySelector('dialog')))
      assert.equal(goal ? w.task().goal : w.task().plan[0].goal, '修改后的目标')
      if (card) assert.equal(w.task().chat.planFrom, card.id)
      assert.equal(requests.length, 2)
      return
    }
    if (stage === 'timeout') await run(() => window.expire())
    else if (stage === 'history') update({ history: 1 })
    else if (stage === 'inactive') { task.readOnly = true; update() }
    else if (stage === 'revised') { task.versions.at(-1).hash += '1'; update() }
    else if (stage === 'newer') update({ chat: { ...data.chat, items: [{ ...card, id: 'next' }] } })
    else if (stage === 'outage') update({ outage: '测试档暂不可用' })
    else if (stage === 'missing') update({}, { id: req.id })
    else if (stage === 'no-data') post({ id: req.id, error: '未能确认' })
    else if (stage === 'stale' || stage === 'different' || stage === 'kept') {
      const before = data.serial
      update()
      await frame()
      assert.ok((await fields())?.copy)
      task.rev++
      const text = stage === 'different' ? '另一条条件' : condition
      const saved = { title: '第一步', goal: '本轮目标', conditions: [{ id: 'C1', text }] }
      if (goal) {
        task.goal = saved.goal
        task.conditions = saved.conditions
        const v = task.versions.at(-1)
        task.versions.push({ ...v, criteria: v.criteria + 1 })
      } else task.plan = [...(task.plan ?? []).filter(s => s.status !== 'todo'), { ...saved, id: 'S3', status: 'todo' }]
      update(stage === 'stale' ? { serial: before } : {}, { id: req.id })
      if (stage === 'kept') {
        await until(() => run(() => !document.querySelector('dialog')))
        return
      }
    } else post({ lost: true })
    await frame()
    const d = await fields()
    assert.deepEqual(d?.values, draft, '状态变化时原稿可找回')
    assert.ok(d.copy && !d.submit && !d.change && d.overflow <= 1, JSON.stringify({ ...d, values: undefined }))
    assert.match(d.alert, /复制/)
    if (stage === 'lost' || stage === 'outage' || stage === 'timeout') {
      update({}, { id: req.id, error: '迟到的拒绝' })
      await frame()
      assert.ok((await fields())?.copy)
    }
    await click('dialog [aria-label=关闭]')
    assert.equal(await fields(), null)
    assert.equal(requests.length, idle ? 0 : 1)
  }
  try {
    await w.ready()
    await w.command('settings', { action: 'set-theme', theme })
    await w.command('open-repo', { path: repo })
    await w.command('new', { item: 'chat', path: repo })
    w.child.on('message', post)
    ipcMain.on('command', command)
    const failures = []
    for (const kind of ['goal', 'plan', 'card']) {
      const stages = kind === 'card' ? ['newer', 'direct', 'oversize-card', 'reject'] : [
        'lost-before', 'lost', 'outage', 'history', 'inactive', 'revised', 'stale', 'missing',
        'no-data', 'different', 'switch', 'cancel', 'oversize', 'paste', 'timeout', ...(kind === 'plan' ? ['kept'] : []), 'reject',
      ]
      for (const stage of stages) {
        try {
          await scenario(kind, stage)
          console.log(theme, kind, stage, '通过')
        } catch (e) {
          console.error(theme, kind, stage, e.message.slice(0, 180))
          failures.push([kind, stage])
        }
      }
    }
    assert.deepEqual(failures, [])
  } finally {
    ipcMain.off('command', command)
    w.child.off('message', post)
    win.destroy()
    for (const fn of cleanup) await fn()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  for (const theme of ['blade', 'ink']) await check(theme)
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
