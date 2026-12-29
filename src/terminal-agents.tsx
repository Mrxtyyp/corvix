import { useContext, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { ChevronRight, FolderOpen, RefreshCw, ShieldCheck } from 'lucide-react'
import { catalog, cliLabel, modelLabel } from './model-picker'
import { SettingsStatus } from './settings-status'
import { windows } from './platform'
import type { CliEntry, CliStatus, Command, Data } from './model'

type Draft = { path: string; models: string }
export type CliDrafts = Record<string, Draft>
type Props = {
  cliId?: string; data: Data; send: Command; error: string
  saving: boolean; setSaving: (state: boolean) => void
  drafts: CliDrafts; editCli: Dispatch<SetStateAction<CliDrafts>>
}

function details(c: CliEntry, status?: CliStatus) {
  if (c.disabled) return '已停用'
  if (!status) return '未检测'
  if (status.status === 'missing') return status.reason === '无法运行' ? '无法运行' : '未找到'
  if (c.tool === 'dsh') return c.link ? '已读目录' : '待连接'
  if (c.tool === 'agy') return c.link ? '已配置' : '待连接'
  if (status.status === 'login-unknown') return '登录未知'
  return '可运行'
}

function ToolIcon({ tool }: Pick<CliEntry, 'tool'>) {
  if (tool === 'dsh') return <svg className="cli-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4e6df5" d="M23 5q-1 5-5 5c1.5 5-2 10-7 10C4 20 1 14 1 10c0-4 3-6 6-6 4 0 5 4 9 4q-1-3 2-5l1 3z"/>
    <path stroke="white" strokeWidth="1.65" fill="none" strokeLinecap="round" d="M3.5 10q2-4 6.8 2.5l3.5 4M12 9.5h.1M5 12.5l3 3.5"/>
  </svg>
  if (tool === 'agy') return <svg className="cli-icon agy" viewBox="0 0 24 24" aria-hidden="true">
    <defs><linearGradient id="agy-stripes" x2="0" y2="1">
      <stop stopColor="#f34355"/><stop offset=".23" stopColor="#ffb52e"/><stop offset=".44" stopColor="#22ae70"/><stop offset=".78" stopColor="#4381ff"/>
    </linearGradient></defs>
    <path fill="url(#agy-stripes)" d="M1 20C7 12 6 1.8 12 1.8S17 12 23 20Q23 22 21 21C17 18 16.5 12 12 12S6 18 3 21Q1 22 1 20"/>
  </svg>
  return <svg className={'cli-icon ' + tool} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round">
    {tool === 'claude'
      ? Array.from({ length: 13 }, (_, i) => <path key={i} transform={'rotate(' + (i * 360 / 13) + ' 12 12)'}
        strokeWidth={i % 3 ? 1.8 : 2.4} d={i % 4 ? 'M12 12V2' : 'M12 12V4'} />)
      : Array.from({ length: 6 }, (_, i) => <path key={i} transform={'rotate(' + i * 60 + ' 12 12)'}
        strokeWidth="1.45" d="M8.4 9.85v-2.9a4.55 4.55 0 0 1 8.53-2.35l.42.77M8.4 9.85v4.2l6.24 3.6" />)}
  </svg>
}

export function CliCatalog({ cliId, data, send, error, saving, setSaving, drafts, editCli }: Props) {
  const { readOnly, uncertain } = useContext(SettingsStatus)
  const settings = data.settings!
  const [expanded, expand] = useState(cliId)
  const [notice, report] = useState('')
  const pending = useRef<null | (() => void)>(null)
  useEffect(() => () => pending.current?.(), [])
  const locked = readOnly || saving || !!settings.detectingCli || !!settings.connecting
  const groups = new Map<string, CliEntry[]>([['已安装', []], ['待配置', []], ['已停用', []]])
  for (const c of catalog(settings)) {
    const found = settings.clis?.[c.id]
    groups.get(c.disabled ? '已停用' : found && found.status !== 'missing' ? '已安装' : '待配置')!.push(c)
  }

  function discard(id: string) {
    editCli(prev => {
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  function change(c: CliEntry, fields?: { path: string; models: string[] }) {
    if (locked || pending.current) return
    const id = crypto.randomUUID()
    setSaving(true)
    report('')
    // 刷新、停用都会改变分组。只有匹配本次回执和保存值才清草稿，不依赖行的位置。
    pending.current = window.workbench.subscribe(msg => {
      if (!msg.lost && msg.id !== id) return
      pending.current?.()
      pending.current = null
      setSaving(false)
      if (msg.lost) return uncertain()
      if (msg.error) return
      const entry = msg.data?.settings?.cliCatalog?.find(other => other.id === c.id)
      if (!entry || (fields
        ? (entry.path || '') !== fields.path || JSON.stringify(entry.models) !== JSON.stringify(fields.models)
        : !!entry.disabled === !!c.disabled)) return uncertain()
      if (fields) discard(c.id)
      report(cliLabel(c) + (fields ? ' 已保存' : entry.disabled ? ' 已停用，原配置已保留' : ' 已启用'))
    })
    send('settings', fields ? { id, action: 'save-cli', cliId: c.id, ...fields }
      : { id, action: 'toggle-cli', cliId: c.id, enabled: !!c.disabled })
  }

  function row(c: CliEntry) {
    const name = cliLabel(c)
    const acp = c.tool === 'agy' || c.tool === 'dsh'
    const isClaude = c.tool === 'claude'
    const connecting = settings.connecting === c.id
    const connect = () => {
      report('')
      send('settings', { action: 'connect-terminal', cliId: c.id, path, confirm: true })
    }
    const status = settings.clis?.[c.id]
    const state = details(c, status)
    const busy = settings.cliBusy?.[c.id]
    const open = expanded === c.id
    const initial = { path: c.path || '', models: acp ? '' : c.models.join('\n') }
    const draft = drafts[c.id] ?? initial
    const edit = (part: Partial<Draft>) => editCli(prev => ({ ...prev, [c.id]: { ...(prev[c.id] ?? initial), ...part } }))
    const path = draft.path.trim()
    const models = [...new Set(draft.models.split('\n').map(x => x.trim()).filter(Boolean))]
    const long = draft.path.length > 1024
    const invalid = models.length > 20 || models.some(m => m.length > 200)
    const dirty = path !== initial.path || models.join('\n') !== initial.models
    const command = c.tool + (windows ? '.exe' : '')
    const source = c.path || status?.path || command
    const version = status?.version?.replace(/^(?:codex-cli|codex|claude)\s+/i, '').replace(/\s+\(Claude Code\)$/i, '')
    const refs = [settings.executor, settings.reviewer].map((r, i) =>
      r?.kind === 'cli' && r.cliId === c.id ? (i ? '独立复核' : '开发执行') : '')
    const count = data.agents?.filter(a => a.executor.kind === 'cli' && a.executor.cliId === c.id).length
    const uses = [...refs, count && count + ' 个岗位'].filter(Boolean).join('、')
    const paused = !!busy || locked
    return <article className="cli-entry" key={c.id} data-cli={c.id}>
      <div className="cli-line">
        <button className="cli-summary" aria-expanded={open} aria-controls={'cli-' + c.id}
          onClick={() => expand(open ? undefined : c.id)}>
          <ToolIcon tool={c.tool} />
          <span className="cli-name">
            <span><strong>{name}</strong> <small data-tone={busy || dirty ? 'warn' : c.disabled ? 'off' : state === '可运行' || state === '已配置' || state === '已读目录' ? 'ok' : 'warn'}>
              {busy ? '使用中' : dirty ? '待保存' : state}</small></span>
            <code title={source}>{c.path || command}{!c.disabled && version && ' · ' + version}</code>
          </span>
        </button>
        <span className="cli-purpose">{c.tool === 'agy' ? '项目对话 · CLI' : acp ? '项目对话 · 仅文字' : c.tool === 'codex' ? '对话 · 执行 · 复核' : c.link ? '文字对话 · 执行 · 复核' : '执行 · 复核'}</span>
        {!acp && !c.disabled && (c.tool === 'codex' || c.link) && <div className="cli-modes" role="group" aria-label={name + ' 新项目对话默认打开方式'}>
          {['聊天','CLI'].map((label,index)=><button type="button" key={label} disabled={paused || dirty}
            aria-pressed={!!c.openInCli === !!index} title={'仅新建的 Git 项目对话默认打开' + label + '，CLI 每次启动前都会确认'}
            onClick={()=>{if (!!c.openInCli !== !!index) send('settings',{action:'cli-mode',cliId:c.id,cli:!!index})}}>{label}</button>)}
        </div>}
        <button type="button" className="cli-toggle" role="switch" aria-label={'启用 ' + name}
          aria-checked={!c.disabled} title={busy || (c.disabled ? '启用' : '停用并保留原配置')}
          disabled={paused} onClick={() => change(c)} />
        <button className="cli-expand" aria-label={'配置 ' + name} aria-expanded={open} aria-controls={'cli-' + c.id}
          onClick={() => expand(open ? undefined : c.id)}><ChevronRight /></button>
      </div>
      {busy && <p className="cli-busy">正在使用 · {busy}，结束后可修改</p>}
      <div id={'cli-' + c.id} hidden={!open} className="cli-options">
        {open && <>
          <div className="cli-policy"><span>权限</span><span><ShieldCheck />{acp ? '文字聊天使用独立空目录，拒绝工具授权请求' : '执行遵循任务授权，复核只读'}</span></div>
          {!acp && (c.tool === 'codex' || c.link) && <p className="small">聊天 / CLI 仅影响使用此工具的新 Git 项目对话。启动 CLI 前仍需确认。</p>}
          {uses && <p className="small">已关联 · {uses}</p>}
          {!acp && !c.disabled && status?.status === 'login-unknown' && <p className="conflict">请在终端运行 <code>{c.tool === 'claude' ? 'claude auth login' : 'codex login'}</code> 后刷新。</p>}
          {!c.disabled && status?.status === 'missing' && <p className="small">{status.reason === '无法运行'
            ? '已找到文件，请检查执行权限和版本。' : '安装后点刷新，或选择已安装的可执行文件。'}</p>}
          <label className="field" htmlFor={'cli-path-' + c.id}>可执行文件路径</label>
          <div className="cli-path">
            <input id={'cli-path-' + c.id} type="text" readOnly={paused} aria-label={name + ' 路径'}
              aria-invalid={long} value={draft.path} placeholder={status?.path || (windows ? '留空查找原生 .exe' : '留空自动查找')}
              onChange={e => edit({ path: e.target.value })} />
            <button disabled={paused} aria-label={'选择 ' + name + ' 可执行文件'} onClick={async event => {
              const button = event.currentTarget
              try {
                const value = await window.workbench.pickCli?.()
                // 原生对话框返回时可能已经换行、失联或有任务占用，按当前控件状态复核。
                if (value && button.isConnected && !button.disabled && !pending.current) edit({ path: value })
              } catch { report('无法打开文件选择器，请手动填写路径。') }
            }}><FolderOpen />浏览</button>
          </div>
          {long ? <p className="conflict" role="alert">路径不能超过 1024 个字符。</p> :
            <p className="small">留空自动查找{windows ? '本机 .exe' : ''}。只填写可信程序的完整路径，不带启动参数。</p>}
          {acp && !c.disabled && !dirty && <div className="terminal-link">
            {c.tool === 'dsh' ? <p className="small">使用 DeepSeek Harness 里已有的服务。读取目录不发送消息，实际对话可能按量计费。</p> :
              <p className="small">通过本机 <code>agy login</code> 登录后连接。读取账号模型时不发问题，不需要另填密钥。</p>}
            <div className="actions inline">
              <span className="small grow">{c.link ? c.models.length + ' 个模型 · 在项目对话中选择' : '连接后可在项目对话中选择模型'}</span>
              <button className="primary" disabled={paused || status?.status === 'missing'} onClick={connect}>
                {connecting ? '连接中…' : c.link ? '重新连接并刷新模型' : '连接并读取模型'}
              </button>
            </div>
            {c.link && <p className="small">{c.models.map(m => modelLabel(c.tool, m)).join(' · ')}</p>}
          </div>}
          {isClaude && !c.disabled && <p className="small">Claude Agent Teams 暂未接入。多岗位协作请用任务中心。</p>}
          {isClaude && !c.disabled && !dirty && <div className="actions inline">
            <span className="small grow">{c.link && status?.status === 'runnable' ? '已启用项目文字对话' : '多轮对话使用 Claude 订阅，禁用工具。'}</span>
            <button disabled={paused || status?.status === 'missing'} onClick={connect}>
              {connecting ? '验证中…' : c.link ? '重新验证登录' : '验证登录并启用对话'}
            </button>
          </div>}
          {!acp && <label className="field">可选模型 ID<textarea readOnly={paused} rows={2} value={draft.models}
            aria-label={name + ' 可选模型 ID'} aria-invalid={invalid} onChange={e => edit({ models: e.target.value })}
            placeholder="每行一个，留空使用工具默认模型" /></label>}
          {invalid && <p role="alert">最多 20 个模型，每个 ID 不超过 200 字。</p>}
          {(!acp || dirty) && <div className="actions inline">
            <span className="small grow">{acp ? '路径变更后需重新连接' : c.disabled ? '已停用，启用后才能选用' : '保存后可在其他入口直接选择'}</span>
            {dirty && <button disabled={paused} onClick={() => discard(c.id)}>撤销</button>}
            <button className="primary" disabled={paused || long || invalid || !dirty}
              onClick={() => change(c, { path, models })}>{c.disabled ? '保存' : '保存并检测'}</button>
          </div>}
        </>}
      </div>
    </article>
  }

  return <section className="cli-catalog" aria-label="本机命令行工具">
    <div className="cli-help"><span>重新检测使用已保存的路径。工具只需配置一次。</span>
      <button className="quiet" disabled={locked} onClick={() => { report(''); send('settings', { action: 'detect' }) }}>
        <RefreshCw />{settings.detectingCli ? '检测中…' : '刷新'}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!readOnly && notice && <p className="small" role="status">{notice}</p>}
    {[...groups].map(([title, entries]) => entries.length > 0 && <section key={title}>
      <h3>{!settings.clis && title === '待配置' ? '本机工具' : title} <small>{entries.length}</small></h3>
      <div className="cli-list">{entries.map(row)}</div>
    </section>)}
  </section>
}
