// 内置智能体的本地工具（PRD F07–F09）。全部限定在任务工作树内：
// - 读取：先解析真实路径再判断范围；默认排除版本库内部、凭据类文件、依赖和构建产物；越界、符号链接指向外部、
//   不可读、过大、二进制都跳过并写明原因。
// - 补丁：先生成待确认方案（含差异），批准后才写；写入前重读目标文件，内容变了或新文件重名就阻止。
//   中途失败列出已写、未写、状态未知的文件，停止后续，不自动回滚。
// - 命令：不经过 shell，只在工作树里运行，最小环境变量（不含代理、密钥），有超时和输出上限。
// - 发给模型的结果有长度上限：没给全的一律写明缺了多少、怎样继续，不能让模型以为看全了。
const fs = require('node:fs')
const path = require('node:path')
const { isUtf8 } = require('node:buffer')
const { createHash, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { StringDecoder } = require('node:string_decoder')

// diff：单个文件的差异超过这个长度就拒绝（界面必须能完整展示将写入的内容，不截断）。args：命令参数个数上限，超出拒绝。
const LIMITS = { file: 256 * 1024, list: 500, search: 200, scan: 5000, result: 64 * 1024, output: 24 * 1024, timeout: 120000, patchFiles: 20, diff: 20000, args: 50 }
// 名称比较一律不分大小写（macOS 默认卷不区分大小写，.GIT 就是 .git）。
const EXCLUDE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'out', '.next', '.cache', 'coverage', 'target', '.venv', 'venv', '__pycache__'])
// .env 开头的一律排除（.env、.env.local、.envrc、.env-example……）。
const EXCLUDE_FILE = /^(\.env.*|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|\.npmrc|\.netrc|\.pypirc|credentials(\.json)?|secrets?\.(json|ya?ml|toml))$/i
const excludedDir = (name) => EXCLUDE_DIRS.has(String(name).toLowerCase())
const excludedFile = (name) => EXCLUDE_FILE.test(String(name))
// 一串路径分段里：任何一级目录被排除，或最后一级文件名被排除，都算排除。
function excludedPath(parts) {
  if (parts.slice(0, -1).some(excludedDir)) return '默认排除的目录（版本库内部、依赖或构建产物）'
  const last = parts.at(-1) ?? ''
  if (excludedDir(last)) return '默认排除的目录（版本库内部、依赖或构建产物）'
  if (excludedFile(last)) return '凭据类文件默认排除'
  return ''
}

const sha = (data) => createHash('sha256').update(data).digest('hex')

// 把模型给的相对路径解析成工作树里的真实路径。allowMissing：新建文件时目标可以不存在，但父目录必须存在且在范围内。
function resolveIn(workspace, rel, { allowMissing = false } = {}) {
  if (typeof rel !== 'string' || !rel.trim() || rel.length > 1024) return { ok: false, reason: '路径无效' }
  if (process.platform === 'win32' && !require('./platform.cjs').safeWindowsPath(rel)) return { ok: false, reason: 'Windows 路径无效' }
  if (path.isAbsolute(rel)) return { ok: false, reason: '只接受工作树内的相对路径' }
  const root = fs.realpathSync.native(workspace)
  const joined = path.resolve(root, rel)
  const inside = (p) => p === root || p.startsWith(root + path.sep)
  if (!inside(joined)) return { ok: false, reason: '路径越出工作树' }
  // 先查模型给的路径本身。
  const asked = excludedPath(path.relative(root, joined).split(path.sep))
  if (asked) return { ok: false, reason: asked }
  let real
  try {
    real = fs.realpathSync.native(joined)
  } catch {
    if (!allowMissing) return { ok: false, reason: '文件不存在' }
    let parent
    try {
      parent = fs.realpathSync.native(path.dirname(joined))
    } catch {
      return { ok: false, reason: '父目录不存在' }
    }
    if (!inside(parent)) return { ok: false, reason: '父目录通过符号链接指向工作树外' }
    // 新建文件：再按真实父目录查一次（父目录可能是指向排除目录的别名）。
    const target = path.join(parent, path.basename(joined))
    const viaParent = excludedPath(path.relative(root, target).split(path.sep))
    if (viaParent) return { ok: false, reason: viaParent }
    return { ok: true, abs: target, rel: path.relative(root, target).split(path.sep).join('/'), exists: false }
  }
  if (!inside(real)) return { ok: false, reason: '符号链接指向工作树外' }
  // 再查解析后的真实路径：工作树内指向排除文件或目录的别名同样拒绝。
  const resolved = excludedPath(path.relative(root, real).split(path.sep).filter(Boolean))
  if (resolved) return { ok: false, reason: resolved + '（经链接解析后）' }
  return { ok: true, abs: real, rel: path.relative(root, real).split(path.sep).join('/') || '.', exists: true }
}

function listDir(workspace, rel = '.') {
  const r = resolveIn(workspace, rel)
  if (!r.ok) return { error: r.reason }
  if (!fs.statSync(r.abs).isDirectory()) return { error: '不是目录' }
  const entries = []
  let skipped = 0
  let more = 0
  for (const d of fs.readdirSync(r.abs, { withFileTypes: true })) {
    if (excludedDir(d.name) || excludedFile(d.name)) {
      skipped++
      continue
    }
    if (entries.length >= LIMITS.list) {
      more++
      continue
    }
    entries.push({ name: d.name, type: d.isDirectory() ? 'dir' : d.isSymbolicLink() ? 'link' : 'file' })
  }
  return { path: r.rel, ...unlisted(more), entries, skipped }
}
const unlisted = (more) => (more ? { more, note: `还有 ${more} 项没有列出，可以用 search 查找，或查看具体的子目录` } : {})

// 给界面的目录树用：范围和 listDir 相同，目录排在前面，如实说明有多少项没列出来。
function browse(workspace, rel = '.') {
  const r = resolveIn(workspace, rel)
  if (!r.ok) return { error: r.reason }
  if (!fs.statSync(r.abs).isDirectory()) return { error: '不是目录' }
  const all = fs.readdirSync(r.abs, { withFileTypes: true })
  const kept = all.filter((d) => !excludedDir(d.name) && !excludedFile(d.name))
  const list = kept
    .map((d) => ({ name: d.name, type: d.isDirectory() ? 'dir' : d.isSymbolicLink() ? 'link' : 'file' }))
    .sort((a, b) => (a.type === 'dir') === (b.type === 'dir') ? (a.name < b.name ? -1 : 1) : a.type === 'dir' ? -1 : 1)
  return { entries: list.slice(0, LIMITS.list), more: Math.max(0, list.length - LIMITS.list), skipped: all.length - kept.length }
}

function readText(abs) {
  const st = fs.statSync(abs)
  if (!st.isFile()) return { error: '不是普通文件' }
  // 硬链接的几个名字是同一个文件，其中可能有 .env 这样受保护的名字，或在工作树外面，从这个名字看不出来。
  if (st.nlink > 1) return { error: '这个文件有多个硬链接，没法确认是不是受保护的文件，不读取' }
  if (st.size > LIMITS.file) return { error: `文件过大（${st.size} 字节，上限 ${LIMITS.file}）`, large: true }
  const buf = fs.readFileSync(abs)
  if (buf.includes(0)) return { error: '二进制文件，跳过' }
  // lossy：不是 UTF-8（例如 GBK）。解出来的文字里已有字符被换成 U+FFFD，只能看，写回去会损坏原文件。
  return { text: buf.toString('utf8'), sha: sha(buf), ...(isUtf8(buf) ? {} : { lossy: true }) }
}

// 送回给模型的工具结果有总长上限。按行取，只取放得下的部分，并说清还剩多少、怎样接着读：
// 不能声称读到了第 N 行，实际却没有送到。
function linesOf(text, start, end, max = LIMITS.result - 4096) {
  const lines = text.split('\n')
  const from = Math.max(1, Number(start) || 1)
  const last = Math.min(lines.length, Number(end) || lines.length)
  let room = max
  let to = from - 1
  while (to < last && (room -= JSON.stringify(lines[to]).length) >= 0) to++
  const head = { totalLines: lines.length, from }
  if (to >= last) return { ...head, to: last, content: lines.slice(from - 1, last).join('\n') }
  // 一行就放不下（例如压缩过的脚本）：只给这一行，由 pack 遮蔽后再省略中间。
  if (to < from) return { ...head, to: from, ...(from < last ? { truncated: true, note: `第 ${from} 行太长，这次只读这一行。后面的行用 start_line=${from + 1} 继续读` } : {}), content: lines[from - 1] }
  return { ...head, to, truncated: true, note: `内容太长，只给出第 ${from} 到 ${to} 行，还有 ${last - to} 行没有给出。用 start_line=${to + 1} 继续读`, content: lines.slice(from - 1, to).join('\n') }
}

// max 是给模型的长度上限；界面的“文件”页签要看全文，传 Infinity。
function readFile(workspace, rel, start, end, max) {
  const r = resolveIn(workspace, rel)
  if (!r.ok) return { error: r.reason }
  let x
  try {
    x = readText(r.abs)
  } catch {
    return { error: '文件不可读' }
  }
  if (x.error) return { error: x.error }
  const { content, ...part } = linesOf(x.text, start, end, max)
  const notes = [x.lossy && '这个文件不是 UTF-8 编码，部分文字显示为乱码。只能查看，不能用补丁修改', part.note].filter(Boolean)
  return { path: r.rel, ...part, ...(notes.length ? { note: notes.join('。') } : {}), content }
}

function walk(root, dir, out, budget) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (budget.full) return
    if (excludedDir(d.name) || excludedFile(d.name) || d.isSymbolicLink()) continue
    const abs = path.join(dir, d.name)
    if (d.isDirectory()) walk(root, abs, out, budget)
    else if (d.isFile()) {
      if (out.length >= budget.files) return void (budget.full = true)
      out.push(abs)
    }
  }
}

function search(workspace, query, rel = '.') {
  if (typeof query !== 'string' || !query || query.length > 200) return { error: '搜索词无效' }
  const r = resolveIn(workspace, rel)
  if (!r.ok) return { error: r.reason }
  const root = fs.realpathSync.native(workspace)
  const files = []
  const budget = { files: LIMITS.scan }
  // 指定的是文件就只搜这个文件。
  if (fs.statSync(r.abs).isDirectory()) walk(root, r.abs, files, budget)
  else files.push(r.abs)
  const hits = []
  let large = 0
  for (const abs of files) {
    let x
    try {
      x = readText(abs)
    } catch {
      continue
    }
    if (x.large) large++
    if (x.error) continue
    const lines = x.text.split('\n')
    for (let i = 0; i < lines.length && hits.length < LIMITS.search; i++)
      if (lines[i].includes(query)) hits.push({ path: path.relative(root, abs).split(path.sep).join('/'), line: i + 1, text: lines[i].slice(0, 300) })
    if (hits.length >= LIMITS.search) break
  }
  const enough = hits.length >= LIMITS.search
  const notes = [
    enough && `已到 ${LIMITS.search} 条上限，可能还有更多结果`,
    !enough && budget.full && `文件太多，只搜了前 ${LIMITS.scan} 个，没搜到不等于没有`,
    large && `有 ${large} 个文件超过 ${LIMITS.file / 1024} KB，没有搜`,
  ].filter(Boolean)
  return { query, truncated: enough || !!budget.full, ...(notes.length ? { note: notes.join('。') + '。可以用 path 缩小范围' } : {}), hits }
}

// 简单的行差异：去掉相同的开头和结尾，中间部分整段标为删除和新增。够人工核对用。
function lineDiff(before, after) {
  const a = before == null ? [] : before.split('\n')
  const b = after == null ? [] : after.split('\n')
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  let j = 0
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++
  const out = [`@@ 第 ${i + 1} 行起 @@`]
  for (const l of a.slice(i, a.length - j)) out.push('-' + l)
  for (const l of b.slice(i, b.length - j)) out.push('+' + l)
  return out.join('\n')
}

// 生成待确认的补丁方案。files: [{ path, action: create|modify|delete, content? }]
function planPatch(workspace, files) {
  if (!Array.isArray(files) || !files.length || files.length > LIMITS.patchFiles) return { error: `补丁要包含 1 到 ${LIMITS.patchFiles} 个文件` }
  const seen = new Set()
  const plan = []
  for (const f of files) {
    const action = f?.action
    if (!['create', 'modify', 'delete'].includes(action)) return { error: '补丁动作只能是 create、modify、delete' }
    const r = resolveIn(workspace, f.path, { allowMissing: action === 'create' })
    if (!r.ok) return { error: `${f.path}：${r.reason}` }
    if (seen.has(r.rel)) return { error: `${r.rel}：同一个文件在补丁里出现了两次` }
    seen.add(r.rel)
    if (action === 'create' && r.exists) return { error: `${r.rel}：文件已存在，不能新建` }
    if (action !== 'delete' && (typeof f.content !== 'string' || Buffer.byteLength(f.content) > LIMITS.file))
      return { error: `${r.rel}：内容缺失或超过 ${LIMITS.file} 字节` }
    let before = null
    let beforeSha = null
    if (action !== 'create') {
      const x = readText(r.abs)
      if (x.error) return { error: `${r.rel}：${x.error}` }
      // 补丁给的是整个文件的新内容。原文解不出来时，没改的部分也会变成乱码，而差异里看不出来。
      if (action === 'modify' && x.lossy) return { error: `${r.rel}：文件不是 UTF-8 编码，写入会损坏原有文字，不能修改。请用户先转换编码` }
      before = x.text
      beforeSha = x.sha
    }
    const after = action === 'delete' ? null : f.content
    const diff = lineDiff(before, after)
    if (diff.length > LIMITS.diff) return { error: `${r.rel}：差异有 ${diff.length} 字符，超过 ${LIMITS.diff}，界面无法完整展示，请拆成更小的补丁` }
    plan.push({ path: r.rel, action, beforeSha, diff, after, bytes: after == null ? 0 : Buffer.byteLength(after) })
  }
  return { plan }
}

// 在目标所在目录独占新建临时文件。名字被占就换一个，绝不改动或删除已有的文件。
// 返回 { path, dev, ino }：清理时用来确认还是本次创建的那个文件。
function createTemp(dir, content, mode, nextName) {
  for (let i = 0; i < 5; i++) {
    const file = path.join(dir, nextName())
    let fd
    try {
      fd = fs.openSync(file, 'wx', 0o666)
    } catch (e) {
      if (e.code === 'EEXIST') continue
      throw e
    }
    const st = fs.fstatSync(fd, { bigint: true })
    const own = { path: file, dev: st.dev, ino: st.ino, born: st.birthtimeNs }
    try {
      fs.writeFileSync(fd, content)
      if (mode != null) fs.fchmodSync(fd, mode)
    } catch (e) {
      removeOwn(own)
      throw e
    } finally {
      fs.closeSync(fd)
    }
    return own
  }
  throw Object.assign(Error('临时文件名一直被占用'), { code: 'TEMP_BUSY' })
}
// 只删除本次创建、且仍是同一个 inode 的临时文件；别的一律不动。
function removeOwn(own) {
  try {
    const st = require('./platform.cjs').fileStat(own.path, { bigint: true })
    if (st.isFile() && st.dev === own.dev && st.ino === own.ino && st.birthtimeNs === own.born)
      fs.unlinkSync(own.path)
  } catch {}
}

// 应用已批准的补丁。逐个文件写，写前重读核对；任何一步失败就停止。
function applyPatch(workspace, plan, { nextName = () => '.corvix-tmp-' + randomUUID() } = {}) {
  const results = []
  let stopped = false
  for (const f of plan) {
    if (stopped) {
      results.push({ path: f.path, status: 'not-written', reason: '前面的文件失败，已停止' })
      continue
    }
    const r = resolveIn(workspace, f.path, { allowMissing: f.action === 'create' })
    if (!r.ok) {
      results.push({ path: f.path, status: 'not-written', reason: r.reason })
      stopped = true
      continue
    }
    let current = null
    try {
      current = f.action === 'create' || !r.exists ? null : readText(r.abs)
    } catch {
      current = { error: '读取失败' }
    }
    const changed = f.action === 'create' ? r.exists : !r.exists || current?.error || current?.sha !== f.beforeSha
    if (changed) {
      results.push({ path: f.path, status: 'not-written', reason: f.action === 'create' ? '同名文件已出现' : '文件在批准后被改动过或无法读取，已阻止覆盖' })
      stopped = true
      continue
    }
    let own = null
    // 目标还没动过之前出的错，都能确定“未写入”；动手之后出的错才是“状态未知”。
    let touching = false
    try {
      if (f.action === 'delete') {
        touching = true
        fs.unlinkSync(r.abs)
      } else if (f.action === 'create') {
        // 排他新建：用硬链接放到目标位置，目标已存在时 link 失败，不会覆盖。
        own = createTemp(path.dirname(r.abs), f.after, null, nextName)
        touching = true
        fs.linkSync(own.path, r.abs)
      } else {
        // 保留原文件的权限（例如脚本的可执行位）。
        own = createTemp(path.dirname(r.abs), f.after, fs.statSync(r.abs).mode & 0o7777, nextName)
        // 改名前最后再核一次前像。
        if (readText(r.abs).sha !== f.beforeSha) {
          results.push({ path: f.path, status: 'not-written', reason: '文件在写入前一刻被改动，已阻止覆盖' })
          stopped = true
          continue
        }
        touching = true
        fs.renameSync(own.path, r.abs)
      }
      results.push({ path: f.path, status: 'written' })
    } catch (e) {
      const exists = touching && e.code === 'EEXIST'
      const reason = exists
        ? '同名文件已出现'
        : e.code === 'TEMP_BUSY'
          ? '临时文件名一直被占用，没有写入'
          : (touching ? '写入出错，状态未知 · ' : '准备写入时出错，没有写入 · ') + (e.code || e.message)
      results.push({ path: f.path, status: exists || !touching ? 'not-written' : 'unknown', reason })
      stopped = true
    } finally {
      if (own) removeOwn(own)
    }
  }
  return { results, stopped }
}

// Windows 的命令宿主等待所有后代。只按本进程的句柄停止，不复用历史 PID。
const winGroups = new Map()
// 进程组是否还有进程。
function groupAlive(pgid) {
  if (process.platform === 'win32') return winGroups.has(pgid)
  try {
    process.kill(-pgid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}
// 结束整个进程组：先 SIGTERM，等最多 3 秒；还在就 SIGKILL，再等 2 秒。返回是否已确认全部退出。
async function killGroup(pgid) {
  const wait = async (ms) => {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (!groupAlive(pgid)) return true
      await new Promise((r) => setTimeout(r, 50))
    }
    return !groupAlive(pgid)
  }
  if (process.platform === 'win32') {
    winGroups.get(pgid)?.kill()
    return wait(5000)
  }
  try {
    process.kill(-pgid, 'SIGTERM')
  } catch {}
  if (await wait(3000)) return true
  try {
    process.kill(-pgid, 'SIGKILL')
  } catch {}
  return wait(2000)
}

// 命令的输出：太长时留开头和结尾，中间省略并写明。失败原因通常在最后，不能只留开头。
// 先遮蔽再裁：多留一段余量，正好落在裁口上的密钥也是整个遮住，不会剩下半截。
const MARGIN = 8192
const OMITTED = (n) => `\n…（中间省略约 ${n} 个字符）…\n`
function middle(text, limit) {
  if (text.length <= limit) return text
  const half = Math.floor(limit / 2)
  return (text.slice(0, half) + OMITTED(text.length - half * 2) + text.slice(-half)).toWellFormed()
}
function capture(limit) {
  const decoder = new StringDecoder('utf8')
  const room = Math.floor(limit / 2) + MARGIN
  let head = ''
  let tail = ''
  let lost = 0
  const add = (s) => {
    const free = room - head.length
    if (free > 0) {
      head += s.slice(0, free)
      s = s.slice(free)
    }
    if (!s) return
    tail += s
    if (tail.length > room) {
      lost += tail.length - room
      tail = tail.slice(-room)
    }
  }
  return {
    push: (chunk) => add(decoder.write(chunk)),
    read(redact) {
      add(decoder.end())
      if (!lost) return middle(redact(head + tail), limit)
      // 两段靠近缺口的一端可能停在密钥中间，遮不住，所以连同余量一起去掉。
      const half = Math.floor(limit / 2)
      const [a, b] = [redact(head).slice(0, -MARGIN / 2).slice(0, half), redact(tail).slice(MARGIN / 2).slice(-half)]
      return (a + OMITTED(lost + head.length + tail.length - a.length - b.length) + b).toWellFormed()
    },
  }
}
// 工具结果转成发给模型的文字：总长有上限，放不下就缩短内容并写明，始终是完整的 JSON。
// 先逐个字段遮蔽再转成 JSON：反过来做，带引号或反斜杠的密钥会连 JSON 自己的转义一起解开，模型收到的就不是合法 JSON。
const CUT = { content: '内容太长，中间有省略。请缩小行范围再读', stdout: '输出太长，只给出开头和结尾', stderr: '输出太长，只给出开头和结尾' }
function pack(result, redact = (s) => s) {
  const mask = (x) =>
    typeof x === 'string' ? redact(x) : Array.isArray(x) ? x.map(mask) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, mask(v)])) : x
  // 转成 JSON 后再核一遍，还认得出密钥就整份不给，不去改动 JSON 本身。
  const write = (x) => {
    const text = JSON.stringify(x)
    return redact(text) === text ? text : JSON.stringify({ error: '结果里有已保存的密钥，没有给出' })
  }
  const fits = (s) => s.length <= LIMITS.result
  const clean = mask(result)
  let text = write(clean)
  if (fits(text)) return text
  for (let n = LIMITS.output; n >= 512; n = Math.floor(n / 2)) {
    const less = { ...clean }
    const notes = new Set(clean.note ? [clean.note] : [])
    for (const key of ['stdout', 'stderr', 'content']) {
      if (typeof less[key] !== 'string' || less[key].length <= n) continue
      less[key] = middle(less[key], n)
      const one = key === 'content' && less.from && less.from === less.to
      notes.add(one ? `第 ${less.from} 行太长，只给出开头和结尾。中间省略的部分按行读不到，读下一行也补不上，可以用命令按字符位置截取` : CUT[key])
    }
    for (const key of ['hits', 'entries'])
      if (Array.isArray(less[key]) && less[key].length > Math.floor(n / 64)) {
        less[key] = less[key].slice(0, Math.floor(n / 64))
        notes.add('结果太长，只给出前一部分，请缩小范围')
      }
    if (notes.size) Object.assign(less, { truncated: true, note: [...notes].join('。') })
    if (fits((text = write(less)))) return text
  }
  return write({ truncated: true, note: '结果太长，没有完整给出', partial: write(clean).slice(0, LIMITS.result / 4).toWellFormed() })
}

// 进程组清空后再等多久（每次 100 毫秒）输出管道还不关，就当作有脱离的后代。
const DRAIN_TICKS = 15
// 运行已批准的命令：argv 形式，不经 shell；只在工作树里；最小环境；自成进程组，超时或取消时结束整个组并核实。
function runCommand(workspace, { cmd, args = [] }, { path: PATH, home, timeout = LIMITS.timeout, deadline = Infinity, redact = (s) => s, onStart } = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    // 最长只能跑到 deadline（本次运行的总时长截止点），不向上补足；已经到点就不启动。
    const left = Math.min(timeout, deadline - startedAt)
    if (left <= 0) return resolve({ code: null, notStarted: true, error: '本次运行的总时长已到，命令没有启动', startedAt, endedAt: startedAt, durationMs: 0, groupGone: true })
    const byDeadline = left < timeout
    const out = capture(LIMITS.output)
    const err = capture(LIMITS.output)
    let timedOut = false
    let settled = false
    let child
    try {
      const start = process.platform === 'win32' ? require('./windows-host.cjs').run : spawn
      child = start(cmd, args, {
        cwd: fs.realpathSync.native(workspace),
        env: { ...require('./platform.cjs').commandHome(home), PATH: PATH || '/usr/bin:/bin', HOME: home, LANG: 'en_US.UTF-8', CI: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      })
    } catch (e) {
      return resolve({ code: null, error: '无法启动 · ' + (e.code || e.message), startedAt, endedAt: Date.now(), durationMs: 0, groupGone: true })
    }
    if (process.platform === 'win32' && child.pid) {
      winGroups.set(child.pid, child)
      child.once('exit', () => winGroups.delete(child.pid))
    }
    if (child.pid) onStart?.(child.pid)
    child.stdout.on('data', out.push)
    child.stderr.on('data', err.push)
    let killing = null
    const timer = setTimeout(() => {
      timedOut = true
      killing = killGroup(child.pid)
    }, left)
    child.on('error', (e) => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      resolve({ code: null, error: '无法启动 · ' + (e.code || e.message), startedAt, endedAt: Date.now(), durationMs: Date.now() - startedAt, groupGone: true })
    })
    const finish = async (code, signal, detached) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (detached) {
        // 不再等那个后台进程，否则命令永远不算结束，停止和超时也都没有作用。
        child.stdout.destroy()
        child.stderr.destroy()
      }
      // 主进程退出后，同组的后代可能还在：超时时等结束流程，否则再确认一次组已清空。
      const groupGone = killing ? await killing : !groupAlive(child.pid) || (await killGroup(child.pid))
      const endedAt = Date.now()
      const notes = [
        timedOut && byDeadline && '本次运行的总时长已到，命令被终止，可能只完成了一部分',
        detached && '命令已经结束，但它启动的后台进程脱离了进程组，可能还在运行，请自行核实',
      ].filter(Boolean)
      resolve({
        code,
        signal,
        timedOut,
        ...(notes.length ? { note: notes.join('。') } : {}),
        ...(detached ? { detached: true } : {}),
        groupGone,
        startedAt,
        endedAt,
        durationMs: endedAt - startedAt,
        stdout: out.read(redact),
        stderr: err.read(redact),
      })
    }
    child.on('close', (code, signal) => void finish(code, signal, false))
    // 命令和整个进程组都退出了，输出管道却还开着：有后代另起会话，仍拿着管道。留一点时间读完输出就收尾。
    child.on('exit', (code, signal) => {
      let quiet = 0
      const watch = setInterval(() => {
        if (settled) return clearInterval(watch)
        quiet = groupAlive(child.pid) ? 0 : quiet + 1
        if (quiet < DRAIN_TICKS) return
        clearInterval(watch)
        void finish(code, signal, true)
      }, 100)
    })
  })
}

module.exports = { LIMITS, excludedFile, excludedDir, resolveIn, listDir, browse, readFile, search, planPatch, applyPatch, runCommand, linesOf, pack, killGroup, groupAlive, lineDiff, sha }
