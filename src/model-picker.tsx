import { useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { modelsOf, type Data, type CliEntry, type Profile, type Role, type Settings } from './model'
import { Modal } from './views'

export const cliName = (tool: string) => tool === 'dsh' ? 'DeepSeek Harness' : tool === 'agy' ? 'Antigravity' : tool === 'claude' ? 'Claude Code' : 'Codex'
export const cliLabel = (c: CliEntry) => cliName(c.tool) + (c.id !== c.tool ? ' · 备用路径' : '')
export const catalog = (s: Settings) => s.cliCatalog ?? [{ id: 'codex', tool: 'codex', models: [] }, { id: 'claude', tool: 'claude', models: [] }, { id: 'agy', tool: 'agy', models: [] }, { id: 'dsh', tool: 'dsh', models: [] }] as CliEntry[]

export function cliDisabled(s: Settings | undefined, role: Settings['executor'] | Settings['reviewer'] | undefined) {
  if (!s || role?.kind !== 'cli') return false
  const entries = catalog(s).filter(c => c.tool === role.tool)
  if (role.cliId) return entries.some(c => c.id === role.cliId && c.disabled)
  const matches = entries.filter(c => (c.path || '') === (role.path || ''))
  return (matches.length ? matches : entries).some(c => c.disabled)
}

// 打开仓库只检测自动路径。手选路径的结果按工具编号取，旧对话按原路径匹配。
export function codexCheck(data: Data, role = data.settings?.executor) {
  if (cliDisabled(data.settings, role)) return { manual: false, tools: undefined }
  const automatic = { manual: false, tools: data.tools }
  if (role?.kind !== 'cli' || role.tool !== 'codex') return automatic
  if (!role.cliId && !role.path) return automatic
  const entries = data.settings ? catalog(data.settings) : []
  const entry = entries.find((x) => x.tool === 'codex' && (role.cliId ? x.id === role.cliId : x.path === role.path))
  if (!entry) return { manual: !!role.path, tools: undefined }
  if (!entry.path) return automatic
  const found = data.settings?.clis?.[entry.id]
  // 文件不存在时检测结果只有工具编号。版本与登录状态必须来自同一路径。
  const matches = found?.tool === 'codex' && (found.path === entry.path || (!found.path && found.status === 'missing'))
  return { manual: true, tools: matches ? found : undefined }
}

// 未检测不等于不可用。只有已知的错误才阻止启动，保存配置仍允许稍后补齐。
export function cliProblem(data: Data, role = data.settings?.executor) {
  if (role?.kind === 'cli' && cliDisabled(data.settings, role)) return cliName(role.tool) + ' 已停用，请在终端智能体中启用或改选。'
  if (role?.kind !== 'cli' || role.tool !== 'codex') return ''
  const { tools, manual } = codexCheck(data, role)
  if (tools?.status === 'login-unknown') return 'Codex 尚未登录，请在终端运行 codex login 后重新检测。'
  if (tools?.status === 'missing') return manual ? '所选 Codex 路径不可用，请核对路径和执行权限。' : '未找到 Codex。请选择本机工具路径，或连接模型服务。'
  return ''
}

// 同名时只补主机，不把地址路径带到选择器。主机也相同则和设置列表的顺序对照。
export function profileLabel(p: Profile, profiles: Profile[]) {
  const others = profiles.filter((x) => x.id !== p.id && x.name === p.name)
  if (!others.length) return p.name
  const label = p.host ? p.name + ' · ' + p.host : p.name
  if (p.host && !others.some((x) => x.host === p.host)) return label
  return label + ' · 第 ' + (profiles.findIndex((x) => x.id === p.id) + 1) + ' 项'
}

export function modelLabel(tool: string, model: string) {
  if (tool === 'dsh') {
    try {
      const pair = JSON.parse(model)
      if (Array.isArray(pair) && pair.length === 2 && pair.every(x => typeof x === 'string')) return pair.join(' / ')
    } catch { /* 保留无法识别的旧引用，实际发送由调度器校验 */ }
  }
  return model || '工具默认模型'
}

// 每个入口只交换服务、工具和模型的引用。旧对话按原路径匹配，不能因为列表排序切到另一个模型。
type Usage = 'agent' | 'chat' | 'executor' | 'reviewer'
export function choices(s: Settings, usage: Usage) {
  const local = catalog(s).filter(c => {
    if (c.disabled) return false
    if (c.tool === 'codex') return true
    if (c.tool === 'claude' && (usage === 'executor' || usage === 'reviewer')) return true
    return usage === 'chat' && !!c.link && (c.tool === 'claude' || c.models.length > 0)
  }).map(c => ({
    id: c.id, label: cliLabel(c),
    choices: (c.tool === 'agy' || c.tool === 'dsh' ? c.models : ['', ...c.models]).map((model) => ({
      label: modelLabel(c.tool, model), reason: '',
      value: { kind: 'cli', tool: c.tool, cliId: c.id, ...(model ? { model } : {}) } as Role,
    })),
  }))
  const api = s.profiles.filter((p) => p.model).map((p) => ({
    id: p.id, label: profileLabel(p, s.profiles),
    choices: modelsOf(p).map(({ model, check }) => ({
      label: model, value: { kind: 'api', profile: p.id, model } as Role,
      reason: p.legacyOfficial ? '请在账号与积分中更新授权' : p.keyLocked ? '密钥暂时读不到' : !p.keySet ? '未设置密钥' : !check ? '未检测' : check.stage === '检测中' ? '检测中' : check.stage === '结果未知' ? '检测结果未知' : !check.ok ? '检测未通过' : !check.tools && usage !== 'reviewer' ? '不支持工具调用' : '',
    })),
  }))
  return [...local, ...api]
}

function selectedOption(settings: Settings, groups: ReturnType<typeof choices>, value?: Role) {
  return groups.flatMap((g) => g.choices).find(({ value: v }) => {
    if (v.kind === 'api' && value?.kind === 'api') return v.profile === value.profile && v.model === (value.model ?? settings.profiles.find((p) => p.id === value.profile)?.model)
    if (v.kind !== 'cli' || value?.kind !== 'cli' || v.tool !== value.tool || v.model !== value.model) return false
    const cli = catalog(settings).find((x) => x.id === v.cliId)
    return value.cliId ? v.cliId === value.cliId : (cli?.path || '') === (value.path || '')
  })
}

export function roleOption(data: Data, role: Role) {
  return data.settings && selectedOption(data.settings, choices(data.settings, 'agent'), role)
}

export function roleProblem(data: Data, role: Role) {
  if (!data.settings) return ''
  const item = roleOption(data, role)
  if (cliDisabled(data.settings, role)) return cliProblem(data, role)
  if (!item) return '原模型或工具已移除，请重新选择'
  return item.reason || cliProblem(data, role)
}

export function ModelPicker({ settings, usage, value, change, disabled, label }: {
  settings: Settings; usage: Usage; value?: Role; change: (r: Role) => void; disabled?: boolean; label: string
}) {
  const [open, show] = useState(false)
  const [filter, search] = useState('')
  const groups = choices(settings, usage)
  const selected = selectedOption(settings, groups, value)
  const group = groups.find((g) => g.choices.some((o) => o === selected))
  const current = selected && group ? group.label + ' · ' + selected.label : value?.kind === 'cli' && cliDisabled(settings, value) ? cliName(value.tool) + ' · 已停用' : '选择已配置的模型或工具'
  const query = filter.trim().toLowerCase()
  const matches = groups.map((g) => ({
    ...g, choices: g.choices.filter((o) => (g.label + ' ' + o.label).toLowerCase().includes(query)),
  })).filter((g) => g.choices.length)
  return <>
    <button type="button" className={'model-choice' + (usage === 'chat' ? ' switcher' : '')} aria-label={label + ' · ' + current}
      aria-haspopup="dialog" title={current} disabled={disabled} onClick={() => { search(''); show(true) }}>
      <span>{current}</span><ChevronDown />
    </button>
    {open && <Modal title={label} close={() => show(false)}>
      <div className="model-menu">
        <label className="ac-search"><Search /><input type="search" autoFocus aria-label="搜索模型或工具"
          placeholder="按服务、工具或模型名搜索" value={filter} onChange={(e) => search(e.target.value)} /></label>
        <div className="model-options">
          {!matches.length && <p className="muted">没有匹配项。请检查名称，或到“模型与工具”添加。</p>}
          {matches.map((g) => <section key={g.id} aria-label={g.label}>
            <h3>{g.label}</h3>
            {g.choices.map((o) => <button type="button" key={o.label} aria-pressed={selected === o}
              disabled={disabled || !!o.reason && usage === 'chat'} onClick={() => { show(false); change(o.value) }}>
              <span>{o.label}</span>{o.reason && <small>{o.reason}</small>}{selected === o && <Check />}
            </button>)}
          </section>)}
        </div>
      </div>
    </Modal>}
  </>
}
