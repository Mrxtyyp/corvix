import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { ArrowRight, AtSign, Check, ChevronDown, RotateCcw, X } from 'lucide-react'
import type { AgentProfile, Consultation, ConsultationItem, ConsultationPreview, Model } from './model'
import { Avatar } from './avatar'
import { drafts, recipients, sending, type Recipient } from './chat-drafts'
import { askProgress, ProgressLine } from './role-progress'
import { Modal } from './views'

export function mentionAt(text: string, caret: number) {
  // 电子邮件地址和文件名中的 @ 仍是普通文字。兼容中文键盘的全角输入。
  const match = /(^|[\s，。！？、：])[@＠]([^\s@＠]*)$/.exec(text.slice(0, caret))
  return match ? { from: match.index + match[1].length, to: caret, query: match[2] } : null
}
type Target = NonNullable<ReturnType<typeof mentionAt>> & { replace?: string }

export function choices(agents: AgentProfile[], project?: string) {
  const names = new Set<string>()
  const duplicate = new Set<string>()
  for (const a of agents) {
    const name = a.name.toLowerCase()
    if (names.has(name)) duplicate.add(name)
    names.add(name)
  }
  return agents.map(a => ({ a, reason:
    !a.enabled ? '已停用' : duplicate.has(a.name.toLowerCase()) ? '重名，请先改名' :
    a.directory && a.directory !== project ? '无此项目权限' :
    a.executor?.kind !== 'api' ? 'CLI 请用协作计划' : '' }))
}

export function useMentions(m: Model, agents: AgentProfile[], box: RefObject<HTMLTextAreaElement | null>,
  draft: string, setDraft: (s: string) => void, disabled: boolean) {
  const task = m.t.id
  const picks = recipients.get(task) ?? []
  const [target, show] = useState<Target | null>(null)
  const [at, move] = useState(0)
  const [, redraw] = useState(0)
  const list = choices(agents, m.t.repo.source)
  const invalid = picks.some(p => !list.some(x => x.a.id === p.id && x.a.rev === p.rev && !x.reason))
  const options = !target || disabled ? [] : list
    .filter(({ a }) => (a.name + ' ' + a.description).toLowerCase().includes(target.query.toLowerCase()))
    .map(({ a, reason }) => ({ a, reason: reason || (picks.some(p => p.id === a.id) ? '已选' :
      picks.length >= 6 && !target.replace ? '已选 6 人' : '') }))
    .sort((a,b) => Number(!!a.reason) - Number(!!b.reason))
  const available = options.filter(x => !x.reason).length
  const open = !!target && !disabled
  const selected = at < available ? at : 0
  const active = open && available ? 'person-' + selected : undefined
  useEffect(() => { if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' }) }, [active])
  const reset = (edit: Target | null) => { show(edit); move(0) }
  const follow = (el: HTMLTextAreaElement) => reset(!disabled && el.selectionEnd === el.selectionStart ? mentionAt(el.value, el.selectionStart) : null)
  const update = (next: Recipient[]) => {
    if (next.length) recipients.set(task, next)
    else recipients.delete(task)
    redraw(n => n + 1)
    reset(null)
    box.current?.focus()
  }
  const remove = (id: string) => {
    if (!disabled) update(picks.filter(p => p.id !== id))
  }
  const display = (replace?: string) => {
    const el = box.current
    if (!el || disabled) return
    el.focus()
    reset({ from: el.selectionStart, to: el.selectionStart, query: '', replace })
  }
  const add = (i: number) => {
    if (!target || !options[i] || options[i].reason) return
    const { id, name, rev } = options[i].a
    const p = { id, name, rev }
    if (target.from !== target.to) setDraft(draft.slice(0, target.from) + draft.slice(target.to))
    update(target.replace ? picks.map(old => old.id === target.replace ? p : old) : [...picks, p])
    requestAnimationFrame(() => box.current?.setSelectionRange(target.from, target.from))
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === 'Escape') reset(null)
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (available) move((selected + (e.key === 'ArrowDown' ? 1 : available - 1)) % available)
      } else if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && available)) add(selected)
      else return false
    } else if (e.key === 'Backspace' && !draft && picks.length) remove(picks[picks.length - 1].id)
    else return false
    e.preventDefault()
    return true
  }
  const menu = open && <div className="skill-menu person-menu" onMouseDown={e => e.preventDefault()}>
    <p>{target.replace ? '替换收件岗位' : '选择咨询岗位'}<small>↑ ↓ 选择　回车添加　Esc 关闭</small></p>
    {!options.length && <p>{agents.length ? '未找到匹配岗位' : '还没有可选岗位，请先在成员中配置。'}</p>}
    <div role="listbox" id="person-options" aria-label="咨询岗位">
      {options.map(({a, reason}, i) => <button type="button" role="option" id={'person-' + i} key={a.id}
        aria-selected={i === selected && !reason} disabled={!!reason} onMouseMove={() => !reason && move(i)} onClick={() => add(i)}>
        <Avatar icon={a.icon} /><b>{a.name}</b><small>{reason || a.executor.model || '岗位默认模型'}</small>
      </button>)}
    </div>
  </div>
  const chips = !!picks.length && <div className="consult-chips">
    {picks.map(p => <span key={p.id}>
      <button className="quiet" disabled={disabled} aria-label={'替换' + p.name} onClick={() => display(p.id)}>{'@' + p.name}<ChevronDown /></button>
      <button className="quiet" disabled={disabled} aria-label={'移除' + p.name} onClick={() => remove(p.id)}><X /></button>
    </span>)}
    {picks.length < 6 && <button className="quiet" disabled={disabled} onClick={() => display()}><AtSign />添加岗位</button>}
  </div>
  // 粘贴整段含收件人的文字或点到发送按钮时，不能把未选定的 @ 岗位静默交给普通对话。
  const names = draft.toLowerCase().split(/(?:^|[\s，。！？、：])[@＠]/).slice(1)
  const unchosen = !m.t.chat?.agent && ((open && target.from !== target.to) ||
    names.some(s => agents.some(a => s.startsWith(a.name.toLowerCase()))))
  return { picks, unchosen, invalid, menu, chips, open, active, follow, onKey, close: () => reset(null), display }
}

function packetText(body: string) {
  try {
    const { messages } = JSON.parse(body)
    return messages.map((m: { content: string }) => m.content).join('\n\n')
  } catch { return body }
}

export function ConsultPreview({ m, preview }: { m: Model; preview: ConsultationPreview }) {
  const [busy, lock] = useState(false)
  const sent = useRef(false)
  const retry = !!preview.retry
  const close = () => m.send('consult', { action: 'cancel', preview: preview.id })
  const approve = () => {
    if (sent.current || m.failure || m.history) return
    sent.current = true
    lock(true)
    const id = crypto.randomUUID()
    if (!retry) sending.set(m.t.id, { id, bind: '', draft: drafts.get(m.t.id), picks: [],
      consult: { id: preview.id, to: recipients.get(m.t.id) ?? [] } })
    m.send('consult', { action: 'approve', id, preview: preview.id, confirm: true })
  }
  return <Modal title={retry ? '核对单岗补问' : '核对岗位咨询'} close={busy ? undefined : close}>
    <div className="consult-preview">
      <p>只发送以下问题和各自的岗位说明。每人一次请求，可能产生费用。<br />不附带文件、历史、Skills 或其他岗位的回复。</p>
      {preview.changed && <p role="alert">岗位或服务配置已变更。请重新核对接收地址、岗位说明和计费方式。</p>}
      <blockquote>{preview.text}</blockquote>
      {preview.packets.map(p => <details key={p.agentId} open={preview.changed || undefined}>
        <summary><b>{p.title}</b> · {p.billing}<small>{p.detail}</small></summary>
        <pre>{packetText(p.body)}</pre>
      </details>)}
      <div className="actions"><small>v1.{preview.version} · 只读咨询，不作正式复验</small>
        <button disabled={busy} onClick={close}>取消</button>
        <button disabled={busy || !!m.failure || m.history} className="primary" onClick={approve}>确认{retry ? '补问' : '咨询'} {preview.packets.length} 岗<ArrowRight /></button>
      </div>
    </div>
  </Modal>
}

export function ConsultResult({ m, batch, agents }: { m: Model; batch: Consultation; agents?: AgentProfile[] }) {
  const [check, ask] = useState<ConsultationItem>()
  const { t, send, failure, history } = m
  const items = Array.from(new Map(batch.items.map(item => [item.agentId, item])).values())
  const stale = batch.version !== t.versions.length || batch.hash !== t.versions.at(-1)?.hash
  const blocked = !!failure || history || t.readOnly || !!t.op
  const enabled = (id: string) => !agents || agents.some(a => a.id === id && a.enabled)
  const ref = (item: ConsultationItem) => ({ batch: batch.id, attempt: item.id, agentId: item.agentId })
  return <div className="consult-result" role="article" data-message={batch.id}>
    <header>岗位咨询 <small>v1.{batch.version} · {stale ? '历史版本' : '仅供参考'} · 已答复 {items.filter(x => x.status === 'ready').length}/{items.length}</small></header>
    <p>{batch.text}</p>
    {items.map(item => <section key={item.id}>
      <ProgressLine row={askProgress(t, item, !!failure)} />
      {item.summary && <p>{item.summary}</p>}
      {item.error && <p className="consult-error">{item.error}{item.status === 'unknown' && !item.checked && '，请核对账单，系统不会自动重发。'}</p>}
      {item.status === 'unknown' && !item.checked &&
        <button disabled={!!failure || history} onClick={() => ask(item)}>核实请求</button>}
      {!stale && (item.status === 'failed' || item.checked) &&
        (enabled(item.agentId) ?
          <button disabled={blocked} onClick={() => send('consult', { action: 'prepare', retry: ref(item) })}><RotateCcw />只补问{item.title}</button> :
          <p className="consult-error">原岗位已停用或不存在，请先在成员中核对。</p>)}
    </section>)}
    {check && <Modal title="核实咨询结果" close={() => ask(undefined)}>
      <p>{check.title} · {check.detail}</p><p>请先核实服务方账单或官方积分流水。确认后才可以另行预览补问。</p>
      <div className="actions"><button onClick={() => ask(undefined)}>取消</button><button className="primary" disabled={!!failure || history}
        onClick={() => { send('consult', { action: 'acknowledge', ...ref(check), confirm: true }); ask(undefined) }}><Check />已核实，不重发</button></div>
    </Modal>}
  </div>
}
