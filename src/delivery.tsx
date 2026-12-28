import { useState } from 'react'
import { Files, MessageSquarePlus, RotateCcw } from 'lucide-react'
import type { Task, TeamView, Turn } from './model'
import { Modal } from './views'

// 正式岗位结论只来自调度回执。开发输入的版本和实际交付的版本可能不同。
export function deliveryOf(task: Task, view: TeamView) {
  const tip = task.versions.at(-1)!
  const version = task.versions.length
  const current = new Map<string, Turn>()
  for (const turn of view.turns) {
    if (turn.skipped || turn.kind === 'ask' || turn.round !== view.round) continue
    const pin = turn.kind === 'dev' ? turn.delivered : turn
    if (pin?.version === version && pin.hash === tip.hash)
      current.set([turn.node ?? '', turn.role].join('/'), turn)
  }
  const files = [...tip.diff, ...(tip.untracked ?? []).map(f => ({ ...f, layer: '新文件' }))]
  return { version, hash: tip.hash, round: view.round, files, turns: Array.from(current.values()) }
}

type Note = { key: string; label: string; text: string }
type Draft = { pin: string; round: number; notes: Note[]; text: string }
const drafts = new Map<string, Draft>()
// 取消预览要保留草稿。只有调度器确认返工、验收或终止后，才能清除对应任务的旧批注。
export function clearDeliveryDraft(taskId: string) {
  drafts.delete(taskId)
}
export function reworkText(round: number, version: number, notes: Note[], text: string) {
  const content = [...notes.filter(n => n.text.trim()).map(n => n.label + ' · ' + n.text.trim()), text.trim()].filter(Boolean)
  return content.length ? ['第 ' + round + ' 轮 · v1.' + version + ' 返工意见', ...content.map((s,i) => (i+1) + '. ' + s)].join('\n') : ''
}

export function fragments(text = '', layer = '') {
  if (!text) return []
  const hunks = layer === '新文件' ? [text] : text.split(/(?=^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/m)
  if (hunks.length > 1 && !hunks[0].startsWith('@@') && hunks[0].startsWith('diff --git ')) hunks.shift()
  return hunks.map((body, i) => ({
    label: (layer !== '新文件' && body.match(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/)?.[0]) || '片段 ' + (i+1),
    body,
  }))
}

type Props = {
  task: Task; view: TeamView; disabled: boolean; notice?: string
  sendBack?: (text: string, rev: string) => void
  go?: () => void
}
export function Delivery({ task, view, disabled, notice, sendBack, go }: Props) {
  const [open, show] = useState(false)
  if (!task.team || (!view.turns.length && !task.versions.at(-1)?.diff?.length)) return null
  return <>
    <button className="quiet review-delivery" onClick={() => show(true)}><Files />核对交付</button>
    {open && <Review {...{task, view, disabled, notice, sendBack, go}} close={() => show(false)} />}
  </>
}

function Review({ task, view, disabled, notice, sendBack, go, close }: Props & { close: () => void }) {
  const { version, hash, round, files, turns } = deliveryOf(task,view)
  const pin = JSON.stringify([task.id, view.rev, round, version, hash])
  const [draft, update] = useState<Draft>(() => {
    const old = drafts.get(task.id)
    return old && old.round === round && !task.team?.closed ? old : { pin, round, notes: [], text: '' }
  })
  const [file, select] = useState(0)
  const stale = draft.pin !== pin
  const changed = stale && (!!draft.text || !!draft.notes.length)
  const blocked = disabled || changed || !!view.preview || !!task.issue || !!task.scanError || !!task.team?.closed ||
    view.turns.some(t => t.active)
  const canReturn = task.team?.flow ? !!view.back : ['accept','repair'].includes(view.stage) && round <= (task.team?.limit ?? 0)
  const limit = task.team?.flow ? 1000 : 1600
  const role = (r: Turn) => task.team?.people.find(p => p.role === r.role)?.title ?? r.role
  const body = reworkText(round,version,draft.notes,draft.text)
  function save(notes: Note[], text: string) {
    const next = { pin, round, notes, text }
    if (notes.length || text) drafts.set(task.id, next)
    else drafts.delete(task.id)
    update(next)
  }
  function pick(key: string, label: string, text: string) {
    const on = draft.notes.some(n => n.key === key)
    return <button className="quiet add-feedback" aria-pressed={on} disabled={blocked} onClick={() =>
      save(on ? draft.notes.filter(n => n.key !== key) : [...draft.notes,{key,label,text}],draft.text)}>
      <MessageSquarePlus />{on ? '移除' : '加入意见'}
    </button>
  }
  const index = files[file] ? file : 0
  const selected = files[index]
  const empty = draft.notes.some(n => !n.text.trim())
  return <Modal title="核对交付" close={close}>
    <div className="delivery">
      <div className="row"><b>{task.title}</b><small title={hash}>第 {round} 轮 · v1.{version} · {hash.slice(0,8)}</small></div>
      {changed && <div role="alert">来源已变化。请复制需要保留的意见，再按当前版本重新定位。
        <button onClick={() => { select(0); save([], '') }}>清空旧批注并重新定位</button></div>}
      <div className="delivery-grid">
        <section>
          <h3>验收条件</h3>
          {task.conditions?.map(c => <div className="delivery-row" key={c.id}><span>{c.id}　{c.text}</span>
            {canReturn && pick('condition:'+c.id,c.id,c.text)}</div>)}
          <h3>本版执行记录</h3>
          {!turns.length && <small>本轮还没有匹配当前版本的交付或复验记录。</small>}
          {turns.map(r => <div className="delivery-turn" key={r.id}>
            <div className="delivery-row"><b>{role(r)} · {r.verdict || r.phase}</b>
              {canReturn && !!r.summary && !!r.verdict && r.kind === 'check' &&
                pick(r.id,role(r),r.summary.replace(/\n\[(通过|返工|提问)\]\s*$/, ''))}</div>
            <p>{r.summary}</p><details><summary>查看派发原文</summary><pre>{r.text}</pre></details>
          </div>)}
        </section>
        <section>
          <h3>交付变更 · {files.length}</h3>
          {!files.length && <small>这一版没有文件差异。</small>}
          {!!files.length && <select aria-label="定位交付文件" value={index} onChange={e => select(Number(e.target.value))}>
            {files.map((f,i) => <option key={i} value={i}>{f.file} · {f.layer}</option>)}</select>}
          {task.versions.at(-1)?.truncated && <p>差异已节选，请同时核对工作区。</p>}
          {selected && !selected.text && <p>没有可定位的文本，请查看工作区。</p>}
          {selected && fragments(selected.text,selected.layer).map((part,i) => <div key={index + ':' + i}>
            <div className="delivery-row"><code>{part.label}</code>
              {canReturn && pick('file:'+index+':'+i,selected.file + ' · ' + selected.layer + ' · ' + part.label,'')}</div>
            <pre>{part.body}</pre>
          </div>)}
        </section>
      </div>
      {(canReturn || changed) && <section className="feedback">
        <h3>返工草稿 · {draft.notes.length} 项</h3>
        {draft.notes.map(n => <label key={n.key}>{n.label}
          <textarea rows={2} readOnly={blocked} aria-label={'批注 ' + n.label} value={n.text} placeholder="填写该处的修改建议"
            onChange={e => save(draft.notes.map(x => x.key === n.key ? {...x, text:e.target.value} : x),draft.text)} /></label>)}
        <textarea aria-label="补充返工意见" rows={2} readOnly={blocked} placeholder="补充意见（可选）" value={draft.text}
          onChange={e => save(draft.notes,e.target.value)} />
        {empty && !changed && <p role="status">请为选中的每一项填写修改建议，或移除空白项。</p>}
        {body && !changed && !empty && <details><summary>预览合并后的意见 · {body.length} / {limit}</summary><pre>{body}</pre></details>}
        {body.length > limit && <p role="alert">请缩短意见后再预览，不会自动截断。</p>}
      </section>}
      {notice && <p role="alert">{notice}</p>}
      <div className="actions">
        <small>仅在本窗口保留草稿，确认前不派发</small>
        <button onClick={close}>关闭</button>
        {go && <button className="primary" onClick={() => { close(); go() }}>去任务中心处理</button>}
        {sendBack && canReturn && <button disabled={blocked || !body || body.length > limit || empty}
          className="primary" onClick={() => { close(); sendBack(body, view.rev) }}><RotateCcw />预览批量返工</button>}
      </div>
    </div>
  </Modal>
}
