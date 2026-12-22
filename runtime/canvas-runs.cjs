// 画布的生成（A10）：算清要发什么、要花多少，用户点了才发；结果未知时绝不自动重发。
// 每次生成是 runs.json 里的一条记录，状态：
//   queued 排队，还没发出  working 进行中  done 完成  failed 失败  stopped 已停止
// 失败和停止的记录带 sent（服务可能已收到，可能已扣费）和 resumable（视频任务还能接着取）。
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { spawn } = require('node:child_process')
const { createHash, randomUUID } = require('node:crypto')
const api = require('./media-api.cjs')
const { isPicture } = require('./canvas-store.cjs')

const AT_ONCE = 3
const KEEP = 60 * 60 * 1000
const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' }
const fail = (m) => {
  throw Error(m)
}
const guard = (ok, m) => ok || fail(m)
const busy = (r) => r.status === 'queued' || r.status === 'working'

// service(id)：设置里的模型服务，{ ok, id, name, host, base, key, bind } 或 { ok: false, reason }
function create({ root, store, service, secrets, exposes, clean, emit, every, env = {} }) {
  const live = new Map()
  const lists = new Map()
  let closed = false

  // ---------- 模型列表和价格：公开内容，不带 Key，一小时内不重复取 ----------
  async function remember(key, get, fresh) {
    const had = lists.get(key)
    if (had && !fresh && Date.now() - had.at < KEEP) return had.value
    const value = await get()
    lists.set(key, { at: Date.now(), value })
    return value
  }
  const models = (base, fresh) => remember(base, () => api.models(base), fresh)
  const prices = (base, id) => remember(base + ' ' + id, () => api.prices(base, id)).catch(() => null)
  const connect = (id) => {
    const s = service(id)
    guard(s.ok, s.reason)
    return { ...s, base: api.root(s.base) }
  }

  // ---------- 算清这张卡片要发什么 ----------
  // 上游图片取选中的版本，没选就取最近一次成功的。
  const pictureOf = (card, runs) => {
    if (card.kind === 'image') return card.media
    const made = runs.filter((r) => r.card === card.id && r.status === 'done').flatMap((r) => r.files.map((f) => f.media))
    return made.includes(card.pick) ? card.pick : made.at(-1)
  }
  async function quote(id, cardId) {
    const doc = store.doc(id)
    const { runs, grants } = store.runs(id)
    const card = doc.cards.find((c) => c.id === cardId)
    guard(card?.kind.startsWith('gen-'), '这张卡片不能生成')
    const by = new Map(doc.cards.map((c) => [c.id, c]))
    const from = doc.edges.filter((e) => e.to === cardId).map((e) => ({ card: by.get(e.from), role: e.role ?? 'ref' }))
    const prompt = [...from.filter((x) => x.card.kind === 'text').map((x) => x.card.text), card.text].map((s) => (s ?? '').trim()).filter(Boolean).join('\n\n')
    const out = { card: cardId, prompt, images: [] }
    try {
      guard(card.profile, '先选一个模型服务')
      const s = connect(card.profile)
      Object.assign(out, { host: s.host, service: s.name, granted: grants.includes(s.bind), bind: s.bind })
      guard(card.model, '先选一个模型')
      const kind = card.kind === 'gen-image' ? 'image' : 'video'
      const model = (await models(s.base)).find((m) => m.id === card.model && m.kind === kind)
      guard(model, '这个服务现在没有这个模型，请重新选')
      out.model = { id: model.id, name: model.name }
      const pictures = from.filter((x) => isPicture(x.card.kind)).map((x) => ({ media: pictureOf(x.card, runs), role: x.role }))
      guard(pictures.every((x) => x.media), '连进来的图片还没有生成，请先生成它')
      out.images = pictures
      const made = api.build(model, card.params, prompt, pictures.map((x) => ({ role: x.role, url: x.media })))
      out.params = made.params
      const count = { refs: pictures.filter((x) => x.role === 'ref').length, frames: pictures.filter((x) => x.role !== 'ref').length }
      out.estimate = kind === 'image' ? api.imageCost(await prices(s.base, model.id), made.params, count.refs) : api.videoCost(model, made.params, count)
      guard(!exposes(prompt), '提示词里出现了已保存的密钥，请删掉')
      // 用户看到的就是会发出的：接收方、模型、参数、提示词或图片有任何变化，指纹都会变。
      out.hash = createHash('sha256').update(JSON.stringify([s.bind, made.path, made.body])).digest('hex')
      out.made = made
      out.kind = kind
    } catch (e) {
      out.problem = e.message
    }
    return out
  }
  const show = ({ made, ...q }) => q

  // ---------- 记录 ----------
  const change = (id, runId, fn) =>
    store.change(id, (all) => {
      const run = all.runs.find((r) => r.id === runId)
      if (run) fn(run)
      return run
    })
  const view = ({ base, bind, ...r }) => ({ ...r, now: live.get(r.id)?.now })
  const tell = (id, run) => run && !closed && emit({ id, run: view(run) })
  const workOf = (id, runId) => store.at(id, 'work', runId)
  const drop = (dir) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {}
  }

  async function run(id, cardId, hash) {
    const q = await quote(id, cardId)
    guard(!q.problem, q.problem)
    guard(q.granted, '还没有同意把这张画布的内容发给 ' + q.host)
    guard(hash === q.hash, '卡片、连线或设置刚刚变了，请看过再生成')
    const s = connect(store.doc(id).cards.find((c) => c.id === cardId).profile)
    const run = { id: randomUUID(), card: cardId, kind: q.kind, at: Date.now(), status: 'queued', profile: s.id, service: s.name, host: s.host, base: s.base, bind: s.bind, model: q.model.id, name: q.model.name, params: q.params, prompt: q.prompt, images: q.images, estimate: q.estimate }
    store.change(id, (all) => {
      guard(!all.runs.some((r) => r.card === cardId && busy(r)), '这张卡片正在生成')
      all.runs.push(run)
    })
    tell(id, run)
    pump()
    return { run: view(run) }
  }
  // 按先后开始，同时最多三个。
  function pump() {
    if (closed) return
    const waiting = store.list().flatMap((c) => (c.error ? [] : store.runs(c.id).runs.filter((r) => r.status === 'queued' && !live.has(r.id)).map((r) => ({ id: c.id, r })))).sort((a, b) => a.r.at - b.r.at)
    for (const { id, r } of waiting) {
      if (live.size >= AT_ONCE) return
      begin(id, r)
    }
  }
  // 发出之前先把状态写下来：之后不管断在哪里，都知道这条可能已经发出去了。
  function begin(id, run) {
    try {
      const s = connect(run.profile)
      guard(s.bind === run.bind, '模型服务的设置变了，没有发送，请重新生成')
      guard(!exposes(run.prompt), '提示词里出现了已保存的密钥，没有发送')
      let body = null
      if (!run.job) {
        let total = 0
        const pictures = run.images.map((x) => {
          const data = fs.readFileSync(store.mediaPath(id, x.media))
          guard((total += data.length) <= api.LIMITS.refs, '连进来的图片合计超过 40 MB，没有发送')
          return { role: x.role, url: 'data:' + MIME[x.media.split('.')[1]] + ';base64,' + data.toString('base64') }
        })
        const model = lists.get(s.base)?.value.find((m) => m.id === run.model && m.kind === run.kind)
        guard(model, '模型列表过期了，没有发送，请重新生成')
        body = api.build(model, run.params, run.prompt, pictures).body
      }
      const dir = workOf(id, run.id)
      drop(dir)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      tell(id, change(id, run.id, (r) => Object.assign(r, { status: 'working', began: Date.now() })))
      const child = spawn(process.execPath, [path.join(__dirname, 'media-runner.cjs'), run.id], { detached: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: dir, env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1', ...env } })
      const state = { child, now: '', result: null }
      live.set(run.id, state)
      child.on('error', () => {})
      child.stdin.on('error', () => {})
      readline.createInterface({ input: child.stdout }).on('line', (l) => {
        let m
        try {
          m = JSON.parse(l)
        } catch {
          return
        }
        if (m.done) state.result = m.done
        if (m.job) return tell(id, change(id, run.id, (r) => (r.job = m.job)))
        if (m.status) {
          state.now = m.status
          tell(id, store.runs(id).runs.find((r) => r.id === run.id))
        }
      })
      child.on('close', () => {
        live.delete(run.id)
        if (closed) return
        settle(id, run.id, state.result ?? found(dir))
        pump()
      })
      child.stdin.write(JSON.stringify({ kind: run.kind, base: s.base, key: s.key, body, dir, job: run.job, secrets: secrets(), ...(every ? { every } : {}) }) + '\n')
    } catch (e) {
      live.delete(run.id)
      tell(id, change(id, run.id, (r) => Object.assign(r, { status: 'failed', error: clean(e.message), sent: !!r.job, ...(r.job ? { resumable: true } : {}) })))
    }
  }
  const readJson = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      return null
    }
  }
  const found = (dir) => readJson(path.join(dir, 'result.json')) ?? { error: '生成进程中途断开了，结果未知，可能已经扣费', sent: true, job: readJson(path.join(dir, 'job.json'))?.job, ...(fs.existsSync(path.join(dir, 'job.json')) ? { resumable: true } : {}) }
  function settle(id, runId, r) {
    const dir = workOf(id, runId)
    let out
    try {
      if (r.ok) {
        const files = r.files.map((f) => store.addMedia(id, fs.readFileSync(path.join(dir, path.basename(f.name))), f.name.endsWith('mp4') || f.name.endsWith('webm') ? 'video' : 'image'))
        out = { status: 'done', files, sent: true, ...(r.note ? { note: r.note } : {}) }
      } else out = { status: r.stopped ? 'stopped' : 'failed', sent: r.sent === true, ...(r.error ? { error: clean(r.error) } : {}), ...(r.resumable || (r.stopped && r.job) ? { resumable: true } : {}) }
    } catch (e) {
      // 已经生成好、只是存不下：临时目录留着，腾出空间后还能再收一次。
      return tell(id, change(id, runId, (x) => Object.assign(x, { status: 'failed', sent: true, error: '已经生成，但没能存进画布（' + (e.code ?? clean(e.message)) + '）', cost: r.cost ?? x.cost ?? null, kept: true })))
    }
    tell(id, change(id, runId, (x) => {
      for (const k of ['error', 'resumable', 'kept', 'note']) delete x[k]
      Object.assign(x, out, { cost: r.cost ?? x.cost ?? null, seconds: (x.seconds ?? 0) + (r.seconds ?? 0), ...(r.job ? { job: r.job } : {}) })
    }))
    drop(dir)
  }

  function stop(id, runId) {
    const run = store.runs(id).runs.find((r) => r.id === runId)
    guard(run && busy(run), '这次生成已经结束了')
    const now = live.get(runId)
    if (now?.child) return void now.child.kill('SIGTERM')
    guard(run.status === 'queued', '正在核对上次的结果，请稍等')
    tell(id, change(id, runId, (r) => Object.assign(r, { status: 'stopped', sent: false })))
  }
  // 视频任务还在服务那边：用编号接着取，不会再扣一次。存不下的：再收一次。
  function resume(id, runId) {
    const all = store.runs(id).runs
    const run = all.find((r) => r.id === runId)
    guard(run && !busy(run) && (run.kept || (run.resumable && run.job)), '这次生成不能接着取')
    guard(!all.some((r) => r.card === run.card && busy(r)), '这张卡片正在生成')
    if (run.kept) return settle(id, runId, readJson(path.join(workOf(id, runId), 'result.json')) ?? fail('临时文件已经不在了'))
    tell(id, change(id, runId, (r) => {
      r.status = 'queued'
      delete r.error
    }))
    pump()
  }

  // 启动时核对上次没做完的。
  function restore() {
    for (const c of store.list()) {
      if (c.error) continue
      for (const r of store.runs(c.id).runs) {
        if (r.status === 'queued') change(c.id, r.id, (x) => Object.assign(x, r.job ? { status: 'stopped', sent: true, resumable: true } : { status: 'stopped', sent: false, error: '关闭前还在排队，没有发送' }))
        else if (r.status === 'working') check(c.id, r)
      }
    }
  }
  // 上次的进程可能还在收图。心跳新鲜，或者进程还在，就继续等：电脑刚睡醒时心跳是旧的，但它还活着。
  // 编号可能被别的程序用上，所以只信到生成时限加一点余量为止。
  const LONGEST = 15 * 60 * 1000
  function alive(dir, run) {
    const file = path.join(dir, 'alive')
    const st = fs.statSync(file, { throwIfNoEntry: false })
    if (!st) return false
    if (Date.now() - st.mtimeMs < 8000) return true
    if (Date.now() - (run.began ?? 0) > LONGEST) return false
    try {
      const pid = Number(fs.readFileSync(file, 'utf8'))
      // 0 和负数对系统来说是“一组进程”，会被误当成还在。
      if (!Number.isInteger(pid) || pid < 2) return false
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  function check(id, run) {
    const dir = workOf(id, run.id)
    const state = { now: 'checking', child: null }
    live.set(run.id, state)
    const look = () => {
      if (closed) return clearInterval(timer)
      const done = readJson(path.join(dir, 'result.json'))
      if (!done && alive(dir, run)) return
      clearInterval(timer)
      live.delete(run.id)
      const job = run.job ?? readJson(path.join(dir, 'job.json'))?.job
      if (!done && job) {
        begin(id, change(id, run.id, (r) => (r.job = job)) ?? run)
        return
      }
      settle(id, run.id, done ?? found(dir))
      pump()
    }
    const timer = setInterval(look, 1000)
    look()
  }

  // 界面的每个请求。路径只来自主进程的系统对话框，画布和文件都用编号。
  async function handle(req) {
    const id = req.canvas
    switch (req.kind) {
      case 'list':
        return { list: store.list() }
      case 'create':
        return { canvas: store.make(req.title) }
      case 'open': {
        const doc = store.doc(id)
        return { canvas: id, doc, runs: store.runs(id).runs.map(view) }
      }
      case 'save':
        return { canvas: id, rev: store.save(id, req.rev, req.doc).rev }
      case 'remove':
        guard(!store.runs(id).runs.some(busy), '还有卡片正在生成，等它结束或先停止')
        return { canvas: id, kept: path.basename(store.remove(id)) }
      case 'import': {
        const files = Array.isArray(req.paths) ? req.paths.slice(0, 30) : []
        const done = []
        const bad = []
        for (const f of files)
          try {
            done.push(store.importPicture(id, f))
          } catch (e) {
            bad.push(path.basename(String(f)).slice(0, 80) + '：' + e.message)
          }
        return { canvas: id, pictures: done, bad }
      }
      case 'paste': {
        guard(typeof req.data === 'string' && req.data.length <= 36 * 1024 * 1024, '图片超过 25 MB')
        store.doc(id)
        return { canvas: id, pictures: [store.addMedia(id, Buffer.from(req.data, 'base64'), 'image')], bad: [] }
      }
      case 'models': {
        const s = connect(req.profile)
        const list = await models(s.base, req.fresh === true)
        guard(list.length, s.name + ' 没有图片和视频的生成接口')
        return { profile: s.id, models: list.map(({ skus, needs, fallback, format, ...m }) => ({ ...m, picture: needs?.includes('image') || m.refs.min > 0 || undefined })) }
      }
      case 'quote':
        return { canvas: id, quote: show(await quote(id, req.card)) }
      case 'grant': {
        // 同意的是现在这个接收方：编号对不上说明设置刚变过，重新看一眼再点。
        const s = connect(store.doc(id).cards.find((c) => c.id === req.card)?.profile)
        guard(s.bind === req.bind, '模型服务的设置刚刚变了，请看过再同意')
        store.change(id, (all) => all.grants.includes(s.bind) || all.grants.push(s.bind))
        return { canvas: id }
      }
      case 'run':
        return { canvas: id, ...(await run(id, req.card, req.hash)) }
      case 'stop':
        return stop(id, req.run), { canvas: id }
      case 'resume':
        return resume(id, req.run), { canvas: id }
      case 'export':
        store.saveAs(id, req.media, req.to)
        return { canvas: id, saved: path.basename(req.to) }
      default:
        return fail('无效请求')
    }
  }

  return {
    handle,
    models,
    connect,
    quote: async (id, card) => show(await quote(id, card)),
    run,
    stop,
    resume,
    restore,
    grant(id, bind) {
      store.change(id, (all) => {
        if (!all.grants.includes(bind)) all.grants.push(bind)
      })
    },
    runs: (id) => store.runs(id).runs.map(view),
    active: (id) => store.runs(id).runs.some(busy),
    // 调度器要退出：不结束正在生成的进程，只放开它们，让它们自己收尾。
    close() {
      closed = true
      for (const { child } of live.values()) {
        if (!child) continue
        child.stdin.destroy()
        child.stdout.destroy()
        child.unref()
      }
    },
  }
}

module.exports = { create }
