// 真实仓库任务的界面：选仓库建任务 → Codex 实施 → 选文件外发复核 → 勾选问题返工 → 过期提示 → 逐条人工验收。
// 所有写操作都先生成预览，用户在弹窗里看清楚“发给谁、发什么、在哪里改”后，单次批准才执行。
import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import {
  Bot,
  Check,
  FileCode2,
  FolderOpen,
  History,
  ListChecks,
  Play,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react'
import { diffLines, lineCount, openFirst, shown } from './diff'
import { catalog } from './model-picker'
import { hitRate, money, tokens } from './usage'
import { commandHeader } from './command'
import { reviewOf } from './panes'
import { Badge, Modal } from './views'
import { activeApproval, time, type Command, type Data, type Finding, type Model, type ReviewRecord, type Task } from './model'
import * as pick from './open-request'
import { profileLabel } from './model-picker'

const SEVERITY: Record<Finding['severity'], string> = { blocker: '阻断', major: '主要', minor: '建议' }
const REVIEW_STATUS: Record<ReviewRecord['status'], string> = {
  sending: '复核中',
  done: '复核完成',
  unparsed: '未能解析',
  failed: '请求失败',
  unknown: '结果未知',
}
// 大于 1 KB 时同时给出精确字节数，方便和预览里的 totalBytes 核对。
const kb = (n: number) => (n < 1024 ? n + ' B' : (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB（' + n + ' 字节）')
// 早先的版本没有保存条件原文，之后条件又改过：不拿现在的文字去配旧结论。
export const LOST = '原条件无法核实，也没有找到核实记录。'
export const NO_TEXT = '当时的条件原文没有保存，无法核实'
const conditionText = (t: Task, id: string) => t.conditions?.find((c) => c.id === id)?.text ?? ''

// ---------- 选仓库 ----------

// 选择并打开一个本地仓库，新建任务和项目对话共用。
export function PickRepo({ data, send, sel, setSel, title, plain, known, blocked, children }: { known?: boolean; blocked?: boolean; data: Data; send: Command; sel: pick.Selection; setSel: Dispatch<SetStateAction<pick.Selection>>; title: string; plain?: boolean; children?: ReactNode }) {
  const path = sel.path
  const opened = pick.current(sel, data.opened)
  // 这次请求的结果回来时，把输入框规范成仓库的真实路径。
  useEffect(() => {
    setSel((s) => pick.adopt(s, data.opened))
  }, [data.opened?.req, data.opened?.path])
  const ask = (type: string, extra: Record<string, unknown> = {}) => {
    const id = crypto.randomUUID()
    setSel((s) => pick.ask(s, id))
    // plain：允许打开不是 Git 仓库的文件夹（只用于项目对话）。
    send(type, { id, ...extra, ...(plain ? { plain: true } : {}) })
  }
  return (
    <section className="form">
      <h3>
        <FolderOpen />
        {title}
      </h3>
      <div className="row">
        <button disabled={blocked} onClick={() => ask('pick-repo')}>
          <FolderOpen />
          {plain ? '选择文件夹…' : '选择仓库…'}
        </button>
        <input
          className="grow"
          aria-label={plain ? '文件夹路径' : '仓库路径'}
          placeholder={plain ? '或者粘贴文件夹的绝对路径' : '或者粘贴仓库根目录的绝对路径'}
          value={path}
          readOnly={blocked}
          onChange={(e) => setSel((s) => pick.edit(s, e.target.value))}
        />
        <button disabled={blocked || !path.trim()} onClick={() => ask('open-repo', { path: path.trim() })}>
          打开
        </button>
      </div>
      {!blocked && sel.asked && !opened && <p className="muted">等待打开结果。取消了选择或打开失败时，请重新选择或粘贴路径后打开。</p>}
      {!blocked && !known && !sel.asked && !!path.trim() && <p className="conflict">请点“打开”核对这个仓库后再继续。</p>}
      {opened && (
        <dl>
          <dt>{opened.plain ? '文件夹' : '仓库'}</dt>
          <dd>
            <code>{opened.path}</code>
          </dd>
          {opened.plain ? (
            <>
              <dt>类型</dt>
              <dd>
                <Badge text="普通文件夹 · 只能对话" />
              </dd>
            </>
          ) : (
            <>
              <dt>分支</dt>
              <dd>
                {opened.branch ?? '分离 HEAD'} @ <code>{opened.head.slice(0, 7)}</code>
              </dd>
            </>
          )}
          {!opened.plain && <dt>工作区</dt>}
          {!opened.plain && <dd>{opened.dirty ? <Badge text={'有 ' + opened.dirtyCount + ' 处未提交改动'} /> : <Badge text="干净" />}</dd>}
        </dl>
      )}
      {children}
    </section>
  )
}

// ---------- 新建任务 ----------

export function NewTask({ data, send, close, pending, blocked, notice }: pick.ProjectProps) {
  // 路径输入和打开请求的规则见 open-request.ts：手动编辑会作废正在等待或已返回的打开结果。
  const [sel, setSel] = useState(() => pick.initial(data.opened?.path ?? ''))
  const [title, setTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [conditions, setConditions] = useState<string[]>([''])
  const { tools, manual } = codexCheck(data)
  const failed = tools?.status === 'missing' && tools.reason === '无法运行'
  const opened = pick.current(sel, data.opened)
  const filled = conditions.map((c) => c.trim()).filter(Boolean)
  // 保留粘贴的尾部约束，不能把截短后的目标或验收条件交给执行者。
  const titleLong = title.length > 80
  const goalLong = goal.length > 2000
  const over = conditions.flatMap((c, i) => c.length > 300 ? ['C' + (i + 1)] : [])
  const limits = [titleLong && '标题最多 80 字', goalLong && '目标最多 2000 字',
    over.length > 0 && '验收条件 ' + over.join('、') + ' 每条最多 300 字'].filter(Boolean)
  const invalid = (bad: boolean) => bad ? { 'aria-invalid': true, 'aria-describedby': 'new-task-limit' } : {}
  const ready = !limits.length && pick.canCreate(sel, data.opened) && !!title.trim() && !!goal.trim() &&
    filled.length >= 1 && filled.length <= 10
  return (
    <Modal title="新建任务" close={close}>
      <PickRepo data={data} send={send} sel={sel} setSel={setSel} blocked={blocked} title="1 · 选择本地 Git 仓库">
        {opened?.dirty && (
          <p className="conflict">
            Corvix 只基于已提交的代码建任务工作树。请先在源仓库提交这些改动，或用 git stash 等方式移走，让工作区恢复干净，再重新打开。建好之后，你在源仓库继续改代码不影响任务。
          </p>
        )}
      </PickRepo>
      <fieldset disabled={blocked} className="form executor-check">
        <h3>
          <Bot />
          执行者 · {executorLabel(data)}
        </h3>
        {data.settings && data.settings.executor.kind === 'cli' && data.settings.executor.tool === 'codex' ? (
        <>
        <div className="row">
          {!tools ? (
            <Badge text="未检测" />
          ) : tools.status === 'runnable' ? (
            <Badge text={tools.version ? '可运行 · ' + tools.version : '可运行'} />
          ) : tools.status === 'login-unknown' ? (
            <Badge text="已安装 · 登录未知" />
          ) : failed ? (
            <Badge text="Codex 无法运行" />
          ) : (
            <Badge text="未找到 Codex" />
          )}
          {manual ? (
            <button className="end" onClick={() => send('settings', { action: 'detect' })}>检测全部本机 CLI</button>
          ) : (
            <button className="end" onClick={() => send('detect')}>重新检测</button>
          )}
        </div>
        {tools?.status === 'login-unknown' && <p className="muted">{manual ? '请先确认手选路径下的 Codex 已登录。' : '请先在终端运行 codex login。'}建任务不受影响，申请实施时会再检测一次。</p>}
        {failed && <p className="muted">已找到 Codex，但读取版本失败。请在“模型与工具”里检查可执行文件路径。</p>}
        {tools?.status === 'missing' && !failed && <p className="muted">{manual ? '请在“模型与工具”里检查 Codex 的手选路径和执行权限。' : '没找到 Codex。安装 ChatGPT 桌面应用自带的 Codex，或设置 CORVIX_CODEX_PATH。'}</p>}
        </>
        ) : (
          <p className="muted">执行者在“设置”里选择和检测；申请实施时会再检测一次。</p>
        )}
      </fieldset>
      <section className="form">
        <h3>
          <ListChecks />
          2 · 任务目标与验收条件
        </h3>
        <label className="field">
          标题
          <input readOnly={blocked} value={title} {...invalid(titleLong)} placeholder="一句话说明要做什么" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          目标
          <textarea
            value={goal}
            readOnly={blocked}
            {...invalid(goalLong)}
            placeholder="写清需求和约束，执行者会原样收到"
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>
        <fieldset className="conditions">
          <legend>验收条件（1 到 10 条，每条一句话，验收时逐条人工核实）</legend>
          {conditions.map((c, i) => (
            <div className="row" key={i}>
              <code className="accent">C{i + 1}</code>
              <input
                className="grow"
                aria-label={'验收条件 C' + (i + 1)}
                readOnly={blocked}
                value={c}
                {...invalid(c.length > 300)}
                onChange={(e) => setConditions(conditions.map((x, k) => (k === i ? e.target.value : x)))}
              />
              <button
                className="quiet"
                aria-label={'删除 C' + (i + 1)}
                disabled={blocked || conditions.length === 1}
                onClick={() => setConditions(conditions.filter((_, k) => k !== i))}
              >
                <Trash2 />
              </button>
            </div>
          ))}
          <button disabled={blocked || conditions.length >= 10} onClick={() => setConditions([...conditions, ''])}>
            <Plus />
            添加条件
          </button>
        </fieldset>
      </section>
      {limits.length > 0 && <p className="conflict" id="new-task-limit" role="alert">{limits.join('，')}。请缩短后再创建。</p>}
      {notice && <p role="alert">{notice}</p>}
      <div className="actions">
        <button disabled={pending} onClick={close}>取消</button>
        <button
          className="primary"
          disabled={blocked || !ready}
          onClick={() => {
            send('new', {
              item: 'repo',
              path: opened!.path,
              openReq: opened!.req,
              title: title.trim(),
              goal: goal.trim(),
              conditions: filled,
            })
          }}
        >
          <Plus />
          {pending ? '正在创建…' : '建立任务工作树'}
        </button>
      </div>
      <p className="muted">会在源仓库登记一个 corvix/ 开头的分支和一个工作树，不改动源仓库里的任何文件。</p>
    </Modal>
  )
}

// ---------- 执行 ----------

function Brief({ t }: { t: Task }) {
  return (
    <article className="brief">
      <h3>
        <FileCode2 />
        任务目标
      </h3>
      <p>{t.goal}</p>
      <ol className="plain">
        {t.conditions?.map((c) => (
          <li key={c.id}>
            <code className="accent">{c.id}</code> {c.text}
          </li>
        ))}
      </ol>
    </article>
  )
}

const OUTPUT_PREFIX: Record<string, string> = {
  message: '执行者',
  command: '命令',
  usage: '用量',
  error: '错误',
  session: '会话',
  stop: '停止',
  status: '进程',
  turn: '执行',
  'file-change': '文件',
  unknown: '原始',
}

function Events({ t, n, history }: Pick<Model, 't' | 'n' | 'history'>) {
  const events = t.events.filter((e) => !history || e.version === n)
  const timeline = useRef<HTMLDivElement>(null)
  const output = useRef<HTMLPreElement>(null)
  useEffect(() => {
    for (const el of [timeline.current, output.current]) if (el) el.scrollTop = el.scrollHeight
  }, [events.length])
  const out = events.filter((e) => e.output)
  return (
    <>
      <article>
        <h3>
          <History />
          任务记录 <span className="end small">按发生顺序</span>
        </h3>
        <div ref={timeline} className="timeline">
          {events
            .filter((e) => !e.output)
            .map((e) => (
              <div className="event" key={e.seq}>
                <time>{time(e.at)}</time>
                <span>{e.title}</span>
                <code className="end">v1.{e.version}</code>
              </div>
            ))}
        </div>
      </article>
      <article>
        <h3>
          <Terminal />
          执行输出 <span className="end small">实时 · 只读</span>
        </h3>
        <pre ref={output} className="console">
          {out.length
            ? out.map((e) => (
                <div key={e.seq} className={'out ' + (e.kind ?? '') + (e.final ? ' final' : '')}>
                  <time>{time(e.at)}</time>
                  <b>{OUTPUT_PREFIX[e.kind ?? ''] ?? '输出'}</b>
                  <span>{e.title}</span>
                </div>
              ))
            : '还没有输出'}
        </pre>
      </article>
    </>
  )
}

function lastRun(t: Task) {
  return [...t.operations].reverse().find((o) => (o.kind === 'implement' || o.kind === 'rework') && o.ended)
}

// 刚请求停止时仍由调度器收尾。重开或人工核实后留下观察记录，不能只等自动退出。
// 如果来不及收到撤回通知，旧审批也已失效。只调整窗口使用的副本，保留核实所需的编号。
export function taskForDisplay(t: Task): Task {
  const op = t.op
  if (op?.phase !== '正在停止') return t
  const phase = op.observation ? '停止后待核实' : op.phase
  return { ...t, state: phase, op: { ...op, phase, pending: undefined } }
}

export function RunActions({ m }: { m: Model }) {
  const { t, history, locked, send, failure } = m
  if (history || m.lost) return null
  const op = t.op
  if (op) {
    const unknown = /状态未知|失联|待核实/.test(op.phase)
    const exited = op.observation?.leader === false && op.observation.child === false
    return (
      <>
        {unknown && (
          <p className="conflict">
            {op.phase}。{op.teamExit ? '本轮退出回执已保存，核实后会检查版本是否一致。' : '占用会一直保留。'}请先在“活动监视器”里确认进程 {op.pid ?? '（未知）'} 及其子进程都已退出，再点“核实进程与磁盘”。
          </p>
        )}
        <div className="actions inline">
          <button disabled={!!failure} onClick={() => send('verify')}>
            <ShieldCheck />
            核实进程与磁盘
          </button>
          {op.pid && !op.stopping && !op.teamExit && !exited && (
            <button className="red" onClick={() => send('stop')}>
              <Square />
              请求停止
            </button>
          )}
        </div>
      </>
    )
  }
  if (locked) return null
  const run = lastRun(t)
  return (
    <div className="actions inline">
      <button className="primary" onClick={() => send('preview', { item: 'implement' })}>
        <Play />
        {run ? '让 ' + m.executor + ' 继续实施' : '由 ' + m.executor + ' 实施'}
      </button>
    </div>
  )
}


// 执行者说明按本次操作记下的工具快照生成，不跟随后来的设置变化。
type ToolSnap = { name?: string; model?: string } | undefined
const toolName = (tool: ToolSnap) => (tool?.name === 'claude' ? 'Claude Code' : tool?.name === 'agent' ? '内置智能体' : 'Codex')
function toolPermission(tool: ToolSnap): string {
  if (tool?.name === 'claude')
    return '只请求 Read、Edit、Write、Glob、Grep 五个内置工具，不含命令工具；编辑自动批准（acceptEdits 只对工作目录内自动批准），需要审批的调用直接拒绝；不提交、不推送。这不是操作系统级沙箱：组织的托管策略、额外工作目录可能放宽限制'
  if (tool?.name === 'agent') return '读取限于任务工作树；每个补丁、每条命令都要你逐次批准；不提交、不推送'
  return 'workspace-write 沙箱 · 不提交 · 不推送 · 不跳过任何确认'
}
function toolCost(tool: ToolSnap): string {
  if (tool?.name === 'claude') return '使用你自己的 Claude Code 登录，用量计入你的 Claude 订阅或 API 账户'
  if (tool?.name === 'agent') return '按所选模型服务计费，费用未知'
  return '使用你自己的 Codex 登录，用量计入你的订阅'
}
function RunSummary({ t }: { t: Task }) {
  const run = lastRun(t)
  if (!run) return null
  const hit = hitRate([run.usage])
  const cost = money(run.usage)
  return (
    <article>
      <h3>
        <Bot />
        最近一次{run.kind === 'rework' ? '返工' : '实施'} <span className="end" />
        <Badge text={run.phase} />
      </h3>
      <dl>
        <dt>退出码</dt>
        <dd>
          {toolName(run.tool)} {run.toolExit ?? '未知'} · 包装进程 {run.exit ?? '未知'}
        </dd>
        <dt>会话</dt>
        <dd>
          <code>{run.session ?? '未知'}</code>
        </dd>
        <dt>用量</dt>
        <dd>
          {run.usage ? `输入 ${tokens(run.usage.input, run.usage.estimated)}${hit ? '（缓存命中 ' + hit + '）' : ''} · 输出 ${tokens(run.usage.output, run.usage.estimated)} tokens` : '未知'}
          {cost && (
            <>
              {' · '}
              <span title={cost.title}>{cost.text}</span>
            </>
          )}
          {!(cost && run.tool?.name === 'agent') && <span className="muted"> · {toolCost(run.tool)}</span>}
        </dd>
      </dl>
      {run.lastMessage && (
        <>
          <p className="muted">{toolName(run.tool)} 的最后一条说明（它的自述，不等于验收通过）：</p>
          <pre className="console short">{run.lastMessage}</pre>
        </>
      )}
    </article>
  )
}

// ---------- 差异与复核 ----------

type Expansion = { open: boolean; change: (open: boolean) => void }

// 每层独立筛选和分页。只切换可见范围，复核选择仍按完整路径管理。
const PAGE_SIZE = 250
function ChangeRows<T extends { file: string }>({ layer, rows, selected, opened, children }: {
  layer: string; rows: T[]; selected?: Set<string>; opened: Set<string>
  children: (row: T, expansion: Expansion) => ReactNode
}) {
  const [query, search] = useState('')
  const [page, show] = useState(0)
  const [onlySelected, restrict] = useState(false)
  const [expanded, remember] = useState(() => new Map<string, boolean>())
  const large = rows.length > PAGE_SIZE
  const checked = (row: T) => selected?.has(row.file)
  const picked = large && selected ? rows.filter(checked) : []
  const pool = large && selected && onlySelected ? picked : rows
  const word = large ? query.toLowerCase() : ''
  const matches = word ? pool.filter(row => row.file.toLowerCase().includes(word)) : pool
  const pages = Math.ceil(matches.length / PAGE_SIZE)
  const current = Math.max(0, Math.min(page, pages - 1))
  const visible = matches.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE)
  const hidden = picked.length ? picked.length - visible.filter(checked).length : 0
  return <>
    {large && <div className="change-range">
      <input type="text" aria-label={'筛选' + layer + '路径'} placeholder="按路径筛选" value={query}
        onChange={e => { search(e.target.value); show(0) }} />
      {pages > 1 && <select aria-label={layer + '显示范围'} value={current} onChange={e => show(Number(e.target.value))}>
        {Array.from({ length: pages }, (_, i) => <option value={i} key={i}>
          {i * PAGE_SIZE + 1}–{Math.min(matches.length, (i + 1) * PAGE_SIZE)}
        </option>)}
      </select>}
      <div className="row small">
        <span role="status">
          {matches.length ? '匹配 ' + matches.length + ' 个文件' : '没有匹配的路径'}
          {hidden > 0 && ' · 已选中 ' + hidden + ' 个未显示的文件'}
        </span>
        {selected && <label className="end">
          <input type="checkbox" aria-label={'只看已选' + layer} checked={onlySelected}
            onChange={e => { restrict(e.target.checked); show(0) }} />只看已选
        </label>}
      </div>
    </div>}
    {visible.map(row => children(row, {
      open: expanded.get(row.file) ?? opened.has(layer + row.file),
      change: value => remember(old => new Map(old).set(row.file, value)),
    }))}
  </>
}

// 折叠时只保留原生摘要和复核勾选，展开后再构造逐行正文。
function ChangeDetails({ open, change, text, skipped, children }: Expansion & { text?: string; skipped?: string; children: ReactNode }) {
  const body = useMemo(() => {
    if (!open) return null
    if (text) return <DiffBlock text={text} />
    return <p className="muted">{skipped || '没有可显示的差异正文'}</p>
  }, [open, text, skipped])
  return (
    <details open={open} onToggle={(e) => { if (open !== e.currentTarget.open) change(e.currentTarget.open) }}>
      {children}
      {body}
    </details>
  )
}

function DiffBlock({ text }: { text: string }) {
  return (
    <pre className="diff">
      {shown(diffLines(text)).map(([line, kind], i) => (
        <div className={kind} key={i}>
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}

const LAYERS = ['已提交', '已暂存', '未暂存']
function Changes({ m, selected, toggle }: { m: Model; selected: Set<string>; toggle: (p: string) => void }) {
  const { v, history, locked } = m
  const pick = !history && !locked && !m.unverified
  const untracked = v.untracked ?? []
  const opened = useMemo(
    () => openFirst([...LAYERS.flatMap((l) => v.diff.filter((e) => e.layer === l).map((e): [string, string] => [l + e.file, e.text])), ...untracked.map((u): [string, string] => ['新文件' + u.file, u.text ?? ''])]),
    [v.hash],
  )
  return (
    <>
      {LAYERS.map((layer) => {
        const rows = v.diff.filter((e) => e.layer === layer)
        if (!rows.length) return null
        return (
          <section className="layer" key={layer}>
            <h3>
              {layer}
              <span className="count">{rows.length}</span>
            </h3>
            <ChangeRows key={v.hash} layer={layer} rows={rows} opened={opened}
              selected={pick ? selected : undefined}>{(row, expansion) => (
              <ChangeDetails key={row.file} {...expansion} text={row.text}>
                <summary>
                  {pick && (
                    <input
                      type="checkbox"
                      aria-label={'纳入复核 ' + row.file}
                      checked={selected.has(row.file)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggle(row.file)}
                    />
                  )}
                  <code title={row.file}>{row.file}</code>
                  {pick && row.file.length > 1024 && <span className="small conflict">路径过长</span>}
                  <span className="end small">{lineCount(row.text)}</span>
                </summary>
              </ChangeDetails>
            )}</ChangeRows>
          </section>
        )
      })}
      {untracked.length > 0 && (
      <section className="layer">
        <h3>
          新文件
          <span className="count">{untracked.length}</span>
          <span className="end small">默认不纳入复核</span>
        </h3>
        <ChangeRows key={v.hash} layer="新文件" rows={untracked} opened={opened}
          selected={pick ? selected : undefined}>{(u, expansion) => (
          <ChangeDetails key={u.file} {...expansion} text={u.text}
            skipped={u.text ? undefined : (u.skipped || '没有可显示的差异正文') + '，不能纳入复核。'}>
            <summary>
              {pick && (
                <input
                  type="checkbox"
                  aria-label={'纳入复核 ' + u.file}
                  disabled={!u.text}
                  checked={selected.has(u.file)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => toggle(u.file)}
                />
              )}
              <code title={u.file}>{u.file}</code>
              {pick && u.file.length > 1024 && <span className="small conflict">路径过长</span>}
              <span className="end small">{u.skipped ?? kb(u.bytes)}</span>
            </summary>
          </ChangeDetails>
        )}</ChangeRows>
      </section>
      )}
      {v.truncated && <p className="muted">差异较大，这里只显示前 2 MB。版本判断按完整内容计算。</p>}
    </>
  )
}

// 同一文件可能同时有已暂存和未暂存等多份差异，超出正文预算的条目仍在清单里。
function reviewScope(files: ReviewRecord['files']) {
  const count = new Set(files.map(f => f.path)).size
  const omitted = files.filter(f => f.omitted).length
  return '已选 ' + count + ' 个文件 · ' + files.length + ' 份差异' + (omitted ? '，其中 ' + omitted + ' 份未纳入正文' : '')
}

function ReviewCard({ m, r, go }: { m: Model; r: ReviewRecord; go: (i: number) => void }) {
  const hit = hitRate([r.usage])
  const cost = money(r.usage)
  const chat = m.t.mode === 'chat'
  const [picked, setPicked] = useState<string[]>([])
  const usable = r.status === 'done' && !r.stale && !m.locked && !m.history && !!r.findings?.length
  const own = reviewOf(m, r)
  const label = own ? (m.history ? '属于本版 v1.' + m.n : '当前版本') : '属于 v1.' + r.version + ' · 不是当前所看版本'
  return (
    <article className={'review ' + (own && !m.history ? '' : 'stale')}>
      <h3>
        <ShieldCheck />
        独立复核 · {r.model}
        <span className="end" />
        <Badge text={REVIEW_STATUS[r.status]} />
        <Badge text={label} />
      </h3>
      <p className="muted">
        {time(r.at)} 发往 {r.host} · {reviewScope(r.files)} · 请求 {kb(r.sentBytes)}
        {r.truncated && ' · 部分内容已截断'}
        {r.usage && ` · 输入 ${tokens(r.usage.input)}，输出 ${tokens(r.usage.output)} tokens`}
        {hit && ' · 缓存命中 ' + hit} · {cost ? <span title={cost.title}>{cost.text}</span> : '金额未知'}
      </p>
      {r.status === 'done' && !r.findings?.length && <p>没有发现问题。</p>}
      {r.status === 'done' &&
        r.findings?.map((f) => (
          <label className={'finding ' + f.severity} key={f.id}>
            {usable && (
              <input
                type="checkbox"
                checked={picked.includes(f.id)}
                onChange={() => setPicked(picked.includes(f.id) ? picked.filter((x) => x !== f.id) : [...picked, f.id])}
              />
            )}
            <span className="sev">{SEVERITY[f.severity]}</span>
            <span className="body">
              <strong>
                {f.id} · {f.title}
              </strong>
              <code>
                {f.file}
                {f.line ? ':' + f.line : ''}
              </code>
              <span>{f.detail}</span>
            </span>
          </label>
        ))}
      {r.status === 'unparsed' && (
        <>
          <p className="conflict">回复不是规定的问题列表格式，不能用于返工。下面是原文（已抹掉密钥）：</p>
          <pre className="console short">{r.raw}</pre>
        </>
      )}
      {(r.status === 'failed' || r.status === 'unknown') && <p className="conflict">{r.error}</p>}
      {r.status === 'sending' && <p className="muted">请求已发出，等待回复。期间不能申请新操作。</p>}
      {usable && (
        <div className="actions">
          <button
            className="primary"
            disabled={!picked.length}
            onClick={() => {
              if (!chat) return m.send('preview', { item: 'rework', review: r.id, findings: picked })
              m.send('chat-send', { review: r.id, findings: picked })
              go(0)
            }}
          >
            <RotateCcw />
            {chat ? '交回对话修改' : '发回 ' + m.executor + ' 返工'}（已选 {picked.length} 个）
          </button>
        </div>
      )}
      {r.stale && r.status === 'done' && <p className="muted">代码已经变了，这条复核只能查看，不能用来返工。</p>}
    </article>
  )
}

// 所看版本的基线。早先的版本没有保存；任务从没换过基线时，现在的就是当时的。
export const baselineOf = ({ t, v, history }: Model) => (history ? v.baseline ?? (t.repo.origin ? undefined : t.repo.baseline) : t.repo.baseline)

// 与 previewReview 和主进程接收上限一致。不自动删减用户选择，也不拆成多次复核。
function reviewLimit(m: Model, selected: Set<string>) {
  if (selected.size > 200) return '一次最多复核 200 个文件，请减少勾选。'
  const files = [...selected]
  if (files.some(file => file.length > 1024)) return '所选文件中有路径超过 1024 个字符，请取消勾选该文件。'
  // 发送时的 UUID 固定为 36 个字符。引号和反斜杠要按实际转义后的长度计入。
  const header = commandHeader(m.t, m.epoch, '0'.repeat(36), 'preview')
  if (JSON.stringify({ ...header, item: 'review', files }).length > 8192) return '所选文件的路径合计过长，请减少勾选。'
  return ''
}

// 右栏“变更”：看差异，选好文件申请复核。
export function ChangesPane({ m, go }: { m: Model; go: (i: number) => void }) {
  const { t, v } = m
  // 默认勾选已跟踪文件的改动，新文件默认不选。版本一变就重置。
  const initial = useMemo(() => new Set(v.diff.map((d) => d.file)), [v.hash])
  const [selected, setSelected] = useState<Set<string>>(initial)
  useEffect(() => setSelected(initial), [initial])
  const toggle = (p: string) => {
    const next = new Set(selected)
    if (next.has(p)) next.delete(p)
    else next.add(p)
    setSelected(next)
  }
  const reviews = t.reviews ?? []
  const sending = reviews.some((r) => r.status === 'sending')
  const own = reviews.filter((r) => reviewOf(m, r))
  const ready = !!t.conditions?.length
  const canReview = !m.history && !m.locked && !m.unverified && !sending && ready
  const limit = canReview && selected.size ? reviewLimit(m, selected) : ''
  return (
    <div className="pane-body">
      <div className="row">
        <h2>{m.history ? '历史变更 v1.' + m.n : '变更'}</h2>
        <code className="end">
          {baselineOf(m)?.slice(0, 7) ?? '基线没有记录'} → {v.head.slice(0, 7)}
        </code>
      </div>
      {m.unverified ? (
        <article>
          <h3>当前变更无法核实</h3>
          <p>{m.failure || t.issue?.replace(/^当前变更无法核实 · /, '')}</p>
        </article>
      ) : (
        <Changes m={m} selected={selected} toggle={toggle} />
      )}
      {!ready && !m.history && <p className="conflict">还没有验收条件。先在“概况”里写好目标和验收条件，再申请复核。</p>}
      {own.length > 0 && (
        <p className="muted">
          这一版已有 {own.length} 次复核。
          <button className="link" onClick={() => go(3)}>
            查看复核意见
          </button>
        </p>
      )}
      {canReview && (
        <div className="actions">
          {limit && <p className="conflict" role="alert">{limit}</p>}
          <button aria-label="清空复核选择" disabled={!selected.size} onClick={() => setSelected(new Set())}>清空选择</button>
          <button className="primary" disabled={!selected.size || !!limit} onClick={() => m.send('preview', { item: 'review', files: [...selected] })}>
            <Send />
            申请独立复核（{selected.size} 个文件）
          </button>
        </div>
      )}
    </div>
  )
}

// 右栏“复核”：意见按所看的版本对齐。其他版本的复核单独分区，只在当前版本页列出，历史页不混入。
export function ReviewsPane({ m, go }: { m: Model; go: (i: number) => void }) {
  const reviews = [...(m.t.reviews ?? [])].reverse()
  const own = reviews.filter((r) => reviewOf(m, r))
  const others = m.history ? [] : reviews.filter((r) => !reviewOf(m, r))
  return (
    <div className="pane-body">
      {own.map((r) => (
        <ReviewCard m={m} r={r} go={go} key={r.id} />
      ))}
      {!own.length && (
        <p className="muted">
          {m.history ? 'v1.' + m.n + ' 没有对应的复核记录。' : '当前版本还没有复核。在“变更”里选好要外发的文件后申请，发送前会先预览完整请求。'}
          {!m.history && !m.locked && (
            <button className="link" onClick={() => go(1)}>
              去选文件
            </button>
          )}
        </p>
      )}
      {others.length > 0 && (
        <>
          <h3 className="muted">其他版本的复核（只能查看，不计入当前版本）</h3>
          {others.map((r) => (
            <ReviewCard m={m} r={r} go={go} key={r.id} />
          ))}
        </>
      )}
    </div>
  )
}

// ---------- 验收 ----------

export function RepoAcceptance({ m, go, serial }: { m: Model; go: (i: number) => void; serial: number }) {
  const [item, open] = useState<string>()
  // 版本变化时重建验收决定，只有手写的核实依据可以留下供复制。
  return <>
    <AcceptanceBody key={[m.n, m.history, m.unverified].join('-')} m={m} go={go} open={open} />
    {item && <ManualEvidence m={m} item={item} serial={serial} close={() => open(undefined)} />}
  </>
}

function AcceptanceBody({ m, go, open }: { m: Model; go: (i: number) => void; open: (item: string) => void }) {
  const { t, n, results, send, locked, history } = m
  // 分步对话里正在做的这一步：验收后自动提交到任务分支。
  const step = t.plan?.find((s) => s.status === 'doing')
  const [modal, set] = useState<'' | 'accept' | 'risk'>('')
  const decision = !m.unverified && t.decisions.find((d) => d.version === n)
  // 只汇总正在查看的这个版本的复核意见；历史页就是那个历史版本自己的。
  const current = (t.reviews ?? []).filter((r) => reviewOf(m, r) && r.status === 'done')
  return (
    <div className="pane-body">
      <div className="row">
        <h2>逐条验收</h2>
        <Badge text={m.state} />
        <code className="end">v1.{n}</code>
      </div>
      <p className="muted">
        验收只认你在当前版本上的人工核实。执行者的自述和复核意见只作参考；代码一变，之前的核实全部属于旧版本。
      </p>
      {!results.length && <p className="muted">{t.lostConditions ? LOST : history ? 'v1.' + n + ' 当时还没有验收条件。' : '还没有验收条件。先在“概况”里写好目标和验收条件。'}</p>}
      {results.map(({ item, status, text }) => {
        const rows = m.unverified ? [] : t.evidence.filter((e) => e.item === item && e.version === n)
        return (
          <article key={item}>
            <h3>
              <span className="accent">{item}</span>
              {text ?? <span className="muted">{NO_TEXT}</span>}
              <span className="end" />
              <Badge text={status} />
            </h3>
            {!rows.length && <p className="muted">{m.unverified ? '当前变更无法核实，旧证据不能用于验收。' : history ? 'v1.' + n + ' 没有核实记录' : '当前版本还没有核实记录'}</p>}
            {rows.map((e, i) => (
              <div key={i} className="evidence">
                <div className="row">
                  <code>{time(e.at)}</code>
                  人工核实
                  <span className="end" />
                  <Badge text={e.passed ? '通过' : '不通过'} />
                </div>
                {e.reference && <p className="muted">来源　{e.reference}</p>}
                <p>依据　{e.note}</p>
              </div>
            ))}
            {!locked && (
              <div className="actions">
                <button onClick={() => open(item)}>核实 {item}</button>
              </div>
            )}
          </article>
        )
      })}
      {current.length > 0 && (
        <article>
          <h3>
            <ShieldCheck />
            {history ? 'v1.' + n + ' 的复核意见（参考）' : '当前版本的复核意见（参考）'}
          </h3>
          {current.flatMap((r) => r.findings ?? []).length === 0 ? (
            <p>复核没有发现问题。</p>
          ) : (
            <ul className="plain">
              {current
                .flatMap((r) => r.findings ?? [])
                .map((f, i) => (
                  <li key={i}>
                    <span className={'sev-text ' + f.severity}>{SEVERITY[f.severity]}</span> {f.title}
                  </li>
                ))}
            </ul>
          )}
        </article>
      )}
      {decision && <p>已保存的决定 · {decision.label}</p>}
      {!locked && (
        <div className="actions">
          <button onClick={() => go(current.length ? 3 : 1)}>
            <RotateCcw />
            退回：去复核或返工
          </button>
          {!step && (
            <button disabled={t.passed} onClick={() => set('risk')}>
              带风险结束
            </button>
          )}
          <button className="primary" disabled={!t.passed} onClick={() => set('accept')}>
            <Check />
            确认验收
          </button>
        </div>
      )}
      {!history && (
        <p className="muted">
          {step
            ? '验收后，这一步的改动会自动提交到任务分支 ' + t.repo.branch + '，不合并，不推送。'
            : '验收只保存你的决定，不会提交、合并或推送代码。任务分支 ' + t.repo.branch + ' 由你自己处理。'}
        </p>
      )}
      {modal && !locked && (
        <Modal
          title={modal === 'accept' ? '确认本版验收' : '带风险结束'}
          close={() => set('')}
        >
          {modal === 'accept' ? (
            <>
              <p>保存 v1.{n} 的逐条核实记录和你的决定。</p>
              {step && (
                <dl>
                  <dt>提交到</dt>
                  <dd>
                    <code>{t.repo.branch}</code>，只在本机，不合并，不推送
                  </dd>
                  <dt>提交说明</dt>
                  <dd>{step.title}</dd>
                  <dt>提交身份</dt>
                  <dd>{t.chat?.author ?? <span className="conflict">没有读到。请在源仓库设置 user.name 和 user.email</span>}</dd>
                  <dt>内容</dt>
                  <dd>这一版的全部改动，含新文件（{m.v.diff.length + (m.v.untracked?.length ?? 0)} 项）</dd>
                </dl>
              )}
            </>
          ) : (
            <p>仍有条件没有通过。保存缺口并结束，不会标记为通过。</p>
          )}
          <div className="actions">
            <button onClick={() => set('')}>取消</button>
            <button
              className={'primary ' + (modal === 'accept' ? 'approve' : '')}
              disabled={modal === 'accept' && !!step && !t.chat?.author}
              onClick={() => {
                // 分步验收要提交代码：把弹窗里显示的提交身份一起带上，和实际不一致时调度器会拒绝。
                send(modal, modal === 'accept' && step ? { author: t.chat?.author } : {})
                set('')
              }}
            >
              {modal === 'accept' && step ? '确认验收并提交' : '确认记录'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function ManualEvidence({ m, item, serial, close }: { m: Model; item: string; serial: number; close: () => void }) {
  const [basis] = useState(() => ({
    task: m.t.id, version: m.n, hash: m.v.hash, criteria: m.v.criteria, text: conditionText(m.t, item),
  }))
  const [note, write] = useState('')
  const [reference, setReference] = useState('')
  const [verdict, choose] = useState<'pass' | 'fail' | null>(null)
  const [state, setState] = useState<'idle' | 'pending' | 'unknown'>('idle')
  const [error, warn] = useState('')
  const unsubscribe = useRef<(() => void) | null>(null)
  useEffect(() => () => unsubscribe.current?.(), [])

  function matches(t: Task) {
    const v = t.versions.at(-1)
    return t.id === basis.task && t.versions.length === basis.version &&
      v?.hash === basis.hash && v.criteria === basis.criteria && !!basis.text && conditionText(t, item) === basis.text
  }
  const stale = m.locked || m.unverified || m.history || !matches(m.t)
  const readOnly = stale || state !== 'idle'
  const longReference = reference.length > 120
  const longNote = note.length > 300
  const canRecord =
    !readOnly && (verdict === 'pass' || verdict === 'fail') &&
    !!reference.trim() && !longReference && note.trim().length >= 4 && !longNote

  function dismiss() {
    if (!unsubscribe.current) close()
  }

  function record() {
    if (!canRecord || unsubscribe.current) return
    const id = crypto.randomUUID()
    let latest = serial
    warn('')
    setState('pending')
    unsubscribe.current = window.workbench.subscribe((msg) => {
      const d = msg.data
      const fresh = d && d.serial > latest
      if (fresh) latest = d.serial
      const task = fresh && d.tasks.find((t) => t.id === basis.task)
      const current = !msg.lost && task && !d.outage && !d.history && d.selected === basis.task &&
        !task.locked && !task.scanError && matches(task)
      // 无关刷新不能代替这次回执。失联或核实对象变化时，停止等待，保留原文。
      if (msg.id !== id && !msg.lost && (!fresh || current)) return
      unsubscribe.current?.()
      unsubscribe.current = null
      // 回执报错却也带来新增记录时，不能直接鼓励用户重试。
      if (current && msg.error && task.evidence.length === m.t.evidence.length) {
        warn(msg.error)
        setState('idle')
        return
      }
      const e = current && !msg.error && task.evidence.at(-1)
      if (e && task.evidence.length === m.t.evidence.length + 1 &&
          e.source === 'manual' && e.version === basis.version && e.item === item &&
          e.reference === reference.trim() && e.note === note.trim() && e.passed === (verdict === 'pass')) {
        close()
      } else setState('unknown')
    })
    m.send('manual', { id, item, note, reference, verdict })
  }

  return (
    <Modal title={'核实 ' + item} close={dismiss}>
      <p>
        <code className="accent">v1.{basis.version} · {item}</code> {basis.text}
      </p>
      {state === 'unknown' || stale ? (
        <p className="conflict" role="alert">
          {state === 'unknown' ? '本次记录结果无法确认，请先核对已保存的证据。' : '原版本或条件已变化，或当前任务只读。'}
          可复制下方原文，关闭后请重新核实。
        </p>
      ) : error ? <p className="conflict" role="alert">{error}</p> : null}
      <fieldset className="verdict" disabled={readOnly}>
        <legend>核实结论</legend>
        {(['pass', 'fail'] as const).map((value) => (
          <label key={value}>
            <input type="radio" name="verdict" checked={verdict === value} onChange={() => choose(value)} />
            {value === 'pass' ? '通过' : '不通过'}
          </label>
        ))}
      </fieldset>
      <label className="field">
        核对来源
        <input
          type="text"
          readOnly={readOnly}
          value={reference}
          aria-invalid={longReference}
          placeholder="文件、命令或检查记录"
          onChange={(e) => setReference(e.target.value)}
        />
        {longReference && <span className="conflict" role="alert">核对来源不能超过 120 个字符。</span>}
      </label>
      <label className="field">
        实测依据
        <textarea
          readOnly={readOnly}
          value={note}
          aria-invalid={longNote}
          placeholder="写下你实际看到的结果（至少 4 字）"
          onChange={(e) => write(e.target.value)}
        />
        {longNote && <span className="conflict" role="alert">实测依据不能超过 300 个字符。</span>}
      </label>
      <div className="actions">
        <button onClick={dismiss} disabled={state === 'pending'}>{readOnly ? '关闭' : '取消'}</button>
        <button className="primary" disabled={!canRecord} onClick={record}>
          {state === 'pending' ? '正在记录…' : '确认记录'}
        </button>
      </div>
    </Modal>
  )
}

// ---------- 批准弹窗 ----------

function StaleApproval({ m }: { m: Model }) {
  const p = m.t.preview!
  const [error, warn] = useState('')
  const [busy, setBusy] = useState(false)
  // 订阅立即生效，渲染禁用按钮前的同帧点击也不能覆盖它。
  const unsubscribe = useRef<(() => void) | null>(null)
  useEffect(() => () => unsubscribe.current?.(), [])

  function reject() {
    // 重新预览可能已替换旧编号，等待回执期间也要拦住关闭按钮和 Esc。
    if (!unsubscribe.current) m.send('reject')
  }

  function retry() {
    if (unsubscribe.current) return
    const id = crypto.randomUUID()
    warn('')
    setBusy(true)
    // 弹窗遮住了页面提示，只接收本次重新预览的回执，忽略后台刷新和其他命令。
    unsubscribe.current = window.workbench.subscribe((msg) => {
      if (msg.id !== id && !msg.lost) return
      unsubscribe.current?.()
      unsubscribe.current = null
      setBusy(false)
      warn(msg.error ?? '')
    })
    m.send('preview', { id, item: p.kind, retry: true })
  }
  return (
    <Modal title="预览已失效" close={reject}>
      <p className="conflict">{p.staleReason}</p>
      {error && <p role="alert" className="conflict">{error}</p>}
      <p>
        {p.kind === 'review' ? '将沿用已选文件。' : p.kind === 'rework' ? '将沿用已选返工问题。' : ''}
        重新预览后仍需你批准才会执行。
      </p>
      <div className="actions">
        <button onClick={reject} disabled={busy}>取消</button>
        <button className="primary" onClick={retry} disabled={busy}>
          重新预览
        </button>
      </div>
    </Modal>
  )
}

export function RepoApproval({ m }: { m: Model }) {
  const { t, v, n, send } = m
  const p = t.preview!
  const reject = () => send('reject')
  if (p.staleReason) return <StaleApproval key={p.id} m={m} />
  if (p.kind === 'review')
    return (
      <Modal title="确认外发复核" close={reject}>
        {p.cli ? (
          <p className="conflict">{p.cli.disclosure}</p>
        ) : (
          <p>下面的内容会原样发给复核服务。不包含执行者的会话记录、任何凭据或本地工具。</p>
        )}
        <dl>
          <dt>接收方</dt>
          <dd>
            <code>{p.url}</code>
          </dd>
          <dt>模型</dt>
          <dd>{p.model}</dd>
          <dt>版本</dt>
          <dd>
            v1.{n} · {v.hash.slice(0, 12)}
          </dd>
          <dt>大小</dt>
          <dd>
            请求共 {kb(p.totalBytes ?? 0)}
            {p.truncated && ' · 超过 120 KB 的部分已截断'}
          </dd>
          <dt>费用</dt>
          <dd>未知，按你的服务计费</dd>
        </dl>
        {p.files && <p className="muted">{reviewScope(p.files)}</p>}
        <table className="files">
          <thead>
            <tr>
              <th>文件</th>
              <th>层</th>
              <th>发送</th>
            </tr>
          </thead>
          <tbody>
            {p.files?.map((f) => (
              <tr key={f.layer + f.path}>
                <td>
                  <code>{f.path}</code>
                </td>
                <td>{f.layer}</td>
                <td>{f.omitted ? '未发送（超出上限）' : f.sent < f.bytes ? kb(f.sent) + ' / ' + kb(f.bytes) : kb(f.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <details>
          <summary>查看完整请求正文</summary>
          <pre className="console">{p.body}</pre>
        </details>
        <div className="actions">
          <button onClick={reject}>取消，不发送</button>
          <button className="primary approve" onClick={() => send('approve')}>
            <Send />
            仅批准本次发送
          </button>
        </div>
      </Modal>
    )
  const rework = p.kind === 'rework'
  const who = toolName(p.tool)
  return (
    <Modal title={rework ? '确认返工（新会话）' : '确认由 ' + who + ' 实施'} close={reject}>
      <p>
        {rework
          ? who + ' 会开一个新会话，只收到下面勾选的问题和原需求。'
          : who + ' 会在任务工作树里按下面的提示词工作，完成后停下，改动保持未提交。'}
        {p.tool?.name === 'claude' && ' 不加载你的 MCP、设置文件和技能，并显式关闭 hooks（组织托管的 hooks 不受这个开关控制）。'}
      </p>
      <dl>
        <dt>执行者</dt>
        <dd>
          {p.tool?.version} · <code>{p.tool?.path}</code>
        </dd>
        <dt>工作树</dt>
        <dd>
          <code>{t.repo.workspace}</code>
        </dd>
        <dt>分支</dt>
        <dd>{t.repo.branch}</dd>
        <dt>版本</dt>
        <dd>
          v1.{n} · {v.hash.slice(0, 12)}
        </dd>
        {p.tool?.name === 'agent' && (
          <>
            <dt>接收方</dt>
            <dd>
              {p.tool.host} · {p.tool.model} · 会自动读取工作树内允许的文件并发给这个服务
            </dd>
          </>
        )}
        <dt>权限</dt>
        <dd>{toolPermission(p.tool)}</dd>
        <dt>费用</dt>
        <dd>{toolCost(p.tool)}</dd>
      </dl>
      {rework && (
        <ul className="plain">
          {p.findings?.map((f) => (
            <li key={f.id}>
              <span className={'sev-text ' + f.severity}>{SEVERITY[f.severity]}</span> {f.id} · {f.title}
            </li>
          ))}
        </ul>
      )}
      <details open={!rework}>
        <summary>查看完整提示词</summary>
        <pre className="console">{p.prompt}</pre>
      </details>
      <div className="actions">
        <button onClick={reject}>拒绝</button>
        <button className="primary approve" onClick={() => send('approve')}>
          <ShieldCheck />
          仅批准本次
        </button>
      </div>
    </Modal>
  )
}

// 单个任务的中间区域：目标、待批准的请求、操作和执行记录。
export function RepoTask({ m }: { m: Model }) {
  return (
    <>
      <Brief t={m.t} />
      <AgentPending m={m} />
      <RunActions m={m} />
      <RunSummary t={m.t} />
      <Events {...m} />
    </>
  )
}

// 最近一次复核属于旧版本时的提示。不可关闭，直到对当前版本重新复核。
// 新增的复核中、失败、结果未知、未能解析的记录，都不算当前版本已有有效复核，不能让提示消失。
export function staleBanner(t: Task | undefined, history: boolean): string {
  if (!t || history || t.type !== 'repo') return ''
  // 分步对话：两步之间没有要复核的内容；前面各步的复核已经随那一步验收，不算在这一步头上。
  if (t.mode === 'chat' && !t.conditions?.length) return ''
  const past = Math.max(0, ...(t.plan ?? []).map((s) => s.until ?? 0))
  const reviews = (t.reviews ?? []).filter((r) => r.version > past)
  if (reviews.some((r) => !r.stale && r.status === 'done')) return ''
  const old = reviews.filter((r) => r.stale && r.status === 'done').at(-1)
  if (!old) return ''
  const pending = reviews.some((r) => !r.stale && r.status === 'sending') ? '当前版本的复核正在进行，结果回来之前，' : ''
  return `代码已变化：${pending}已有的复核属于旧版本 v1.${old.version}，只能查看。请对当前版本完成复核后再返工或验收。`
}

// 打开仓库只检测自动路径。手选路径的结果按工具编号取，旧对话按原路径匹配。
function codexCheck(data: Data, role = data.settings?.executor) {
  const automatic = { manual: false, tools: data.tools }
  if (role?.kind !== 'cli' || role.tool !== 'codex') return automatic
  if (!role.cliId && !role.path) return automatic
  const entries = data.settings ? catalog(data.settings) : []
  const entry = entries.find((x) => x.tool === 'codex' && (role.cliId ? x.id === role.cliId : x.path === role.path))
  if (!entry) return { manual: !!role.path, tools: undefined }
  if (!entry.path) return automatic
  const found = data.settings?.clis?.[entry.id]
  // 文件不存在时检测结果只有工具编号。版本与登录状态必须来自同一路径。
  const matches = found?.tool === 'codex' && (found.path === entry.path || (!found.path && found.status === 'missing'))
  return { manual: true, tools: matches ? found : undefined }
}

// 设置里当前的开发执行者（只用于说明文字；每次操作实际用的工具以操作快照为准）。
export function executorLabel(data: Data, t?: Task): string {
  const e = t?.chat?.executor ?? data.settings?.executor
  if (e?.kind === 'invalid') return '原选择已失效，请在设置里重新选择'
  if (!e || (e.kind === 'cli' && e.tool === 'codex')) {
    const { tools, manual } = codexCheck(data, e)
    return ['Codex', manual && '手选路径', tools?.version, e?.model].filter(Boolean).join(' · ')
  }
  if (e.kind === 'cli') return 'Claude Code' + (e.model ? ' · ' + e.model : '')
  const profiles = data.settings?.profiles ?? []
  const p = profiles.find((x) => x.id === e.profile)
  return '内置智能体' + (p ? ' · ' + profileLabel(p, profiles) + ' · ' + (e.model ?? p.model) : '')
}

// 内置智能体提出的补丁或命令：逐次批准，批准只对这一个请求有效。
const ACTION: Record<string, string> = { create: '新增', modify: '修改', delete: '删除' }
export function AgentPending({ m }: { m: Model }) {
  const p = activeApproval(m.t.op)
  if (!p || m.history) return null
  const decide = (decision: 'approve' | 'reject') => m.send('agent-decide', { pending: p.id, decision })
  const title = {
    patch: '内置智能体提出补丁，等待你批准',
    command: '内置智能体要运行命令，等待你批准',
    conflict: '补丁没能全部写入，已暂停，等你决定',
    limit: '内置智能体达到上限，已暂停，等你决定',
    escalate: p.files ? 'Codex 想改沙箱外的文件，等你批准' : 'Codex 想在沙箱外执行命令，等你批准',
  }[p.kind]
  const pause = p.kind === 'conflict' || p.kind === 'limit'
  const masked = m.t.op?.masked === p.id
  // 失联或数据库故障时只能看，不能决定。
  const off = !!m.failure
  return (
    <article className={'pending ' + (off ? 'off' : '')}>
      <h3>
        <ShieldCheck />
        {title}
        <span className="end" />
        <code>{time(p.at)}</code>
      </h3>
      {p.kind === 'escalate' && (
        <>
          {p.reason && <p>{p.reason}</p>}
          {p.cmd && <pre className="console">{p.cmd}</pre>}
          {p.note && <p className="muted">涉及的网络访问：{p.note}</p>}
          <p className="conflict">
            批准后，这次操作不受沙箱限制：可以联网，也可以读写工作树以外的文件。看不懂就拒绝，它会说明情况。
            {p.cwd && (
              <>
                <br />
                目录 <code>{p.cwd}</code>
              </>
            )}
          </p>
        </>
      )}
      {(p.kind === 'patch' || (p.kind === 'escalate' && p.files)) && (
        <>
          {p.summary && <p>{p.summary}</p>}
          {p.files?.map((f) => (
            <details key={f.path} open={f.action !== 'modify' || (p.files?.length ?? 0) <= 3}>
              <summary>
                <Badge text={ACTION[f.action]} /> <code>{f.path}</code>
                {f.action === 'delete' && <strong className="sev-text blocker"> 将删除这个文件</strong>}
                <span className="small"> {f.bytes} 字节</span>
              </summary>
              <pre className="diff">
                {f.diff.split('\n').map((l, i) => (
                  <span key={i} className={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : 'hunk'}>
                    {l + '\n'}
                  </span>
                ))}
              </pre>
            </details>
          ))}
          {p.kind === 'patch' && <p className="muted">这里是将要写入的完整差异（超过展示上限的补丁会被直接拒绝，不会截断）。批准后才写入；写入前会重读目标文件，已被改动就阻止覆盖。拒绝不会改动工作区。</p>}
        </>
      )}
      {p.kind === 'command' && (
        <dl>
          <dt>程序</dt>
          <dd>
            <code>{p.cmd}</code>
          </dd>
          <dt>参数（{p.args?.length ?? 0} 个）</dt>
          <dd>
            {p.args?.length ? (
              <ol className="plain">
                {p.args.map((a, i) => (
                  <li key={i}>
                    <code>{JSON.stringify(a)}</code>
                  </li>
                ))}
              </ol>
            ) : (
              '无'
            )}
          </dd>
          <dt>目录</dt>
          <dd>
            <code>{p.cwd}</code>
          </dd>
          <dt>用途</dt>
          <dd>{p.purpose}</dd>
          <dt>限制</dt>
          <dd className="muted">
            不经过 shell；环境变量只有 PATH、HOME（临时目录）、LANG、CI；最长 {Math.round((p.timeoutMs ?? 120000) / 1000)} 秒，且不超过本次运行剩余的时长，到时结束整个进程组。
            注意：这不是文件系统沙箱，sh、node、npm 脚本等解释器能做的事，这条命令都能做。
          </dd>
        </dl>
      )}
      {p.kind === 'conflict' && (
        <>
          <ul className="plain">
            {p.results?.map((r, i) => (
              <li key={i}>
                <code>{r.path}</code> · {r.status === 'written' ? '已写入' : r.status === 'unknown' ? '状态未知' : '未写入'}
                {r.reason && <span className="muted"> · {r.reason}</span>}
              </li>
            ))}
          </ul>
          <p className="muted">已写入的文件不会自动回滚。继续：把这些结果告诉模型，由它决定下一步；停止：结束本次运行。</p>
        </>
      )}
      {p.kind === 'limit' && (
        <>
          <p>{p.reason}。继续会再给一份同样的额度（轮数、token、时长）；停止会结束本次运行。你决定之前，不会再向模型服务发请求。</p>
          {p.note && <p className="conflict">{p.note}</p>}
        </>
      )}
      <div className="actions inline">
        <button disabled={off} onClick={() => decide('reject')}>{pause ? '停止' : '拒绝'}</button>
        {masked && <span className="small conflict">内容里出现了已保存的密钥，无法完整显示，只能拒绝</span>}
        <button className="primary approve" disabled={masked || off} onClick={() => decide('approve')}>
          <Check />
          {pause ? '继续' : '仅批准这一次'}
        </button>
      </div>
    </article>
  )
}
