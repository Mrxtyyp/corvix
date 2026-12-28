import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowDown, Check, ChevronRight, Copy, Eye, GitFork, ListChecks, LockKeyhole, Plus, Trash2, UserCheck } from 'lucide-react'
import { Modal } from './views'
import type { Role, Workflow, WorkflowNode } from './workflow-plan'
import { analyzeDraft, blank, examples, insert, kindNames, labelLimit, readLibrary, roleNames, unused, updateLibrary, withoutNode } from './workflow-library'
import type { PlanDraft } from './plan-advice'
import './workflow.css'

// 只在当前窗口、当前这次模板编辑中保留。补岗回来仍基于原模板库快照校验保存冲突。
export type TemplateSession = {
  editor?: { library: ReturnType<typeof readLibrary>; source: Workflow | null; draft: Workflow; id: string }
  form?: PlanDraft
  previous?: Workflow
}

const icons = { step: ArrowDown, parallel: GitFork, approval: UserCheck }
const roles = Object.keys(roleNames) as Role[]
const kinds = Object.keys(kindNames) as WorkflowNode['kind'][]
const assigned = (n: WorkflowNode) => n.kind === 'approval' ? '负责人确认' : n.roles.map((r) => roleNames[r]).join(' + ') || '未选岗位'
const number = (i: number) => String(i + 1).padStart(2, '0')
const lengthHint = (value: string, id = 'wf-issues') => value.length > labelLimit
  ? { 'aria-invalid': true, 'aria-describedby': id } : {}
export function labelOf(nodes: WorkflowNode[], n: WorkflowNode) {
  // 超长草稿只在输入框中保留，图、依赖与错误提示用序号定位。
  if (n.title.length > labelLimit) return number(nodes.indexOf(n)) + ' · 名称过长'
  const title = n.title.trim()
  // 同名步骤仍按唯一 id 连线，在依赖、预览和错误提示中也要能区分。
  const duplicate = !title || nodes.some((v) => v.id !== n.id && v.title.trim() === title)
  return (duplicate ? number(nodes.indexOf(n)) + ' · ' : '') + (title || '未命名节点')
}
const toggle = <T,>(list: T[], id: T) => list.includes(id) ? list.filter((x) => x !== id) : [...list, id]

type NodesProps = { nodes: WorkflowNode[]; current: WorkflowNode; select: (id: string) => void }
type Analysis = ReturnType<typeof analyzeDraft>

// 定位和连线共用同一份依赖层级。跨层连线从外侧绕过中间步骤。
export function Diagram({ nodes, current, select, plan, states }: NodesProps & { plan: Analysis; states?: Map<string, string> }) {
  const focus = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // 只滚动图内区域，让任务标题和操作按钮停留在原处。
    const button = focus.current
    const board = button?.parentElement?.parentElement
    if (!button || !board) return
    const box = button.getBoundingClientRect()
    const bounds = board.getBoundingClientRect()
    if (box.top < bounds.top || box.bottom > bounds.bottom) board.scrollTop += box.top - bounds.top - 14
    if (box.left < bounds.left || box.right > bounds.right) board.scrollLeft += box.left - bounds.left - 14
  }, [current.id, plan.levels.length])
  const card = states ? 62 : 80
  const gap = states ? 24 : 32
  const valid = !plan.issues.length
  const levels = valid ? plan.levels : nodes.map((n) => [n.id])
  const positions = new Map<string, { x: number; y: number; span: number }>()
  levels.forEach((ids, row) => ids.forEach((id, i) => positions.set(id, {
    x: 1000 * (i + .5) / ids.length, y: 16 + row * (card + gap), span: 100 / ids.length,
  })))
  const height = levels.length * (card + gap) + 32 - gap
  const width = Math.max(...levels.map((ids) => ids.length)) * 208
  return <div className="wf-board">
    <div className="wf-plot" style={{ height, minWidth: width }}>
      {valid && <svg className="wf-lines" viewBox={'0 0 1000 ' + height} preserveAspectRatio="none" aria-hidden="true">
        {nodes.flatMap((n) => n.needs.map((id) => {
          const from = positions.get(id)!
          const to = positions.get(n.id)!
          const top = from.y + card
          const line = to.y - top === gap
            ? ' C ' + from.x + ' ' + (top + gap * .7) + ' ' + to.x + ' ' + (to.y - gap * .7) + ' ' + to.x + ' ' + to.y
            : ' v 12 H 16 V ' + (to.y - 12) + ' H ' + to.x + ' V ' + to.y
          return <path key={id + ':' + n.id} d={'M ' + from.x + ' ' + top + line}
            className={n === current || id === current.id ? 'active' : ''} vectorEffect="non-scaling-stroke" />
        }))}
      </svg>}
      {levels.flat().map((id) => {
        const n = nodes.find((v) => v.id === id)!
        const pos = positions.get(id)!
        const Icon = icons[n.kind]
        const bad = plan.issues.some((issue) => issue.node === id)
        return <button key={id} ref={n === current ? focus : undefined} aria-pressed={n === current}
          className={'wf-node ' + n.kind + (bad ? ' bad' : '') + (valid && n.needs.length ? ' linked' : '')}
          data-state={states?.get(id)}
          style={{ top: pos.y, height: card, left: pos.x / 10 + '%', width: 'min(242px, calc(' + pos.span + '% - 26px))' }}
          onClick={() => select(id)} title={labelOf(nodes, n) + ' · ' + assigned(n)}>
          <span className="wf-icon"><Icon /></span>
          <span className="wf-caption"><strong>{labelOf(nodes, n)}</strong><small>{states?.get(id) ?? kindNames[n.kind]} · {assigned(n)}</small></span>
          {bad && <AlertTriangle className="wf-warning" />}
        </button>
      })}
    </div>
  </div>
}

function Inspector({ nodes, current, select, change, remove }: NodesProps & {
  change: (delta: Partial<WorkflowNode>) => void; remove: () => void
}) {
  const n = current
  return <div className="wf-inspector">
    <div className="row"><h3>节点设置</h3><button className="quiet end" aria-label="删除节点" disabled={nodes.length === 1} onClick={remove}><Trash2 /></button></div>
    <label>节点名称<input type="text" value={n.title} {...lengthHint(n.title)} onChange={(e) => change({ title: e.target.value })} /></label>
    <fieldset><legend>节点类型</legend>
      <div className="wf-types">{kinds.map((kind) => {
        const Icon = icons[kind]
        return <button key={kind} aria-pressed={kind === n.kind} onClick={() =>
          change({ kind, roles: kind === 'approval' ? [] : kind === 'step' ? n.roles.slice(0, 1) : n.roles })}>
          <Icon />{kindNames[kind]}</button>
      })}</div>
    </fieldset>
    {n.kind === 'approval' ? <p className="wf-help">此处必须由负责人确认，后续步骤才能继续。预览不会代为批准。</p> :
      <fieldset><legend>模拟岗位 · {n.kind === 'step' ? '单选' : '至少选两个'}</legend>
        <div className="wf-roles">{roles.map((r) => <label key={r}>
          <input type={n.kind === 'step' ? 'radio' : 'checkbox'} name="mock-role" checked={n.roles.includes(r)}
            onChange={() => change({ roles: n.kind === 'step' ? [r] : toggle(n.roles, r) })} />{roleNames[r]}</label>)}</div>
      </fieldset>}
    <fieldset><legend>前置依赖 · 需全部完成</legend>
      <small>不勾选即为起点。勾选多项可汇合分支。</small>
      {nodes.filter((v) => v !== n).map((v) => <label key={v.id} className="wf-dep">
        <input type="checkbox" checked={n.needs.includes(v.id)} aria-label={'依赖 ' + labelOf(nodes, v)}
          onChange={() => change({ needs: toggle(n.needs, v.id) })} />{labelOf(nodes, v)}</label>)}
    </fieldset>
    <div className="wf-help">后续节点
      {nodes.filter((v) => v.needs.includes(n.id)).map((v) =>
        <button key={v.id} className="quiet" onClick={() => select(v.id)}><ChevronRight />{labelOf(nodes, v)}</button>)}
      {!nodes.some((v) => v.needs.includes(n.id)) && <small>流程出口，必须人工确认</small>}
    </div>
  </div>
}

function Preview({ draft, levels }: { draft: Workflow; levels: string[][] }) {
  const node = (id: string) => draft.nodes.find((n) => n.id === id)!
  return <div className="wf-preview">
    <h3>{draft.name}</h3>
    <p>按最早可开始的阶段分组。每个节点只等待列出的前置项，并行分工须等所有岗位完成。</p>
    {levels.map((ids, i) => <div className="wf-stage" key={i}>
      <b>{number(i)}{ids.length > 1 && <small>可并行</small>}</b>
      <div>{ids.map((id) => {
        const n = node(id)
        const Icon = icons[n.kind]
        return <div key={id}><h3><Icon />{labelOf(draft.nodes, n)}</h3>
          <p>{n.kind === 'approval' ? '必须人工确认' : kindNames[n.kind] + ' · ' + assigned(n)}</p>
          <small>{n.needs.length ? '等待 ' + n.needs.map((k) => labelOf(draft.nodes, node(k))).join('、') : '起点'}</small>
        </div>
      })}</div>
    </div>)}
  </div>
}

type Confirmation = { title: string; text: string; button: string; run: () => void }

export function WorkflowEditor({ close, setup, busy, blocked, onBack, session = {} }: {
  session?: TemplateSession
  close: () => void; busy?: boolean; blocked?: boolean; onBack?: () => void; setup?: (draft: Workflow, back: () => void, suspend: () => NonNullable<TemplateSession['editor']>) => ReactNode
}) {
  const [saved] = useState(() => session.editor)
  useEffect(() => { session.editor = undefined }, [session])
  const [configuring, configure] = useState(!!saved)
  const [library, setLibrary] = useState(() => saved?.library ?? readLibrary())
  const [source, setSource] = useState<Workflow | null>(saved ? saved.source : examples[0])
  const [draft, setDraft] = useState(saved?.draft ?? examples[0])
  const [id, select] = useState(saved?.id ?? draft.nodes[0].id)
  const [preview, show] = useState(false)
  const [copy, setCopy] = useState<string>()
  const [confirm, ask] = useState<Confirmation>()
  const [error, warn] = useState('')
  const [notice, notify] = useState('')
  const builtIn = !!source && examples.includes(source)
  const dirty = JSON.stringify(source) !== JSON.stringify(draft)
  const { nodes } = draft
  const current = nodes.find((v) => v.id === id)!
  const analysis = analyzeDraft(draft)
  const valid = !analysis.issues.length
  const editable = !library.error && valid
  function load(next: Workflow, fresh = false, keepForm = false) {
    // 保存当前模板或副本后仍是同一份任务，只有主动切换或删除才清理表单。
    if (!keepForm) {
      session.form = undefined
      session.previous = undefined
    }
    setSource(fresh ? null : next)
    setDraft(next)
    select(next.nodes[0].id)
    show(false)
    warn('')
    notify('')
  }
  function update(next: Workflow) {
    setDraft(next)
    warn('')
    notify('')
  }
  function leave(run: () => void) {
    const form = session.form
    if (!dirty && !form?.goal && !form?.criteria && !form?.edited && !Object.keys(form?.manual ?? {}).length && (form?.limit ?? 1) === 1) return run()
    ask({ title: '放弃未保存的更改？', text: '此操作会丢弃当前草稿，已保存的模板不受影响。', button: '放弃更改', run })
  }
  function write(original: string | null, next: Workflow | null) {
    try {
      const result = updateLibrary(library, original, next)
      setLibrary(result)
      load(next ?? examples[0], false, !!next)
      setCopy(undefined)
      notify(next ? '已保存在本机' : '已删除个人模板')
    } catch (e) {
      warn(e instanceof Error ? e.message : '本地模板保存失败')
    }
  }
  function removeNode() {
    ask({ title: '删除节点？', text: '将删除“' + labelOf(nodes, current) + '”及它的依赖连线。请重新核对前置条件。', button: '确认删除节点', run() {
      const remaining = withoutNode(nodes, id)
      update({ ...draft, nodes: remaining })
      select(remaining[0].id)
    } })
  }
  function add() {
    const next = insert(nodes, current)
    update({ ...draft, nodes: next })
    select(next.find((v) => !nodes.some((n) => n.id === v.id))!.id)
  }
  function titleButton(template: Workflow) {
    return <button key={template.name} aria-pressed={template === source} onClick={() => {
      if (source !== template) leave(() => load(template))
    }}><ListChecks /><span>{template.name}<small>{template.nodes.length} 个节点</small></span></button>
  }
  const cancelCopy = () => { warn(''); setCopy(undefined) }
  if (configuring && setup) {
    const back = () => {
      if (busy) return
      configure(false)
      onBack?.()
    }
    return <Modal title="用模板创建任务" close={back}><div className="wf-setup">{setup(draft, back, () => ({ source, draft, id, library }))}</div></Modal>
  }
  if (confirm) return <Modal title={confirm.title} close={() => ask(undefined)}>
    <p>{confirm.text}</p><div className="actions"><button onClick={() => ask(undefined)}>取消</button>
      <button className="primary" onClick={() => { ask(undefined); confirm.run() }}>{confirm.button}</button></div>
  </Modal>
  if (copy !== undefined) return <Modal title="保存模板副本" close={cancelCopy}>
    <label className="wf-copy">副本名称<input type="text" value={copy} {...lengthHint(copy, 'wf-copy-limit')} onChange={(e) => { warn(''); setCopy(e.target.value) }} /></label>
    <small>仅将名称、模拟岗位与依赖保存在本机。请勿填写敏感信息。</small>
    {copy.length > labelLimit && <p role="alert" id="wf-copy-limit">副本名称最多 {labelLimit} 个字符，请缩短后再保存。</p>}
    {error && <p role="alert">{error}</p>}
    <div className="actions"><button onClick={cancelCopy}>取消</button>
      <button className="primary" disabled={!copy.trim() || copy.length > labelLimit} onClick={() => write(null, { ...draft, name: copy.trim() })}>确认保存副本</button></div>
  </Modal>
  return <Modal title="流程模板" close={() => preview ? show(false) : leave(close)}>
    <div className="wf">
      <div className="wf-top">
        <small><LockKeyhole />编辑和预览仅在本机，不调用模型</small>
        <div className="row">
        {preview ? <button onClick={() => show(false)}>返回编辑</button> : <>
          <button disabled={!editable} onClick={() => { warn(''); setCopy(unused(draft.name, library.items, true)) }}><Copy />保存副本</button>
          {!builtIn && <button disabled={!editable || !dirty} onClick={() => write(source?.name ?? null, { ...draft, name: draft.name.trim() })}><Check />保存模板</button>}
          <button disabled={!valid} onClick={() => show(true)}><Eye />预览计划</button></>}
          {setup && <button className="primary" disabled={!valid || busy || blocked} onClick={() => configure(true)}>使用此流程<ChevronRight /></button>}
        </div>
      </div>
      {(error || library.error) && <div role="alert">{error || library.error}</div>}
      {preview ? <Preview draft={draft} levels={analysis.levels} /> : <div className="wf-layout">
        <div className="wf-library">
          <button onClick={() => leave(() => load(blank(unused('新流程', library.items)), true))}><Plus />新建模板</button>
          <small>内置示例</small>{examples.map(titleButton)}
          <small>我的模板 · {library.items.length}</small>{library.items.map(titleButton)}
          {!library.items.length && <p>保存副本后，可在此重复使用。</p>}
        </div>
        <div className="wf-main">
          <div className="wf-bar">
            {builtIn ? <h3>{draft.name}</h3> : <input type="text" {...lengthHint(draft.name)} aria-label="模板名称" value={draft.name}
              onChange={(e) => update({ ...draft, name: e.target.value })} />}
            {dirty && <small>未保存</small>}
            <button className="end" disabled={nodes.length >= 16} onClick={add} title="在选中节点之后插入，出口确认前插入"><Plus />插入节点</button>
            {source && !builtIn && <button className="quiet" aria-label="删除个人模板" onClick={() =>
              ask({ title: '删除个人模板？', text: '删除“' + source.name + '”及当前修改。此操作无法撤销。', button: '确认删除模板', run: () => write(source.name, null) })}><Trash2 /></button>}
          </div>
          <Diagram {...{ nodes, current, select }} plan={analysis} />
          {valid ? <div className="wf-status" role="status"><Check />{notice || '依赖校验通过'} · {analysis.levels.length} 个阶段 · {nodes.length} 个节点</div> :
            <div className="wf-issues" id="wf-issues" role="alert"><b>请检查名称、依赖和节点设置</b>{analysis.issues.map((issue, i) => {
              const node = nodes.find((v) => v.id === issue.node)
              return node ? <button key={i} onClick={() => select(node.id)}>
                <AlertTriangle />{labelOf(nodes, node)} · {issue.message}</button> : <div key={i}>{issue.message}</div>
            })}</div>}
        </div>
        <Inspector {...{ nodes, current, select, remove: removeNode }} change={(delta) =>
          update({ ...draft, nodes: nodes.map((n) => n === current ? { ...n, ...delta } : n) })} />
      </div>}
    </div>
  </Modal>
}
