import { useEffect, useRef, useState } from 'react'
import { ArrowLeftRight, ArrowRight, Check, ChevronLeft, FileText, History, Inbox, LockKeyhole, Send } from 'lucide-react'
import type { Command, Task } from './model'
import { money, tokens, type Usage } from './usage'
import { Modal } from './views'

const groups = { goal: '任务与目标', done: '已完成', open: '待核实', file: '文件变更 · 仅路径与状态', reply: '接手方答复' }
const labels = { sending: '等待答复', ready: '待交回', returned: '已交回', unknown: '结果未知', failed: '请求失败', archived: '已归档' }
export type Status = keyof typeof labels
type Target = { id: string; rev: number; bind: string; host: string; service: string; model: string; name: string }
type Item = {
  id: string; version: number; hash: string; text: string; title: string; host: string; model: string
  status: Status; at: number; stale: boolean; bytes: number; previous?: Status
  usage?: Usage; error?: string; summary?: string; result?: { text: string }
}
export type Exchange = {
  task: string; title: string; rev: number; version: number; hash?: string; blocked: string
  returning: boolean; targets: Target[]; records: Item[]; total: number; closed: boolean; notice?: string
  rows: { id: string; group: keyof typeof groups; text: string }[]
  preview?: { id: string; target?: Target; text: string; body?: string; bytes: number }
}
type Props = { h: Exchange; send: Command; error: string; blocked: boolean; dismiss?: () => void }
type Submit = (action: string, fields?: Record<string, unknown>, after?: () => void) => void
const keyOf = (a: Target) => [a.id, a.rev, a.bind].join('/')

export function HandoffButton({ task, send, disabled }: { task: Task; send: Command; disabled: boolean }) {
  const status = task.handoffStatus
  return <button type="button" className="ho-open" disabled={disabled} onClick={() => send('handoff', { task: task.id, action: 'open' })}>
    <ArrowLeftRight />交接中心
    {status && ['sending', 'ready', 'unknown'].includes(status) && <small>{labels[status]}</small>}
  </button>
}

function Records({ items, total, more, off }: { items: Item[]; total: number; more: () => void; off: boolean }) {
  return <div className="ho-records">
    {!items.length && <p>还没有交接记录。</p>}
    {items.map((r, i) => {
      const cost = money(r.usage)
      return <details key={r.id} open={i === 0}>
        <summary><b>{r.title}</b> · v1.{r.version} · {labels[r.status]}{r.stale && ' · 旧版本'}
          <small>{new Date(r.at).toLocaleString()}</small>
        </summary>
        <div className="ho-meta">{r.host} · {r.model} · {r.bytes} B</div>
        <div className="ho-meta" title={cost?.title}>输入 {tokens(r.usage?.input)} · 输出 {tokens(r.usage?.output)} · {cost?.text ?? '费用未知'}</div>
        <h3>交接材料</h3><pre>{r.text}</pre>
        {r.previous && <p>归档前状态 · {labels[r.previous]}</p>}
        {r.error && <p className="conflict">{r.error}</p>}
        {r.summary && <><h3>岗位答复 · 待核实</h3><pre>{r.summary}</pre></>}
        {r.result && <><h3>已交回原任务 · 仅本地</h3><pre>{r.result.text}</pre></>}
      </details>
    })}
    {items.length < total && <button disabled={off} onClick={more}>显示更早记录（已显示 {items.length} / {total}）</button>}
  </div>
}

export function HandoffCenter({ h, send, error, blocked, dismiss }: Props) {
  const [busy, wait] = useState(false)
  const unsub = useRef<(() => void) | null>(null)
  useEffect(() => () => unsub.current?.(), [])
  useEffect(() => {
    // 数据库故障可能先随其他请求返回，此时仍可向调度器关闭面板。
    if (blocked && unsub.current) {
      unsub.current()
      unsub.current = null
      wait(false)
    }
  }, [blocked])
  const submit: Submit = (action, fields = {}, after) => {
    if (unsub.current || (blocked && action !== 'close')) return
    const id = crypto.randomUUID()
    wait(true)
    unsub.current = window.workbench.subscribe((m) => {
      if (!m.lost && m.id !== id) return
      unsub.current?.()
      unsub.current = null
      wait(false)
      if (!m.lost && !m.error && !m.data?.outage) after?.()
    })
    send('handoff', { ...fields, id, action, task: h.task })
  }
  return <Modal title="双向交接中心" close={dismiss ?? (() => submit('close'))}>
    <div className="ho-frame">
      <div className="ho-breadcrumb"><span>{h.title}</span><code>v1.{h.version} · {h.hash?.slice(0, 10)}</code></div>
      {error && <div role="alert">{error}</div>}
      {h.notice && !error && <p className="conflict">{h.notice}</p>}
      {/* 工作树里存一个文件、别的岗位答复一次，来源版本就会变。表单只跟着任务走，不能因此清空。 */}
      <Workspace key={h.task} h={h} submit={submit} off={busy || blocked} blocked={blocked} />
    </div>
  </Modal>
}

function Workspace({ h, submit, off, blocked }: { h: Exchange; submit: Submit; off: boolean; blocked: boolean }) {
  const item = h.records[0]
  const [history, show] = useState(item?.status === 'returned')
  // 结束确认只对当时那条记录有效。
  const [asked, ask] = useState('')
  const current = item ? item.id + ':' + item.status : ''
  const archive = !!asked && asked === current
  const [receiver, choose] = useState('')
  const [note, write] = useState('')
  // 连同当时看到的内容一起记：来源变化后，内容不一样的材料不能沿用原来的勾选。
  const [picked, select] = useState<{ id: string; text: string }[]>([])
  const valid = (x: { id: string; text: string }) => h.rows.some((r) => r.id === x.id && r.text === x.text)
  const ids = picked.filter(valid).map((x) => x.id)
  const target = h.targets.find((a) => keyOf(a) === receiver)
  const p = h.preview
  const back = h.returning
  if (blocked) return <>
    <p>交接已暂停。如已确认发送或交回，请重开核实结果。</p>
    {note && <>
      <h3><label htmlFor="ho-note">{back ? '交回备注' : '补充说明'} · 请在关闭前复制</label></h3>
      <textarea id="ho-note" value={note} readOnly />
    </>}
  </>
  const toggle = ({ id, text }: { id: string; text: string }) => select((old) =>
    ids.includes(id) ? old.filter((x) => x.id !== id && valid(x)) : [...old.filter((x) => x.id !== id && valid(x)), { id, text }])
  const lost = [picked.length > ids.length && (picked.length - ids.length) + ' 项材料的内容', receiver && !target && !back && '接手岗位的设置'].filter(Boolean)
  const incoming = item?.status === 'sending' || item?.status === 'unknown'
  const longNote = note.length > 1200
  const complete = !longNote && (back ? !!ids.length : !!target && (!!ids.length || !!note.trim()))
  const records = <Records items={h.records} total={h.total} more={() => submit('more')} off={off} />
  if (h.closed) return <><p>协作已结束，只能查看交接记录。</p>{records}</>
  const prepare = () => submit('prepare', {
    ids, note, sourceRev: h.rev, ...(back ? { record: item.id } : { agentId: target?.id, agentRev: target?.rev, bind: target?.bind }),
  })
  if (p) return <>
    <div className="ho-route"><LockKeyhole />{p.target
      ? <span>只读接手 · {p.target.name} · {p.target.service} · {p.target.host} · {p.target.model} · {p.target.bind.slice(0, 8)}</span>
      : <span>交回原任务 · 仅本地保存</span>}<code>{p.bytes} B</code></div>
    <div className="ho-scroll">
      <h3>{p.target ? '将发送的材料' : '将交回的内容'}</h3>
      <pre>{p.text}</pre>
      {p.body && <details><summary>查看完整请求（含岗位提示词）</summary><pre>{p.body}</pre></details>}
      <p>{p.target ? '仅向所示服务发出一次文本请求，按服务计费，金额未知。接收方没有目录、工具、技能或原对话权限。'
        : '内容只进入本任务的交接记录，不会触发模型、写入代码或替代验收。'}</p>
    </div>
    <div className="ho-footer"><button disabled={off} onClick={() => submit('cancel', { preview: p.id })}><ChevronLeft />取消预览</button>
      <button className="primary" disabled={off} onClick={() => submit('approve', { preview: p.id }, () => {
        write('')
        select([])
        choose('')
        show(!p.target)
      })}>
        {p.target ? <><Send />仅批准本次发送</> : <><Check />确认交回</>}
      </button>
    </div>
  </>
  return <>
    <div className="ho-toolbar">
      <span><LockKeyhole />只读交接 · 原任务保留写入权</span>
      {!!h.records.length && <button className="quiet" onClick={() => show(!history)}>
        {history ? <><ChevronLeft />{back ? '继续交回' : incoming ? '返回进度' : '新建交接'}</> : <><History />交接记录 {h.total}</>}
      </button>}
    </div>
    {history ? records : <>
      {h.blocked && <p className="conflict">{h.blocked}</p>}
      {item?.status === 'failed' && <p className="conflict">{item.error}。请核实后重新发起。</p>}
      {item?.status === 'ready' && item.stale && <p className="conflict">来源版本已变化，旧回复只能在记录中查看。</p>}
      {incoming ? <div className="ho-progress" role="status"><Inbox />
        <h3>{item.title} · {labels[item.status]}</h3>
        <p>{item.error || '仅发送了已确认的材料。关闭面板后仍可回来查看答复。'}</p>
        {item.status === 'unknown' && <p>请先向服务商核实结果与账单。归档不会重试，也不会撤销已经发出的请求。</p>}
      </div> : !h.blocked && <>
      {lost.length > 0 && <p className="conflict" role="status">{lost.join('和')}有变化，请重新选择。已写的{back ? '备注' : '说明'}还在。</p>}
      <div className="ho-grid">
        <section className="ho-scroll">
          <h3>{back ? '选择交回内容' : '选择交接材料'}<small>已选 {ids.length} / {h.rows.length}</small></h3>
          {!h.rows.length && <p>没有可选材料，可以在下方填写需要核对的问题。</p>}
          {Object.entries(groups).map(([group, title]) => {
            const rows = h.rows.filter((r) => r.group === group)
            return !!rows.length && <fieldset key={group}><legend>{title}</legend>
              {rows.map((r) => <label key={r.id}><input type="checkbox" disabled={off} checked={ids.includes(r.id)} onChange={() => toggle(r)} />
                {group === 'file' && <FileText />}<span>{r.text}</span></label>)}
            </fieldset>
          })}
        </section>
        <section className="ho-scroll">
          {back ? <><h3>交回原任务</h3><p className="ho-route">{item.title}<ArrowRight />本机交接记录</p>
            <p>请核对答复后单独勾选。交回不会调用模型、修改原任务或自动验收。</p></> :
            <><h3>选择接手岗位</h3>
            {h.targets.map((a) => <label key={keyOf(a)}><input type="radio" name="handoff-agent" disabled={off} checked={a === target}
              onChange={() => choose(keyOf(a))} /><span><b>{a.name}</b><small>{a.host} · {a.model}</small></span></label>)}
            {!h.targets.length && <p className="conflict">没有可用的 API 岗位。请先在模型与工具中检测对话模型，再到智能体中心绑定并启用岗位。</p>}
            <p>只使用岗位提示词和所选材料。不会带入聊天历史、文件正文或技能。CLI 岗位暂不可接手。</p></>}
          <h3><label htmlFor="ho-note">{back ? '交回备注' : '补充说明'}</label><small>{note.length} / 1200</small></h3>
          <textarea id="ho-note" value={note} readOnly={off} aria-invalid={longNote} aria-describedby={longNote ? 'ho-note-limit' : undefined}
            placeholder={back ? '可选，写下你的核对意见' : '例如，请核对历史订单为空时的处理方式'} onChange={(e) => write(e.target.value)} />
          {longNote && <p id="ho-note-limit" className="conflict" role="alert">请将{back ? '交回备注' : '补充说明'}缩短到 1200 个字符以内再预览。</p>}
        </section>
      </div></>}
      {archive && <p className="conflict">结束后保留记录，不会自动交回或重试。</p>}
      <div className="ho-footer">
        {archive ? <><button onClick={() => ask('')}>取消</button>
          <button disabled={off} onClick={() => submit('archive', { record: item.id, confirm: true }, () => { write(''); select([]) })}>已核实，确认归档</button></> :
          <>{(back || item?.status === 'unknown') ? <button className="quiet" disabled={off} onClick={() => ask(current)}>结束本次交接</button>
            : <small>{incoming ? '等待服务返回' : '仅在你批准后发送'}</small>}
            {!incoming && !h.blocked && <button className="primary" disabled={off || !complete} onClick={prepare}>
              {back ? '预览交回' : '预览交接'}<ArrowRight />
            </button>}</>}
      </div>
    </>}
  </>
}
