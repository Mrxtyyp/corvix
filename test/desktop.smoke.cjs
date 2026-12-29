// 从真实主进程进入，调度、画布、数据库和界面均使用本次构建。测试档不加载真实凭据。
const { app } = require('electron')
const assert = require('node:assert/strict')
const { setTimeout: wait } = require('node:timers/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const windows = process.platform === 'win32'
assert.ok(process.argv.some(arg => /^--cx-test=desktop-[a-zA-Z0-9]+$/.test(arg)))
const returning = process.argv.includes('--reopen')
// 两端都固定到不存在的入口，避免探测开发机的真实登录。
process.env.CORVIX_CODEX_PATH = path.resolve(__dirname, 'missing-codex.exe')
process.env.CORVIX_CLAUDE_PATH = path.resolve(__dirname, 'missing-claude.exe')
const url = pathToFileURL(path.resolve(__dirname, '../dist/index.html')).href
const timer = setTimeout(() => fail(Error('工作台启动超时')), 60000)
function fail(error) {
  console.error(error)
  app.exit(1)
}
async function exercise(win) {
  // Node 的普通文件测试无法覆盖 Electron 对 app.asar 的虚拟目录处理。
  const fs = require('original-fs')
  const terminal = require('../runtime/terminal-chat.cjs')
  const base = fs.mkdtempSync(path.join(app.getPath('temp'), 'corvix-dsh-'))
  try {
    const res = path.join(base, windows ? 'resources' : 'DeepSeek Harness.app/Contents/Resources')
    const host = path.join(res, windows ? '../DeepSeek Harness.exe' : '../MacOS/DeepSeek Harness')
    const shim = path.join(res, 'runtime/cli/bin', windows ? 'dsh.cmd' : 'dsh')
    for (const file of [host, shim]) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '', { mode: 0o700 })
    }
    const bin = windows ? host : shim
    const archive = path.join(res, 'app.asar')
    assert.equal(terminal.identity(bin, 'dsh'), undefined)
    fs.writeFileSync(archive, 'fixture')
    const id = terminal.identity(bin, 'dsh')
    assert.ok(id)
    fs.appendFileSync(archive, 'updated')
    assert.notEqual(terminal.identity(bin, 'dsh'), id)
  } finally {
    fs.rmSync(base, { recursive:true, force:true })
  }
  const wc = win.webContents
  const js = (fn, ...args) => wc.executeJavaScript('(' + fn + ')(...' + JSON.stringify(args) + ')',true)
  async function until(fn, hint) {
    for (let n = 0; n < 160; n++) {
      if (await fn()) return
      await wait(50)
    }
    throw Error('等待失败 · ' + hint)
  }
  const see = value => until(() => js(v => document.body.innerText.includes(v),value), value)
  const click = label => until(() => js(v => {
    const el = [...document.querySelectorAll('button:enabled')].find(b => b.getClientRects().length &&
      [b.getAttribute('aria-label'),b.textContent.trim(),b.title].includes(v))
    if (el) el.click()
    return !!el
  },label), label)
  await see('今天想一起做什么')
  await see(windows ? '我的电脑' : '我的 Mac')
  await click('登录 / 注册')
  await see('登录 Corvix')
  assert.ok(await js(()=>document.querySelector('.login-intro').textContent.includes('始终留在本机')))
  await click('暂不登录，继续本地使用')
  await click('模型与工具')
  await click('关于 Corvix')
  await see(windows ? 'Windows x64' : 'Apple 芯片')
  if (windows) {
    assert.ok(!await js(()=>document.querySelector('.update-panel').innerText.includes('检查更新')))
    await see('双击新版 MSI')
    if (!returning && process.env.RUNNER_ENVIRONMENT === 'github-hosted' && process.env.GITHUB_ACTIONS === 'true') {
      // 只保留本次隔离工作台的视图。系统桌面、其他应用与 MSI 文件均不进入截图归档。
      await js(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))))
      const image = await wc.capturePage()
      assert.ok(!image.isEmpty())
      require('node:fs').writeFileSync(path.join(process.env.RUNNER_TEMP,'windows-about.png'), image.toPNG(), {flag:'wx'})
    }
  }
  await click('终端智能体')
  const state = value => until(() => js(v => {
    const toggle = document.querySelector('[data-cli=codex] [role=switch]')
    return toggle && !toggle.disabled && toggle.getAttribute('aria-checked') === v
  }, value), '启用状态 ' + value)
  await state(String(!returning))
  await click('配置 Antigravity')
  await see('独立空目录')
  await see('连接并读取模型')
  assert.ok(await js(() => !document.querySelector('[data-cli=agy] textarea')))
  await click('配置 DeepSeek Harness')
  await see('读取目录不发送消息')
  assert.ok(await js(() => !document.querySelector('[data-cli=dsh] textarea')))
  await click('配置 Claude Code')
  await see('验证登录并启用对话')
  await see('Claude Agent Teams 暂未接入')
  assert.ok(await js(()=>!document.querySelector('[data-cli=claude-teams]')))
  assert.ok(await js(() => !!document.querySelector('[data-cli=claude] textarea')))
  await click('配置 Codex')
  await see(windows ? '本机 .exe' : '留空自动查找')
  await click('启用 Codex')
  await state(String(returning))
  await click('执行与复核')
  await until(() => js(on => {
    const button = document.querySelector('.model-choice')
    return button && button.textContent.includes('Codex') && button.textContent.includes('已停用') === !on
  }, returning), '角色保留引用')
  await click('关闭')
  await click('用卡片和连线生成图片、视频')
  if (returning) {
    await until(()=>js(()=>{
      const b = [...document.querySelectorAll('button')].find(b=>b.innerText.includes('未命名画布') && b.innerText.includes('2 张卡片'))
      if(b)b.click()
      return !!b
    }),'重开已有画布')
  } else {
    await click('新建画布')
    await click('放一组示例')
  }
  await see('已保存')
  await until(()=>js(()=>document.querySelectorAll('[data-card]').length>=2),'两张卡片')
  win.setContentSize(720,520)
  await until(()=>js(()=>innerWidth===720 && document.documentElement.scrollWidth<=innerWidth),'窄窗口')
  console.log('Corvix desktop OK',process.platform, returning ? 'reopen' : 'create', 'offline')
  clearTimeout(timer)
  app.quit()
}
app.once('browser-window-created', (_,win)=>{
  win.webContents.on('did-finish-load',()=>{
    if(win.webContents.getURL()===url) exercise(win).catch(fail)
  })
})
require('../runtime/main.cjs')
