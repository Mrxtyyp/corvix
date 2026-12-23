import { useEffect, useRef, useState } from 'react'
import { Film, Image as Picture, KeyRound, RefreshCw, ShieldCheck } from 'lucide-react'
import { askCanvas } from './canvas-api'
import { modelsOf, type CanvasModel, type Command, type Profile } from './model'

type Props = {
  initial: Partial<Profile>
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

export function ProfileForm({ initial, send, saving, setSaving, cancel, saved }: Props) {
  const [name, setName] = useState(initial.name ?? '')
  const [base, setBase] = useState(initial.baseUrl ?? '')
  const [key, setKey] = useState('')
  const [models, setModels] = useState(initial.model ? modelsOf(initial as Profile).map((x) => x.model).join('\n') : '')
  const [image, setImage] = useState(initial.imageModel ?? '')
  const [video, setVideo] = useState(initial.videoModel ?? '')
  const [error, warn] = useState('')
  const [loading, load] = useState(false)
  const [catalog, show] = useState<CanvasModel[]>([])
  const [notice, note] = useState('')
  const lookup = useRef(0)
  const unsubscribe = useRef<() => void>(() => {})
  useEffect(() => () => { unsubscribe.current(); lookup.current++ }, [])

  const baseUrl = base.trim().replace(/\/+$/, '')
  const invalid = addressError(baseUrl)
  const changedHost = !!initial.host && !invalid && new URL(baseUrl).host !== initial.host
  const needsKey = !initial.keySet || changedHost
  const chat = [...new Set(models.split('\n').map((s) => s.trim()).filter(Boolean))]
  const address = (value: string) => {
    lookup.current++
    setBase(value)
    show([])
    load(false)
    note('')
    warn('')
  }

  const fetchModels = async () => {
    if (invalid) return warn(invalid)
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
    const r = await askCanvas('catalog', { baseUrl })
    if (request !== lookup.current) return
    load(false)
    const list = r.models ?? []
    show(list)
    if (r.error) return note('读取失败 · ' + r.error + '。也可以直接填写模型 ID。')
    note('已读取 ' + list.filter((m) => m.kind === 'image').length + ' 个图片模型、' + list.filter((m) => m.kind === 'video').length + ' 个视频模型。')
  }
  function save() {
    if (saving) return
    if (invalid) return warn(invalid)
    if (needsKey && !key.trim()) return warn(changedHost ? '服务主机已更换，请重新填写 API Key。' : '请填写 API Key。')
    if (key && key !== key.trim()) return warn('请移除 API Key 首尾的空白字符。')
    if (!chat.length && !image.trim() && !video.trim()) return warn('请至少填写一个图片、视频或对话模型 ID。')
    if (chat.length > 20 || chat.some((m) => m.length > 200)) return warn('最多填写 20 个对话模型，每个 ID 不超过 200 字。')
    const id = crypto.randomUUID()
    // 等本次设置命令确认后才离开表单，不能把后台刷新当成保存成功。
    setSaving(true)
    warn('')
    unsubscribe.current = window.workbench.subscribe((msg) => {
      if (msg.id !== id && !msg.lost) return
      unsubscribe.current()
      setSaving(false)
      if (msg.lost || msg.error) return warn(msg.error ?? '连接已断开，请重开设置核实保存结果。')
      saved()
    })
    send('settings', {
      id, action: 'save-profile',
      profile: { id: initial.id, name: name.trim() || new URL(baseUrl).hostname, baseUrl, models: chat, imageModel: image.trim(), videoModel: video.trim() },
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
          <label className="field">服务名称<input value={name} maxLength={60} placeholder="可选，默认使用主机名" onChange={(e) => setName(e.target.value)} /></label>
          <label className="field">Base URL<input value={base} maxLength={500} spellCheck={false} placeholder="https://openrouter.ai/api/v1" onChange={(e) => address(e.target.value)} /></label>
        </div>
        <label className="field"><span><KeyRound /> API Key</span>
          <input type="password" autoComplete="off" maxLength={512} value={key} placeholder={needsKey ? '粘贴服务提供的 API Key' : '已设置，留空保留原密钥'} onChange={(e) => setKey(e.target.value)} />
        </label>
        {changedHost && <p className="conflict">主机已更换。请重新输入新服务的密钥。</p>}
        <div className="row service-heading">
          <h3>画布模型</h3>
          <button className="end" disabled={loading || !baseUrl} onClick={fetchModels}><RefreshCw />{loading ? '正在读取…' : '读取模型列表'}</button>
        </div>
        <p className="small" role="status">{notice || '手动填写 ID，或读取服务的公开目录。读取时不发送 API Key。'}</p>
        <div className="service-media">
          <MediaField kind="image" models={catalog} value={image} change={setImage} />
          <MediaField kind="video" models={catalog} value={video} change={setVideo} />
        </div>
        <p className="small">用于新卡片。服务需支持画布的图片或视频接口，生成前会核对模型能力。</p>
        <label className="field service-chat">对话模型 ID
          <textarea rows={2} spellCheck={false} value={models} placeholder="每行一个，首行为默认模型。仅使用画布可留空。" onChange={(e) => setModels(e.target.value)} />
        </label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <span className="small grow"><ShieldCheck /> 密钥存入 macOS 钥匙串，保存不会发起生成。</span>
        <button disabled={saving} onClick={cancel}>取消</button>
        <button disabled={saving} className="primary" onClick={save}>{saving ? '正在保存…' : '保存服务'}</button>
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
      <input list={'service-' + kind} value={value} maxLength={200} spellCheck={false} placeholder={items.length ? '搜索或选择模型' : '填写模型 ID，可留空'} onChange={(e) => change(e.target.value)} />
      <datalist id={'service-' + kind}>{items.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</datalist>
    </label>
  )
}
