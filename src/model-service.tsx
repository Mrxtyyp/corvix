import { vaultName } from './platform'
import { Fragment, type ReactElement, useContext, useEffect, useRef, useState } from 'react'
import { Film, Image as Picture, KeyRound, RefreshCw, ShieldCheck } from 'lucide-react'
import { Modal } from './views'
import { askCanvas } from './canvas-api'
import { modelsOf, type CanvasModel, type Command, type Profile } from './model'
import { matchesSavedProfile, SettingsStatus } from './settings-status'

type Props = {
  initial: Partial<Profile>
  mediaFirst?: boolean
  send: Command
  saving: boolean
  setSaving: (on: boolean) => void
  cancel: () => void
  saved: () => void
}

export function addressError(base: string) {
  if (!base) return '请填写 Base URL'
  try {
    const url = new URL(base)
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return '远程服务必须使用 HTTPS，本机回环地址可使用 HTTP。'
    if (url.username || url.password || /[?#]/.test(base)) return '地址不能包含账号、密码、查询参数或片段。'
    if (/\/(chat\/completions|images|videos|models|images\/generations)\/*$/i.test(url.pathname)) return '请移除具体接口路径，只保留 Base URL。'
  } catch {
    return '请输入完整的服务地址，例如 https://openrouter.ai/api/v1'
  }
  return ''
}

// 空白输入是误填。不能替用户改写密钥，也不能把它当作留空而改用已存密钥。
function keyError(key: string) {
  if (!key) return ''
  if (key.length > 512) return 'API Key 不能超过 512 个字符，请检查后重新输入。'
  if (!key.trim()) return 'API Key 不能只包含空白字符，请清空或重新输入。'
  return /\s/.test(key) ? 'API Key 不能包含空白字符，请检查后重新输入。' : ''
}

// 确认文案、是否允许读取和实际请求用同一个判断。未绑定的服务读取公开目录，不尝试取密钥。
export function catalogAuthorization(initial: Partial<Profile>, baseUrl: string, key: string) {
  if (keyError(key)) return null
  if (key) return { key }
  if (!initial.keySet) return {}
  if (!initial.id || baseUrl !== initial.baseUrl?.trim().replace(/\/+$/, '')) return null
  return { profile: initial.id }
}

const pageSize = 100

// 完整 ID 可能排在大量带前缀的相似名称后，先找原样匹配，再找忽略大小写的匹配。
function matchingModels(ids: string[], query: string) {
  if (!query) return ids
  const term = query.toLowerCase()
  const matches = ids.filter(id => id.toLowerCase().includes(term))
  const exact = matches.indexOf(query)
  const first = exact >= 0 ? exact : matches.findIndex(id => id.toLowerCase() === term)
  if (first > 0) matches.unshift(...matches.splice(first, 1))
  return matches
}

export function ProfileForm({ initial, mediaFirst = false, send, saving, setSaving, cancel, saved }: Props) {
  const { readOnly, serial: currentSerial, profiles, uncertain } = useContext(SettingsStatus)
  const [name, setName] = useState(initial.name ?? '')
  const [base, setBase] = useState(initial.baseUrl ?? '')
  const [key, setKey] = useState('')
  const [models, setModels] = useState(initial.model ? modelsOf(initial as Profile).map((x) => x.model).join('\n') : '')
  const [image, setImage] = useState(initial.imageModel ?? '')
  const [video, setVideo] = useState(initial.videoModel ?? '')
  const [error, warn] = useState('')
  const [loading, load] = useState(false)
  const [asking, ask] = useState(false)
  const [ids, setIds] = useState<string[]>([])
  const [filter, search] = useState('')
  const [start, setStart] = useState(0)
  const [chatNotice, report] = useState('')
  const [catalog, show] = useState<CanvasModel[]>([])
  const [notice, note] = useState('')
  const lookup = useRef(0)
  const unsubscribe = useRef<() => void>(() => {})
  useEffect(() => () => { unsubscribe.current(); lookup.current++ }, [])
  useEffect(() => {
    if (!readOnly) return
    setKey('')
    unsubscribe.current()
    lookup.current++
  }, [readOnly])

  function modelSections(chat: ReactElement, media: ReactElement) {
    const chatSection = <Fragment key="chat">{chat}</Fragment>
    const mediaSection = <Fragment key="media">{media}</Fragment>
    return mediaFirst ? [mediaSection, chatSection] : [chatSection, mediaSection]
  }

  if (readOnly) return (
    <section className="form service-editor">
      <p className="small">已清空 API Key 输入框。已绑定的密钥请在重开后核对。</p>
      <label className="field">服务名称<input readOnly value={name} /></label>
      <label className="field">Base URL<input readOnly value={base} /></label>
      {modelSections(
        <label className="field service-chat">对话模型 ID<textarea readOnly rows={3} value={models} /></label>,
        <>
          <label className="field">图片模型 ID<input readOnly value={image} /></label>
          <label className="field">视频模型 ID<input readOnly value={video} /></label>
        </>,
      )}
    </section>
  )

  const baseUrl = base.trim().replace(/\/+$/, '')
  const longBase = base.length > 500
  const invalid = longBase ? 'Base URL 不能超过 500 个字符。' : addressError(baseUrl)
  const longName = name.length > 60 || (!name.trim() && !invalid && new URL(baseUrl).hostname.length > 60)
  const longMedia = image.length > 200 || video.length > 200
  const changedHost = !!initial.host && !invalid && new URL(baseUrl).host !== initial.host
  const paused = initial.legacyOfficial && !changedHost
  const invalidKey = keyError(key)
  const authorization = catalogAuthorization(initial, baseUrl, key)
  const needsKey = !initial.keySet || changedHost
  const chat = [...new Set(models.split('\n').map((s) => s.trim()).filter(Boolean))]
  const matches = matchingModels(ids, filter.trim())
  const results = matches.slice(start, start + pageSize)
  const address = (value: string) => {
    lookup.current++
    // 在新地址输入的密钥也不能随地址编辑带回旧站。
    if (initial.legacyOfficial) setKey('')
    setBase(value)
    show([])
    setIds([])
    report('')
    search('')
    load(false)
    note('')
    warn('')
  }

  const fetchModels = async (dialog = false) => {
    if (invalid) return warn(invalid)
    if (paused || invalidKey) return
    if (dialog && !authorization) return warn(invalidKey || '服务地址已改变，不能沿用原密钥。')
    if (key && baseUrl.includes(key)) return warn('请把密钥从地址中移除。')
    try {
      if (key && decodeURIComponent(baseUrl).includes(key)) return warn('请把密钥从地址中移除。')
    } catch {
      return warn('地址编码无效，请检查 Base URL。')
    }
    const request = ++lookup.current
    load(true)
    warn('')
    note('')
    if (dialog) {
      const r = await askCanvas('chat-catalog', { baseUrl, confirm: true, ...authorization })
      if (request !== lookup.current) return
      load(false)
      setIds(r.ids ?? [])
      search('')
      setStart(0)
      report(r.error ? r.error + '。也可手动填写。' : '共 ' + r.ids?.length + ' 个候选，点击添加或移除，再保存服务。')
      return
    }
    const r = await askCanvas('catalog', { baseUrl })
    if (request !== lookup.current) return
    load(false)
    const list = r.models ?? []
    show(list)
    if (r.error) return note('读取失败 · ' + r.error + '。也可以直接填写模型 ID。')
    note('已读取 ' + list.filter((m) => m.kind === 'image').length + ' 个图片模型、' + list.filter((m) => m.kind === 'video').length + ' 个视频模型。')
  }
  function save() {
    if (saving || paused || longName || longMedia) return
    if (invalid) return warn(invalid)
    if (invalidKey) return
    if (needsKey && !key) return warn(changedHost ? '服务主机已更换，请重新填写 API Key。' : '请填写 API Key。')
    if (!chat.length && !image.trim() && !video.trim()) return warn('请至少填写一个图片、视频或对话模型 ID。')
    if (chat.length > 20 || chat.some((m) => m.length > 200)) return warn('最多填写 20 个对话模型，每个 ID 不超过 200 字。')
    const id = crypto.randomUUID()
    const profile = { id: initial.id, name: name.trim() || new URL(baseUrl).hostname, baseUrl, models: chat, imageModel: image.trim(), videoModel: video.trim() }
    let serial = currentSerial
    // 等本次设置命令确认后才离开表单，不能把后台刷新当成保存成功。
    setSaving(true)
    warn('')
    unsubscribe.current = window.workbench.subscribe((msg) => {
      if (msg.id !== id && !msg.lost) {
        if (msg.data) serial = Math.max(serial, msg.data.serial)
        return
      }
      unsubscribe.current()
      setSaving(false)
      if (msg.lost) return uncertain()
      if (msg.error) return warn(msg.error)
      const current = msg.data && msg.data.serial > serial &&
        msg.data.settings?.profiles.some(p => matchesSavedProfile(p, profiles, profile))
      if (!current) return uncertain()
      saved()
    })
    send('settings', {
      id, action: 'save-profile', profile,
      ...(key ? { key } : {}),
    })
    setKey('')
  }
  return (
    <section className="form service-editor">
      <div className="row">
        <h3>{initial.id ? '编辑服务' : '连接模型服务'}</h3>
        <button className="end quiet" disabled={saving} onClick={() => {
          address('https://openrouter.ai/api/v1')
          if (!name) setName('OpenRouter')
        }}>填入 OpenRouter 地址</button>
      </div>
      <fieldset disabled={saving}>
        <div className="service-endpoint">
          <label className="field">服务名称<input value={name} aria-invalid={longName} placeholder="可选，默认使用主机名" onChange={(e) => setName(e.target.value)} />
            {longName && <span className="conflict" role="alert">请填写不超过 60 个字符的服务名称。</span>}
          </label>
          <label className="field">Base URL<input value={base} aria-invalid={longBase} spellCheck={false} placeholder="https://openrouter.ai/api/v1" onChange={(e) => address(e.target.value)} />
            {longBase && <span className="conflict" role="alert">{invalid}</span>}
          </label>
        </div>
        <label className="field"><span><KeyRound /> API Key</span>
          <input type="password" autoComplete="off" value={key} disabled={paused} placeholder={paused ? '旧版授权已暂停' : needsKey ? '粘贴服务提供的 API Key' : '已设置，留空保留原密钥'}
            aria-invalid={!!invalidKey} aria-describedby={invalidKey ? 'service-key-error' : undefined}
            onChange={(e) => { setKey(e.target.value); setIds([]); report(''); warn(''); lookup.current++; load(false) }} />
        </label>
        {invalidKey && <p className="conflict" role="alert" id="service-key-error">{invalidKey}</p>}
        {paused && <p role="status">请在「账号与积分」更新官方授权。要改用自备服务，请先更换主机。</p>}
        {changedHost && <p className="conflict">主机已更换。请重新输入新服务的密钥。</p>}
        {modelSections(
          <>
            <div className="row service-heading">
              <h3>对话模型</h3>
              <button className="end service-read-chat" disabled={paused || loading || !!invalid || !authorization} onClick={() => ask(true)}><RefreshCw />读取对话模型</button>
            </div>
            {!authorization && !invalidKey && <p className="conflict">服务地址已改变。读取目录前请重新输入该地址的 API Key。</p>}
            {chatNotice && <p className="small" role="status">{chatNotice}</p>}
            {!!ids.length && <div className="model-catalog">
              <input aria-label="搜索对话模型" placeholder="按厂商或模型 ID 搜索" value={filter} onChange={(e) => { search(e.target.value); setStart(0) }} />
              <nav className="row" aria-label="对话模型分页">
                <small role="status">已选 {chat.length}/20{matches.length > 0 && <> · {start + 1}–{start + results.length} / {matches.length}</>}</small>
                {matches.length > pageSize && <>
                  <button className="end" disabled={!start} onClick={() => setStart(start - pageSize)}>上一页</button>
                  <button disabled={start + pageSize >= matches.length} onClick={() => setStart(start + pageSize)}>下一页</button>
                </>}
              </nav>
              {!results.length && <small role="status">没有匹配的模型，请更换关键词。</small>}
              {!!results.length && <div key={start + ':' + filter}>{results.map((id) => {
                const on = chat.includes(id)
                return <button key={id} aria-pressed={on} disabled={!on && chat.length >= 20} onClick={() => setModels((on ? chat.filter((x) => x !== id) : [...chat, id]).join('\n'))}>
                  {on ? '✓ ' : '+ '}{id}
                </button>
              })}</div>}
            </div>}
            <label className="field service-chat">对话模型 ID
              <textarea rows={2} spellCheck={false} value={models} placeholder="每行一个，首行为默认模型。仅使用画布可留空。" onChange={(e) => setModels(e.target.value)} />
            </label>
          </>,
          <>
            <div className="row service-heading">
              <h3>画布模型</h3>
              <button className="end" disabled={paused || loading || !baseUrl || longBase || !!invalidKey} onClick={() => fetchModels()}><RefreshCw />{loading ? '正在读取…' : '读取模型列表'}</button>
            </div>
            <p className="small" role="status">{notice || '手动填写 ID，或读取服务的公开目录。读取时不发送 API Key。'}</p>
            <div className="service-media">
              <MediaField kind="image" models={catalog} value={image} change={setImage} />
              <MediaField kind="video" models={catalog} value={video} change={setVideo} />
            </div>
            <p className="small">用于新卡片。服务需支持画布的图片或视频接口，生成前会核对模型能力。</p>
          </>,
        )}
      </fieldset>
      {asking && <Modal title="读取对话模型" close={() => ask(false)}>
        <p>向 <code>{baseUrl}/models</code> 发送一次 GET 请求，{authorization?.key || authorization?.profile ? '携带此服务的 API Key' : '不携带密钥'}。不发送项目、提示词或聊天记录。</p>
        <div className="actions">
          <button onClick={() => ask(false)}>取消</button>
          <button className="primary" onClick={() => { ask(false); void fetchModels(true) }}>确认读取</button>
        </div>
      </Modal>}
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <span className="small grow"><ShieldCheck /> 密钥存入{vaultName}，保存不会发起生成。</span>
        <button disabled={saving} onClick={cancel}>取消</button>
        <button disabled={saving || paused || longName || longBase || longMedia || !!invalidKey} className="primary" onClick={save}>{saving ? '正在保存…' : '保存服务'}</button>
      </div>
    </section>
  )
}

function MediaField({ kind, models, value, change }: { kind: 'image' | 'video'; models: CanvasModel[]; value: string; change: (s: string) => void }) {
  const items = models.filter((m) => m.kind === kind)
  const label = kind === 'image' ? '图片模型 ID' : '视频模型 ID'
  return (
    <label className="field">
      <span>{kind === 'image' ? <Picture /> : <Film />} {label}</span>
      <input list={'service-' + kind} value={value} aria-invalid={value.length > 200} spellCheck={false} placeholder={items.length ? '搜索或选择模型' : '填写模型 ID，可留空'} onChange={(e) => change(e.target.value)} />
      {value.length > 200 && <span className="conflict" role="alert">{label} 不能超过 200 个字符。</span>}
      <datalist id={'service-' + kind}>{items.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</datalist>
    </label>
  )
}
