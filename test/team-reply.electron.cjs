// 离线窗口回放。虚构的消息、接收方和所有命令均留在测试进程。
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: wait } = require('node:timers/promises')
const { app, BrowserWindow, ipcMain, session } = require('electron')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-team-reply-'))
for (const key of ['userData', 'sessionData', 'crashDumps']) app.setPath(key, dir)
app.setAppLogsPath(dir)
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('use-mock-keychain')
app.enableSandbox()
app.on('window-all-closed', () => {})
process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

const executor = { kind: 'cli', tool: 'codex', cliId: 'codex' }

const original = '我正在整理的返工要求'
const prefix = '来自 @开发 的回复\n'
const long = '一'.repeat(1600 - prefix.length - 1) + '🧪末尾仍有要求'
const people = ['dev', 'qa', 'arch'].map((role, i) => ({ id: role, role, title: ['开发', '测试', '复核'][i] }))
async function check(theme, stage) {
  const small = theme === 'ink'
  const win = new BrowserWindow({ show: false, width: small ? 720 : 1280, height: small ? 520 : 800, useContentSize: true,
    webPreferences: { preload: path.resolve(__dirname, '../runtime/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  const requests = []
  let serial = 0
  const task = {
    id: 't', type: 'repo', team: { at: 1, limit: 1, people }, title: '核对交付', repo: {}, events: [],
    operations: [{ id: 'a', ended: 2 }], versions: [{ hash: '11112222', diff: [] }],
  }
  const summary = stage === 'excerpt' ? '一'.repeat(199) + '🚀还有内容' : stage === 'boundary' ?
    '稿'.repeat(1600 - prefix.length) : ['long', 'replace-long'].includes(stage) ? long : '核对后再交付'
  const view = { id: task.id, rev: 'one', stage: 'accept', round: 1, status: '待审批', label: '待验收',
    turns: [{ id: 'a', task: task.id, role: 'dev', at: 1, round: 1, version: 1, verdict: '交付', summary }] }
  if (stage === 'draft') {
    view.stage = 'check'
    view.turns[0] = { ...view.turns[0], role: 'qa', kind: 'check', phase: '正常退出', verdict: '提问', hash: '11112222' }
    view.roles = ['qa']
    view.label = '复验缺少结论'
  }
  const project = (update = {}) => wc.send('projection', { data: { serial: ++serial, epoch: 1, tasks: [task],
    teams: [{ ...view, ...update }], settings: { theme, executor, profiles: [] } } })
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
    const edit = async value => {
      await run(() => { const f = document.querySelector('.tc-compose textarea'); f.focus(); f.select() })
      await wc.insertText(value)
      await frame()
    }
    const read = () => run(() => {
      const f = document.querySelector('.tc-compose textarea')
      const row = document.querySelector('.tc-next')
      return {
        role: row.querySelector('select').value, text: f.value, valid: f.value.isWellFormed(),
        alert: row.querySelector('[role=alert]')?.textContent ?? '', ready: !!row.querySelector('.primary:enabled'),
        overflow: row.scrollWidth - row.clientWidth,
      }
    })
    const forward = !['reply', 'excerpt', 'cancel-reply', 'replace-reply'].includes(stage)
    if (stage === 'draft') {
      const draft = '  保留原文\n空备注按空白展示  '
      await edit(draft)
      if (small) await click('.mobile', '')
      await click('[data-section=agents]', '成员')
      if (small) await click('.mobile', '')
      await click('[data-section=teams]', '任务')
      assert.equal((await read()).text, draft)
      project({ round: 2, rev: 'changed' })
      await frame()
      assert.equal((await read()).text, '', '不能把上一轮的答复带到下一轮')
      assert.equal(requests.length, 0)
      return
    }
    if (stage === 'paste') {
      await edit(long + '测试长文本')
      const draft = await read()
      assert.ok(draft.text === long + '测试长文本', '粘贴的输入不应被截断')
      assert.ok(draft.valid && !draft.ready)
      assert.match(draft.alert, /1600/)
      assert.ok(await run(() => ![...document.querySelectorAll('.tc-next button:enabled')].some(b => b.textContent.includes('预览返工要求'))))
      assert.equal(requests.length, 0)
      return
    }
    const filled = !['reply', 'forward', 'long', 'excerpt', 'boundary'].includes(stage)
    if (filled) {
      await run(() => {
        const to = document.querySelector('.tc-compose select')
        to.value = 'arch'
        to.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await edit(original)
    }
    await click('.tc-line button', forward ? '转发给其他岗位' : '回复')
    if (filled) {
      const draft = await read()
      assert.deepEqual([draft.role, draft.text], ['arch', original], '未确认前必须保留原稿和原接收方')
      assert.match(draft.alert, /替换/)
      assert.ok(draft.overflow <= 1 && !draft.ready)
      if (stage === 'receiver') assert.ok(draft.alert.includes('@测试'), '替换前应说明新接收方')
      assert.equal(requests.length, 0)
      if (['lost', 'stale', 'edit', 'remove', 'receiver'].includes(stage)) {
        if (stage === 'receiver') await run(() => {
          const to = document.querySelector('.tc-compose select')
          to.value = 'dev'
          to.dispatchEvent(new Event('change', { bubbles: true }))
        })
        if (stage === 'remove') project({ turns: [] })
        if (stage === 'lost') wc.send('projection', { lost: true })
        if (stage === 'stale') project({ rev: 'two' })
        if (stage === 'edit') await edit(original + '，继续编辑')
        await frame()
        if (stage === 'stale' || stage === 'remove') {
          project()
          await frame()
        }
        await run(() => [...document.querySelectorAll('.tc-next [role=alert] button')].find(b => b.textContent.includes('替换'))?.click())
        await frame()
        const kept = await read()
        assert.deepEqual([kept.role, kept.text], [stage === 'receiver' ? 'dev' : 'arch', stage === 'edit' ? original + '，继续编辑' : stage === 'receiver' ? '' : original])
        if (stage === 'receiver') {
          await run(() => {
            const to = document.querySelector('.tc-compose select')
            to.value = 'arch'
            to.dispatchEvent(new Event('change', { bubbles: true }))
          })
          await frame()
          assert.equal((await read()).text, original, '切回原接收方时仍可找到之前的文字')
        }
        assert.equal(requests.length, 0)
        return
      }
      project()
      await frame()
      if (stage.startsWith('cancel')) {
        await click('.tc-next [role=alert] button', '保留')
        const kept = await read()
        assert.deepEqual([kept.role, kept.text, kept.alert], ['arch', original, ''])
        assert.equal(requests.length, 0)
        return
      }
      await click('.tc-next [role=alert] button', '替换')
    }
    assert.equal(requests.length, 0)
    let draft = await read()
    assert.equal(draft.role, forward ? 'qa' : 'dev')
    assert.ok(draft.valid, '节选不能截断表情')
    assert.ok(draft.overflow <= 1)
    if (forward) assert.equal(draft.text === prefix + summary, true, '转发应保留展现的全部原文')
    else if (stage === 'excerpt') assert.match(draft.text, /节选/)
    else assert.equal(draft.text, '回复 @开发 关于“' + summary + '”\n')
    if (summary === long) {
      assert.equal(draft.ready, false)
      assert.match(draft.alert, /1600/)
      await run(() => document.querySelector('.tc-next .primary').click())
      await frame()
      assert.equal(requests.length, 0)
      await edit('保留末尾要求，补充手工摘要')
      draft = await read()
      assert.equal(draft.alert, '')
    }
    assert.ok(draft.ready)
    await click('.tc-next .primary', '预览消息')
    await until(() => requests.length > 0)
    assert.deepEqual(requests.map(r => [r.action, r.role, r.text]), [['ask', draft.role, draft.text]])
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
  for (const theme of ['blade', 'ink']) for (const stage of [
    'draft', 'cancel-reply', 'cancel-forward', 'replace-reply', 'replace-forward', 'replace-long',
    'edit', 'receiver', 'stale', 'remove', 'lost', 'long', 'paste', 'boundary', 'excerpt', 'reply', 'forward',
  ]) {
    try {
      await check(theme, stage)
      console.log(theme, stage, '通过')
    } catch (error) {
      console.error(theme, stage, error.message)
      failures.push([theme, stage])
    }
  }
  assert.deepEqual(failures, [])
}).then(() => app.exit(0), e => { console.error(e); app.exit(1) })
