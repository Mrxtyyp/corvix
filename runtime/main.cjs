const { app, BrowserWindow, ipcMain, session, Menu, dialog, nativeTheme, protocol, shell } = require('electron')
const { createAccount } = require('./account.cjs')
const { fork } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const path = require('node:path')
const fs = require('node:fs')
const { locations, ownDir, maySwitch, mayRestart } = require('./install-data.cjs')
const media = require('./media-files.cjs')
const gate = require('./command-gate.cjs')
const { parse, argsFor } = require('./faults.cjs')
const { profile, fault } = parse(process.argv, true)
const { proxyEnv } = require('./review.cjs')
const { windows, systemEnv } = require('./platform.cjs')
const isolated = !!profile
process.umask(0o077)
const devRoot = path.resolve(__dirname, '../installs')
// 全新检出的开发工作树没有被忽略的 installs 目录，两端都需在解析真实路径前建立它。
if (!app.isPackaged) fs.mkdirSync(devRoot, { recursive: true, mode: 0o700 })
const parent = fs.realpathSync.native(app.isPackaged
  ? (windows ? path.dirname(process.execPath) : path.resolve(process.execPath, '../../../..')) : devRoot)
const installed = app.isPackaged && !isolated
let storage, pendingLocation, updater
let swapping = false
let mediaBusy = false
let accountPending = 0
try {
  if (installed && !windows && (parent.includes('/AppTranslocation/') ||
      (parent.startsWith('/Volumes/') && fs.existsSync(path.join(parent, '.corvix-dmg'))))) {
    dialog.showErrorBox('请先安装 Corvix', '将 Corvix 拖到“应用程序”，推出磁盘映像后，从“应用程序”打开。')
    return app.exit(1)
  }
  storage = locations({ packaged: app.isPackaged, parent, profile, home: require('node:os').homedir() })
  const chrome = ownDir(storage.root, 'profile')
  ownDir(storage.root, 'samples')
  app.setPath('userData', chrome)
  app.setPath('sessionData', chrome)
  app.setPath('crashDumps', ownDir(storage.root, 'crashes'))
  app.setAppLogsPath(storage.logs)
} catch (error) {
  if (!installed) throw error
  dialog.showErrorBox('无法打开 Corvix 本机数据',
    '请检查原数据目录的位置、磁盘和访问权限。若使用旧版数据，请恢复原来的 CorvixData 目录后重开。请勿用空目录替换。\n\n' + error.message)
  return app.exit(1)
}
const { root, logs } = storage
for (const flag of [
  'disable-background-networking',
  'disable-component-update',
  'disable-sync',
  'use-mock-keychain',
])
  app.commandLine.appendSwitch(flag)
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app.enableSandbox()
// 画布里的图片和视频用专用地址显示，页面仍然不能读文件、不能联网。要在 ready 之前登记。
protocol.registerSchemesAsPrivileged([{ scheme: media.SCHEME, privileges: { standard: true, secure: true, stream: true } }])
const entry = path.join(__dirname, '../dist/index.html')
let win,
  worker,
  latest,
  lost = false
const log = (event, detail = {}) =>
  fs.appendFileSync(
    path.join(logs, 'desktop.ndjson'),
    JSON.stringify({ at: Date.now(), event, pid: process.pid, ...detail }) + '\n',
    {
      flag: fs.constants.O_APPEND | fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW,
    },
  )
function post(msg) {
  if (win && !win.isDestroyed()) win.webContents.send('projection', msg)
}
function disconnect(code) {
  if (lost) return
  lost = true
  log('disconnected', { code })
  post({ lost })
}
// 文件对话框或网络确认期间子进程可能已退出。发送前重查连接，同时处理同步异常和异步失败。
// send 返回 false 也可能只是队列背压。未获得业务回执时不能推断操作未执行，更不能自动重发。
function forward(req, fail = () => {}) {
  const closed = () => {
    fail()
    disconnect('ipc')
  }
  if (lost || !worker?.connected) return closed()
  try {
    worker.send(req, (error) => { if (error) closed() })
  } catch {
    closed()
  }
}
function allowSwitch() {
  if (!swapping && !mediaBusy && maySwitch(latest, lost)) return true
  dialog.showErrorBox('暂不能切换数据目录', '还有任务在处理，或无法核实运行状态。请等待任务结束并确认调度器正常，再选择数据目录。')
  return false
}
function dataMenu() {
  if (!installed) return []
  if (windows) return [{ label: '显示当前数据文件夹', click: () => shell.showItemInFolder(root) }, { type: 'separator' }]
  function choose(data) {
    if (!data || !allowSwitch()) return
    try {
      const apply = storage.prepare(data)
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question', buttons: ['下次启动时切换', '取消'], defaultId: 1, cancelId: 1,
        message: '下次启动时使用这份数据？',
        detail: data + '\n\n仅选择你自己的本机数据。两份记录各自保留，不合并、不搬动。请先结束任务，再退出并重新打开 Corvix。',
      })
      if (choice === 0) {
        pendingLocation = apply
        Menu.setApplicationMenu(buildMenu())
      }
    } catch (error) {
      dialog.showErrorBox('无法接续这份数据', '请选择原有的 CorvixData 文件夹，不要选择副本或快捷方式。\n\n' + error.message)
    }
  }
  return [
    { label: '显示当前数据文件夹', click: () => shell.showItemInFolder(root) },
    { label: '接续旧版数据…', click: () => allowSwitch() && choose(dialog.showOpenDialogSync(win, {
      title: '选择旧版应用旁的 CorvixData 文件夹', buttonLabel: '核对位置', properties: ['openDirectory'],
    })?.[0]) },
    ...(storage.standard ? [{ label: '切回标准数据目录…', click: () => choose(storage.standard) }] : []),
    ...(pendingLocation ? [{ label: '取消下次启动切换', click: () => {
      pendingLocation = null
      Menu.setApplicationMenu(buildMenu())
    } }] : []),
    { type: 'separator' },
  ]
}
function buildMenu() {
  return Menu.buildFromTemplate([
    { label: 'Corvix', submenu: [
      { label: '关于 Corvix', click: () => win?.webContents.send('update', { open: true }) },
      { type: 'separator' }, ...dataMenu(), ...(windows ? [] : [{ role: 'hide' }]), { role: 'quit' }] },
    { role: 'editMenu' },
  ])
}

// 用户确认后先让界面存完画布，再冻结入口。已排队的请求由调度器核实，超时、失联和缺少回执都不允许替换。
async function commitUpdate(stage) {
  const { requireThat: guard } = require('./repository.cjs')
  const reason = '请先结束运行中的任务、生成与检测，核实未知结果后再更新。'
  const safe = () => !pendingLocation && !accountPending && worker?.connected && !mediaBusy && mayRestart(latest, lost)
  guard(!swapping && safe(), reason)
  guard(await gate.flushCanvases({ ipcMain, contents: win.webContents }), '画布还没有保存好，没有更新。请回到画布确认显示“已保存”，再更新。')
  guard(!swapping && safe(), reason)
  swapping = true
  try {
    const id = require('node:crypto').randomUUID()
    const idle = await new Promise(resolve => {
      const failed = () => finish(false)
      function finish(value) {
        clearTimeout(timer)
        worker.off('message', receive)
        worker.off('disconnect', failed)
        worker.off('exit', failed)
        resolve(value)
      }
      function receive(m) { if (m.updateIdle === id) finish(m.idle === true) }
      const timer = setTimeout(() => finish(false), 5000)
      worker.on('message', receive)
      worker.once('disconnect', failed)
      worker.once('exit', failed)
      forward({ type: 'update-idle', id }, failed)
    })
    guard(idle && safe(), reason)
    stage.apply(() => app.relaunch({ execPath: process.execPath, args: [] }))
    app.quit()
  } catch (error) {
    swapping = false
    throw error
  }
}

async function start() {
  nativeTheme.themeSource = 'light'
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
  ses.enableNetworkEmulation({ offline: true })
  ses.webRequest.onBeforeRequest((details, cb) => {
    const url = new URL(details.url)
    const deny = !['file:', 'data:', media.SCHEME + ':'].includes(url.protocol)
    if (deny) log('denied', { protocol: url.protocol })
    cb({ cancel: deny })
  })
  protocol.handle(media.SCHEME, (req) => media.serve(path.join(root, 'canvases'), req))
  Menu.setApplicationMenu(buildMenu())
  win = new BrowserWindow({
    title: 'Corvix 鸦序',
    width: 1280,
    height: 810,
    minWidth: 720,
    minHeight: 520,
    useContentSize: true,
    backgroundColor: '#ffffff',
    // 标题栏并进界面，只留左上角的三个窗口按钮；顶部空白处可以拖动窗口。
    ...(windows ? { autoHideMenuBar: true } : {
      titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 15 },
    }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      devTools: false,
      spellcheck: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  const allowed = new Set([
    'read',
    'select',
    'new',
    'preview',
    'approve',
    'reject',
    'refresh',
    'verify',
    'stop',
    'manual',
    'accept',
    'risk',
    'criteria',
    'open-repo',
    'detect',
    'settings',
    'agent-decide',
    'terminal',
    'terminal-io',
    'chat-send',
    'next-turn',
    'chat-executor',
    'chat-grant',
    'chat-access',
    'chat-conditions',
    'chat-plan',
    'pick-repo',
    'agent-profile',
    'handoff',
    'parallel',
    'team',
    'plan-advice',
    'consult',
    'agent-start',
    'files',
    'skills',
    'canvas',
  ])
  const localFrame = (event) => event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && event.senderFrame.url === pathToFileURL(entry).href
  const updateAPI = require('./updates.cjs')
  updater = updateAPI.desktop({
    bundle: installed && process.platform === 'darwin' ? path.resolve(process.execPath, '../../..') : null,
    root, version: app.getVersion(),
    windowsBuild: windows && app.isPackaged ? require('../package.json').windowsBuild : undefined,
    notify: value => { if (win && !win.isDestroyed()) win.webContents.send('update', value) },
    confirm: release => dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['更新并重启', '稍后'], defaultId: 1, cancelId: 1,
      message: '安装 Corvix ' + release.version + '（' + release.build + '）？',
      detail: '请先保存草稿。应用将退出并重新打开，项目和本机数据保留在原处。新版本打开后旧应用移到废纸篓。',
    }) === 0,
    commit: commitUpdate,
  })
  ipcMain.on('update-read', event => {
    if (localFrame(event)) event.reply('update', updater.view())
  })
  ipcMain.handle('pick-cli', async event => {
    if (!localFrame(event) || swapping || lost) return
    const result = await dialog.showOpenDialog(win, {
      title: '选择本机可执行文件', properties: ['openFile'],
      ...(windows ? { filters: [{ name: '可执行文件', extensions: ['exe'] }] } : {}),
    })
    if (!result.canceled && !lost && !swapping && localFrame(event)) return result.filePaths[0]
  })
  ipcMain.handle('update', async (event, op, input) => {
    if (!localFrame(event) || swapping) return
    try { return await updater.action(op, input) }
    catch { return { ...updater.view(), message: '操作未完成，请检查本机目录权限。' } }
  })
  const account = createAccount({
    root, isolated,
    site: isolated ? process.env?.CORVIX_TEST_ACCOUNT_SITE : undefined,
    openExternal: (url) => shell.openExternal(url),
    profiles: () => latest?.settings?.profiles ?? [],
    install: (profile, key, upgradeFrom) => new Promise((resolve, reject) => {
      if (!worker?.connected || lost) return reject(Error('调度器未就绪'))
      const id = require('node:crypto').randomUUID()
      const prior = latest?.settings?.profiles.find((p) => p.name === profile.name && p.baseUrl === profile.baseUrl)
      let settled = false
      // refusal：调度器明确拒绝且配置没有改动时的原因。断开、超时等情况不知道是否已保存，不能当成拒绝。
      const finish = (error, refusal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        worker.off('message', receive)
        worker.off('exit', disconnected)
        worker.off('disconnect', disconnected)
        worker.off('error', disconnected)
        if (error) reject(Object.assign(Error('未收到模型配置成功的回执'), { refusal }))
        else resolve()
      }
      const receive = (msg) => { if (msg.id === id) finish(msg.error, msg.refused === true ? msg.error : undefined) }
      const disconnected = () => finish(true)
      const timer = setTimeout(disconnected, 15000)
      worker.on('message', receive)
      worker.once('exit', disconnected)
      worker.once('disconnect', disconnected)
      worker.once('error', disconnected)
      forward({ protocol: 1, id, type: 'settings', action: 'save-profile', official: true, upgradeFrom,
        profile: { ...profile, id: upgradeFrom ?? prior?.id }, key }, disconnected)
    }),
  })
  ipcMain.handle('account', async (event, op, input) => {
    if (!localFrame(event) || swapping) return { error: '拒绝非本机窗口请求' }
    accountPending++
    try { return await account(op, input) } finally { accountPending-- }
  })
  ipcMain.on('command', async (event, req) => {
    if (!localFrame(event)) return
    if (!req || !allowed.has(req.type)) return
    if (lost) return post({ lost })
    const refused = gate.refusal(req, swapping)
    if (refused) {
      const answer = gate.reply(req, refused)
      if (answer) post(answer)
      return
    }
    if (req.type === 'read' && latest) return post({ data: latest })
    if (!isolated) delete req.alias
    // 官方换绑只能经上面的账号接口签发，普通设置命令无权声明授权来源。
    if (req.type === 'settings') {
      delete req.official
      delete req.upgradeFrom
    }
    // 选目录只在主进程弹系统对话框，拿到路径后按 open-repo 转给调度器。页面本身拿不到文件系统。
    if (req.type === 'pick-repo') {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: req.plain ? '选择项目文件夹' : '选择本地 Git 仓库' })
      if (picked.canceled || !picked.filePaths[0]) return
      req = { ...req, type: 'open-repo', path: picked.filePaths[0] }
    }
    // 技能的导入和导出：路径只能来自系统对话框，页面给的一律不用。
    if (req.type === 'skills') {
      const { path: asked, to, ...rest } = req
      // read 和 peek 都只允许使用页面传来的技能相对路径；导入、导出路径仍必须来自系统对话框。
      req = req.kind === 'read' || req.kind === 'peek' ? { ...rest, path: asked } : rest
      if (req.kind === 'open') return
      const canceled = () => post({ skills: { id: req.id, kind: req.kind, canceled: true } })
      if (req.kind === 'pick') {
        // macOS 的对话框能同时选文件夹和文件；别的系统只能二选一，先支持压缩包。
        const picked = await dialog.showOpenDialog(win, { properties: process.platform === 'darwin' ? ['openFile', 'openDirectory'] : ['openFile'], title: '导入技能', message: '选技能文件夹，或 ZIP 压缩包', filters: [{ name: 'ZIP 压缩包', extensions: ['zip', 'skill'] }] })
        if (picked.canceled || !picked.filePaths[0]) return canceled()
        req = { ...req, kind: 'open', path: picked.filePaths[0] }
      } else if (req.kind === 'export') {
        const name = /^[a-z0-9-]{1,64}$/.test(req.name) ? req.name : 'skill'
        const picked = await dialog.showSaveDialog(win, { title: '导出技能', defaultPath: name + '.zip', filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }] })
        if (picked.canceled || !picked.filePath) return canceled()
        req = { ...req, to: picked.filePath }
      }
    }
    // 画布的导入和另存同样只认系统对话框选的路径。
    if (req.type === 'canvas') {
      const { paths, to, ...rest } = req
      req = rest
      if (req.kind === 'import') return
      const canceled = () => post({ canvas: { id: req.id, kind: req.kind, canceled: true } })
      if (req.kind === 'pick') {
        const picked = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: '导入图片', filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
        if (picked.canceled || !picked.filePaths.length) return canceled()
        req = { ...req, kind: 'import', paths: picked.filePaths }
      } else if (req.kind === 'export') {
        if (!media.NAME.test(req.media)) return
        const name = String(req.title ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim().slice(0, 60) || '画布'
        const ext = req.media.split('.')[1].replace('jpeg', 'jpg')
        const picked = await dialog.showSaveDialog(win, { title: '存到电脑', defaultPath: name + '.' + ext, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
        if (picked.canceled || !picked.filePath) return canceled()
        req = { ...req, to: picked.filePath }
      }
    }
    // 系统对话框开着时可能已经开始更新，发出前再看一次。
    const late = gate.refusal(req, swapping)
    if (!late) return forward(req)
    const answer = gate.reply(req, late)
    if (answer) post(answer)
  })
  // 调度器自身仍以数据档为 HOME。Codex 需要用户真实的 HOME 和 PATH 才能找到登录信息，单独传入。
  // 测试档允许显式隔离用户目录，正式档始终使用宿主 HOME，避免测试凭据或技能目录串入正式运行。
  // 复核密钥只转给调度器，调度器不会把它交给 Codex。
  const host = process.env || {}
  const requestedHome = process.argv.find((arg) => arg.startsWith('--cx-user-home='))?.slice('--cx-user-home='.length)
  const isolatedHome = isolated && requestedHome
    ? (() => {
      if (!path.isAbsolute(requestedHome) || requestedHome.includes('\u0000')) throw Error('测试用户目录位置不对')
      const real = fs.realpathSync.native(requestedHome)
      if (!fs.statSync(real).isDirectory()) throw Error('测试用户目录不是文件夹')
      return real
    })()
    : require('node:os').homedir()
  const env = {
    ...systemEnv(host),
    PATH: windows ? path.join(host.SystemRoot, 'System32') : '/usr/bin:/bin',
    HOME: root,
    TMPDIR: root,
    ELECTRON_RUN_AS_NODE: '1',
    CORVIX_USER_HOME: isolatedHome,
    CORVIX_USER_PATH: host.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
  }
  // 测试档可显式指定跨重启替身，未提供时调度器只在内存中保存。
  if (isolated && host.CORVIX_SECRET_FILE) env.CORVIX_SECRET_FILE = host.CORVIX_SECRET_FILE
  for (const key of [
    'TMPDIR',
    'CODEX_HOME',
    'CORVIX_CODEX_PATH',
    'CORVIX_CLAUDE_PATH',
    'CORVIX_REVIEW_BASE_URL',
    'CORVIX_REVIEW_API_KEY',
    'CORVIX_REVIEW_MODEL',
  ])
    if (host[key]) env[key === 'TMPDIR' ? 'CORVIX_USER_TMPDIR' : key] = host[key]
  if (windows && !isolated && !env.CORVIX_USER_TMPDIR) env.CORVIX_USER_TMPDIR = host.TEMP || host.TMP || isolatedHome
  if (windows && isolated && requestedHome) {
    delete env.CODEX_HOME
    env.CORVIX_USER_TMPDIR = isolatedHome
  }
  Object.assign(env, proxyEnv(host))
  worker = fork(path.join(__dirname, 'scheduler.cjs'), argsFor(profile, fault), {
    cwd: root,
    execArgv: [],
    env,
    silent: true,
    windowsHide: true,
  })
  log('boot', {
    scheduler: worker.pid,
    profile: path.basename(root),
    offlinePolicy: true,
    version: app.getVersion(),
    arch: process.arch,
  })
  // 刷新或渲染进程意外退出，旧终端不能接到下一个页面。
  const detach = () => { if (worker?.connected) forward({type:'terminal-detach'}) }
  win.webContents.on('render-process-gone', detach)
  win.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => {
    if (main && !inPlace && latest?.terminal) detach()
  })
  worker.on('message', (msg) => {
    if (msg.terminalOutput) {
      if (win && !win.isDestroyed()) win.webContents.send('terminal-output', msg.terminalOutput)
      return
    }
    // 逐字显示的片段、目录和文件内容不是完整投影，直接转给界面。
    if (msg.updateIdle) return
    if ('canvasBusy' in msg) {
      mediaBusy = msg.canvasBusy
      if (latest) latest.canvasBusy = mediaBusy
      if (!msg.canvas) return
    }
    if (msg.data) mediaBusy = !!msg.data.canvasBusy
    if (msg.live || msg.files || msg.skills || msg.canvas) return post(msg)
    latest = msg.data
    post(msg)
  })
  worker.on('exit', disconnect)
  worker.on('disconnect', () => disconnect('ipc'))
  worker.on('error', () => disconnect('error'))
  worker.stderr.on('data', (d) =>
    log('runtime-error', {
      error: d.toString().replaceAll(root, '<data>').replaceAll(parent, '<install>').slice(0, 500),
    }),
  )
  await win.loadURL('about:blank')
  log('renderer-ready')
  win.webContents.once('did-finish-load', async () => {
    const online = await win.webContents.executeJavaScript('navigator.onLine')
    log('loaded', { online })
    if (installed && process.platform === 'darwin' && updater.view().canInstall) {
      const bundle = path.resolve(process.execPath, '../../..')
      try {
        await require('./update-macos.cjs').retire(root, bundle, dir => shell.trashItem(dir))
      } catch { log('update-backup-retained') }
    }
  })
  // Finder 冷启也在加载第一帧前启用 Chromium 离线仿真。仅用进程内通道，不开放端口。
  async function emulate() {
    const cdp = win.webContents.debugger
    cdp.attach()
    await cdp.sendCommand('Network.enable')
    await cdp.sendCommand('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    })
    log('chromium-offline')
  }
  try {
    await Promise.race([
      emulate(),
      new Promise((_, reject) => setTimeout(() => reject(Error('timeout')), 1800)),
    ])
  } catch (e) {
    log('offline-emulation-unavailable', { code: e.code })
  }
  win.loadFile(entry)
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    log('second-instance')
    win?.show()
    win?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  let finishing = false
  app.on('before-quit', event => {
    if (!updater || swapping) return
    const pending = updater.close()
    if (!pending) return
    event.preventDefault()
    if (finishing) return
    finishing = true
    pending.then(() => app.quit(), () => app.quit())
  })
  app.on('will-quit', () => {
    updater?.close()
    const apply = pendingLocation && allowSwitch()
    if (worker?.connected) worker.disconnect()
    if (apply) {
      try {
        pendingLocation()
      } catch (error) {
        dialog.showErrorBox('未切换数据目录', '保留原来的位置。请重新核对。\n\n' + error.message)
      }
    }
  })
  app.whenReady().then(start)
}
