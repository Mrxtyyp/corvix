// 设置页：开发执行者、独立复核者各自选接入方式（本机 CLI / 模型服务），以及模型服务列表。
// API Key 只在输入框里停留到保存为止：保存后立刻清空，界面只显示“已设置 / 未设置”。
import { useEffect, useState } from 'react'
import { Bot, KeyRound, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { Badge, Modal } from './views'
import { modelsOf, time, type CliTool, type Command, type Data, type Profile, type Role, type Settings } from './model'

declare const __CORVIX_VERSION__: string

const CLI_NAMES: Record<CliTool, string> = { codex: 'Codex', claude: 'Claude Code' }
const STATUS: Record<string, string> = { runnable: '可运行', 'login-unknown': '已安装 · 未登录或登录未知', missing: '未找到' }

type Mode = 'none' | 'cli' | 'api' | 'invalid'
// 设置视图里可能出现的角色：已选、已失效、来自启动命令，或没选
type AnyRole = Settings['executor'] | Settings['reviewer']
const modeOf = (r: AnyRole): Mode => (r ? r.kind : 'none')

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

export function SettingsPage({ data, send, error, close }: { data: Data; send: Command; error: string; close: () => void }) {
  const s = data.settings
  useEffect(() => {
    if (!s?.clis) send('settings', { action: 'detect' })
  }, [])
  if (!s) return null
  const warn = sameSource(data)
  return (
    <Modal title="设置" close={close}>
      {error && <p role="alert">{error}</p>}
      <RoleCard data={data} send={send} role="executor" />
      <RoleCard data={data} send={send} role="reviewer" />
      {warn && <p className="conflict">{warn}，复核的独立性会打折。建议复核选另一家的模型或工具。</p>}
      <Profiles data={data} send={send} />
      <div className="actions">
        <span className="small">Corvix {__CORVIX_VERSION__}</span>
        <button className="end" onClick={close}>
          完成
        </button>
      </div>
    </Modal>
  )
}

function RoleCard({ data, send, role }: { data: Data; send: Command; role: 'executor' | 'reviewer' }) {
  const s = data.settings!
  const current = s[role]
  const env = role === 'reviewer' ? s.envReviewer : null
  const fromEnv = role === 'reviewer' && current?.kind === 'api' && 'origin' in current && current.origin === 'env'
  const [mode, setMode] = useState<Mode>(fromEnv ? 'none' : modeOf(current))
  const [tool, setTool] = useState<CliTool>(current?.kind === 'cli' && 'tool' in current ? current.tool : role === 'executor' ? 'codex' : 'claude')
  const [cliPath, setCliPath] = useState(current?.kind === 'cli' && 'path' in current ? (current.path ?? '') : '')
  const [cliModel, setCliModel] = useState(current?.kind === 'cli' && 'model' in current ? (current.model ?? '') : '')
  const [profile, setProfile] = useState(current?.kind === 'api' && 'profile' in current ? current.profile : (s.profiles[0]?.id ?? ''))
  // 空字符串表示这个服务的默认模型：以后改了默认模型，这里跟着变。
  const [apiModel, setApiModel] = useState(current?.kind === 'api' && 'profile' in current ? (current.model ?? '') : '')
  const chosen = s.profiles.find((p) => p.id === profile)
  const chosenCheck = chosen && modelsOf(chosen).find((x) => x.model === (apiModel || chosen.model))?.check
  const title = role === 'executor' ? '开发执行者' : '独立复核者'
  const save = () => {
    let value: Role | null = null
    if (mode === 'cli') value = { kind: 'cli', tool, ...(cliPath.trim() ? { path: cliPath.trim() } : {}), ...(cliModel.trim() ? { model: cliModel.trim() } : {}) }
    if (mode === 'api') value = { kind: 'api', profile, ...(apiModel ? { model: apiModel } : {}) }
    send('settings', { action: 'set-role', role, value })
  }
  const status = s.clis?.[tool]
  return (
    <section className="form">
      <h3>
        {role === 'executor' ? <Bot /> : <ShieldCheck />}
        {title}
        <span className="end" />
        <Badge text={describe(current, data)} />
      </h3>
      {current?.kind === 'invalid' && (
        <p className="conflict">原来选的{title}已失效（对应的模型服务不在了，或设置文件损坏）。重新选一个并保存之前，不会{role === 'executor' ? '派发任务' : '发送复核'}，也不会自动换成别的模型。</p>
      )}
      {env && (
        <p className="muted">
          启动命令里带了复核配置（{env.baseUrl} · {env.model}）。{fromEnv ? '设置里还没选复核者，现在用的是它；在这里选一个并保存后，就以设置为准。' : '现在以设置里选的为准，没有用它。'}
        </p>
      )}
      <div className="row" role="radiogroup" aria-label={title + '的接入方式'}>
        {role === 'reviewer' && <Radio name={role} value="none" mode={mode} set={setMode} label={env ? '用启动命令里的配置' : '不复核'} />}
        <Radio name={role} value="cli" mode={mode} set={setMode} label="本机 CLI" />
        <Radio name={role} value="api" mode={mode} set={setMode} label={role === 'executor' ? '模型服务（内置智能体）' : '模型服务（baseUrl + API Key）'} />
      </div>
      {mode === 'cli' && (
        <>
          <div className="row">
            <select aria-label="工具" value={tool} onChange={(e) => setTool(e.target.value as CliTool)}>
              <option value="codex">Codex</option>
              <option value="claude">Claude Code</option>
            </select>
            <Badge text={status ? STATUS[status.status] + (status.version ? ' · ' + status.version : '') : '未检测'} />
            <button className="end" onClick={() => send('settings', { action: 'detect' })}>
              <RefreshCw />
              重新检测
            </button>
          </div>
          {status?.path && <p className="muted">路径 <code>{status.path}</code></p>}
          {tool === 'claude' && status?.status === 'login-unknown' && <p className="muted">Claude Code 尚未登录：在终端运行 claude auth login 后重新检测。</p>}
          {role === 'reviewer' && <p className="muted">{tool === 'claude' ? '只读复核：禁用全部内置工具、不加载 MCP；交给它的提示词就是预览内容，但你的 CLAUDE.md 等上下文可能仍被附带。' : '只读复核：Codex 在只读沙箱里运行，可以读取任务工作树里的文件。'}</p>}
          <label className="field">
            手动指定路径（可选）
            <input value={cliPath} placeholder="留空则自动查找" onChange={(e) => setCliPath(e.target.value)} />
          </label>
          <label className="field">
            模型（可选）
            <input value={cliModel} placeholder="留空则用工具自己的默认模型" onChange={(e) => setCliModel(e.target.value)} />
          </label>
        </>
      )}
      {mode === 'api' &&
        (s.profiles.length ? (
          <div className="row">
            <select
              aria-label="模型服务"
              value={profile + ' ' + apiModel}
              onChange={(e) => {
                const cut = e.target.value.indexOf(' ')
                setProfile(e.target.value.slice(0, cut))
                setApiModel(e.target.value.slice(cut + 1))
              }}
            >
              {s.profiles.flatMap((p) =>
                modelsOf(p).map((x, i) => (
                  <option key={p.id + x.model} value={p.id + ' ' + (i ? x.model : '')}>
                    {p.name} · {x.model}
                  </option>
                )),
              )}
            </select>
            {!chosen?.keySet && <Badge text="未设置 API Key" />}
          </div>
        ) : (
          <p className="muted">还没有模型服务，先在下方“模型服务”里新增一个。</p>
        ))}
      {mode === 'api' && role === 'executor' && <p className="muted">内置智能体通过工具读写任务工作树，每个补丁、每条命令都要你逐次批准。所选服务需要先做远程检测，确认支持工具调用。</p>}
      {mode === 'api' && role === 'executor' && !chosenCheck?.tools && profile && <Badge text="尚未确认支持工具调用" />}
      <div className="actions inline">
        <button className="primary" disabled={mode === 'invalid' || (mode === 'api' && !profile)} onClick={save}>
          保存{title}
        </button>
      </div>
    </section>
  )
}

function Radio({ name, value, mode, set, label }: { name: string; value: Mode; mode: Mode; set: (m: Mode) => void; label: string }) {
  return (
    <label className="radio">
      <input type="radio" name={name} checked={mode === value} onChange={() => set(value)} />
      {label}
    </label>
  )
}

function describe(r: AnyRole, data: Data): string {
  if (!r) return '未设置'
  if (r.kind === 'invalid') return '原选择已失效'
  if (r.kind === 'cli') return '本机 CLI · ' + CLI_NAMES[r.tool]
  if (!('profile' in r)) return '模型服务 · 启动命令'
  const p = data.settings?.profiles.find((x) => x.id === r.profile)
  return '模型服务 · ' + (p ? p.name + (r.model ? ' · ' + r.model : '') : '已删除')
}

function Profiles({ data, send }: { data: Data; send: Command }) {
  const profiles = data.settings!.profiles
  const [editing, edit] = useState<Partial<Profile> | null>(null)
  const [checking, check] = useState<{ p: Profile; model: string } | null>(null)
  return (
    <section className="form">
      <h3>
        <KeyRound />
        模型服务
        <span className="end" />
        <button onClick={() => edit({ name: '', baseUrl: '', model: '' })}>
          <Plus />
          新增
        </button>
      </h3>
      {!profiles.length && <p className="muted">兼容 Chat Completions 的服务，例如 OpenRouter、DeepSeek、本机 Ollama。</p>}
      {!!data.settings!.pendingDelete && (
        <p className="conflict">
          有 {data.settings!.pendingDelete} 个已解除绑定的旧密钥还没确认从钥匙串删除（不会再被使用）。
          <button className="end" onClick={() => send('settings', { action: 'purge-keys' })}>
            重试删除旧密钥
          </button>
        </p>
      )}
      {profiles.map((p) => (
        <article key={p.id}>
          <div className="row">
            <strong>{p.name}</strong>
            <span className="end" />
            <Badge text={p.keySet ? 'API Key 已设置' : '未设置 API Key'} />
          </div>
          <p className="muted">{p.baseUrl}</p>
          <ul className="models">
            {modelsOf(p).map(({ model, check: c }, i) => (
              <li key={model}>
                <div className="row">
                  <code>{model}</code>
                  {i === 0 && !!p.extra?.length && <Badge text="默认" />}
                  <button className="end" disabled={!p.keySet || c?.stage === '检测中'} onClick={() => check({ p, model })}>
                    远程检测
                  </button>
                </div>
                <p className="muted">
                  {c ? `${time(c.at)} 检测${c.ok ? '通过' : '未通过'}（${c.stage}）：${c.message}` : '还没有检测'}
                  {c?.ok && !c.tools && ' · 不支持工具调用，只能用于复核'}
                </p>
              </li>
            ))}
          </ul>
          <div className="actions inline">
            <button onClick={() => edit(p)}>编辑</button>
            <button disabled={!p.keySet} onClick={() => send('settings', { action: 'unbind-key', profile: p.id })}>
              解除密钥绑定
            </button>
            <button className="quiet" aria-label={'删除 ' + p.name} onClick={() => send('settings', { action: 'remove-profile', profile: p.id })}>
              <Trash2 />
            </button>
          </div>
        </article>
      ))}
      {editing && <ProfileForm initial={editing} send={send} close={() => edit(null)} />}
      {checking && (
        <Modal title="远程检测" close={() => check(null)}>
          <p>
            会用 <code>{checking.model}</code> 向 <code>{checking.p.host}</code> 发送最多三条固定样例（一条文本回复、两条工具调用），不含任何项目内容，可能产生少量费用。每条最多等 60 秒，不会自动重试。
          </p>
          <div className="actions">
            <button onClick={() => check(null)}>取消</button>
            <button
              className="primary"
              onClick={() => {
                send('settings', { action: 'check-profile', profile: checking.p.id, model: checking.model, confirm: true })
                check(null)
              }}
            >
              确认检测
            </button>
          </div>
        </Modal>
      )}
    </section>
  )
}

function ProfileForm({ initial, send, close }: { initial: Partial<Profile>; send: Command; close: () => void }) {
  const [name, setName] = useState(initial.name ?? '')
  const [baseUrl, setBaseUrl] = useState(initial.baseUrl ?? '')
  // 每行一个，第一个是默认模型。
  const [models, setModels] = useState(initial.model ? modelsOf(initial as Profile).map((x) => x.model).join('\n') : '')
  const list = models.split('\n').map((x) => x.trim()).filter(Boolean)
  const [key, setKey] = useState('')
  const editingExisting = !!initial.id
  return (
    <Modal title={editingExisting ? '编辑模型服务' : '新增模型服务'} close={close}>
      <section className="form">
        <label className="field">
          服务名称
          <input value={name} maxLength={60} placeholder="例如 OpenRouter" onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          baseUrl
          <input value={baseUrl} placeholder="https://openrouter.ai/api/v1（不要带 /chat/completions）" onChange={(e) => setBaseUrl(e.target.value)} />
        </label>
        <label className="field">
          模型 ID（每行一个，第一个是默认模型）
          <textarea rows={3} value={models} placeholder={'例如\ndeepseek/deepseek-v4.1-flash-1214'} onChange={(e) => setModels(e.target.value)} />
        </label>
        <label className="field">
          API Key
          <input
            type="password"
            autoComplete="off"
            value={key}
            placeholder={editingExisting && initial.keySet ? '已设置，留空则不修改' : '保存到系统钥匙串，界面不会再显示'}
            onChange={(e) => setKey(e.target.value)}
          />
        </label>
        <p className="muted">远程地址只允许 https；本机回环地址可以用 http。改了地址的主机，原来的 API Key 会解除绑定，需要重新输入。</p>
      </section>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button
          className="primary"
          disabled={!baseUrl.trim() || !list.length || (!editingExisting && !key)}
          onClick={() => {
            send('settings', {
              action: 'save-profile',
              profile: { id: initial.id, name: name.trim() || '模型服务', baseUrl: baseUrl.trim(), models: list },
              ...(key ? { key } : {}),
            })
            setKey('')
            close()
          }}
        >
          保存
        </button>
      </div>
    </Modal>
  )
}
