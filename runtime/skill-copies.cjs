// 给 Codex 用的技能副本。Codex 会自己按路径读技能，所以不给它原来的文件夹，只给核对过的那一份：
// 之后原文件再变，它读到的仍是用户确认过的内容。每个对话一个目录，路径固定，同一个会话之后还能按原路径读附件。
// 只在运行时存在：派发时重新核对、备好；停用、改过、里面出现新保存的密钥就删；一轮结束全删；启动时清理上次的残留。
// 删不掉时不抛出，记下来定时再试，在确认删掉之前那个位置不再使用。
const fs = require('node:fs')
const path = require('node:path')
const kit = require('./skills.cjs')

const DIR = 'skill-copies'
const nameOf = (used) => used.hash.slice(0, 16) + '-' + used.id.slice(0, 8)
const gone = (at) => !fs.lstatSync(at, { throwIfNoEntry: false })

// share(project, used)：核对授权后给出 { files, blocked }，blocked 是不该交出去的文件数；不能用就抛出。
function create({ root, share, log }) {
  const base = path.join(root, DIR)
  const stuck = new Set()
  // 目录确认清空过的对话，才能往里放副本
  const clean = new Set()
  const of = (id) => path.join(base, id)
  const inside = (at, dir) => at === dir || at.startsWith(dir + path.sep)

  function drop(at) {
    try {
      fs.rmSync(at, { recursive: true, force: true })
      if (!gone(at)) throw Error('还在')
      for (const x of stuck) if (inside(x, at)) stuck.delete(x)
      return true
    } catch (e) {
      if (!stuck.has(at)) log({ event: 'skill-copy-left', code: e.code ?? 'ERROR' })
      stuck.add(at)
      return false
    }
  }
  function clear(id) {
    clean.delete(id)
    return drop(of(id))
  }
  function place(id, project, used) {
    const { files, blocked } = share(project, used)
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
  // 同一份技能选过多次只算一次。
  const once = (list) => [...new Map(list.map((s) => [s.id + s.hash, s])).values()]
  return {
    of,
    base,
    at: (id, used) => path.join(of(id), nameOf(used)),
    clear,
    // 这次要用的。授权不对就抛出；备不出副本的带上原因 why，由执行进程改发正文。
    give: (id, project, list) => ({ root: of(id), skills: once(list).map((s) => place(id, project, s)) }),
    // 派发时把这个对话用过、现在仍可用的都备好。备不出来的先不管，真要用时会再核对。
    prepare(id, project, list) {
      if (!clear(id)) return
      for (const s of once(list))
        try {
          place(id, project, s)
        } catch {}
    },
    // 去掉已经不能用的。返回没能删掉的个数。
    prune(id, project, list) {
      let left = 0
      for (const s of once(list)) {
        let ok = false
        try {
          ok = !share(project, s).blocked
        } catch {}
        const at = path.join(of(id), nameOf(s))
        if (!ok && !gone(at) && !drop(at)) left++
      }
      return left
    },
    // 启动时清理上次的残留。
    sweep() {
      let names = []
      try {
        names = fs.readdirSync(base)
      } catch (e) {
        if (e.code !== 'ENOENT') log({ event: 'skill-copy-left', code: e.code ?? 'ERROR' })
      }
      for (const name of names) drop(path.join(base, name))
    },
    // 再试一次没删掉的。正在运行的对话只补删它里面已经停用的那几份，不动整个目录。
    retry(active) {
      for (const at of [...stuck]) if (![...active].some((id) => at === of(id))) drop(at)
      return stuck.size
    },
    left: () => stuck.size,
  }
}

module.exports = { create, DIR }
