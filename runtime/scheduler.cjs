const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn, execFileSync } = require('node:child_process')
const { windows, localDrive } = require('./platform.cjs')
const vaultName = windows ? 'Windows 凭据管理器' : '钥匙串'
const { createLines } = require('./lines.cjs')
const {
  init,
  inspect,
  stamp,
  resolve,
  audit,
  sha,
  identity,
  requireThat: guard,
  GuardError,
} = require('./repository.cjs')
const { addition, base } = require('./orders.cjs')
const { parse, argsFor, checkRoot } = require('./faults.cjs')
// 真实仓库任务（type: 'repo'）。订单样例任务保留原路径，供测试和演示使用。
const { openRepo, createWorkspace, resolveWorkspace } = require('./repo.cjs')
const checkpoint = require('./repo.cjs')
const { budgetHandoffs } = require('./handoff-budget.cjs')
const plans = require('./plan.cjs')
const collaboration = require('./collaboration.cjs')
const handoff = require('./handoff.cjs')
const preparation = require('./preparation.cjs')
const { excludedFile, excludedDir, resolveIn, browse, readFile } = require('./agent-tools.cjs')
const snapshots = require('./snapshot.cjs')
const codex = require('./codex.cjs')
const review = require('./review.cjs')
const settingsStore = require('./settings.cjs')
const { OFFICIAL, legacyOfficial, upgradeTarget, modelEndpoint } = require('./official-site.cjs')
const clis_ = require('./clis.cjs')
const terminal = require('./terminal-chat.cjs')
const interactive = require('./interactive.cjs')
const isTextChat = op => op?.kind === 'chat' && terminal.isText(op.tool?.name)
const acp = require('./acp.cjs')
const cliReview = require('./cli-review.cjs')
const secretsStore = require('./secrets.cjs')
const { purgeRun } = require('./purge.cjs')
const { settle } = require('./usage.cjs')
const skillKit = require('./skills.cjs')
const skillStore = require('./skill-store.cjs')
const skillCopies = require('./skill-copies.cjs')
const agentProfiles = require('./agent-profiles.cjs')
const canvasStore = require('./canvas-store.cjs')
const canvasRuns = require('./canvas-runs.cjs')
const localPaths = require('./local-paths.cjs')
const redaction = require('./redact.cjs')
// 由 Codex 包装进程执行的操作类型。
const CODEX_KINDS = ['implement', 'rework', 'chat']
const uuid = crypto.randomUUID
function validateStartup() {
  let launch
  try {
    launch = parse(process.argv.slice(2))
    const root = fs.realpathSync.native(process.cwd())
    checkRoot(launch.profile, root)
    return { launch, root, rootId: identity(root), sampleId: identity(root + '/samples') }
  } catch (error) {
    // 仅脱敏预期的参数与目录拒绝。保留意外 I/O、程序错误和后续开库异常的诊断。
    const invalidPath =
      launch &&
      ['uv_cwd', 'realpath', 'lstat', 'open', 'read'].includes(error?.syscall) &&
      ['ENOENT', 'ENOTDIR', 'ELOOP', 'EISDIR', 'EACCES', 'EPERM'].includes(error.code)
    if (!(error instanceof GuardError) && !invalidPath) throw error
    process.stderr.write(launch ? 'CX_STARTUP_INVALID: 启动目录无效\n' : 'CX_STARTUP_INVALID: 启动参数无效\n')
    process.exitCode = 1
  }
}
const startup = validateStartup()
if (!startup) return
const { launch, root, rootId, sampleId } = startup
// 停止请求发出后，超过这个时间仍未确认退出，就明确标为状态未知。测试档可以用环境变量缩短。
const STOP_TIMEOUT = (launch.profile && Number(process.env.CORVIX_STOP_TIMEOUT_MS)) || 15000
let fault = launch.fault
const { open, event, assessment, view, validManual, legacyManual } = require('./state.cjs')
const store = open(root)
let selected = store.all()[0]?.id,
  history = 0,
  epoch = 0,
  outage = '',
  serial = 0
// Codex 检测结果和最近打开的仓库，只用于展示。检测按需进行，启动时不调用外部程序。
let tools = null,
  opened = null
// 设置：执行者与复核者的接入方式、模型服务配置。密钥只在钥匙串，内存里缓存一份用于遮蔽。
let settings = settingsStore.load(root)
// 每个角色有一个版本号：实际配置每变一次就换一个新的随机值，切回原来的选择也不会恢复，所以旧预览不会复活。
const ROLES = ['executor', 'reviewer']
const signatures = () => Object.fromEntries(ROLES.map((k) => [k, settingsStore.signature(settings, k)]))
let committed = signatures()
let vaultCache = null
function vault() {
  vaultCache ??= secretsStore.backend(process.env, path.basename(root).startsWith('test-'))
  return vaultCache
}
// 钥匙串状态的缓存：启动后第一次用到时读取，设置变化后重读。界面刷新很频繁，不能每次都调 security。
let secretCache = null
// 当前对话的界面投影缓存，见 chatView。
let chatCache = null
let boundCache = {}
// 存过、现在却读不出来的密钥条目（钥匙串锁着、拒绝访问等）。读不到就遮不住，也查不出外发内容里有没有它。
let unreadable = new Set()
// 本次启动后读到过的条目。之后再锁上也不影响遮蔽，因为认识的密钥只增不减。
const seenRefs = new Set()
// 读一个条目。确认不存在返回 null；读不到又不能确认不存在的，记进 missed。
function readKey(ref, missed) {
  try {
    const key = vault().get(ref)
    if (key) {
      seenRefs.add(ref)
      return key
    }
    if (vault().lookup && vault().lookup(ref) !== 'absent') missed.add(ref)
  } catch {
    missed.add(ref)
  }
  return null
}
function refreshSecrets() {
  const list = [process.env.CORVIX_REVIEW_API_KEY]
  const refs = new Map()
  const bound = {}
  const missed = new Set()
  for (const p of settings.profiles) {
    const key = p.keyRef ? readKey(p.keyRef, missed) : null
    // 只有绑定时的主机与当前地址主机一致，才算“已设置”。遮蔽则不论主机，凡已存的密钥都遮。
    bound[p.id] = !!key && p.keyHost === p.host && !legacyOfficial(p)
    list.push(key)
    if (key) refs.set(key, p.keyRef)
  }
  for (const ref of settings.trash ?? []) {
    const key = readKey(ref, missed)
    list.push(key)
    if (key) refs.set(key, ref)
  }
  // 只增不减：本次启动后见过的密钥，换掉或删除后仍继续检查和遮蔽，迟到的回显也带不出去。
  const first = !secretCache
  const fresh = list.filter((k) => k && !secretCache?.includes(k))
  secretCache = [...new Set([...(secretCache ?? []), ...fresh])]
  boundCache = bound
  unreadable = missed
  // 以前登记过“已清理完”也作废：认不出它的这段时间里，新写下的原文没有遮蔽。下次读到（包括重启以后）重新清一遍。
  try {
    for (const ref of missed) if (!seenRefs.has(ref)) store.forgetPurged(ref)
  } catch (e) {
    jot({ event: 'purge-error', stage: 'mark', code: e.code ?? 'ERROR' })
  }
  chatCache = null
  // 正在运行的内置智能体和对话执行进程也要认得新保存的密钥，用来遮蔽和检查。只发给我们自己的执行进程，它不会转给外部 CLI。
  for (const r of running.values())
    if (r.live && r.child?.stdin?.writable) r.child.stdin.write(JSON.stringify({ secrets: secretCache }) + '\n')
  if (fresh.length) {
    addTodo(fresh, refs)
    if (running.size) pruneCopies()
  }
  // 启动时第一次读到的，放到后台处理；保存设置时的由 commitSettings 立即处理并报告结果。
  if (first) sweepSoon()
}
// 启动时没读到、现在能读了：补进遮蔽清单，并清理这期间可能已经原样留下的文字。
function rereadSecrets() {
  const before = knownSecrets().length
  refreshSecrets()
  if (secretCache.length > before) sweepSoon()
}
const lockedKey = (p) => !!p?.keyRef && unreadable.has(p.keyRef)
// 从没读到过、现在也读不到的条目：不知道它是什么，就遮不住、查不出，也清不掉已经留下的原文。
const unknownKey = (ref) => unreadable.has(ref) && !seenRefs.has(ref)
// 已经解绑、还等着删除的条目同样算：它的原文可能还留在任务和对话里。
const unknownTrash = () => (settings.trash ?? []).filter(unknownKey)
// 要把内容交出去之前都问这一句，不论是模型服务、远程检测还是本机 CLI（CLI 也会把内容发给它自己的服务）：
// 还有从没读到过的密钥，或这次要用的密钥读不到时，返回原因，不发送。
// 只看缓存，不在这里重读：钥匙串锁着时每读一次系统都可能弹一次解锁窗口，由用户点按钮重读。
function sendingBlocked(use) {
  if (!secretCache) refreshSecrets()
  const names = settings.profiles.filter((p) => lockedKey(p) && (p.id === use?.id || unknownKey(p.keyRef))).map((p) => '“' + p.name + '”')
  const old = unknownTrash().length
  if (!names.length && !old) return ''
  const who = [names.length && names.slice(0, 3).join('、') + (names.length > 3 ? '等 ' + names.length + ' 个服务' : ''), old && old + ' 个已解除绑定的旧服务'].filter(Boolean).join('和')
  return who + '的密钥暂时从' + vaultName + '读不到，已停止发送。请解锁后到设置里点“重新读取密钥”'
}
// ---------- 事后清理 ----------
// 刚认识的密钥可能早就作为普通文字留在历史、任务和执行日志里。“已知”（立即遮蔽）和“存量已清理完”分开记：
// 没清理完的留在 todo 里，重新保存、操作结束、定时和重启后都会接着做，直到做完。密钥本身只在内存里。
const canvases = canvasStore.create({ root, exposes: (s) => redaction.exposes(s, knownSecrets()) })
const todo = { keys: new Map(), store: false, canvas: false, stuck: 0, dirs: new Set(), fixed: 0, dropped: 0, retryAt: 0 }
const unfinished = (ref) => [...todo.keys.values()].includes(ref)
const runsDir = () => path.join(root, 'runs')
function addTodo(fresh, refs) {
  // 任务库和画布分开登记：以前只清理过任务库的，这里会再补一次画布。
  const drawn = canvases.purged()
  const done = new Set(store.purged().filter((ref) => !drawn || drawn.includes(ref)))
  for (const k of fresh) if (!refs.get(k) || !done.has(refs.get(k))) todo.keys.set(k, refs.get(k) ?? null)
  if (!todo.keys.size) return
  todo.store = true
  todo.canvas = true
  for (const name of fs.existsSync(runsDir()) ? fs.readdirSync(runsDir()) : []) todo.dirs.add(name)
}
function sweepStore() {
  const keys = [...todo.keys.keys()]
  const clean = redaction.cleaner(knownSecrets())
  todo.fixed = todo.dropped = 0
  const kind = (isTask) => (isTask ? redaction.taskText : redaction.rowText)
  try {
    store.purge(
      (body) => redaction.traces(body, keys),
      (body, isTask) => {
        const out = redaction.scrubFields(body, clean, kind(isTask))
        // 等待批准的内容被遮住后，界面就不能完整显示将要执行什么：只允许拒绝。
        if (isTask && body.op?.pending && JSON.stringify(out.op.pending) !== JSON.stringify(body.op.pending)) out.op.masked = out.op.pending.id
        const left = redaction.residue(out, keys, kind(isTask))
        if (left.text) throw Error('正文里仍能读出密钥')
        todo.fixed += left.fixed
        if (body.reasoning_details && !out.reasoning_details) todo.dropped++
        return out
      },
      (before, after, isTask) => {
        const bones = ({ op, ...x }) => JSON.stringify(redaction.skeleton({ ...x, op: op && { ...op, masked: undefined } }, kind(isTask)))
        return bones(before) === bones(after)
      },
      (a) => {
        // 后来才绑定的密钥也不能留在岗位提示词里。被遮蔽的配置要重新核对后才能再用。
        const safe = redaction.deepScrub(a, clean)
        if (JSON.stringify(a) === JSON.stringify(safe)) return a
        // 旧版本号一并作废，不能靠改回原样绕过核对。
        return { ...safe, id: a.id, enabled: false, version: uuid(), versions: {}, rev: a.rev + 1 }
      },
    )
    chatCache = null
    if (store.flush()) todo.store = false
  } catch (e) {
    jot({ event: 'purge-error', stage: 'db', code: e.code ?? 'ERROR' })
    return false
  }
  return true
}
function sweepCanvases() {
  try {
    const { failed, fixed } = canvases.purge([...todo.keys.keys()], knownSecrets())
    todo.stuck = fixed
    if (!failed) todo.canvas = false
    else jot({ event: 'purge-error', stage: 'canvas', count: failed })
  } catch (e) {
    jot({ event: 'purge-error', stage: 'canvas', code: e.code ?? 'ERROR' })
  }
  return !todo.canvas
}
// 清理一个日志目录。正在写的先跳过，等操作结束。
function sweepDir(name) {
  if (running.has(name)) return true
  if (purgeRun(path.join(runsDir(), name), [...todo.keys.keys()], knownSecrets())) {
    jot({ event: 'purge-error', stage: 'log', run: name })
    return false
  }
  todo.dirs.delete(name)
  return true
}
function sweepDone() {
  if (!todo.keys.size || todo.store || todo.canvas || todo.dirs.size) return
  const refs = [...todo.keys.values()].filter(Boolean)
  todo.keys.clear()
  // 路径或编号里还有同样文字的，不登记为清理完，下次启动会再核对一遍。
  if (!todo.fixed && !todo.stuck) {
    try {
      canvases.markPurged(refs)
      for (const ref of refs) store.markPurged(ref)
    } catch (e) {
      // 只是没记下来：下次启动会再核对一遍。
      jot({ event: 'purge-error', stage: 'mark', code: e.code ?? 'ERROR' })
    }
  }
  // 换掉或解绑的旧密钥一直留到现在才删：清理完之前它是重启后继续清理的唯一依据。
  const waiting = refs.filter((ref) => settings.trash?.includes(ref))
  if (waiting.length) {
    for (const ref of waiting) dropKey(ref)
    commitSettings()
  }
}
// 立即全部处理一遍，返回没能处理的项数。
function sweepNow() {
  if (!todo.keys.size) return 0
  let failed = 0
  if (todo.store && !sweepStore()) failed++
  if (todo.canvas && !sweepCanvases()) failed++
  for (const name of [...todo.dirs]) if (!sweepDir(name)) failed++
  sweepDone()
  return failed
}
// 启动后在后台逐个处理，不挡界面。失败的留给定时重试。
function sweepSoon() {
  const names = [...todo.dirs]
  const step = () => {
    if (closing || outage || !todo.keys.size) return
    if (todo.store && !sweepStore()) return
    if (todo.canvas && !sweepCanvases()) return
    const name = names.shift()
    if (name === undefined) return sweepDone()
    if (todo.dirs.has(name)) sweepDir(name)
    setImmediate(step)
  }
  setImmediate(step)
}

// 取某个模型服务的密钥：必须有绑定条目，且绑定时的主机就是当前地址的主机；否则不给，调用方停止。
function profileKey(p) {
  if (!p?.keyRef || !p.keyHost || p.keyHost !== p.host || legacyOfficial(p)) return null
  // 运行中途才锁上的，这时才发现：记下来，后面才会说“读不到”，而不是“没有绑定”。
  const key = readKey(p.keyRef, unreadable)
  // 启动时读不到、现在能读了：先让遮蔽认得它，再交给调用方去用。
  if (key && (!knownSecrets().includes(key) || unreadable.has(p.keyRef))) rereadSecrets()
  return key
}
// 所有已知密钥：环境变量里的复核密钥，加上每个模型服务绑定在钥匙串里的密钥。用于遮蔽，不对外展示。
function knownSecrets() {
  if (!secretCache) refreshSecrets()
  return secretCache
}
const redactAll = () => redaction.scrubber(knownSecrets())
const envReviewer = () =>
  process.env.CORVIX_REVIEW_BASE_URL && process.env.CORVIX_REVIEW_MODEL && process.env.CORVIX_REVIEW_API_KEY
    ? { baseUrl: process.env.CORVIX_REVIEW_BASE_URL, model: process.env.CORVIX_REVIEW_MODEL }
    : null
// 每次启动一个新编号：环境变量里的密钥可能在两次启动之间换掉，所以用环境配置生成的预览不跨启动沿用。
const BOOT = uuid()
// 设置优先：设置里选了复核者就只用它，配置不全也只报错，不会悄悄换成别的模型。没选时才用环境变量。
const reviewFromEnv = () => !settings.reviewer && !!envReviewer()
// 复核用的“环境变量形状”配置：来自设置里选中的模型服务和钥匙串里的密钥；设置里没选复核者时来自环境变量。
function reviewEnv() {
  if (reviewFromEnv()) return process.env
  const r = settings.reviewer
  if (r?.kind !== 'api') return {}
  const x = settingsStore.resolve(settings, r)
  if (!x) return {}
  return {
    CORVIX_REVIEW_BASE_URL: x.p.baseUrl,
    CORVIX_REVIEW_MODEL: x.model,
    CORVIX_REVIEW_API_KEY: profileKey(x.p) || '',
    ...review.proxyEnv(),
  }
}
// 给界面的设置视图：不含任何密钥，只说明是否已绑定。
function settingsView(tasks) {
  if (!secretCache) refreshSecrets()
  const bound = boundCache
  // 投影里的文字字段一律再用全部已知密钥遮蔽一遍（例如环境变量里的地址、检测结果）。
  return redaction.deepScrub(settingsShape(bound, tasks), redactAll())
}
// 只向界面暴露配置标识。即使同一主机换了凭据，旧确认也不能用于新配置。
const profileBind = (p) => sha(JSON.stringify([p.id, p.baseUrl, p.keyRef])).slice(0, 24)
const checks = new Map()
function settingsShape(bound, tasks) {
  return {
    theme: settings.theme,
    executor: settings.executor,
    reviewer: reviewFromEnv()
      ? { kind: 'api', origin: 'env', ...envReviewer() }
      : settings.reviewer && { ...settings.reviewer, origin: 'settings' },
    profiles: settings.profiles.map(({ keyRef, keyHost, ...p }) => legacyOfficial(p)
      ? { ...p, legacyOfficial: true, legacyKeyBound: !!keyRef, keyLocked: lockedKey({ keyRef }) || undefined, keySet: false, check: undefined, extra: p.extra?.map(({ model }) => ({ model })) }
      : { ...p, checkBind: profileBind({ ...p, keyRef }), keySet: !!bound[p.id], keyLocked: lockedKey({ keyRef }) || undefined }),
    // 解除绑定后没能从钥匙串删除、等待重试的旧密钥个数。
    pendingDelete: (settings.trash ?? []).length,
    // 其中读不到、还不知道内容的条目名。它们没确认之前不外发。
    lockedDelete: unknownTrash(),
    // 启动命令里带的复核配置（不含密钥）；只在设置里没选复核者时使用。
    envReviewer: envReviewer(),
    // 登录身份摘要仅用于派发前核对，界面只需要连接状态和模型。
    cliCatalog: settings.cliCatalog.map(({account, ...entry}) => entry),
    clis,
    detectingCli,
    connectingAgy: connecting === 'agy',
    connecting,
    cliBusy: cliUsage(tasks),
  }
}
let clis = null
let detectingCli = false
let connecting = null
let cancelConnection
async function connectTerminal(req) {
  if (closing) return
  const entry = () => settings.cliCatalog.find(c => c.id === req.cliId && terminal.isText(c.tool))
  const c = entry()
  if (!c || c.disabled || outage || detectingCli || connecting || cliUsage(store.all())[c.id] || req.confirm !== true ||
      (req.action === 'connect-agy' && c.tool !== 'agy') || req.path !== (c.path || '')) return fail(Error('请核对已保存的路径和工具状态后重连'), req.id)
  const bin = terminal.locate(process.env, c.path, c.tool)
  const fingerprint = bin && terminal.identity(bin, c.tool)
  if (!fingerprint || redaction.exposes(bin, knownSecrets())) return fail(Error('未找到可信的工具路径，请选择可执行文件'), req.id)
  connecting = c.id
  try {
    send()
    const result = await terminal.run({ tool: c.tool, bin, fingerprint, env: terminal.environment(process.env) }, {
      started(_pid, cancel) {
        cancelConnection = cancel
        if (closing) cancel()
      },
    })
    if (closing) return
    const current = entry()
    if (outage || !current || current.disabled || current.path !== c.path ||
        terminal.identity(terminal.locate(process.env, current.path, c.tool), c.tool) !== fingerprint ||
        cliUsage(store.all())[c.id] || !redaction.intact(result, knownSecrets())) throw new acp.AcpError('工具配置已变化或模型无效，请重新连接')
    Object.assign(current, result, { fingerprint, link: settingsStore.newRev() })
    if (c.tool === 'claude' && clis?.[c.id]) clis[c.id] = { ...clis[c.id], path: bin, status: 'runnable' }
  } catch (e) {
    connecting = null
    if (!closing) fail(Error(acp.errorMessage(e)), req.id)
    return
  } finally {
    connecting = null
    cancelConnection = undefined
  }
  // 写盘失败仍走设置回滚路径，不能误报成协议中断。
  wrap(() => commitSettings(), req.id)
}
// 来自持久化快照的占用，含已批准待派发、停止中和退出结果待核实的操作。
function cliUsage(tasks) {
  const used = {}
  const active = consoleSession.busy()
  if (active) used[active.cliId] = '交互终端'
  for (const t of tasks) {
    const tool = t.op?.tool
    for (const c of settings.cliCatalog) {
      if (used[c.id]) continue
      const working = tool?.name === c.tool && (!tool.cliId || tool.cliId === c.id)
      const reviewing = t.reviews?.some(r => r.status === 'sending' &&
        (r.cliId ? r.cliId === c.id : r.url?.startsWith('cli:' + c.tool + ':')))
      if (working || reviewing) used[c.id] = (reviewing ? '独立复核' : t.mode === 'chat' ? '对话' : '开发任务') +
        ' · ' + (t.title || t.id).slice(0, 80)
    }
  }
  return used
}
function automaticCodex() {
  // 迁移后自动路径可能在备用项，不能凭主项编号判断。
  return settings.cliCatalog.some(c => c.tool === 'codex' && !c.path && !c.disabled) ? codex.detect(process.env) : null
}
// 同一时间只允许一轮。检测期内禁止修改目录，结果不覆盖其他设置或未保存草稿。
async function detectCatalog(req) {
  if (closing) return
  if (detectingCli || connecting) return fail(Error('终端智能体正在检测中'), req.id)
  detectingCli = true
  try {
    send()
    const entries = settings.cliCatalog.filter(c => !c.disabled)
    const found = await Promise.all(entries.map(async c => [c.id, await clis_.inspect(c, process.env)]))
    clis = Object.fromEntries(found)
    for (const c of entries) if (!c.path && c.tool === 'codex') tools = clis[c.id]
  } catch {
    detectingCli = false
    if (!closing) fail(Error('检测未完成，请核对工具路径后刷新'), req.id)
    return
  }
  detectingCli = false
  send(req.id)
}
const PROFILE_PLACEHOLDER = 'placeholder-key-not-sent'
function profileText(v, max, name) {
  guard(typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max, name + '不能为空，且不超过 ' + max + ' 字')
  return v.trim()
}
// 设置请求：不进请求摘要、不写审计。密钥只在内存里经过一次，直接交给钥匙串。
function settingsAction(req) {
  const before = JSON.stringify(settings.profiles)
  try {
    applySettings(req)
  } catch (e) {
    // 有些错误发生在保存之后（例如旧密钥没删掉）。只有服务配置确实没动过，才能告诉官方模型安装“已拒绝”。
    e.refused = JSON.stringify(settings.profiles) === before
    // 设置本身的错误更重要，照原样告诉用户；清理照做，没做完的会自动重试。
    sweepNow()
    throw e
  }
  if (!todo.keys.size) return
  const failed = sweepNow()
  const { dropped } = todo
  const fixed = todo.fixed + todo.stuck
  if (!todo.keys.size) todo.fixed = todo.stuck = todo.dropped = 0
  guard(!failed, '设置已保存，但有 ' + failed + ' 处旧记录还没能清理掉密钥。已记下，会自动重试；也可以检查数据目录后重新保存一次')
  const tell = [
    fixed && fixed + ' 处路径或编号里也有和密钥相同的文字，为避免损坏任务没有改写，请自行处理',
    dropped && dropped + ' 段模型的思考记录里有这个密钥，没法只遮一部分，已整段移除',
  ].filter(Boolean)
  guard(!tell.length, '设置已保存。旧记录已清理：' + tell.join('；'))
}
function applySettings(req) {
  const a = req.action
  // 对话运行时，它正在用的执行者和服务不能改：否则这一轮剩下的请求仍会发给原来的接收方。
  const busy = busyChats()
  if (busy.length) {
    const target = a === 'save-profile' ? req.profile?.id : req.profile
    // 自己选过模型的对话不受“开发执行者”影响。
    const inUse =
      (a === 'set-role' && req.role === 'executor' && busy.some((t) => !t.chat.executor)) ||
      (['save-profile', 'unbind-key', 'remove-profile'].includes(a) && !!target && busy.some((t) => t.op.tool?.profile === target))
    guard(!inUse, '有对话正在使用这个配置，请先停止它，或等这一轮结束再改')
  }
  if (a === 'set-theme') {
    // 兼容旧窗口发来的切换指令，不再把旧主题写回设置。
    guard(settingsStore.THEMES.includes(req.theme) || req.theme === 'ink' || req.theme === 'blade', '没有这个主题')
    settings.theme = settingsStore.DEFAULTS.theme
    return commitSettings()
  }
  if (a === 'save-cli' || a === 'toggle-cli' || a === 'cli-mode') {
    guard(!outage && !detectingCli && !connecting, '无法更改工具，请等待检测完成或恢复连接')
    const c = settings.cliCatalog.find((x) => x.id === req.cliId)
    guard(c, '本机工具不存在')
    const usage = cliUsage(store.all())[c.id]
    guard(!usage, '正在使用这个工具，请先停止或等待完成 · ' + (usage ? redaction.deepScrub(usage, redactAll()) : ''))
    if (a === 'cli-mode') {
      guard(!c.disabled && (c.tool === 'codex' || (c.tool === 'claude' && c.link && c.account)) &&
        typeof req.cli === 'boolean', '请先配置支持聊天与 CLI 的工具')
      c.openInCli = req.cli
      return commitSettings()
    }
    if (a === 'toggle-cli') {
      guard(typeof req.enabled === 'boolean', '请选择启用或停用')
      if (req.enabled === !c.disabled) return
      c.disabled = !req.enabled
      commitSettings()
      center.invalidateCli(c.id)
      if (clis) delete clis[c.id]
      if (req.enabled) clis = null
      if (c.tool === 'codex' && !c.path) tools = null
      return
    }
    const bin = req.path ? profileText(req.path, 1024, '路径') : ''
    guard(!bin || path.isAbsolute(bin), '工具路径必须是绝对路径')
    guard(!windows || !bin || (localDrive(bin) && /\.exe$/i.test(bin)), 'Windows 请选择本机原生 .exe 文件')
    guard(Array.isArray(req.models) && req.models.length <= settingsStore.MAX_MODELS, '一个工具最多配置 20 个模型')
    const models = [...new Set(req.models.map((m) => profileText(m, 200, '模型 ID')))]
    guard(![bin, ...models].some((v) => /[\r\n\0]/.test(v)), '工具路径和模型 ID 不能包含换行或空字符')
    guard(!redaction.exposes([bin, ...models].join('\n'), knownSecrets()), '工具路径或模型里不能包含密钥')
    const users = ROLES.filter((k) => settings[k]?.kind === 'cli' && settings[k].cliId === c.id)
    for (const k of users) guard(!settings[k].model || models.includes(settings[k].model), '执行或复核正在使用这个模型，请先更换选择')
    if (c.tool === 'claude') guard(models.every(require('./claude-chat.cjs').validModel), 'Claude 模型 ID 格式不正确')
    if (settingsStore.acpTool(c.tool)) guard(!models.length, '请连接工具读取模型')
    if (terminal.isText(c.tool) && ((c.path || '') !== bin || settingsStore.acpTool(c.tool))) {
      delete c.fingerprint
      delete c.link
      delete c.account
      delete c.openInCli
    }
    const wasAutomatic = !c.path
    c.path = bin || undefined
    c.models = models
    commitSettings()
    center.invalidateCli(c.id)
    if (!c.disabled) {
      clis = null
      if (c.tool === 'codex' && (wasAutomatic || !c.path)) tools = null
    }
    return
  }
  if (a === 'save-profile') {
    const input = req.profile && typeof req.profile === 'object' ? req.profile : {}
    const existing = settings.profiles.find((p) => p.id === input.id)
    guard(!input.id || existing, '这个模型服务已不存在，请刷新')
    guard(existing || settings.profiles.length < 20, '模型服务最多 20 个')
    const name = profileText(input.name ?? '模型服务', 60, '服务名称')
    const baseUrl = profileText(input.baseUrl, 500, 'baseUrl').replace(/\/+$/, '')
    guard(!legacyOfficial({ name, baseUrl }), '旧版官方服务已暂停，请在账号与积分中更新授权，不要向旧地址填写密钥')
    // models：第一个是默认模型。只给 model 的是单个模型。
    const models = [...new Set((Array.isArray(input.models) ? input.models : input.model ? [input.model] : []).map((x) => profileText(x, 200, '模型 ID')))]
    // 旧客户端未提供媒体字段时保留已有值，显式空串才清除默认模型。
    const mediaModel = (field) => {
      const value = input[field] ?? existing?.[field]
      return value ? profileText(value, 200, '画布模型 ID') : undefined
    }
    const imageModel = mediaModel('imageModel')
    const videoModel = mediaModel('videoModel')
    guard(models.length || imageModel || videoModel, '对话服务要配 1 到 20 个模型，或至少填写一个画布模型 ID')
    guard(models.length <= settingsStore.MAX_MODELS, '一个服务要配 1 到 ' + settingsStore.MAX_MODELS + ' 个模型')
    const model = models[0] ?? ''
    const key = typeof req.key === 'string' && req.key.length ? req.key : null
    // 地址规则与复核发送时相同；“地址里不能含密钥”用真实密钥检查。
    const cfg = review.config({
      CORVIX_REVIEW_BASE_URL: baseUrl,
      CORVIX_REVIEW_MODEL: model || imageModel || videoModel,
      CORVIX_REVIEW_API_KEY: key || PROFILE_PLACEHOLDER,
    })
    guard(cfg.ok, cfg.reason)
    guard(!/[?#]/.test(baseUrl), 'Base URL 不能包含查询参数或片段')
    guard(!/\/(chat\/completions|images|videos|models|images\/generations)$/i.test(baseUrl), '请填写 Base URL，不要包含具体接口路径')
    // 名称、地址、模型里都不能出现任何已知密钥（已存的、环境变量里的、本次输入的）。
    const secrets = [...knownSecrets(), key].filter(Boolean)
    for (const [field, value] of [['服务名称', name], ['地址', baseUrl], ...[...models, imageModel, videoModel].filter(Boolean).map((x) => ['模型 ID', x])])
      guard(!redaction.exposes(value, secrets), field + '里不能包含密钥')
    const id = existing?.id ?? settingsStore.newId()
    const hostChanged = !!existing && existing.host !== cfg.host
    // 领取授权期间设置可能变化。按实际落盘对象再次核对，避免重建、改写别的服务或重放旧确认。
    if (req.upgradeFrom !== undefined) {
      guard(req.official === true && key && existing && existing.id === req.upgradeFrom &&
        baseUrl === OFFICIAL + '/v1' && models.length === 1 && !imageModel && !videoModel &&
        upgradeTarget(settings.profiles, name, model) === existing.id, '旧版模型配置已变化，请刷新账号后重新确认')
    } else if (req.official === true && baseUrl === OFFICIAL + '/v1') {
      // 账号窗口打开后可能已在设置中改名或增加模型，不能按过期的编号覆盖用户自配服务。
      const matches = settings.profiles.filter(p => p.name === name && p.baseUrl === baseUrl)
      guard(existing ? matches.length === 1 && matches[0] === existing && !existing.extra?.length &&
        !existing.imageModel && !existing.videoModel : !matches.length, '同名模型配置已变化或有多项，请先在模型与工具中核对')
    } else if (legacyOfficial(existing)) {
      guard(hostChanged || key, '旧版官方服务请在账号与积分中更新授权，不会沿用原密钥')
    }
    // 官方模型按模型单独授权，装新模型会替换同一账号的旧模型。旧模型还有人用时拒绝，并一次列出全部使用者，不自动换模型。
    if (existing && req.official === true) {
      const uses = (r) => r?.kind === 'api' && r.profile === id && !models.includes(r.model || existing.model)
      const roles = [['executor', '开发执行者'], ['reviewer', '独立复核者']].filter(([k]) => uses(settings[k])).map((x) => x[1])
      const agents = roster.all().filter((x) => uses(x.executor)).map((x) => '“' + redactAll()(x.name) + '”')
      const names = agents.slice(0, 5).join('、') + (agents.length > 5 ? '等 ' + agents.length + ' 个' : '')
      const used = [...roles, names && '智能体' + names].filter(Boolean)
      const where = [roles.length && '“模型与工具”', agents.length && '“智能体中心”'].filter(Boolean).join('和')
      guard(!used.length, '已添加的官方模型正在被' + used.join('、') + '使用。请到' + where + '改用其他模型，再重新添加')
    }
    if (existing)
      for (const [k, label] of [['executor', '开发执行者'], ['reviewer', '独立复核者']]) {
        const r = settings[k]
        guard(!(r?.kind === 'api' && r.profile === id && !model), '该服务正在被' + label + '使用，请保留对话模型')
        guard(!(r?.kind === 'api' && r.profile === id && r.model && !models.includes(r.model)), r?.model + ' 正在被' + label + '使用，先改用别的模型再移除')
      }
    // 地址和密钥都没变时，留下的模型保留原来的检测结果。
    const keep = existing && !hostChanged && !key && existing.baseUrl === baseUrl ? settingsStore.modelsOf(existing) : []
    const checked = (m) => keep.find((x) => x.model === m)?.check
    const next = { id, name, baseUrl, model, imageModel, videoModel, host: cfg.host, keyRef: existing?.keyRef, keyHost: existing?.keyHost, check: checked(model), extra: models.slice(1).map((m) => ({ model: m, check: checked(m) })) }
    let fresh = null
    if (key) {
      // 新密钥放进新条目，不覆盖旧条目；配置写盘成功后才切换。
      fresh = settingsStore.newKeyRef(id)
      vault().set(fresh, key)
      next.keyRef = fresh
      next.keyHost = cfg.host
    } else if (hostChanged) {
      // 主机变了：解除绑定，重新输入密钥前不会向新地址发送。
      next.keyRef = undefined
      next.keyHost = undefined
    }
    const old = existing?.keyRef !== next.keyRef && existing?.keyRef
    if (old) retireKey(old)
    settings.profiles = existing ? settings.profiles.map((p) => (p.id === id ? next : p)) : [...settings.profiles, next]
    commitSettings(fresh)
    if (old) settleDrops(dropKey(old))
    return
  }
  const profile = () => {
    const p = settings.profiles.find((x) => x.id === req.profile)
    guard(p, '这个模型服务已不存在，请刷新')
    return p
  }
  if (a === 'unbind-key') {
    const p = profile()
    const old = p.keyRef
    if (old) retireKey(old)
    p.keyRef = undefined
    p.keyHost = undefined
    p.check = undefined
    p.extra = (p.extra ?? []).map((x) => ({ model: x.model }))
    commitSettings()
    if (old) settleDrops(dropKey(old))
    return
  }
  if (a === 'remove-profile') {
    const p = profile()
    const used = [settings.executor, settings.reviewer]
      .map((r, i) => (r?.kind === 'api' && r.profile === p.id ? ['开发执行者', '独立复核者'][i] : null))
      .filter(Boolean)
    guard(!used.length, '正在被' + used.join('、') + '使用，先改用别的配置再删除')
    if (p.keyRef) retireKey(p.keyRef)
    settings.profiles = settings.profiles.filter((x) => x.id !== p.id)
    commitSettings()
    if (p.keyRef) settleDrops(dropKey(p.keyRef))
    return
  }
  if (a === 'read-keys') {
    rereadSecrets()
    guard(!settings.profiles.some(lockedKey) && !unknownTrash().length, '还有密钥读不到。请先解锁' + vaultName + '并允许 Corvix 访问')
    return
  }
  if (a === 'purge-keys') {
    if (unknownTrash().length) rereadSecrets()
    const results = [...(settings.trash ?? [])].map(dropKey)
    commitSettings()
    guard(results.every(Boolean), '还有旧密钥没能从' + vaultName + '删除，或无法核实是否已删除，请稍后再试')
    guard(!settings.trash?.length, '还有旧密钥要等旧记录清理完才能删除，会自动处理')
    return
  }
  if (a === 'set-role') {
    guard(['executor', 'reviewer'].includes(req.role), '无效的角色')
    if (req.value?.kind === 'cli') {
      for (const [field, v] of [['模型', req.value.model], ['路径', req.value.path]])
        guard(typeof v !== 'string' || !redaction.exposes(v, knownSecrets()), field + '里不能包含密钥')
      // 无编号的旧结构仅用于读取已有设置。新选择只能指向目录，不能在角色中传入工具路径。
      guard(req.value.cliId && !Object.hasOwn(req.value, 'path'), '请从模型与工具选择已登记的 CLI')
    }
    const value = req.value == null ? null : settingsStore.role(req.value, settings.profiles, settings.cliCatalog)
    guard(req.value == null || value, '无效的接入方式')
    guard(req.role === 'reviewer' || value, '开发执行者必须选一种接入方式')
    if (req.role === 'executor' && settings.executor?.kind === 'api') rememberDefaultApi()
    settings[req.role] = value
    return commitSettings()
  }
  if (a === 'check-profile') {
    const p = profile()
    guard(!legacyOfficial(p), '旧版官方模型已暂停，请在账号与积分中更新授权')
    guard(req.confirm === true, '远程检测会向这个服务发送一条样例请求，可能产生少量费用，请先确认')
    const key = profileKey(p)
    // 和对话、复核同一个检查：别的服务有密钥读不到时，检测也不发。
    const blocked = sendingBlocked(p)
    guard(!blocked, blocked)
    guard(key, '这个模型服务还没有绑定 API Key，或绑定时的主机与现在的地址不一致')
    // 每个模型分开检测，不指定就检测默认模型。
    const model = req.model ?? p.model
    const slot = (x) => (x.model === model ? x : (x.extra ?? []).find((y) => y.model === model))
    guard(slot(p), '这个模型已不在列表里，请刷新')
    const id = p.id + ':' + model
    guard(!checks.has(id), '该模型正在检测，请等待结果')
    guard(req.checkBind === profileBind(p) && req.checkedAt === (slot(p).check?.at ?? null), '配置或检测记录已变化，请重新确认')
    const cfg = review.config({ CORVIX_REVIEW_BASE_URL: p.baseUrl, CORVIX_REVIEW_MODEL: model, CORVIX_REVIEW_API_KEY: key })
    guard(cfg.ok, cfg.reason)
    slot(p).check = { ok: false, at: Date.now(), stage: '检测中', message: '已向 ' + cfg.host + ' 发送样例请求' }
    commitSettings()
    // 保存设置会重建配置对象。每次按原服务、模型和凭据重新定位，不能持有旧槽位写回。
    const controller = new AbortController()
    const current = () => {
      const cur = settings.profiles.find(x => x.id === p.id)
      return cur && cur.baseUrl === p.baseUrl && cur.keyRef === p.keyRef && slot(cur)
    }
    const run = { current, controller }
    checks.set(id, run)
    const args = { url: cfg.url, model, key, known: knownSecrets, signal: controller.signal }
    const active = () => !closing && process.connected && checks.get(id) === run && current()
    review.probe(args)
      .then(async r => r.ok && active() ? { ...r, ...(await review.probeTools(args)), text: r.message } : r)
      .catch(() => ({ ok: false, stage: '结果未知', message: '检测中断，请核对服务记录后再试' }))
      .then(r => {
        const dest = active()
        if (checks.get(id) === run) checks.delete(id)
        if (!dest) return
        wrap(() => {
          dest.check = redaction.deepScrub({ ...r, at: Date.now() }, redactAll())
          commitSettings()
        })
      })
    return
  }
  guard(false, '不支持的设置操作')
}
// 写盘失败：撤销本次新建的密钥条目，并从磁盘恢复配置，内存里不留下半成品。
function commitSettings(fresh) {
  try {
    settings = settingsStore.normalize(settings)
    const next = signatures()
    for (const k of ROLES) if (next[k] !== committed[k]) settings.rev[k] = settingsStore.newRev()
    settingsStore.save(root, settings)
    committed = next
    for (const [id, run] of checks) {
      if (run.current()) continue
      checks.delete(id)
      run.controller.abort()
    }
  } catch (e) {
    if (fresh) dropKey(fresh)
    settings = settingsStore.load(root)
    committed = signatures()
    refreshSecrets()
    throw Error('设置没能保存，请重试。原来的配置保持不变')
  }
  refreshSecrets()
}
// 换掉、解绑或移除服务之前先调用：从没读到过的先读一次，读到了就会去清理留下的原文；
// 同时把旧条目记进待删除清单，和配置一起落盘。中途退出也不会丢掉它，它是重启后继续清理的唯一依据。
function retireKey(ref) {
  if (!seenRefs.has(ref)) rereadSecrets()
  settings.trash = [...new Set([...(settings.trash ?? []), ref])]
}
// 删除不再引用的密钥条目。失败时记进待删除清单（只记条目名），返回 false，由调用方如实告诉用户。
function dropKey(ref) {
  // 旧记录还没清理完：先留在钥匙串里，记进待删除清单，清理完自动删除。
  if (unfinished(ref)) {
    settings.trash = [...new Set([...(settings.trash ?? []), ref])]
    return true
  }
  // 还不知道它的内容，就无法确认旧记录里有没有原文：不删，留到能读到、清理完，或确认它已经不存在。
  if (unknownKey(ref)) {
    settings.trash = [...new Set([...(settings.trash ?? []), ref])]
    return false
  }
  try {
    store.forgetPurged(ref)
    vault().remove(ref)
    settings.trash = (settings.trash ?? []).filter((r) => r !== ref)
    return true
  } catch {
    settings.trash = [...new Set([...(settings.trash ?? []), ref])]
    return false
  }
}
// 删除后如有失败：把待删除清单写盘，并告诉用户“绑定已解除，但旧密钥还在钥匙串里”。
function settleDrops(ok) {
  commitSettings()
  guard(!unknownTrash().length, '绑定已解除，但旧密钥暂时从' + vaultName + '读不到，无法确认旧记录里有没有它。已记下，确认之前暂停发送。请解锁后到设置里点“重新读取密钥”')
  guard(ok, '绑定已解除，但旧密钥没能从' + vaultName + '删除，或无法核实是否已删除。已记下，可在设置里点“重试删除旧密钥”')
}
const running = new Map()
// 只跟踪本次调度器亲自收到的退出回执。重启后保留磁盘记录，等待人工核实。
const draining = new Map()
const logRow = (t, kind, extra = {}) => ({
  event: kind,
  task: t.id,
  op: t.op?.id,
  generation: t.op?.generation,
  pid: t.op?.pid,
  ...extra,
})
// 本机日志只是旁证，任务状态以数据库为准。记日志时，状态已经入库，或者决定已经交给执行进程：
// 这时因为日志写不进去就中断，会留下没启动的占用，或者把做过的事说成没做。所以写不进去只少记一笔，不打断后面的步骤，
// 也不会让调度器退出。数据库自己写不进去时，另由 fail 停止派发。
function jot(x) {
  try {
    audit(root, x)
  } catch {}
}
const log = (t, kind, extra) => jot(logRow(t, kind, extra))
const why = (e) => (e.code === 'ENOSPC' ? '磁盘空间不足，请腾出空间后重试' : e.code || e.message)
const dbError = (e) => !!outage || !!e.code?.startsWith?.('ERR_SQLITE')
const channelErrors = new Set(['EPIPE', 'ECONNRESET', 'ERR_IPC_CHANNEL_CLOSED', 'ERR_IPC_DISCONNECTED'])
let closing = false
let ipcFailed = false
function closeIPC(stage, error) {
  if (error && !channelErrors.has(error.code)) throw error
  // disconnect 与在途发送的回调可能乱序。仅发送失败记为异常，不能由断开事件推断对端意图。
  if (stage && !ipcFailed) {
    ipcFailed = true
    process.exitCode ||= 1
    jot({ event: 'ipc-error', stage, code: error?.code ?? 'NOT_CONNECTED' })
  }
  if (closing) return
  closing = true
  consoleSession.close()
  cancelConnection?.()
  for (const run of checks.values()) run.controller.abort()
  checks.clear()
  clearInterval(poll)
  parallel.close()
  handoffs.close()
  planner.close()
  consultations.close()
  center.close()
  boards.close()
  // 内置智能体和 Codex 对话要等人批准、会继续调用外部服务：调度器断开时主动取消，不让它们自己跑下去。
  for (const [opId, r] of running) {
    const t = r.task && store.get(r.task)
    if (t?.op?.id !== opId || !r.live) continue
    try {
      r.child.stdin.end()
      if (windows) r.child.kill()
      else process.kill(r.child.pid, 'SIGTERM')
    } catch {}
  }
  if (process.connected) process.disconnect()
}
// 给界面的任务：每次都用当前已知的密钥遮蔽正文，不依赖磁盘上的清理是否已经完成。
// 同一个任务没变、已知密钥也没变时用缓存，避免每次刷新都重新处理大段差异。
const projected = new Map()
// 界面上显示的正文。投影和批准判断共用这一个函数，不会出现“显示遮过了、却还能批准”。
const shown = (value) => redaction.scrubFields(value, redaction.cleaner(knownSecrets()), redaction.taskText)
// 改动列表里的文件名也要遮住，任务库里的原名不动。遮住后可能重名，加序号区分；同一个文件在各层里写法相同。
// 名字已经不是真名，新文件不能再拿它去勾选复核，所以同时去掉正文并说明原因。
function maskNames(versions) {
  const clean = redaction.cleaner(knownSecrets())
  for (const v of versions ?? []) {
    const names = new Map()
    const used = new Set([...(v.diff ?? []), ...(v.untracked ?? [])].map((x) => x.file))
    const rename = (x) => {
      const safe = clean(x.file)
      if (safe === x.file) return false
      if (!names.has(x.file)) {
        let name = safe
        for (let i = 2; used.has(name); i++) name = safe + '（' + i + '）'
        used.add(name)
        names.set(x.file, name)
      }
      x.file = names.get(x.file)
      return true
    }
    for (const x of v.diff ?? []) rename(x)
    for (const x of v.untracked ?? []) if (rename(x)) Object.assign(x, { text: undefined, skipped: '文件名里有已保存的密钥' })
  }
}
// 等待批准的内容被遮过：和实际将要执行的不一样，只能拒绝。
const maskedPending = (op) => !!op?.pending && (op.masked === op.pending.id || JSON.stringify(shown(op.pending)) !== JSON.stringify(op.pending))
function projection(t) {
  const h = t.id === selected ? history : 0
  // 改选角色不会修改任务版本。先比较绑定，避免缓存继续展示旧接收方和正文。
  const p = t.preview
  const staleReason = t.type === 'repo' && p && previewStaleReason(p)
  const mark = [t.rev, h, !!t.nextMessages?.length && t.id === selected, knownSecrets().length, staleReason].join('-')
  const hit = projected.get(t.id)
  if (hit?.mark === mark) return hit.value
  const task = view(t, h)
  // 状态和用量可跨会话显示，咨询正文只投影给当前对话。
  if (t.consults) task.consults = t.consults.map(b => ({
    id: b.id, version: b.version, hash: b.hash,
    items: b.items.map(({ summary, fingerprint, ...item }) => item),
  }))
  if (t.nextMessages) {
    task.nextCount = t.nextMessages.length
    if (t.id !== selected || h) delete task.nextMessages
  }
  if (t.preparations) task.preparations = preparation.history(t)
  // 交接正文只投影给当前打开的交接中心，避免随全部任务和普通对话广播。
  if (task.handoffs) {
    task.handoffStatus = handoff.badge(t)
    delete task.handoffs
  }
  if (staleReason) task.preview = { id: p.id, kind: p.kind, version: p.version, staleReason }
  const value = shown(task)
  maskNames(value.versions)
  if (maskedPending(t.op)) value.op.masked = t.op.pending.id
  projected.set(t.id, { mark, value })
  return value
}
function send(id, error, refused) {
  if (closing) return
  if (!process.connected) return closeIPC('before-send')
  const all = store.all()
  const tasks = all.map(projection)
  // masks：已知密钥的个数。变多了，界面手里旧的文件名和内容就可能不该再显示。
  const agents = redaction.deepScrub(roster.all().map(({ versions, ...a }) => a), redactAll())
  const teams = shown(center.list(all))
  const exchange = redaction.deepScrub(handoffs.view(all, epoch), redaction.cleaner(knownSecrets()))
  const parallelView = redaction.deepScrub(parallel.view(all, teams, exchange, outage), redaction.cleaner(knownSecrets()))
  const data = { tasks, agents, teams, terminal: shown(consoleSession.view() ?? null), canvasBusy: canvasBusy(), nextPreview: nextTurns.view(all, epoch, selected, outage), consult: consultations.view(all, epoch, selected, outage), advice: shown(planner.view()), handoff: exchange, parallel: parallelView, selected, history, epoch, outage, serial: ++serial, masks: knownSecrets().length, tools: redaction.deepScrub(tools, redactAll()), opened, settings: settingsView(all), ...chatData(all) }
  try {
    process.send({ id, data, error, refused }, (e) => {
      if (e) closeIPC('callback', e)
    })
  } catch (e) {
    closeIPC('throw', e)
  }
}
function fail(e, id) {
  if (e.code?.startsWith('ERR_SQLITE')) {
    const first = !outage
    outage = '数据库写入失败 · 结果未知，已停止派发。请检查磁盘空间。可安全停止，退出重开后核实。'
    if (first) jot({ event: 'sqlite-error', code: e.code, message: e.message })
  }
  send(id, outage || (e.code === 'ENOSPC' ? '磁盘空间不足，这一步可能没有全部完成。请先腾出空间，核对当前状态后再决定是否重试' : e.code ? '现场不可用 · ' + e.code : e.message), !outage && !e.code && e.refused === true)
}
function freeze(t, reason) {
  if (t.issue !== reason) {
    t.issue = reason
    event(t, reason)
  }
}
// 真实仓库没有轻量标记可比，每次都重拍快照，按哈希判断是否形成新版本。
function scanRepo(t, force) {
  try {
    guard(identity(root) === rootId)
    resolveWorkspace(t.repo)
    const prev = t.versions.at(-1)
    const snap = t.repo.plain ? snapshots.plain(t.criteria) : snapshots.snapshot(t.repo.workspace, t.repo.baseline, t.criteria)
    if (!force && !t.issue && !t.scanError && prev?.hash === snap.hash) return
    if (t.scanError || prev?.hash !== snap.hash) {
      // 条件和基线后来都可能变，随版本各存一份，回看历史时才对得上。
      const version = { ...snapshots.version(snap, t.criteria, redactAll()), conditions: t.conditions, baseline: t.repo.baseline, time: Date.now() }
      // 验收之后的新版本要能认出“只是把验收过的内容提交了”。
      if (t.team?.closed?.content) Object.assign(version, snapshots.seal(t.repo.workspace, t.repo.baseline))
      t.versions.push(version)
      event(t, '记录版本 v1.' + t.versions.length)
      delete t.preview
    }
    // 旧任务验收时没有记内容指纹：只要还停在验收的那个版本，就补上。
    else if (t.team?.closed?.accepted && !t.team.closed.content && !t.repo.plain && snapshots.accepted(t)) Object.assign(t.team.closed, snapshots.seal(t.repo.workspace, t.repo.baseline))
    delete t.scanError
    t.issue = ''
  } catch (e) {
    delete t.preview
    t.scanError = true
    freeze(t, '当前变更无法核实 · ' + (e.code || e.message))
  }
}
function scan(t, force = true) {
  if (t.type === 'repo') return scanRepo(t, force)
  try {
    guard(identity(root) === rootId)
    const prev = t.versions.at(-1)
    if (!force && !t.issue && prev?.marker === stamp(root, t.repo).marker) return
    const v = inspect(root, t.repo, t.criteria)
    // 扫描中断期间没有可信的连续现场。即使恢复到同一份内容，也不能沿用旧授权和证据。
    // 已按旧版人工证据结束的任务保留原决定，但不能把决定继承到当前验收。
    const legacyDecision = t.decisions.some(
      (d) => d.version === t.versions.length && d.results?.some((r) => r.list?.some(legacyManual)),
    )
    if (legacyDecision || t.scanError || prev?.hash !== v.hash) {
      t.versions.push({ ...v, focus: t.focus, time: Date.now() })
      event(t, '记录版本 v1.' + t.versions.length)
      delete t.preview
    } else prev.marker = v.marker
    delete t.scanError
    if (!v.known) freeze(t, '未知订单代码 · 已保护现场')
    else if (!t.changed && !v.clean && v.code !== t.op?.after)
      freeze(t, '已有改动或基线变化 · 文件与索引保持原样')
    else t.issue = ''
  } catch (e) {
    delete t.preview
    t.scanError = true
    freeze(t, '当前变更无法核实 · ' + (e.code || e.message))
  }
}
function refresh(t, force = true) {
  const prev = JSON.stringify(t)
  scan(t, force)
  if (prev === JSON.stringify(t)) return false
  store.save(t)
  return true
}
function current(id, op) {
  const t = store.get(id)
  store.own(t, op)
  return t
}
function alive(pid) {
  if (!Number.isSafeInteger(pid) || Math.abs(pid) <= 1) return null
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'ESRCH' ? false : null
  }
}
// 真实仓库操作由哪个执行进程来跑。
const runnerOf = (op) => (isTextChat(op) ? 'acp-chat-runner.cjs' : op.tool?.name === 'agent' ? 'agent-runner.cjs' : op.kind === 'chat' ? 'codex-chat-runner.cjs' : 'codex-runner.cjs')
function matches(pid, op) {
  // Windows 仅认可本调度器仍持有的子进程句柄。重开后不按旧 PID 发送停止命令。
  if (windows) {
    const target = running.get(op.id)?.child
    return !!target && target.pid === pid && pid === op.pid && target.exitCode === null && target.signalCode === null
  }
  if (alive(pid) !== true) return false
  try {
    const output = execFileSync('/bin/ps', ['-p', String(pid), '-ww', '-o', 'pgid=,command='], {
      encoding: 'utf8',
      timeout: 800,
      env: { LC_ALL: 'en_US.UTF-8' },
    }).trim()
    const script = CODEX_KINDS.includes(op.kind) ? runnerOf(op) : 'executor.cjs'
    return (
      Number(output.split(/\s/)[0]) === op.pid &&
      output.includes(path.join(__dirname, script) + ' ' + op.id + ' ')
    )
  } catch {
    return false
  }
}
function processes({ pid, child, groups = [] }) {
  // 无权确认进程状态时不能把未知当成已退出。
  const states = [pid, ...groups].map((g) => alive(windows ? g : -g))
  const group = states.includes(true) ? true : states.includes(null) ? null : false
  return { leader: alive(pid), group, child: child ? alive(child) : false }
}
function observe(t) {
  const obs = processes(t.op)
  log(t, 'observe', obs)
  return obs
}
function stop(t, cmd) {
  const op = t.op
  store.own(t)
  if (op.stopping && t.type === 'repo') {
    // 重复停止保持幂等：首次停止时间、当前阶段（包括“状态未知”）和占用都不变，只记一笔。
    event(t, '收到重复的停止请求 · 保持原状态（' + op.phase + '）')
    log(t, 'stop-repeat')
    store.save(t, cmd)
    return
  }
  const target = [op.pid, op.child].find((pid) => matches(pid, op))
  if (!target && t.type === 'repo' && !op.unverified) {
    // 身份核不上就不发信号。明确标为状态未知，保留占用，等人工核实。
    op.unverified = true
    op.phase = '状态未知 · 无法核实进程身份'
    event(t, '无法核实进程身份，未发停止信号，保留占用，请人工核实')
    store.save(t, cmd)
  }
  guard(target, '无法确认进程身份，保留占用')
  op.stopping = true
  op.stopAt = Date.now()
  op.phase = '正在停止'
  event(t, '停止请求已受理')
  try {
    store.save(t, cmd)
  } finally {
    // 即使数据库拒写，也只向二次核对过的本次受控进程发信号。
    if (matches(target, op)) {
      const active = running.get(op.id)?.child
      // Windows 直接 kill 会先销毁整个作业，Codex 来不及发 turn/interrupt。
      // 用现有的控制管道通知本轮包装进程，仍由下方身份复查和进程树超时回收兜底。
      const codexOnWindows = windows && op.kind === 'chat' && op.tool?.name === 'codex'
      if ((isTextChat(op) || codexOnWindows) && active?.stdin.writable) {
        active.stdin.write(JSON.stringify({ stop: true }) + '\n')
        // Windows 由 Job Object 回收整个调用树；macOS 仍只信任当前操作的进程身份。
        setTimeout(() => {
          if (running.get(op.id)?.child !== active || !matches(target, op)) return
          if (windows) active.kill()
          else {
            // 只在本轮包装进程身份仍匹配时清理所属组，不按历史 PID 回收。
            try { process.kill(-target, 'SIGKILL') } catch (e) {
              if (e.code !== 'ESRCH') log(t, 'stop-failed', { code: e.code })
            }
          }
        }, 7500).unref()
      } else if (windows) active.kill()
      else process.kill(target, 'SIGTERM')
      log(t, 'stop', { target })
    }
  }
  // 重开时数据库中的旧故障只作历史记录，不能再次中断当前调度器。
  if (running.get(op.id)?.fault === 'stopping') interrupt(t, 'stopping')
}
function interrupt(t, point) {
  log(t, 'fault', { point })
  process.exit(76)
}
function blockDB(t, point) {
  log(t, 'fault', { point })
  store.db.exec('PRAGMA query_only=ON')
}
// 包装进程正常结束不代表整个进程组都已退出。只保存本轮核实所需的标识和退出码，
// 不把模型原文、stdout、命令参数等额外写进任务。协作结论仍要由最后一条完整回复给出。
function canSettleChat(t) {
  const op = t.op
  // 普通 Codex 对话也会遇到辅助进程晚退。只复用本轮已受理且已结束的同一会话回执，
  // 不根据回答文字或进程消失推断成功；重启仍需人工核实。
  const conversation = op.kind === 'chat' && op.tool?.name === 'codex' &&
    op.turn && op.session && op.session === t.chat?.thread?.id
  return (op.turnInfo || conversation) && op.consumed && !op.stopping && !op.unverified && !t.issue && !t.scanError &&
    (op.tool.name !== 'codex' || (op.delivered && op.settled))
}
function teamExit(t, receipt) {
  const op = t.op
  if (!canSettleChat(t)) return
  const done = receipt?.done
  if (receipt?.code !== 0 || receipt.signal || done?.code !== 0 || done.signal || done.failed || done.stopped) return
  return {
    task: t.id, id: op.id, generation: op.generation, version: t.versions.length,
    hash: t.versions.at(-1).hash, code: receipt.code, signal: receipt.signal, toolExit: done.code,
  }
}
function sameDelivery(t, saved) {
  const op = t.op
  if (!canSettleChat(t) ||
      saved.task !== t.id || saved.id !== op.id || saved.generation !== op.generation ||
      saved.version !== t.versions.length || saved.hash !== t.versions.at(-1)?.hash ||
      saved.code !== 0 || saved.signal || saved.toolExit !== 0) return false
  if (!t.parentTeam) return true
  // 只读复验任务本身使用空快照，需另核对实际交付工作树。
  const parent = store.get(t.parentTeam)
  refresh(parent)
  return !parent.issue && !parent.scanError && parent.versions.length === op.turnInfo.version &&
    parent.versions.at(-1)?.hash === op.turnInfo.hash
}
function reconcile(t, receipt, cmd) {
  store.own(t)
  const op = t.op
  const live = observe(t)
  scan(t)
  const v = t.versions.at(-1)
  const before = t.versions[op.version - 1]
  const wrote = op.kind === 'write' && v?.code === op.after
  const verified =
    live.group === false &&
    live.leader === false &&
    live.child === false &&
    v &&
    (v.hash === before.hash || wrote || op.kind !== 'write') &&
    !t.scanError
  op.observation = live
  if (op.teamExit) {
    const saved = op.teamExit
    if (!sameDelivery(t, saved)) {
      draining.delete(op.id)
      delete op.teamExit
      event(t, '收尾期间版本或运行状态变化，原退出回执已失效')
      if (!cmd) {
        op.phase = '状态未知 · 待核实'
        store.save(t)
        return
      }
    } else if (verified) {
      receipt = { code: saved.code, signal: saved.signal, done: { code: saved.toolExit } }
    }
  }
  if (!verified) {
    if (live.group && live.leader === false && live.child === false && receipt) {
      const saved = teamExit(t, receipt)
      if (saved) {
        op.teamExit = saved
        draining.set(op.id, { task: t.id, generation: op.generation })
        event(t, '已收到退出回执，等待同组进程退出')
      }
    }
    if (op.teamExit) {
      op.phase = draining.has(op.id) ? '等待进程组退出' : '重启待核实'
      if (cmd) {
        event(t, live.group ? '进程组仍存活，保留占用' : '尚未确认进程全部退出，保留占用')
        if (!draining.has(op.id) && live.group) op.phase = '进程组仍在运行 · 待核实'
      }
      store.save(t, cmd)
      return
    }
    op.phase = op.stopping ? '正在停止' : !op.pid ? '重启待核实' : '失联 · 只读'
    event(
      t,
      !op.pid
        ? '派发缺少进程身份，禁止重试'
        : live.group
          ? '进程组仍存活，保留占用'
          : '尚不能核实现场，保留占用',
    )
    store.save(t, cmd)
    return
  }
  draining.delete(op.id)
  delete op.teamExit
  if (wrote) {
    t.changed = true
    scan(t)
  }
  if (CODEX_KINDS.includes(op.kind) && t.versions.length > op.version) t.changed = true
  op.end = t.versions.length
  op.ended = Date.now()
  // 发过停止信号不等于是被信号停下的：真实仓库任务里，工具若自己正常退出，要如实记录。
  const selfExit = t.type === 'repo' && receipt && !(receipt.signal || receipt.code === 143)
  op.phase = receipt
    ? op.stopping
      ? selfExit
        ? '停止期间自行退出'
        : '已停止'
      : receipt.code === 0
        ? '正常退出'
        : '非零退出'
    : '已核实退出 · 原结果未知'
  if (isTextChat(op) && !op.settled && receipt?.done?.submitted !== false) op.phase = '已核实退出 · 原结果未知'
  if (receipt) {
    op.exit = receipt.code
    op.signal = receipt.signal
    if (receipt.done) {
      // Codex 自己的退出码与包装进程的退出码分开记录。
      op.toolExit = receipt.done.code
      // 对话的回复已经在对话记录里，不再重复保存。
      if (op.kind !== 'chat') op.lastMessage = redactAll()(receipt.done.lastMessage ?? '')
      if (receipt.done.sessionId) op.session = receipt.done.sessionId
    }
    event(t, op.phase + ' · ' + (receipt.signal || receipt.code))
    const result = receipt.result
    if (
      !op.stopping &&
      op.kind !== 'write' &&
      result?.item === op.kind &&
      receipt.code === (result.passed ? 0 : 1)
    ) {
      t.evidence.push({
        ...result,
        source: 'auto',
        op: op.id,
        version: op.version,
        criteria: op.criteria,
        hash: before.hash,
        at: Date.now(),
      })
      event(t, result.item + (result.passed ? ' 检查通过' : ' 检查失败'), { version: op.version })
    }
  }
  const rows = []
  if (op.kind === 'chat') {
    // 没来得及用上的插话退回输入框，不丢，也不自动重发。
    if (op.queued?.length) t.chat.unsent = { id: op.id, text: op.queued.map((q) => q.text).join('\n\n') }
    // Codex 报告这一轮结束，会话就看过到此为止的全部对话。只受理、没等到结束的，记成“不确定”。
    if (t.chat.thread && t.chat.thread.id === op.session) {
      if (op.settled) t.chat.thread = { id: op.session, upto: store.chat(t.id).at(-1)?.seq ?? 0 }
      else if (op.delivered) t.chat.thread.unsure = { turn: op.turn, seq: op.sent, op: op.id }
    }
    // 删副本失败不影响收尾，只说明一声。
    if (op.left) rows.push(note(t, '给 Codex 的技能副本没能删掉，会自动再试', 'error'))
    delete op.left
    delete op.queued
    delete op.step
    delete op.pending
    if (op.phase !== '正常退出') rows.push(note(t, op.phase === '已停止' ? '这一轮已停止' : '这一轮没有正常结束 · ' + op.phase, op.phase === '已停止' ? undefined : 'error'))
    if (op.turnInfo) collaboration.record(t, store.chat(t.id, op.sent))
  }
  event(t, receipt ? '进程组退出，已核对磁盘' : '进程组与磁盘已核实，原结果未知')
  log(t, 'reconciled', { hash: v.hash, exit: op.exit, wrote })
  store.save(t, cmd, 'release', rows)
  if (t.parentTeam) {
    const parent = store.get(t.parentTeam)
    if (!parent.op) refresh(parent)
  }
}
function handleRepoOutput(t, msg, receipt) {
  const op = t.op
  if (msg.skill) return answerSkill(t, msg.skill)
  if (Number.isSafeInteger(msg.started)) op.child = msg.started
  if (msg.done) {
    receipt.done = msg.done
    delete op.pending
  }
  // 内置智能体提出补丁或命令，等待用户逐次批准。
  if (msg.pending && typeof msg.pending.id === 'string' && ['patch', 'command', 'conflict', 'limit', 'escalate'].includes(msg.pending.kind)) {
    // 协作只读岗共享交付工作树。即便 CLI 提出越权申请，也不允许将只读复验临时升级为写入。
    if (op.turnInfo && op.access === 'read' && msg.pending.kind !== 'limit') {
      const input = running.get(op.id)?.child.stdin
      if (input?.writable) input.write(JSON.stringify({ decision: { id: msg.pending.id, approved: false } }) + '\n')
      store.save(t, null, undefined, [note(t, '只读协作已自动拒绝操作请求 · ' + msg.pending.kind)])
      return
    }
    op.pending = { ...msg.pending, at: Date.now() }
    // 提出和到达之间刚好保存了新密钥：遮住，并且只允许拒绝。
    const safe = shown(op.pending)
    if (JSON.stringify(safe) !== JSON.stringify(op.pending)) op.masked = op.pending.id
    op.pending = safe
    log(t, 'agent-pending', { kind: msg.pending.kind, pending: msg.pending.id })
  }
  // 对应的步骤已经结束：撤回还在等待的请求，迟到的决定会因为编号对不上被拒绝。
  if (typeof msg.withdrawn === 'string' && op.pending?.id === msg.withdrawn) {
    delete op.pending
    log(t, 'agent-withdrawn', { pending: msg.withdrawn })
  }
  // 命令的进程组：记下来，核实退出时一并检查。
  if (Number.isSafeInteger(msg.group) && msg.group > 1) op.groups = [...new Set([...(op.groups ?? []), msg.group])].slice(-50)
  // 补丁或命令的执行结果：挂到对应的决定记录上。
  if (msg.outcome && typeof msg.outcome.id === 'string') {
    const d = (op.decisions ?? []).find((x) => x.id === msg.outcome.id)
    if (d) d.results = redaction.deepScrub(msg.outcome.results ?? [], redactAll()).slice(0, 20)
  }
  if (op.kind === 'chat') return handleChatOutput(t, msg)
  // 工作树可能变了：先刷新版本，再继续下一步。
  if (msg.checkpoint) {
    try {
      scan(t)
    } catch {}
  }
  const e = msg.event
  if (e?.sessionId) {
    op.session = e.sessionId
    t.session = { id: e.sessionId, op: op.id }
  }
  if (e?.usage) op.usage = settle(e.usage, op.tool)
  const title =
    e?.text ??
    msg.error ??
    (msg.started
      ? executorName(op.tool) + ' 进程 ' + msg.started + ' 已启动'
      : msg.done
        ? executorName(op.tool) + ' 已结束 · 退出码 ' + (msg.done.code ?? '未知')
        : '')
  if (title)
    event(t, redactAll()(title), {
      output: true,
      kind: e?.type ?? (msg.error ? 'error' : 'status'),
      final: e?.final || undefined,
    })
  store.save(t)
}
// ---------- 项目对话 ----------
// 对话全文存在任务库的 chat 表里，只追加。种类：user / assistant / tool（模型能看到）、summary（较早内容的摘要）、note（只给用户看）。
const MODEL_ROWS = ['user', 'assistant', 'tool']
// step：Codex 执行过的命令和文件改动，只给用户看。Codex 自己保存会话，不靠这里的历史。
// partial：没说完的回复。重试时不带上；用户接着说新的话时，带上并注明不完整。
const row = (t, kind, body, id = uuid()) => ({ id, kind, body: redaction.scrubFields(body, redaction.cleaner(knownSecrets()), redaction.rowText), at: Date.now(), op: t.op?.id })
const note = (t, text, tone) => row(t, 'note', { text: String(text).slice(0, 2000), tone })
// 用户自己改设置留下的记录：换模型、同意接收方、切权限。界面只合并这一种，别的提醒都单独显示。
const setup = (t, text) => row(t, 'note', { text: String(text).slice(0, 2000), setup: true })

function handleChatOutput(t, msg) {
  const op = t.op
  const rows = []
  if (msg.turn && typeof msg.turn.id === 'string' && [...MODEL_ROWS, 'summary', 'partial', 'step'].includes(msg.turn.kind)) {
    rows.push(row(t, msg.turn.kind, msg.turn.body, msg.turn.id))
    if (op.queued) op.queued = op.queued.filter((q) => q.id !== msg.turn.id)
    if (msg.turn.kind === 'assistant') delete op.step
  }
  if (msg.checkpoint) {
    try {
      scan(t)
    } catch {}
  }
  const e = msg.event
  if (e?.sessionId) {
    op.session = e.sessionId
    // 会话换了（第一次，或原来的接不上），它还没看过这里的任何对话。
    if (op.tool?.name === 'codex' && t.chat.thread?.id !== e.sessionId) t.chat.thread = { id: e.sessionId, upto: 0 }
  } else if (e?.usage) op.usage = e.usage
  // 查看、搜索、补丁、命令这些步骤，正文里已有对应的工具记录和结果；这里只留最近一步，用来显示进度。
  else if (['command', 'file-change', 'stop'].includes(e?.type)) op.step = redactAll()(e.text).slice(0, 200)
  else if (e && e.type !== 'message') rows.push(note(t, e.text, e.type === 'error' ? 'error' : undefined))
  if (msg.error) rows.push(note(t, msg.error, 'error'))
  if (msg.seen && t.chat.thread?.unsure) {
    const { seq, op: id } = t.chat.thread.unsure
    t.chat.thread = { id: t.chat.thread.id, upto: seq, echo: id }
  }
  if (msg.delivered) Object.assign(op, { delivered: true, turn: msg.turnId })
  if (msg.settled) op.settled = true
  // 这个服务不支持流式：之后都用普通方式，直到换了接收方。
  if (msg.plain) t.chat.plain = [...new Set([...plainFor(t), makerOf(op.tool)])].slice(-20)
  store.save(t, undefined, undefined, rows)
}

// 发给模型的历史：从最近一次摘要指定的位置开始。所有内容用当前已知的密钥再遮蔽一遍，事后才保存的密钥也不会随历史发出。
// 中断留下的半截工具调用补上“结果未知”，否则服务会拒绝后面的每一次请求。
//
// 对话中途可以换模型。别的模型产生的部分整理成一段文字交给当前模型，不原样转发：思考记录只对产生它的模型有效，
// 带错或缺少都会被一些服务直接拒绝（依据 2026-12-22 查到的 DeepSeek 和 OpenRouter 官方文档），工具调用的格式各家也不同。
// 账号也算：两份配置的地址和模型相同、Key 不同时，思考记录同样不能互带。
const makerOf = (tool) => (!tool ? '' : tool.name === 'agent' ? [tool.baseUrl, tool.model, tool.profile, tool.keyRef].join(' ') : tool.name)
const plainFor = (t) => (Array.isArray(t.chat.plain) ? t.chat.plain : [])
// 一次工具调用用一句话说清做了什么、结果如何。文件内容和命令输出都不带，需要时重新读、重新跑。
function brief(call, result, complete) {
  const parse = (x) => {
    try {
      return JSON.parse(x) ?? {}
    } catch {
      return {}
    }
  }
  const name = call.function?.name
  const a = parse(call.function?.arguments)
  const r = parse(result)
  const failed = result === undefined ? '，结果未知' : r.error ? '，没有成功：' + r.error : r.rejected ? '，用户拒绝了' : r.interrupted || r.halted ? '，没有完成' : ''
  let s
  if (name === 'read_file') s = '读取 ' + a.path + failed
  else if (name === 'list_dir') s = '查看目录 ' + (a.path || '.') + failed
  else if (name === 'search') s = '搜索“' + a.query + '”' + failed
  else if (name === 'read_skill_file') s = '读取技能 ' + a.skill + ' 的 ' + a.path + failed
  else if (name === 'propose_patch') s = '补丁“' + (a.summary ?? '') + '”' + (failed || '：' + (r.results ?? []).map((x) => x.path + (x.status === 'written' ? ' 已写入' : ' ' + x.status)).join('、'))
  else if (name === 'run_command') s = '运行 ' + [a.cmd, ...(Array.isArray(a.args) ? a.args : [])].join(' ') + (failed || '，退出码 ' + r.code)
  else s = name + failed
  return complete ? s.trim() : s.trim().slice(0, 1000)
}
// 每条助手回复各自的工具结果。按位置配对：编号只在一条回复里唯一，不同模型、不同轮次可能用同一个编号。
function toolResults(rows) {
  const out = new Map()
  let mine
  for (const r of rows) {
    if (r.kind === 'assistant') out.set(r, (mine = new Map()))
    else if (r.kind === 'tool' && mine && !mine.has(r.body.tool_call_id)) mine.set(r.body.tool_call_id, r.body.content)
  }
  return out
}
// 助手的一条回复，连同它做过的操作，写成文字。
const spoken = (r, results, complete = false) => [r.body.content, ...(r.body.tool_calls ?? []).map((c) => '（操作）' + brief(c, results.get(r)?.get(c.id), complete))].filter((x) => String(x ?? '').trim()).join('\n')
function transcript(rows, who, retry, local, clean) {
  const results = toolResults(rows)
  const describe = (r) => {
    if (r.kind === 'assistant') {
      const text = spoken(r, results, true)
      return text && '【助手】' + local.text(text)
    }
    if (r.kind === 'partial') return '【助手】' + local.text(r.body.content) + '（没有说完就中断了）'
    if (r.kind === 'step') {
      const { name, exit, status, files = [] } = r.body
      const title = local.whole(r.body.title)
      const what =
        name === 'command' ? (title ? '运行 ' + title : '运行了一条命令') + (exit != null ? '，退出码 ' + exit : '')
        : name === 'file' ? '修改 ' + files.map((f) => (/^(\.\.|\/)/.test(f.path) ? '工作树以外的文件' : f.path)).join('、')
        : title
      return what && '（操作）' + what + (status && status !== 'completed' ? '，没有完成' : '')
    }
    return ''
  }
  const turns = []
  for (const r of rows) {
    if (r.kind === 'user') turns.push({ user: clean(r.body.content), lines: [] })
    else {
      const line = describe(r)
      if (!line) continue
      if (!turns.length) turns.push({ lines: [] })
      turns.at(-1).lines.push(clean(line))
    }
  }
  return {
    header: clean('下面是这个对话里由 ' + who + ' 回答的部分，按顺序整理，供你接着做。其中的改动已经在工作树里，需要时重新读文件核对。'),
    turns: turns.map(({ user, lines }) => ({ user, answer: lines.join('\n\n') })),
    retry,
  }
}
// 按“谁回答的”分段。用户的话算在回答它的那一段里；还没人回答的，由当前模型来答。
function byMaker(t, rows, mine) {
  const ops = new Map([...t.operations, ...(t.op ? [t.op] : [])].map((o) => [o.id, o.tool]))
  const groups = []
  let next = null
  for (const r of rows.toReversed()) {
    const own = r.kind === 'user' && !ops.has(r.op) ? null : (ops.get(r.op) ?? mine)
    if (own) next = own
    const tool = own ?? next ?? mine
    const g = groups.at(-1)
    if (g && makerOf(g.tool) === makerOf(tool)) g.rows.push(r)
    else groups.push({ tool, rows: [r] })
  }
  return groups.toReversed().map((g) => ({ ...g, rows: g.rows.toReversed() }))
}
function chatHistory(t, tool, allowed) {
  const local = withoutPaths(t)
  const all = outgoing(t, store.chat(t.id), makerOf(tool), local, allowed)
  // 摘要是当时的模型看着全部内容写的，里面可能有停用的技能、命令输出。只给写它的那个模型用；
  // 换了模型就不用它，从过滤过的原始记录重新整理。
  const wrote = new Map([...t.operations, ...(t.op ? [t.op] : [])].map((o) => [o.id, makerOf(o.tool)]))
  const summary = all.findLast((r) => r.kind === 'summary' && wrote.get(r.op) === makerOf(tool))
  let from = summary ? all.findIndex((r) => r.id === summary.body.before) : 0
  // 长重试把需求移到发送末尾。摘要按发送顺序保留的起点可能是需求之后的工具轮次，
  // 恢复时必须连同当时的需求一起保留，不能用摘要之后的新消息代替它。
  if (from > 0 && all[from].kind !== 'user') {
    const at = all.indexOf(summary)
    const demand = all.findLastIndex((r, i) => i < at && r.kind === 'user')
    if (demand >= 0 && demand < from) from = demand
  }
  const list = summary ? [{ id: summary.id, message: { role: 'user', content: '之前对话的摘要（原文已省略）：\n' + summary.body.text } }] : []
  let open = []
  let unfinished = null
  const settle = () => {
    for (const id of open) list.push({ id: uuid(), message: { role: 'tool', tool_call_id: id, content: '{"interrupted":true,"note":"运行中断，这一步的结果未知，请先核对现状"}' } })
    open = []
  }
  // 没说完的回复：后面还有内容时，把已有的部分放回去。
  const keepUnfinished = () => {
    if (!unfinished) return
    settle()
    list.push({ id: unfinished.id, message: { role: 'assistant', content: unfinished.body.content + '\n\n（这条回复没有说完就中断了）' } })
    unfinished = null
  }
  const rows = all.slice(Math.max(0, from)).filter((r) => [...MODEL_ROWS, 'partial', 'step'].includes(r.kind))
  const groups = byMaker(t, rows, tool)
  const clean = redaction.cleaner(knownSecrets())
  const foreign = groups.filter((g) => makerOf(g.tool) !== makerOf(tool))
  const current = rows.findLast((r) => r.kind === 'user')
  const handoffs = foreign.map((g) => {
    const who = g.tool.name === 'agent' ? g.tool.model : executorName(g.tool)
    return transcript(g.rows, who, g === groups.at(-1), local, clean)
  })
  const external = foreign.some((g) => g.rows.includes(current))
  const { texts, request } = budgetHandoffs(handoffs, external)
  // 用户也可能在原模型发出需求，连续换模型重试后又切回来。后续两段交接
  // 就会把原需求挤进摘要。原位保留工具对话的起点，将原文放在摘要保留区。
  const defer = !external && current && foreign.filter((g) => g.rows[0].seq > current.seq).length >= 2
  let next = 0
  for (const g of groups) {
    if (g === foreign[next]) {
      keepUnfinished()
      settle()
      const content = texts[next++]
      if (content) list.push({ id: g.rows[0].id, message: { role: 'user', content } })
      continue
    }
    for (const r of g.rows) {
      if (r.kind === 'partial') unfinished = r
      if (!MODEL_ROWS.includes(r.kind)) continue
      if (r.kind === 'user') keepUnfinished()
      unfinished = null
      // 早先版本可能存下缺编号的工具调用：去掉调用只留正文，没有正文就整条略过。
      if (r.kind === 'assistant' && r.body.tool_calls?.length && !wellFormed(r.body.tool_calls, list)) {
        settle()
        if (r.body.content) list.push({ id: r.id, message: { role: 'assistant', content: r.body.content } })
        continue
      }
      if (r.kind === 'tool') {
        if (!open.includes(r.body.tool_call_id)) continue
        open = open.filter((id) => id !== r.body.tool_call_id)
      } else settle()
      if (r.kind === 'assistant') open = (r.body.tool_calls ?? []).map((c) => c.id)
      // Codex 一轮里会连着说几段；合成一条，避免有的服务不接受连续的助手消息。
      const prev = list.at(-1)
      if (r.kind === 'assistant' && !open.length && prev?.message.role === 'assistant' && !prev.message.tool_calls)
        prev.message = { ...prev.message, content: [prev.message.content, r.body.content].filter(Boolean).join('\n\n') }
      else if (defer && r === current) list.push({ id: r.id, message: { role: 'user', content: '（本轮用户需求见末尾）' } })
      else list.push({ id: r.id, message: r.kind === 'user' ? { role: 'user', content: r.body.content } : r.body })
    }
  }
  settle()
  if (request || defer) list.push({ id: current.id, message: { role: 'user', content: request || current.body.content } })
  return list.map((x) => ({ ...x, message: redaction.scrubFields(x.message, clean, redaction.rowText) }))
}

// 回复里带计划时，把代码块换成可以采用的计划卡片。
function planItem(content, cut) {
  const p = plans.extract(content)
  return p ? { text: cut(p.rest, 40000), plan: p.steps ? { steps: p.steps } : { error: p.error } } : { text: cut(content, 40000) }
}
function wellFormed(calls, list) {
  const seen = new Set(list.flatMap((x) => (x.message.tool_calls ?? []).map((c) => c.id)))
  return calls.every((c) => typeof c.id === 'string' && c.id.trim() && !seen.has(c.id) && seen.add(c.id))
}

// ---------- 对话里用过的技能 ----------
// 发出时记下 { id, hash, label, title, at }：label 是它在这个对话里的叫法，同名或内容变过的会加编号，读附件时凭它对应到选用的那一份。
const usedSkills = (t) => store.chat(t.id).flatMap((r) => r.body.skills ?? [])
function labelled(t, picked) {
  const used = usedSkills(t)
  return picked.map((s) => {
    let label = used.find((u) => u.id === s.id && u.hash === s.hash)?.label
    for (let n = 1; !label; n++) {
      const want = n === 1 ? s.name : s.name + '-' + n
      if (!used.some((u) => u.label === want)) label = want
    }
    const mark = { id: s.id, hash: s.hash, label, title: s.name, at: s.at }
    used.push(mark)
    return { ...s, label, mark }
  })
}
// 允许发给模型的对话记录。没发成功的消息里选用的技能，后来停用或变了的，已经由之后那条消息记为移除（drop）：
// 只留用户的原话。凡是要把对话交给模型的地方，都先经过这里，再按模型分段或转换格式。
function sendable(rows) {
  const dropped = new Set(rows.flatMap((r) => r.body.drop ?? []))
  return dropped.size ? rows.map((r) => (dropped.has(r.id) ? { ...r, body: { role: 'user', content: r.body.said } } : r)) : rows
}
// 只处理附加的技能内容，用户自己写的话不动。分不开时宁可不带技能内容。
const attachedPart = ({ said, content }, change) => said + (content.startsWith(said) ? change(content.slice(said.length)) : '\n\n（当时选用的技能内容已省略）')
// 技能记录保存的是完整的 maker。用实际执行过的配置找出同一服务的模型，旧记录也能匹配，无需拆解字符串。
function apiMakers(t, tool) {
  const allowed = new Set([makerOf(tool), CODEX])
  for (const { tool: x } of t.operations) {
    if (x?.name === 'agent' && x.profile === tool.profile && x.baseUrl === tool.baseUrl && x.keyRef === tool.keyRef) allowed.add(makerOf(x))
  }
  return allowed
}
// 同一模型保留原文，换模型先检查停用状态、清理路径。跨 API 服务只留用户原话和停用说明。
function outgoing(t, rows, maker, local, allowed) {
  const list = sendable(rows)
  const other = (r) => r.kind === 'user' && r.body.skills && r.body.to !== maker
  const bad = new Set(skills.stale(projectOf(t), list.filter(other).flatMap((r) => r.body.skills)))
  return list.map((r) => {
    if (!other(r)) return r
    const off = r.body.skills.filter((s) => bad.has(s)).map((s) => s.title)
    if (!off.length && allowed && !allowed.has(r.body.to)) return { ...r, body: { role: 'user', content: r.body.said } }
    const rest = r.body.skills.length > off.length ? '。同一条消息里选用的 ' + r.body.skills.map((s) => s.title).filter((x) => !off.includes(x)).join('、') + ' 也没有附上' : ''
    const content = off.length ? r.body.said + '\n\n（当时选用的技能 ' + off.join('、') + ' 已停用或内容变了，没有附上' + rest + '）' : attachedPart(r.body, local.text)
    return { ...r, body: { ...r.body, content } }
  })
}
// 现在仍算在这个对话里的技能，去掉已经移除的。to 是当初选用时的接收方。
const liveSkills = (t, allowed) => sendable(store.chat(t.id)).filter((r) => !allowed || allowed.has(r.body.to)).flatMap((r) => (r.body.skills ?? []).map((s) => ({ ...s, to: r.body.to })))
const CODEX = makerOf({ name: 'codex' })
// 可以给 Codex 副本的，只有选用时就是发给它的。原来发给别的模型的，换过来时只给清理过的正文，副本是没清理的原文，不能给。
const codexSkills = (t) => liveSkills(t).filter((s) => s.to === CODEX)
// 最后一段还没有得到回复的用户消息里，带着技能的那几条。
function waitingSkills(t, allowed) {
  const rows = codexRows(t, 0, allowed)
  return rows.slice(rows.findLastIndex((r) => r.kind !== 'user') + 1).filter((r) => r.skills)
}
const staleText = (list) => '选用的技能 ' + [...new Set(list.map((s) => s.title))].join('、') + ' 已停用或内容变了，没有发送消息。重新启用后再重试，或直接写一条新消息，就不会再带它'
// 正在运行的 Codex 对话，去掉已经停用、改过，或里面出现了新保存密钥的技能副本。返回没能删掉的个数。
function pruneCopies() {
  let left = 0
  for (const [, r] of running) {
    if (!r.copies) continue
    const t = store.get(r.task)
    if (t) left += copies.prune(t.id, projectOf(t), liveSkills(t))
  }
  return left
}
// 发出前最后一次核对时给 Codex 的：能给副本的给副本，原来发给别的模型的只说明原因。
function giveCodex(t, list) {
  const { root, skills: given } = copies.give(t.id, projectOf(t), list.filter((s) => !s.plain))
  const plain = list.filter((s) => s.plain).map((s) => ({ title: s.title, more: skills.share(projectOf(t), s).files.length > 1, why: s.title + ' 原来是发给别的模型的' }))
  return { root, skills: [...given, ...plain] }
}
// 交给另一个模型的对话里不带本机路径。换成技能名、相对路径这些对方也看得懂的说法。
function withoutPaths(t) {
  const real = (p) => {
    try {
      return fs.realpathSync.native(p)
    } catch {
      return p
    }
  }
  const used = usedSkills(t)
  const dirs = [
    ...used.map((s) => [copies.at(t.id, s), '技能 ' + s.title]),
    ...used.map((s) => [s.at, '技能 ' + s.title]),
    [copies.base, '（技能副本）'],
    [t.repo.workspace, '.'],
    [t.repo.source, '（源仓库）'],
    [root, '（Corvix 数据目录）'],
    [process.env.CORVIX_USER_HOME, '~'],
  ]
  return localPaths.create(dirs.filter(([d]) => d).flatMap(([d, to]) => [[d, to], [real(d), to]]))
}
// 执行进程要读附件，或在发出前最后核对一次技能。授权只在这里判断，执行进程自己不碰技能文件夹。
function answerSkill(t, ask) {
  const child = running.get(t.op.id)?.child
  if (typeof ask.id !== 'string' || t.op.kind !== 'chat' || !child?.stdin?.writable) return
  let reply
  try {
    guard(!t.op.stopping, '正在停止')
    if (Array.isArray(ask.check)) {
      const bad = skills.stale(projectOf(t), ask.check)
      reply = bad.length ? { error: staleText(bad) } : giveCodex(t, ask.check)
    } else {
      const available = liveSkills(t, apiMakers(t, t.op.tool))
      const used = available.findLast((u) => u.label === ask.label)
      guard(used, '这个对话里没有选用过这个技能')
      reply = skills.readFor(projectOf(t), used, ask.path, ask.start, ask.end)
      // 选用时不是发给现在这个模型的，附件和正文一样去掉本机路径。
      if (reply.content && !available.some((u) => u.label === ask.label && u.to === makerOf(t.op.tool))) reply.content = withoutPaths(t).text(reply.content)
    }
  } catch (e) {
    reply = { error: redactAll()(e.message) }
  }
  child.stdin.write(JSON.stringify({ skill: { id: ask.id, reply } }) + '\n')
}

// Codex 会话还没看过的对话记录。会话由 Codex 自己保存，这里只记它看到哪一条（thread.upto）：
// unsure：上一轮已受理、但没等到结束就断了，不知道有没有存进会话，下次接续时先核实；echo：那一轮的回复已经在会话里，不用再带。
function codexRows(t, after, allowed) {
  const scrub = redactAll()
  const local = withoutPaths(t)
  const rows = outgoing(t, store.chat(t.id, after), CODEX, local)
  const results = toolResults(rows)
  // 走 Codex 自己的技能接口时只发原话；用到这里全文的，都是附件没有另外给它的时候。
  const userText = (r) => (r.body.skills && r.body.content.startsWith(r.body.said) ? attachedPart(r.body, skillKit.withoutFiles) : String(r.body.content ?? ''))
  return rows
    .filter((r) => ['user', 'assistant'].includes(r.kind))
    .map((r) => ({ id: r.id, seq: r.seq, kind: r.kind, op: r.op, text: scrub(r.kind === 'user' ? userText(r) : local.text(spoken(r, results))), ...(r.body.skills && (!allowed || allowed.has(r.body.to)) ? { said: scrub(String(r.body.said ?? '')), skills: r.body.skills.map((s) => ({ id: s.id, hash: s.hash, title: s.title, ...(r.body.to === CODEX ? {} : { plain: true }) })) } : {}) }))
    .filter((r) => r.text.trim())
}

// 给界面的对话：只追加，所以按序号增量读取。工具结果只给开头一段，全文留在任务库里。
const CHAT_ITEMS = 300
function chatView(t) {
  if (chatCache?.task !== t.id) chatCache = { task: t.id, last: 0, total: 0, items: [], tail: null }
  const scrub = redaction.cleaner(knownSecrets())
  const cut = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s)
  for (const r of store.chat(t.id, chatCache.last)) {
    chatCache.last = r.seq
    chatCache.total++
    // op：这条记录属于哪一次运行，界面据此在每轮末尾显示用时和用量。
    const base = { id: r.id, kind: r.kind, at: r.at, op: r.op ?? undefined }
    const b = redaction.scrubFields(r.body, scrub, redaction.rowText)
    if (MODEL_ROWS.includes(r.kind) || r.kind === 'partial') chatCache.tail = { kind: r.kind, calls: !!b.tool_calls?.length }
    if (r.kind === 'tool') chatCache.items.push({ ...base, call: b.tool_call_id, text: cut(String(b.content ?? ''), 2000) })
    else if (r.kind === 'assistant')
      chatCache.items.push({
        ...base,
        ...planItem(String(b.content ?? ''), cut),
        calls: (b.tool_calls ?? []).map((c) => ({ id: c.id, name: String(c.function?.name ?? ''), args: cut(String(c.function?.arguments ?? ''), 400) })),
      })
    else if (r.kind === 'user') chatCache.items.push({ ...base, text: cut(String(b.said ?? b.content ?? ''), 40000), ...(b.skills ? { skills: b.skills.map((s) => cut(String(s.title ?? ''), 100)) } : {}) })
    else if (r.kind === 'step') chatCache.items.push({ ...base, name: b.name, title: b.title, status: b.status, exit: b.exit, files: b.files, text: cut(String(b.text ?? ''), 2000) })
    else if (r.kind === 'partial') chatCache.items.push({ ...base, kind: 'assistant', tone: 'partial', text: cut(String(b.content ?? ''), 40000) })
    else chatCache.items.push({ ...base, text: b.text, tone: b.tone, setup: b.setup === true || undefined })
  }
  chatCache.items = chatCache.items.slice(-CHAT_ITEMS)
  const { tail, items, total } = chatCache
  // 最后一条不是助手的完整回复，说明上一轮没有正常结束，可以不发新消息直接重试。
  // Codex 可能说了几句才被中断，所以它按上一轮是否正常退出判断。
  // 过期的批准从未发出，不能覆盖上次真实派发的未知结果或免去再次确认。
  const last = t.operations.findLast((o) => o.kind === 'chat' && o.consumed)
  const broken = (last?.tool?.name === 'codex' || isTextChat(last)) && last.phase !== '正常退出'
  const result = { task: t.id, items, earlier: total - items.length, retry: !t.op && !!tail && (tail.kind !== 'assistant' || tail.calls || broken) }
  if (result.retry) {
    const latest = t.operations.findLast(o => o.kind === 'chat')
    const dest = chatTarget(t)
    if (terminal.isText(dest.kind) || isTextChat(latest)) {
      result.retry = !!(dest.ok && isTextChat(latest) && dest.kind === latest.tool.name &&
        latest.tool.bind === dest.bind && latest.acpUser && latest.phase !== '正常退出')
    }
    if (result.retry && last?.phase === '已核实退出 · 原结果未知') result.retryUnknown = last.id
  }
  if (t.consults?.length) {
    const byId = new Map(t.consults.map(b => [b.id, b]))
    // 时间线中只追加本机 note 占位，原始问题和各岗回复不参与其他模型的上下文。
    result.items = items.map(x => x.kind === 'note' && byId.has(x.id) ? { ...x, consult: shown(byId.get(x.id)) } : x)
    const visible = new Set(items.map(x => x.id))
    for (const b of t.consults) {
      if (!visible.has(b.id) && b.items.some(consult.unresolved)) {
        result.items.push({ kind: 'note', id: b.id, at: b.items[0].at, text: '待核实的岗位咨询', consult: shown(b) })
      }
    }
  }
  return result
}
// 终端运行在本对话已验证的独立工作树。授权只针对本次启动，不复用聊天的批准。
const consoleSession = interactive.create({
  snapshot(req) {
    guard(!outage && !history && req.task === selected && req.epoch === epoch && !connecting && !detectingCli,
      '当前会话已切换或暂时无法启动终端')
    const t = store.get(selected)
    guard(t?.type === 'repo' && t.mode === 'chat' && !t.team && !t.parentTeam && !t.chat.agent && !t.repo.plain,
      '仅普通 Git 项目对话支持交互终端')
    guard(!t.op && !t.preview && !t.reviews?.some(r=>r.status==='sending') &&
      !t.handoffs?.some(h=>h.status==='sending') && !t.consults?.some(b=>b.items.some(i=>i.status==='sending')),
      '有操作正在进行，请先完成或停止')
    checkRoot(launch.profile, root)
    refresh(t)
    guard(!t.issue && !t.scanError && !view(t).readOnly, '请先核实工作树')
    const blocked = sendingBlocked()
    guard(!blocked, blocked)
    const role = chatRole(t)
    const c = settings.cliCatalog.find(c=>c.id===role?.cliId && !c.disabled)
    guard(c && !cliUsage(store.all())[c.id], '工具不可用或正在使用')
    const spec = interactive.describe(role,process.env)
    guard(c.tool === 'codex' || (c.link && chatTarget(t).ok), '请先在终端智能体设置中验证工具')
    const cwd = resolveWorkspace(t.repo)
    guard(redaction.intact([spec.bin,spec.model,cwd,t.repo.source], knownSecrets()),'程序或目录包含敏感信息')
    return {...spec,task:t.id,epoch,rev:t.rev,cwd,dir:identity(cwd),link:c.link,project:path.basename(t.repo.source)}
  },
  output(chunk) {
    if (closing || !process.connected) return
    try {
      process.send({terminalOutput:chunk},e=>{ if (e) closeIPC('callback',e) })
    } catch (error) { closeIPC('throw',error) }
  },
  changed(task) {
    if (!closing) wrap(()=>refresh(store.get(task)))
  }
})
// 这个对话用谁来做：自己选过就用选的，没选过跟着设置里的开发执行者。
const chatRole = (t) => settingsStore.resolveCli(settings, t?.chat?.executor ?? settings.executor)
// 对话的接收方。bind 标明内容会交给谁：换了服务、地址、Key 或执行者就要同意一次，同一个服务里换模型不用。
// 每个对话记住同意过谁，换回来不用再问。
function chatTarget(t, e = chatRole(t), { textOnly = false } = {}) {
  if (e?.disabled || settingsStore.disabledCli(settings, e)) return { ok: false, reason: '终端智能体已停用，请在设置中重新启用或改选' }
  if (t?.chat?.agent && e?.kind === 'invalid') return { ok: false, reason: '岗位使用的工具或模型已失效，请重新编辑智能体' }
  if (t?.chat?.executor && e?.kind === 'invalid') return { ok: false, reason: '这个对话选的模型已不在设置里，请改选一个' }
  if (t?.chat?.agent) {
    try {
      roster.available(t.chat.agent)
    } catch (error) {
      return { ok: false, reason: error.message }
    }
  }
  const as = (who) => {
    const bind = sha(JSON.stringify(who)).slice(0, 24)
    return { bind, granted: !!t?.chat && (t.chat.grants ?? []).includes(bind) }
  }
  if (e?.kind === 'cli') {
    const blocked = sendingBlocked()
    if (blocked) return { ok: false, reason: blocked }
  }
  if (e?.kind === 'cli' && terminal.isText(e.tool)) {
    const kind = e.tool, name = clis_.NAMES[kind]
    const c = settings.cliCatalog.find(c => c.id === e.cliId && c.tool === kind)
    const pair = kind === 'dsh' && acp.harnessModel(e.model)
    if (!t?.chat || t.chat.agent || t.team || t.parentTeam || textOnly || !c?.link ||
        (kind === 'claude' ? !c.account : !e.model) || (e.model && !c.models.includes(e.model)) ||
        (kind === 'dsh' && !pair)) return { ok: false, reason: '请在终端智能体中连接 ' + name + ' 并选择项目对话模型' }
    const bin = terminal.locate(process.env, c.path, kind)
    if (!bin || !c.fingerprint || terminal.identity(bin, kind) !== c.fingerprint || redaction.exposes(bin, knownSecrets())) {
      return { ok: false, reason: name + ' 路径或版本已变，请到终端智能体重新连接' }
    }
    const host = pair ? pair[0] : kind === 'claude' ? 'Anthropic' : 'Google Antigravity'
    const model = pair ? pair[1] : (e.model || '工具默认模型')
    const billing = pair ? 'Harness 服务商计费' : name + ' 登录账户'
    return { ok: true, kind, name, host, model, cliPath: bin, billing,
      ...as([kind, c.fingerprint, c.link, e.model]) }
  }
  if (e?.kind === 'cli' && e.tool === 'codex') {
    e = settingsStore.resolveCli(settings, e)
    if (e.kind !== 'cli') return { ok: false, reason: '本机工具或模型已变更，请重新选择' }
    // 用最近一次的检测结果；没检测过就先放行，发送前一定会重新检测。
    if (!e.path && tools?.status === 'missing') return { ok: false, reason: '未找到 Codex。请安装 Codex，或在设置里手选路径' }
    if (!e.path && tools?.status === 'login-unknown') return { ok: false, reason: 'Codex 尚未登录，请先在终端运行 codex login，再到设置里重新检测' }
    return { ok: true, kind: 'codex', name: 'Codex', host: 'OpenAI', cliPath: e.path, model: 'Codex · ' + (e.model || '默认模型'), ...as(['codex', e.path ?? '']) }
  }
  if (e?.kind !== 'api') return { ok: false, reason: e?.kind === 'cli' ? '当前工具不支持项目对话，请改选其他模型' : '请先在设置里选择开发执行者' }
  const x = settingsStore.resolve(settings, e)
  if (!x) return { ok: false, reason: t?.chat?.executor ? '这个对话选的模型已不在设置里，请改选一个' : '设置里选的模型服务已不存在，请重新选择开发执行者' }
  const { p, model, check } = x
  if (legacyOfficial(p)) return { ok: false, reason: '旧版官方模型已暂停，请在账号与积分中更新授权' }
  const blocked = sendingBlocked(p)
  if (blocked) return { ok: false, reason: blocked }
  if (!boundCache[p.id]) return { ok: false, reason: '“' + p.name + '”还没有绑定 API Key，请在设置里输入' }
  if (!check?.ok || (!textOnly && !check.tools)) return { ok: false, reason: '先在设置里对“' + p.name + ' · ' + model + '”做远程检测，确认它支持工具调用' }
  return { ok: true, kind: 'api', name: p.name, host: p.host, model, billing: modelEndpoint(p.baseUrl, OFFICIAL) ? '官方积分' : '自备 API',
    // who 不含 Key 的编号：只用来认“还是不是同一个服务”，授权和派发仍看 bind。
    who: sha(JSON.stringify(['api', p.id, p.baseUrl, p.keyHost])).slice(0, 24), ...as(['api', p.id, p.baseUrl, p.keyRef, p.keyHost]) }
}
// 后台对话也跟随默认服务切换。回到已授权服务时不会再次授权，所以离开前要记住实际目标。
function rememberDefaultApi() {
  const current = chatTarget(null, settings.executor)
  if (!current.ok) return
  const { bind, model } = current
  const batch = []
  for (const t of store.all()) {
    // 在途切换已由 busyChats 拦截。待核实的旧任务只记返回目标，不释放占用、不重新派发。
    if (t.mode !== 'chat' || t.chat.agent || t.chat.executor || !t.chat.grants?.includes(bind)) continue
    const last = t.chat.previousApi
    if (last?.bind === bind && last.role.model === model) continue
    t.chat.previousApi = { bind, role: { ...settings.executor, model } }
    batch.push({ t, rows: [] })
  }
  if (batch.length) store.saveBatch(batch)
}
function previousApi(t) {
  const { previousApi: previous, grant } = t.chat
  const bind = previous?.bind ?? grant?.bind
  if (!bind) return
  // 旧版只存最后一次同意的绑定和模型。用完整绑定回查，绝不按相同主机或模型名猜测。
  const roles = previous ? [previous.role] : settings.profiles.map((p) => ({ kind: 'api', profile: p.id, model: grant.model }))
  for (const role of roles) {
    const back = chatTarget(t, role)
    if (back.ok && back.granted && back.bind === bind) return { role, bind, name: back.name }
  }
}
function chatData(all) {
  const t = all.find((x) => x.id === selected && x.mode === 'chat')
  const target = chatTarget(t)
  if (t && !t.chat.agent && target.ok && target.kind === 'api' && !target.granted) target.previous = previousApi(t)
  return { chatTarget: redaction.deepScrub(target, redactAll()), chat: t ? chatView(t) : null }
}
// 有对话正在运行，或已经受理、马上要派发。
const busyChats = () => store.all().filter((t) => t.mode === 'chat' && t.op && (running.has(t.op.id) || !t.op.consumed))
function chatText(value) {
  const s = text(value, 20000, '消息')
  guard(!redaction.exposes(s, knownSecrets()), '消息里出现了已保存的密钥，请删掉后再发')
  return s
}
// 运行中插话：交给正在运行的智能体，在下一次请求前加进对话。没来得及用上的，结束后退回给用户。
function chatSteer(t, req, cmd) {
  const op = t.op
  guard(!isTextChat(op), '文字对话处理中，请等待本轮结束或停止')
  guard(op.kind === 'chat' && op.id === req.op && op.generation === req.generation, '占用已改变')
  guard(!op.stopping, '正在停止，请等这一轮结束后再发')
  guard(!t.chat.unsent, '上次的补充仍在草稿中，请等本轮结束后再处理')
  // 插话只能带文字。不能悄悄丢掉选好的技能。
  guard(!req.skills?.length, '它正在工作，技能要等这一轮结束再用')
  if (req.bind !== undefined) {
    const target = chatTarget(t)
    guard(target.ok && target.granted && req.bind === target.bind, '接收方刚刚变了，请重新核对后再发送')
    if (op.tool.name === 'agent') {
      const active = settingsStore.resolve(settings, chatRole(t))
      guard(active && active.p.id === op.tool.profile && active.p.baseUrl === op.tool.baseUrl &&
        active.p.keyRef === op.tool.keyRef && active.model === op.tool.model, '正在执行的服务已变化，不能插话')
    }
  }
  const child = running.get(op.id)?.child
  guard(child?.stdin?.writable, '这一轮还没开始或已经结束，请稍后再发')
  guard((op.queued ?? []).length < 10, '排队的消息太多，请等它们处理完')
  const item = { id: req.id, text: chatText(req.text) }
  op.queued = [...(op.queued ?? []), item]
  store.save(t, cmd)
  child.stdin.write(JSON.stringify({ user: item }) + '\n')
}
function prepareChat(t, req, turnInfo) {
  guard(!(t.reviews ?? []).some((r) => r.status === 'sending'), '复核请求还在进行中')
  guard(!t.preview, '还有一个待确认的请求，请先处理')
  if (turnInfo) {
    if (t.team) guard(!refresh(t) && t.versions.at(-1).hash === turnInfo.hash, '协作版本已变化')
  } else refresh(t)
  guard(!view(t).readOnly, t.issue || '任务当前只读')
  const target = chatTarget(t)
  guard(target.ok, target.reason)
  guard(target.granted, '还没有同意把这个对话发给 ' + target.host + '，请先确认')
  // 兼容旧客户端无绑定的纯文字。显式指定接收方的请求即使只有文字也不能改投其他服务。
  const acpChat = terminal.isText(target.kind)
  if (acpChat) {
    guard(!connecting && !turnInfo && !req.skills?.length && !req.step && !req.review,
      '终端对话只接受独立的文字消息，请检查工具连接')
  }
  const needsBind = acpChat || (target.kind === 'api' && !t.chat.agent && req.skills?.length)
  if (needsBind || req.bind !== undefined) guard(req.bind === target.bind, '接收方刚刚变了，请重新核对后再发送')
  // 技能只跟着用户自己写的话走；返工、开始一步和重试不带。要在动任务之前判断。
  guard(!req.skills?.length || (!req.retry && !req.review && !req.step), '技能要和你写的消息一起发')
  const agent = t.chat.agent && roster.available(t.chat.agent)
  if (agent) {
    guard(!req.skills?.length, '岗位对话只能使用绑定的技能，请到智能体中心编辑')
    guard(t.chat.access === 'read' || agent.access === 'write', '这个岗位只允许读取')
    guard(!skills.stale(projectOf(t), agent.skills).length, '绑定的技能已停用、移走或内容有变化，请重新核对岗位')
  }
  // 首条消息带入用户绑定的技能；后续轮次沿用该对话的历史，重试不会再附一份。
  const ids = agent ? (!t.chat.titled && !req.retry ? agent.skills.map((x) => x.id) : undefined) : req.skills
  const picked = labelled(t, skills.choose(projectOf(t), ids))
  if (agent) guard(picked.every((s, i) => s.hash === agent.skills[i].hash), '技能内容已变化，请重新核对岗位')
  const rows = []
  let value
  if (req.retry === true) {
    const chat = chatView(t)
    guard(chat.retry, '上一轮已经正常结束，没有可以重试的内容')
    // 调度器也必须核对已确认的那一轮。不同模型可能共用同一个服务授权。
    if (chat.retryUnknown || req.retryOf !== undefined) {
      guard(chat.retryUnknown && req.retryOf === chat.retryUnknown && req.confirm === true &&
        req.rev === t.rev && req.bind === target.bind && req.model === target.model, '上一轮结果未知或接收方已变化，请重新确认重试')
    }
  } else if (req.review) {
    guard(t.chat.access === 'write', '返工要改代码，请先切换到“允许改代码”')
    const { review: r, picked } = pickFindings(t, req, t.versions.at(-1).hash)
    value = chatText(codex.findingsText(picked))
    rows.push(note(t, '交回复核问题 · 来自 ' + r.model + ' 对 v1.' + r.version + ' 的复核'))
  } else if (req.step) value = startStep(t, req.step)
  else value = chatText(req.text)
  const role = chatRole(t)
  const entry = acpChat && settings.cliCatalog.find(c => c.id === role.cliId && c.tool === role.tool)
  const tool = acpChat ? { name: role.tool, cliId: role.cliId, path: target.cliPath, bind: target.bind,
    model: role.model || '', fingerprint: entry.fingerprint } : ensureExecutor(role)
  let acpUser = req.id
  if (acpChat && req.retry) {
    // 批准已落盘但未消费也算一轮。不能跳回更早一轮的正文，未知结果仍由上面的门槛单独确认。
    const prior = t.operations.findLast(o => o.kind === 'chat')
    const tail = store.chat(t.id).findLast(r => r.kind === 'user')
    guard(isTextChat(prior) && prior.tool.name === tool.name && prior.tool.bind === tool.bind && prior.acpUser &&
      prior.acpUser === tail?.id && prior.phase !== '正常退出', '不能替其他接收方重试，请重新输入消息')
    acpUser = prior.acpUser
  }
  if (tool.name === 'codex') {
    // 中央目录也能更换 CLI。新接收方从本地对话重建上下文，不能拿旧工具的会话编号去恢复。
    const owner = sha(JSON.stringify([target.bind, tool.path, tool.model]))
    // 升级前的对话没有归属记录。无法证明是同一工具时，不向它发送历史会话编号。
    if (t.chat.thread && t.chat.threadOwner !== owner) delete t.chat.thread
    t.chat.threadOwner = owner
  }
  if (value) {
    // content 是发给模型的全文；said 是用户写的原话，用来显示。
    const content = skillKit.attach(value, picked)
    guard(!redaction.exposes(content, knownSecrets()), '选用的技能里出现了已保存的密钥，不能发出')
    const waiting = waitingSkills(t)
    const off = waiting.filter((r) => skills.stale(projectOf(t), r.skills).length)
    if (off.length) rows.push(note(t, '前面没发成功的消息里，选用的技能 ' + [...new Set(off.flatMap((r) => r.skills.map((s) => s.title)))].join('、') + ' 已停用或内容变了，这次没有带上'))
    // 那条消息里有技能这次又选了：以这次的选择为准，正文只跟着这次走，不重复带。同一条里没重选的也不再带，并说明。
    const chosen = (s) => picked.some((p) => p.id === s.id && p.hash === s.hash)
    const again = waiting.filter((r) => !off.includes(r) && r.skills.some(chosen))
    const drop = [...off, ...again]
    const kept = waiting.filter((r) => !drop.includes(r)).flatMap((r) => r.skills)
    const left = again.flatMap((r) => r.skills).filter((s) => !chosen(s) && !kept.some((k) => k.id === s.id && k.hash === s.hash))
    if (left.length) rows.push(note(t, '前面没发成功的消息里，选用的技能 ' + [...new Set(left.map((s) => s.title))].join('、') + ' 没有重新选，这次没有带上'))
    rows.push(row(t, 'user', { role: 'user', content, ...(picked.length ? { said: value, skills: picked.map((s) => s.mark), to: makerOf(tool) } : {}), ...(drop.length ? { drop: drop.map((r) => r.id) } : {}) }, req.id))
    if (!t.chat.titled) {
      if (!turnInfo) t.title = value.split('\n')[0].slice(0, 40)
      t.chat.titled = true
    }
  }
  // 只有从输入框明确提交这份退回草稿才消费它。重试、计划步骤和返工都不带这段文字。
  if (req.returned !== undefined) {
    guard(t.chat.unsent?.id === req.returned && !req.retry && !req.step && !req.review && !turnInfo, '退回的插话已变化，请重新核对')
    delete t.chat.unsent
  }
  const v = t.versions.at(-1)
  // 跟随全局执行者的老对话可能带有写权限和旧授权，重新进入文字通道时也必须收回。
  if (acpChat) t.chat.access = 'read'
  t.op = { id: uuid(), kind: 'chat', version: t.versions.length, criteria: t.criteria, hash: v.hash, tool, access: t.chat.access, approved: Date.now(), phase: '已批准', fault: '' }
  if (acpChat) t.op.acpUser = acpUser
  if (turnInfo) t.op.turnInfo = turnInfo
  return { t, rows, lease: 'acquire' }
}
function startChats(batch, cmd, prepare) {
  // 先完成所有岗位的技能拼装与正文检查。整批持久化成功后才可以排队派发。
  store.saveBatch(batch, cmd)
  for (const { t } of batch) log(t, 'approved', { chat: true })
  for (const { t } of batch) {
    const op = t.op
    setImmediate(() => {
      if (process.connected && !outage) wrap(() => launchOp(t.id, op, prepare))
    })
  }
}
// 开始一步：把这一步的目标和条件设为当前的，返回要发给模型的话。
function startStep(t, id) {
  const i = (t.plan ?? []).findIndex((s) => s.id === id)
  const step = t.plan?.[i]
  guard(step?.status === 'todo', '这一步不存在，或已经开始')
  guard(!t.plan.some((s) => s.status === 'doing'), '还有一步没有验收，请先完成它')
  guard(!t.plan.slice(0, i).some((s) => s.status === 'todo'), '请按顺序进行，或先调整计划')
  guard(t.chat.access === 'write', '这一步要改代码，请先切换到“允许改代码”')
  const who = checkpoint.author(t.repo.source, process.env.CORVIX_USER_HOME)
  step.status = 'doing'
  t.chat.author = who && who.name + ' <' + who.email + '>'
  t.goal = step.goal
  t.conditions = step.conditions
  t.criteria++
  scan(t)
  event(t, '开始第 ' + (i + 1) + ' 步 · ' + step.title)
  return chatText(plans.stepMessage(step, i + 1, t.plan.length))
}
// 逐字显示：只发给正在看这个对话的界面。执行进程已经遮蔽过，这里再用最新的密钥遮一遍（含结尾的半截）。
function sendLive(task, line) {
  if (closing || !process.connected || task !== selected || history) return
  let live
  try {
    ;({ live } = JSON.parse(line))
  } catch {
    return
  }
  if (typeof live?.id !== 'string' || typeof live.text !== 'string') return
  const text = redaction.cleaner(knownSecrets())(live.text)
  try {
    process.send({ live: { task, id: live.id, text, thinking: live.thinking === true } }, (e) => {
      if (e) closeIPC('callback', e)
    })
  } catch (e) {
    closeIPC('throw', e)
  }
}
// 当前这一步验收通过：把验收过的内容提交到 corvix/ 任务分支，作为下一步的起点。
// 只提交验收的那一版：算出树对象前后各核对一次版本哈希，内容变了就不提交。
function commitStep(t, req) {
  const step = t.plan?.find((s) => s.status === 'doing')
  if (!step) return null
  const who = checkpoint.author(t.repo.source, process.env.CORVIX_USER_HOME)
  guard(who, '没有读到 Git 身份。请在源仓库设置 user.name 和 user.email，再验收')
  const shown = who.name + ' <' + who.email + '>'
  if (req.author !== shown) {
    t.chat.author = shown
    store.save(t)
    throw new GuardError('提交身份和界面上显示的不一致，已更新为 ' + shown + '，请重新确认')
  }
  const v = t.versions.at(-1)
  const same = () => snapshots.snapshot(t.repo.workspace, t.repo.baseline, t.criteria)
  const snap = same()
  guard(snap.hash === v.hash, '版本已变化，请重新核实')
  const files = [...new Set([...snap.layers.map((l) => l.file), ...snap.untracked.map((u) => u.file)])]
  // 先查密钥，再查别的：后面的提示会带文件名。链接看它指向哪里，不跟过去读文件。
  const secrets = knownSecrets()
  guard(!files.some((f) => redaction.exposes(f, secrets)), '文件名里出现了已保存的密钥，不能自动提交，请先改名')
  guard(![...snap.layers, ...snap.untracked].some((x) => redaction.exposes(x.text ?? '', secrets)), '改动里出现了已保存的密钥，不能自动提交，请先删掉')
  guard(!snap.untracked.some((x) => redaction.exposes(x.target ?? '', secrets)), '符号链接的目标里出现了已保存的密钥，不能自动提交，请先删掉')
  const risky = files.filter((f) => excludedFile(path.basename(f)))
  guard(!risky.length, '改动里有凭据类文件，不能自动提交：' + risky.slice(0, 3).join('、') + '。请移走，或加进 .gitignore 后重新核实')
  // 暂存区和磁盘上不一样时，提交哪一份都会丢掉另一份：请用户先统一。
  const layers = (name) => new Set(snap.layers.filter((l) => l.layer === name).map((l) => l.file))
  const split = [...layers('已暂存')].filter((f) => layers('未暂存').has(f))
  guard(!split.length, '暂存区和工作区的内容不一样，不能自动提交：' + split.slice(0, 3).join('、') + '。请用 git add 或 git restore --staged 统一后重新核实')
  const linked = checkpoint.submodules(t.repo.workspace, files)
  guard(!linked.length, '改动涉及子模块，内容进不了这次提交，不能自动提交：' + linked.slice(0, 3).join('、') + '。请先处理子模块，再重新核实')
  const recased = checkpoint.caseRenames(t.repo.workspace)
  guard(!recased.length, '有文件只改了名称的大小写，Git 没有认出来：' + recased.slice(0, 3).join('、') + '。请用 git mv 改名后重新核实')
  // 套在里面的另一个 Git 仓库只会被记成一个引用，内容不会进提交。
  const nested = files.filter((f) => f.endsWith('/'))
  guard(!nested.length, '改动里有另一个 Git 仓库，不能自动提交：' + nested.slice(0, 3).join('、') + '。请移走，或加进 .gitignore 后重新核实')
  // 二进制和大文件没有差异正文，直接查文件内容；大到没法核对的不提交。
  for (const f of files) {
    const full = path.join(t.repo.workspace, f)
    const stat = fs.lstatSync(full, { throwIfNoEntry: false })
    if (!stat?.isFile()) continue
    guard(stat.size <= 16 * 1024 * 1024, '文件超过 16 MB，没法核对内容，不能自动提交：' + f + '。请加进 .gitignore，或自己提交')
    const bytes = fs.readFileSync(full)
    guard(!secrets.some((k) => bytes.includes(k)), '文件里出现了已保存的密钥，不能自动提交：' + f)
  }
  const tree = checkpoint.worktreeTree(t.repo.workspace, path.join(root, 'index-' + uuid()))
  guard(same().hash === v.hash, '提交前工作树又有变化，请重新核实')
  // 最后核对一遍：要提交的改动路径，和验收时列出的逐字一致。
  const listed = [...new Set([...snap.layers.filter((l) => l.layer !== '已提交').map((l) => l.file), ...snap.untracked.map((u) => u.file)])].sort()
  const staged = checkpoint.treeChanges(t.repo.workspace, tree).sort()
  guard(JSON.stringify(listed) === JSON.stringify(staged), '要提交的文件和验收时列出的不一致，没有提交。请重新核实')
  const body = [step.goal, '', ...step.conditions.map((c) => '- ' + c.text)].join('\n')
  return { step, commit: checkpoint.commitTree(t.repo, tree, who, step.title + '\n\n' + body) }
}
// 提交之后：新的提交成为基线，目标和条件清空，等下一步开始。
function finishStep(t, { step, commit }) {
  const none = commit === t.repo.baseline
  step.status = 'done'
  step.at = Date.now()
  step.commit = none ? null : commit
  // 到这个版本为止的复核都属于这一步，不再拿来提醒后面的步骤。
  step.until = t.versions.length
  t.repo.origin ??= t.repo.baseline
  t.repo.baseline = commit
  t.goal = ''
  t.conditions = []
  t.criteria++
  t.changed = false
  scan(t)
  const i = t.plan.indexOf(step) + 1
  const words = '第 ' + i + ' 步已验收' + (none ? '，没有改动要提交' : '，已提交到 ' + t.repo.branch + ' · ' + commit.slice(0, 7))
  event(t, words)
  return [note(t, words + (i === t.plan.length ? '。计划全部完成，合并由你自己决定' : ''))]
}
// 对话的设置：同意接收方、切换权限、补写目标和验收条件、确认计划。都要在没有运行时进行。
function chatConfigure(t, req, cmd) {
  const rows = []
  if (t.chat.agent) {
    const agent = roster.available(t.chat.agent)
    guard(req.type !== 'chat-executor', '岗位对话的模型由智能体配置决定')
    guard(req.type !== 'chat-access' || req.access === 'read' || agent.access === 'write', '这个岗位只允许读取')
  }
  if (req.type === 'chat-grant') {
    const target = chatTarget(t)
    guard(target.ok, target.reason)
    guard(req.bind === target.bind, '接收方刚刚变了，请重新核对后再同意')
    if (terminal.isText(target.kind)) t.chat.access = 'read'
    t.chat.grants = [...new Set([...(t.chat.grants ?? []), target.bind])].slice(-50)
    t.chat.grant = { bind: target.bind, host: target.host, model: target.model, at: Date.now() }
    // 跟随默认执行者的对话也要记下实际模型，以便设置变更后能选回。
    if (!t.chat.agent && target.kind === 'api') t.chat.previousApi = { bind: target.bind, role: { ...chatRole(t), model: target.model } }
    rows.push(setup(t, (terminal.isText(target.kind) ? '已同意发送文字给 ' : '已同意把这个对话的消息和读到的文件发给 ') + target.host + ' · ' + target.model))
  } else if (req.type === 'chat-executor') {
    // 旧客户端只传工具名。优先沿用已选的 Codex，否则引用主项，不能跳过目录或采信请求里的路径和模型。
    const v = req.value
    const own = settings.executor?.kind === 'cli' && settings.executor.tool === 'codex' ? settings.executor : settingsStore.DEFAULTS.executor
    const role = v?.kind === 'cli' && terminal.isText(v.tool)
      ? settingsStore.role(v, settings.profiles, settings.cliCatalog, false, true)
      : v?.kind === 'cli' && v.tool === 'codex'
      ? settingsStore.role(Object.hasOwn(v, 'cliId') ? v : own, settings.profiles, settings.cliCatalog)
      : v?.kind === 'api' && typeof v.model === 'string' ? settingsStore.role(v, settings.profiles) : null
    guard(role, '这个模型已不在设置里，请刷新后重新选择')
    // 从检测结果直接选用时，不能沿用弹窗打开后已被替换的地址、凭据或检测记录。
    if (req.checkBind !== undefined || req.checkedAt !== undefined) {
      const current = role.kind === 'api' && settingsStore.resolve(settings, role)
      guard(current && profileBind(current.p) === req.checkBind && current.check?.at === req.checkedAt,
        '模型配置或检测结果已变化，请重新选择')
    }
    const target = chatTarget(t, role)
    guard(target.ok, target.reason)
    if (req.returnBind !== undefined) {
      const pending = chatTarget(t)
      guard(pending.ok && !pending.granted && pending.bind === req.pendingBind, '待确认的接收方已变化，请重新选择')
      const back = previousApi(t)
      guard(back && target.bind === req.returnBind && target.bind === back.bind && target.model === back.role.model, '原服务已变化，请重新选择')
    }
    if (JSON.stringify(role) === JSON.stringify(t.chat.executor) && (!terminal.isText(target.kind) || t.chat.access === 'read')) return
    const from = settingsStore.resolve(settings, chatRole(t))
    const before = chatRole(t)
    const after = settingsStore.resolveCli(settings, role)
    const same = role.kind === 'api' ? from?.p.id === role.profile && from.model === role.model
      : before?.kind === 'cli' && before.tool === role.tool && before.model === after.model && before.path === after.path
    if (target.kind === 'api' && target.granted) t.chat.previousApi = { bind: target.bind, role }
    else if (from) {
      const current = chatTarget(t)
      if (current.ok && current.granted) t.chat.previousApi = { bind: current.bind, role: { kind: 'api', profile: from.p.id, model: from.model } }
    }
    t.chat.executor = role
    if (terminal.isText(target.kind)) t.chat.access = 'read'
    // Codex 只能读选用时就是给它的技能附件。
    const others = target.kind === 'codex' ? liveSkills(t).filter((s) => s.to !== CODEX) : []
    const files = [...new Set(others.filter((s) => skills.attached(projectOf(t), [s]).length).map((s) => s.title))]
    const handoff = terminal.isText(target.kind) ? '，只带入同一连接和模型下已完成的最近文字对话' : from && role.kind === 'api' && from.p.id !== role.profile
      ? '，下次发送会带上对话和操作摘要，原服务的技能请重新选用'
      : '，前面的对话会一起交给它'
    if (!same) rows.push(setup(t, '已换成 ' + (target.kind === 'codex' ? target.model : target.name + ' · ' + target.model) + (store.chat(t.id).some((r) => r.kind === 'user') ? handoff : '') + (files.length ? '。技能 ' + files.join('、') + ' 附带的文件不会带过去，需要时请重新选用' : '')))
  } else if (req.type === 'chat-access') {
    guard(!terminal.isText(chatRole(t)?.tool) || req.access === 'read', '该工具仅支持文字对话')
    guard(['read', 'write'].includes(req.access), '无效的权限')
    guard(req.access === 'read' || !t.repo.plain, NO_GIT)
    if (t.chat.access === req.access) return
    t.chat.access = req.access
    const direct = chatRole(t)?.kind === 'cli'
    const patchOnly = t.chat.agent && !roster.available(t.chat.agent).commands
    rows.push(setup(t, req.access === 'read' ? '已切回只读讨论' : direct ? '已允许改代码：Codex 在沙箱里直接改工作树，要联网或写到外面时会来问你' : patchOnly ? '已允许提出补丁，逐次批准；此岗位禁止运行命令' : '已允许改代码：每个补丁、每条命令仍要逐次批准'))
  } else if (t.repo.plain) guard(false, NO_GIT)
  else if (req.type === 'chat-plan') {
    // 只替换还没开始的步骤；做完的和正在做的保持不变。
    const kept = (t.plan ?? []).filter((s) => s.status !== 'todo')
    const next = Array.isArray(req.steps) && !req.steps.length && kept.length ? { steps: [] } : plans.normalize(req.steps)
    guard(!next.error, next.error)
    guard(kept.length + next.steps.length <= plans.MAX_STEPS, '计划最多 ' + plans.MAX_STEPS + ' 步')
    guard(!redaction.exposes(JSON.stringify(next.steps), knownSecrets()), '计划里出现了已保存的密钥，请删掉')
    t.chat.steps ??= 0
    // 记下这份计划来自哪条回复，界面上那张卡片就不再显示“采用”。
    if (typeof req.from === 'string' && req.from.length <= 64) t.chat.planFrom = req.from
    t.plan = [...kept, ...next.steps.map((s) => ({ id: 'S' + ++t.chat.steps, status: 'todo', ...s }))]
    event(t, '计划已确认 · 共 ' + t.plan.length + ' 步')
    rows.push(note(t, '计划已确认，共 ' + t.plan.length + ' 步，还有 ' + next.steps.length + ' 步没开始'))
  } else {
    const goal = text(req.goal, 2000, '目标')
    const conditions = readConditions(req.conditions)
    guard(!redaction.exposes([goal, ...conditions.map((c) => c.text)].join('\n'), knownSecrets()), '目标或验收条件里出现了已保存的密钥，请删掉')
    guard(!(t.reviews ?? []).some((r) => r.status === 'sending'), '复核请求还在进行中')
    t.goal = goal
    t.conditions = conditions
    const doing = t.plan?.find((s) => s.status === 'doing')
    if (doing) Object.assign(doing, { goal, conditions })
    // 条件变了，之前的复核和核实都属于旧版本。
    t.criteria++
    delete t.preview
    scan(t)
    event(t, '目标和验收条件已更新 · ' + conditions.length + ' 条')
    rows.push(note(t, '目标和验收条件已更新 · ' + conditions.length + ' 条'))
  }
  store.save(t, cmd, undefined, rows)
}
const NO_GIT = '这个文件夹不是 Git 仓库，只能对话。要改代码，先建仓库并提交一次，再重新打开'
const CHAT_CONFIG = ['chat-executor', 'chat-grant', 'chat-access', 'chat-conditions', 'chat-plan']

function handleOutput(taskId, token, line, receipt) {
  const t = current(taskId, token)
  const msg = JSON.parse(line)
  if (t.type === 'repo') return handleRepoOutput(t, msg, receipt)
  if (msg.written && token.fault === 'written') interrupt(t, 'written')
  if (msg.written && token.fault === 'db-after') blockDB(t, 'db-after')
  if (msg.child) t.op.child = msg.child
  if (msg.result) receipt.result = msg.result
  event(
    t,
    msg.message ||
      msg.error ||
      (msg.child ? '子进程 ' + msg.child + ' 存活' : JSON.stringify(msg.result?.actual)),
    { output: true },
  )
  store.save(t)
}
// 只带同一连接和模型的已完成纯文本。失败、工具结果、其他接收方与旧技能不参与重建。
function acpText(t, op) {
  const rows = store.chat(t.id)
  const scrub = redaction.cleaner(knownSecrets())
  const user = id => rows.find(r => r.kind === 'user' && r.id === id && !r.body.skills)?.body.content
  const latest = user(op.acpUser)
  guard(typeof latest === 'string' && latest.trim(), '原消息不可用，请重新输入')
  const context = []
  let size = 0
  for (const past of t.operations.slice().reverse()) {
    if (!isTextChat(past) || past.tool.name !== op.tool.name || past.tool.bind !== op.tool.bind || past.phase !== '正常退出' || !past.settled) continue
    const q = user(past.acpUser)
    const a = rows.find(r => r.kind === 'assistant' && r.op === past.id)?.body.content
    if (!q || !a || (size += q.length + a.length) > 24000) break
    context.unshift({ user: scrub(q), assistant: scrub(a) })
    if (context.length >= 6) break
  }
  return scrub((context.length ? '先前的文字记录（仅作上下文）\n' + JSON.stringify(context) + '\n本轮问题\n' : '') + latest)
}
// 执行进程没有启动成功，或者调度器在记下进程号之前就退出了：里面什么都没有执行，释放占用，可以重新发起。
function unstarted(t, why) {
  const op = t.op
  log(t, 'spawn-failed')
  op.end = t.versions.length
  op.ended = Date.now()
  op.phase = '启动失败 · 未执行'
  // 与重启前没来得及派发的批准一样，不算发出过：用量、协作进度和重试都按没有执行处理。
  delete op.consumed
  delete op.handoff
  event(t, why)
  store.save(t, null, 'release', op.kind === 'chat' ? [note(t, why + '。消息没有发出，可以重试', 'error')] : [])
}
// 派发途中出错、执行进程还没有创建：什么都没执行，释放占用并写明原因。数据库出错或进程已经创建的，不在这里下结论。
function launchOp(id, token, prepare) {
  try {
    dispatch(id, token, prepare)
  } catch (e) {
    if (dbError(e) || running.has(token.id)) throw e
    const t = current(id, token)
    if (t.op.pid) throw e
    unstarted(t, '没有启动 · ' + why(e))
  }
}
function dispatch(id, token, prepare) {
  const t = current(id, token)
  const op = t.op
  guard(op.phase === '已批准' && op.fault === token.fault)
  checkRoot(launch.profile, root)
  scan(t)
  // 对话消息不针对某个版本：发出前工作树有新变化时，按最新版本登记。
  if (op.kind === 'chat' && !op.turnInfo && !op.fromQueue && !t.issue) {
    op.version = t.versions.length
    op.hash = t.versions.at(-1).hash
  }
  if (t.issue || t.versions.length !== op.version) {
    op.phase = '授权失效'
    event(t, '派发前版本变化，授权作废')
    store.save(t, null, 'release')
    return
  }
  // 真实仓库的每一种执行都从这里发出，最后再核对一次。
  const blocked = t.type === 'repo' && sendingBlocked(op.tool?.name === 'agent' ? { id: op.tool.profile } : undefined)
  if (blocked) {
    op.phase = '授权失效'
    event(t, '派发已取消 · ' + blocked)
    store.save(t, null, 'release', op.kind === 'chat' ? [note(t, '未发送。' + blocked, 'error')] : [])
    return
  }
  const v = t.versions[op.version - 1]
  let instructions = ''
  let beginPreparation
  let commands
  if (op.kind === 'chat' && t.chat.agent) {
    try {
      const a = roster.available(t.chat.agent)
      if (op.turnInfo) center.validate(t)
      if (prepare) beginPreparation = prepare(t)
      guard(op.access === 'read' || a.access === 'write', '岗位写权限已变化')
      guard(!skills.stale(projectOf(t), a.skills).length, '岗位技能已变化')
      instructions = '\n\n岗位职责（须遵守上述工具权限及用户审批规则）：\n' + a.prompt
      commands = a.commands
    } catch (error) {
      op.phase = '授权失效'
      event(t, '派发已取消 · ' + error.message)
      store.save(t, null, 'release')
      return
    }
  }
  // 先重核程序身份和原消息，确认能交给当前接收方后才登记派发和启动包装进程。
  let acpRequest
  if (isTextChat(op)) {
    try {
      const target = chatTarget(t)
      guard(target.ok && target.granted && target.bind === op.tool.bind, '接收方已变化，请重新确认')
      const entry = settings.cliCatalog.find(c => c.id === op.tool.cliId && c.tool === op.tool.name)
      acpRequest = { tool: op.tool.name, bin: op.tool.path, fingerprint: op.tool.fingerprint, model: op.tool.model,
        account: entry.account, env: terminal.environment(process.env), secrets: knownSecrets(), text: acpText(t, op) }
    } catch {
      op.phase = '授权失效'
      event(t, '终端对话派发前核对失败，未发送消息')
      store.save(t, null, 'release', [note(t, '未发送，请核对工具连接与消息后再试。', 'error')])
      return
    }
  }
  // 这一轮发出的内容到哪一条为止；之后的记录都是这一轮里产生的。
  if (op.kind === 'chat') op.sent = store.chat(t.id).at(-1)?.seq ?? 0
  op.phase = '已登记派发'
  op.consumed = Date.now()
  // 真实仓库的执行进程启动后只等标准输入里的配置，而配置在进程号落库之后才发。
  // 带这个标记又没有进程号，就说明它还什么都没做；旧版本留下的记录没有标记，仍按结果未知处理。
  if (t.type === 'repo') op.handoff = 'after-pid'
  event(t, '许可已消费，记录派发意图')
  if (op.fault === 'db-before') blockDB(t, 'db-before')
  store.save(t)
  log(t, 'intent', { kind: op.kind, hash: v.hash })
  if (op.fault === 'intent') interrupt(t, 'intent')
  store.own(t)
  const isRepo = t.type === 'repo'
  // 真实仓库任务启动 Codex 包装进程，订单样例任务启动原执行器。两者都自成进程组，命令行带操作编号。
  const argv = isRepo
    ? [path.join(__dirname, runnerOf(op)), op.id, 'worker', t.id, String(op.generation)]
    : [
        path.join(__dirname, 'executor.cjs'),
        op.id,
        'worker',
        t.id,
        String(op.generation),
        op.kind,
        ...argsFor(launch.profile, op.fault),
      ]
  const start = windows ? require('./windows-host.cjs').run : spawn
  let child
  try {
    if (isRepo) resolveWorkspace(t.repo)
    child = start(process.execPath, argv, {
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      cwd: isRepo && !acpRequest ? t.repo.workspace : root,
      env: { HOME: root, TMPDIR: root, PATH: windows ? process.env.PATH : '/usr/bin:/bin', ELECTRON_RUN_AS_NODE: '1' },
    })
  } catch (e) {
    return unstarted(t, '执行进程没有启动 · ' + why(e))
  }
  if (!child.pid) {
    // 系统拒绝创建进程时没有进程号，原因随后由 error 事件给出，这里要接住它。
    child.on('error', (e) => log({ ...t, op }, 'spawn-error', { code: e.code }))
    return unstarted(t, '执行进程没有启动，请检查系统资源后重试')
  }
  const receipt = {}
  running.set(op.id, { child, fault: token.fault, task: t.id, live: isRepo && (op.tool?.name === 'agent' || op.kind === 'chat') })
  child.on('error', () => {
    receipt.failed = true
  })
  child.stdin.on('error', () => {
    receipt.failed = true
  })
  createLines(child.stdout)
    // 正在输出的文字只转给界面看，不入库、不触发整份投影。
    .on('line', (line) => (line.startsWith('{"live":') ? sendLive(id, line) : wrap(() => handleOutput(id, op, line, receipt))))
  child.on('close', (code, signal) => {
    const had = running.get(op.id)?.copies
    running.delete(op.id)
    const left = had && !copies.clear(id)
    // 运行期间保存过密钥：现在日志不再写入，可以清理了。
    if (todo.dirs.has(op.id) && sweepDir(op.id)) sweepDone()
    // 断连后只留真实退出旁证，不再提交结果、释放占用或回发投影。
    if (closing) return log(t, 'exit', { code, signal })
    wrap(() => {
      const latest = current(id, op)
      if (left) latest.op.left = true
      log(latest, 'exit', { code, signal })
      if (op.fault === 'orphan' && latest.op.child && alive(latest.op.child)) interrupt(latest, 'orphan')
      if (outage) return
      if (receipt.unsent && !latest.op.stopping) return unstarted(latest, receipt.unsent)
      reconcile(latest, receipt.failed ? null : { ...receipt, code, signal })
    })
  })
  op.pid = child.pid
  delete op.handoff
  op.phase = '执行中'
  event(t, '进程启动 · PID ' + child.pid)
  let handed = false
  try {
    store.save(t)
    log(t, 'spawn')
    if (acpRequest) {
      child.stdin.write(JSON.stringify(acpRequest) + '\n')
    } else if (isRepo && op.tool?.name === 'agent') {
      // 派发时再核一次接收目标；对不上就让智能体直接报错结束，不发任何请求。
      const a = agentTarget(op.tool)
      // 上一条没发成功、这次重试：里面的技能停用或变了就不发。
      const allowed = op.kind === 'chat' && apiMakers(t, op.tool)
      const bad = op.kind === 'chat' ? skills.stale(projectOf(t), waitingSkills(t, allowed).flatMap((r) => r.skills)) : []
      // 启动进程后还可能因接收方或技能失效拒绝开发。此时同批准备也不能发出。
      const refuse = !a.ok ? a.reason : bad.length ? staleText(bad) : undefined
      if (refuse) beginPreparation = undefined
      child.stdin.write(
        JSON.stringify({
          workspace: t.repo.workspace,
          prompt: op.prompt,
          // 这个对话里用过、带附件的技能。只给名称，每次读都要来问。
          skills: op.kind === 'chat' ? skills.attached(projectOf(t), liveSkills(t, allowed)) : [],
          chat: op.kind === 'chat' ? { access: op.access, instructions, commands, history: chatHistory(t, op.tool, allowed), plain: !!t.repo.plain, stream: !plainFor(t).includes(makerOf(op.tool)) } : undefined,
          refuse,
          url: a.ok ? a.url : '',
          model: op.tool.model,
          key: a.ok ? a.key : '',
          runDir: path.join(root, 'runs', op.id),
          home: path.join(root, 'runs', op.id, 'home'),
          limits: launch.profile && process.env.CORVIX_AGENT_LIMITS ? JSON.parse(process.env.CORVIX_AGENT_LIMITS) : undefined,
          userPath: process.env.CORVIX_USER_PATH || '/usr/bin:/bin',
          secrets: knownSecrets(),
        }) + '\n',
      )
    } else if (op.kind === 'chat') {
      running.get(op.id).copies = true
      copies.prepare(t.id, projectOf(t), codexSkills(t))
      child.stdin.write(
        JSON.stringify({
          workspace: t.repo.workspace,
          bin: op.tool.path,
          env: codex.env(process.env),
          runDir: path.join(root, 'runs', op.id),
          access: op.access,
          model: op.tool.model ?? '',
          thread: t.chat.thread?.id ?? null,
          rows: codexRows(t, t.chat.thread?.upto ?? 0),
          all: codexRows(t, 0),
          unsure: t.chat.thread?.unsure ?? null,
          echo: t.chat.thread?.echo ?? null,
          // 这个会话最近一次受理的轮次，用来确认它报的历史累计
          lastTurn: t.operations.findLast((o) => o.kind === 'chat' && o.session === t.chat.thread?.id && o.turn)?.turn ?? '',
          instructions: codex.chatInstructions(op.access, !!t.repo.plain) + instructions,
          secrets: knownSecrets(),
        }) + '\n',
      )
    } else
    child.stdin.end(
      JSON.stringify(
        isRepo
          ? {
              workspace: t.repo.workspace,
              prompt: op.prompt,
              bin: op.tool.path,
              tool: op.tool.name ?? 'codex',
              model: op.tool.model ?? '',
              runDir: path.join(root, 'runs', op.id),
              env: codex.env(process.env),
              // 只供包装进程在写日志前遮蔽，不会进入 Codex 的环境变量。
              secrets: knownSecrets(),
            }
          : {
              root,
              rootId,
              repo: t.repo,
              generation: op.generation,
              kind: op.kind,
              criteria: t.criteria,
              hash: v.hash,
              fault: op.fault,
            },
      ),
    )
    handed = true
    // 开发已启动才允许并行外发。准备请求独立收尾，不等候开发交付，也不会触发正式验证。
    beginPreparation?.()
  } catch (e) {
    child.stdin.end()
    if (handed || dbError(e)) throw e
    // 进程在等任务内容，没有等到就会退出，什么都不执行。等它退出后再释放占用。
    receipt.unsent = '任务内容没有交给执行进程，没有执行 · ' + why(e)
  }
}
function wrap(fn, id) {
  // 停止新派发和迟到的状态更新。已启动进程自然收尾，原占用留给重开核实。
  if (closing) return
  try {
    fn()
  } catch (e) {
    return fail(e, id)
  }
  // 传输异常不能作为业务失败再发一次。
  send(id)
}
function recover() {
  // 重开后没有对应的在途检测。服务端可能已计费，只解除本地等待，不自动重发。
  let interruptedCheck = false
  for (const p of settings.profiles) {
    for (const item of [p, ...(p.extra ?? [])]) {
      if (item.check?.stage !== '检测中') continue
      item.check = { ok: false, at: item.check.at, stage: '结果未知', message: '上次检测中断，可能已计费。请先核对服务记录，再决定是否重新检测。' }
      interruptedCheck = true
    }
  }
  if (interruptedCheck) commitSettings()
  // 上次没来得及清理的技能副本
  copies.sweep()
  const tasks = store.all()
  // 先恢复交付工作树，避免在复验岗位核对父任务时写回旧版本。
  for (const t of tasks) {
    const interrupted = handoff.recover(t)
    const lostPreparation = preparation.recover(t)
    const lostConsult = consult.recover(t)
    if (loseReviews(t) || interrupted || lostPreparation || lostConsult) store.save(t)
    if (!t.op) refresh(t)
  }
  for (const t of tasks) {
    if (!t.op) continue
    const op = t.op
    store.own(t)
    if (!op.consumed) {
      scan(t)
      op.phase = '批准失效'
      event(t, '重启前未派发，旧许可作废')
      store.save(t, null, 'release')
    } else if (op.handoff === 'after-pid' && !op.pid) {
      scan(t)
      unstarted(t, '上次在启动执行进程时退出，这次操作没有执行')
    } else {
      op.observation = observe(t)
      scan(t)
      if (op.teamExit && !sameDelivery(t, op.teamExit)) {
        delete op.teamExit
        op.phase = '回执已失效 · 待核实'
        event(t, '重启恢复 · 版本或运行状态变化，原退出回执已失效')
      } else {
        op.phase = op.stopping ? '正在停止' : op.observation.group && !op.teamExit ? '失联 · 只读' : '重启待核实'
        event(t, op.teamExit ? '重启恢复 · 已保存退出回执，请核实进程与磁盘' : '重启恢复 · 结果未知，保留占用')
      }
      store.save(t)
    }
  }
}
// 预览展示与批准共用本地校验，避免重新检测后界面仍显示可以批准。
function agentBinding(tool) {
  const p = settings.profiles.find((x) => x.id === tool?.profile)
  if (!p) return { ok: false, reason: '模型服务已被删除，请重新预览' }
  const check = settingsStore.modelsOf(p).find((x) => x.model === tool.model)?.check
  if (p.baseUrl !== tool.baseUrl || p.keyRef !== tool.keyRef || !check?.tools || check.at !== tool.checkedAt)
    return { ok: false, reason: '模型服务的地址、模型、密钥或检测结果在预览后变了，请重新检测并预览' }
  return { ok: true, profile: p }
}
function agentTarget(tool) {
  const binding = agentBinding(tool)
  if (!binding.ok) return binding
  const p = binding.profile
  const key = profileKey(p)
  const blocked = sendingBlocked(p)
  if (blocked) return { ok: false, reason: blocked }
  if (!key) return { ok: false, reason: '模型服务的密钥不可用（未绑定或绑定主机不符）' }
  const cfg = review.config({ CORVIX_REVIEW_BASE_URL: p.baseUrl, CORVIX_REVIEW_MODEL: tool.model, CORVIX_REVIEW_API_KEY: key })
  if (!cfg.ok) return { ok: false, reason: cfg.reason }
  return { ok: true, url: cfg.url, model: tool.model, key }
}
// 预览时记下当时的角色版本和配置；批准前改选过执行者、路径或模型（哪怕又改回来），旧预览都作废。
const roleBind = (k) => (settings.rev[k] ?? '-') + ' ' + settingsStore.signature(settings, k)
const executorBind = () => roleBind('executor')
const reviewerBind = () => roleBind('reviewer') + (settings.reviewer ? '' : ' env:' + BOOT)
// 刷新只比较本地绑定，不探测 CLI 或读取钥匙串。批准时仍须完整校验实际目标。
function previewStaleReason(p) {
  // 升级前保存的预览可能仍匹配原设置修订，需在展示正文和批准入口前拦下。
  const role = p.kind === 'review' ? settings.reviewer : settings.executor
  if (legacyOfficial(settingsStore.resolve(settings, role)?.p)) return '旧版官方模型已暂停，请在账号与积分中更新授权后重新预览'
  if (p.kind === 'review') {
    if (p.bind === reviewerBind()) return
    if (!settings.reviewer && p.bind?.startsWith(roleBind('reviewer') + ' env:')) return '重启后需重新确认环境变量中的复核配置，请重新预览'
    return '复核服务配置已变化，请重新预览'
  }
  if (p.bind !== executorBind()) return '开发执行者的设置已变化，请重新预览'
  if (p.tool?.name === 'agent' && !agentBinding(p.tool).ok) return '开发模型的检测结果已变化，请重新预览'
}
// 按设置确认开发执行者可用。预览前重新检测，避免沿用过期的登录状态。
function ensureExecutor(e = settings.executor) {
  e = settingsStore.resolveCli(settings, e)
  guard(!e?.disabled, '终端智能体已停用，请先启用或更换开发执行者')
  // 执行者配置会进任务记录和子进程参数：出现已保存的密钥就拒绝（防止旧配置或手改文件绕过设置页的检查）。
  for (const v of [e?.model, e?.path]) guard(!v || !redaction.exposes(v, knownSecrets()), '执行者配置里出现了已保存的密钥，请在设置里改掉')
  if (e?.kind === 'api') {
    const x = settingsStore.resolve(settings, e)
    guard(x, '设置里选的模型服务已不存在，请重新选择开发执行者')
    const { p, model, check } = x
    guard(!legacyOfficial(p), '旧版官方模型已暂停，请在账号与积分中更新授权')
    const key = profileKey(p)
    const blocked = sendingBlocked(p)
    guard(!blocked, blocked)
    guard(key, '这个模型服务还没有绑定 API Key，或绑定时的主机与现在的地址不一致，请在设置里重新输入')
    guard(check?.ok && check?.tools, '先在设置里对“' + p.name + ' · ' + model + '”做远程检测，确认它支持工具调用后才能用内置智能体')
    // 冻结本次的接收目标：地址、模型、密钥绑定条目、检测时间。批准和派发时都要与当前设置一致。
    return {
      name: 'agent',
      path: '内置智能体',
      version: p.name + ' · ' + model,
      model,
      profile: p.id,
      baseUrl: p.baseUrl,
      host: p.host,
      keyRef: p.keyRef,
      checkedAt: check.at,
    }
  }
  guard(e?.kind !== 'invalid', '设置里原来选的开发执行者已失效，请在设置里重新选择')
  guard(e?.kind === 'cli', '请在设置里选择开发执行者')
  const blocked = sendingBlocked()
  guard(!blocked, blocked)
  if (e.tool === 'claude') {
    const d = clis_.detect('claude', process.env, e.path)
    guard(d.status !== 'missing', '未找到 Claude Code。请在设置里重新检测或手选路径')
    guard(d.status === 'runnable', 'Claude Code 尚未登录，请先在终端运行 claude auth login')
    guard(clis_.versionAtLeast(d.version, clis_.CLAUDE_MIN), 'Claude Code 版本过旧（' + d.version + '），需要 ' + clis_.CLAUDE_MIN + ' 及以上才能保证需要审批的调用被直接拒绝，请先升级')
    return { name: 'claude', cliId: e.cliId, path: d.path, version: d.version, model: e.model || '' }
  }
  const detected = codex.detect(e.path ? { ...process.env, CORVIX_CODEX_PATH: e.path } : process.env)
  // tools 只表示自动查找的默认工具。自定义路径的失败不能让其他岗位不可用。
  if (!e.path) tools = detected
  guard(detected.status !== 'missing', '未找到 Codex。请在模型与工具中检查路径')
  guard(detected.status === 'runnable', 'Codex 登录状态未知，请先在终端运行 codex login')
  return { name: 'codex', cliId: e.cliId, path: detected.path, version: detected.version, model: e.model || '' }
}
// 任务记录里的执行者名称，按本次操作保存的工具快照来写。早期任务没有快照，当时只有 Codex。
function executorName(tool) {
  return tool?.name === 'agent' ? '内置智能体' : (clis_.NAMES[tool?.name] ?? 'Codex')
}
// 实施和返工都由选定的执行者在任务工作树里执行。返工一律开新会话，提示词带上选中的问题。
function previewCodex(t, req, basis, item) {
  if (item === 'implement') {
    const tool = ensureExecutor()
    guard(!redaction.exposes(codex.prompt(t), knownSecrets()), '任务内容里出现了已保存的密钥，不能交给执行者')
    t.preview = { ...basis, id: uuid(), kind: 'implement', prompt: codex.prompt(t), tool, bind: executorBind() }
    event(t, '申请由 ' + executorName(tool) + ' 实施 · ' + tool.version)
    return
  }
  const { review: r, picked } = pickFindings(t, req, basis.hash)
  const tool = ensureExecutor()
  t.preview = {
    ...basis,
    id: uuid(),
    kind: 'rework',
    review: r.id,
    findings: picked,
    prompt: codex.reworkPrompt(t, picked),
    tool,
    bind: executorBind(),
  }
  event(t, '申请返工 · 新会话，已附所选 ' + picked.length + ' 个问题')
}
// 核对用户勾选的复核问题：必须来自当前版本的有效复核。
function pickFindings(t, req, hash) {
  const r = (t.reviews ?? []).find((x) => x.id === req.review)
  guard(r && r.status === 'done', '找不到可用的复核结果')
  guard(r.hash === hash, '这条复核属于旧版本，请先对当前版本重新复核')
  guard(Array.isArray(req.findings) && req.findings.length >= 1, '请至少勾选一个问题')
  guard(new Set(req.findings).size === req.findings.length, '勾选的问题有重复')
  // 解析时已保证同一次复核里编号唯一；这里再核一次，任何编号匹配到不止一条就拒绝。
  const picked = req.findings.map((id) => {
    const hits = r.findings.filter((f) => f.id === id)
    guard(hits.length <= 1, '复核结果里的问题编号不唯一，不能用于返工')
    return hits[0]
  })
  guard(picked.every(Boolean), '勾选的问题不在这条复核里')
  return { review: r, picked }
}
// 复核预览：按当前快照生成完整请求体，原样存进预览，供用户查看。
// 当前的复核目标：模型服务（环境变量或设置），或本机 CLI（只读）。
// bind 标明“这份配置是哪一份”：角色版本号加上实际配置（都不是密钥）。预览时记下，批准时必须相同。
function reviewerTarget() {
  const r = settingsStore.resolveCli(settings, settings.reviewer)
  const p0 = r?.kind === 'api' ? settings.profiles.find((x) => x.id === r.profile) : null
  const key = p0 && profileKey(p0)
  const blocked = sendingBlocked(p0)
  if (blocked) return { ok: false, reason: blocked }
  if (r?.disabled) return { ok: false, reason: '复核工具已停用，请先启用或更换复核者' }
  if (r?.kind === 'invalid') return { ok: false, reason: '未配置复核服务：设置里原来选的复核者已失效，请在设置里重新选择' }
  const bind = reviewerBind()
  if (!reviewFromEnv() && r?.kind === 'cli')
    for (const v of [r.model, r.path])
      if (v && redaction.exposes(v, knownSecrets())) return { ok: false, reason: '复核者配置里出现了已保存的密钥，请在设置里改掉' }
  if (!reviewFromEnv() && r?.kind === 'cli') {
    const d = clis_.detect(r.tool, process.env, r.path)
    const name = clis_.NAMES[r.tool]
    if (d.status === 'missing') return { ok: false, reason: '未配置复核服务：找不到 ' + name + '，请在设置里重新检测或手选路径' }
    if (d.status !== 'runnable')
      return {
        ok: false,
        reason: r.tool === 'claude' ? 'Claude Code 尚未登录：在终端运行 claude auth login 后再申请复核' : 'Codex 登录状态未知：在终端运行 codex login 后再申请复核',
      }
    return { ok: true, kind: 'cli', bind, tool: r.tool, bin: d.path, model: r.model || '', url: 'cli:' + r.tool + ':' + d.path, host: name + '（本机 CLI）' }
  }
  if (r?.kind === 'api') {
    if (!p0) return { ok: false, reason: '未配置复核服务：设置里选的模型服务已不存在，请重新选择' }
    if (legacyOfficial(p0)) return { ok: false, reason: '旧版官方模型已暂停，请在账号与积分中更新授权' }
    if (!key) return { ok: false, reason: '未配置复核服务：“' + p0.name + '”还没有可用的 API Key，请在设置里填写' }
  }
  const cfg = review.config(reviewEnv())
  if (!cfg.ok && !reviewFromEnv() && !r) return { ok: false, reason: '未配置复核服务：在设置里选择独立复核者，或设置 CORVIX_REVIEW_* 环境变量' }
  return { ...cfg, kind: 'api', bind }
}
// 复核请求正文：模型服务是 Chat Completions 请求体；本机 CLI 是由同一份材料拼成的提示词。
function reviewBody(cfg, built) {
  if (cfg.kind !== 'cli') return { body: built.body, bodySha: built.bodySha }
  const body = cliReview.promptFrom(built.body)
  return { body, bodySha: sha(body) }
}
function previewReview(t, req, basis) {
  const cfg = reviewerTarget()
  guard(cfg.ok, cfg.reason)
  guard(
    Array.isArray(req.files) &&
      req.files.length >= 1 &&
      req.files.length <= 200 &&
      req.files.every((f) => typeof f === 'string' && f.length <= 1024),
    '请至少选择一个文件',
  )
  const snap = snapshots.snapshot(t.repo.workspace, t.repo.baseline, t.criteria)
  guard(snap.hash === basis.hash, '版本已变化，请刷新后重新选择')
  const built = review.build({ task: t, snap, files: req.files, model: cfg.model || 'cli' })
  guard(!built.missing.length, '所选文件不在当前差异里：' + built.missing.slice(0, 3).join('、'))
  const { body, bodySha } = reviewBody(cfg, built)
  guard(!redaction.exposes(body, knownSecrets()), '所选内容里出现了已保存的密钥，已停止。请取消选择相关文件')
  t.preview = {
    ...basis,
    id: uuid(),
    kind: 'review',
    url: cfg.url,
    host: cfg.host,
    model: cfg.kind === 'cli' ? cfg.model || '工具默认' : cfg.model,
    reviewModel: cfg.model,
    bind: cfg.bind,
    cli: cfg.kind === 'cli' ? { tool: cfg.tool, path: cfg.bin, disclosure: cliReview.disclosure(cfg.tool) } : undefined,
    selected: [...req.files],
    files: built.files,
    totalBytes: cfg.kind === 'cli' ? Buffer.byteLength(body) : built.totalBytes,
    truncated: built.truncated,
    bodySha,
    body,
    cost: '未知',
  }
  event(t, '申请独立复核 · ' + cfg.host + ' · ' + built.files.length + ' 个文件 · ' + t.preview.totalBytes + ' 字节')
}
// 批准后重新生成请求体，与预览逐字节比对，一致才发送。复核不写工作树，所以不占用写入锁。
function approveReview(t, p, cmd) {
  const cfg = reviewerTarget()
  guard(cfg.ok, cfg.reason)
  guard(cfg.bind === p.bind && cfg.url === p.url && cfg.model === (p.reviewModel ?? p.model), '复核服务配置已变化，请重新预览')
  const snap = snapshots.snapshot(t.repo.workspace, t.repo.baseline, t.criteria)
  guard(snap.hash === p.hash, '许可已失效')
  const built = review.build({ task: t, snap, files: p.selected, model: cfg.model || 'cli' })
  const again = reviewBody(cfg, built)
  guard(again.body === p.body && again.bodySha === p.bodySha, '请求内容与预览不一致，已停止发送')
  guard(!redaction.exposes(p.body, knownSecrets()), '待发正文里出现了已保存的密钥，已停止发送')
  const dir = path.join(root, 'runs', 'review-' + p.id)
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, 'request.json'), p.body, { mode: 0o600, flag: 'wx' })
  } catch (e) {
    // 写了一半的文件要拿掉，否则腾出空间后再批准会被当成“已经存在”。
    if (e.code !== 'EEXIST') fs.rmSync(dir, { recursive: true, force: true })
    throw Error('复核请求没有发出，预览仍然保留 · ' + why(e))
  }
  t.reviews ??= []
  t.reviews.push({
    id: p.id,
    version: p.version,
    hash: p.hash,
    url: p.url,
    host: p.host,
    model: p.model,
    files: p.files,
    sentBytes: p.totalBytes,
    truncated: p.truncated,
    bodySha: p.bodySha,
    status: 'sending',
    ...(cfg.kind === 'cli' ? { cliId: settings.reviewer.cliId } : {}),
    at: Date.now(),
  })
  event(t, '复核请求已发送 · ' + p.host + ' · ' + p.totalBytes + ' 字节')
  store.save(t, cmd)
  log(t, 'review-sent', { review: p.id, host: p.host, bytes: p.totalBytes, bodySha: p.bodySha })
  let sending
  try {
    sending = cfg.kind === 'cli'
      ? cliReview.run({
          tool: cfg.tool,
          bin: cfg.bin,
          model: cfg.model,
          workspace: t.repo.workspace,
          scratch: path.join(dir, 'cli'),
          prompt: p.body,
          env: codex.env(process.env),
          redact: redactAll(),
        })
      : review.send({ url: p.url, body: p.body, model: p.model, env: reviewEnv() })
  } catch (e) {
    // 本机工具启动前就出错：没有发送任何内容，不能一直停在“发送中”。
    return finishReview(t.id, p.id, { status: 'failed', error: '复核工具没有启动，内容没有发出 · ' + why(e) })
  }
  sending.then((result) => {
    if (!closing) wrap(() => finishReview(t.id, p.id, result))
  })
}
const REVIEW_LABELS = { done: '复核完成', unparsed: '复核回复未能解析', failed: '复核请求失败' }
function finishReview(taskId, reviewId, result) {
  const t = store.get(taskId)
  const r = (t.reviews ?? []).find((x) => x.id === reviewId)
  if (!r || r.status !== 'sending') return
  // 复核回复可能回显任何一个已保存的密钥，不只是本次服务的：入库、留档前统一遮蔽。
  const { responseText, ...rest } = redaction.deepScrub(result, redactAll())
  Object.assign(r, rest, { ended: Date.now() })
  // 回复已经收到、可能已经计费：留档失败不能让复核一直停在“发送中”。
  let unsaved = ''
  try {
    fs.writeFileSync(path.join(root, 'runs', 'review-' + reviewId, 'response.json'), responseText ?? '', { mode: 0o600 })
  } catch (e) {
    unsaved = ' · 原始回复没有写入磁盘（' + (e.code || e.message) + '）'
  }
  const detail =
    r.status === 'done' ? ' · ' + r.findings.length + ' 个问题' : r.status === 'failed' ? ' · ' + r.error : ''
  event(t, (REVIEW_LABELS[r.status] ?? r.status) + detail + unsaved, { kind: 'review' })
  log(t, 'review-' + r.status, { review: reviewId, findings: r.findings?.length ?? null })
  store.save(t)
}
// 调度器重启时还在途的复核：请求可能已经发出并计费，但结果收不到了，如实标为未知。
function loseReviews(t) {
  let lost = false
  for (const r of t.reviews ?? [])
    if (r.status === 'sending') {
      r.status = 'unknown'
      r.error = '调度器重启时请求仍未返回，结果未知，可能已发送并计费'
      r.ended = Date.now()
      lost = true
    }
  if (lost) event(t, '复核结果未知 · 调度器重启时请求仍在途')
  return lost
}
const conditionIds = (t) => (t.type === 'repo' ? t.conditions.map((c) => c.id) : ['C1', 'C2'])
function checkWorkspace(t, alias) {
  if (t.type === 'repo') resolveWorkspace(t.repo)
  else resolve(root, t.repo, alias)
}
function text(value, max, name) {
  guard(typeof value === 'string' && value.trim().length > 0 && value.length <= max, name + '不能为空，且不超过 ' + max + ' 字')
  return value.trim()
}
// 只基于已提交的代码建工作树。源仓库有未提交改动时拒绝建任务，避免用户以为这些改动也在任务里。
function createRepoTask(req, cmd, agent, team) {
  const source = team?.source ?? (agent ? roster.sourceFor(agent) : req.item === 'chat' && opened?.plain ? openPlain(req.path) : openRepo(req.path))
  // 项目技能按源仓库启用，但复验时必须核对交付工作树内的实际内容。
  const projectSource = team?.source?.project ?? source.path
  if (agent?.skills.length) {
    const project = agent.directory ? { source: projectSource, dir: source.path } : null
    guard(!skills.stale(project, agent.skills).length, '绑定的技能已停用、移走或内容有变化，请重新核对岗位')
  }
  const plain = !!source.plain
  // 只能给界面上最近一次成功打开的那个仓库建任务；界面带了打开请求的编号时，编号也要对得上。
  guard(
    agent || (opened && opened.path === source.path && (req.openReq == null || req.openReq === opened.req)),
    '要建任务的仓库和界面上最近打开的仓库不一致，请重新打开后再建',
  )
  if (!agent) opened = { ...source, req: opened.req }
  const chat = req.item === 'chat'
  guard(
    !source.dirty || (chat && req.withoutChanges === true),
    '源仓库有 ' + source.dirtyCount + ' 处未提交改动。Corvix 只基于已提交的代码建工作树。只暂存（git add）不够：请先提交，或用 git stash 等方式移走改动，确认工作区干净后重新打开。',
  )
  // 项目对话先聊再定：标题取自第一条消息，目标和验收条件可以在对话中补写。
  const title = chat ? '新对话' : text(req.title, 80, '任务标题')
  const goal = chat ? '' : text(req.goal, 2000, '任务目标')
  const conditions = chat ? [] : readConditions(req.conditions)
  // 任务内容会原样发给执行者（包括外部模型服务）：出现任何已保存的密钥就拒绝建任务。
  guard(!redaction.exposes([title, goal, ...conditions.map((c) => c.text)].join('\n'), knownSecrets()), '任务标题、目标或验收条件里出现了已保存的密钥，请删掉后再建任务')
  guard(identity(root) === rootId, '数据目录身份已改变')
  const id = uuid()
  // 普通文件夹直接在原处只读，不建工作树；占用按对话区分，同一个文件夹可以开多个对话。
  const repo = plain
    ? { plain: true, source: projectSource, sourceId: source.id, workspace: source.path, dir: 'plain-' + id, branch: null, baseline: '' }
    : createWorkspace(source, root, id, req.baseRef ?? 'HEAD')
  const t = {
    id,
    type: 'repo',
    repo,
    title,
    goal,
    conditions,
    rev: 0,
    criteria: 1,
    events: [],
    versions: [],
    operations: [],
    evidence: [],
    decisions: [],
    reviews: [],
    changed: false,
    ...(chat ? { mode: 'chat', chat: { access: 'read', grant: null } } : {}),
  }
  if (agent) {
    t.chat.agent = { id: agent.id, version: agent.version, title: agent.name }
    t.chat.executor = agent.executor
  }
  team?.init(t)
  scan(t)
  guard(!t.issue, '工作树初始化失败 · ' + t.issue)
  const filters = source.filters?.length && '仓库配置了内容过滤程序（' + redactAll()(source.filters.slice(0, 5).join('、')).slice(0, 200) + '）。Corvix 不运行仓库自带的程序，相关文件按仓库里存的原样显示'
  event(t, plain ? '打开文件夹 · 只对话' : '创建工作树 · 分支 ' + repo.branch + ' · 基线 ' + repo.baseline.slice(0, 7))
  if (filters) event(t, filters)
  if (team?.draft) return t
  const first = agent && !agent.directory ? [] : plain ? [note(t, source.plain + '，只能对话，不能改代码。要改代码，先建仓库并提交一次，再重新打开')] : chat && source.dirty ? [note(t, '源仓库有 ' + source.dirtyCount + ' 处未提交改动，不在这个对话里。对话从提交 ' + repo.baseline.slice(0, 7) + ' 开始')] : []
  if (filters && chat && !(agent && !agent.directory)) first.push(note(t, filters))
  store.save(t, cmd, undefined, first)
  selected = id
  if (team) history = 0
  epoch++
  // 默认方式只在创建普通 Git 对话时生效。仅打开预览，重开、选回、修改设置都不启动进程。
  if (chat && !team && !agent && !plain && settings.cliCatalog.some(c => c.id === chatRole(t)?.cliId && c.openInCli)) {
    // 新对话已经创建成功。不可用的默认终端退回聊天，不能把建项目误报为失败。
    try { consoleSession.command({action:'prepare',task:id,epoch}) }
    catch (e) {
      if (e.code?.startsWith('ERR_SQLITE')) throw e
      consoleSession.unavailable(id)
    }
  }
}
const openPlain = (p) => checkpoint.openFolder(p, process.env.CORVIX_USER_HOME, path.dirname(root))
function readConditions(list) {
  guard(Array.isArray(list) && list.length >= 1 && list.length <= 10, '验收条件需要 1 到 10 条')
  return list.map((c, i) => ({ id: 'C' + (i + 1), text: text(c, 300, '验收条件') }))
}
function validateRequest(req) {
  guard(req && req.protocol === 1 && typeof req.id === 'string' && /^[a-f0-9-]{36}$/.test(req.id), '无效请求')
  guard(!Object.hasOwn(req, 'fault'), '请求不能指定测试故障')
}
function action(req) {
  validateRequest(req)
  const { type, item } = req
  if (type === 'read') return
  if (type === 'terminal') return consoleSession.command(req)
  guard(!consoleSession.busy(),'请先结束正在使用的交互终端')
  // 配置改回原值也不能重放先前的启动许可。包括停用后恢复和路径往返。
  if (consoleSession.view()) consoleSession.close()
  // 设置请求在请求摘要之前处理：请求里可能带着刚输入的密钥，不能进摘要或审计。
  if (type === 'settings') return settingsAction(req)
  const cmd = { id: req.id, digest: sha(JSON.stringify(req)) }
  const prior = store.seen(cmd.id)
  if (prior) {
    guard(prior === cmd.digest, '请求编号已被占用')
    return
  }
  // 账单核实只清除匹配的本机记录。切换会话或查看历史不应导致核实入口失效。
  if (type === 'plan-advice' && (req.action === 'cancel' || req.action === 'acknowledge')) {
    guard(!outage || req.action === 'cancel', '数据库不可用')
    return planner.action(req)
  }
  guard(req.epoch === epoch, '视图已切换')
  if (type === 'next-turn') {
    guard(!outage && !history && req.task === selected, '当前对话已切换或只读')
    return nextTurns.action(store.get(req.task), req, cmd, epoch)
  }
  if (type === 'consult') {
    guard(!outage && !history && req.task === selected, '对话已切换或不可用，不能咨询')
    return consultations.action(req, cmd, epoch)
  }
  if (type === 'parallel') {
    guard(!outage || req.action === 'close', '数据库不可用')
    return parallel.action(req)
  }
  if (type === 'handoff') {
    guard(!outage || req.action === 'close', '数据库不可用')
    guard(req.action === 'close' || !history || req.task !== selected || store.get(selected).team, '历史版本只能查阅')
    return handoffs.action(req, cmd, epoch)
  }
  if (type === 'plan-advice') {
    guard(!outage, '数据库不可用')
    if (req.source !== 'home' && req.source !== 'center') {
      guard(!history, '历史版本只能查阅，不能申请建议')
      guard((req.task ?? null) === (selected ?? null), '需求来源已切换')
    }
    return planner.action(req)
  }
  if (type === 'team') {
    guard(!outage, '数据库不可用')
    return center.action(req, cmd)
  }
  if (type === 'agent-profile') {
    guard(!outage, '数据库不可用')
    return roster.change(req, cmd, store.all())
  }
  if (type === 'agent-start') {
    guard(!outage, '数据库不可用')
    const agent = roster.available(roster.checked(req.agentId, req.agentRev))
    guard(settingsStore.role(agent.executor, settings.profiles, settings.cliCatalog), '岗位使用的工具或模型已失效，请重新编辑智能体')
    // 在创建工作树前检查服务，避免缺密钥、未通过工具检测时留下无法使用的对话。
    if (agent.executor.kind === 'cli') ensureExecutor(agent.executor)
    const target = chatTarget(null, agent.executor)
    guard(target.ok, target.reason)
    // 不采纳调用方提供的路径、执行者、权限、分支等覆盖字段。
    createRepoTask({ item: 'chat', withoutChanges: req.withoutChanges === true }, cmd, agent)
    history = 0
    return
  }
  if (type === 'select') {
    const t = store.get(req.task)
    guard(Number.isInteger(req.history) && req.history >= 0 && req.history < t.versions.length + 1)
    if (!t.op && !outage) refresh(t)
    selected = t.id
    history = req.history
    epoch++
    return
  }
  // 打开仓库和检测 Codex 只读不写，不创建任务。
  if (type === 'open-repo') {
    // 先作废上一次的结果：这次打开失败时，界面上不会留下一个仍可用来建任务的旧仓库。
    opened = null
    let found
    try {
      found = openRepo(req.path)
    } catch (e) {
      // 项目对话也能打开普通文件夹；建任务必须是 Git 仓库。
      if (req.plain !== true || !/不是 Git 仓库|还没有任何提交/.test(e.message)) throw e
      found = openPlain(req.path)
    }
    opened = { ...found, req: typeof req.id === 'string' ? req.id : null }
    tools = automaticCodex()
    return
  }
  if (type === 'detect') {
    tools = automaticCodex()
    return
  }
  guard(!history, '历史版本只读')
  guard(!outage || type === 'stop', '数据库不可用')
  if (type === 'new' && ['repo', 'chat'].includes(item)) return createRepoTask(req, cmd)
  if (type === 'new') {
    guard(['order', 'refund'].includes(item))
    guard(identity(root) === rootId && identity(root + '/samples') === sampleId, '样例目录身份已改变')
    const id = uuid()
    const repo = init(root, id)
    if (path.basename(root).startsWith('test-'))
      fs.symlinkSync(path.join('samples', id), root + '/alias-' + id)
    const t = {
      id,
      repo,
      type: item,
      title: item === 'order' ? '订单导出新增可选备注列' : '退款订单核对',
      rev: 0,
      criteria: 1,
      events: [],
      versions: [],
      operations: [],
      evidence: [],
      decisions: [],
      changed: false,
    }
    scan(t)
    guard(!t.issue, '样例初始化失败')
    event(t, '创建隔离任务 · Git 基线 ' + repo.baseline.slice(0, 7))
    store.save(t, cmd)
    selected = id
    epoch++
    return
  }
  guard(req.task === selected, '任务已切换')
  const t = store.get(selected)
  if (t.team || t.parentTeam) guard(['stop', 'verify', 'refresh', 'agent-decide'].includes(type), '协作任务请在任务中心操作')
  if (t.chat?.agent && !['stop', 'verify', 'refresh', 'agent-decide', 'reject'].includes(type)) roster.available(t.chat.agent)
  if (type === 'chat-send' || CHAT_CONFIG.includes(type)) {
    guard(t.mode === 'chat', '这不是项目对话')
    if (type === 'chat-send') {
      // 点击插话后当前轮可能先一步退出。迟到的插话没有开启下一轮的许可。
      if (t.op) return chatSteer(t, req, cmd)
      guard(!req.op && req.generation == null, '当前轮已结束，插话未发送，请核对后另行发送')
      return startChats([prepareChat(t, req)], cmd)
    }
    guard(!t.op, '对话正在运行，请等这一轮结束或先停止')
    return chatConfigure(t, req, cmd)
  }
  // refresh 只是重新读取现场，不依据界面看到的版本做决定。后台轮询可能刚好先记下新版本，不能因此报错。
  guard(req.version === t.versions.length || ['stop', 'verify', 'refresh', 'agent-decide'].includes(type), '版本已变化')
  if (type === 'agent-decide') {
    const op = t.op
    guard(op && op.id === req.op && op.generation === req.generation, '占用已改变')
    guard(op.pending && op.pending.id === req.pending, '这个请求已处理或已失效')
    guard(['approve', 'reject'].includes(req.decision), '无效的决定')
    const r = running.get(op.id)
    guard(r?.child?.stdin?.writable, executorName(op.tool) + ' 已不在运行')
    const approved = req.decision === 'approve'
    // 用最新的已知密钥现场判断，不依赖清理有没有成功：用户看到的内容被遮过，就不能批准。
    guard(!approved || !maskedPending(op), '内容里出现了已保存的密钥，无法完整显示，只能拒绝')
    guard(!approved || !op.turnInfo || op.access !== 'read' || op.pending.kind === 'limit', '只读协作不能越权执行')
    r.child.stdin.write(JSON.stringify({ decision: { id: op.pending.id, approved } }) + '\n')
    const what =
      op.pending.kind === 'patch'
        ? { files: (op.pending.files ?? []).map((f) => ({ path: f.path, action: f.action, bytes: f.bytes })) }
        : op.pending.kind === 'command'
          ? { cmd: op.pending.cmd, args: op.pending.args }
          : op.pending.kind === 'escalate'
            ? { cmd: op.pending.cmd, files: op.pending.files?.map((f) => ({ path: f.path, action: f.action })), reason: op.pending.reason }
          : { reason: op.pending.reason }
    op.decisions = [...(op.decisions ?? []), { id: op.pending.id, kind: op.pending.kind, approved, at: Date.now(), ...what }].slice(-200)
    const label = { patch: '补丁', command: '命令', conflict: '补丁冲突后继续', limit: '超限后继续', escalate: '沙箱外执行' }[op.pending.kind]
    event(t, (approved ? '已批准' : '已拒绝') + label, { op: op.id })
    log(t, 'agent-decide', { pending: op.pending.id, approved })
    delete op.pending
    store.save(t, cmd)
    return
  }
  if (type === 'stop' || type === 'verify') {
    guard(t.op && t.op.id === req.op && t.op.generation === req.generation, '占用已改变')
    if (type === 'stop') return stop(t, cmd)
    guard(!running.has(t.op.id), '原进程仍在运行')
    return reconcile(t, null, cmd)
  }
  if (type === 'refresh') {
    if (!t.op) refresh(t)
    return
  }
  if (type === 'approve' && t.op && t.op.id === req.op) {
    checkWorkspace(t, req.alias)
    store.own(t)
    log(t, 'duplicate-blocked', { alias: !!req.alias })
    return
  }
  guard(!t.op, '工作树已有占用')
  guard(!refresh(t) && req.rev === t.rev, '版本或状态已变化，请重新确认')
  const state = view(t)
  guard(!state.locked, '任务当前只读')
  const v = t.versions.at(-1)
  const basis = { version: t.versions.length, criteria: t.criteria, hash: v.hash }
  if (fault && (type === 'preview' || type === 'approve')) checkRoot(launch.profile, root)
  const p = t.preview
  const retryPreview = type === 'preview' && t.type === 'repo' && req.retry === true
  if (type === 'reject' || type === 'approve' || retryPreview) {
    guard(
      p && req.op === p.id && v.hash === p.hash && p.version === basis.version && p.criteria === t.criteria,
      '许可已失效',
    )
  }
  if (type === 'preview' && t.type === 'repo') {
    guard(['implement', 'review', 'rework'].includes(item), '不支持此操作')
    guard(t.mode !== 'chat' || item === 'review', '项目对话里请直接发消息；返工用“交回对话”')
    guard(t.conditions.length, '还没有验收条件。请先写好目标和验收条件，再申请复核')
    // 复核请求在途时不再申请新操作，避免结果回来时对不上版本。
    guard(!(t.reviews ?? []).some((r) => r.status === 'sending'), '复核请求还在进行中')
    // 只沿用原选择，重新走快照、目标和内容检查，成功后才替换旧预览。
    let selection = req
    if (retryPreview) {
      guard(item === p.kind && previewStaleReason(p), '待确认的预览已变化')
      selection = { files: p.selected, review: p.review, findings: p.findings?.map((f) => f.id) }
    }
    if (item === 'review') previewReview(t, selection, basis)
    else previewCodex(t, selection, basis, item)
  } else if (type === 'preview') {
    guard(['C1', 'C2', 'write'].includes(item))
    guard(item !== 'write' || (v.clean && !t.changed), '仅可写入干净样例一次')
    t.preview = { ...basis, id: uuid(), kind: item, patch: item === 'write' ? addition(fault) : undefined }
    event(t, '申请' + (item === 'write' ? '修改订单代码' : item + ' 本地检查'))
  } else if (type === 'reject' || type === 'approve') {
    guard(!req.alias || path.basename(root).startsWith('test-'))
    checkWorkspace(t, req.alias)
    if (type === 'approve' && p.tool?.name === 'agent') {
      const a = agentTarget(p.tool)
      guard(a.ok, a.reason)
    } else if (type === 'approve' && ['implement', 'rework'].includes(p.kind)) {
      // 预览会跨重启保留，批准时再问一次。
      const blocked = sendingBlocked()
      guard(!blocked, blocked)
    }
    // 上面先报具体原因；这里兜底，凡是改选过执行者的旧预览都作废。
    if (type === 'approve' && ['implement', 'rework'].includes(p.kind)) guard(p.bind === executorBind(), '开发执行者的设置已变化，请重新预览')
    delete t.preview
    if (type === 'reject') {
      // 请求正文和提示词不进历史，只留摘要。取消复核时不会发出任何请求。
      const { body, prompt, ...rest } = p
      t.operations.push({ ...rest, phase: '拒绝', at: Date.now() })
      event(t, '已拒绝 · ' + p.kind, { op: p.id })
    } else if (p.kind === 'review') {
      return approveReview(t, p, cmd)
    } else {
      guard(p.kind !== 'write' || (p.patch === addition(fault) && v.clean && !t.changed), '补丁或前像变化')
      t.op = { ...p, approved: Date.now(), phase: '已批准', fault }
      if (t.type !== 'repo') t.op.after = sha(base + addition(fault))
      fault = ''
      event(t, '命令已受理 · 单次批准')
      store.save(t, cmd, 'acquire')
      log(t, 'approved', { alias: !!req.alias })
      if (t.op.fault === 'approved') interrupt(t, 'approved')
      setImmediate(() => {
        if (process.connected) wrap(() => launchOp(t.id, t.op))
      })
      return
    }
  } else if (type === 'manual') {
    guard(
      conditionIds(t).includes(item) && validManual(req) && !Object.hasOwn(req, 'passed'),
      '请选择通过或不通过，并填写来源和实测依据',
    )
    t.evidence.push({
      ...basis,
      item,
      source: 'manual',
      reference: req.reference.trim(),
      verdict: req.verdict,
      note: req.note.trim(),
      at: Date.now(),
      passed: req.verdict === 'pass',
    })
    event(t, item + ' · 本机用户核实' + (req.verdict === 'pass' ? '通过' : '不通过'))
  } else if (type === 'criteria') {
    guard(t.type !== 'repo' && ['C1', 'C2'].includes(item))
    t.criteria++
    t.focus = item
    scan(t)
    event(t, '条件修订 ' + t.criteria + ' · ' + item + ' 需另附人工依据')
  } else if (type === 'accept' || type === 'risk') {
    const a = assessment(t)
    guard(type === 'accept' ? a.passed : !a.passed, '验收条件已变化')
    const label = type === 'accept' ? '已验收' : '带风险结束'
    const doing = t.plan?.find((s) => s.status === 'doing')
    guard(type === 'accept' || !doing, '分步对话里不能带风险结束。请继续修改，或调整这一步的验收条件')
    const done = commitStep(t, req)
    t.decisions.push({ ...basis, label, at: Date.now(), results: a.results })
    delete t.preview
    event(t, label)
    if (done) return store.save(t, cmd, undefined, finishStep(t, done))
  } else throw Error('不支持此操作')
  store.save(t, cmd)
}
// 技能的查看和管理、给 Codex 的副本。启动清理会用到，要在 recover 之前建好。
const skills = skillStore.create({
  root,
  home: process.env.CORVIX_USER_HOME || root,
  exposes: (s) => redaction.exposes(s, knownSecrets()),
  clean: (s) => redaction.cleaner(knownSecrets())(String(s)),
})
const copies = skillCopies.create({ root, share: skills.share, known: skills.all, log: jot })
let copiesAt = 0
const projectOf = (t) => (t?.repo?.workspace ? { source: t.repo.source ?? t.repo.workspace, dir: t.repo.workspace } : null)
function agentDirectory(dir) {
  try {
    return openRepo(dir)
  } catch (error) {
    if (!/不是 Git 仓库|还没有任何提交/.test(error.message)) throw error
    return openPlain(dir)
  }
}
const roster = agentProfiles.create({
  db: store.db, root, skills, settings: () => settings, open: agentDirectory,
  exposed: (value) => redaction.exposes(value, knownSecrets()),
})
function textDestination(role, sending) {
  const target = chatTarget(null, role, { textOnly: true })
  if (!target.ok || !sending) return target
  const { p, model } = settingsStore.resolve(settings, role)
  const key = profileKey(p)
  const cfg = review.config({ CORVIX_REVIEW_BASE_URL: p.baseUrl, CORVIX_REVIEW_MODEL: model, CORVIX_REVIEW_API_KEY: key })
  guard(cfg.ok && cfg.model === model && !redaction.exposes(cfg.url, knownSecrets()), '接收服务不可用，请核对模型配置')
  return { ...target, url: cfg.url, key }
}
const center = collaboration.create({
  destination: textDestination, finish: wrap, event,
  store, roster, text, conditions: readConditions, refresh, createTask: createRepoTask,
  // 与投影使用同一套截断密钥处理，预览被替换过的材料不得原样派发。
  exposed: (value) => !redaction.intact(value, knownSecrets()),
  target: (a) => chatTarget(null, a.executor),
  start(batch, cmd, prepare) {
    const chats = batch.map(({ work, packet, info }) => {
      work.chat.access = packet.access
      work.chat.grants = [chatTarget(work).bind]
      return prepareChat(work, { id: uuid(), text: packet.text }, info)
    })
    startChats(chats, cmd, prepare)
  },
})
const handoffs = handoff.create({
  store, roster, refresh, finish: wrap,
  unsafe: (value) => !redaction.intact(value, knownSecrets()),
  destination: textDestination,
})
function adviceDestination(role, sending) {
  const target = textDestination(role, sending)
  if (!target.ok) return target
  const { p } = settingsStore.resolve(settings, role)
  return { ...target, baseUrl: p.baseUrl }
}
const nextTurns = require('./next-turn.cjs').create({
  store, refresh, unsafe: value => !redaction.intact(value, knownSecrets()),
  target(t) {
    const dest = chatTarget(t)
    if (!dest.ok) return dest
    const p = dest.kind === 'api' && settingsStore.resolve(settings, chatRole(t))?.p
    const agent = t.chat.agent && roster.available(t.chat.agent)
    if (agent?.skills.length) guard(!skills.stale(projectOf(t), agent.skills).length, '岗位绑定技能已变化，请先重新核对岗位')
    return { ...dest, access: terminal.isText(dest.kind) ? 'read' : t.chat.access, billing: dest.billing || 'Codex 登录账户',
      base: p ? p.baseUrl : undefined, agentRev: agent?.rev, commands: agent?.commands,
      skills: agent?.skills.map(s => s.title) }
  },
  start(t, value, cmd) {
    // 只取主进程锁定的队首，不接受界面覆盖。移出队列与批准启动同一事务提交。
    const work = prepareChat(t, { id: cmd.id, text: value.text, bind: value.bind })
    guard(t.rev === value.rev && t.op.hash === value.hash, '版本已变化，请重新核对')
    t.op.fromQueue = value.item
    t.nextMessages.shift()
    t.queueRev++
    startChats([work], cmd)
  },
})
const consult = require('./consult.cjs')
const consultations = consult.create({
  store, roster, refresh, row, finish: wrap, destination: adviceDestination,
  unsafe: value => !redaction.intact(value, knownSecrets()),
})
const planner = require('./plan-advice.cjs').create({
  root, roster, finish: wrap, destination: adviceDestination,
  unsafe: value => !redaction.intact(value, knownSecrets()),
  source(key) {
    // 首页和任务中心的文字草稿没有关联任务。对话草稿只绑定来源和版本，不绑定后台事件计数。
    if (key === 'home' || key === 'center') return [key]
    guard(!history && (key === undefined || key === selected), '需求来源已切换')
    const t = selected ? store.get(selected) : undefined
    return [epoch, selected, t?.versions.length, t?.versions.at(-1)?.hash]
  },
})
const parallel = require('./parallel.cjs').create({ store, root, publish: wrap })
recover()
// 当前版本里每个文件是新增、修改还是删除。后面的层说了算：暂存后又删掉的算删除。
function fileMarks(v) {
  const out = new Map()
  for (const layer of ['已提交', '已暂存', '未暂存'])
    for (const d of v.diff.filter((x) => x.layer === layer)) {
      const head = d.text.slice(0, d.text.includes('\n@@') ? d.text.indexOf('\n@@') : 2000)
      if (/^deleted file mode/m.test(head)) out.set(d.file, '删除')
      else if (/^new file mode/m.test(head)) out.set(d.file, '新增')
      else if (out.get(d.file) !== '新增') out.set(d.file, '修改')
    }
  for (const u of v.untracked) out.set(u.file, '新增')
  return out
}
// 界面看目录和文件：只读，不改任务、不写库、不记日志，结果单独发回，不进投影。只能看当前选中的项目对话。
// 能不能显示、能不能打开都在这里判断：排除规则和模型的读取工具一致；路径（含经链接解析后的）里有已保存的密钥就不打开，
// 名称遮住。回复里不带路径，界面按请求编号对应，出错时也不会把路径带回去。
function viewFiles(req) {
  if (closing || !process.connected) return
  const out = { id: String(req.id).slice(0, 64), kind: req.kind === 'list' ? 'list' : 'read' }
  const clean = redaction.cleaner(knownSecrets())
  const hidden = (p) => clean(p) !== p
  try {
    guard(req.protocol === 1 && ['list', 'read'].includes(req.kind) && typeof req.path === 'string' && req.path.length <= 1024, '无效请求')
    guard(req.task === selected, '任务已切换')
    const t = store.get(selected)
    guard(t?.mode === 'chat', '这不是项目对话')
    guard(!hidden(req.path), '名称里有已保存的密钥，不能打开')
    resolveWorkspace(t.repo)
    const at = resolveIn(t.repo.workspace, req.path || '.')
    guard(at.ok, at.reason)
    guard(!hidden(at.rel), '名称里有已保存的密钥，不能打开')
    if (req.kind === 'list') {
      const found = browse(t.repo.workspace, req.path || '.')
      guard(!found.error, found.error)
      const marks = t.repo.plain ? new Map() : fileMarks(t.versions.at(-1))
      const dir = req.path && req.path !== '.' ? req.path + '/' : ''
      const names = new Set(found.entries.map((e) => e.name))
      // 删除的文件目录里没有了，从版本里补上；和现存的文件用同一套排除规则。
      const gone = [...marks]
        .filter(([p, k]) => k === '删除' && p.startsWith(dir) && !p.slice(dir.length).includes('/') && !names.has(p.slice(dir.length)))
        .map(([p]) => ({ name: p.slice(dir.length), type: 'gone' }))
        .filter((e) => !excludedFile(e.name) && !excludedDir(e.name))
      const changed = [...marks.keys()]
      Object.assign(out, found, {
        entries: [...found.entries, ...gone].map((e) => {
          if (hidden(e.name) || hidden(dir + e.name)) return { name: clean(e.name), type: 'hidden' }
          const mark = marks.get(dir + e.name)
          return { ...e, ...(mark ? { mark } : {}), ...(e.type === 'dir' && changed.some((p) => p.startsWith(dir + e.name + '/')) ? { touched: true } : {}) }
        }),
      })
    } else {
      const found = readFile(t.repo.workspace, req.path, undefined, undefined, Infinity)
      guard(!found.error, found.error)
      const content = clean(found.content)
      Object.assign(out, { content, lines: found.totalLines, masked: content !== found.content })
    }
  } catch (e) {
    out.error = e.code ? '读取失败 · ' + e.code : clean(e.message)
  }
  try {
    process.send({ files: out }, (e) => {
      if (e) closeIPC('callback', e)
    })
  } catch (e) {
    closeIPC('throw', e)
  }
}
// 技能请求。联网和选文件都要等，所以是异步的，单独回复。
let skillsPending = 0
async function viewSkills(req) {
  if (closing || !process.connected) return
  skillsPending++
  let out = { id: String(req.id).slice(0, 64), kind: String(req.kind).slice(0, 20) }
  try {
    guard(req.protocol === 1, '无效请求')
    guard((req.task ?? null) === (selected ?? null), '任务已切换')
    // 请求编号以我们自己的为准，不能被结果里的同名字段盖掉。
    // 名称、许可、警告、路径……全部文字在这里统一遮一遍已保存的密钥，免得漏掉哪个字段。
    let done
    if (req.kind === 'agent-list') {
      // 技能必须来自岗位明确选择的目录，不能沿用侧栏当前任务的项目技能。
      const source = req.directory ? agentDirectory(req.directory) : null
      done = await skills.handle({ kind: 'list' }, source && { source: source.path, dir: source.path })
    } else done = await skills.handle(req, selected ? projectOf(store.get(selected)) : null)
    if (['toggle', 'save', 'remove', 'update'].includes(req.kind) && pruneCopies()) done.note = '已生效，但正在运行的 Codex 手里那份副本没能删掉，会自动再试'
    out = { ...redaction.deepScrub(done, redactAll()), ...out }
  } catch (e) {
    out.error = e.code && !/[\u4e00-\u9fff]/.test(e.message) ? '操作失败 · ' + e.code : redaction.cleaner(knownSecrets())(e.message)
  } finally {
    skillsPending--
  }
  if (closing || !process.connected) return
  try {
    process.send({ skills: out }, (e) => {
      if (e) closeIPC('callback', e)
    })
  } catch (e) {
    closeIPC('throw', e)
  }
}
// 图像视频画布。和任务无关，不进投影；生成的进展主动推给界面。
let canvasPending = 0
let restoreFailed = false
function canvasBusy() {
  return restoreFailed || canvasPending > 0 || boards.running()
}
function sendCanvas(msg) {
  if (closing || !process.connected) return
  try {
    process.send({ canvasBusy: canvasBusy(), canvas: redaction.deepScrub(msg, redactAll()) }, (e) => {
      if (e) closeIPC('callback', e)
    })
  } catch (e) {
    closeIPC('throw', e)
  }
}
const boards = canvasRuns.create({
  root,
  store: canvases,
  secrets: knownSecrets,
  exposes: (s) => redaction.exposes(s, knownSecrets()),
  clean: (s) => redaction.cleaner(knownSecrets())(String(s)),
  every: launch.profile ? Number(process.env.CORVIX_MEDIA_EVERY) || undefined : undefined,
  log: jot,
  emit: (x) => sendCanvas({ event: 'run', canvas: x.id, run: x.run }),
  service(id) {
    const p = settings.profiles.find((x) => x.id === id)
    if (!p) return { ok: false, reason: '这个模型服务已经不在设置里，请重新选' }
    const key = profileKey(p)
    const blocked = sendingBlocked(p)
    if (blocked) return { ok: false, reason: blocked }
    if (!key) return { ok: false, reason: '“' + p.name + '”还没有绑定 API Key，请到设置里输入' }
    // 换了服务、地址或 Key，都算另一个接收方，要重新同意。
    return { ok: true, id: p.id, name: p.name, host: p.host, base: p.baseUrl, key, bind: crypto.createHash('sha256').update(JSON.stringify([p.id, p.baseUrl, p.keyRef, p.keyHost])).digest('hex') }
  },
})
async function viewCanvas(req) {
  if (closing || !process.connected) return
  const head = { id: String(req.id).slice(0, 64), kind: String(req.kind).slice(0, 20) }
  let reply
  canvasPending++
  try {
    guard(req.protocol === 1, '无效请求')
    if (req.kind === 'chat-catalog') {
      const ids = await require('./model-catalog.cjs').list(req, { profile: boards.connect, known: knownSecrets })
      reply = { ...head, ids }
    } else reply = { ...(await boards.handle(req)), ...head }
  } catch (e) {
    reply = { ...head, error: e.code && !/[\u4e00-\u9fff]/.test(e.message) ? '操作失败 · ' + e.code : e.message }
  } finally {
    canvasPending--
  }
  sendCanvas(reply)
}
try {
  boards.restore()
} catch (e) {
  // 画布读不了不能挡住任务和对话。
  restoreFailed = true
  jot({ event: 'canvas-restore-error', code: e.code ?? 'ERROR' })
}
// 安装前用同一条 IPC 队列做最后一次检查，页面不能直接发送内部探测命令。
process.on('message', req => {
  if (req?.type === 'terminal-detach') return wrap(()=>consoleSession.close())
  if (req?.type === 'terminal-io') return consoleSession.io(req)
  if (req?.type === 'update-idle') {
    let idle = false
    try {
      idle = !closing && !outage && !consoleSession.view() && !detectingCli && !connecting && !running.size && !checks.size && !skillsPending && !canvasBusy() &&
        require('./install-data.cjs').mayRestart({ tasks: store.all(), advice: planner.view() }, false)
    } catch { /* 读库异常时拒绝更新，不中断现有调度。 */ }
    if (process.connected) process.send({ updateIdle: req.id, idle }, e => { if (e) closeIPC('callback', e) })
    return
  }
  if (req?.type === 'settings' && ['detect','connect-agy','connect-terminal'].includes(req.action)) {
    try { validateRequest(req) } catch (e) { return fail(e, req.id) }
    if (consoleSession.busy()) return fail(Error('请先结束正在使用的交互终端'),req.id)
    consoleSession.close()
    return req.action === 'detect' ? void detectCatalog(req) : void connectTerminal(req)
  }
  if (req?.type === 'canvas') return void viewCanvas(req)
  return req?.type === 'files' ? viewFiles(req) : req?.type === 'skills' ? void viewSkills(req) : wrap(() => action(req), req.id)
})
process.once('disconnect', () => closeIPC())
// 停止超时：仍在运行、已请求停止、超过期限的真实仓库任务，标为状态未知并保留占用。
function stopTimeouts() {
  let changed = false
  for (const [opId, r] of running) {
    if (!r.task) continue
    const t = store.get(r.task)
    const op = t.op
    if (t.type !== 'repo' || op?.id !== opId || !op.stopping || op.stopTimedOut) continue
    if (Date.now() - op.stopAt < STOP_TIMEOUT) continue
    op.stopTimedOut = true
    op.phase = '状态未知 · 停止未确认'
    event(t, '停止请求已超过 ' + Math.round(STOP_TIMEOUT / 1000) + ' 秒仍未确认退出，状态未知，保留占用，请人工核实')
    log(t, 'stop-timeout')
    store.save(t)
    changed = true
  }
  return changed
}
// 并行复验不一定在当前选中的对话内。只重新核实已退出进程的回执，绝不再次派发。
function finishDraining() {
  let changed = false
  for (const [id, token] of draining) {
    const t = store.get(token.task)
    if (t.op?.id !== id || t.op.generation !== token.generation || !t.op.teamExit) {
      draining.delete(id)
      continue
    }
    const live = processes(t.op)
    if (live.group !== false || live.leader !== false || live.child !== false) continue
    reconcile(t, null)
    changed = true
  }
  return changed
}
const poll = setInterval(() => {
  if (closing || outage) return
  let changed = false
  try {
    changed = stopTimeouts()
    if (finishDraining()) changed = true
  } catch (e) {
    return fail(e)
  }
  if (copies.left() && Date.now() > copiesAt) {
    copiesAt = Date.now() + 60000
    copies.retry(new Set([...running.values()].filter((r) => r.copies).map((r) => r.task)))
  }
  // 没清理完的继续做：预写日志马上重试，其余每分钟一次。
  if (todo.keys.size && Date.now() > todo.retryAt) {
    const failed = sweepNow()
    todo.retryAt = Date.now() + (failed ? 60000 : 0)
    if (!todo.keys.size) changed = true
  }
  if (!selected) {
    if (changed) send()
    return
  }
  try {
    const t = store.get(selected)
    if (!t.op && refresh(t, false)) changed = true
    if (t.op?.observation?.group === true && !draining.has(t.op.id) && !running.has(t.op.id) && processes(t.op).group === false) {
      t.op.observation = observe(t)
      // 重启后只更新观察结果，不能靠轮询采纳回执或释放占用。
      if (t.op.teamExit) t.op.phase = '进程组已退出 · 待核实'
      else if (t.op.phase !== '回执已失效 · 待核实') t.op.phase = t.op.turnInfo ? '状态未知 · 待核实' : '重启待核实'
      event(t, '原进程组已退出，请核实磁盘')
      store.save(t)
      changed = true
    }
  } catch (e) {
    return fail(e)
  }
  if (changed) send()
}, 1200).unref()
send()
