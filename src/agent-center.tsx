// 智能体中心。岗位配置与项目对话分开管理，只有调度器确认新任务后才切换页面。
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight, Bot, Check, ChevronRight, Code2, Compass, Copy, FolderOpen, Layers, MessageSquare, PenTool, Pencil, Plus, Power, Search, ShieldCheck, Sparkles } from 'lucide-react'
import { cliDisabled, cliProblem, ModelPicker, profileLabel, roleOption, roleProblem } from './model-picker'
import type { AgentProfile, Command, Data, Role, Skill, Task } from './model'
import { PickRepo } from './repo'
import * as pick from './open-request'
import { Modal } from './views'
import { askSkills } from './skills'
import { mark, when } from './sidebar'
import { memberActivity, ProgressLine, type Progress } from './role-progress'
import { Avatar } from './avatar'
import { dropDraft, dropOnReceipt, useFormDraft, useSavedDraft } from './form-drafts'

const icons = { bot: Bot, code: Code2, check: ShieldCheck, compass: Compass, pen: PenTool, layers: Layers }
const labels = { bot: '助手', code: '开发', check: '审查', compass: '调研', pen: '写作', layers: '架构' }
type Icon = keyof typeof icons
type Draft = Pick<AgentProfile, 'icon' | 'name' | 'description' | 'prompt' | 'executor' | 'directory' | 'access' | 'commands' | 'skills'> & { plain?: boolean }
const blank: Draft = { name: '', description: '', icon: 'bot', prompt: '', directory: '', access: 'read', commands: false, skills: [], executor: { kind: 'cli', tool: 'codex', cliId: 'codex' } }
const developer = { icon: 'code', name: '开发工程师', description: '实现需求并说明改动和验证结果', prompt: '根据需求完成实现与回归测试。先核对项目范围和权限，列出改动和未验证项。' }
const templates = [
  developer,
  { icon: 'layers', name: '技术架构师', description: '审查模块边界、依赖和变更风险', prompt: '你是技术架构师。先确认任务目标和约束，再核查代码与测试。按影响排序列出问题，给出文件位置、证据、修复方向和验收方法。区分实测与推测。' },
  { icon: 'check', name: '测试开发工程师', description: '设计回归用例，复现异常路径', prompt: '你是测试开发工程师。先写清输入、预期、失败条件，再检查正常、异常、权限和并发路径。记录已验证和未覆盖的部分，不把模拟结果当成真实服务结论。' },
  { icon: 'compass', name: '用户研究员', description: '整理访谈，提取有依据的需求', prompt: '你是用户研究员。根据提供的访谈和反馈提炼使用场景、痛点和替代方案。区分用户原话、观察和假设，说明样本限制，不编造数据。' },
]
const refOf = (a: AgentProfile) => ({ agentId: a.id, agentRev: a.rev })
function engine(r: Role, data: Data) {
  if (r.kind === 'cli') return 'Codex CLI · ' + (cliDisabled(data.settings, r) ? '已停用 · ' : '') + (r.cliId === 'codex-alt' ? '备用路径 · ' : '') + (r.model || '默认模型')
  const profiles = data.settings?.profiles ?? []
  const p = profiles.find((x) => x.id === r.profile)
  return (p ? profileLabel(p, profiles) : '服务已移除') + ' · ' + r.model
}
function Face({ icon }: { icon: string }) {
  const Glyph = icons[icon as Icon] ?? Bot
  return <span className={'ac-face ac-' + icon}><Glyph /></span>
}

// 复制只预填名称。按完整字符给后缀留位置，同名判断也包括已停用的岗位。
function copyName(source: string, list: AgentProfile[]) {
  const names = new Set(list.map(a => a.name.toLowerCase()))
  const chars = Array.from(new Intl.Segmenter().segment(source), part => part.segment)
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? ' 副本' : ' 副本 ' + i
    while (chars.length && chars.join('').length + suffix.length > 40) chars.pop()
    const name = (chars.join('').trimEnd() || '智能体') + suffix
    if (!names.has(name.toLowerCase())) return name
  }
}

type Props = { developerFor?: Task | true; resume?: () => void; data: Data; send: Command; blocked: boolean; notice?: string; menu: ReactNode; chosen: string; choose: (id: string) => void; select: (task: string) => void; started: () => void; settings: (cliId?: string) => void }
function newExecutor(data: Data, preferred?: Role | { kind: 'invalid' }) {
  if (preferred && preferred.kind !== 'invalid') {
    const option = roleOption(data, preferred)
    if (option) return option.value
  }
  return cliDisabled(data.settings, blank.executor) ? undefined : blank.executor
}

type Editing = { needsProject?: boolean; draft: Omit<Draft, 'executor'> & { executor?: Role }; original?: AgentProfile; copying?: boolean }

// 草稿按“从哪份资料开始改”区分：同一个成员、同一个模板再打开时接着填；成员资料在别处改过，旧草稿就不再套上去。
// 新建时不看默认模型，去设置里加了模型再回来，草稿还在。
function draftKey({ draft, original }: Editing) {
  const { name, description, icon, prompt, directory, access, commands, skills, executor } = draft
  return 'agent ' + JSON.stringify([original?.id, name, description, icon, prompt, directory, access, commands, skills, original && executor])
}

export function AgentCenter({ developerFor, resume, data, send, blocked, notice, menu, chosen, choose, select, started, settings }: Props) {
  const list = data.agents ?? []
  const [query, search] = useState('')
  const [editor, edit] = useState<Editing | undefined>(() => {
    if (!developerFor) return
    const task = developerFor === true ? undefined : developerFor
    const linked = task?.chat?.agent
    const selected = linked ? list.find(a => a.id === linked.id && a.version === linked.version)?.executor :
      task?.chat?.executor ?? data.settings?.executor
    // 将沿用服务默认模型的旧引用解析到明确的模型 ID，避免保存岗位时缺少模型。
    const executor = newExecutor(data, selected)
    // 只带入项目和已配置的执行者引用，不继承原对话的写入、命令或发送许可。
    const name = list.some(a => a.name === developer.name) ? copyName(developer.name, list) : developer.name
    // 普通文件夹只能对话，不能作为工作流的交付目录。提示选仓库，不把无效路径预填成已核对。
    const needsProject = !!task?.repo.plain
    return { needsProject, draft: { ...blank, ...developer, name, directory: needsProject ? '' : task?.repo.source ?? '', executor } }
  })
  const [pending, wait] = useState(false)
  const [failure, warn] = useState('')
  const [question, setQuestion] = useState<{ kind: 'disable' | 'dirty'; agentId: string; agentRev: number }>()
  const unsub = useRef<() => void>(() => {})
  useEffect(() => () => unsub.current(), [])
  // 从设置修正 CLI 路径返回时，清掉上一次启动的错误。常规投影刷新保留提示。
  const cliConfig = JSON.stringify(data.settings?.cliCatalog)
  useEffect(() => warn(''), [cliConfig])
  const filtered = list.filter((a) => [a.name, a.description, engine(a.executor, data)].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const current = filtered.find((a) => a.id === chosen) ?? filtered[0]
  const activity = memberActivity(data.tasks, blocked)
  const state = (a: AgentProfile) => {
    const current = activity.get(a.id)?.[0]
    if (current?.check || current?.live) return current.state
    return !a.enabled ? '已停用' : blocked ? '状态未知' : roleProblem(data, a.executor) ? '待配置' : '空闲'
  }
  const chats = (a: AgentProfile) => data.tasks.filter((t) => t.chat?.agent?.id === a.id)
  const running = (a: AgentProfile) => activity.get(a.id)?.some(r => r.live || r.check) ?? false
  const off = blocked || pending
  // 启动回执可能晚于切换或搜索。原确认不能跟随列表选中项，也不能转给同一岗位的新版本。
  const ask = (kind?: 'disable' | 'dirty') => setQuestion(kind && current ? { kind, ...refOf(current) } : undefined)
  const confirm = question && !blocked && current?.id === question.agentId && current.rev === question.agentRev &&
    current.enabled && (question.kind !== 'disable' || !running(current)) ? question.kind : undefined
  useEffect(() => {
    if (question && !confirm) {
      setQuestion(undefined)
      warn(blocked ? '' : '岗位或当前选择已变化，请重新核对后操作。')
    }
  }, [question, confirm, blocked])
  const update = (type: string, extra: object, success: (next: Data) => void, draft?: string) => {
    if (off) return
    const id = crypto.randomUUID()
    if (draft) dropOnReceipt(draft, id)
    wait(true)
    warn('')
    unsub.current = window.workbench.subscribe((m) => {
      if (!m.lost && !m.data?.outage && m.id !== id) return
      unsub.current()
      wait(false)
      if (m.data?.outage) return warn(m.data.outage)
      if (m.error || m.lost || !m.data) {
        if (type === 'agent-start' && m.error?.includes('处未提交改动')) ask('dirty')
        return warn(m.error || '连接已断开，重开后请核对操作结果')
      }
      success(m.data)
    })
    send(type, { ...extra, id })
  }
  const form = (fields: Partial<Draft> = {}, original?: AgentProfile, copying = false) => {
    warn('')
    const draft = { ...blank, ...fields, executor: original ? fields.executor : newExecutor(data, fields.executor ?? data.settings?.executor) }
    edit({ draft, original, copying })
  }
  const toggle = (a: AgentProfile) => update('agent-profile', { action: 'toggle', ...refOf(a), enabled: !a.enabled }, () => ask(undefined))
  const start = (a: AgentProfile, dirty = false) => update('agent-start', { ...refOf(a), withoutChanges: dirty }, started)
  const save = (profile: Draft) => {
    const original = editor?.original
    const key = editor && draftKey(editor)
    update('agent-profile', { action: 'save', profile, ...(original ? refOf(original) : {}) }, (next) => {
      const id = original?.id ?? next.agents?.find((a) => !list.some((prev) => prev.id === a.id))?.id
      if (id) choose(id)
      search('')
      if (key) dropDraft(key)
      edit(undefined)
    }, key)
  }
  return (
    <main className="ac">
      <header>
        {menu}
        {!editor && resume && <button className="quiet" disabled={pending} onClick={resume}><ArrowLeft />返回计划</button>}
        {editor && <button className="quiet" aria-label="返回智能体列表" disabled={pending} onClick={() => { edit(undefined); warn('') }}><ArrowLeft /></button>}
        <h1>{editor ? editor.original ? '编辑智能体' : editor.copying ? '复制智能体' : '创建智能体' : '成员'}</h1>
        {!editor && <button className="primary end" disabled={off} onClick={() => form()}><Plus />创建智能体</button>}
      </header>
      {(failure || notice) && !confirm && <div role="alert">{failure || notice}</div>}
      {editor ? (
        <AgentEditor editor={editor} data={data} send={send} pending={pending} blocked={blocked} save={save} settings={settings}
          cancel={() => { edit(undefined); warn('') }} />
      ) : !list.length ? (
        <div className="ac-scroll">
          <div className="ac-blank">
            <Face icon="bot" />
            <h2>创建你的第一个智能体</h2>
            <p>给它一个岗位，选好模型、工作目录和技能。以后从这里开始或继续对话。</p>
            <button className="primary" disabled={off} onClick={() => form()}><Plus />从空白开始</button>
            <div className="ac-templates">
              <h3>从岗位模板开始</h3>
              {templates.map((t) => <button key={t.icon} disabled={off} onClick={() => form(t)}>
                <Face icon={t.icon} /><span className="grow"><b>{t.name}</b><small>{t.description}</small></span><ChevronRight />
              </button>)}
            </div>
          </div>
        </div>
      ) : (
        <div className="ac-body">
          <div className="ac-list">
            <label className="ac-search"><Search /><input value={query} onChange={(e) => search(e.target.value)} placeholder="搜索智能体或模型" aria-label="搜索智能体或模型" /></label>
            <div className="ac-group">我的智能体 <span>{filtered.length}</span></div>
            {filtered.map((a) => (
              <button className="ac-person" key={a.id} aria-current={current === a || undefined} onClick={() => { choose(a.id); warn('') }}>
                <Avatar icon={a.icon} />
                <span className="grow"><b>{a.name}</b><small>{engine(a.executor, data)}</small></span>
                <span className={'ac-dot ' + (!a.enabled ? 'off' : running(a) ? 'busy' : '')} title={state(a)} />
              </button>
            ))}
            {!filtered.length && <p className="muted middle">没有匹配的智能体</p>}
          </div>
          {current ? <Details a={current} activity={activity.get(current.id) ?? []} state={state(current)} data={data} chats={chats(current)} running={running(current)} disabled={off}
            onEdit={() => form(current, current)}
            copy={() => form({ ...current, name: copyName(current.name, list) }, undefined, true)}
            toggle={() => current.enabled ? ask('disable') : toggle(current)} start={() => start(current)} select={select} settings={settings} /> :
            <div className="ac-missing"><Search /><p>尝试其他名称或模型</p><button onClick={() => search('')}>清除搜索</button></div>}
        </div>
      )}
      {confirm && current && <Modal title={confirm === 'disable' ? '停用' + current.name : current.name + ' 的工作区有未提交的修改'} close={() => ask(undefined)}>
        <p>{confirm === 'disable' ? '停用后不能发起或继续对话，已保存的记录和配置会保留。' : failure}</p>
        {confirm === 'dirty' && <p>本次只使用最近一次提交，未提交的修改不会进入新工作树。</p>}
        <div className="actions">
          <button onClick={() => { ask(undefined); warn('') }}>取消</button>
          <button className="primary" disabled={off} onClick={() => { ask(undefined); confirm === 'dirty' ? start(current, true) : toggle(current) }}>{confirm === 'disable' ? '确认停用' : '基于已提交版本开始'}</button>
        </div>
      </Modal>}
    </main>
  )
}

function Details({ a, data, activity, state, chats, running, disabled, onEdit, copy, toggle, start, select, settings }: {
  a: AgentProfile; data: Data; activity: Progress[]; state: string; chats: Task[]; running: boolean; disabled: boolean
  onEdit: () => void; copy: () => void; toggle: () => void; start: () => void; select: (id: string) => void; settings: (cliId?: string) => void
}) {
  const e = a.executor
  const conversationCount = new Set([...chats.map(t => t.id), ...activity.map(r => r.task.id)]).size
  const problem = roleProblem(data, e)
  return (
    <div className="ac-scroll"><div className="ac-details">
      <div className="ac-heading">
        <Avatar icon={a.icon} />
        <div className="grow"><h2>{a.name}</h2><small>{state} · {conversationCount} 个对话</small></div>
        <button className="primary" disabled={disabled || !a.enabled || !!problem} onClick={start}><MessageSquare />新对话</button>
      </div>
      {a.description && <p className="muted">{a.description}</p>}
      <div className="row ac-actions">
        <button disabled={disabled || running} onClick={onEdit}><Pencil />编辑</button>
        <button disabled={disabled} onClick={copy}><Copy />复制</button>
        <button disabled={disabled || running} onClick={toggle}><Power />{a.enabled ? '停用' : '启用'}</button>
      </div>
      {problem && <p className="conflict">{problem} <button className="link" onClick={() => settings(e.kind === 'cli' ? e.cliId ?? e.tool : undefined)}>管理模型与工具</button></p>}
      <section>
        <h3>岗位配置</h3>
        <dl className="ac-spec">
          <dt>执行方式</dt><dd>{engine(a.executor, data)}</dd>
          <dt>工作目录</dt><dd>{a.directory || '独立对话空间'}</dd>
          <dt>工作权限</dt><dd>{a.access === 'read' ? '只读' : e.kind === 'cli' ? '允许工作树写入 · 越界需确认' : a.commands ? '补丁和命令逐次审批' : '仅审批补丁 · 禁止命令'}</dd>
          <dt>Skills</dt><dd>{a.skills.map((s) => s.title).join('、') || '未绑定'}</dd>
        </dl>
        <details className="ac-instructions"><summary>岗位提示词</summary><p>{a.prompt}</p></details>
      </section>
      <section className="desk-activity">
        <h3>岗位动态</h3>
        <small>{activity.filter(r => r.live).length} 项进行中 · {activity.filter(r => r.check).length} 项待核实</small>
        {activity.map(row => <ProgressLine key={row.id} row={row} open={disabled ? undefined : select} />)}
        {!chats.length && !activity.length && <p className="muted">还没有对话。点击“新对话”开始。</p>}
        {chats.filter(t => !activity.some(r => r.task.id === t.id)).map((t) => (
          <button key={t.id} className="ac-history" onClick={() => select(t.id)}>
            <MessageSquare /><span className="grow">{t.title}</span>
            <small>{!a.enabled || t.chat?.agent?.version !== a.version ? '仅查看' : mark(t).text || when(t.events.at(-1)?.at ?? 0)}</small><ArrowUpRight />
          </button>
        ))}
      </section>
    </div></div>
  )
}

type EditorForm = { form: Editing['draft']; sel: ReturnType<typeof pick.initial>; custom: boolean }
function AgentEditor({ editor, data, send, pending, blocked, cancel, save, settings }: {
  editor: Editing; data: Data; send: Command; pending: boolean; blocked: boolean; cancel: () => void; save: (profile: Draft) => void; settings: (cliId?: string) => void
}) {
  const busy = pending || blocked
  // 返回、取消或切到别的页面都不清空，再打开同一份资料时接着填。
  const [key] = useState(() => draftKey(editor))
  const { saved, forget } = useSavedDraft<EditorForm>(key)
  const [initial] = useState<EditorForm>(() => ({ form: editor.draft, sel: pick.initial(editor.draft.directory), custom: !!editor.draft.directory || !!editor.needsProject }))
  const start = saved ?? initial
  const [form, set] = useState(start.form)
  const [sel, setSel] = useState(start.sel)
  const [custom, useFolder] = useState(start.custom)
  useFormDraft<EditorForm>(key, { form, sel, custom }, initial)
  const clear = () => { set(initial.form); setSel(initial.sel); useFolder(initial.custom); forget() }
  const [query, filter] = useState('')
  const [pool, setPool] = useState<Skill[]>([])
  const [loading, load] = useState(true)
  const [error, warn] = useState('')
  const [revision, refresh] = useState(0)
  const project = pick.current(sel, data.opened)
  const dir = custom ? project?.path ?? sel.path.trim() : ''
  const verified = !custom || !!project || (!!editor.draft.directory && dir === editor.draft.directory && !sel.asked)
  const git = custom && verified && (project ? !project.plain : !!editor.draft.directory && !editor.draft.plain)
  const access = git ? form.access : 'read'
  const change = (values: Partial<Draft>) => set((prev) => ({ ...prev, ...values }))
  const executor = form.executor
  const api = executor?.kind === 'api'
  const selectedModel = executor && roleOption(data, executor)
  const cliIssue = cliProblem(data, executor ?? blank.executor)
  const chooseHint = cliDisabled(data.settings, blank.executor)
    ? '请选择已配置的模型，或在终端智能体中启用 Codex。' : '请选择已配置的模型或工具。'
  const permissions = !executor ? '' : !api ? 'Codex 可在沙箱内运行命令，沙箱不限制读取范围。'
    : access === 'read' ? '此岗位只能读取，不能提交补丁或执行命令。'
    : form.commands ? '补丁和命令必须经你逐次批准。' : '每次补丁都须经你批准，命令已禁用。'
  // 末尾可能有重要约束。输入时保留全文，保存前按岗位原有上限逐项提示。
  const nameLong = form.name.length > 40
  const descriptionLong = form.description.length > 120
  const promptLong = form.prompt.length > 8000
  const limit = [nameLong && '智能体名称最多 40 字', descriptionLong && '岗位说明最多 120 字',
    promptLong && '岗位提示词最多 8000 字'].filter(Boolean).join('，')
  const invalid = (bad: boolean) => bad ? { 'aria-invalid': true, 'aria-describedby': 'agent-limit' } : {}
  const ready = !limit && !(editor.needsProject && custom && !git) && form.name.trim() && form.prompt.trim() && verified && selectedModel && !busy
  useEffect(() => {
    if (blocked) return
    let active = true
    load(true)
    warn('')
    setPool([])
    // 未核对的输入不能触发文件系统扫描。绑定内容始终按用户实际看到的哈希校验。
    void askSkills('agent-list', data.selected ?? null, { directory: verified ? dir : '' }).then((r) => {
      if (!active) return
      setPool(r.list ?? [])
      warn(r.error ?? '')
      load(false)
    })
    return () => { active = false }
  }, [blocked, verified, verified ? dir : '', data.selected, revision])
  const missing = form.skills.filter((s) => !pool.some((p) => p.id === s.id && p.enabled && p.hash === s.hash && !p.error))
  const matches = pool.filter((s) => [s.name, s.description].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const unbind = (id: string) => change({ skills: form.skills.filter((x) => x.id !== id) })
  const submit = () => {
    if (executor && ready) save({ ...form, executor, directory: dir, access, commands: api && access === 'write' && form.commands })
  }
  return (
    <>
      <div className="ac-scroll">
        <div className="ac-editor">
          {saved && <p className="row" role="status">已恢复上次没有保存的内容。<button className="link" disabled={busy} onClick={clear}>{editor.original ? '恢复为已保存的资料' : '清空重填'}</button></p>}
          <section>
            <h3>岗位信息</h3>
            <div className="ac-icons" role="group" aria-label="岗位图标">
              {(Object.keys(icons) as Icon[]).map((icon) => <button key={icon} disabled={busy} aria-label={labels[icon]} title={labels[icon]} aria-pressed={icon === form.icon} onClick={() => change({ icon })}><Face icon={icon} /></button>)}
            </div>
            <div className="ac-pair">
              <label>智能体名称<input readOnly={busy} {...invalid(nameLong)} placeholder="例如，技术架构师" value={form.name} onChange={(e) => change({ name: e.target.value })} /></label>
              <label>岗位说明<input readOnly={busy} {...invalid(descriptionLong)} placeholder="用一句话描述它负责的工作（可选）" value={form.description} onChange={(e) => change({ description: e.target.value })} /></label>
            </div>
            <label>岗位提示词<textarea readOnly={busy} value={form.prompt} {...invalid(promptLong)} rows={5} placeholder="写清职责、工作方法和输出格式。不要填写密钥。" onChange={(e) => change({ prompt: e.target.value })} /></label>
            <small>每轮都包含岗位指令，不能借此扩大权限。{form.prompt.length} / 8000</small>
            {limit && <p className="conflict" id="agent-limit" role="alert">{limit}。请缩短后再保存。</p>}
          </section>
          <section>
            <div className="row"><h3>执行方式与模型</h3><button className="link end" disabled={busy} onClick={() => settings(cliIssue && !executor ? 'codex' : cliIssue && executor?.kind === 'cli' ? executor.cliId ?? executor.tool : undefined)}>管理模型与工具</button></div>
            {data.settings && <ModelPicker settings={data.settings} usage="agent" disabled={busy} value={executor} label="智能体的模型或工具" change={(value) => change({ executor: value })} />}
            <small>{!executor ? chooseHint : !selectedModel ? cliIssue || '原模型已不可用，请重新选择。' : api ? selectedModel.reason || '已通过工具调用检测，使用该服务已保存的密钥。' : cliIssue ? cliIssue + ' 可先保存，配置后再启动。' : '使用本机 Codex 登录。工具路径在“模型与工具”统一管理。'}</small>
          </section>
          <section>
            <h3><FolderOpen />工作目录与权限</h3>
            {editor.needsProject && <small>原对话是普通文件夹，不能用于协作。请另选已有提交的 Git 仓库，或使用独立空间只读讨论。</small>}
            <div className="segment" role="group" aria-label="工作目录">
              <button disabled={busy} className={!custom ? 'active' : ''} aria-pressed={!custom} onClick={() => { useFolder(false); change({ access: 'read' }) }}>独立对话空间</button>
              <button disabled={busy} className={custom ? 'active' : ''} aria-pressed={custom} onClick={() => useFolder(true)}>绑定本地项目</button>
            </div>
            {custom && busy ? <label>指定工作目录<input readOnly value={sel.path} /></label> : custom ? <>
              <PickRepo data={data} send={send} sel={sel} setSel={setSel} title="指定工作目录" plain={!editor.needsProject} known={verified} />
            </> : <small>使用本机独立的空目录进行对话，不自动关联当前项目。</small>}
            <div className="ac-permissions">
              <label className="radio"><input type="radio" name="ac-access" disabled={busy} checked={access === 'read'} onChange={() => change({ access: 'read' })} />只读</label>
              <label className="radio"><input type="radio" name="ac-access" disabled={busy || !git} checked={access === 'write'} onChange={() => change({ access: 'write' })} />允许在隔离工作树修改</label>
              {api && access === 'write' && <label className="radio"><input type="checkbox" disabled={busy} checked={form.commands} onChange={(e) => change({ commands: e.target.checked })} />允许申请执行命令</label>}
            </div>
            <small>{!git ? '只有已有提交的 Git 仓库可开启写入。' : '新对话先只读，可在对话中切换到岗位允许的权限。'}{permissions}</small>
          </section>
          <section>
            <h3><Sparkles />绑定 Skills <small>{form.skills.length} / 3</small><button className="quiet end" disabled={busy} onClick={() => refresh((v) => v + 1)}>刷新技能</button></h3>
            <small>首条消息自动附带所选技能，后续沿用该会话的记录。请只选可信的技能。</small>
            {!!form.skills.length && <div className="row ac-tags">{form.skills.map((x) => <button key={x.id} disabled={busy} onClick={() => unbind(x.id)} aria-label={'解绑 ' + x.title}>{x.title} ×</button>)}</div>}
            {blocked ? <p className="muted">当前无法核对技能。</p> : loading ? <p>正在读取技能…</p> : error ? <p className="conflict">{error}</p> : !pool.length ? <p className="muted">暂无技能，可先保存岗位，稍后到 Skills 页面添加。</p> : <>
              <label className="ac-search"><Search /><input aria-label="查找技能" placeholder="按名称或用途查找" value={query} onChange={(e) => filter(e.target.value)} /></label>
              <div className="ac-skills">
                {!matches.length && <small>没有匹配的技能</small>}
                {matches.map((s) => {
                  const bound = form.skills.some((x) => x.id === s.id)
                  return <button key={s.id} aria-pressed={bound} disabled={busy || (!bound && (!s.enabled || !!s.error || form.skills.length >= 3))} onClick={() => bound ? unbind(s.id) : change({ skills: [...form.skills, { id: s.id, hash: s.hash, title: s.name }] })}>
                    <span className="grow"><b>{s.name}</b><small>{s.error || s.description}</small></span>
                    <small>{!s.enabled ? '已停用' : s.origin === 'project' ? '项目' : '个人'}</small>{bound ? <Check /> : <Plus />}
                  </button>
                })}
              </div>
            </>}
            {!blocked && !loading && !!missing.length && <p className="conflict">以下技能不可用或内容变化，请先解绑并重新核对。{missing.map((s) => s.title).join('、')}</p>}
          </section>
        </div>
      </div>
      <div className="ac-footer">
        <small className="grow">{blocked ? '请先复制输入，重开后核对岗位配置。' : limit ? '输入过长，请先缩短标出的内容。' : editor.original ? '保存后请开启新对话，旧对话将只供查看。' : !ready && !pending ? '请填写名称、提示词并核对模型和目录。' : '配置保存在本机，首次对话前确认接收方。'}</small>
        <button disabled={pending} onClick={cancel}>取消</button>
        <button className="primary" disabled={!ready || (form.skills.length > 0 && (loading || !!missing.length))} onClick={submit}>{pending ? '保存中…' : '保存智能体'}</button>
      </div>
    </>
  )
}
