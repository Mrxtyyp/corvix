import type { Usage } from './usage'
export type Version = {
  hash: string
  criteria: number
  focus?: string
  // 记录这个版本时的基线提交
  baseline?: string
  head: string
  ref: string
  diff: { layer: string; file: string; text: string; bytes?: number }[]
  untracked?: { file: string; bytes: number; text?: string; skipped?: string }[]
  truncated?: boolean
}
// 真实仓库任务（type: 'repo'）用到的字段。订单样例任务没有这些字段。
export type Finding = {
  id: string
  file: string
  line: number | null
  severity: 'blocker' | 'major' | 'minor'
  title: string
  detail: string
}
export type ReviewRecord = {
  id: string
  version: number
  hash: string
  url: string
  host: string
  model: string
  files: { path: string; layer: string; bytes: number; sent: number; omitted?: boolean }[]
  sentBytes: number
  truncated?: boolean
  status: 'sending' | 'done' | 'unparsed' | 'failed' | 'unknown'
  findings?: Finding[]
  raw?: string
  error?: string
  usage?: Usage | null
  at: number
  ended?: number
  stale: boolean
}
export type Tools = { status: 'missing' | 'login-unknown' | 'runnable'; path?: string; version?: string; reason?: string }
export type Opened = { path: string; branch: string | null; head: string; dirty: boolean; dirtyCount: number; req?: string | null; plain?: string }
export type Evidence = {
  item: string
  passed: boolean
  at: number
  source: string
  op?: string
  actual?: string[]
  expected?: string[]
  note?: string
  reference?: string
  legacy?: boolean
  version: number
}
export type Op = {
  decisions?: { kind: string; approved: boolean; results?: { status?: string; exit?: number }[] }[]
  id: string
  kind: string
  phase: string
  generation: number
  pid?: number
  child?: number
  observation?: { leader: boolean | null; group: boolean | null; child?: boolean | null }
  teamExit?: { version: number; hash: string }
  version: number
  patch?: string
  // 真实仓库任务
  staleReason?: string
  prompt?: string
  tool?: { path: string; version: string; name?: string; model?: string; host?: string }
  session?: string
  exit?: number | null
  toolExit?: number | null
  lastMessage?: string
  usage?: Usage
  stopping?: boolean
  approved?: number
  // 真正派发出去的时间；没派发就没有
  consumed?: number
  ended?: number
  // 项目对话：排队的插话、最近一步
  queued?: { id: string; text: string }[]
  step?: string
  // 复核预览
  url?: string
  host?: string
  model?: string
  files?: ReviewRecord['files']
  totalBytes?: number
  truncated?: boolean
  body?: string
  cost?: string
  cli?: { tool: string; path: string; disclosure: string }
  // 等待批准的内容里出现了刚保存的密钥，已被遮住，不能批准。值是那个请求的编号
  masked?: string
  // 内置智能体等待批准的补丁或命令
  pending?: {
    id: string
    // escalate：Codex 申请越出沙箱
    kind: 'patch' | 'command' | 'conflict' | 'limit' | 'escalate'
    at: number
    results?: { path?: string; status?: string; reason?: string }[]
    reason?: string
    note?: string
    turns?: number
    tokens?: number
    timeoutMs?: number
    summary?: string
    files?: { path: string; action: 'create' | 'modify' | 'delete'; bytes: number; diff: string }[]
    cmd?: string
    args?: string[]
    cwd?: string
    purpose?: string
  }
  review?: string
  findings?: Finding[]
}
// 重启或停止后，旧请求可能还在记录里。只有执行中的操作能接收决定。
export const activeApproval = (op?: Op) => op?.phase === '执行中' && !op.stopping ? op.pending : undefined

// 分步计划里的一步。
export type PlanStep = { title: string; goal: string; conditions: { id: string; text: string }[] }
export type Step = PlanStep & { id: string; status: 'todo' | 'doing' | 'done'; commit?: string | null; at?: number; until?: number }
// 项目对话里的一条记录。tool 的 call 对应 assistant 里 calls 的 id。
export type ConsultationItem = {
  id: string; agentId: string; agentRev: number; title: string; icon?: string; detail: string; billing: string
  status: 'sending' | 'unknown' | 'ready' | 'failed'; at: number; ended?: number; checked?: number
  usage?: Usage | null; summary?: string; error?: string
}
export type Consultation = { id: string; version: number; hash: string; text: string; items: ConsultationItem[] }
export type ConsultationPreview = {
  id: string; task: string; version: number; hash: string; text: string
  changed?: boolean; retry?: { batch: string; attempt: string; agentId: string }
  packets: { agentId: string; title: string; detail: string; billing: string; body: string }[]
}
export type ChatItem = {
  consult?: Consultation
  id: string
  // 属于哪一次运行
  op?: string
  kind: 'user' | 'assistant' | 'tool' | 'note' | 'summary' | 'step'
  at: number
  text: string
  tone?: string
  // note：用户改设置留下的记录，连着几条时可以合并
  setup?: boolean
  call?: string
  calls?: { id: string; name: string; args: string }[]
  // assistant：回复里带的分步计划
  plan?: { steps?: PlanStep[]; error?: string }
  // user：这条消息选用的技能名称
  skills?: string[]
  // step：Codex 执行过的命令、文件改动等
  name?: string
  title?: string
  status?: string
  exit?: number | null
  files?: { path: string; action: string }[]
}
// 正在输出的回复。编号和随后入库的那条相同
export type Live = { task: string; id: string; text: string; thinking: boolean }
// 目录和文件内容的查询结果，不在完整投影里
export type FileMark = '新增' | '修改' | '删除'
export type FileEntry = { name: string; type: 'dir' | 'file' | 'link' | 'hidden' | 'gone'; mark?: FileMark; touched?: boolean }
export type FileReply = { id: string; kind: 'list' | 'read'; error?: string; entries?: FileEntry[]; more?: number; skipped?: number; content?: string; lines?: number; masked?: boolean }
// 技能。hash 是整个文件夹内容的指纹；changed 表示启用之后内容变过
export type SkillFile = { path: string; bytes: number; exec?: boolean; script?: boolean }
export type Skill = {
  id: string
  name: string
  description: string
  origin: 'mine' | 'project'
  enabled: boolean
  changed?: boolean
  // 内容指纹还没存进磁盘，存上之前停用
  unsaved?: boolean
  linked?: boolean
  // error：不能用；closed：连内容都不能看，只有原因
  error?: string
  closed?: boolean
  warnings: string[]
  license?: string
  compatibility?: string
  tools?: string
  place: string
  files: SkillFile[]
  hash: string
  from?: { repo: string; path: string; sha: string; at: number; touched: boolean }
}
// 看过、还没装的一个技能
export type SkillItem = { path: string; name: string; description: string; files: SkillFile[]; tools?: string; license?: string; compatibility?: string; warnings: string[]; problem?: string }
// 技能请求的回复，按 kind 带不同的字段
export type SkillReply = {
  id: string
  kind: string
  error?: string
  canceled?: boolean
  list?: Skill[]
  project?: string
  path?: string
  text?: string
  body?: string
  masked?: boolean
  hash?: string
  made?: string
  token?: string
  source?: { repo: string; sha: string }
  items?: SkillItem[]
  done?: { name: string; id?: string; error?: string }[]
  same?: boolean
  sha?: string
  touched?: boolean
  changes?: { path: string; action: 'create' | 'modify' | 'delete'; diff: string; cut?: boolean; script?: boolean }[]
  kept?: string
  // 事情做完了，但有一点没记下来
  note?: string
  to?: string
  blocked?: string[]
  personal?: string[]
}
// ---------- 图像视频画布 ----------
export type CardKind = 'text' | 'image' | 'gen-image' | 'gen-video'
export type CanvasParams = { resolution?: string; aspect?: string; quality?: string; n?: number; duration?: number; audio?: boolean }
// media、pick 是画布目录里的文件名；pick 是选用的那一版，没选就用最近一次的
export type CanvasCard = { id: string; kind: CardKind; x: number; y: number; w: number; text?: string; media?: string; name?: string; profile?: string; model?: string; params?: CanvasParams; pick?: string }
export type LinkRole = 'first' | 'last' | 'ref'
export type CanvasEdge = { from: string; to: string; role?: LinkRole }
export type CanvasView = { x: number; y: number; z: number }
export type CanvasDoc = { title: string; cards: CanvasCard[]; edges: CanvasEdge[]; view: CanvasView }
export type CanvasFile = { media: string; type: string; bytes: number; w?: number; h?: number }
export type Estimate = { min: number; max: number } | null
// 一次生成。sent：服务可能已收到，可能已扣费；resumable、kept：还能接着取，不再扣费
export type CanvasRun = {
  id: string
  intent?: string
  card: string
  kind: 'image' | 'video'
  profile?: string
  model?: string
  at: number
  began?: number
  status: 'queued' | 'working' | 'done' | 'failed' | 'stopped'
  now?: string
  host: string
  service: string
  name: string
  params: CanvasParams
  prompt: string
  images: { media: string; role: LinkRole }[]
  // 视频任务在服务那边的编号
  job?: string
  estimate: Estimate
  files?: CanvasFile[]
  cost?: number | null
  seconds?: number
  error?: string
  note?: string
  sent?: boolean
  resumable?: boolean
  kept?: boolean
}
export type CanvasModel = { id: string; kind: 'image' | 'video'; name: string; resolution: string[]; aspect: string[]; quality?: string[]; count?: number; refs: { min: number; max: number }; duration?: number[]; frames?: string[]; audio?: boolean; picture?: boolean }
// 生成前核对的结果。problem：现在还不能生成的原因；hash：看到的内容，生成时要对得上
export type CanvasQuote = { card: string; prompt: string; images: { media: string; role: LinkRole }[]; host?: string; service?: string; granted?: boolean; bind?: string; model?: { id: string; name: string }; params?: CanvasParams; estimate?: Estimate; hash?: string; problem?: string }
export type CanvasBrief = { id: string; title: string; at: number; cards: number; spent: number; unknown: number; cover?: string; error?: string }
export type CanvasReply = {
  id: string
  kind: string
  lost?: boolean
  event?: 'run'
  error?: string
  canceled?: boolean
  canvas?: string
  list?: CanvasBrief[]
  doc?: CanvasDoc & { rev: number }
  runs?: CanvasRun[]
  run?: CanvasRun
  rev?: number
  pictures?: (CanvasFile & { name?: string })[]
  bad?: string[]
  models?: CanvasModel[]
  ids?: string[]
  quote?: CanvasQuote
  kept?: string
  saved?: string
}
export type ChatTarget = { ok: true; billing?: string; kind: 'api' | 'codex' | 'agy' | 'dsh' | 'claude'; cliPath?: string; name: string; host: string; model: string; bind: string; granted: boolean; previous?: { role: Role; bind: string; name: string } } | { ok: false; reason: string }
export type Job = import('./workflow-plan').Role
export type Member = { id: string; version: string; role: Job; title: string; detail: string; project: boolean; access: 'read' | 'write' }
export type FlowRecord = { round: number; at: number; version: number; hash: string }
export type Flow = {
  version: 1; title: string; nodes: import('./workflow-plan').WorkflowNode[]
  approvals: (FlowRecord & { node: string })[]
  resets: (FlowRecord & { reason: string })[]
}
export type Team = { people: Member[]; note: string; limit: number; at: number; flow?: Flow; closed?: { accepted: boolean; at: number; version: number; hash: string; content?: string }
  // 返工次数用完后，负责人写明理由、没有采纳的返工意见。
  overrules?: { at: number; round: number; version: number; hash: string; turns: string[]; reason: string }[] }
export type Turn = {
  delivered?: { hash: string; version: number }
  node?: string; skipped?: boolean
  overruled?: string // 负责人没有采纳这次返工意见的理由
  id: string; role: Job; task: string; round: number; version: number; hash: string; kind: 'dev' | 'check' | 'ask'
  active: boolean; phase: string; pending: boolean; at: number; text: string; summary?: string; verdict?: string
}
export type Preparation = {
  id: string; round: number; expired: boolean
  items: {
    role: 'qa' | 'arch'; title: string; detail: string; consumed: number; ended?: number; archived?: number
    status: 'sending' | 'ready' | 'failed' | 'unknown'; summary?: string; error?: string; usage?: Usage | null
  }[]
}
export type ReviewScope = 'retry' | 'reply' | 'first'
export type TeamView = {
  reviewGroups?: { kind: ReviewScope; roles: Job[] }[]
  roles?: Job[] // 普通协作本批将要派发的岗位，工作流使用 next。
  rows?: { id: string; status: 'blocked' | 'ready' | 'running' | 'approval' | 'retry' | 'rework' | 'done'; pending: Job[] }[]
  next?: { node: string; role: Job; retry: boolean }[]
  gate?: string; back?: boolean; write?: boolean
  // 设置变过、派发前要重新核对的岗位。next 是可以直接改用的新设置，没有就要先按 reason 处理。
  stale?: { role: Job; reason: string; next?: { title: string; detail: string; access: 'read' | 'write'; rev: number } }[]
  id: string; rev: string; label: string; status: string; round: number; turns: Turn[]
  stage: '' | 'dev' | 'repair' | 'retry' | 'check' | 'accept' | 'reply' | 'limit'
  // 返工次数已用完；disputed 是可以由负责人写明理由后不采纳的返工结论。
  capped?: boolean; disputed?: string[]
  preview?: {
    id: string; round: number; kind: 'ask' | 'dev' | 'check'
    reviewScope?: ReviewScope
    packets: { role: Job; node?: string; text: string; access: string; bytes: number }[]
    preparation?: { requests: { role: 'qa' | 'arch'; title: string; detail: string; body: string; bytes: number }[] }
  }
}
export type NextMessage = { id: string; text: string }
export type NextPreview = NextMessage & {
  item: string; task: string; version: number; name: string; model: string; host: string; base?: string
  billing: string; agent?: string; cliPath?: string; commands?: boolean; access: 'read' | 'write'; skills?: string[]; kind: 'api' | 'codex' | 'agy' | 'dsh' | 'claude'
}
export type Task = {
  nextMessages?: NextMessage[]
  nextCount?: number
  queueRev?: number
  consults?: Omit<Consultation, 'text'>[]
  handoffStatus?: import('./handoff').Status
  team?: Team
  preparations?: Preparation[]
  parentTeam?: string
  id: string
  // 项目对话；没有这个字段的是先定目标的单个任务
  mode?: 'chat'
  // executor：这个对话自己选的模型或工具；没有就跟着设置里的开发执行者
  chat?: { agent?: { id: string; version: string; title: string }; access: 'read' | 'write'; executor?: Role; grant: { bind: string; host: string; model: string; at: number } | null; unsent?: { id: string; text: string }; author?: string | null; planFrom?: string }
  plan?: Step[]
  readOnly?: boolean
  title: string
  type: string
  state: string
  goal?: string
  conditions?: { id: string; text: string }[]
  reviews?: ReviewRecord[]
  // plain：不是 Git 仓库的普通文件夹，只能对话
  // origin：任务最初的基线；分步提交后 baseline 会前移，这时才有
  repo: { plain?: boolean; baseline: string; origin?: string; source?: string; workspace?: string; branch?: string }
  rev: number
  versions: Version[]
  events: { seq: number; title: string; version: number; at: number; output?: boolean; op?: string; kind?: string; final?: boolean }[]
  evidence: Evidence[]
  decisions: { version: number; label: string; at?: number }[]
  op?: Op
  preview?: Op
  operations: Op[]
  changed: boolean
  locked: boolean
  old: boolean
  hasLegacy?: boolean
  issue?: string
  scanError?: boolean
  // text：那个版本当时的条件原文；没有就是早先没保存、无法核实
  results: { item: string; status: string; text?: string }[]
  // 看的历史版本没有保存条件：结果只是留下的核实记录，不知道当时一共几条
  lostConditions?: boolean
  passed: boolean
}
export type CliTool = 'codex' | 'claude' | 'agy' | 'dsh'
// model 不写就是这个服务的默认模型
export type Role = { kind: 'cli'; tool: CliTool; cliId?: string; path?: string; model?: string } | { kind: 'api'; profile: string; model?: string }
export type ModelCheck = { ok: boolean; tools?: boolean; at: number; stage: string; message: string }
export type Profile = {
  checkBind?: string
  id: string
  legacyOfficial?: boolean
  legacyKeyBound?: boolean
  name: string
  baseUrl: string
  model: string
  imageModel?: string
  videoModel?: string
  host: string
  keySet: boolean
  // 绑定过密钥，但现在从钥匙串读不到
  keyLocked?: boolean
  check?: ModelCheck
  // 同一个服务的其他模型
  extra?: { model: string; check?: ModelCheck }[]
}
export const modelsOf = (p: Profile) => p.model ? [{ model: p.model, check: p.check }, ...(p.extra ?? [])] : []
export type CliEntry = { id: string; tool: CliTool; path?: string; models: string[]; disabled?: boolean; link?: string; openInCli?: boolean }
export type CliStatus = Tools & { tool: CliTool; at?: number }
export type Settings = {
  theme?: 'light'
  // invalid：原来选过，但引用的服务不在了或设置损坏，要重新选
  executor: Role | { kind: 'invalid' }
  reviewer:
    | { kind: 'invalid'; origin: 'settings' }
    | (Role & { origin: 'settings' })
    | { kind: 'api'; origin: 'env'; baseUrl: string; model: string }
    | null
  // 启动命令里带的复核配置；设置里没选复核者时才用
  envReviewer: { baseUrl: string; model: string } | null
  profiles: Profile[]
  cliCatalog?: CliEntry[]
  cliBusy?: Record<string, string>
  detectingCli?: boolean
  connectingAgy?: boolean
  connecting?: string | null
  pendingDelete?: number
  // 已解绑、但还没读到过内容的旧密钥条目名：确认之前不外发
  lockedDelete?: string[]
  clis: Partial<Record<string, CliStatus>> | null
}
export type AgentProfile = {
  id: string
  rev: number
  version: string
  updatedAt: number
  enabled: boolean
  name: string
  description: string
  icon: string
  prompt: string
  executor: Role
  skills: { id: string; hash: string; title: string }[]
  directory: string
  plain: boolean
  access: 'read' | 'write'
  commands: boolean
}
export type PlanAdviceState = {
  id?: string; scope?: string; mode?: 'discuss' | 'suggest'; agentId?: string; agentRev?: number
  status: 'preview' | 'sending' | 'ready' | 'unknown' | 'failed' | 'expired' | 'blocked'
  agent?: string; service?: string; host?: string; baseUrl?: string; model?: string; billing?: string
  body?: string; summary?: string; error?: string; usage?: Usage | null
}

export type TerminalView = {
  id: string; task: string; tool: CliTool; cliId: string; model?: string; bin: string; cwd: string; project: string
  phase: 'preview' | 'running' | 'stopping' | 'ended' | 'failed'
}
export type Data = {
  terminal?: TerminalView | {task:string; id:string; phase:'unavailable'} | null
  nextPreview?: NextPreview
  consult?: ConsultationPreview
  advice?: PlanAdviceState
  parallel?: import('./parallel').ParallelReport
  handoff?: import('./handoff').Exchange
  agents?: AgentProfile[]
  teams?: TeamView[]
  selected?: string
  history: number
  epoch: number
  tasks: Task[]
  outage: string
  serial: number
  // 已知密钥的个数，变了就要重新读文件名和内容
  masks?: number
  tools?: Tools | null
  opened?: Opened | null
  settings?: Settings
  // 当前选中的对话；接收方按设置里的开发执行者给出
  chat?: { task: string; items: ChatItem[]; earlier: number; retry: boolean; retryUnknown?: string } | null
  chatTarget?: ChatTarget
}
export type Command = (type: string, extra?: Record<string, unknown>) => void
export type Model = {
  serial: number
  epoch: number
  t: Task
  v: Version
  n: number
  history: boolean
  unverified: boolean
  // failure 是任何不能操作的故障；lost 专指调度失联，这时连停止也发不出去
  failure: string
  lost: boolean
  send: Command
  locked: boolean
  results: Task['results']
  state: string
  // 当前设置的开发执行者名称，用于按钮和说明文字
  executor: string
}
declare global {
  interface Window {
    workbench: {
      platform?: string
      onTerminal?: (callback: (chunk: {id:string; text:string; offset:number})=>void) => () => void
      pickCli?: () => Promise<string | undefined>
      command: (msg: object) => void
      onCanvasFlush?: (save: () => Promise<boolean>) => () => void
      update?: (op: string, value?: unknown) => Promise<import('./updates').Update | undefined>
      onUpdate?: (receive: (state: import('./updates').Update | {open: true}) => void) => () => void
      account?: (op: string, input?: unknown) => Promise<import('./account').AccountReply>
      subscribe: (
        cb: (msg: { id?: string; data?: Data; error?: string; lost?: boolean; live?: Live; files?: FileReply; skills?: SkillReply; canvas?: CanvasReply }) => void,
      ) => () => void
    }
  }
}
// 同一条件后来又人工核实过：结论以最后一次为准，和调度器的 assessment 一致。rows 是同一条件、同一版本的记录。
export const replaced = (rows: Evidence[], e: Evidence) =>
  e.source === 'manual' && !e.legacy && rows.slice(rows.indexOf(e) + 1).some((x) => x.source === 'manual' && !x.legacy)
export const time = (at: number) => new Date(at).toTimeString().slice(0, 8)
export const items = ['C1', 'C2']
export const detail = (item: string) => (item === 'C1' ? '默认模板保持两列' : '开启后末尾追加备注')
export const summary = (item: string) =>
  item === 'C1'
    ? '分别省略开关、传入 false。表头、顺序与三笔订单逐字一致。'
    : '传入 true。核对空值、英文逗号、双引号与单元格内换行。'
