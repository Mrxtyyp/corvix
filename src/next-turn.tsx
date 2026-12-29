import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ListOrdered, Pencil, Send, Undo2 } from 'lucide-react'
import type { Data, Model, NextMessage } from './model'
import { Modal } from './views'

export function NextTurns({ m, data }: { m: Model; data: Data }) {
  const { t, history, failure, send } = m
  const items = t.nextMessages ?? []
  const [editing, edit] = useState<NextMessage>()
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const stop = useRef<(() => void) | undefined>(undefined)
  const preview = data.nextPreview?.task === t.id ? data.nextPreview : undefined
  const off = !!failure || history || busy
  const rev = t.queueRev ?? 0
  useEffect(() => () => stop.current?.(), [])
  const returned = t.chat?.unsent
  if ((!items.length && !returned) || history) return null
  function command(action: string, fields: Record<string, unknown>) {
    if (off || stop.current) return
    const id = crypto.randomUUID()
    wait(true)
    warn('')
    stop.current = window.workbench.subscribe(msg => {
      if (msg.id !== id && !msg.lost && !msg.data?.outage) return
      stop.current?.()
      stop.current = undefined
      wait(false)
      if (msg.error || !msg.data || msg.data.outage) warn(msg.error || '操作结果待核实，请勿重复发送。')
      else if (action === 'edit') edit(undefined)
    })
    send('next-turn', { action, queueRev: rev, ...fields, id })
  }
  const cancel = () => command('cancel', { preview: preview?.id })
  const unavailable = failure || (t.reviews?.some(r => r.status === 'sending') ? '等待独立复核完成' : t.op ? '当前轮结束后再确认发送' : t.chat?.unsent ? '请先处理退回的插话' :
    !data.chatTarget?.ok || !data.chatTarget.granted ? '请先确认当前接收方' : t.readOnly ? '当前只读' : '')
  return <div className="next-turns">
    {returned && <div className="row next-returned" role="status">
      <small>{t.op ? '退回的补充仍在草稿中，当前轮结束后可以处理。' : '上一轮的补充消息已退回草稿。可将当前文字转入下一轮，或保留输入并解除标记。'}</small>
      <button disabled={off || !!t.op} onClick={() => command('resolve-return', { returned: returned.id, confirm: true })}>已处理，不发送</button>
    </div>}
    {items.length > 0 && <details>
      <summary><ListOrdered />下一轮待发 · {items.length}<small>仅保存在本机，不会自动发送</small><ChevronDown /></summary>
      <div className="next-list">
        {items.map((item,i) => <div key={item.id}>
          <span>{i + 1}</span><p title={item.text}>{item.text}</p>
          <button className="quiet" aria-label={'上移第' + (i+1) + '条'} disabled={off || !i} onClick={() => command('move', { item:item.id, by:-1 })}><ArrowUp /></button>
          <button className="quiet" aria-label={'下移第' + (i+1) + '条'} disabled={off || i === items.length-1} onClick={() => command('move', { item:item.id, by:1 })}><ArrowDown /></button>
          <button className="quiet" aria-label={'编辑第' + (i+1) + '条'} disabled={off} onClick={() => { warn(''); edit(item) }}><Pencil /></button>
          <button className="quiet" aria-label={'撤回第' + (i+1) + '条'} disabled={off} title="移出队列，不影响当前运行" onClick={() => command('remove', { item:item.id })}><Undo2 />撤回</button>
        </div>)}
      </div>
      <div className="row"><small>{unavailable || '按顺序发送，每次只发第一条'}</small>
        <button disabled={off || !!unavailable} className="end" onClick={() => command('prepare', { item: items[0].id })}><Send />预览第一条</button></div>
    </details>}
    {!editing && !preview && error && <p role="alert">{error}</p>}
    {editing && <Modal title="编辑待发消息" close={() => edit(undefined)}>
      <textarea data-initial-focus aria-label="待发内容" rows={5} value={editing.text} readOnly={off} onChange={e => edit({ ...editing, text: e.target.value })}/>
      {error && <p role="alert">{error}</p>}
      <div className="actions"><small>{editing.text.length} / 4000</small>
        <button onClick={() => edit(undefined)}>取消</button>
        <button className="primary" disabled={off || !editing.text.trim() || editing.text.length > 4000}
          onClick={() => command('edit', { item: editing.id, text: editing.text })}>保存修改</button>
      </div>
    </Modal>}
    {preview && !failure && <Modal title="核对下一轮" close={busy ? undefined : cancel}>
      <div className="next-preview">
        <b>{preview.agent ? preview.agent + ' · ' : preview.kind === 'api' ? preview.name + ' · ' : ''}{preview.model}</b>
        <p>{preview.base || preview.host} · {preview.billing} · {['agy','dsh','claude'].includes(preview.kind) ? '仅文字 · 不附带项目文件' : preview.access === 'read' ? '只读讨论' :
          preview.kind === 'codex' ? '沙箱内允许改代码' : preview.commands === false ? '仅审批补丁，禁止命令' : '补丁和命令逐次审批'}</p>
        {preview.cliPath && <p>本机 CLI · {preview.cliPath}</p>}
        <pre>{preview.text}</pre>
        <small>将作为新一轮发送，沿用当前对话上下文及权限。可能多次请求模型并产生费用。
          {preview.skills?.length ? '岗位绑定技能包括' + preview.skills.join('、') + '。' : ''}其余待发消息留在本机。</small>
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="actions"><button disabled={busy} onClick={cancel}>取消</button>
        <button className="primary" disabled={off || !!unavailable} onClick={() => command('approve', { item:preview.item, preview:preview.id, confirm:true })}>确认发送第一条</button></div>
    </Modal>}
  </div>
}
