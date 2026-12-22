// 项目对话的界面：打开项目 → 同意接收方 → 多轮对话。改代码时的补丁和命令仍在这里逐次批准，
// 改完去“变更与复核”，条件写好后去“验收”，流程和单个任务相同。
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Check, ChevronRight, FolderOpen, ListChecks, Loader, MessageSquare, Plus, RotateCcw, Settings as Gear, ShieldCheck, Square, Trash2 } from 'lucide-react'
import { Modal } from './views'
import { AgentPending, PickRepo, RunActions } from './repo'
import { time, type ChatItem, type Command, type Data, type Model, type Task } from './model'
import * as pick from './open-request'

// ---------- 打开项目 ----------

export function NewChat({ data, send, close }: { data: Data; send: Command; close: () => void }) {
  const [sel, setSel] = useState(() => pick.initial(data.opened?.path ?? ''))
  const [ack, setAck] = useState<string | null>(null)
  const opened = pick.current(sel, data.opened)
  const ready = pick.canChat(sel, data.opened, ack)
  return (
    <Modal title="打开项目，开始对话" close={close}>
      <p className="muted">适合较大或还没想清楚的任务：先一起看代码、理清需求、定下步骤，再动手。目标和验收条件可以在对话中补写。</p>
      <PickRepo data={data} send={send} sel={sel} setSel={setSel} title="选择本地 Git 仓库">
        {opened?.dirty && (
          <label className="radio">
            <input type="checkbox" checked={ack === opened.req} onChange={(e) => setAck(e.target.checked ? (opened.req ?? null) : null)} />
            有 {opened.dirtyCount} 处未提交改动。我知道对话只基于已提交的代码，不包含这些改动
          </label>
        )}
      </PickRepo>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button
          className="primary"
          disabled={!ready}
          onClick={() => {
            send('new', { item: 'chat', path: opened!.path, openReq: opened!.req, withoutChanges: opened!.dirty })
            close()
          }}
        >
          <MessageSquare />
          开始对话
        </button>
      </div>
      <p className="muted">会在仓库里登记一个 corvix/ 开头的分支和一个独立工作树，不改动你工作区里的任何文件。</p>
    </Modal>
  )
}

// ---------- 对话 ----------

// 没发出去的草稿按对话保存，切换任务或页签不丢。
const drafts = new Map<string, string>()
const returned = new Map<string, string>()

export function ChatTab({ m, data, error, configure }: { m: Model; data: Data; error: string; configure: () => void }) {
  const { t, send, history, failure } = m
  const chat = data.chat?.task === t.id ? data.chat : null
  const items = chat?.items ?? []
  const target = data.chatTarget
  const op = t.op
  const unknown = !!op && /状态未知|失联|待核实/.test(op.phase)
  const granted = !!target?.ok && t.chat?.grant?.bind === target.bind
  const list = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const tail = items.at(-1)?.id + '|' + op?.pending?.id + '|' + op?.queued?.length + '|' + !!op
  useEffect(() => {
    const el = list.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [tail])
  const results = useMemo(() => new Map(items.filter((x) => x.kind === 'tool').map((x) => [x.call, x.text])), [items])
  return (
    <>
      <div
        className="talk"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        {!!chat?.earlier && <p className="muted middle">更早的 {chat.earlier} 条记录没有显示，全文保存在本机</p>}
        {!items.length && <Welcome t={t} />}
        {items.map((x) => (
          <Item key={x.id} x={x} results={results} live={!!op} />
        ))}
        {op?.pending && <AgentPending m={m} />}
        {op?.queued?.map((q) => (
          <div className="bubble mine waiting" key={q.id}>
            <p>{q.text}</p>
            <span className="small">排队中，会在下一步之前告诉它</span>
          </div>
        ))}
        {op && !op.pending && !unknown && <Working op={op} />}
        {unknown && <RunActions m={m} />}
        {!op && chat?.retry && granted && !history && (
          <div className="middle">
            <button onClick={() => send('chat-send', { retry: true })}>
              <RotateCcw />
              重试这一轮
            </button>
          </div>
        )}
      </div>
      {history ? (
        <p className="muted middle">正在查看历史版本。切回当前版本后才能继续对话。</p>
      ) : (
        <Composer key={t.id} m={m} data={data} error={error} granted={granted} blocked={!!failure || unknown || t.readOnly === true} configure={configure} />
      )}
    </>
  )
}

function Welcome({ t }: { t: Task }) {
  return (
    <div className="welcome">
      <h2>{t.repo.source?.split('/').pop()}</h2>
      <p className="muted">可以从提问开始，例如“这个项目的登录流程是怎么走的？”，也可以直接说想做什么，让它先给出分步计划。</p>
    </div>
  )
}

function Item({ x, results, live }: { x: ChatItem; results: Map<string | undefined, string>; live: boolean }) {
  if (x.kind === 'tool') return null
  if (x.kind === 'user')
    return (
      <div className="bubble mine">
        <p>{x.text}</p>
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
  return (
    <div className="bubble">
      {x.text && <Rich text={x.text} />}
      {x.tone === 'partial' && <span className="small warn">这条回复没有说完</span>}
      {x.calls?.map((c) => (
        <Step key={c.id} name={c.name} args={c.args} result={results.get(c.id)} live={live} />
      ))}
    </div>
  )
}

// 参数和结果可能只有开头一段，不能整段按 JSON 解析，只取需要的字段。
function field(json: string, name: string): string {
  const hit = new RegExp('"' + name + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|-?\\d+)').exec(json)
  if (!hit) return ''
  try {
    return String(JSON.parse(hit[1]))
  } catch {
    return ''
  }
}
const STEP: Record<string, (a: string) => string> = {
  list_dir: (a) => '查看目录 ' + (field(a, 'path') || '.'),
  read_file: (a) => '读取 ' + field(a, 'path') + (field(a, 'start_line') ? ' 第 ' + field(a, 'start_line') + ' 行起' : ''),
  search: (a) => '搜索 “' + field(a, 'query') + '”',
  propose_patch: (a) => '提出补丁' + (field(a, 'summary') ? '：' + field(a, 'summary') : ''),
  run_command: (a) => '运行命令 ' + field(a, 'cmd') + ' ' + (/"args"\s*:\s*\[([^\]]*)\]/.exec(a)?.[1] ?? '').replaceAll('"', '').replaceAll(',', ' '),
}
function outcome(name: string, r: string | undefined, live: boolean): [string, string] {
  if (r == null) return live ? ['进行中', ''] : ['结果未知', 'warn']
  if (/^\{"rejected":true/.test(r)) return ['已拒绝', 'warn']
  if (/^\{"halted":true/.test(r)) return ['没有执行', 'warn']
  if (/^\{"interrupted":true/.test(r)) return ['结果未知', 'warn']
  if (/^\{"error":/.test(r)) return [field(r, 'error') || '没有执行', 'warn']
  if (name === 'propose_patch') return ['已写入 ' + (r.match(/"status":"written"/g)?.length ?? 0) + ' 个文件', '']
  if (name === 'run_command') return /"code":(\d+)/.test(r) ? ['退出码 ' + /"code":(\d+)/.exec(r)![1], /"code":0\b/.test(r) ? '' : 'warn'] : ['已结束', 'warn']
  return ['', '']
}
function Step({ name, args, result, live }: { name: string; args: string; result?: string; live: boolean }) {
  const [text, tone] = outcome(name, result, live)
  return (
    <details className="step">
      <summary>
        <ChevronRight />
        <span className="what">{STEP[name]?.(args) ?? name}</span>
        {text && <span className={'small ' + tone}>{text}</span>}
      </summary>
      <pre className="console short">{result ?? '还没有结果'}</pre>
    </details>
  )
}

const CODEX_STATUS: Record<string, string> = { declined: '已拒绝', interrupted: '已中断', failed: '失败', inProgress: '进行中' }
function CodexStep({ x }: { x: ChatItem }) {
  const bad = x.status !== 'completed' || (x.exit != null && x.exit !== 0)
  const label = x.name === 'command' && x.exit != null ? '退出码 ' + x.exit : CODEX_STATUS[x.status ?? ''] ?? ''
  const files = x.files?.map((f) => ({ create: '新增 ', modify: '修改 ', delete: '删除 ' })[f.action] + f.path).join('、')
  return (
    <details className="step">
      <summary>
        <ChevronRight />
        <span className="what">{x.name === 'command' ? '运行 ' + x.title : files || x.title}</span>
        {label && <span className={'small ' + (bad ? 'warn' : '')}>{label}</span>}
      </summary>
      <pre className="console short">{x.text || '没有输出'}</pre>
    </details>
  )
}

function Working({ op }: { op: NonNullable<Task['op']> }) {
  const [now, tick] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const s = Math.max(0, Math.round((now - (op.approved ?? now)) / 1000))
  return (
    <p className="note working">
      <Loader />
      {op.stopping ? '正在停止' : op.step || '思考中'} · {s} 秒
    </p>
  )
}

function Composer({ m, data, error, granted, blocked, configure }: { m: Model; data: Data; error: string; granted: boolean; blocked: boolean; configure: () => void }) {
  const { t, send } = m
  const target = data.chatTarget
  const op = t.op
  const [draft, setText] = useState(() => drafts.get(t.id) ?? '')
  const [sent, setSent] = useState('')
  const setDraft = (s: string) => {
    drafts.set(t.id, s)
    setText(s)
  }
  // 消息真正进了对话（或排上队）才清空输入框；没发成功就留着。
  const landed = !!sent && (data.chat?.items.some((x) => x.id === sent) || op?.queued?.some((q) => q.id === sent))
  useEffect(() => {
    if (!landed) return
    setDraft('')
    setSent('')
  }, [landed])
  useEffect(() => {
    if (error) setSent('')
  }, [error])
  // 上一轮结束时没来得及用上的插话，放回输入框。
  const unsent = t.chat?.unsent
  useEffect(() => {
    if (!unsent || returned.get(t.id) === unsent.id) return
    returned.set(t.id, unsent.id)
    setDraft(draft ? unsent.text + '\n\n' + draft : unsent.text)
  }, [unsent?.id])
  const used = [...t.operations, ...(op ? [op] : [])].reduce((n, o) => ({ input: n.input + (o.usage?.input ?? 0), output: n.output + (o.usage?.output ?? 0) }), { input: 0, output: 0 })
  if (!target?.ok)
    return (
      <div className="composer">
        <p className="conflict">{target?.reason ?? '正在读取设置'}</p>
        <div className="actions inline">
          <button className="primary" onClick={configure}>
            <Gear />
            打开设置
          </button>
        </div>
      </div>
    )
  if (!granted)
    return (
      <div className="composer">
        <p>
          <strong>{t.chat?.grant ? '接收方变了，请重新确认' : '开始前请确认'}</strong>
        </p>
        {target.kind === 'codex' ? (
          <p>
            你的消息，以及 Codex 读到的项目文件，会由本机 Codex 用你自己的登录发给 OpenAI，用量计入你的订阅。同意后，这个对话里的消息直接发送。
            允许改代码后，Codex 在沙箱里直接修改这个对话的工作树，不逐条询问；要联网或写到外面时才来问你。它会加载你自己的 Codex 配置（例如 MCP 和 hooks），那部分不受这里的只读和沙箱限制。
            Codex 还会在本机 <code>~/.codex</code> 里另存一份会话，Corvix 清理自己的记录时不会改动那一份。
          </p>
        ) : (
          <p>
            你的消息，以及模型读到的项目文件，会发给 <code>{target.host}</code> 的 <code>{target.model}</code>，按服务计费。
            同意后，这个对话里的消息直接发送；每个补丁、每条命令仍要你逐次批准。
          </p>
        )}
        <div className="actions inline">
          <button className="primary" disabled={blocked || !!op} onClick={() => send('chat-grant', { bind: target.bind })}>
            <ShieldCheck />
            同意，继续
          </button>
        </div>
      </div>
    )
  const access = t.chat?.access ?? 'read'
  const can = !blocked && !sent && !!draft.trim() && draft.length <= 20000 && !op?.stopping
  const submit = () => {
    if (!can) return
    const id = crypto.randomUUID()
    setSent(id)
    send('chat-send', { id, text: draft.trim() })
  }
  return (
    <div className="composer">
      <textarea
        aria-label="消息"
        value={draft}
        maxLength={20000}
        placeholder={op ? '它正在工作，可以随时补充或纠正' : '说说想做什么，或者先问问代码'}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          // 输入法选词时的回车不发送。
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
          e.preventDefault()
          submit()
        }}
      />
      <div className="row">
        <div className="segment" role="group" aria-label="权限">
          {(['read', 'write'] as const).map((k) => (
            <button key={k} className={access === k ? 'active' : ''} aria-pressed={access === k} disabled={!!op || blocked} onClick={() => access !== k && send('chat-access', { access: k })}>
              {k === 'read' ? '只读讨论' : '允许改代码'}
            </button>
          ))}
        </div>
        <span className="small grow">
          {access === 'read' ? '只能看代码' : target.kind === 'codex' ? '在沙箱里直接改，越界时来问你' : '补丁和命令仍逐次批准'} · 发给 {target.host} · {target.model}
          {used.input > 0 && ` · 已用 ${used.input.toLocaleString()} / ${used.output.toLocaleString()} tokens`}
        </span>
        {op && !op.stopping && op.pid && (
          <button className="red" onClick={() => send('stop')}>
            <Square />
            停止
          </button>
        )}
        <button className="primary" disabled={!can} aria-label="发送" onClick={submit}>
          <ArrowUp />
          {op ? '插话' : '发送'}
        </button>
      </div>
    </div>
  )
}

// ---------- 目标与验收条件 ----------

export function ChatGoal({ m }: { m: Model }) {
  const { t, send } = m
  const [editing, edit] = useState(false)
  if (m.history) return null
  return (
    <>
      {!t.conditions?.length && <p className="muted">还没有验收条件。写好之后，这个对话里的改动就能申请复核和验收。</p>}
      <button disabled={!!t.op || !!m.failure} onClick={() => edit(true)}>
        <ListChecks />
        {t.conditions?.length ? '修改目标和条件' : '写目标和验收条件'}
      </button>
      {editing && <GoalForm t={t} send={send} close={() => edit(false)} />}
    </>
  )
}
function GoalForm({ t, send, close }: { t: Task; send: Command; close: () => void }) {
  const [goal, setGoal] = useState(t.goal ?? '')
  const [list, setList] = useState<string[]>(t.conditions?.length ? t.conditions.map((c) => c.text) : [''])
  const filled = list.map((c) => c.trim()).filter(Boolean)
  return (
    <Modal title="目标与验收条件" close={close}>
      {!!t.conditions?.length && <p className="conflict">修改后会形成新版本：已有的复核和核实记录都算旧版本，需要重新来过。</p>}
      <label className="field">
        目标
        <textarea value={goal} maxLength={2000} placeholder="这次改动要达到什么效果，复核时会一起发给复核模型" onChange={(e) => setGoal(e.target.value)} />
      </label>
      <fieldset className="conditions">
        <legend>验收条件（1 到 10 条，每条一句话，验收时逐条人工核实）</legend>
        {list.map((c, i) => (
          <div className="row" key={i}>
            <code className="accent">C{i + 1}</code>
            <input className="grow" type="text" aria-label={'验收条件 C' + (i + 1)} value={c} maxLength={300} onChange={(e) => setList(list.map((x, k) => (k === i ? e.target.value : x)))} />
            <button className="quiet" aria-label={'删除 C' + (i + 1)} disabled={list.length === 1} onClick={() => setList(list.filter((_, k) => k !== i))}>
              <Trash2 />
            </button>
          </div>
        ))}
        <button disabled={list.length >= 10} onClick={() => setList([...list, ''])}>
          <Plus />
          添加条件
        </button>
      </fieldset>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button
          className="primary"
          disabled={!goal.trim() || !filled.length}
          onClick={() => {
            send('chat-conditions', { goal: goal.trim(), conditions: filled })
            close()
          }}
        >
          <Check />
          保存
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
