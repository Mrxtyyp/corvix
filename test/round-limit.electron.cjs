// 离线窗口回放：返工次数用完后的两个出口。数据全部虚构，命令只留在测试进程。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-round-limit-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const executor = { kind: 'cli', tool: 'codex', cliId: 'codex' }
const people = [['dev', '开发甲'], ['qa', '测试甲']].map(([role, title]) => ({ id: role, role, title, detail: 'a.example · m1', access: role === 'dev' ? 'write' : 'read' }))
async function check(theme, small) {
  const win = new BrowserWindow({ show: false, width: small ? 720 : 1280, height: small ? 520 : 800, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  const requests = []
  let serial = 0
  const profile = { id: 'p', name: '演示服务', baseUrl: 'https://a.example/v1', host: 'a.example', model: 'm1', keySet: true }
  const task = { id: 't', type: 'repo', team: { at: 1, limit: 0, people }, title: '核对交付', repo: {}, events: [],
    operations: [{ id: 'a', ended: 2 }, { id: 'b', ended: 3 }], versions: [{ hash: '11112222', diff: [] }] }
  const turn = { task: 't', at: 1, round: 1, version: 1, hash: '11112222', phase: '正常退出' }
  const dev = { ...turn, id: 'a', role: 'dev', kind: 'dev', verdict: '交付', summary: '完成' }
  const qa = { ...turn, id: 'b', role: 'qa', kind: 'check', verdict: '返工', summary: '顺序好像变了 ' + '长'.repeat(300) }
  const view = { id: 't', rev: 'one', stage: 'limit', capped: true, disputed: ['b'], round: 1, status: '待审批', label: '有问题待返工 · 已到返工上限', turns: [dev, qa] }
  const project = (update = {}) => wc.send('projection', { data: { serial: ++serial, epoch: 1, tasks: [task],
    teams: [{ ...view, ...update }], settings: { theme, executor, profiles: [profile], cliCatalog: [] } } })
  const command = (e, req) => {
    if (e.sender !== wc) return
    if (req.type === 'read') project()
    if (req.type === 'team') requests.push(req)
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
    if (small) await click('.mobile', '')
    await click('[data-section=teams]', '任务')
    await until(() => run(() => !!document.querySelector('.tc-limit')))
    const page = await run(() => ({ inbox: document.querySelector('.tc-tabs button').textContent, main: document.querySelector('.tc-compose ~ .row .primary').disabled,
      over: document.documentElement.scrollWidth - innerWidth, text: document.querySelector('.tc-limit').textContent }))
    assert.equal(page.inbox, '待我处理1', '计入待我处理')
    assert.ok(page.main, '没有决定之前不能派发')
    assert.ok(page.over <= 1)
    assert.match(page.text, /追加一轮返工.*不采纳返工意见/)
    await run(() => document.querySelector('.tc-limit').scrollIntoView())
    await shot('limit')
    const answer = (extra) => wc.send('projection', { id: requests.at(-1).id, data: { serial: ++serial, epoch: 1, tasks: [task], teams: [{ ...view, ...extra }], settings: { theme, executor, profiles: [profile], cliCatalog: [] } } })
    await click('.tc-limit button', '追加一轮返工')
    await click('dialog button', '确认追加')
    await until(() => requests.length === 1)
    assert.deepEqual([requests[0].action, requests[0].confirm, requests[0].teamRev, requests[0].text], ['extend', true, 'one', undefined])
    answer({})
    await until(() => run(() => !document.querySelector('dialog[open]')))
    await click('.tc-limit button', '不采纳返工意见')
    await until(() => run(() => /顺序好像变了/.test(document.querySelector('dialog[open]')?.textContent)))
    assert.ok(await run(() => document.querySelector('dialog .primary').disabled), '没有理由不能提交')
    await run(() => document.querySelector('dialog textarea').focus())
    await wc.insertText('已核对，顺序没有变')
    assert.equal(await run(() => document.querySelector('dialog textarea').getAttribute('aria-label')), '不采纳的理由')
    await shot('overrule')
    // 弹窗开着时状态变了：不能再提交，写好的理由还能复制。
    project({ rev: 'two' })
    await until(() => run(() => /原确认已失效/.test(document.querySelector('dialog[open]')?.textContent)))
    assert.equal(await run(() => document.querySelector('dialog textarea').value), '已核对，顺序没有变')
    await click('dialog button', '返回详情')
    await click('.tc-limit button', '不采纳返工意见')
    await until(() => run(() => !!document.querySelector('dialog textarea')))
    await run(() => document.querySelector('dialog textarea').focus())
    await wc.insertText('已核对')
    await click('dialog button', '确认不采纳')
    await until(() => requests.length === 2)
    assert.deepEqual([requests[1].action, requests[1].teamRev, requests[1].text], ['overrule', 'two', '已核对'])
    task.team.overrules = [{ at: 5, round: 1, version: 1, hash: '11112222', turns: ['b'], reason: '已核对' }]
    answer({ rev: 'three', stage: 'accept', disputed: undefined, label: '返工意见未采纳 · 待验收', turns: [dev, { ...qa, overruled: '已核对' }] })
    await until(() => run(() => /负责人没有采纳返工意见/.test(document.querySelector('.tc-line')?.textContent)))
    assert.match(await run(() => document.querySelector('.tc-limit').textContent), /^追加一轮返工$/)
    await click('.tc-compose ~ .row .primary', '确认验收')
    await until(() => run(() => /测试甲 的返工意见没有采纳 · 已核对/.test(document.querySelector('dialog[open]')?.textContent)))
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
  console.log('返工上限窗口检查通过')
  app.exit(0)
}).catch((e) => {
  console.error(e)
  app.exit(1)
})
