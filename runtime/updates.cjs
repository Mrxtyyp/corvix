const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { GuardError, requireThat: guard } = require('./repository.cjs')
const feed = require('./update-feed.cjs')
const mac = require('./update-macos.cjs')

function preferences(root) {
  const file = path.join(root, 'updates.json')
  return {
    read() {
      try {
        const s = fs.lstatSync(file)
        guard(s.isFile() && s.nlink === 1 && s.size <= 1024)
        const value = JSON.parse(fs.readFileSync(file, 'utf8'))
        guard(feed.channelOK(value.channel) && typeof value.auto === 'boolean')
        return { channel: value.channel, auto: value.auto }
      } catch {
        // 损坏或旧格式配置不能推定用户同意定期联网。
        return { channel: 'stable', auto: false }
      }
    },
    save(value) {
      const tmp = file + '.' + randomUUID()
      try {
        fs.writeFileSync(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
        fs.renameSync(tmp, file)
      } finally {
        fs.rmSync(tmp, { force: true })
      }
    },
  }
}

function create({ current, prefs, install, notify, confirm, commit, request = fetch }) {
  let settings = prefs.read()
  let state = { phase: 'idle' }, job, session, timer
  const view = () => ({ ...current, ...settings, ...state, canInstall: !!install })
  function publish(next) {
    state = next
    notify(view())
  }
  function clear() {
    job?.abort()
    job = null
    session?.discard()
    session = null
  }
  function schedule() {
    clearInterval(timer)
    if (settings.auto) timer = setInterval(() => {
      if (!job && !session && state.phase !== 'installing') void check()
    }, 24 * 60 * 60 * 1000).unref()
  }
  function begin(phase, release) {
    job = new AbortController()
    publish({ phase, release })
    return job.signal
  }
  function fail(error, fallback) {
    publish({ phase: 'error', message: error instanceof GuardError ? error.message : fallback })
  }
  async function check() {
    if (job || session) return
    const signal = begin('checking')
    try {
      const candidate = await feed.latest(settings.channel, signal, request)
      if (signal.aborted) return
      if (!candidate) publish({ phase: 'empty' })
      else if (!feed.newer(candidate, current)) publish({ phase: 'current' })
      else publish({ phase: 'available', release: candidate })
    } catch (e) {
      if (!signal.aborted) fail(e, '检查失败，请确认网络后重试。')
    } finally {
      if (job?.signal === signal) job = null
    }
  }
  async function download() {
    if (job || state.phase !== 'available' || !install) return
    const release = state.release
    const signal = begin('downloading', release)
    let dir, staged
    try {
      dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'corvix-download-'))
      const file = await feed.download(release, dir, signal, percent => {
        if (!signal.aborted) publish({ phase: 'downloading', release, percent })
      }, request)
      signal.throwIfAborted()
      publish({ phase: 'verifying', release })
      staged = await install.prepare(file, release)
      if (signal.aborted) return
      session = staged
      staged = null
      publish({ phase: 'ready', release })
    } catch (e) {
      if (!signal.aborted) fail(e, state.phase === 'verifying'
        ? '安装包未通过校验或应用目录不可写，当前版本保持不变。'
        : '下载中断，请检查网络和可用空间后重试。')
    } finally {
      if (job?.signal === signal) job = null
      staged?.discard()
      // 只清理由下载器创建的文件，卸载失败时绝不递归进入挂载点。
      if (dir) {
        fs.rmSync(path.join(dir, release.fileName), { force: true })
        for (const name of fs.readdirSync(dir)) {
          try { fs.rmdirSync(path.join(dir, name)) } catch { /* 保留未卸载或非空的临时目录 */ }
        }
        try { fs.rmdirSync(dir) } catch { /* 不触碰非空目录 */ }
      }
    }
  }
  async function apply() {
    if (job || !session || state.phase !== 'ready') return
    const release = state.release
    const signal = begin('installing', release)
    try {
      // 下载后管理员可能已暂停版本，重启前必须重新确认分发信息。
      const latest = await feed.latest(settings.channel, signal, request)
      if (signal.aborted) return
      if (!latest || !feed.newer(latest, current) || JSON.stringify(latest) !== JSON.stringify(release)) {
        clear()
        return publish({ phase: 'error', message: '版本已暂停或内容已变化，请重新检查。' })
      }
      if (!confirm(release)) return publish({ phase: 'ready', release })
      await commit(session)
      session = null
    } catch (e) {
      if (!signal.aborted) publish({ phase: 'ready', release, message: e instanceof GuardError
        ? e.message : '暂时无法安装。请检查网络、权限和剩余空间后重试。' })
    } finally {
      if (job?.signal === signal) job = null
    }
  }
  async function action(op, value) {
    if (state.phase === 'installing') return view()
    if (op === 'check') await check()
    if (op === 'download') await download()
    if (op === 'install') await apply()
    if (op === 'cancel') {
      clear()
      publish({ phase: 'idle' })
    }
    if ((op === 'channel' && feed.channelOK(value)) || (op === 'auto' && typeof value === 'boolean')) {
      const next = { ...settings, [op]: value }
      prefs.save(next)
      settings = next
      if (op === 'channel' || (op === 'auto' && !value && state.phase === 'checking')) {
        clear()
        publish({ phase: 'idle' })
      }
      schedule()
      notify(view())
    }
    return view()
  }
  schedule()
  if (settings.auto) void check()
  return { action, view, close() { clearInterval(timer); clear() } }
}

function desktop({ bundle, root, version, ...hooks }) {
  const current = bundle ? mac.currentApp(bundle) : { version, build: '0.0.0' }
  return create({ ...hooks, current, prefs: preferences(root), install: bundle && mac.installer(bundle, current) })
}

module.exports = { create, desktop, preferences }
