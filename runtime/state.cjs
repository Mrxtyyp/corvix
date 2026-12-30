const { DatabaseSync } = require('node:sqlite')
const fs = require('node:fs')
const { requireThat, stableId } = require('./repository.cjs')
function open(root) {
  const file = root + '/state.db'
  for (const suffix of ['', '-shm', '-wal', '-journal']) {
    if (fs.existsSync(file + suffix)) {
      const s = fs.lstatSync(file + suffix)
      requireThat(s.isFile() && s.nlink === 1)
    }
  }
  requireThat(
    fs.existsSync(file) || !fs.readdirSync(root + '/samples').some((n) => n !== '.corvix-local'),
    '任务库缺失',
  )
  const db = new DatabaseSync(file)
  try {
    // secure_delete：改写或删除的内容在文件里清零，事后清理密钥时不留旧页。
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,workspace TEXT UNIQUE,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agents(id TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS commands(id TEXT PRIMARY KEY,digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chat(task TEXT NOT NULL REFERENCES tasks(id),seq INTEGER NOT NULL,id TEXT NOT NULL,op TEXT,at INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(task,seq),UNIQUE(task,id));
      CREATE TABLE IF NOT EXISTS purged(ref TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS leases(workspace TEXT PRIMARY KEY REFERENCES tasks(workspace),generation INTEGER NOT NULL,owner TEXT UNIQUE);
    `)
    requireThat(db.prepare('PRAGMA quick_check').get().quick_check === 'ok')
    migrateIdentity(db)
  } catch (error) {
    // 打不开就关掉连接，不留着锁挡住别人。
    db.close()
    throw error
  }
  function all() {
    return db
      .prepare('SELECT body FROM tasks ORDER BY rowid DESC')
      .all()
      .map((row) => JSON.parse(row.body))
  }
  function get(id) {
    const row = db.prepare('SELECT body FROM tasks WHERE id=?').get(id)
    requireThat(row, '未找到任务')
    return JSON.parse(row.body)
  }
  function own(t, op = t.op) {
    const row = db.prepare('SELECT * FROM leases WHERE workspace=?').get(t.repo.dir)
    requireThat(
      row?.owner === op.id && row.generation === op.generation && t.op?.id === op.id,
      '占用代次不匹配',
    )
  }
  // rows：同一事务里追加的对话记录。对话只追加、不改写，任务正文里不存全文。
  function save(t, cmd, lease, rows = []) {
    saveBatch([{ t, lease, rows }], cmd)
  }
  // 一批协作共用一次批准。任一条写入失败，命令编号、任务、占用与消息全部回滚。
  function saveBatch(batch, cmd) {
    db.exec('BEGIN IMMEDIATE')
    try {
      if (cmd) db.prepare('INSERT INTO commands VALUES (?,?)').run(cmd.id, cmd.digest)
      for (const { t, lease, rows } of batch) write(t, lease, rows)
      db.exec('COMMIT')
    } catch (error) {
      rollback(db)
      throw error
    }
  }
  function write(t, lease, rows) {
    if (!t.rev) {
      db.prepare('INSERT INTO tasks VALUES (?,?,?)').run(t.id, t.repo.dir, '{}')
      db.prepare('INSERT INTO leases VALUES (?,0,NULL)').run(t.repo.dir)
    } else requireThat(get(t.id).rev === t.rev, '任务已更新')
    if (lease === 'acquire') {
      const row = db
        .prepare(
          'UPDATE leases SET owner=?, generation=generation+1 WHERE workspace=? AND owner IS NULL RETURNING generation',
        )
        .get(t.op.id, t.repo.dir)
      requireThat(row, '工作树占用中')
      t.op.generation = row.generation
      t.generation = row.generation
    } else if (lease === 'release') {
      own(t)
      db.prepare('UPDATE leases SET owner=NULL WHERE workspace=? AND owner=? AND generation=?').run(
        t.repo.dir,
        t.op.id,
        t.op.generation,
      )
      t.operations.push(t.op)
      delete t.op
    } else if (t.op) own(t)
    t.rev++
    db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(t), t.id)
    for (const r of rows)
      db.prepare('INSERT INTO chat SELECT ?, COALESCE(MAX(seq),0)+1, ?, ?, ?, ?, ? FROM chat WHERE task=?').run(
        t.id, r.id, r.op ?? null, r.at, r.kind, JSON.stringify(r.body), t.id,
      )
  }
  // 对话记录，按发生顺序。after：只取这个序号之后的。
  function chat(task, after = 0) {
    return db
      .prepare('SELECT seq,id,op,at,kind,body FROM chat WHERE task=? AND seq>? ORDER BY seq')
      .all(task, after)
      .map((r) => ({ ...r, body: JSON.parse(r.body) }))
  }
  // 清理已有记录：只改命中的行，不动顺序、编号、版本号和占用。取得写锁后再读，避免盖掉刚写入的内容。
  // same(前, 后) 核对除文字内容外完全一致，任何一条对不上就整体回滚。
  function purge(hit, clean, same, cleanAgent) {
    const found = () => [
      db.prepare('SELECT id, body FROM tasks').all().filter((r) => hit(r.body)),
      db.prepare('SELECT task, seq, body FROM chat').all().filter((r) => hit(r.body)),
      cleanAgent ? db.prepare('SELECT id, body FROM agents').all().filter((r) => hit(r.body)) : [],
    ]
    if (!found().some((x) => x.length)) return
    db.exec('BEGIN IMMEDIATE')
    try {
      const [tasks, rows, agents] = found()
      const next = (r, isTask) => {
        const before = JSON.parse(r.body)
        const after = clean(before, isTask)
        requireThat(same(before, after, isTask), '清理会改动记录结构，已放弃')
        return JSON.stringify(after)
      }
      for (const r of tasks) db.prepare('UPDATE tasks SET body=? WHERE id=?').run(next(r, true), r.id)
      for (const r of rows) db.prepare('UPDATE chat SET body=? WHERE task=? AND seq=?').run(next(r, false), r.task, r.seq)
      for (const r of agents) db.prepare('UPDATE agents SET body=? WHERE id=?').run(JSON.stringify(cleanAgent(JSON.parse(r.body))), r.id)
      db.exec('COMMIT')
    } catch (error) {
      rollback(db)
      throw error
    }
  }
  // 清空预写日志，里面可能还有旧内容。有别的连接在读时清不掉，返回 false，要稍后再试。
  function flush() {
    return db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy === 0
  }
  return {
    all,
    get,
    save,
    saveBatch,
    chat,
    purge,
    flush,
    // 已经清理完存量数据的密钥条目。只记钥匙串里的条目名，不记密钥。
    purged: () => db.prepare('SELECT ref FROM purged').all().map((r) => r.ref),
    markPurged: (ref) => db.prepare('INSERT OR IGNORE INTO purged VALUES (?)').run(ref),
    forgetPurged: (ref) => db.prepare('DELETE FROM purged WHERE ref=?').run(ref),
    own,
    db,
    seen: (id) => db.prepare('SELECT digest FROM commands WHERE id=?').get(id)?.digest,
  }
}
// 旧任务库里的目录身份带设备号，重启电脑后会失效：一次性换成不带设备号的格式。占用关系和代次不变。
// 锁外只判断有没有旧记录；真正要改的内容取得写锁后重新读，避免用旧正文盖掉别的进程刚提交的状态。
function migrateIdentity(db) {
  const isOld = (r) => stableId(r.workspace) !== r.workspace
  if (!db.prepare('SELECT workspace FROM tasks').all().some(isOld)) return
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec('PRAGMA defer_foreign_keys=ON')
    for (const r of db.prepare('SELECT id, workspace, body FROM tasks').all().filter(isOld)) {
      const t = JSON.parse(r.body)
      for (const k of ['dir', 'git', 'sourceId']) if (t.repo?.[k]) t.repo[k] = stableId(t.repo[k])
      db.prepare('UPDATE tasks SET workspace=?, body=? WHERE id=?').run(stableId(r.workspace), JSON.stringify(t), r.id)
      db.prepare('UPDATE leases SET workspace=? WHERE workspace=?').run(stableId(r.workspace), r.workspace)
    }
    db.exec('COMMIT')
  } catch (error) {
    rollback(db)
    throw error
  }
}
// 不依赖 db.isTransaction：Node 22.14 没有这个属性，会漏掉回滚。事务已经自动结束时 ROLLBACK 会报错，忽略即可，保留原来的错误。
function rollback(db) {
  try {
    db.exec('ROLLBACK')
  } catch {}
}
function event(t, title, extra = {}) {
  t.events.push({
    seq: t.events.length + 1,
    at: Date.now(),
    title,
    version: t.versions.length,
    op: t.op?.id,
    ...extra,
  })
}
function validManual({ verdict, reference, note }) {
  return (
    (verdict === 'pass' || verdict === 'fail') &&
    typeof reference === 'string' &&
    reference.trim().length > 0 &&
    reference.length <= 120 &&
    typeof note === 'string' &&
    note.trim().length >= 4 &&
    note.length <= 300
  )
}
// 旧版人工记录的 passed 固定为 true，无法还原用户当时的选择。保留原文，仅作历史。
function legacyManual(e) {
  return e.source === 'manual' && (!validManual(e) || e.passed !== (e.verdict === 'pass'))
}
// 某个版本当时的验收条件。条件每改一次 criteria 就加一，编号相同就是同一套条件。
// 早先的版本没有随版本保存条件，编号又对不上时返回 null：原文已经无法核实。
function conditionsAt(t, version) {
  const v = t.versions[version - 1]
  return !v || v.criteria === t.criteria ? t.conditions : (v.conditions ?? null)
}
// 同一版本上可以补测更正：每条只认最后一次人工核实，之前的留作记录。自动检查的结果不能用人工核实盖掉。
function assessment(t, version = t.versions.length) {
  const v = t.versions[version - 1]
  const entries = t.evidence.filter(
    (e) =>
      e.version === version &&
      v &&
      e.hash === v.hash &&
      v.criteria === e.criteria &&
      (e.source === 'auto' || (e.source === 'manual' && !legacyManual(e))),
  )
  // 真实仓库任务的验收条件由用户填写，订单样例固定为 C1、C2。
  // 原条件无法核实时，只按留下的证据列出编号：不配现在的文字，不下结论，也不知道一共有几条。
  const repo = t.type === 'repo'
  const known = repo ? conditionsAt(t, version) : null
  const items = !repo ? ['C1', 'C2'] : known ? known.map((c) => c.id) : [...new Set(entries.map((e) => e.item))].sort()
  const results = items.map((item) => {
    const all = entries.filter((e) => e.item === item)
    const last = all.findLast((e) => e.source === 'manual')
    const list = all.filter((e) => e.source !== 'manual' || e === last)
    const status =
      repo && !known
        ? '无法核实'
        : list.some((e) => e.passed === false)
          ? '不通过'
          : list.some((e) => e.passed) && (v.focus !== item || list.some((e) => e.source === 'manual'))
            ? '通过'
            : '待验证'
    return { item, ...(repo ? { text: known?.find((c) => c.id === item)?.text } : {}), status, list }
  })
  // 项目对话可以还没有验收条件：没有条件不等于全部通过。
  const passed = (!repo || !!known) && results.length > 0 && results.every((e) => e.status === '通过')
  const old =
    t.evidence.some((e) => e.version < version || (e.version === version && legacyManual(e))) ||
    t.decisions.some((e) => e.version < version)
  const decision = t.decisions.find((e) => e.version === version)
  return { results, passed, old, decision, lostConditions: repo && !known }
}
// 真实仓库任务的状态。复核结果只要与当前版本哈希不同，就属于旧版本，不能当作当前版本已复核。
function repoState(t, { passed, results, old, decision, readOnly }) {
  if (t.op) return t.op.phase
  if (readOnly) return '只读'
  if (decision) return decision.label
  const reviews = t.reviews ?? []
  if (reviews.some((r) => r.status === 'sending')) return '复核中'
  // 还没写验收条件的对话：只说有没有改动，不进入复核和验收的状态。
  if (t.mode === 'chat' && !results.length) return t.changed ? '有改动' : t.plan?.length && t.plan.every((s) => s.status === 'done') ? '计划完成' : '对话中'
  if (passed) return '待验收'
  if (results.some((c) => c.status === '不通过')) return '检查失败'
  if (old) return '已过期 · 需重验'
  const hash = t.versions.at(-1)?.hash
  const current = reviews.filter((r) => r.hash === hash && r.status === 'done')
  const lastRun = [...t.operations].reverse().find((o) => ['implement', 'rework'].includes(o.kind) && o.ended)
  if (lastRun?.kind === 'rework' && !current.length) return '待复验'
  if (current.some((r) => r.findings.some((f) => f.severity === 'blocker'))) return '待返工'
  if (t.changed && !current.length) return '待复核'
  if (t.changed || t.evidence.length) return '待验证'
  return t.mode === 'chat' ? '对话中' : '待开始'
}
function view(t, history = 0) {
  const v = t.versions.at(-1)
  // 保留最后一次成功的版本供历史查阅，失败的扫描没有可验收的当前版本。
  const { passed, results, old, decision } = assessment(t, t.versions.length + (t.scanError ? 1 : 0))
  const readOnly =
    t.type === 'repo'
      ? !!t.scanError || !!t.issue || !v
      : t.type === 'refund' || !!t.scanError || !!t.issue || !v?.known || (!t.changed && !v.clean)
  const locked = !!t.op || readOnly || !!decision
  if (t.type === 'repo') {
    const state = repoState(t, { passed, results, old, decision, readOnly })
    const reviews = (t.reviews ?? []).map((r) => ({ ...r, stale: r.hash !== v?.hash }))
    const past = history ? assessment(t, history) : null
    return { ...t, reviews, evidence: t.evidence, hasLegacy: false, state, results: past?.results ?? results, lostConditions: past?.lostConditions || undefined, passed, readOnly, locked, old }
  }
  const state =
    t.op?.phase ||
    (readOnly
      ? '只读'
      : decision?.label ||
        (passed
          ? '待验收'
          : results.some((c) => c.status === '不通过')
            ? '检查失败'
            : old
              ? '已过期 · 需重验'
              : t.changed || t.evidence.length
                ? '待验证'
                : '待开始'))
  const hasLegacy = t.evidence.some((e) => e.version === t.versions.length && legacyManual(e))
  const evidence = history
    ? t.evidence.map((e) => (legacyManual(e) ? { ...e, legacy: true } : e))
    : t.evidence.filter((e) => !legacyManual(e))
  return {
    ...t,
    evidence,
    hasLegacy,
    state,
    results: history ? assessment(t, history).results : results,
    passed,
    readOnly,
    locked,
    old,
  }
}
module.exports = { open, event, assessment, view, validManual, legacyManual }
