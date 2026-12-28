import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, MessageCircle, ShieldCheck, Sparkles } from 'lucide-react'
import type { AgentProfile, Command, Data, Job } from './model'
import { money } from './usage'

export type PlanDraft = {
  goal: string
  original: string
  choice?: string
  edited?: string
  criteria: string
  limit: number
  manual: Partial<Record<Job, string>>
}
type Mode = 'discuss' | 'suggest'

export function PlanAdvice({ goal, data, disabled, send, apply }: {
  goal: string; data: Data; disabled: boolean; send: Command; apply: (checks: string) => void
}) {
  const agents = (data.agents ?? []).filter(a => a.enabled && a.executor?.kind === 'api')
  const [expanded, expand] = useState(false)
  const [agentId, choose] = useState('')
  const [mode, select] = useState<Mode>('suggest')
  const [scope, identify] = useState('')
  const [applied, mark] = useState('')
  const agent = agents.find(a => a.id === agentId)
  const next = data.advice
  const waiting = next?.status === 'sending'
  const unknown = next?.status === 'unknown' || next?.status === 'blocked'
  const shown = scope && next?.scope === scope ? next : undefined
  const binding = useRef<{ goal: string; agent: AgentProfile; mode: Mode } | undefined>(undefined)
  const same = !!agent && binding.current?.agent.id === agent.id && binding.current.agent.rev === agent.rev &&
    binding.current.goal === goal && binding.current.mode === mode
  const lock = useRef('')
  const activePreview = useRef('')
  const sendRef = useRef(send)
  sendRef.current = send
  useEffect(() => () => {
    if (activePreview.current) sendRef.current('plan-advice', { action: 'cancel', scope: activePreview.current })
  }, [])
  useEffect(() => {
    if (shown && shown.status !== 'preview') activePreview.current = ''
  }, [shown?.status])
  const command = (action: string, params: Record<string,unknown>) => {
    if (disabled || waiting || lock.current) return
    const id = crypto.randomUUID()
    lock.current = id
    const release = window.workbench.subscribe(m => {
      if (!m.lost && m.id !== id && !m.data?.outage) return
      release()
      lock.current = ''
    })
    send('plan-advice', { id, action, ...params })
  }
  const cancel = () => {
    if (activePreview.current) {
      send('plan-advice', { action: 'cancel', scope: activePreview.current, preview: shown?.id })
      activePreview.current = ''
    }
    identify('')
  }
  useEffect(() => {
    if (shown && !same && !waiting) cancel()
  }, [shown?.id, same, waiting])
  const input = { goal, mode, agentId, agentRev: agent?.rev }
  const preview = () => {
    if (!agent || lock.current) return
    const token = crypto.randomUUID()
    activePreview.current = token
    identify(token)
    binding.current = { goal, agent, mode }
    command('preview', { ...input, scope: token })
  }
  const previewing = same && shown?.status === 'preview'
  const cost = money(shown?.usage)
  const body = previewing && shown.body
  let content: string | undefined
  if (body) {
    try {
      const messages = JSON.parse(body).messages
      if (messages.length === 2 && messages[1].content === goal && typeof messages[0].content === 'string')
        content = messages[0].content + '\n\n需求\n' + goal
    } catch { /* 不完整的预览不能确认 */ }
  }
  return <details className="plan-advice" open={waiting || unknown || expanded} onToggle={e => expand(e.currentTarget.open)}>
    <summary><Sparkles />助手梳理 <small>可选 · 发送前需确认</small></summary>
    {unknown ? <div className="advice-review">
      <p role="alert">{next.error}</p>
      {next.status === 'unknown' && <button disabled={disabled} onClick={() => command('acknowledge', { preview: next.id, confirm: true })}>已核实上次请求，不重发</button>}
    </div> : waiting ? <p role="status">已提交一次请求，正在等候答复。此时关闭不会撤销已发出的请求。</p> :
      !agents.length ? <p className="muted">可使用已有文字模型岗位协助梳理。当前可直接在本机编辑计划。</p> : <>
        <div className="advice-choices">
          <select aria-label="规划助手" disabled={disabled} value={agent?.id || ''} onChange={e => { cancel(); choose(e.target.value) }}>
            <option value="">选择已有助手</option>
            {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <div className="segment">
            <button disabled={disabled} aria-pressed={mode === 'discuss'} className={mode === 'discuss' ? 'active' : ''} onClick={() => { cancel(); select('discuss') }}><MessageCircle />只讨论</button>
            <button disabled={disabled} aria-pressed={mode === 'suggest'} className={mode === 'suggest' ? 'active' : ''} onClick={() => { cancel(); select('suggest') }}>建议验收条件</button>
          </div>
        </div>
        {!previewing && <button className="plan-prepare" disabled={disabled || !agent || !goal.trim() || goal.length > 2000} onClick={preview}>预览发送内容<ArrowRight /></button>}
        {previewing && <div className="advice-review">
          <b>{shown.agent} · {shown.service} · {shown.model}</b>
          <p>{shown.baseUrl || shown.host} · {shown.billing} · 仅一次请求，可能产生费用</p>
          <small><ShieldCheck /> 只发送下方岗位说明和需求，不附加项目、历史或技能，不调用工具。</small>
          <pre>{content || '预览内容不完整，请取消后重试。'}</pre>
          <div className="row"><button onClick={cancel}>取消外发</button>
            <button className="primary end" disabled={disabled || !content} onClick={() => command('approve', { ...input, scope, preview: shown.id, confirm: true })}>确认发送一次</button></div>
        </div>}
        {same && shown?.status === 'ready' && <div className="advice-review">
          <b>{mode === 'discuss' ? '需要澄清的问题' : '验收建议'}</b>
          <p className="plan-response">{shown.summary}</p>
          <div className="row">
            <small title={cost?.title}>{cost?.text || '金额未知，请以服务方账单为准'}</small>
            {mode === 'suggest' && <button className="end" disabled={disabled || applied === shown.id} onClick={() => {
              if (shown.summary) { apply(shown.summary); mark(shown.id!) }
            }}><Check />{applied === shown.id ? '已添加' : '添加到验收条件'}</button>}
          </div>
        </div>}
        {shown?.error && <p role="alert">{shown.error}</p>}
      </>}
  </details>
}
