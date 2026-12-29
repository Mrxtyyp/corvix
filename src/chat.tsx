// 项目对话的界面：打开项目 → 同意接收方 → 多轮对话。改代码时的补丁和命令仍在这里逐次批准，
// 改完去“变更与复核”，条件写好后去“验收”，流程和单个任务相同。
import { commandHeader } from './command'
import { commandText, field, foldNotes, pairResults } from './runs'
import { hitRate, money, tokens, totalMoney, totalTokens } from './usage'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, AtSign, Check, ListChecks, ListOrdered, Loader, MessageSquare, Play, Plus, RotateCcw, Settings as Gear, ShieldCheck, Square, Trash2 } from 'lucide-react'
import { Modal } from './views'
import { Delivery } from './delivery'
import { Avatar } from './avatar'
import { NextTurns } from './next-turn'
import { ConsultPreview, ConsultResult, useMentions } from './consult'
import { ConversationProgress } from './role-progress'
import { DispatchBrief, Verdict, confirmedVerdict, dispatchIndex, type Collaboration } from './dispatch-brief'
import { useChatEdit } from './chat-edit'
import { AgentPending, PickRepo, RunActions } from './repo'
import { cliName, cliProblem, modelLabel, ModelPicker } from './model-picker'
import { activeApproval, time, type ChatItem, type ChatTarget, type Command, type Data, type Live, type Model, type Op, type PlanStep, type Task } from './model'
import * as pick from './open-request'
import { drafts, sending } from './chat-drafts'
import { draftSkills, menuId, saveDraftSkills, SkillChips, SkillMenu, type Library } from './skills'
import { cutSlash, matchSkills, slashAt } from './skill-view'
import { agentCommand, codexCommand } from './command-status'

// ---------- 打开项目 ----------

export function NewChat({ data, from, send, close, pending, blocked, notice }: pick.ProjectProps & { from?: string }) {
  const [sel, setSel] = useState(() => pick.initial(from || (data.opened?.path ?? '')))
  const [ack, setAck] = useState<string | null>(null)
  const opened = pick.current(sel, data.opened)
  const ready = pick.canChat(sel, data.opened, ack)
  return (
    <Modal title="打开项目，开始对话" close={close}>
      <p className="muted">适合较大或还没想清楚的任务：先一起看代码、理清需求、定下步骤，再动手。目标和验收条件可以在对话中补写。</p>
      <PickRepo data={data} send={send} sel={sel} setSel={setSel} title="选择项目文件夹" plain blocked={blocked}>
        {opened?.plain && <p className="conflict">{opened.plain}：可以对话，不能改代码。要改代码，先建仓库并提交一次，再重新打开。</p>}
        {opened?.dirty && (
          <label className="radio">
            <input type="checkbox" disabled={blocked} checked={ack === opened.req} onChange={(e) => setAck(e.target.checked ? (opened.req ?? null) : null)} />
            有 {opened.dirtyCount} 处未提交改动。我知道对话只基于已提交的代码，不包含这些改动
          </label>
        )}
      </PickRepo>
      {notice && <p role="alert">{notice}</p>}
      <div className="actions">
        <button disabled={pending} onClick={close}>取消</button>
        <button
          className="primary"
          disabled={blocked || !ready}
          onClick={() => {
            send('new', { item: 'chat', path: opened!.path, openReq: opened!.req, withoutChanges: opened!.dirty })
          }}
        >
          <MessageSquare />
          {pending ? '正在创建…' : '开始对话'}
        </button>
      </div>
      {!opened?.plain && <p className="muted">会在仓库里登记一个 corvix/ 开头的分支和一个独立工作树，不改动你工作区里的任何文件。</p>}
    </Modal>
  )
}

// ---------- 对话 ----------

// 从文件树里提到一个文件：接在草稿后面。
export function mentionFile(task: string, path: string) {
  const now = drafts.get(task)?.text ?? ''
  drafts.set(task, { text: now + (now && !/\s$/.test(now) ? ' ' : '') + '`' + path + '` ' })
}
const returned = new Map<string, string>()

function RetryTurn({ m, target, unknown }: { m: Model; target: Extract<ChatTarget, { ok: true }>; unknown?: string }) {
  const [confirming, confirm] = useState(false)
  const [pending, wait] = useState(false)
  const stop = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => stop.current?.(), [])
  const disabled = !!m.failure || !!m.t.readOnly || pending
  const retry = () => {
    if (disabled || stop.current) return
    const id = crypto.randomUUID()
    wait(true)
    stop.current = window.workbench.subscribe(msg => {
      if (msg.id !== id && !msg.lost && !msg.data?.outage) return
      stop.current?.()
      stop.current = undefined
      wait(false)
    })
    confirm(false)
    m.send('chat-send', { id, retry: true, bind: target.bind, model: target.model,
      ...(unknown ? { retryOf: unknown, confirm: true } : {}) })
  }
  return <div className="middle">
    <button disabled={disabled} onClick={() => unknown ? confirm(true) : retry()}><RotateCcw />重试这一轮</button>
    {confirming && unknown && <Modal title="确认重试这一轮" close={() => confirm(false)}>
      <p>进程已退出，服务端结果未知。上次请求可能已计费，请先核对服务记录。</p>
      <p>将把原轮重新发给 <strong>{target.kind === 'codex' ? target.model : target.name + ' · ' + target.model}</strong>（{target.host}），可能再次计费。</p>
      {m.t.chat?.unsent && <p className="muted">退回的补充文字保留在草稿中，本次不会发送。</p>}
      <div className="actions">
        <button data-initial-focus onClick={() => confirm(false)}>取消</button>
        <button className="primary" disabled={disabled} onClick={retry}>确认重试</button>
      </div>
    </Modal>}
  </div>
}

export type ReadingPosition = { top: number; message?: string; offset: number }
export function ChatTab({ m, data, plan, positions, live, error, mentioned, configure, skills, manage, collaboration, backToTeam }: { collaboration?: Collaboration; backToTeam?: () => void; plan?: (text: string) => void; positions?: Map<string, ReadingPosition>; m: Model; data: Data; live?: Live; error: string; mentioned: number; configure: (tab?: 'profiles' | 'cli') => void; skills: Library; manage: () => void }) {
  const { t, send, history, failure } = m
  const chat = data.chat?.task === t.id ? data.chat : null
  const items = chat?.items ?? []
  const dispatches = useMemo(() => dispatchIndex(t, items, collaboration), [t, items, collaboration])
  const target = data.chatTarget
  const op = t.op
  const unknown = !!op && /状态未知|失联|待核实/.test(op.phase)
  // 中断的历史调用可能一直没有结果。只有仍能核对到的本轮调用才显示“进行中”。
  const running = (item: ChatItem) => !!op && item.op === op.id && !unknown && !failure && !m.lost
  const granted = !!target?.ok && target.granted
  // 正在输出的回复；正式的那条到了就让位。
  const typing = live && op && !op.pending && live.task === t.id && !items.some((x) => x.id === live.id) ? live : null
  const list = useRef<HTMLDivElement>(null)
  // 停在底部时跟着新内容走；只有用户自己往上翻才停下来。滚动事件会晚于内容更新到达，
  // 所以不能只看离底部多远：卡片刚换成更高的一张时，离得远不代表用户翻过。
  const stick = useRef(true)
  const top = useRef(0)
  const [away, setAway] = useState(false)
  const pending = activeApproval(op)
  const consultTail = items.at(-1)?.consult?.items.map(i => i.status).join(',')
  const tail = consultTail + '|' + items.at(-1)?.id + '|' + pending?.id + '|' + op?.queued?.length + '|' + !!op + '|' + typing?.text.length
  const toEnd = () => {
    const el = list.current
    if (!el) return
    stick.current = true
    el.scrollTop = el.scrollHeight
    top.current = el.scrollTop
  }
  // 仅记窗口内的位置，不保留正文。优先用消息定位，侧栏宽度变化时也能回到同一段。
  const positionKey = t.id + ':' + (history ? m.n : 'current')
  useLayoutEffect(() => {
    const el = list.current
    if (!el || !positions) return
    const saved = positions.get(positionKey)
    stick.current = !saved
    if (saved) {
      const anchor = Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(row => row.dataset.message === saved.message)
      el.scrollTop = anchor ? el.scrollTop + anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset : saved.top
      top.current = el.scrollTop
    } else toEnd()
    return () => {
      if (stick.current) return void positions.delete(positionKey)
      const start = el.getBoundingClientRect().top
      const anchor = Array.from(el.querySelectorAll<HTMLElement>('[data-message]')).find(row => row.getBoundingClientRect().bottom > start)
      positions.set(positionKey, { top: el.scrollTop, message: anchor?.dataset.message, offset: anchor ? anchor.getBoundingClientRect().top - start : 0 })
    }
  }, [positionKey, positions])
  useLayoutEffect(() => {
    if (stick.current) toEnd()
  }, [tail])
  // 右栏展开、窗口变宽窄都会让文字重排：原本在最底部的，重排后仍停在最底部。
  useEffect(() => {
    const el = list.current
    if (!el) return
    const watch = new ResizeObserver(() => stick.current && toEnd())
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  // 每一轮结束的地方：显示谁回答的、用时和用量。
  const { ends, authors } = useMemo(() => {
    const runs = new Map(t.operations.filter((o) => o.kind === 'chat' && o.ended).map((o) => [o.id, o]))
    // 切换接收方只影响新消息。历史署名和用量取自同一轮的运行记录。
    const authors = new Map<string, string>()
    for (const [id, { tool }] of runs) {
      if (tool?.name === 'agent') authors.set(id, tool.model || '内置智能体')
      else if (tool?.name) authors.set(id, cliName(tool.name))
    }
    const last = new Map<string, string>()
    for (const x of items) if (x.op && x.kind !== 'user' && x.kind !== 'tool' && runs.has(x.op)) last.set(x.op, x.id)
    return { ends: new Map([...last].map(([id, item]) => [item, runs.get(id)!])), authors }
  }, [items, t.operations])
  // 只有最近一份计划可以采用，旧的只供查看。
  const lastPlan = items.filter((x) => x.plan).at(-1)?.id
  // 工具结果按位置配给前面那条回复：不同模型可能用同一个编号。
  const results = useMemo(() => pairResults(items), [items])
  const queueHint = failure || m.lost ? '未确认是否送达，请重开后核对'
    : unknown ? '未确认是否送达，请核实后查看草稿'
    : op?.stopping ? '正在停止，请在结束后核对草稿'
    : '排队中，会在下一步之前告诉它'
  return (
    <>
      {!history && !t.team && !t.parentTeam && <ConversationProgress t={t} lost={!!failure} />}
      {data.consult?.task === t.id && !failure && !history && <ConsultPreview key={data.consult.id} m={m} preview={data.consult} />}
      <div
        className={collaboration ? 'talk team-talk' : 'talk'}
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) stick.current = true
          else if (el.scrollTop < top.current) stick.current = false
          top.current = el.scrollTop
          setAway(!stick.current)
        }}
      >
        {!!chat?.earlier && <p className="muted middle">更早的 {chat.earlier} 条记录没有显示，全文保存在本机</p>}
        {!items.length && <Welcome t={t} />}
        {groupLimits(foldNotes(items, (x) => ends.has(x.id))).map((group) =>
          rateLimited(group[0]) ? <details className="rate-limit" key={group[0].id} data-message={group[0].id}>
            <summary>服务限流（HTTP 429）· {group.filter(rateLimited).length} 次。请稍后手动重试，或检查服务额度。</summary>
            {group.map(x => <Fragment key={x.id}>
              <p className="note error">{time(x.at)} · {x.text}</p>
              {ends.has(x.id) && <Usage op={ends.get(x.id)!} />}
            </Fragment>)}
          </details> :
          group[0].consult ? <ConsultResult key={group[0].id} m={m} batch={group[0].consult} agents={data.agents} /> :
          group.length > 1 ? (
            <details className="notes" key={group[0].id}>
              <summary>
                {group.at(-1)!.text}，另有 {group.length - 1} 条变更
              </summary>
              {group.slice(0, -1).map((x) => (
                <Item key={x.id} x={x} results={results} live={running(x)} m={m} latest={false} />
              ))}
            </details>
          ) : (
            <Fragment key={group[0].id}>
              <Item author={authors.get(group[0].op ?? '')} dispatches={dispatches} parent={collaboration?.task} x={group[0]} results={results} live={running(group[0])} m={m} latest={!t.team && !t.parentTeam && group[0].id === lastPlan} />
              {ends.has(group[0].id) && <Usage op={ends.get(group[0].id)!} />}
            </Fragment>
          ),
        )}
        {pending && <AgentPending m={m} />}
        {op?.queued?.map((q) => (
          <div className="bubble mine waiting" key={q.id}>
            <p>{q.text}</p>
            <span className="small">{queueHint}</span>
          </div>
        ))}
        {typing?.text && (
          <div className="bubble typing">
            <Rich text={unfinished(typing.text)} />
          </div>
        )}
        {op && !pending && !unknown && !failure && !typing?.text && <Working op={op} thinking={!!typing?.thinking} />}
        {unknown && <RunActions m={m} />}
        {!t.team && !t.parentTeam && !op && chat?.retry && granted && !history && (
          <RetryTurn key={JSON.stringify([t.id, t.rev, target.bind, target.model, chat.retryUnknown])} m={m} target={target} unknown={chat.retryUnknown} />
        )}
      </div>
      {away && pending && !history && !failure && (
        <button className="jump" onClick={toEnd}>
          <ArrowDown />
          有一项在等你批准
        </button>
      )}
      {history ? (
        <p className="muted middle">正在查看历史版本。切回当前版本后才能继续对话。</p>
      ) : t.team || t.parentTeam ? (
        <div className="tc-back"><ConversationProgress t={t} lost={!!failure} />{op && !unknown && <RunActions m={m} />}<span>协作记录 · 在任务中心回复或派发</span>
          {collaboration && <Delivery task={collaboration.task} view={collaboration.view} disabled={!!failure} go={backToTeam} />}
          {backToTeam && <button className="quiet" onClick={backToTeam}>查看任务</button>}</div>
      ) : (
        <><NextTurns key={t.id} m={m} data={data} /><Composer plan={plan} key={t.id + ':' + (target?.ok ? target.bind : '')} m={m} data={data} error={error} mentioned={mentioned} granted={granted} verifying={unknown} blocked={!!failure || unknown || t.readOnly === true} configure={configure} skills={skills} manage={manage} /></>
      )}
    </>
  )
}

// 计划代码块还没写完时是半截 JSON，不直接显示，写完后会变成计划卡片。
function unfinished(text: string): string {
  for (const m of text.matchAll(/^```([a-z-]*)/gm)) {
    const rest = text.slice(m.index + m[0].length)
    if (m[1] === 'corvix-plan' || (!rest && m[1] && 'corvix-plan'.startsWith(m[1]))) return text.slice(0, m.index) + '正在写分步计划…'
  }
  return text
}

function Welcome({ t }: { t: Task }) {
  return (
    <div className="welcome">
      <h2>{t.chat?.agent?.title || t.repo.source?.split('/').pop()}</h2>
      <p className="muted">{t.chat?.agent ? '说说你想解决的问题。新对话从独立的上下文开始。' : '可以从提问开始，例如“这个项目的登录流程是怎么走的？”，也可以直接说想做什么，让它先给出分步计划。'}</p>
    </div>
  )
}

function rateLimited(item: ChatItem) {
  return item.kind === 'note' && item.tone === 'error' && /^模型服务返回 HTTP 429\b/.test(item.text)
}

// 只收起连续限流及同一轮紧随其后的退出说明，其他错误和用户消息仍留在原处。
function groupLimits(groups: ChatItem[][]) {
  const out: ChatItem[][] = []
  for (const group of groups) {
    const current = group[0]
    const last = out.at(-1)
    const previous = last?.at(-1)
    const exit = current.op && current.op === previous?.op && current.kind === 'note' &&
      current.tone === 'error' && current.text === '这一轮没有正常结束 · 非零退出'
    if (last && rateLimited(last[0]) && group.length === 1 && (rateLimited(current) || exit)) last.push(current)
    else out.push(group)
  }
  return out
}

function Usage({ op }: { op: Op }) {
  // Codex 会报实际用的模型；旧记录没有，就写设置里指定的。
  const model = op.usage?.models?.join(' → ') || op.usage?.model || op.tool?.model
  const who = op.tool?.name === 'agent' ? op.tool.model : cliName(op.tool?.name || 'codex') + (model ? ' ' + modelLabel(op.tool?.name || '', model) : '')
  const hit = hitRate([op.usage])
  const used = totalTokens([op])
  const cost = money(op.usage) ?? totalMoney([op])
  const s = op.approved && op.ended ? (op.ended - op.approved) / 1000 : 0
  return (
    <p className="usage">
      <span>{who}</span>
      {s > 0 && <span>{s < 60 ? s.toFixed(1) + ' 秒' : Math.floor(s / 60) + ' 分 ' + Math.round(s % 60) + ' 秒'}</span>}
      {used && <span>输入 {tokens(used.input, used.estimated)}</span>}
      {hit && <span title="这一轮的输入里，命中缓存的比例">缓存命中 {hit}</span>}
      {used && <span>输出 {tokens(used.output, used.estimated)}</span>}
      {cost && <span className={cost.text === '金额未知' ? 'cost-unknown' : undefined} title={cost.title}>{cost.text}</span>}
      {op.phase !== '正常退出' && <span className="mark yellow">{op.phase}</span>}
    </p>
  )
}

function Item({ x, results, live, m, latest, dispatches, parent, author }: {
  author?: string
  dispatches?: ReturnType<typeof dispatchIndex>; parent?: Task; x: ChatItem; results: Map<string, string | undefined>; live: boolean; m: Model; latest: boolean }) {
  if (x.kind === 'tool') return null
  if (x.kind === 'user' && parent && dispatches) {
    const packet = dispatches.sent.get(x)
    if (packet && packet.kind !== 'ask') {
      return <DispatchBrief item={x} task={parent} turn={packet} />
    }
  }
  if (x.kind === 'user')
    return (
      <div className="bubble mine" data-message={x.id}>
        <div className="grow">
          <SkillChips list={(x.skills ?? []).map((name) => ({ id: name, name }))} />
          <p>{x.text}</p>
        </div>
        <time>{time(x.at)}</time>
      </div>
    )
  if (x.kind === 'summary')
    return (
      <details className="step">
        <summary>较早的对话已整理成摘要，原文仍在本机</summary>
        <Rich text={x.text} />
      </details>
    )
  if (x.kind === 'step') return <CodexStep x={x} />
  if (x.kind === 'note') return <p className={'note ' + (x.tone ?? '')}>{x.text}</p>
  const turn = dispatches?.answers.get(x)
  const verdict = confirmedVerdict(x, turn)
  const content = verdict ? x.text.trimEnd().slice(0, -(verdict.length + 2)).trimEnd() : x.text
  return (
    <div className="bubble" data-message={x.id}>
      <div className="desk-author"><Avatar icon={turn?.role} /><b>{m.t.chat?.agent?.title || author || m.executor}</b>
        {verdict && <Verdict value={verdict} />}
        <time title={time(x.at)}>{time(x.at).slice(0, 5)}</time>
      </div>
      {content && <Rich text={content} />}
      {x.plan && <PlanCard plan={x.plan} from={x.id} m={m} latest={latest} />}
      {x.tone === 'partial' && <span className="small warn">这条回复没有说完</span>}
      {bundle(x, results).map((g) =>
        g.length > 1 ? <Reads key={g[0].id} list={g} results={results} owner={x.id} /> : <Step key={g[0].id} name={g[0].name} args={g[0].args} result={results.get(x.id + ' ' + g[0].id)} live={live} />,
      )}
    </div>
  )
}

// 每种操作写成“做什么、对谁”两栏。
const STEP: Record<string, (a: string) => [string, string]> = {
  list_dir: (a) => ['查看', (field(a, 'path') || '.') + ' 目录'],
  read_file: (a) => ['读取', field(a, 'path') + (field(a, 'start_line') ? '，第 ' + field(a, 'start_line') + ' 行起' : '')],
  search: (a) => ['搜索', '“' + field(a, 'query') + '”'],
  propose_patch: (a) => ['补丁', field(a, 'summary') || '没有说明'],
  run_command: (a) => ['运行', commandText(a) || '参数无效的命令'],
}
function outcome(name: string, r: string | undefined, live: boolean): [string, string] {
  if (r == null) return live ? ['进行中', ''] : ['结果未知', 'warn']
  if (/^\{"rejected":true/.test(r)) return ['已拒绝', 'warn']
  if (/^\{"halted":true/.test(r)) return ['没有执行', 'warn']
  if (/^\{"interrupted":true/.test(r)) return ['结果未知', 'warn']
  if (/^\{"error":/.test(r)) return [field(r, 'error') || '没有执行', 'warn']
  if (name === 'propose_patch') return ['已写入 ' + (r.match(/"status":"written"/g)?.length ?? 0) + ' 个文件', '']
  if (name === 'run_command') {
    const end = agentCommand(r)
    if (!end) return [field(r, 'error') || '没有启动', 'warn']
    return end.ok ? ['退出码 0', ''] : [end.result, 'warn']
  }
  return ['', '']
}
type Call = { id: string; name: string; args: string }
// 同一条回复里连着读几个文件，合成一行；没读成的单独列出来。
function bundle(x: ChatItem, results: Map<string, string | undefined>): Call[][] {
  const out: Call[][] = []
  const fine = (c: Call) => c.name === 'read_file' && !/^\{"(error|interrupted)":/.test(results.get(x.id + ' ' + c.id) ?? '{"error":')
  for (const c of x.calls ?? []) {
    const last = out.at(-1)
    if (last && fine(c) && fine(last[0])) last.push(c)
    else out.push([c])
  }
  return out
}
function Reads({ list, results, owner }: { list: Call[]; results: Map<string, string | undefined>; owner: string }) {
  const names = list.map((c) => field(c.args, 'path')).join('，')
  return (
    <details className="step">
      <summary>
        <span className="kind">读取</span>
        <span className="what" title={names}>
          {names}
        </span>
        <span className="mark">{list.length} 个文件</span>
      </summary>
      {list.map((c) => (
        <pre className="console short" key={c.id}>
          {results.get(owner + ' ' + c.id)}
        </pre>
      ))}
    </details>
  )
}
function Step({ name, args, result, live }: { name: string; args: string; result?: string; live: boolean }) {
  const [text, tone] = outcome(name, result, live)
  const [kind, what] = Object.hasOwn(STEP, name) ? STEP[name](args) : ['操作', name]
  return (
    <details className="step">
      <summary>
        <span className="kind">{kind}</span>
        <span className="what" title={what}>
          {what}
        </span>
        <span className={'mark ' + (tone === 'warn' ? 'yellow' : /^(已写入|退出码 0)/.test(text) ? 'green' : '')}>{text}</span>
      </summary>
      <pre className="console short">{result ?? '还没有结果'}</pre>
    </details>
  )
}

const CODEX_STATUS: Record<string, string> = { declined: '已拒绝', interrupted: '已中断', failed: '失败', inProgress: '进行中', completed: '' }
function CodexStep({ x }: { x: ChatItem }) {
  const end = x.name === 'command' ? codexCommand(x.status, x.exit) : null
  const bad = end ? !end.ok : x.status !== 'completed'
  const status = x.status && Object.hasOwn(CODEX_STATUS, x.status) ? CODEX_STATUS[x.status] : '结果未知'
  const label = end ? (end.ok ? '退出码 0' : end.result) : status
  const files = x.files?.map((f) => ({ create: '新增 ', modify: '', delete: '删除 ' })[f.action] + f.path).join('，')
  return (
    <details className="step">
      <summary>
        <span className="kind">{x.name === 'command' ? '运行' : '修改'}</span>
        <span className="what" title={x.name === 'command' ? x.title : files || x.title}>
          {x.name === 'command' ? x.title : files || x.title}
        </span>
        <span className={'mark ' + (bad ? 'yellow' : label ? 'green' : '')}>{label}</span>
      </summary>
      <pre className="console short">{x.text || '没有输出'}</pre>
    </details>
  )
}

function Working({ op, thinking }: { op: NonNullable<Task['op']>; thinking: boolean }) {
  const [now, tick] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const s = Math.max(0, Math.round((now - (op.approved ?? now)) / 1000))
  return (
    <p className="note working">
      <Loader />
      {op.stopping ? '正在停止' : op.teamExit ? '等待进程组退出' : (!thinking && op.step) || '思考中'} · {s} 秒
    </p>
  )
}

// 只切换当前对话。可带入的历史由调度器按接收方决定。
function Switcher({ m, data, disabled }: { m: Model; data: Data; disabled: boolean }) {
  const s = data.settings
  if (!s) return null
  const now = m.t.chat?.executor ?? s.executor
  return <ModelPicker settings={s} usage="chat" label="这个对话用的模型" disabled={disabled}
    value={now.kind === 'invalid' ? undefined : now} change={(value) => m.send('chat-executor', { value })} />
}

function Composer({ m, data, plan, error, mentioned, granted, verifying, blocked, configure, skills, manage }: { plan?: (text: string) => void; m: Model; data: Data; error: string; mentioned: number; granted: boolean; verifying: boolean; blocked: boolean; configure: (tab?: 'profiles' | 'cli') => void; skills: Library; manage: () => void }) {
  const { t, send } = m
  const target = data.chatTarget
  const op = t.op
  const [currentDraft, setText] = useState(() => drafts.get(t.id))
  const draft = currentDraft?.text ?? ''
  const [sent, setSent] = useState(() => sending.has(t.id))
  const setDraft = (text: string) => {
    const next = { text }
    drafts.set(t.id, next)
    setText(next)
  }
  const box = useRef<HTMLTextAreaElement>(null)
  // 选用的技能。“/”菜单按光标位置打开；at 是菜单里选中的第几个。
  // 文字按对话保留，草稿技能只属于选用时的接收方。切换页签后重新挂载也要核对。
  const bind = target?.ok ? target.bind : ''
  const [picks, setPicks] = useState(() => draftSkills(t.id, bind))
  const keep = (list: typeof picks) => {
    saveDraftSkills(t.id, bind, list)
    setPicks(list)
  }
  const [slash, setSlash] = useState<ReturnType<typeof slashAt>>(null)
  const [at, setAt] = useState(0)
  const link = t.chat?.agent
  const acp = target?.ok && (target.kind === 'agy' || target.kind === 'dsh' || target.kind === 'claude')
  const mention = useMentions(m, data.agents ?? [], box, draft, setDraft, !!acp || !!link || !!op || blocked)
  const consulting = mention.picks.length > 0
  const waiting = t.consults?.some(b => b.items.some(i => i.status === 'sending' || (i.status === 'unknown' && !i.checked)))
  const consultProblem = !consulting ? '' : mention.invalid ? '岗位已变更或不可用，请替换或移除。' :
    waiting ? '请先等待已有咨询结束或核实上次请求。' : picks.length ? '咨询只发送文字，请先移除技能。' :
    draft.length > 2000 ? '咨询最多 2000 字，请缩短问题。' : op ? '当前操作结束后可咨询。' : ''
  const agent = link && data.agents?.find((a) => a.id === link.id)
  const tooLong = draft.length > 20000
  const hint = m.lost ? '调度失联，请复制草稿后退出并重开'
    : m.failure ? '暂时无法发送，请查看错误提示'
    : verifying ? '请先核实进程与磁盘'
    : op?.stopping ? '正在停止，暂时无法发送'
    : op && t.chat?.unsent ? '退回的补充仍在草稿里，本轮结束后可发送'
    : acp ? (op ? '等待本轮结束或停止' : '发消息给 ' + target.name)
    : op ? '它正在工作，可以随时补充或纠正'
    : consulting ? '写下想问的问题，可继续输入 @ 添加岗位' :
      agent ? '发消息给' + agent.name : '说说想做什么，输入 @ 咨询岗位，/ 选用技能'
  const usable = skills.list.filter((s) => s.enabled && !s.error && !picks.some((p) => p.id === s.id))
  const options = slash ? matchSkills(usable, slash.query) : []
  const full = picks.length >= 3
  // 打的字对不上任何技能时不挡着，照常当普通文字。
  const menu = !!slash && !op && (options.length > 0 || !slash.query)
  const follow = (el: HTMLTextAreaElement) => {
    if (link || acp) return
    mention.follow(el)
    const next = !consulting && el.selectionStart === el.selectionEnd ? slashAt(el.value, el.selectionStart) : null
    if (next && !slash) void skills.reload()
    if (next?.query !== slash?.query || next?.from !== slash?.from) setAt(0)
    setSlash(next)
  }
  const add = (s: { id: string; name: string }) => {
    const el = box.current!
    if (full) return
    if (slash) {
      const from = slash.from
      setDraft(cutSlash(draft, slash, el.selectionStart))
      requestAnimationFrame(() => el.setSelectionRange(from, from))
    }
    keep([...picks, { id: s.id, name: s.name }])
    setSlash(null)
    el.focus()
  }
  const seen = useRef(mentioned)
  useEffect(() => {
    if (seen.current === mentioned) return
    seen.current = mentioned
    setText(drafts.get(t.id))
    setPicks(draftSkills(t.id, bind))
    box.current?.focus()
  }, [mentioned])
  // 从 Skills 页面带着技能过来时，直接就能接着打字。
  useEffect(() => {
    if (picks.length) box.current?.focus()
  }, [granted])
  // 只有本次发送的回执能解除等待。其他操作的错误不应提前解锁发送按钮。
  useLayoutEffect(() => {
    if (sending.has(t.id)) return
    if (!sent && (!currentDraft || drafts.has(t.id))) return
    setText(drafts.get(t.id))
    setPicks(draftSkills(t.id, bind))
    setSent(false)
  }, [sent, data, error])
  // 上一轮结束时没来得及用上的插话，放回输入框。
  const unsent = t.chat?.unsent
  useEffect(() => {
    if (!unsent || returned.get(t.id) === unsent.id) return
    returned.set(t.id, unsent.id)
    const current = drafts.get(t.id)?.text
    setDraft(current ? unsent.text + '\n\n' + current : unsent.text)
  }, [unsent?.id])
  const spent = [...t.operations, op]
  const used = totalTokens(spent)
  const cost = totalMoney(spent)
  const switcher = link ? <span className="agent-model" title={target?.ok ? target.model : link.title}>{target?.ok ? target.model : link.title}</span> : <Switcher m={m} data={data} disabled={blocked || !!op} />
  const role = t.chat?.agent ? agent?.executor : t.chat?.executor ?? data.settings?.executor
  const cli = role?.kind === 'cli'
  const issue = cliProblem(data, role)
  if (!target?.ok || issue)
    return (
      <div className="composer">
        <p className="conflict">{issue || (!target?.ok && target?.reason) || '正在读取设置'}</p>
        <div className="actions inline">
          {switcher}
          <button className="primary" disabled={m.lost} onClick={() => configure(cli ? 'cli' : 'profiles')}>
            <Gear />{link ? '前往智能体中心' : cli ? '检查本机 CLI' : '打开设置'}
          </button>
          {cli && !link && <button disabled={m.lost} onClick={() => configure('profiles')}>连接模型服务</button>}
        </div>
      </div>
    )
  if (!granted)
    return (
      <div className="composer">
        <p>
          <strong>{t.chat?.grant ? '换了接收方，请确认一次' : '开始前请确认'}</strong>
        </p>
        {agent && <details className="agent-consent"><summary>{agent.name} · 查看将发送的岗位提示词及 {agent.skills.length} 个技能</summary>
          <p>{agent.prompt}</p>
          {agent.skills.map((s) => <code key={s.id}>{s.title} </code>)}
          <p>工作目录 · {agent.directory || '独立对话空间'}。首次发送附上绑定技能正文，附件按需读取。</p>
        </details>}
        {acp ? <p>使用本机 <strong>{target.name}</strong> 的 <code>{target.model}</code>，接收方为 {target.host}。{target.kind === 'dsh' ? '模型目录不代表有免费额度，服务商可能按量收费。' : '用量按登录账户的规则计算。'}请确认程序路径 <code>{target.cliPath}</code>。</p> : target.kind === 'codex' ? (
          <p>
            {target.cliPath && <>本机工具 <code>{target.cliPath}</code>。<br /></>}
            你的消息，以及 Codex 读到的项目文件，会由本机 Codex 用你自己的登录发给 OpenAI，用量计入你的订阅。同意后，这个对话里的消息直接发送。
            {agent?.access === 'read' ? '此岗位使用只读沙箱。' : '允许改代码后，Codex 在沙箱里直接修改这个对话的工作树，不逐条询问，要联网或写到外面时才来问你。'}它会加载你自己的 Codex 配置（例如 MCP 和 hooks），那部分不受这里的只读和沙箱限制。
            沙箱只限制写入和联网，不限制读取：Codex 可能读到项目以外的文件，例如它自己的记忆。
            Codex 还会在本机 <code>~/.codex</code> 里另存一份会话，Corvix 清理自己的记录时不会改动那一份。
          </p>
        ) : (
          <p>
            你的消息和模型读到的项目文件会发给 <strong>{target.name}</strong>（<code>{target.host}</code>）的 <code>{target.model}</code>，按服务计费。
            {t.chat?.grant?.host === target.host && target.bind !== t.chat.grant.bind && (
              <>主机相同，但服务配置、地址或凭据已变。授权标识 <code>{t.chat.grant.bind.slice(0, 8)} → {target.bind.slice(0, 8)}</code>。</>
            )}
            同意后，这个对话里的消息直接发送。{agent?.access === 'read' ? '此岗位只读，不能写入或执行命令。' : agent && !agent.commands ? '补丁需逐次批准，此岗位禁止运行命令。' : '每个补丁、每条命令仍要你逐次批准。'}
            {!agent && '之后换成这个服务的其他模型，不再另外询问。'}
          </p>
        )}
        {acp ? <p>只发送本次文字和本对话同连接、同模型最近 6 轮已完成的文字。每轮在空目录连接，不附带项目、技能或其他模型的历史。会拒绝工具授权请求，工具自身规则和本机记录仍适用。确认后还需手动发送。</p> : target.kind === 'api' && !link ? (
          <p>确认只授权，不会立即发送。下次发送会带上历史消息、公开回复和操作摘要，不转交其他 API 服务的命令输出、技能正文或附件。需要的技能请在新服务重新选用。</p>
        ) : !!data.chat?.items.some((x) => x.kind === 'user') && <p>前面的对话会一起交给它。</p>}
        <div className="actions inline">
          {switcher}
          {target.previous && (
            <button disabled={blocked || !!op} onClick={() => send('chat-executor', { value: target.previous?.role, returnBind: target.previous?.bind, pendingBind: target.bind })}>
              取消切换，回到 {target.previous.name} · {target.previous.role.model}
            </button>
          )}
          <button className="primary" disabled={blocked || !!op} onClick={() => send('chat-grant', { bind: target.bind })}>
            <ShieldCheck />
            同意，继续
          </button>
        </div>
      </div>
    )
  const access = t.chat?.access ?? 'read'
  // 主进程忽略超过上限的命令。按实际发送的字段核对，先用与 UUID 等长的占位符。
  const header = commandHeader(t, data.epoch, '0'.repeat(36), 'chat-send')
  const tooLarge = !tooLong && JSON.stringify({
    ...header, bind, returned: unsent?.id, text: draft.trim(), skills: picks.length ? picks.map(s => s.id) : undefined,
  }).length > 65536
  const limit = tooLong || tooLarge
  const can = !(acp && (op || picks.length)) && !mention.unchosen && !blocked && !consultProblem && !sent && !limit && !!draft.trim() && !op?.stopping && !(op && (picks.length || unsent))
  const queueProblem = picks.length ? '下一轮只暂存文字，请先移除技能' : draft.length > 4000 ? '下一轮最多 4000 字' :
    (t.nextCount ?? 0) >= 10 ? '队列已有 10 条，请先处理' : ''
  const enqueue = () => {
    if (!can || queueProblem || sending.has(t.id)) return
    const id = crypto.randomUUID()
    sending.set(t.id, { id, bind, draft: currentDraft, picks, next: true })
    setSent(true)
    send('next-turn', { id, action: 'add', returned: unsent?.id, queueRev: t.queueRev ?? 0, text: draft })
  }
  const sendTitle = limit ? '请先分段发送' : blocked || op?.stopping ? '暂时无法发送' : acp && op ? '请等待本轮结束' : op ? '插话：在它做下一步之前告诉它（回车）' : '发送（回车）'
  const submit = () => {
    if (!can || sending.has(t.id)) return
    if (consulting) {
      send('consult', { action: 'prepare', agents: mention.picks.map(({ id, rev }) => ({ id, rev })), text: draft.trim() })
      return
    }
    const id = crypto.randomUUID()
    sending.set(t.id, { id, bind, draft: currentDraft, picks })
    setSent(true)
    send('chat-send', { id, bind: target.bind, returned: unsent?.id, text: draft.trim(), ...(picks.length ? { skills: picks.map((s) => s.id) } : {}) })
  }
  return (
    <div className="composer">
      {mention.menu}
      {mention.chips}
      {mention.unchosen && !mention.open && <p className="small" role="status">请用 @ 菜单选择岗位，并移除正文中未选定的 @ 名称。</p>}
      {menu && <SkillMenu list={options} at={at} move={setAt} pick={add} full={full} empty={!usable.length} manage={manage} />}
      {agent && !!agent.skills.length && <SkillChips list={agent.skills.map((s) => ({ id: s.id, name: s.title }))} />}
      <SkillChips list={picks} drop={(id) => keep(picks.filter((s) => s.id !== id))} />
      {m.lost && draft && <p className="conflict" role="alert">{hint}。关闭窗口后未发送的文字可能丢失。</p>}
      {tooLong && <p id="draft-limit" className="conflict" role="alert">草稿共 {draft.length} 字。每次最多发送 20000 字，请先复制保留全文，再分段发送。</p>}
      <textarea
        ref={box}
        role="combobox"
        aria-expanded={menu || mention.open}
        aria-controls={mention.open ? 'person-options' : 'skill-options'}
        aria-activedescendant={mention.active || (menu && options.length && !full ? menuId(at) : undefined)}
        aria-label="消息"
        aria-invalid={limit || undefined}
        aria-describedby={limit ? 'draft-limit' : undefined}
        value={draft}
        placeholder={hint}
        onChange={(e) => {
          setDraft(e.target.value)
          follow(e.target)
        }}
        onSelect={(e) => follow(e.currentTarget)}
        onBlur={() => { setSlash(null); mention.close() }}
        onKeyDown={(e) => {
          // 输入法选词时的按键都不处理。
          if (e.nativeEvent.isComposing || e.keyCode === 229) return
          if (mention.onKey(e)) return
          if (menu) {
            if (e.key === 'Escape') {
              e.preventDefault()
              return setSlash(null)
            }
            if (options.length && !full) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                return setAt((at + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
              }
              if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
                e.preventDefault()
                return add(options[at])
              }
            }
          }
          if (e.key === 'Backspace' && !draft && picks.length) return keep(picks.slice(0, -1))
          if (e.key !== 'Enter' || e.shiftKey) return
          e.preventDefault()
          submit()
        }}
      />
      {tooLarge ? (
        <p id="draft-limit" className="conflict" role="alert">消息过大，可能含有较多特殊字符。请先复制保留全文，再分段发送。</p>
      ) : null}
      {consulting ? <>
        <div className="row consult-compose">
          <small className="grow">{consultProblem || '只读咨询 · 仅发送问题和各自的岗位说明'}</small>
          <button className="primary" disabled={!can} onClick={submit}>预览咨询 · {mention.picks.length} 岗<ArrowUp /></button>
        </div>
      </> : <>
      <div className="row">
        {!acp && !t.repo.plain && (!agent || agent.access === 'write') && <div className="segment" role="group" aria-label="权限">
          {(['read', 'write'] as const).map((k) => (
            <button key={k} className={access === k ? 'active' : ''} aria-pressed={access === k} disabled={!!op || blocked} onClick={() => access !== k && send('chat-access', { access: k })}>
              {k === 'read' ? '只读讨论' : '允许改代码'}
            </button>
          ))}
        </div>}
        {switcher}
        <button className="quiet" aria-label="打开设置" title="在设置里增加或检测模型" disabled={m.lost} onClick={() => configure(acp ? 'cli' : undefined)}>
          <Gear />
        </button>
        <span className="grow" />
        {op && !op.stopping && !op.teamExit && !verifying && op.pid && (
          <button className="red" disabled={m.lost} onClick={() => send('stop')}>
            <Square />
            停止
          </button>
        )}
        {!acp && !link && !op && <button className="quiet role-trigger" disabled={blocked} aria-label="咨询岗位" title="输入 @ 咨询多个岗位" onClick={() => mention.display()}><AtSign /></button>}
        {!acp && plan && !op && <button className="quiet plan-from-chat" disabled={blocked || draft.length > 2000}
          title={draft.length > 2000 ? '需求最多 2000 字' : '仅带入输入框文字，保留原草稿，不带文件、技能或历史'}
          onClick={() => plan(draft)}><ListChecks />协作计划</button>}
        {!acp && (op || draft.trim()) && <button className="quiet enqueue" disabled={!can || !!queueProblem}
          title={queueProblem || '只放入本机待发队列，稍后手动确认'} onClick={enqueue}><ListOrdered />下一轮</button>}
        <button className="primary send" disabled={!can} aria-label="发送" title={sendTitle} onClick={submit}>
          {op && !acp && '插话'}<ArrowUp />
        </button>
      </div>
      <p className="small">
        {!acp && op && !unsent && (queueProblem ? queueProblem + ' · ' : '插话交给当前轮，下一轮只暂存 · ')}
        {acp ? '仅文字 · 不附带项目文件' : access === 'read' ? '只能看代码' : target.kind === 'codex' ? '在沙箱里直接改，越界时来问你' : agent && !agent.commands ? '仅可提出补丁，命令已禁用' : '补丁和命令仍逐次批准'} · 发给 {target.host} · {target.kind === 'codex' ? 'Codex 登录账户' : target.billing || '服务商计费'}
        {used && ` · 已用 ${tokens(used.input, used.estimated)} / ${tokens(used.output, used.estimated)} tokens`}
        {cost && cost.text !== '金额未知' && (
          <>
            {' · '}
            <span title={cost.title}>{cost.text}</span>
          </>
        )}
        {op && (picks.length ? ' · 技能要等这一轮结束再用，可以先去掉它' : ' · 这一轮结束后可以换模型')}
      </p>
      </>}
    </div>
  )
}

// ---------- 分步计划 ----------

// 模型给出的计划。用户可以直接采用，也可以先修改；采用后才生效。
function PlanCard({ plan, from, m, latest }: { plan: NonNullable<ChatItem['plan']>; from: string; m: Model; latest: boolean }) {
  const [editing, edit] = useState(false)
  const { t } = m
  if (plan.error || !plan.steps) return <p className="conflict">模型给出了分步计划，但格式不对：{plan.error}。可以让它重新给一份，或在右侧自己写。</p>
  const steps = plan.steps
  const off = !!t.op || !!m.failure || m.history || !!t.readOnly
  return (
    <article className="plan">
      <h3>
        <ListOrdered />
        分步计划 <span className="end small">{steps.length} 步</span>
      </h3>
      <ol>
        {steps.map((s, i) => (
          <li key={i}>
            <strong>{s.title}</strong>
            <p>{s.goal}</p>
            <ul>
              {s.conditions.map((c) => (
                <li key={c.id}>{c.text}</li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
      {t.repo.plain ? (
        <p className="muted">普通文件夹只能对话，不能按计划改代码。</p>
      ) : t.chat?.planFrom === from ? (
        <p className="muted">已按这份计划确认，在右侧逐步进行。</p>
      ) : latest ? (
        <PlanActions key={[m.epoch, t.rev, off].join('-')} m={m} steps={steps} from={from} off={off} edit={() => edit(true)} />
      ) : (
        <p className="muted">后面有更新的计划。</p>
      )}
      {editing && <PlanForm initial={steps} from={from} m={m} superseded={!latest} close={() => edit(false)} />}
    </article>
  )
}

// 直接采用也要等待回执。成功后卡片会根据 planFrom 自行收起按钮。
function PlanActions({ m, steps, from, off, edit }: { m: Model; steps: PlanStep[]; from: string; off: boolean; edit: () => void }) {
  const { save, readOnly, pending, notice } = useChatEdit(m)
  const adopt = () => save({ steps: steps.map(s => ({ ...s, conditions: s.conditions.map(c => c.text) })), from })
  return (
    <>
      <div className="actions inline">
        <button disabled={off || readOnly} onClick={edit}>先修改</button>
        <button className="primary" disabled={off || readOnly} onClick={adopt}>
          <Check />
          {pending ? '正在保存…' : '采用这个计划'}
        </button>
      </div>
      {!off && notice && <p className="conflict" role="alert">{notice}</p>}
    </>
  )
}

function PlanForm({ initial, from, m, close, superseded }: { initial: PlanStep[]; from?: string; m: Model; close: () => void; superseded?: boolean }) {
  const { save, dismiss, readOnly, pending, notice, warn, original: t } = useChatEdit(m, close, superseded)
  const [steps, setSteps] = useState(() => initial.map((s) => ({ title: s.title, goal: s.goal, conditions: s.conditions.map((c) => c.text).join('\n') })))
  useEffect(() => warn(''), [warn, steps])
  const kept = (t.plan ?? []).filter((s) => s.status !== 'todo').length
  const set = (i: number, change: Partial<(typeof steps)[number]>) => setSteps(steps.map((s, k) => (k === i ? { ...s, ...change } : s)))
  const move = (i: number, by: number) => {
    const next = [...steps]
    const [x] = next.splice(i, 1)
    next.splice(i + by, 0, x)
    setSteps(next)
  }
  const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean)
  const entries = steps.map(s => ({ title: s.title.trim(), goal: s.goal.trim(), conditions: lines(s.conditions) }))
  const invalid = entries.findIndex(s => s.title.length > 80 || s.goal.length > 2000 || s.conditions.length > 10 || s.conditions.some(c => c.length > 300))
  const limit = kept + steps.length > 12 ? '加上已开始的步骤，计划最多 12 步。' :
    invalid < 0 ? '' : '请缩短第 ' + (kept + invalid + 1) + ' 步。标题最多 80 字，目标最多 2000 字，验收条件最多 10 条，每条最多 300 字。'
  const ready = !readOnly && !limit && kept + entries.length > 0 && entries.every(s => s.title && s.goal && s.conditions.length)
  return (
    <Modal title="修改计划" close={dismiss}>
      <p className="muted">{kept ? `前 ${kept} 步已经开始或完成，不在这里修改。` : ''}每步单独复核和验收，验收后自动提交到任务分支 {t.repo.branch}，不合并，不推送。</p>
      {steps.map((s, i) => (
        <section className="form planstep" key={i}>
          <div className="row">
            <code className="accent">第 {kept + i + 1} 步</code>
            <input className="grow" type="text" aria-label={'第 ' + (kept + i + 1) + ' 步标题'} readOnly={readOnly} value={s.title} placeholder="一句话标题" onChange={(e) => set(i, { title: e.target.value })} />
            <button className="quiet" aria-label="上移" disabled={readOnly || !i} onClick={() => move(i, -1)}>
              <ArrowUp />
            </button>
            <button className="quiet" aria-label="下移" disabled={readOnly || i === steps.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown />
            </button>
            <button className="quiet" aria-label="删除这一步" disabled={readOnly} onClick={() => setSteps(steps.filter((_, k) => k !== i))}>
              <Trash2 />
            </button>
          </div>
          <label className="field">
            目标
            <textarea readOnly={readOnly} value={s.goal} onChange={(e) => set(i, { goal: e.target.value })} />
          </label>
          <label className="field">
            验收条件（每行一条，1 到 10 条，每条最多 300 字）
            <textarea readOnly={readOnly} value={s.conditions} onChange={(e) => set(i, { conditions: e.target.value })} />
          </label>
        </section>
      ))}
      <button className="more" disabled={readOnly || kept + steps.length >= 12} onClick={() => setSteps([...steps, { title: '', goal: '', conditions: '' }])}>
        <Plus />
        添加一步
      </button>
      {(notice || limit) && <p className="conflict" role="alert">{notice || limit}</p>}
      <div className="actions">
        <button onClick={dismiss} disabled={pending}>{readOnly && !pending ? '关闭' : '取消'}</button>
        <button
          className="primary"
          disabled={!ready}
          onClick={() => save({ steps: entries, from })}
        >
          <Check />
          {pending ? '正在保存…' : '确认计划'}
        </button>
      </div>
    </Modal>
  )
}

// 检视栏里的计划进度。
export function PlanPanel({ m, data, go }: { m: Model; data: Data; go: (i: number) => void }) {
  const { t, send } = m
  const [editing, edit] = useState(false)
  if (m.history && !editing) return null
  const plan = t.plan ?? []
  const next = plan.find((s) => s.status === 'todo')
  const doing = plan.some((s) => s.status === 'doing')
  const granted = data.chatTarget?.ok && data.chatTarget.granted
  const off = !!t.op || !!m.failure || m.history || t.readOnly === true
  const commits = plan.filter((s) => s.commit).length
  return (
    <section className="block">
      <div className="title">
        <h3>分步计划</h3>
        {plan.length > 0 && (
          <span className="small">
            {plan.filter((s) => s.status === 'done').length}/{plan.length}
          </span>
        )}
      </div>
      {!plan.length && <p className="muted">大任务可以让它先给出分步计划，逐步复核和验收；也可以自己写。</p>}
      <ol className="steps">
        {plan.map((s) => (
          <li key={s.id} className={s.status}>
            <div>
              <strong>{s.title}</strong>
              {s.status === 'done' && <span className="small">{s.commit ? '已验收 · 提交 ' + s.commit.slice(0, 7) : '已验收 · 没有改动'}</span>}
              {s.status === 'doing' && <span className="small">进行中，做完去复核和验收</span>}
              {s === next && !doing && (
                <button
                  className="primary"
                  disabled={off || !granted || t.chat?.access !== 'write'}
                  onClick={() => {
                    send('chat-send', { step: s.id })
                    go(0)
                  }}
                >
                  <Play />
                  开始这一步
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {next && !doing && t.chat?.access !== 'write' && <p className="muted">先在输入框旁切换到“允许改代码”，再开始。</p>}
      {plan.length > 0 && !next && !doing && (
        <p className="muted">
          计划全部完成。任务分支 <code>{t.repo.branch}</code> 上有 {commits} 个提交，由你自己决定怎么合并。
        </p>
      )}
      <button disabled={off} onClick={() => edit(true)}>
        {plan.length ? '调整后面的步骤' : '自己写计划'}
      </button>
      {editing && <PlanForm initial={plan.filter((s) => s.status === 'todo')} m={m} close={() => edit(false)} />}
    </section>
  )
}

// ---------- 目标与验收条件 ----------

export function ChatGoal({ m }: { m: Model }) {
  const { t } = m
  const [editing, edit] = useState(false)
  if (m.history && !editing) return null
  return (
    <>
      {!t.conditions?.length && <p className="muted">还没有验收条件。写好之后，这个对话里的改动就能申请复核和验收。</p>}
      <button disabled={!!t.op || !!t.readOnly || !!m.failure || m.history} onClick={() => edit(true)}>
        <ListChecks />
        {t.conditions?.length ? '修改目标和条件' : '写目标和验收条件'}
      </button>
      {editing && <GoalForm m={m} close={() => edit(false)} />}
    </>
  )
}
function GoalForm({ m, close }: { m: Model; close: () => void }) {
  const { save, dismiss, readOnly, pending, notice, warn, original: t } = useChatEdit(m, close)
  const [goal, setGoal] = useState(t.goal ?? '')
  const [list, setList] = useState<string[]>(t.conditions?.length ? t.conditions.map((c) => c.text) : [''])
  useEffect(() => warn(''), [warn, goal, list])
  const filled = list.map((c) => c.trim()).filter(Boolean)
  const long = list.findIndex(c => c.trim().length > 300)
  const limit = goal.trim().length > 2000 ? '目标最多 2000 字，请缩短后保存。' :
    long < 0 ? '' : '验收条件 C' + (long + 1) + ' 超过 300 字，请缩短后保存。'
  return (
    <Modal title="目标与验收条件" close={dismiss}>
      {!!t.conditions?.length && <p className="conflict">修改后会形成新版本：已有的复核和核实记录都算旧版本，需要重新来过。</p>}
      <label className="field">
        目标
        <textarea readOnly={readOnly} value={goal} placeholder="这次改动要达到什么效果，复核时会一起发给复核模型" onChange={(e) => setGoal(e.target.value)} />
      </label>
      <fieldset className="conditions">
        <legend>验收条件（1 到 10 条，每条一句话，验收时逐条人工核实）</legend>
        {list.map((c, i) => (
          <div className="row" key={i}>
            <code className="accent">C{i + 1}</code>
            <input className="grow" type="text" aria-label={'验收条件 C' + (i + 1)} readOnly={readOnly} value={c} onChange={(e) => setList(list.map((x, k) => (k === i ? e.target.value : x)))} />
            <button className="quiet" aria-label={'删除 C' + (i + 1)} disabled={readOnly || list.length === 1} onClick={() => setList(list.filter((_, k) => k !== i))}>
              <Trash2 />
            </button>
          </div>
        ))}
        <button disabled={readOnly || list.length >= 10} onClick={() => setList([...list, ''])}>
          <Plus />
          添加条件
        </button>
      </fieldset>
      {(notice || limit) && <p className="conflict" role="alert">{notice || limit}</p>}
      <div className="actions">
        <button onClick={dismiss} disabled={pending}>{readOnly && !pending ? '关闭' : '取消'}</button>
        <button
          className="primary"
          disabled={readOnly || !!limit || !goal.trim() || !filled.length}
          onClick={() => save({ goal: goal.trim(), conditions: filled })}
        >
          <Check />
          {pending ? '正在保存…' : '保存'}
        </button>
      </div>
    </Modal>
  )
}

// ---------- 回复正文 ----------
// 只认常用的几种 Markdown：代码块、标题、列表、行内代码、加粗。全部按文本节点渲染，不插入 HTML，链接也不做成可点。

function inline(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((s, i) =>
    s.length > 2 && s.startsWith('`') && s.endsWith('`') ? <code key={i}>{s.slice(1, -1)}</code> : s.length > 4 && s.startsWith('**') && s.endsWith('**') ? <strong key={i}>{s.slice(2, -2)}</strong> : s,
  )
}
export function Rich({ text }: { text: string }) {
  const out: ReactNode[] = []
  for (const [i, part] of text.split(/^```/m).entries()) {
    if (i % 2) {
      const at = part.indexOf('\n')
      out.push(
        <pre className="console short" key={i}>
          {at < 0 ? part : part.slice(at + 1).trimEnd()}
        </pre>,
      )
      continue
    }
    for (const [k, block] of part.split(/\n{2,}/).entries()) {
      if (!block.trim()) continue
      const lines = block.replace(/^\n+|\s+$/g, '').split('\n')
      out.push(
        <div className="text" key={i + '-' + k}>
          {lines.map((line, n) => {
            const head = /^#{1,6}\s+(.*)$/.exec(line)
            if (head) return <strong className="line head" key={n}>{inline(head[1])}</strong>
            const li = /^(\s*)([-*]|\d+[.)])\s+(.*)$/.exec(line)
            if (li)
              return (
                <span className="line li" style={{ marginLeft: Math.min(4, Math.floor(li[1].length / 2)) * 16 }} key={n}>
                  <i>{/\d/.test(li[2]) ? li[2] : '•'}</i>
                  <span>{inline(li[3])}</span>
                </span>
              )
            return <span className="line" key={n}>{inline(line)}</span>
          })}
        </div>,
      )
    }
  }
  return <>{out}</>
}
