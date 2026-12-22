// 给 Codex 用的技能副本。Codex 会自己按路径读技能，所以不给它原来的文件夹，只给核对过的那一份：
// 之后原文件再变，它读到的仍是用户确认过的内容。每个对话一个目录，路径固定，同一个会话之后还能按原路径读附件。
// 只在运行时存在：派发时重新核对、备好；停用、改过、里面出现新保存的密钥就删；一轮结束全删；启动时清理上次的残留。
// 删不掉时不抛出，记下来定时再试，在确认删掉之前那个位置不再使用。记日志失败也一样，不能打断调用方的收尾。
const fs = require('node:fs')
const path = require('node:path')
const kit = require('./skills.cjs')

const DIR = 'skill-copies'
const nameOf = (used) => used.hash.slice(0, 16) + '-' + used.id.slice(0, 8)
// 确认已经不在了。看不清楚的当作还在。
const gone = (at) => {
  try {
    return !fs.lstatSync(at, { throwIfNoEntry: false })
  } catch {
    return false
  }
}

// known(project)：现在有哪些技能，一批只扫描一次。share(project, used, list)：核对授权后给出 { files, blocked }，blocked 是不该交出去的文件数；不能用就抛出。
function create({ root, share, known, log }) {
  const base = path.join(root, DIR)
  const stuck = new Set()
  // 启动时没能看清有哪些残留，之后要重新扫描
  let unswept = false
  // 目录确认清空过的对话，才能往里放副本
  const clean = new Set()
  const of = (id) => path.join(base, id)
  const inside = (at, dir) => at === dir || at.startsWith(dir + path.sep)

  const report = (e) => {
    try {
      log({ event: 'skill-copy-left', code: e.code ?? 'ERROR' })
    } catch {}
  }
  function drop(at) {
    try {
      fs.rmSync(at, { recursive: true, force: true })
      if (!gone(at)) throw Error('还在')
      for (const x of stuck) if (inside(x, at)) stuck.delete(x)
      return true
    } catch (e) {
      // 先记下来再写日志：日志写不进去，也不会忘了再试。
      const first = !stuck.has(at)
      stuck.add(at)
      if (first) report(e)
      return false
    }
  }
  function clear(id) {
    clean.delete(id)
    return drop(of(id))
  }
  function place(id, project, used, now) {
    const { files, blocked } = share(project, used, now)
    const at = path.join(of(id), nameOf(used))
    const out = { title: used.title, more: files.length > 1 }
    if (blocked) {
      drop(at)
      return { ...out, why: used.title + ' 里有 ' + blocked + ' 个凭据类文件或含已保存密钥的文件' }
    }
    if (!clean.has(id) && !clear(id)) return { ...out, why: '上次的技能副本还没有清掉' }
    clean.add(id)
    let same = false
    try {
      same = !stuck.has(at) && kit.digest(kit.snapshot(fs.realpathSync.native(at))) === used.hash
    } catch {}
    if (!same) {
      if (!drop(at)) return { ...out, why: '旧的技能副本删不掉' }
      try {
        kit.place(of(id), nameOf(used), files)
      } catch (e) {
        return { ...out, why: used.title + ' 的副本没有备好（' + (e.code ?? e.message) + '）' }
      }
    }
    return { ...out, path: path.join(at, 'SKILL.md') }
  }
  // 正在运行的对话开始时已经清过自己的目录，跳过。看不清有哪些残留不等于没有残留，记下来再扫。
  function sweep(active = new Set()) {
    let names = []
    try {
      names = fs.readdirSync(base)
      unswept = false
    } catch (e) {
      const first = !unswept
      unswept = e.code !== 'ENOENT'
      if (unswept && first) report(e)
    }
    for (const name of names) if (!active.has(name)) drop(path.join(base, name))
  }
  const left = () => stuck.size + (unswept ? 1 : 0)
  // 扫描不了就当作一个都不能用。
  const quiet = (project) => {
    try {
      return known(project)
    } catch {
      return []
    }
  }
  // 同一份技能选过多次只算一次。
  const once = (list) => [...new Map(list.map((s) => [s.id + s.hash, s])).values()]
  return {
    of,
    base,
    at: (id, used) => path.join(of(id), nameOf(used)),
    clear,
    // 这次要用的。授权不对就抛出；备不出副本的带上原因 why，由执行进程改发正文。
    give(id, project, list) {
      const now = known(project)
      return { root: of(id), skills: once(list).map((s) => place(id, project, s, now)) }
    },
    // 派发时把这个对话用过、现在仍可用的都备好。备不出来的先不管，真要用时会再核对。
    prepare(id, project, list) {
      if (!clear(id) || !list.length) return
      const now = quiet(project)
      for (const s of once(list))
        try {
          place(id, project, s, now)
        } catch {}
    },
    // 去掉已经不能用的。返回没能删掉的个数。
    prune(id, project, list) {
      let left = 0
      const now = list.length ? quiet(project) : []
      for (const s of once(list)) {
        let ok = false
        try {
          ok = !share(project, s, now).blocked
        } catch {}
        const at = path.join(of(id), nameOf(s))
        if (!ok && !gone(at) && !drop(at)) left++
      }
      return left
    },
    // 启动时清理上次的残留。
    sweep,
    // 再试一次没删掉的。正在运行的对话只补删它里面已经停用的那几份，不动整个目录。
    retry(active) {
      if (unswept) sweep(active)
      for (const at of [...stuck]) if (![...active].some((id) => at === of(id))) drop(at)
      return left()
    },
    left,
  }
}

module.exports = { create, DIR }
