// 真实仓库任务的界面：选仓库建任务 → Codex 实施 → 选文件外发复核 → 勾选问题返工 → 过期提示 → 逐条人工验收。
// 所有写操作都先生成预览，用户在弹窗里看清楚“发给谁、发什么、在哪里改”后，单次批准才执行。
import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import {
  Bot,
  Check,
  ChevronRight,
  ClipboardCheck,
  FileCode2,
  FolderOpen,
  GitBranch,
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
import { Badge, Modal } from './views'
import { time, type Command, type Data, type Finding, type Model, type ReviewRecord, type Task } from './model'
import * as pick from './open-request'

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
const conditionText = (t: Task, id: string) => t.conditions?.find((c) => c.id === id)?.text ?? ''

// ---------- 选仓库 ----------

// 选择并打开一个本地仓库，新建任务和项目对话共用。
export function PickRepo({ data, send, sel, setSel, title, plain, children }: { data: Data; send: Command; sel: pick.Selection; setSel: Dispatch<SetStateAction<pick.Selection>>; title: string; plain?: boolean; children?: ReactNode }) {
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
        <button onClick={() => ask('pick-repo')}>
          <FolderOpen />
          {plain ? '选择文件夹…' : '选择仓库…'}
        </button>
        <input
          className="grow"
          aria-label={plain ? '文件夹路径' : '仓库路径'}
          placeholder={plain ? '或者粘贴文件夹的绝对路径' : '或者粘贴仓库根目录的绝对路径'}
          value={path}
          onChange={(e) => setSel((s) => pick.edit(s, e.target.value))}
        />
        <button disabled={!path.trim()} onClick={() => ask('open-repo', { path: path.trim() })}>
          打开
        </button>
      </div>
      {sel.asked && !opened && <p className="muted">等待打开结果。取消了选择或打开失败时（原因显示在页面顶部），请重新选择或粘贴路径后打开。</p>}
      {!sel.asked && !!path.trim() && <p className="conflict">请点“打开”核对这个仓库后再继续。</p>}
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

export function NewTask({ data, send, close }: { data: Data; send: Command; close: () => void }) {
  // 路径输入和打开请求的规则见 open-request.ts：手动编辑会作废正在等待或已返回的打开结果。
  const [sel, setSel] = useState(() => pick.initial(data.opened?.path ?? ''))
  const [title, setTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [conditions, setConditions] = useState<string[]>([''])
  const tools = data.tools
  const opened = pick.current(sel, data.opened)
  const filled = conditions.map((c) => c.trim()).filter(Boolean)
  const ready =
    pick.canCreate(sel, data.opened) && !!title.trim() && title.length <= 80 && !!goal.trim() && goal.length <= 2000 &&
    filled.length >= 1 && filled.length <= 10 && conditions.every((c) => c.length <= 300)
  return (
    <Modal title="新建任务" close={close}>
      <PickRepo data={data} send={send} sel={sel} setSel={setSel} title="1 · 选择本地 Git 仓库">
        {opened?.dirty && (
          <p className="conflict">
            Corvix 只基于已提交的代码建任务工作树。请先在源仓库提交这些改动，或用 git stash 等方式移走，让工作区恢复干净，再重新打开。建好之后，你在源仓库继续改代码不影响任务。
          </p>
        )}
      </PickRepo>
      <section className="form">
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
            <Badge text={'可运行 · ' + (tools.version ?? '')} />
          ) : tools.status === 'login-unknown' ? (
            <Badge text="已安装 · 登录未知" />
          ) : (
            <Badge text="未找到 Codex" />
          )}
          <button className="end" onClick={() => send('detect')}>
            重新检测
          </button>
        </div>
        {tools?.status === 'login-unknown' && <p className="muted">请先在终端运行 codex login。建任务不受影响，申请实施时会再检测一次。</p>}
        {tools?.status === 'missing' && <p className="muted">没找到 Codex。安装 ChatGPT 桌面应用自带的 Codex，或设置 CORVIX_CODEX_PATH。</p>}
        </>
        ) : (
          <p className="muted">执行者在“设置”里选择和检测；申请实施时会再检测一次。</p>
        )}
      </section>
      <section className="form">
        <h3>
          <ListChecks />
          2 · 任务目标与验收条件
        </h3>
        <label className="field">
          标题
          <input value={title} maxLength={80} placeholder="一句话说明要做什么" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          目标
          <textarea
            value={goal}
            maxLength={2000}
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
                value={c}
                maxLength={300}
                onChange={(e) => setConditions(conditions.map((x, k) => (k === i ? e.target.value : x)))}
              />
              <button
                className="quiet"
                aria-label={'删除 C' + (i + 1)}
                disabled={conditions.length === 1}
                onClick={() => setConditions(conditions.filter((_, k) => k !== i))}
              >
                <Trash2 />
              </button>
            </div>
          ))}
          <button disabled={conditions.length >= 10} onClick={() => setConditions([...conditions, ''])}>
            <Plus />
            添加条件
          </button>
        </fieldset>
      </section>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button
          className="primary"
          disabled={!ready}
          onClick={() => {
            send('new', {
              item: 'repo',
              path: opened!.path,
              openReq: opened!.req,
              title: title.trim(),
              goal: goal.trim(),
              conditions: filled,
            })
            close()
          }}
        >
          <Plus />
          建立任务工作树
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

export function RunActions({ m }: { m: Model }) {
  const { t, history, locked, send, failure } = m
  if (history || failure.startsWith('调度失联')) return null
  const op = t.op
  if (op) {
    const unknown = /状态未知|失联|重启待核实/.test(op.phase)
    return (
      <>
        {unknown && (
          <p className="conflict">
            {op.phase}。占用会一直保留。请先在“活动监视器”里确认进程 {op.pid ?? '（未知）'} 及其子进程都已退出，再点“核实进程与磁盘”。
          </p>
        )}
        <div className="actions inline">
          <button disabled={!!failure} onClick={() => send('verify')}>
            <ShieldCheck />
            核实进程与磁盘
          </button>
          {op.pid && !op.stopping && (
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
          {run.usage ? `输入 ${run.usage.input ?? '?'}（缓存 ${run.usage.cached ?? '?'}）· 输出 ${run.usage.output ?? '?'} tokens` : '未知'}
          <span className="muted"> · {toolCost(run.tool)}</span>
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

function DiffBlock({ text }: { text: string }) {
  return (
    <pre className="diff">
      {text
        .trimEnd()
        .split('\n')
        .map((line, i) => (
          <div
            className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : ''}
            key={i}
          >
            {line || ' '}
          </div>
        ))}
    </pre>
  )
}

function Changes({ m, selected, toggle }: { m: Model; selected: Set<string>; toggle: (p: string) => void }) {
  const { v, history, locked } = m
  const pick = !history && !locked && !m.unverified
  const untracked = v.untracked ?? []
  return (
    <>
      {['已提交', '已暂存', '未暂存'].map((layer) => {
        const rows = v.diff.filter((e) => e.layer === layer)
        if (!rows.length) return null
        return (
          <section className="layer" key={layer}>
            <h3>
              {layer}
              <span className="count">{rows.length}</span>
            </h3>
            {rows.map((row) => (
              <details key={layer + row.file}>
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
                  <FileCode2 />
                  {row.file}
                </summary>
                <DiffBlock text={row.text} />
              </details>
            ))}
          </section>
        )
      })}
      <section className="layer">
        <h3>
          新文件
          <span className="count">{untracked.length}</span>
          <span className="end small">默认不纳入复核</span>
        </h3>
        {untracked.map((u) => (
          <details key={u.file}>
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
              <FileCode2 />
              {u.file}
              <span className="end small">{u.skipped ?? kb(u.bytes)}</span>
            </summary>
            {u.text ? <DiffBlock text={u.text} /> : <p className="muted">{u.skipped}，不能纳入复核。</p>}
          </details>
        ))}
      </section>
      {v.truncated && <p className="muted">差异较大，这里只显示前 2 MB。版本判断按完整内容计算。</p>}
    </>
  )
}

// 复核记录是否属于正在查看的版本（当前版本或所选历史版本）。
const ofVersion = (r: ReviewRecord, v: { hash: string }) => r.hash === v.hash

function ReviewCard({ m, r, go }: { m: Model; r: ReviewRecord; go: (i: number) => void }) {
  const chat = m.t.mode === 'chat'
  const [picked, setPicked] = useState<string[]>([])
  const usable = r.status === 'done' && !r.stale && !m.locked && !m.history && !!r.findings?.length
  const own = ofVersion(r, m.v)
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
        {time(r.at)} 发往 {r.host} · {r.files.length} 个文件 · 请求 {kb(r.sentBytes)}
        {r.truncated && ' · 部分内容已截断'}
        {r.usage && ` · 用量 输入 ${r.usage.input ?? '?'} / 输出 ${r.usage.output ?? '?'} tokens`} · 费用未知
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

function ReviewTab({ m, go }: { m: Model; go: (i: number) => void }) {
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
  const reviews = [...(t.reviews ?? [])].reverse()
  const sending = reviews.some((r) => r.status === 'sending')
  // 差异、意见按所看的版本对齐。其他版本的复核单独分区，只在当前版本页列出，历史页不混入。
  const own = reviews.filter((r) => ofVersion(r, v))
  const others = m.history ? [] : reviews.filter((r) => !ofVersion(r, v))
  const ready = !!t.conditions?.length
  const canReview = !m.history && !m.locked && !m.unverified && !sending && ready
  return (
    <>
      <div className="row">
        <h2>{m.history ? '历史变更 · v1.' + m.n : '变更与独立复核'}</h2>
        <code className="end">
          {t.repo.baseline.slice(0, 7)} → {v.head.slice(0, 7)}
        </code>
      </div>
      {m.unverified ? (
        <article>
          <h3>
            <ShieldCheck />
            当前变更无法核实
          </h3>
          <p>{m.failure || t.issue?.replace(/^当前变更无法核实 · /, '')}</p>
        </article>
      ) : (
        <Changes m={m} selected={selected} toggle={toggle} />
      )}
      {!ready && !m.history && <p className="conflict">还没有验收条件。先在右侧检视栏写好目标和验收条件，再申请复核。</p>}
      {canReview && (
        <div className="actions inline">
          <button
            className="primary"
            disabled={!selected.size}
            onClick={() => m.send('preview', { item: 'review', files: [...selected] })}
          >
            <Send />
            申请独立复核（{selected.size} 个文件）
          </button>
        </div>
      )}
      {own.map((r) => (
        <ReviewCard m={m} r={r} go={go} key={r.id} />
      ))}
      {!own.length && (
        <p className="muted">
          {m.history
            ? 'v1.' + m.n + ' 没有对应的复核记录。'
            : '当前版本还没有复核。选好要外发的文件后申请复核，发送前会先预览完整请求。'}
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
    </>
  )
}

// ---------- 验收 ----------

function RepoAcceptance({ m, go }: { m: Model; go: (i: number) => void }) {
  const { t, n, results, send, locked, history } = m
  // 分步对话里正在做的这一步：验收后自动提交到任务分支。
  const step = t.plan?.find((s) => s.status === 'doing')
  const [modal, set] = useState('')
  const [note, write] = useState('')
  const [reference, setReference] = useState('')
  const [verdict, choose] = useState<'pass' | 'fail' | null>(null)
  const ids = t.conditions?.map((c) => c.id) ?? []
  const canRecord =
    (verdict === 'pass' || verdict === 'fail') &&
    !!reference.trim() &&
    reference.length <= 120 &&
    note.trim().length >= 4 &&
    note.length <= 300
  const decision = !m.unverified && t.decisions.find((d) => d.version === n)
  // 只汇总正在查看的这个版本的复核意见；历史页就是那个历史版本自己的。
  const current = (t.reviews ?? []).filter((r) => ofVersion(r, m.v) && r.status === 'done')
  const open = (item: string) => {
    write('')
    setReference('')
    choose(null)
    set(item)
  }
  return (
    <>
      <div className="row">
        <h2>逐条验收</h2>
        <Badge text={m.state} />
        <code className="end">v1.{n}</code>
      </div>
      <p className="muted">
        验收只认你在当前版本上的人工核实。执行者的自述和复核意见只作参考；代码一变，之前的核实全部属于旧版本。
      </p>
      {results.map(({ item, status }) => {
        const rows = m.unverified ? [] : t.evidence.filter((e) => e.item === item && e.version === n)
        return (
          <article key={item}>
            <h3>
              <span className="accent">{item}</span>
              {conditionText(t, item)}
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
          <button onClick={() => go(1)}>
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
          title={modal === 'accept' ? '确认本版验收' : modal === 'risk' ? '带风险结束' : '核实 ' + modal}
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
          ) : modal === 'risk' ? (
            <p>仍有条件没有通过。保存缺口并结束，不会标记为通过。</p>
          ) : (
            <>
              <p>
                <code className="accent">{modal}</code> {conditionText(t, modal)}
              </p>
              <fieldset className="verdict">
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
                  value={reference}
                  maxLength={120}
                  placeholder="文件、命令或检查记录"
                  onChange={(e) => setReference(e.target.value)}
                />
              </label>
              <label className="field">
                实测依据
                <textarea
                  value={note}
                  maxLength={300}
                  placeholder="写下你实际看到的结果（至少 4 字）"
                  onChange={(e) => write(e.target.value)}
                />
              </label>
            </>
          )}
          <div className="actions">
            <button onClick={() => set('')}>取消</button>
            <button
              className="primary"
              disabled={(ids.includes(modal) && !canRecord) || (modal === 'accept' && !!step && !t.chat?.author)}
              onClick={() => {
                if (ids.includes(modal)) send('manual', { item: modal, note, reference, verdict })
                // 分步验收要提交代码：把弹窗里显示的提交身份一起带上，和实际不一致时调度器会拒绝。
                else send(modal, modal === 'accept' && step ? { author: t.chat?.author } : {})
                set('')
              }}
            >
              {modal === 'accept' && step ? '确认验收并提交' : '确认记录'}
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}

// ---------- 批准弹窗 ----------

export function RepoApproval({ m }: { m: Model }) {
  const { t, v, n, send } = m
  const p = t.preview!
  const reject = () => send('reject')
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
          <button className="primary" onClick={() => send('approve')}>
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
        <button className="primary" onClick={() => send('approve')}>
          <ShieldCheck />
          仅批准本次
        </button>
      </div>
    </Modal>
  )
}

// ---------- 页面与检视栏 ----------

export function RepoTask({ m, tab, go }: { m: Model; tab: number; go: (i: number) => void }) {
  if (tab === 1) return <ReviewTab m={m} go={go} />
  if (tab === 2) return <RepoAcceptance m={m} go={go} />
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

export function RepoInspector({ m, go, data, top, files, children }: { m: Model; go: (i: number) => void; data: Data; top?: ReactNode; files?: ReactNode; children?: ReactNode }) {
  const [pane, setPane] = useState<'info' | 'files'>('info')
  const { t, v, n, history, state, results } = m
  const count = results.filter((e) => e.status === '通过').length
  const total = results.length || 1
  return (
    <aside className="inspector">
      {files && (
        <div className="panes">
          <div className="segment" role="group" aria-label="检视栏内容">
            <button className={pane === 'info' ? 'active' : ''} aria-pressed={pane === 'info'} onClick={() => setPane('info')}>
              概况
            </button>
            <button className={pane === 'files' ? 'active' : ''} aria-pressed={pane === 'files'} onClick={() => setPane('files')}>
              文件
            </button>
          </div>
        </div>
      )}
      {files && pane === 'files' ? files : (
      <>
      {top}
      {!t.repo.plain && (
        <section>
          <h3>
            <ClipboardCheck />
            验收条件 <span className="end small">{count} / {results.length}</span>
          </h3>
          <div className="meter">
            <div style={{ width: (count / total) * 100 + '%' }} />
          </div>
          {results.map((c) => (
            <button className="criterion" onClick={() => go(2)} key={c.item}>
              <div className="row">
                <code className="accent">{c.item}</code>
                <ChevronRight className="end" />
              </div>
              <p>{conditionText(t, c.item)}</p>
              <Badge text={c.status} />
            </button>
          ))}
          {children}
        </section>
      )}
      <section>
        <h3>
          <GitBranch />
          {history ? '历史现场 · v1.' + n : '当前现场'}
        </h3>
        <dl>
          <dt>状态</dt>
          <dd>{state}</dd>
          <dt>{t.repo.plain ? '文件夹' : '源仓库'}</dt>
          <dd>
            <code>{t.repo.source}</code>
          </dd>
          {!t.repo.plain && (
            <>
              <dt>工作树</dt>
              <dd>
                <code>{t.repo.workspace}</code>
              </dd>
              <dt>分支</dt>
              <dd>
                {t.repo.branch} · 基线 {t.repo.baseline.slice(0, 7)}
              </dd>
              <dt>HEAD</dt>
              <dd>{m.unverified ? '待核实' : (v.ref || '分离 HEAD') + ' @ ' + v.head.slice(0, 7)}</dd>
              <dt>快照</dt>
              <dd>{m.unverified ? '待核实' : 'v1.' + n + ' · ' + v.hash.slice(0, 10)}</dd>
            </>
          )}
          <dt>执行者</dt>
          <dd>{executorLabel(data, t)}</dd>
          {!history && t.op && (
            <>
              <dt>占用代次</dt>
              <dd>{t.op.generation}</dd>
              <dt>进程组</dt>
              <dd>{t.op.pid ?? '未知'}</dd>
            </>
          )}
        </dl>
      </section>
      </>
      )}
    </aside>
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

// 设置里当前的开发执行者（只用于说明文字；每次操作实际用的工具以操作快照为准）。
function executorLabel(data: Data, t?: Task): string {
  const e = t?.chat?.executor ?? data.settings?.executor
  if (e?.kind === 'invalid') return '原选择已失效，请在设置里重新选择'
  if (!e || (e.kind === 'cli' && e.tool === 'codex')) return 'Codex' + (data.tools?.version ? ' · ' + data.tools.version : '') + (e?.model ? ' · ' + e.model : '')
  if (e.kind === 'cli') return 'Claude Code' + (e.model ? ' · ' + e.model : '')
  const p = data.settings?.profiles.find((x) => x.id === e.profile)
  return '内置智能体' + (p ? ' · ' + p.name + ' · ' + (e.model ?? p.model) : '')
}

// 内置智能体提出的补丁或命令：逐次批准，批准只对这一个请求有效。
const ACTION: Record<string, string> = { create: '新增', modify: '修改', delete: '删除' }
export function AgentPending({ m }: { m: Model }) {
  const p = m.t.op?.pending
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
  return (
    <article className="pending">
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
        <button onClick={() => decide('reject')}>{pause ? '停止' : '拒绝'}</button>
        {masked && <span className="small conflict">内容里出现了已保存的密钥，无法完整显示，只能拒绝</span>}
        <button className="primary" disabled={masked} onClick={() => decide('approve')}>
          <Check />
          {pause ? '继续' : '仅批准这一次'}
        </button>
      </div>
    </article>
  )
}
