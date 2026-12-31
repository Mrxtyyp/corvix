// 常驻岗位只保存模型引用，不保存服务地址、密钥或技能正文。任务仍由原调度器执行。
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { requireThat: guard, identity, sha } = require('./repository.cjs')
const { role } = require('./settings.cjs')
const { unresolved } = require('./consult.cjs')

// 决定岗位怎么工作的设置。只改名称、说明和图标不算换了岗位，进行中的任务照常继续。
const WORK = ['prompt', 'access', 'commands', 'directory', 'sourceId', 'plain']
const workMark = (a) => sha(JSON.stringify([...WORK.map((k) => a[k] ?? null), Object.entries(a.executor ?? {}).sort(([x], [y]) => (x < y ? -1 : 1)), (a.skills ?? []).map((s) => [s.id, s.hash])]))
const KEEP = 20

function create({ db, root, settings, skills, exposed, open }) {
  const one = db.prepare('SELECT body FROM agents WHERE id=?')
  const rows = db.prepare('SELECT body FROM agents ORDER BY rowid')
  const all = () => rows.all().map((r) => JSON.parse(r.body))
  const get = (id) => {
    const saved = typeof id === 'string' && one.get(id)
    guard(saved, '找不到这个智能体，请刷新')
    return JSON.parse(saved.body)
  }
  function checked(id, rev) {
    const item = get(id)
    guard(item.rev === rev, '智能体刚刚变更，请重新打开')
    return item
  }
  function field(value, max, label, optional = false) {
    const s = typeof value === 'string' ? value.trim() : ''
    guard((optional || s) && s.length <= max && !s.includes('\0'), label + '格式不正确，最多 ' + max + ' 字')
    guard(!exposed(s), label + '里不能包含已保存的密钥')
    return s
  }
  function executor(input) {
    if (input?.kind === 'cli' && input.tool === 'codex') {
      const s = settings()
      const ref = role({ kind: 'cli', tool: 'codex', cliId: input.cliId ?? 'codex', model: input.model }, s.profiles, s.cliCatalog)
      guard(ref, '请在模型与工具中配置 Codex 及其模型，再重新选择')
      return ref
    }
    guard(input?.kind === 'api' && typeof input.model === 'string' && input.model.trim(), '请选择 Codex 或对话模型')
    const x = role(input, settings().profiles)
    guard(x?.kind === 'api' && x.model && !exposed(x.model), '模型不存在，请重新选择对话模型')
    return x
  }
  function normalize(input) {
    guard(input && typeof input === 'object', '请填写智能体配置')
    const name = field(input.name, 40, '名称')
    const prompt = field(input.prompt, 8000, '岗位提示词')
    const description = field(input.description, 120, '岗位说明', true)
    const dir = field(input.directory, 1024, '工作目录', true)
    const source = dir ? open(dir) : null
    guard(!source || !exposed(source.path), '工作目录中含有已保存的密钥')
    guard(['read', 'write'].includes(input.access), '请选择工作权限')
    guard(input.access === 'read' || (source && !source.plain), '允许修改代码需要有提交记录的 Git 仓库')
    const engine = executor(input.executor)
    const commands = engine.kind === 'api' && input.access === 'write' && input.commands === true
    const bound = input.skills ?? []
    guard(Array.isArray(bound) && bound.length <= 3, '每个智能体最多绑定 3 个技能')
    const project = source && { source: source.path, dir: source.path }
    const chosen = bound.length ? skills.choose(project, bound.map((s) => s?.id)) : []
    const bindings = chosen.map((s, i) => {
      guard(s.hash === bound[i].hash, '技能内容已经变化，请重新选择')
      return { id: s.id, hash: s.hash, title: s.name }
    })
    const icon = ['bot', 'code', 'check', 'compass', 'pen', 'layers'].includes(input.icon) ? input.icon : 'bot'
    const data = { name, prompt, description, icon, executor: engine, access: input.access, commands, skills: bindings,
      directory: source?.path ?? '', sourceId: source?.id, plain: !source || !!source.plain }
    guard(!exposed(JSON.stringify(data)), '智能体配置里不能包含密钥')
    return data
  }
  function change(req, cmd, tasks) {
    const old = req.agentId == null ? null : checked(req.agentId, req.agentRev)
    guard(['save', 'toggle'].includes(req.action), '无效的智能体操作')
    guard(old || req.action === 'save', '未指定智能体')
    guard(!old || !tasks.some((t) => t.chat?.agent?.id === old.id && t.op), '智能体正在执行，请先停止或等待完成')
    guard(!old || !tasks.some(t => t.consults?.some(b => b.items.some(i => i.agentId === old.id && unresolved(i)))), '该岗位有咨询正在发送或待核实，请先回原会话核对')
    const list = all()
    guard(old || list.length < 60, '最多保存 60 个智能体')
    let next
    if (req.action === 'toggle') {
      guard(typeof req.enabled === 'boolean', '请指定启用状态')
      next = { ...old, enabled: req.enabled }
    } else {
      const data = normalize(req.profile)
      guard(!list.some((a) => a.id !== old?.id && a.name.toLowerCase() === data.name.toLowerCase()), '同名智能体已存在，请换一个名称')
      // 编辑不重写旧对话的上下文、模型或授权。停用再启用同一配置时可继续原会话。
      // 改回以前用过的设置就沿用当时的版本号，那时开始的任务可以接着做。只存设置的摘要，不存旧提示词。
      const mark = workMark(data)
      const versions = old ? { ...old.versions, [workMark(old)]: old.version } : {}
      const version = versions[mark] ?? randomUUID()
      delete versions[mark]
      next = { ...data, id: old?.id ?? randomUUID(), version, versions: Object.fromEntries(Object.entries(versions).slice(-KEEP)), enabled: old?.enabled ?? true }
    }
    next.rev = (old?.rev ?? 0) + 1
    next.updatedAt = Date.now()
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('INSERT INTO commands VALUES (?,?)').run(cmd.id, cmd.digest)
      if (old) checked(old.id, old.rev)
      db.prepare('INSERT INTO agents(id,body) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(next.id, JSON.stringify(next))
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  // 岗位现在的设置，不管任务里记的是哪个版本。
  function usable(id) {
    const a = get(id)
    guard(a.enabled, '智能体已停用。历史对话可查看，启用后可继续。')
    guard(!exposed(JSON.stringify(a)), '智能体配置含有已保存的密钥，请先编辑')
    return a
  }
  function available(link) {
    const a = usable(link.id)
    guard(a.version === link.version, '岗位配置已更新，请从智能体中心开始新对话。原记录仍可查看。')
    return a
  }
  function sourceFor(a) {
    if (!a.directory) {
      const dir = path.join(root, 'agent-spaces', a.id)
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      guard(fs.realpathSync.native(dir) === dir, '独立目录位置异常')
      return { path: dir, id: identity(dir), plain: '独立对话空间', dirty: false }
    }
    const source = open(a.directory)
    guard(source.id === a.sourceId && source.path === a.directory && !!source.plain === a.plain, '工作目录身份或类型已变化，请重新编辑智能体')
    return source
  }
  return { all, change, usable, available, checked, sourceFor }
}
module.exports = { create }
