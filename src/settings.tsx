import { CliCatalog, type CliDrafts } from './terminal-agents'
import { vaultName } from './platform'
// 设置页：开发执行者、独立复核者各自选接入方式（本机 CLI / 模型服务），以及模型服务列表。
// API Key 只在输入框里停留到保存为止：保存后立刻清空，界面只显示“已设置 / 未设置”。
import { useContext, useEffect, useRef, useState } from 'react'
import { About, type Update } from './updates'
import { Info, Bot, KeyRound, Plus, Terminal, ShieldCheck, Trash2 } from 'lucide-react'
import { catalog, cliDisabled, ModelPicker, profileLabel } from './model-picker'
import { ProfileForm } from './model-service'
import { Badge, Modal } from './views'
import { SettingsStatus } from './settings-status'
import { modelsOf, time, type CliTool, type Command, type Data, type Profile, type Role, type Settings } from './model'

declare const __CORVIX_VERSION__: string

const CLI_NAMES: Record<CliTool, string> = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity', dsh: 'DeepSeek Harness' }
type AnyRole = Settings['executor'] | Settings['reviewer']

// 执行者与复核者来自同一工具或同一厂商时，复核的独立性会打折。只提示，不禁止。
function sameSource(data: Data): string {
  const s = data.settings
  if (!s?.reviewer) return ''
  const e = s.executor
  const r = s.reviewer
  if (e.kind === 'cli' && r.kind === 'cli' && 'tool' in r && e.tool === r.tool) return '执行者和复核者是同一个工具'
  const model = r.kind === 'api' ? (r.model ?? s.profiles.find((p) => 'profile' in r && p.id === r.profile)?.model) : ''
  if (e.kind === 'cli' && e.tool === 'codex' && /openai|gpt/i.test(model ?? '')) return '执行者 Codex 与复核模型都来自 OpenAI'
  if (e.kind === 'cli' && e.tool === 'claude' && /anthropic|claude/i.test(model ?? '')) return '执行者 Claude Code 与复核模型都来自 Anthropic'
  return ''
}

type SettingsTab = 'roles' | 'profiles' | 'cli' | 'about'
type ServiceContext = { useHere?: boolean; mediaFirst?: boolean; cliId?: string }
export function SettingsPage({ data, send, error, close, useHere, mediaFirst, cliId, lost = false, initialTab = 'roles', updates }: ServiceContext & { updates?: Update; initialTab?: SettingsTab; data: Data; send: Command; error: string; close: () => void; lost?: boolean }) {
  const s = data.settings
  const [tab, select] = useState(initialTab)
  const [saving, setSaving] = useState(false)
  const [unknown, setUnknown] = useState(false)
  const [drafts, editCli] = useState<CliDrafts>({})
  const readOnly = lost || unknown || !!data.outage
  useEffect(() => {
    if (!readOnly && tab === 'cli' && s && !s.clis && !s.detectingCli) send('settings', { action: 'detect' })
  }, [tab, readOnly, s?.clis == null])
  if (!s) return null
  const warn = sameSource(data)
  return (
    <Modal title={tab === 'about' ? '关于 Corvix' : tab === 'cli' ? '终端智能体' : '模型与工具'} close={() => { if (!saving || readOnly) close() }}>
      {readOnly && <p role="alert">{lost ? '调度失联' : data.outage ? '数据不可用' : '保存结果未知'}，请先复制需要保留的设置，重开后核实。</p>}
      <div className="service-tabs" role="group" aria-label="设置分类">
        <button disabled={saving || readOnly} aria-pressed={tab === 'profiles'} onClick={() => select('profiles')}><KeyRound />模型服务</button>
        <button disabled={saving || readOnly} aria-pressed={tab === 'cli'} onClick={() => select('cli')}><Terminal />终端智能体</button>
        <button data-section="roles" disabled={saving || readOnly} aria-pressed={tab === 'roles'} onClick={() => select('roles')}><Bot />执行与复核</button>
        <button disabled={saving || readOnly} aria-pressed={tab === 'about'} onClick={() => select('about')}><Info />关于 Corvix</button>
      </div>
      <div className="settings-body">
      <SettingsStatus.Provider value={{ readOnly, serial: data.serial, profiles: s.profiles, uncertain: () => setUnknown(true) }}>
        {tab === 'about' ? <About state={updates} /> : tab === 'cli' ? (
          <CliCatalog {...{ cliId, data, send, error, saving, setSaving, drafts, editCli }} />
        ) : tab === 'profiles' ? (
          <Profiles useHere={useHere} mediaFirst={mediaFirst} data={data} send={send} error={error} close={close} saving={saving} setSaving={setSaving} />
        ) : !readOnly && (
          <>
            {error && <p role="alert">{error}</p>}
            <RoleCard data={data} send={send} role="executor" />
            <RoleCard data={data} send={send} role="reviewer" />
            {warn && <p className="conflict">{warn}，复核的独立性会打折。建议复核选另一家的模型或工具。</p>}
            <div className="actions">
              <span className="small">Corvix {__CORVIX_VERSION__}</span>
              <button className="end" onClick={close}>完成</button>
            </div>
          </>
        )}
      </SettingsStatus.Provider>
      </div>
    </Modal>
  )
}

function RoleCard({ data, send, role }: { data: Data; send: Command; role: 'executor' | 'reviewer' }) {
  const s = data.settings!
  const current = s[role]
  const fromEnv = current && 'origin' in current && current.origin === 'env'
  const [off, disable] = useState(current == null || !!fromEnv)
  const [value, choose] = useState<Role | undefined>(() => {
    if (current?.kind === 'api' && 'profile' in current) return current
    if (current?.kind !== 'cli') return
    const c = catalog(s).find((x) => x.tool === current.tool && (current.cliId ? x.id === current.cliId : (x.path || '') === (current.path || '')))
    if (c) return { kind: 'cli', tool: c.tool, cliId: c.id, model: current.model }
  })
  const paused = !off && cliDisabled(s, value)
  const title = role === 'executor' ? '开发执行者' : '独立复核者'
  return (
    <section className="form">
      <h3>{role === 'executor' ? <Bot /> : <ShieldCheck />}{title}<span className="end" /><Badge text={describe(current, data)} /></h3>
      {paused && <p className="conflict">终端智能体已停用。可重新启用，或选择其他工具。</p>}
      {current?.kind === 'invalid' && <p className="conflict">原选择已失效，请重新选择并保存。</p>}
      {role === 'reviewer' && <label className="radio"><input type="checkbox" checked={!off} onChange={(e) => disable(!e.target.checked)} />指定独立复核者</label>}
      {off ? <p className="muted">{s.envReviewer ? '使用启动命令中的复核配置 · ' + s.envReviewer.model : '不复核'}</p> : <>
        <ModelPicker settings={s} usage={role} label={title + '的模型或工具'} value={value} change={choose} />
        <small className="muted">{role === 'executor' ? '内置智能体要求模型通过工具调用检测。' : '复核使用只读方式，建议选择不同的模型。'}</small>
      </>}
      <div className="actions inline">
        <button className="primary" disabled={paused || (!off && !value)} onClick={() => send('settings', { action: 'set-role', role, value: off ? null : value })}>保存{title}</button>
      </div>
    </section>
  )
}

function describe(r: AnyRole, data: Data): string {
  if (!r) return '未设置'
  if (r.kind === 'invalid') return '原选择已失效'
  if (r.kind === 'cli') return CLI_NAMES[r.tool] + (cliDisabled(data.settings, r) ? ' · 已停用' : '') + (r.cliId?.endsWith('-alt') ? ' · 备用路径' : '') + ' · ' + (r.model || '工具默认模型')
  if (!('profile' in r)) return '模型服务 · 启动命令'
  const profiles = data.settings?.profiles ?? []
  const p = profiles.find((x) => x.id === r.profile)
  return '模型服务 · ' + (p ? profileLabel(p, profiles) + (r.model ? ' · ' + r.model : '') : '已删除')
}

function Profiles({ data, send, error, close, saving, setSaving, mediaFirst, useHere }: ServiceContext & {
  data: Data; send: Command; error: string; close: () => void; saving: boolean; setSaving: (on: boolean) => void
}) {
  const { profiles, pendingDelete, lockedDelete = [] } = data.settings!
  // 最后一个服务删掉后，仍可能需要从列表重试删除旧密钥。
  const showList = profiles.length > 0 || !!pendingDelete
  const [editing, edit] = useState<Partial<Profile> | null>(showList ? null : {})
  const [saved, say] = useState(false)
  const selected = useRef(false)
  const [checking, check] = useState<{ p: Profile; model: string } | null>(null)
  const { readOnly } = useContext(SettingsStatus)
  if (readOnly && !editing) return null
  if (editing) return <ProfileForm mediaFirst={mediaFirst} initial={editing} send={send} saving={saving} setSaving={setSaving}
    cancel={() => showList ? edit(null) : close()} saved={() => { edit(null); say(true) }} />
  return (
    <section className="form service-list">
      {error && <p role="alert">{error}</p>}
      {saved && !error && <p className="service-saved" role="status">服务已保存。已有卡片和对话的选择保持不变。</p>}
      <h3>
        <KeyRound />
        我的服务
        <span className="end" />
        <button onClick={() => edit({ name: '', baseUrl: '', model: '' })}>
          <Plus />
          新增
        </button>
      </h3>
      {!profiles.length && <p className="muted">兼容 Chat Completions 的服务，例如 OpenRouter、DeepSeek、本机 Ollama。</p>}
      {(profiles.some((p) => p.keyLocked) || !!lockedDelete.length) && (
        <p className="conflict" role="alert">
          有已保存的密钥暂时从{vaultName}读不到，无法检查外发内容里有没有它，已停止向模型服务和本机 CLI 发送。请先解锁并允许访问，再点重新读取。
          {!!lockedDelete.length && (
            <>
              其中 {lockedDelete.length} 个已解除绑定，读到并清理完旧记录后会自动删除。如果一直读不到，可在{vaultName}里删掉这些条目再重新读取，此后 Corvix 无法再查出旧记录里的原文：
              {lockedDelete.map((ref) => <code key={ref}>local.quhor.corvix.{ref} </code>)}
            </>
          )}
          <button className="end" onClick={() => send('settings', { action: 'read-keys' })}>
            重新读取密钥
          </button>
        </p>
      )}
      {!!pendingDelete && (
        <p className="conflict">
          上次刷新时，有 {pendingDelete} 个已解除绑定的旧密钥还没确认从{vaultName}删除，不会再用于模型请求。后台可能已经清理，点击重试可确认当前状态。
          <button className="end" onClick={() => send('settings', { action: 'purge-keys' })}>
            重试删除旧密钥
          </button>
        </p>
      )}
      {profiles.map((p) => (
        <article key={p.id}>
          <div className="row">
            <strong>{profileLabel(p, profiles)}</strong>
            <span className="end" />
            <Badge text={p.legacyOfficial ? '旧版授权已暂停' : p.keyLocked ? 'API Key 暂时读不到' : p.keySet ? 'API Key 已设置' : '未设置 API Key'} />
          </div>
          {p.legacyOfficial
            ? <p className="muted">官网已迁移至 corvix.cc。请从侧栏登录原账号，在「账号与积分」重新授权同一模型。若另加了新服务，请在使用前重新选择。</p>
            : <p className="muted">{p.baseUrl}</p>}
          {p.imageModel && <div className="row"><span className="muted">图片</span><code>{p.imageModel}</code></div>}
          {p.videoModel && <div className="row"><span className="muted">视频</span><code>{p.videoModel}</code></div>}
          <ul className="models">
            {modelsOf(p).map(({ model, check: c }, i) => (
              <li key={model}>
                <div className="row">
                  <code>{model}</code>
                  {i === 0 && !!p.extra?.length && <Badge text="默认" />}
                  <button className="end" disabled={!p.keySet || c?.stage === '检测中'} onClick={() => check({ p, model })}>
                    远程检测
                  </button>
                  {useHere && !p.legacyOfficial && p.keySet && p.checkBind && c?.ok && c.tools &&
                    <button className="primary" disabled={!!data.outage} onClick={() => {
                      if (selected.current) return
                      selected.current = true
                      // 只切换入口所在的会话。首次接收方仍由对话页单独确认。
                      send('chat-executor', { value: { kind: 'api', profile: p.id, model }, checkBind: p.checkBind, checkedAt: c.at })
                      close()
                    }}>用于当前对话</button>}
                </div>
                <p className="muted">
                  {c?.stage === '检测中' || c?.stage === '结果未知' ? `${time(c.at)} · ${c.stage} · ${c.message}`
                    : c ? `${time(c.at)} 检测${c.ok ? '通过' : '未通过'}（${c.stage}）：${c.message}` : '未检测 · 对话前请先点击「远程检测」'}
                  {c?.ok && !c.tools && ' · 不支持工具调用，只能用于复核'}
                </p>
              </li>
            ))}
          </ul>
          <div className="actions inline">
            <button onClick={() => edit(p)}>编辑</button>
            <button disabled={!p.keySet && !p.keyLocked && !p.legacyKeyBound} onClick={() => send('settings', { action: 'unbind-key', profile: p.id })}>
              解除密钥绑定
            </button>
            <button className="quiet" aria-label={'删除 ' + profileLabel(p, profiles)} onClick={() => send('settings', { action: 'remove-profile', profile: p.id })}>
              <Trash2 />
            </button>
          </div>
        </article>
      ))}
      <div className="actions"><button className="end primary" onClick={close}>完成</button></div>
      {checking && <RemoteCheck {...checking} profiles={profiles} send={send} close={() => check(null)} />}
    </section>
  )
}

function RemoteCheck({ p, model, profiles, close, send }: {
  p: Profile; model: string; profiles: Profile[]; close: () => void; send: Command
}) {
  const current = profiles.find((item) => item.id === p.id)
  const slot = (item: Profile) => modelsOf(item).find((m) => m.model === model)
  const before = slot(p)?.check
  const now = current && slot(current)
  const sent = useRef(false)
  const changed = !current?.keySet || current.checkBind !== p.checkBind || current.host !== p.host || current.baseUrl !== p.baseUrl ||
    current.name !== p.name || !now || now.check?.stage === '检测中' ||
    now.check?.at !== before?.at || now.check?.stage !== before?.stage
  // 地址恢复成旧值时，也要从列表重新选择。其他模型的检测进度不影响本次确认。
  const [expired, expire] = useState(false)
  useEffect(() => {
    if (changed) expire(true)
  }, [changed])
  return <Modal title="远程检测" close={close}>
    {changed || expired ? <>
      <p role="alert">服务、模型或检测状态已变化。本次确认已失效，请返回列表重新核对。</p>
      <div className="actions"><button onClick={close}>返回列表</button></div>
    </> : <>
      <p>{p.name} · <code>{p.baseUrl}</code></p>
      <p>会用 <code>{model}</code> 向 <code>{p.host}</code> 发送最多三条固定样例（一条文本回复、两条工具调用），不含任何项目内容，可能产生少量费用。每条最多等 60 秒，不会自动重试。</p>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button className="primary" onClick={() => {
          if (sent.current) return
          sent.current = true
          send('settings', { action: 'check-profile', profile: p.id, model, confirm: true, checkBind: p.checkBind, checkedAt: before?.at ?? null })
          close()
        }}>确认检测</button>
      </div>
    </>}
  </Modal>
}
