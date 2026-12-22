// 技能库：把“我的”和“项目里的”技能合在一起管理。文件格式和安全检查在 skills.cjs，联网在 skills-github.cjs。
// 自己的状态（停用了哪些、项目里启用过哪些、从哪里装的）存在数据目录的 skills.json，不写进技能文件夹。
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const kit = require('./skills.cjs')
const github = require('./skills-github.cjs')
const { lineDiff } = require('./agent-tools.cjs')

const FILE = 'skills.json'
const MAX_PICK = 3
const KEEP = 15 * 60 * 1000
const fail = (m) => {
  throw Error(m)
}
const guard = (ok, m) => ok || fail(m)
const plainObject = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {})

// exposes(text)：内容里有没有已保存的密钥。clean(text)：遮住已保存的密钥，用于显示。
function create({ root, home, exposes, clean, env = process.env }) {
  const mineRoot = path.join(home, '.agents', 'skills')
  const file = path.join(root, FILE)
  const bin = path.join(root, 'skills-removed')
  let state = load()
  // 看过、还没装的内容。只留最近一次，十五分钟后作废；装的就是看过的那一份。
  let pending = null

  function load() {
    let raw = {}
    try {
      raw = plainObject(JSON.parse(fs.readFileSync(file, 'utf8')))
    } catch (e) {
      // 坏了就从默认开始：项目里的技能会回到“停用”，不会多启用什么。原文件留一份。
      if (e.code !== 'ENOENT') fs.copyFileSync(file, file + '.broken')
    }
    return { version: 1, off: Array.isArray(raw.off) ? raw.off.filter((x) => typeof x === 'string') : [], on: plainObject(raw.on), from: plainObject(raw.from) }
  }
  function save(next) {
    const temp = file + '.' + randomUUID()
    fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
    state = next
  }
  const idOf = (origin, at) => createHash('sha256').update(origin + '\n' + at).digest('hex').slice(0, 24)
  const tilde = (p) => (p === home || p.startsWith(home + path.sep) ? '~' + p.slice(home.length) : p)

  // project：{ source 源仓库路径, dir 当前对话的工作目录 }。没有打开项目就只有“我的”。
  function all(project) {
    const mine = kit.scan(mineRoot).map((s) => ({ ...s, origin: 'mine', id: idOf('mine', s.at), enabled: !s.error && !state.off.includes(s.at), from: state.from[s.at] }))
    if (!project?.dir) return mine
    let real
    try {
      real = fs.realpathSync.native(project.dir)
    } catch {
      return mine
    }
    const theirs = kit.scan(path.join(real, '.agents', 'skills'), { within: real }).map((s) => {
      const key = project.source + '\n' + path.basename(s.at)
      // 项目里的技能默认停用。启用的是看过的那一份内容，内容变了要重新启用。
      return { ...s, origin: 'project', key, id: idOf('project', key), enabled: !s.error && state.on[key] === s.hash, ...(state.on[key] && state.on[key] !== s.hash ? { changed: true } : {}) }
    })
    return [...theirs, ...mine]
  }
  const get = (project, id) => all(project).find((s) => s.id === id) ?? fail('没有找到这个技能，可能已经移走，请刷新')
  const own = (s) => {
    guard(s.origin === 'mine', '这是项目里的技能，请在项目里修改')
    guard(!s.linked, '这个技能是一个链接，请到它原来的位置管理')
    return s
  }
  const brief = (s) => ({
    id: s.id,
    name: clean(s.name),
    description: clean(s.description),
    origin: s.origin,
    enabled: s.enabled,
    changed: s.changed,
    linked: s.linked,
    error: s.error,
    warnings: s.warnings,
    license: s.license,
    compatibility: s.compatibility,
    tools: s.tools,
    place: clean(tilde(s.at)),
    files: s.files.map((f) => ({ ...f, path: clean(f.path) })),
    hash: s.hash,
    from: s.from && { repo: s.from.repo, path: s.from.path, sha: s.from.sha, at: s.from.at, touched: s.from.hash !== s.hash },
  })

  // ---------- 对话里选用 ----------
  function choose(project, ids) {
    if (ids === undefined) return []
    guard(Array.isArray(ids) && ids.length <= MAX_PICK && ids.every((x) => typeof x === 'string') && new Set(ids).size === ids.length, `一次最多选 ${MAX_PICK} 个技能`)
    const list = all(project)
    return ids.map((id) => {
      const s = list.find((x) => x.id === id) ?? fail('选用的技能已经不在了，请重新选择')
      guard(!s.error, s.name + '：' + s.error)
      guard(s.enabled, s.changed ? s.name + ' 的内容变了，请重新看过再启用' : s.name + ' 已停用，请先启用')
      guard(!exposes(s.body), s.name + ' 的正文里出现了已保存的密钥，不能发出')
      return s
    })
  }
  // 已经在这个对话里用过、现在仍然可用的技能，内置智能体可以继续读它附带的文件。
  const readable = (project, used) => {
    const list = all(project)
    return [...new Map(used.map((u) => [u.name, u.id]))].flatMap(([name, id]) => {
      const s = list.find((x) => x.id === id && x.enabled)
      return s && s.files.length > 1 ? [{ name, dir: s.dir }] : []
    })
  }

  // ---------- 安装 ----------
  const hold = (items, source) => {
    pending = { token: randomUUID(), at: Date.now(), items, source }
    const taken = new Set(kit.scan(mineRoot).map((s) => path.basename(s.at).toLowerCase()))
    return {
      token: pending.token,
      source: source && { repo: source.repo, sha: source.sha },
      items: items.map(({ look }) => ({
        path: clean(look.path),
        name: clean(look.name),
        description: clean(look.description),
        files: look.files.map((f) => ({ ...f, path: clean(f.path) })),
        text: clean(look.text ?? '').slice(0, 20000),
        tools: look.tools,
        license: look.license,
        warnings: look.warnings,
        problem: look.problem ?? (taken.has(look.name.toLowerCase()) ? '已经有同名的技能' : undefined),
      })),
    }
  }
  const held = (token) => {
    guard(pending && pending.token === token && Date.now() - pending.at < KEEP, '看过的内容已经过期，请重新打开')
    return pending
  }
  const looks = (entries, fallback) => {
    const found = kit.find(entries)
    guard(found.length, '里面没有技能：没有找到 SKILL.md')
    return found.map((s) => ({ files: s.files, look: kit.preview(s, fallback) }))
  }
  function openLocal(from) {
    guard(typeof from === 'string' && path.isAbsolute(from) && from.length <= 1024, '路径不对')
    const st = fs.statSync(from, { throwIfNoEntry: false })
    guard(st, '找不到选中的文件')
    if (st.isDirectory()) return hold(looks(kit.fromFolder(fs.realpathSync.native(from)), path.basename(from)))
    guard(st.isFile() && st.size <= 60 * 1024 * 1024, '请选文件夹，或不超过 60 MB 的 ZIP 压缩包')
    return hold(looks(kit.readZip(fs.readFileSync(from)), path.basename(from).replace(/\.(zip|skill)$/i, '')))
  }
  async function fetchRepo(src) {
    const sha = await github.latest(src, env)
    const zip = await github.archive(src, sha, env)
    // 压缩包最外面有一层“仓库-提交号”的文件夹。
    const inside = kit.readZip(zip).map((e) => ({ ...e, path: e.path.split('/').slice(1).join('/') })).filter((e) => e.path)
    return { sha, entries: inside }
  }
  async function openGitHub(input) {
    const src = github.parseSource(input)
    const { sha, entries } = await fetchRepo(src)
    const scoped = src.path ? entries.filter((e) => e.path.startsWith(src.path + '/')).map((e) => ({ ...e, path: e.path.slice(src.path.length + 1) })) : entries
    guard(scoped.length, '仓库里没有这个路径：' + src.path)
    const items = looks(scoped, (src.path || src.repo).split('/').pop())
    for (const x of items) x.at = [src.path, x.look.path].filter(Boolean).join('/')
    return hold(items, { repo: src.owner + '/' + src.repo, ref: src.ref, sha })
  }
  function install(token, picks) {
    const p = held(token)
    guard(Array.isArray(picks) && picks.length && picks.every((i) => Number.isInteger(i) && p.items[i]) && new Set(picks).size === picks.length, '请先选要安装的技能')
    const done = []
    const from = { ...state.from }
    for (const i of picks) {
      const { files, look, at } = p.items[i]
      if (look.problem) {
        done.push({ name: look.name, error: look.problem })
        continue
      }
      try {
        const target = kit.place(mineRoot, look.name, kit.load(files))
        if (p.source) from[target] = { ...p.source, path: at ?? '', hash: look.hash, at: Date.now() }
        else delete from[target]
        done.push({ name: look.name, id: idOf('mine', target) })
      } catch (e) {
        done.push({ name: look.name, error: e.message })
      }
    }
    save({ ...state, from, off: state.off.filter((x) => !done.some((d) => d.id && x === path.join(mineRoot, d.name))) })
    if (done.every((d) => d.id)) pending = null
    return { done: done.map((d) => ({ ...d, name: clean(d.name), error: d.error && clean(d.error) })) }
  }

  // ---------- 更新 ----------
  async function checkUpdate(s) {
    const src = own(s).from ?? fail('这个技能不是从 GitHub 安装的')
    const [owner, repo] = src.repo.split('/')
    const { sha, entries } = await fetchRepo({ owner, repo, ref: src.ref ?? '' })
    const here = entries.filter((e) => !src.path || e.path.startsWith(src.path + '/')).map((e) => ({ ...e, path: src.path ? e.path.slice(src.path.length + 1) : e.path }))
    const item = kit.find(here).find((x) => x.path === '')
    guard(item, '仓库里已经没有这个技能了')
    const look = kit.preview(item, s.name)
    guard(!look.problem, '新版本不能用：' + look.problem)
    if (look.hash === s.hash) {
      save({ ...state, from: { ...state.from, [s.at]: { ...src, sha, hash: s.hash, at: Date.now() } } })
      return { same: true, sha }
    }
    const read = (buf) => (buf && !buf.includes(0) ? buf.toString('utf8') : null)
    const old = new Map(kit.fromFolder(s.dir).map((f) => [f.path, f]))
    const now = new Map(item.files.map((f) => [f.path, f]))
    const changes = [...new Set([...old.keys(), ...now.keys()])].sort().flatMap((p) => {
      const [a, b] = [old.get(p)?.read(), now.get(p)?.read()]
      if (a && b && a.equals(b) && !!old.get(p).exec === !!now.get(p).exec) return []
      const [x, y] = [read(a), read(b)]
      const diff = (a && x === null) || (b && y === null) ? '二进制文件' : lineDiff(a ? x : null, b ? y : null)
      return [{ path: clean(p), action: !a ? 'create' : !b ? 'delete' : 'modify', diff: clean(diff).slice(0, 20000), ...(diff.length > 20000 ? { cut: true } : {}), ...(b && kit.isScript(now.get(p)) ? { script: true } : {}) }]
    })
    pending = { token: randomUUID(), at: Date.now(), update: { id: s.id, hash: s.hash, files: item.files, look, source: { ...src, sha } } }
    return { token: pending.token, sha, changes, touched: src.hash !== s.hash }
  }
  function applyUpdate(token) {
    const { update: u } = held(token)
    guard(u, '看过的内容已经过期，请重新检查更新')
    const s = own(get(null, u.id))
    guard(s.hash === u.hash, '这个技能刚刚又改过，请重新检查更新')
    guard(u.look.name === path.basename(s.at), '新版本改了名称（' + u.look.name + '），请重新安装')
    const files = kit.load(u.files)
    const kept = kit.retire(s.at, bin)
    try {
      kit.place(mineRoot, u.look.name, files)
    } catch (e) {
      fs.renameSync(kept, s.at)
      throw e
    }
    save({ ...state, from: { ...state.from, [s.at]: { ...u.source, hash: u.look.hash, at: Date.now() } } })
    pending = null
    return { kept: clean(tilde(kept)) }
  }

  // ---------- 自己写 ----------
  const line = (v, n, label) => {
    guard(typeof v === 'string' && v.trim() && v.trim().length <= n && !/[\r\n\u0000]/.test(v.trim()), label + '要写一行，不超过 ' + n + ' 字')
    return v.trim()
  }
  function write({ name, description, body }) {
    guard(kit.NAME.test(name ?? ''), '名称只能用小写字母、数字和短横线，最多 64 个字符，不能以短横线开头或结尾')
    guard(typeof body === 'string' && body.trim() && body.length <= kit.LIMITS.body, `正文要写内容，不超过 ${kit.LIMITS.body} 字`)
    const text = kit.compose({ name, description: line(description, 1024, '什么时候用'), body })
    guard(!exposes(text), '里面出现了已保存的密钥，请删掉再保存')
    const target = kit.place(mineRoot, name, [{ path: 'SKILL.md', data: Buffer.from(text), exec: false }])
    const from = { ...state.from }
    delete from[target]
    save({ ...state, from, off: state.off.filter((x) => x !== target) })
    return { made: idOf('mine', target) }
  }
  function edit(s, text, hash) {
    own(s)
    guard(s.hash === hash, '这个技能刚刚在别处改过，请重新打开再编辑')
    guard(typeof text === 'string' && Buffer.byteLength(text) <= kit.LIMITS.text, '内容太长')
    guard(!exposes(text), '里面出现了已保存的密钥，请删掉再保存')
    const info = kit.parse(text, path.basename(s.at))
    guard(!info.error, info.error)
    guard(info.name === path.basename(s.at), '名称要和文件夹名一致：' + path.basename(s.at))
    const at = path.join(s.dir, 'SKILL.md')
    const temp = path.join(s.dir, '.corvix-' + randomUUID())
    fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o644 })
    fs.renameSync(temp, at)
    return {}
  }

  // ---------- 导出 ----------
  const packed = (s) => kit.fromFolder(s.dir).map((f) => ({ path: f.path, exec: f.exec, data: f.read() }))
  function exportCheck(s) {
    guard(!s.error || /不能在对话里用/.test(s.error), s.error)
    const r = kit.check(packed(s), exposes)
    return { blocked: r.blocked.map(clean), personal: r.personal.map(clean), files: s.files.length }
  }
  function exportTo(s, to) {
    guard(typeof to === 'string' && path.isAbsolute(to), '没有选保存位置')
    const files = packed(s)
    const r = kit.check(files, exposes)
    guard(!r.blocked.length, '不能导出：' + r.blocked.map(clean).join('；'))
    const temp = to + '.' + randomUUID()
    fs.writeFileSync(temp, kit.pack(path.basename(s.at), files), { flag: 'wx', mode: 0o644 })
    fs.renameSync(temp, to)
    return { to: clean(tilde(to)) }
  }

  // 界面的每个请求。project 由调度器按当前对话给出。
  async function handle(req, project) {
    const s = () => get(project, req.skill)
    switch (req.kind) {
      case 'list':
        return { list: all(project).map(brief), project: project ? clean(path.basename(project.source)) : '' }
      case 'read': {
        const x = s()
        if (!req.path || req.path === 'SKILL.md') {
          const st = fs.statSync(path.join(x.dir, 'SKILL.md'), { throwIfNoEntry: false })
          guard(st?.isFile() && st.size <= kit.LIMITS.text, x.error || 'SKILL.md 读不了')
          const text = fs.readFileSync(path.join(x.dir, 'SKILL.md'), 'utf8')
          return { path: 'SKILL.md', text: clean(text), body: clean(x.body ?? ''), masked: clean(text) !== text, hash: x.hash }
        }
        const r = kit.readOne(x.dir, req.path)
        guard(!r.error, r.error)
        return { path: clean(r.path), text: clean(r.text) }
      }
      case 'toggle': {
        const x = s()
        if (req.on === true) guard(!x.error, x.error)
        if (x.origin === 'project') {
          const on = { ...state.on }
          if (req.on === true) {
            guard(req.hash === x.hash, '内容刚刚变了，请重新看过再启用')
            on[x.key] = x.hash
          } else delete on[x.key]
          save({ ...state, on })
        } else save({ ...state, off: req.on === true ? state.off.filter((p) => p !== x.at) : [...new Set([...state.off, x.at])] })
        return {}
      }
      case 'create':
        return write(req)
      case 'save':
        return edit(s(), req.text, req.hash)
      case 'remove': {
        const x = own(s())
        const kept = kit.retire(x.at, bin)
        const from = { ...state.from }
        delete from[x.at]
        save({ ...state, from, off: state.off.filter((p) => p !== x.at) })
        return { kept: clean(tilde(kept)) }
      }
      case 'open':
        return openLocal(req.path)
      case 'github':
        return openGitHub(req.source)
      case 'install':
        return install(req.token, req.picks)
      case 'check-update':
        return checkUpdate(s())
      case 'update':
        return applyUpdate(req.token)
      case 'export-check':
        return exportCheck(s())
      case 'export':
        return exportTo(s(), req.to)
      default:
        return fail('无效请求')
    }
  }
  return { handle, choose, readable, all, mineRoot }
}

module.exports = { create, FILE, MAX_PICK }
