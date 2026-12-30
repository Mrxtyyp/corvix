// 离线窗口回放：岗位设置变化后的核对提示。数据全部虚构，命令只留在测试进程。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-stale-members-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const executor = { kind: 'cli', tool: 'codex', cliId: 'codex' }
const people = [['dev', '开发甲'], ['qa', '测试甲']].map(([role, title]) => ({ id: role, role, title, detail: 'a.example · m1', access: role === 'dev' ? 'write' : 'read' }))
const stale = [
  { role: 'dev', reason: '已更新', next: { title: '开发甲', detail: 'b.example · 很长的模型名称-' + 'x'.repeat(60), access: 'read', rev: 4 } },
  { role: 'qa', reason: '智能体已停用。历史对话可查看，启用后可继续。' },
]
async function check(theme, small) {
  const win = new BrowserWindow({ show: false, width: small ? 720 : 1280, height: small ? 520 : 800, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  const requests = []
  let serial = 0
  const profile = { id: 'p', name: '演示服务', baseUrl: 'https://a.example/v1', host: 'a.example', model: 'm1', keySet: true }
  const task = { id: 't', type: 'repo', team: { at: 1, limit: 1, people }, title: '核对交付', repo: {}, events: [],
    operations: [{ id: 'a', ended: 2 }], versions: [{ hash: '11112222', diff: [] }] }
  const view = { id: 't', rev: 'one', stage: 'check', roles: ['qa'], round: 1, status: '待审批', label: '交付待复验', stale,
    turns: [{ id: 'a', task: 't', role: 'dev', kind: 'dev', at: 1, round: 1, version: 1, hash: '11112222', phase: '正常退出', verdict: '交付', summary: '完成' }] }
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
    await until(() => run(() => !!document.querySelector('.tc-next [role=alert]')))
    const box = await run(() => {
      const x = document.querySelector('.tc-next [role=alert]')
      return { text: x.textContent, over: x.scrollWidth - x.clientWidth, column: [...x.children].every((c, i, all) => !i || c.getBoundingClientRect().top >= all[i - 1].getBoundingClientRect().bottom), page: document.documentElement.scrollWidth - innerWidth }
    })
    assert.match(box.text, /开发 · 开发甲 · a\.example · m1 · 可写 → 开发甲 · b\.example/)
    assert.match(box.text, /测试 · 智能体已停用/)
    assert.ok(box.over <= 1 && box.page <= 1, '长模型名不能撑出横向滚动')
    assert.ok(box.column, '各项从上到下排列，不挤成窄列')
    await run(() => document.querySelector('.tc-next [role=alert]').scrollIntoView())
    await shot('members')
    await click('.tc-next [role=alert] button', '按现在的设置继续')
    await until(() => requests.length === 1)
    assert.deepEqual([requests[0].type, requests[0].action, requests[0].people], ['team', 'rebind', [{ role: 'dev', rev: 4 }]], '只提交能直接改用的岗位')
    wc.send('projection', { id: requests[0].id, data: { serial: ++serial, epoch: 1, tasks: [task], teams: [{ ...view, stale: undefined, rev: 'two' }], settings: { theme, executor, profiles: [profile], cliCatalog: [] } } })
    await until(() => run(() => !document.querySelector('.tc-next [role=alert]')))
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
  console.log('岗位核对提示窗口检查通过')
  app.exit(0)
}).catch((e) => {
  console.error(e)
  app.exit(1)
})
