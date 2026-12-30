// 画布的生成（A10）：算清要发什么、要花多少，用户点了才发；结果未知时绝不自动重发。
// 每次生成是 runs.json 里的一条记录，状态：
//   queued 排队，还没发出  working 进行中  done 完成  failed 失败  stopped 已停止
// 失败和停止的记录带 sent（服务可能已收到，可能已扣费）和 resumable（视频任务还能接着取）。
const fs = require('node:fs')
const path = require('node:path')
const { createLines } = require('./lines.cjs')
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
// log(event)：记一条审计，出错也不能影响调用方
function create({ root, store, service, secrets, exposes, clean, emit, every, env = {}, log = () => {} }) {
  const live = new Map()
  const lists = new Map()
  // 结果已经拿到、但记录写不进磁盘的：留在内存和临时目录里，定时再存，不当成丢了。
  const unsaved = new Map()
  // 只有本次启动后明确点过生成或续取的任务才有派发资格。磁盘上的 queued 只是历史事实。
  const pending = new Map()
  // 写不进记录、所以没有开始的：不再自动开始，要用户重新点。
  const refused = new Map()
  // 视频任务已经提交过、这时写不进记录的：稍后再接着取，只查询，不会重新提交。
  const later = new Map()
  let closed = false
  // 后台回调里出的错只影响这一次生成，不能让整个调度器退出。
  const safely = (fn) => {
    try {
      return fn()
    } catch (e) {
      try {
        log({ event: 'canvas-error', code: e.code ?? 'ERROR' })
      } catch {}
    }
  }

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
  // 此刻的全部依据：卡片、素材、提示词、接收方。一次读完，中间不等待；stamp 相同才算没变过。
  function inputs(id, cardId) {
    const doc = store.doc(id)
    const { runs, grants } = store.runs(id)
    const card = doc.cards.find((c) => c.id === cardId)
    guard(card?.kind.startsWith('gen-'), '这张卡片不能生成')
    const by = new Map(doc.cards.map((c) => [c.id, c]))
    const from = doc.edges.filter((e) => e.to === cardId).map((e) => ({ card: by.get(e.from), role: e.role ?? 'ref' }))
    const prompt = [...from.filter((x) => x.card.kind === 'text').map((x) => x.card.text), card.text].map((s) => (s ?? '').trim()).filter(Boolean).join('\n\n')
    const pictures = from.filter((x) => isPicture(x.card.kind)).map((x) => ({ media: pictureOf(x.card, runs), role: x.role }))
    let s = null
    let problem = ''
    try {
      guard(card.profile, '先选一个模型服务')
      s = connect(card.profile)
    } catch (e) {
      problem = e.message
    }
    const kind = card.kind === 'gen-image' ? 'image' : 'video'
    return { kind, prompt, pictures, model: card.model, params: card.params, s, problem, granted: !!s && grants.includes(s.bind), stamp: JSON.stringify([kind, prompt, pictures, card.model, card.params, s?.bind, s?.base, problem]) }
  }
  const mark = (bind, made, estimate) => createHash('sha256').update(JSON.stringify([bind, made.path, made.body, estimate])).digest('hex')
  async function quote(id, cardId) {
    const a = inputs(id, cardId)
    const { s, kind, prompt, pictures } = a
    const out = { card: cardId, prompt, images: [], stamp: a.stamp }
    if (s) Object.assign(out, { host: s.host, service: s.name, granted: a.granted, bind: s.bind })
    try {
      guard(!a.problem, a.problem)
      guard(a.model, '先选一个模型')
      const model = (await models(s.base)).find((m) => m.id === a.model && m.kind === kind)
      guard(model, '这个服务现在没有这个模型，请重新选')
      out.model = { id: model.id, name: model.name }
      guard(pictures.every((x) => x.media), '连进来的图片还没有生成，请先生成它')
      out.images = pictures
      const made = api.build(model, a.params, prompt, pictures.map((x) => ({ role: x.role, url: x.media })))
      out.params = made.params
      const count = { refs: pictures.filter((x) => x.role === 'ref').length, frames: pictures.filter((x) => x.role !== 'ref').length }
      out.estimate = kind === 'image' ? api.imageCost(await prices(s.base, model.id), made.params, count.refs) : api.videoCost(model, made.params, count)
      guard(!exposes(prompt), '提示词里出现了已保存的密钥，请删掉')
      // 用户看到的就是会发出的：接收方、模型、参数、提示词、图片或预计金额有任何变化，指纹都会变。
      out.hash = mark(s.bind, made, out.estimate)
      // 以后只用这一份，不再回头读卡片和设置。
      out.plan = { kind, profile: s.id, service: s.name, host: s.host, base: s.base, bind: s.bind, model: model.id, name: model.name, params: made.params, prompt, images: pictures, estimate: out.estimate }
    } catch (e) {
      out.problem = e.message
    }
    return out
  }
  const show = ({ plan, stamp, ...q }) => q
  // 等价格期间卡片或设置变了，就按新的重新算，不给出一份过时的。
  async function current(id, cardId) {
    for (let i = 0; ; i++) {
      const q = await quote(id, cardId)
      if (inputs(id, cardId).stamp === q.stamp) return q
      guard(i < 5, '内容一直在变，请稍后再试')
    }
  }

  // ---------- 记录 ----------
  const change = (id, runId, fn) =>
    store.change(id, (all) => {
      const run = all.runs.find((r) => r.id === runId)
      if (run) fn(run)
      return run
    })
  const view = ({ base, bind, seen, ...r }) => ({ ...r, ...refused.get(r.id)?.why, now: live.get(r.id)?.now })
  const tell = (id, run) => run && !closed && safely(() => emit({ id, run: view(run) }))
  const workOf = (id, runId) => store.at(id, 'work', runId)
  const drop = (dir) => {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {}
  }

  // intent 是用户这一次点击的编号。同一次点击不管送来几遍、中间有没有重启，最多发出一次。
  async function run(id, cardId, hash, intent) {
    guard(typeof intent === 'string' && /^[a-f0-9-]{36}$/.test(intent), '无效请求')
    const again = () => {
      for (const c of store.list()) {
        const had = c.error ? undefined : store.runs(c.id).runs.find((r) => r.intent === intent)
        guard(!had || (c.id === id && had.card === cardId && had.seen === hash), '这个请求编号已经用过了')
        if (had) return had
      }
    }
    const had = again()
    if (had) return { run: view(had) }
    const q = await current(id, cardId)
    guard(!q.problem, q.problem)
    guard(hash === q.hash, '卡片、连线、设置或价格刚刚变了，请看过再生成')
    // 从这里到记录写好之间没有等待：同意、内容和接收方都是同一时刻的。
    const twin = again()
    if (twin) return { run: view(twin) }
    guard(inputs(id, cardId).stamp === q.stamp, '卡片、连线或设置刚刚变了，请看过再生成')
    const run = { id: randomUUID(), intent, seen: hash, card: cardId, at: Date.now(), status: 'queued', ...q.plan }
    store.change(id, (all) => {
      guard(all.grants.includes(q.plan.bind), '还没有同意把这张画布的内容发给 ' + q.plan.host)
      guard(!all.runs.some((r) => r.card === cardId && busy(r) && !refused.has(r.id)), '这张卡片正在生成')
      all.runs.push(run)
    })
    pending.set(run.id, id)
    tell(id, run)
    pump()
    // 派发前的检查也可能拒绝请求，及时把这个结果带回批量窗口。
    const currentRun = safely(() => store.runs(id).runs.find((r) => r.id === run.id))
    return { run: view(currentRun ?? run) }
  }
  // 按先后开始，同时最多三个。某张画布读不了，不影响别的。
  function pump() {
    if (closed) return
    for (const [runId, id] of pending) {
      if (live.size >= AT_ONCE) return
      const all = safely(() => store.runs(id).runs)
      if (!all) continue
      const r = all.find((x) => x.id === runId)
      pending.delete(runId)
      if (r?.status === 'queued' && !live.has(runId)) begin(id, r)
    }
  }
  // 写不进终态时先让界面看到拒绝原因。补记只更新原队列项，不能覆盖之后的停止或续取。
  function refuse(id, runId, why) {
    refused.set(runId, { id, why })
    safely(() => {
      const saved = change(id, runId, (r) => {
        if (r.status === 'queued' || (r.status === 'working' && why.status === 'failed')) Object.assign(r, why)
      })
      refused.delete(runId)
      tell(id, saved)
    })
  }
  const DISK = (e) => (e.code && !/[\u4e00-\u9fff]/.test(e.message) ? '写不进磁盘（' + e.code + '）' : clean(e.message))
  // 发出之前先把状态写下来：写不进去就不发。之后不管断在哪里，都知道这条可能已经发出去了。
  function begin(id, run) {
    let started = false
    try {
      const s = connect(run.profile)
      // 已经提交过的视频只是去查结果，不会重新扣费：同一个服务、同一个地址就行，换过 Key 也能接着取。
      if (run.job) guard(s.id === run.profile && (run.base ? s.base === run.base : s.bind === run.bind), '这个模型服务的地址变了，取不到原来提交的视频。请在设置里改回原来的地址再试，不用重新生成')
      else guard(s.bind === run.bind, '模型服务的设置变了，没有发送，请重新生成')
      guard(store.runs(id).grants.includes(run.bind), '还没有同意发给 ' + run.host + '，没有发送')
      guard(!exposes(run.prompt), '提示词里出现了已保存的密钥，没有发送')
      let body = null
      if (!run.job) {
        // 排队期间卡片被删掉了：结果没有地方放，就不发，也不花钱。
        guard(store.doc(id).cards.some((c) => c.id === run.card), '卡片已经删掉，没有发送')
        let total = 0
        const pictures = run.images.map((x) => {
          // 发出去的必须是确认时看到的那几张：按内容指纹重新核对，用的就是核对过的这份数据。
          const data = store.readMedia(id, x.media, 'image')
          guard((total += data.length) <= api.LIMITS.refs, '连进来的图片合计超过 40 MB，没有发送')
          return { role: x.role, url: 'data:' + MIME[x.media.split('.')[1]] + ';base64,' + data.toString('base64') }
        })
        const model = lists.get(s.base)?.value.find((m) => m.id === run.model && m.kind === run.kind)
        guard(model, '模型列表过期了，没有发送，请重新生成')
        // 排队期间模型列表可能刷新过：再对一次指纹，和确认时不一样就不发。
        const names = run.images.map((x) => ({ role: x.role, url: x.media }))
        guard(mark(run.bind, api.build(model, run.params, run.prompt, names), run.estimate) === run.seen, '模型的参数刚刚变了，没有发送，请看过再生成')
        body = api.build(model, run.params, run.prompt, pictures).body
      }
      const dir = workOf(id, run.id)
      drop(dir)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const now = change(id, run.id, (r) => Object.assign(r, { status: 'working', began: Date.now(), sent: true }))
      guard(now, '没有这次生成的记录，没有发送')
      const child = spawn(process.execPath, [path.join(__dirname, 'media-runner.cjs'), run.id], { windowsHide: true, detached: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: dir, env: { ...require('./platform.cjs').systemEnv(), HOME: root, TMPDIR: root, PATH: process.platform === 'win32' ? process.env.PATH : '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1', ...env } })
      const state = { child, now: '', result: null }
      live.set(run.id, state)
      started = true
      tell(id, now)
      child.on('error', () => {})
      child.stdin.on('error', () => {})
      createLines(child.stdout).on('line', (l) =>
        safely(() => {
          const m = JSON.parse(l)
          if (m.done) state.result = m.done
          // 编号先由生成进程写进自己的目录；这里存不下也不要紧，结束或重启时会再从那里取。
          if (m.job && !exposes(m.job)) return tell(id, change(id, run.id, (r) => {
            r.job = m.job
            if (m.cost != null) r.cost = m.cost
          }))
          if (m.status) {
            state.now = m.status
            tell(id, store.runs(id).runs.find((r) => r.id === run.id))
          }
        }),
      )
      child.on('close', () => {
        live.delete(run.id)
        if (closed) return
        safely(() => settle(id, run.id, state.result ?? found(dir)))
        safely(pump)
      })
      child.stdin.write(JSON.stringify({ kind: run.kind, base: s.base, key: s.key, body, dir, job: run.job, secrets: secrets(), ...(every ? { every } : {}) }) + '\n')
    } catch (e) {
      if (started) return
      live.delete(run.id)
      const why = { status: run.job ? 'stopped' : 'failed', error: DISK(e) + (run.job || /没有发送/.test(e.message) ? '' : '，没有发送'), sent: !!run.job, ...(run.job ? { resumable: true } : {}) }
      // 连这条说明都写不进去：记在内存里，不再自动开始，界面照样能看到原因。
      if (!run.job) {
        refuse(id, run.id, why)
        if (refused.has(run.id)) tell(id, run)
        return
      }
      const saved = safely(() => change(id, run.id, (r) => Object.assign(r, why)))
      if (saved) return tell(id, saved)
      live.set(run.id, { child: null, now: 'checking' })
      later.set(run.id, { id, job: run.job, status: run.status })
      tell(id, run)
    }
  }
  const readJson = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      return null
    }
  }
  const jobIn = (dir) => {
    const job = readJson(path.join(dir, 'job.json'))?.job
    return typeof job === 'string' && !exposes(job) ? job : undefined
  }
  const found = (dir) => readJson(path.join(dir, 'result.json')) ?? { error: '生成进程中途断开了，结果未知，可能已经扣费', sent: true, ...(jobIn(dir) ? { job: jobIn(dir), resumable: true } : {}) }
  // 收下一次生成的结果。图片视频先存好，再写记录；记录写不进去就先留着，定时再写。
  function settle(id, runId, r) {
    const dir = workOf(id, runId)
    const cost = (x) => r.cost ?? x.cost ?? null
    let out
    try {
      if (r.ok) {
        const files = r.files.map((f) => store.addMedia(id, fs.readFileSync(path.join(dir, path.basename(f.name))), f.name.endsWith('mp4') || f.name.endsWith('webm') ? 'video' : 'image'))
        out = { status: 'done', files, sent: true, ...(r.note ? { note: r.note } : {}) }
      } else out = { status: r.stopped ? 'stopped' : 'failed', sent: r.sent === true, ...(r.error ? { error: clean(r.error) } : {}), ...(r.resumable || (r.stopped && r.job) ? { resumable: true } : {}) }
    } catch (e) {
      // 已经生成好、只是存不下：临时目录留着，腾出空间后还能再收一次。
      out = { status: 'failed', sent: true, error: '已经生成，但没能存进画布（' + (e.code ?? clean(e.message)) + '）', kept: true }
    }
    try {
      const run = change(id, runId, (x) => {
        for (const k of ['error', 'resumable', 'kept', 'note']) delete x[k]
        Object.assign(x, out, { cost: cost(x), seconds: (x.seconds ?? 0) + (r.seconds ?? 0), ...(r.job && !exposes(r.job) ? { job: r.job } : {}) })
      })
      unsaved.delete(runId)
      live.delete(runId)
      tell(id, run)
      if (!out.kept) drop(dir)
      // 再收一次时要用。生成进程没写成的，这里补上。
      else if (!readJson(path.join(dir, 'result.json'))) safely(() => fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(r), { mode: 0o600 }))
    } catch (e) {
      // 这张卡片仍算“正在生成”，不能再点，免得为同一张图花两次钱。
      if (!unsaved.has(runId)) safely(() => log({ event: 'canvas-unsaved', code: e.code ?? 'ERROR' }))
      unsaved.set(runId, { id, r })
      live.set(runId, { child: null, now: 'saving' })
      safely(() => tell(id, store.runs(id).runs.find((x) => x.id === runId)))
    }
  }
  const saver = setInterval(() => {
    for (const [runId, { id, why }] of [...refused]) refuse(id, runId, why)
    for (const [runId, { id, r }] of [...unsaved]) safely(() => settle(id, runId, r))
    for (const [runId, { id, job, status }] of [...later]) {
      const all = safely(() => store.runs(id).runs)
      if (!all) continue
      const current = all.find((r) => r.id === runId)
      later.delete(runId)
      live.delete(runId)
      if (current?.status === status && current.job === job) begin(id, current)
    }
    // 三个名额都被补存占用时，最后一个子进程已经退出，不会再有 close 来推动队列。
    if (pending.size) safely(pump)
  }, every ? 200 : 5000)
  saver.unref?.()

  function stop(id, runId) {
    const run = store.runs(id).runs.find((r) => r.id === runId)
    guard(run && busy(run), '这次生成已经结束了')
    const now = live.get(runId)
    if (now?.child) return void now.child.kill('SIGTERM')
    // 重启恢复的续取仍标成 working，手动续取才是 queued。两种等待都要先撤销唤醒源，
    // 再写停止记录。磁盘仍只读时沿用补存队列，只重试落盘，不再轮询服务。
    if (now?.now === 'checking' && run.kind === 'video') {
      const dir = workOf(id, runId)
      const done = readJson(path.join(dir, 'result.json'))
      const job = run.job ?? jobIn(dir)
      if (done || job) {
        now.cancelCheck?.()
        later.delete(runId)
        pending.delete(runId)
        // 旧进程刚写完时优先收下真实结果，避免丢掉已经下载的文件或服务报费。
        const result = done ?? { stopped: true, sent: true, resumable: true, job }
        settle(id, runId, result)
        if (!done && unsaved.has(runId) && run.status === 'working') {
          // 主记录恢复可写前可能再次退出。沿用恢复流程已识别的结果文件，不覆盖旧进程的结果。
          const file = path.join(dir, 'result.json')
          safely(() => fs.writeFileSync(file, JSON.stringify(result), { flag: 'wx', mode: 0o600 }))
          guard(readJson(file), '本次已停止续取，但停止记录未能保存。请恢复磁盘写入并等到显示已停止后再退出。')
        }
        pump()
        return
      }
    }
    guard(now?.now !== 'saving', '正在保存生成记录，请稍等')
    guard(run.status === 'queued', '正在核对上次的结果，请稍等')
    // 排队接着取的视频，任务早就提交过，停下来也不能说成没有发出。
    const saved = change(id, runId, (r) => Object.assign(r, { status: 'stopped', ...(r.job ? { sent: true, resumable: true } : { sent: false }) }))
    pending.delete(runId)
    if (later.delete(runId)) live.delete(runId)
    refused.delete(runId)
    tell(id, saved)
    pump()
  }
  // 视频任务还在服务那边：用编号接着取，不会再扣一次。存不下的：再收一次。
  function resume(id, runId) {
    const all = store.runs(id).runs
    const run = all.find((r) => r.id === runId)
    guard(run && !busy(run) && (run.kept || (run.resumable && run.job)), '这次生成不能接着取')
    guard(!all.some((r) => r.card === run.card && busy(r)), '这张卡片正在生成')
    if (run.kept) return settle(id, runId, readJson(path.join(workOf(id, runId), 'result.json')) ?? fail('临时文件已经不在了'))
    const queued = change(id, runId, (r) => {
      r.status = 'queued'
      r.sent = true
      delete r.error
    })
    refused.delete(runId)
    pending.set(runId, id)
    tell(id, queued)
    pump()
  }

  // 启动时核对上次没做完的。
  function restore() {
    for (const c of store.list()) {
      if (c.error) continue
      safely(() => {
        for (const r of store.runs(c.id).runs) {
          if (r.status === 'queued') refuse(c.id, r.id, r.job ? { status: 'stopped', sent: true, resumable: true } : { status: 'stopped', sent: false, error: '关闭前还在排队，没有发送' })
          else if (r.status === 'working') check(c.id, r)
        }
      })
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
    const look = () =>
      safely(() => {
        if (closed) return clearInterval(timer)
        const done = readJson(path.join(dir, 'result.json'))
        if (!done && alive(dir, run)) return
        const job = run.job ?? jobIn(dir)
        if (!done && job) {
          // 编号若只在临时目录里，要等它进入运行记录才能清理目录、接着查询。
          const now = run.job ? run : change(id, run.id, (r) => {
            r.job = job
            const cost = readJson(path.join(dir, 'job.json'))?.cost
            if (Number.isFinite(cost) && cost >= 0) r.cost = cost
          })
          clearInterval(timer)
          live.delete(run.id)
          return begin(id, now)
        }
        clearInterval(timer)
        settle(id, run.id, done ?? found(dir))
        pump()
      })
    const timer = setInterval(look, 1000)
    live.set(run.id, { now: 'checking', child: null, cancelCheck: () => clearInterval(timer) })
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
      case 'catalog':
      case 'models': {
        // 新增服务时只查公开目录。既不查钥匙串中的绑定，也不把输入的 Key 交给网络层。
        const preview = req.kind === 'catalog'
        if (preview) {
          guard(typeof req.baseUrl === 'string' && req.baseUrl.length <= 500 && !/[?#]/.test(req.baseUrl) && !exposes(req.baseUrl), '请检查 Base URL，地址中不能包含密钥或参数')
        }
        const s = preview ? { base: api.root(req.baseUrl), name: '这个服务' } : connect(req.profile)
        const list = await models(s.base, preview || req.fresh === true)
        guard(list.length, s.name + ' 没有图片和视频的生成接口')
        return { profile: s.id, models: list.map(({ skus, needs, fallback, format, ...m }) => ({ ...m, picture: needs?.includes('image') || m.refs.min > 0 || undefined })) }
      }
      case 'quote':
        return { canvas: id, quote: show(await current(id, req.card)) }
      case 'grant': {
        // 同意的是现在这个接收方：编号对不上说明设置刚变过，重新看一眼再点。
        const s = connect(store.doc(id).cards.find((c) => c.id === req.card)?.profile)
        guard(s.bind === req.bind, '模型服务的设置刚刚变了，请看过再同意')
        store.change(id, (all) => all.grants.includes(s.bind) || all.grants.push(s.bind))
        return { canvas: id }
      }
      case 'run':
        return { canvas: id, ...(await run(id, req.card, req.hash, req.id)) }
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
    quote: async (id, card) => show(await current(id, card)),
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
    running: () => !!(live.size || pending.size || later.size || unsaved.size),
    // 调度器要退出：不结束正在生成的进程，只放开它们，让它们自己收尾。
    close() {
      closed = true
      clearInterval(saver)
      for (const { child, cancelCheck } of live.values()) {
        cancelCheck?.()
        if (!child) continue
        child.stdin.destroy()
        child.stdout.destroy()
        child.unref()
      }
    },
  }
}

module.exports = { create }
