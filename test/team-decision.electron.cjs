// 构建后运行 node_modules/.bin/electron test/team-decision.electron.cjs。
// 只回放虚构协作任务，所有命令留在测试主进程，不启动调度器。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-team-decision-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const executor = { kind: 'cli', tool: 'codex', cliId: 'codex' }

const actions = {
  accept: '确认验收', close: '终止任务', 'confirm-node': '核对 ·', 'restart-flow': '退回返工', 'flow-close': '终止任务',
}
const reason = '补充测试结果，再交付。'
function sample(flow) {
  const nodes = [
    { id: 'work', title: '实施', kind: 'step', roles: ['dev'], needs: [] },
    { id: 'check', title: '核对文件', kind: 'approval', roles: [], needs: ['work'] },
    { id: 'finish', title: '验收', kind: 'approval', roles: [], needs: ['check'] },
  ]
  const team = { at: 1, limit: 2, people: [{ id: 'd', role: 'dev', title: '开发', access: 'write' }],
    flow: flow ? { version: 1, title: '交付', nodes, resets: [], approvals: [] } : undefined }
  const task = {
    id: 'parent', type: 'repo', team, rev: 7, title: '核对交付', repo: {}, events: [], operations: [{ id: 'op', ended: 3 }],
    versions: [{ hash: '1111222233334444', diff: [] }], conditions: [], results: [], evidence: [], decisions: [],
  }
  const view = {
    id: task.id, rev: 'first', stage: flow ? '' : 'accept', round: 1, status: '待审批', label: '待核对',
    turns: [{ id: 'op', task: task.id, role: 'dev', node: flow ? 'work' : undefined, at: 2,
      round: 1, version: 1, verdict: '交付', summary: '已核对' }],
    ...(flow ? { gate: 'check', back: true, rows: [
      { id: 'work', status: 'done' }, { id: 'check', status: 'approval' }, { id: 'finish', status: 'blocked' },
    ] } : {}),
  }
  return { task, view }
}

async function check(theme, action, stage) {
  const small = theme === 'ink'
  const win = new BrowserWindow({ show: false, width: small ? 720 : 1280, height: small ? 520 : 800, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  const requests = []
  let serial = 0
  const flow = !['accept', 'close'].includes(action)
  const initial = sample(flow)
  if (stage === 'message') {
    Object.assign(initial.view.turns[0], { kind: 'dev', verdict: '提问', phase: '正常退出' })
    Object.assign(initial.view, { gate: undefined, write: true, next: [{ node: 'work', role: 'dev', retry: true }] })
    initial.view.rows[0].status = 'retry'
  }
  const project = ({ task, view } = initial, extra = {}, id) => wc.send('projection', { id, data: {
    serial: ++serial, epoch: 1, tasks: [task], teams: [view], settings: { theme, executor, profiles: [] }, ...extra,
  } })
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') project()
    if (req.type === 'team') requests.push(req)
  }
  ipcMain.on('command', command)
  const run = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')', true)
  const frame = () => run(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))
  const until = async fn => {
    for (let i = 0; i < 160; i++) {
      if (await fn()) return
      await wait(25)
    }
    assert.fail('等待超时 ' + fn)
  }
  const click = async (selector, label) => {
    await until(() => run((s, l) => [...document.querySelectorAll(s)].some(b => !b.disabled && b.textContent.includes(l)), selector, label))
    await run((s, l) => [...document.querySelectorAll(s)].find(b => !b.disabled && b.textContent.includes(l)).click(), selector, label)
    await frame()
  }
  try {
    await win.loadFile(path.resolve(__dirname, '../dist/index.html'))
    if (small) await click('.mobile', '')
    await click('[data-section=teams]', '任务')
    if (stage === 'message') {
      const field = '[aria-label="本批补充"]'
      const read = () => run(s => document.querySelector(s)?.value, field)
      await run(s => document.querySelector(s).focus(), field)
      await wc.insertText('请保留空白备注行')
      await frame()
      assert.equal(await read(), '请保留空白备注行')
      if (small) await click('.mobile', '')
      await click('[data-section=agents]', '成员')
      if (small) await click('.mobile', '')
      await click('[data-section=teams]', '任务')
      assert.equal(await read(), '请保留空白备注行')
      project({ task: initial.task, view: { ...initial.view, round: 2 } })
      await frame()
      assert.equal(await read(), '')
      project(initial)
      await frame()
      assert.equal(await read(), '请保留空白备注行')
      assert.deepEqual(requests, [])
      return
    }
    if (action === 'restart-flow' && stage === 'refresh') {
      await click('.review-delivery','核对交付')
      await run(() => document.querySelector('[aria-label=补充返工意见]').focus())
      await wc.insertText('待提交的批注')
      await click('.delivery .actions button','关闭')
      await click('.review-delivery','核对交付')
      assert.equal(await run(() => document.querySelector('[aria-label=补充返工意见]').value),'待提交的批注')
      await click('.delivery .actions button','关闭')
    }
    if (action === 'restart-flow' && stage === 'version') {
      await click('.review-delivery', '核对交付')
      await run(() => document.querySelector('[aria-label=补充返工意见]').focus())
      await wc.insertText('核对新增备注列')
      await click('.delivery .primary', '预览批量返工')
      await until(() => run(() => !!document.querySelector('[aria-label=返工要求]')))
      assert.match(await run(() => document.querySelector('[aria-label=返工要求]').value), /第 1 轮 · v1.1.*\n.*核对新增备注列/)
      await click('dialog .actions button', '取消')
      assert.equal(requests.length, 0)
      await click('.review-delivery', '核对交付')
      const drift = structuredClone(initial)
      drift.task.versions.push({hash:'different',diff:[]})
      project(drift)
      await until(() => run(() => !!document.querySelector('.delivery [role=alert]')))
      assert.ok(await run(() => document.querySelector('.delivery .primary').disabled))
      await click('.delivery button', '清空旧批注')
      await click('.delivery .actions button', '关闭')
      project()
      await frame()
    }
    await click('.tc-detail button', actions[action])
    await until(() => run(() => !!document.querySelector('dialog[open]')))
    if (action === 'restart-flow') {
      await run(() => document.querySelector('dialog textarea').focus())
      if (stage === 'paste') {
        const limit = reason.padEnd(998, '甲') + '🔎'
        const full = limit + '，只读复核'
        await wc.insertText(full)
        await frame()
        await run(() => document.querySelector('dialog .primary').click())
        await frame()
        assert.equal(requests.length, 0, '不应提交截短的返工要求')
        assert.ok(await run(value => {
          const d = document.querySelector('dialog')
          const field = d.querySelector('textarea')
          field.focus()
          field.select()
          return field.value === value && field.getAttribute('aria-invalid') === 'true' &&
            d.querySelector('.primary').disabled && d.querySelector('[role=alert]')?.innerText.includes('1000') &&
            d.scrollWidth <= d.clientWidth + 1
        }, full))
        await wc.insertText(limit)
        await click('dialog .primary', '')
        await until(() => requests.length > 0)
        assert.deepEqual(requests.map(r => [r.action, r.teamRev, r.text]), [[action, 'first', limit]])
        return
      }
      await wc.insertText(reason)
    }
    await until(() => run(() => !!document.querySelector('dialog .primary:enabled')))
    const next = structuredClone(initial)
    if (stage === 'hash') next.task.versions[0].hash = 'aaaa222233334444'
    if (stage === 'closed') next.task.team.closed = { at: 5, version: 1, hash: next.task.versions[0].hash, accepted: false }
    if (stage === 'version') {
      next.task.versions.push({ hash: '2222333344445555', diff: [] })
      next.view.rev = 'changed'
    }
    if (stage === 'round') next.view.round++
    if (stage === 'rev' || stage === 'restore') next.view.rev = 'changed'
    if (stage === 'node') next.view.gate = 'finish'
    if (stage === 'stage') next.view.stage = 'repair'
    if (stage === 'back') next.view.back = false
    if (stage === 'lost') wc.send('projection', { lost: true })
    else project(next, stage === 'outage' ? { outage: '数据库不可写' } : {})
    await frame()
    if (stage === 'restore' || stage === 'outage') {
      project()
      await frame()
    }
    const state = await run(() => {
      const d = document.querySelector('dialog[open]')
      if (!d) return null
      const field = d.querySelector('textarea')
      field?.focus()
      field?.select()
      const copy = field?.readOnly && document.activeElement === field && field.selectionEnd === field.value.length
      const result = { text: d.textContent, copy, value: field?.value, overflow: d.scrollWidth - d.clientWidth }
      const confirm = d.querySelector('.primary')
      confirm?.click()
      confirm?.click()
      return result
    })
    await frame()
    if (stage === 'refresh') {
      await until(() => requests.length > 0)
      assert.deepEqual(requests.map(r => [r.action, r.teamId, r.teamRev]),
        [[action === 'flow-close' ? 'close' : action, 'parent', 'first']])
      assert.ok(state.text.includes('第 1 轮') && state.text.includes('v1.1') && state.text.includes('111122223333'))
      if (action === 'confirm-node') assert.equal(requests[0].node, 'check')
      if (action === 'restart-flow') {
        assert.equal(requests[0].text, reason)
        const done = structuredClone(initial)
        done.view.round = 2
        done.view.rev = 'next'
        done.task.versions.push({ hash:'new-delivery', diff:[] })
        project(done, {}, requests[0].id)
        await frame()
        await click('.review-delivery','核对交付')
        assert.ok(await run(() => !document.querySelector('.delivery [role=alert]') &&
          document.querySelector('[aria-label=补充返工意见]').value === ''))
      }
      return
    }
    assert.deepEqual(requests.map(r => [r.action, r.teamRev, r.node]), [], '旧确认不能提交给新状态')
    if (stage !== 'lost') {
      assert.match(state?.text ?? '', /已失效/)
      assert.ok(state.text.includes('v1.1') && state.text.includes('111122223333'))
    }
    if (action === 'restart-flow') {
      assert.equal(state?.value, reason)
      assert.ok(state.copy && state.overflow <= 1)
      assert.match(state.text, /复制/)
    }
    if (state) {
      await run(() => document.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true })))
      await frame()
      assert.ok(await run(() => !document.querySelector('dialog[open]')))
    }
    if (stage === 'version') {
      await click('.tc-detail button', actions[action])
      const fresh = await run(() => document.querySelector('dialog[open]').textContent)
      assert.ok(fresh.includes('v1.2') && fresh.includes('222233334444'))
      if (action === 'restart-flow') {
        assert.equal(await run(() => document.querySelector('dialog textarea').value), '')
        await run(() => document.querySelector('dialog textarea').focus())
        await wc.insertText('重新核实第二版')
      }
      await click('dialog .primary', '')
      await until(() => requests.length > 0)
      assert.deepEqual(requests.map(r => r.teamRev), ['changed'])
    }
  } finally {
    ipcMain.off('command', command)
    win.destroy()
  }
}

app.whenReady().then(async () => {
  session.defaultSession.enableNetworkEmulation({ offline: true })
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !['file:', 'data:'].includes(new URL(d.url).protocol) }))
  ipcMain.handle('account', () => ({}))
  const failures = []
  for (const theme of ['blade', 'ink']) for (const action of Object.keys(actions)) {
    const stages = ['rev', 'version', 'hash', 'round', 'restore', 'refresh', 'lost', 'outage', 'closed']
    if (action === 'accept') stages.push('stage')
    if (action === 'confirm-node') stages.unshift('message', 'node')
    if (action === 'restart-flow') stages.push('node', 'back', 'paste')
    for (const stage of stages) {
      try {
        await check(theme, action, stage)
        console.log(theme, action, stage, '通过')
      } catch (error) {
        console.error(theme, action, stage, error.message)
        failures.push([theme, action, stage])
      }
    }
  }
  assert.deepEqual(failures, [])
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
