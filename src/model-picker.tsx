import { useState } from 'react'
import { Check, ChevronDown, Search } from 'lucide-react'
import { modelsOf, type CliEntry, type Profile, type Role, type Settings } from './model'
import { Modal } from './views'

export const cliName = (tool: string) => tool === 'claude' ? 'Claude Code' : 'Codex'
export const cliLabel = (c: CliEntry) => cliName(c.tool) + (c.id !== c.tool ? ' · 备用路径' : '')
export const catalog = (s: Settings) => s.cliCatalog ?? [{ id: 'codex', tool: 'codex', models: [] }, { id: 'claude', tool: 'claude', models: [] }] as CliEntry[]

// 同名时只补主机，不把地址路径带到选择器。主机也相同则和设置列表的顺序对照。
export function profileLabel(p: Profile, profiles: Profile[]) {
  const others = profiles.filter((x) => x.id !== p.id && x.name === p.name)
  if (!others.length) return p.name
  const label = p.host ? p.name + ' · ' + p.host : p.name
  if (p.host && !others.some((x) => x.host === p.host)) return label
  return label + ' · 第 ' + (profiles.findIndex((x) => x.id === p.id) + 1) + ' 项'
}

// 每个入口只交换服务、工具和模型的引用。旧对话按原路径匹配，不能因为列表排序切到另一个模型。
type Usage = 'agent' | 'chat' | 'executor' | 'reviewer'
export function choices(s: Settings, usage: Usage) {
  const local = catalog(s).filter((c) => usage === 'executor' || usage === 'reviewer' || c.tool === 'codex').map((c) => ({
    id: c.id, label: cliLabel(c),
    choices: ['', ...c.models].map((model) => ({
      label: model || '工具默认模型', reason: '',
      value: { kind: 'cli', tool: c.tool, cliId: c.id, ...(model ? { model } : {}) } as Role,
    })),
  }))
  const api = s.profiles.filter((p) => p.model).map((p) => ({
    id: p.id, label: profileLabel(p, s.profiles),
    choices: modelsOf(p).map(({ model, check }) => ({
      label: model, value: { kind: 'api', profile: p.id, model } as Role,
      reason: p.legacyOfficial ? '请在账号与积分中更新授权' : !p.keySet ? '未设置密钥' : !check ? '未检测' : check.stage === '检测中' ? '检测中' : check.stage === '结果未知' ? '检测结果未知' : !check.ok ? '检测未通过' : !check.tools && usage !== 'reviewer' ? '不支持工具调用' : '',
    })),
  }))
  return [...local, ...api]
}

export function ModelPicker({ settings, usage, value, change, disabled, label }: {
  settings: Settings; usage: Usage; value?: Role; change: (r: Role) => void; disabled?: boolean; label: string
}) {
  const [open, show] = useState(false)
  const [filter, search] = useState('')
  const groups = choices(settings, usage)
  const selected = groups.flatMap((g) => g.choices).find(({ value: v }) => {
    if (v.kind === 'api' && value?.kind === 'api') return v.profile === value.profile && v.model === (value.model ?? settings.profiles.find((p) => p.id === value.profile)?.model)
    if (v.kind !== 'cli' || value?.kind !== 'cli' || v.tool !== value.tool || v.model !== value.model) return false
    const cli = catalog(settings).find((x) => x.id === v.cliId)
    return value.cliId ? v.cliId === value.cliId : (cli?.path || '') === (value.path || '')
  })
  const group = groups.find((g) => g.choices.some((o) => o === selected))
  const current = selected && group ? group.label + ' · ' + selected.label : '选择已配置的模型或工具'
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
