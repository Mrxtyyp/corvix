// 画布的保存（A10）。每张画布一个目录：
//   canvas.json  卡片、连线、位置。界面整份提交，带修订号，对不上就拒绝
//   runs.json    每次生成的记录和同意过的接收方。只由调度器写，界面改不了
//   media/       图片和视频，文件名是内容的指纹，同样的内容只存一份
//   work/        正在生成的临时目录
const fs = require('node:fs')
const path = require('node:path')
const { traces, cleaner, scrubFields, residue } = require('./redact.cjs')
const { createHash, randomUUID } = require('node:crypto')
const { whole } = require('./media-api.cjs')

const MAX = { cards: 500, edges: 2000, text: 20000, title: 80, doc: 4 * 1024 * 1024, picture: 25 * 1024 * 1024 }
const KINDS = ['text', 'image', 'gen-image', 'gen-video']
const ID = /^[A-Za-z0-9-]{1,40}$/
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const MEDIA = /^[0-9a-f]{64}\.(png|jpeg|webp|mp4|webm)$/
const fail = (m) => {
  throw Error(m)
}
// 画布和生成记录里放文字的字段。编号、模型、地址和素材指纹不改写，否则连线、续取和核对会对不上。
const TEXT = new Set(['title', 'text', 'name', 'prompt', 'error', 'note', 'service'])
const isText = (k) => TEXT.has(k)
const guard = (ok, m) => ok || fail(m)
const num = (x, min, max, label) => {
  guard(Number.isFinite(x) && x >= min && x <= max, label + '不对')
  return Math.round(x * 100) / 100
}
const line = (x, n) => (typeof x === 'string' ? x.replace(/[\r\n\u0000]+/g, ' ').trim().slice(0, n) : '')

// 什么能连到什么。role 只用在连到视频的图片上。
const canLink = (from, to) => (to === 'gen-image' || to === 'gen-video') && from !== 'gen-video'
const isPicture = (kind) => kind === 'image' || kind === 'gen-image'
const ROLES = ['first', 'last', 'ref']

// 只留认得的字段。结构不对就拒绝整份，不悄悄丢掉用户的内容。
function tidy(doc) {
  guard(doc && typeof doc === 'object' && Array.isArray(doc.cards) && Array.isArray(doc.edges), '画布内容不对')
  guard(doc.cards.length <= MAX.cards, `一张画布最多 ${MAX.cards} 张卡片`)
  guard(doc.edges.length <= MAX.edges, '连线太多')
  const cards = doc.cards.map((c) => {
    guard(c && ID.test(c.id ?? '') && KINDS.includes(c.kind), '有一张卡片的内容不对')
    const out = { id: c.id, kind: c.kind, x: num(c.x, -1e6, 1e6, '卡片位置'), y: num(c.y, -1e6, 1e6, '卡片位置'), w: num(c.w, 80, 2000, '卡片宽度') }
    if (c.kind !== 'image') {
      guard(c.text === undefined || (typeof c.text === 'string' && c.text.length <= MAX.text), `一张卡片最多写 ${MAX.text} 字`)
      if (c.text) out.text = c.text
    }
    if (c.kind === 'image') {
      guard(MEDIA.test(c.media ?? '') && /(png|jpeg|webp)$/.test(c.media), '图片卡片没有图片')
      out.media = c.media
      if (c.name) out.name = line(c.name, 120)
    }
    if (c.kind.startsWith('gen-')) {
      if (c.profile !== undefined) {
        guard(ID.test(c.profile), '模型服务不对')
        out.profile = c.profile
      }
      if (c.model !== undefined) {
        guard(typeof c.model === 'string' && c.model.length <= 200, '模型不对')
        out.model = c.model
      }
      if (c.pick !== undefined) {
        guard(MEDIA.test(c.pick), '选中的版本不对')
        out.pick = c.pick
      }
      const p = c.params ?? {}
      out.params = {}
      for (const k of ['resolution', 'aspect', 'quality']) if (typeof p[k] === 'string' && p[k].length <= 32) out.params[k] = p[k]
      for (const k of ['n', 'duration']) if (Number.isInteger(p[k]) && p[k] > 0 && p[k] <= 120) out.params[k] = p[k]
      if (typeof p.audio === 'boolean') out.params.audio = p.audio
    }
    return out
  })
  const by = new Map(cards.map((c) => [c.id, c]))
  guard(by.size === cards.length, '有两张卡片的编号相同')
  const seen = new Set()
  const edges = doc.edges.map((e) => {
    const [a, b] = [by.get(e?.from), by.get(e?.to)]
    guard(a && b && a !== b, '有一条线没有连好')
    guard(canLink(a.kind, b.kind), '这两种卡片不能连')
    guard(!seen.has(e.from + ' ' + e.to), '同样的两张卡片连了两次')
    seen.add(e.from + ' ' + e.to)
    const out = { from: e.from, to: e.to }
    if (b.kind === 'gen-video' && isPicture(a.kind)) out.role = ROLES.includes(e.role) ? e.role : 'first'
    return out
  })
  // 图片可以接着生成图片，但不能绕成一圈。
  const next = Map.groupBy(edges, (e) => e.from)
  const state = new Map()
  const visit = (id) => {
    if (state.get(id) === 1) fail('连线绕成了一圈')
    if (state.get(id)) return
    state.set(id, 1)
    for (const e of next.get(id) ?? []) visit(e.to)
    state.set(id, 2)
  }
  for (const c of cards) visit(c.id)
  const v = doc.view ?? {}
  const view = Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z) ? { x: num(v.x, -1e8, 1e8, '视图'), y: num(v.y, -1e8, 1e8, '视图'), z: Math.min(4, Math.max(0.05, v.z)) } : { x: 0, y: 0, z: 1 }
  return { title: line(doc.title, MAX.title) || '未命名画布', cards, edges, view }
}

function create({ root, exposes }) {
  const base = path.join(root, 'canvases')
  const bin = path.join(root, 'canvases-removed')
  const swept = path.join(base, 'purged.json')
  const dirOf = (id) => {
    guard(UUID.test(id ?? ''), '没有这张画布')
    return path.join(base, id)
  }
  const at = (id, ...rest) => path.join(dirOf(id), ...rest)
  const write = (file, data) => {
    const temp = file + '.' + randomUUID()
    fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  }
  const load = (file, missing) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (e) {
      fail(e.code === 'ENOENT' ? missing : '画布文件读不了，没有改动它 · ' + path.basename(file))
    }
  }
  const folders = () =>
    [base, bin].flatMap((d) => {
      try {
        return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(d, e.name))
      } catch (e) {
        if (e.code === 'ENOENT') return []
        throw e
      }
    })
  const doc = (id) => load(at(id, 'canvas.json'), '没有这张画布，可能已经移走')
  const log = (id) => load(at(id, 'runs.json'), '没有这张画布，可能已经移走')
  const same = (x) => createHash('sha256').update(x).digest('hex')

  // 读一个登记在画布里的文件。名字就是内容的指纹，只在 media 目录里找，不跟随链接。
  function mediaPath(id, name) {
    guard(MEDIA.test(name ?? ''), '没有这个文件')
    const file = at(id, 'media', name)
    const st = fs.lstatSync(file, { throwIfNoEntry: false })
    guard(st?.isFile(), '这个文件不在了')
    return file
  }
  // 取出一个文件的内容，并确认还是登记时的那一份：名字就是内容的指纹，被换过、截断过的都不给。
  function readMedia(id, name, want) {
    const data = fs.readFileSync(mediaPath(id, name))
    const s = whole(data)
    guard(same(data) === name.split('.')[0] && s && s.type === name.split('.')[1] && (!want || s.kind === want), '画布里的文件被改过或损坏了，请重新导入')
    return data
  }
  function addMedia(id, data, want) {
    const s = whole(data)
    guard(s && (!want || s.kind === want), want === 'video' ? '不是能识别的视频，或者不完整' : '只支持完整的 PNG、JPEG 和 WebP 图片')
    const name = same(data) + '.' + s.type
    const file = at(id, 'media', name)
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      const temp = at(id, 'media', '.' + randomUUID())
      fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' })
      fs.renameSync(temp, file)
    }
    return { media: name, type: s.type, bytes: data.length, ...(s.w ? { w: s.w, h: s.h } : {}) }
  }

  return {
    base,
    at,
    mediaPath,
    readMedia,
    addMedia,
    runs: log,
    doc,
    list() {
      let names = []
      try {
        names = fs.readdirSync(base)
      } catch (e) {
        if (e.code !== 'ENOENT') throw e
      }
      return names
        .filter((n) => UUID.test(n))
        .map((id) => {
          try {
            const d = doc(id)
            const { runs } = log(id)
            const spent = runs.reduce((n, r) => n + (r.cost ?? 0), 0)
            const last = runs.findLast((r) => r.files?.some((f) => f.type !== 'mp4' && f.type !== 'webm'))
            return { id, title: d.title, at: d.at, cards: d.cards.length, spent, unknown: runs.filter((r) => r.sent && r.cost == null).length, cover: last?.files.find((f) => f.w)?.media ?? d.cards.find((c) => c.media)?.media }
          } catch (e) {
            return { id, title: '打不开的画布', at: 0, cards: 0, spent: 0, unknown: 0, error: e.message }
          }
        })
        .sort((a, b) => b.at - a.at)
    },
    make(title) {
      const id = randomUUID()
      fs.mkdirSync(at(id, 'media'), { recursive: true, mode: 0o700 })
      fs.mkdirSync(at(id, 'work'), { mode: 0o700 })
      write(at(id, 'runs.json'), { v: 1, runs: [], grants: [] })
      write(at(id, 'canvas.json'), { v: 1, rev: 1, at: Date.now(), ...tidy({ title, cards: [], edges: [] }) })
      return id
    },
    save(id, rev, next) {
      const now = doc(id)
      guard(now.rev === rev, '这张画布刚刚在别处改过，请重新打开')
      const clean = tidy(next)
      const raw = JSON.stringify(clean)
      guard(Buffer.byteLength(raw) <= MAX.doc, '画布内容太多，放不下了')
      guard(!exposes(raw), '里面出现了已保存的密钥，请删掉，现在还没有保存')
      const had = new Set(now.cards.map((c) => c.media))
      for (const c of clean.cards) if (c.media && !had.has(c.media)) mediaPath(id, c.media)
      const out = { v: 1, rev: rev + 1, at: Date.now(), ...clean }
      write(at(id, 'canvas.json'), out)
      return out
    },
    // 移走而不是删除，需要时能搬回来。
    remove(id) {
      fs.mkdirSync(bin, { recursive: true, mode: 0o700 })
      const to = path.join(bin, new Date().toISOString().replace(/[:.]/g, '-') + '-' + id)
      fs.renameSync(dirOf(id), to)
      return to
    },
    importPicture(id, file) {
      guard(typeof file === 'string' && path.isAbsolute(file), '没有选图片')
      const st = fs.statSync(file, { throwIfNoEntry: false })
      guard(st?.isFile(), '找不到选中的图片')
      guard(st.size <= MAX.picture, '图片超过 25 MB')
      doc(id)
      return { ...addMedia(id, fs.readFileSync(file), 'image'), name: line(path.basename(file), 120) }
    },
    saveAs(id, name, to) {
      const data = readMedia(id, name)
      guard(typeof to === 'string' && path.isAbsolute(to), '没有选保存位置')
      const temp = to + '.' + randomUUID()
      fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o644 })
      fs.renameSync(temp, to)
    },
    // 哪些密钥条目已经清理过画布。只记条目名，不记密钥。还没有画布时没有要清理的，返回 null。
    purged() {
      if (!folders().length) return null
      try {
        const refs = JSON.parse(fs.readFileSync(swept, 'utf8'))
        return Array.isArray(refs) ? refs : []
      } catch {
        return []
      }
    },
    markPurged(refs) {
      if (!refs.length) return
      const previous = this.purged()
      if (previous === null) return
      // 可能只剩移走的画布，登记文件的父目录已经不在了。
      fs.mkdirSync(base, { recursive: true, mode: 0o700 })
      write(swept, [...new Set([...previous, ...refs])])
    },
    // 后来才存成密钥的文字，从全部画布里清掉，包括移走的。修订号不变：界面上打开的画布还能接着保存。
    // 返回 { failed, fixed }：没能清理的文件数；不能改写的字段里还有几处。
    purge(keys, known) {
      const clean = cleaner(known)
      const n = { failed: 0, fixed: 0 }
      for (const dir of folders())
        for (const name of ['canvas.json', 'runs.json']) {
          const file = path.join(dir, name)
          try {
            const raw = fs.readFileSync(file, 'utf8')
            if (!traces(raw, keys)) continue
            const before = JSON.parse(raw)
            const after = scrubFields(before, clean, isText)
            const left = residue(after, keys, isText)
            guard(!left.text, '正文里仍能读出密钥')
            n.fixed += left.fixed
            if (JSON.stringify(after) !== JSON.stringify(before)) write(file, after)
          } catch (e) {
            if (e.code !== 'ENOENT') n.failed++
          }
        }
      return n
    },
    // 生成记录只在这里改。change 直接改传进去的记录。
    change(id, fn) {
      const all = log(id)
      const out = fn(all)
      write(at(id, 'runs.json'), all)
      return out
    },
  }
}

module.exports = { create, tidy, canLink, isPicture, MAX, MEDIA, UUID }
