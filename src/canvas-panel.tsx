import { modKey, windows } from './platform'
// 画布右栏：选模型和参数、看清要发什么和大概多少钱、生成、挑版本。
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ModelCatalog, modelsFor } from './canvas-models'
import { AlertTriangle, Check, Download, PanelRight, Play, RefreshCw, Settings as Gear, Square, Trash2, X } from 'lucide-react'
import { Modal } from './views'
import { useCanvasPasteLimit } from './canvas-paste'
import { askCanvas, batchSummary, sendAll, sendOne } from './canvas-api'
import { useCanvasOffline } from './canvas-offline'
import { Elapsed, Media } from './canvas-cards'
import { busy, bytes, change, costText, filesOf, generationDefaults, isGen, isPicture, link, long, NAMES, nowText, orphans, paramText, quoteKey, runsOf, shownFile, sourcesOf, spentText, totalText } from './canvas-view'
import { dollars } from './usage'
import { profileLabel } from './model-picker'
import type { CanvasCard, CanvasDoc, CanvasEdge, CanvasModel, CanvasParams, CanvasQuote, CanvasRun, LinkRole, Profile } from './model'

// ---------- 模型列表 ----------
export function knownModel(c: CanvasCard, list?: CanvasModel[]) {
  return list?.find(m => m.id === c.model && m.kind === (c.kind === 'gen-image' ? 'image' : 'video'))
}

// 选中生成卡片才读取公开目录。换卡、换地址或停用后，原请求的结果和错误都作废。
function useModels(p?: Profile) {
  const { lists, save } = useContext(ModelCatalog)
  const list = modelsFor(lists, p)
  const profile = p?.keySet ? p.id : ''
  const url = p?.baseUrl ?? ''
  const [failed, setFailed] = useState<{ profile: string; url: string; error: string }>()
  const turn = useRef(0)
  const load = useCallback(async (fresh = false) => {
    const mine = ++turn.current
    setFailed(undefined)
    if (!profile || list) return
    const r = await askCanvas('models', { profile, fresh })
    if (mine !== turn.current) return
    if (r.models) save(profile, { url, models: r.models })
    else setFailed({ profile, url, error: r.error || '没有读到模型列表' })
  }, [profile, url, list, save])
  useLayoutEffect(() => {
    void load()
    return () => { turn.current++ }
  }, [load])
  const error = failed?.profile === profile && failed.url === url ? failed.error : ''
  return { list: list ?? [], error, loading: !!profile && !list && !error, reload: () => void load(true) }
}
// 换模型时，新模型也支持的参数留着，其余给一个稳妥的默认：清晰度不留空，免得服务按更贵的一档算。
export function suited(m: CanvasModel, had: CanvasParams = {}): CanvasParams {
  const keep = <T,>(list: T[] | undefined, now: T | undefined, like: T[]): T | undefined => (!list?.length ? undefined : now !== undefined && list.includes(now) ? now : (like.find((x) => list.includes(x)) ?? list[0]))
  const out: CanvasParams = {
    resolution: keep(m.resolution, had.resolution, m.kind === 'image' ? ['1K', '2K'] : ['720p', '768p']),
    aspect: keep(m.aspect, had.aspect, ['16:9']),
    ...(m.kind === 'image' ? { quality: m.quality?.includes(had.quality ?? '') ? had.quality : undefined, n: Math.min(had.n ?? 1, m.count ?? 1) } : { duration: keep(m.duration, had.duration, [5, 6, 4]), audio: m.audio ? had.audio === true : undefined }),
  }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined))
}

type Edit = (next: (d: CanvasDoc) => CanvasDoc, merge?: string) => void
type Props = { id: string; doc: CanvasDoc; runs: CanvasRun[]; chosen: CanvasCard[]; profiles: Profile[]; blocked: boolean; edit: Edit; flush: () => Promise<boolean>; remove: () => void; revive: (card: string) => void; leave: () => void; configure: () => void; close: () => void; used: (c: CanvasCard) => void }

export function Panel(p: Props) {
  const lost = useCanvasOffline()
  const { chosen, close } = p
  const c = chosen.length === 1 ? chosen[0] : undefined
  const [tab, show] = useState<'make' | 'past'>('make')
  const mine = c ? runsOf(p.runs, c.id) : []
  return (
    <aside className={'panel cv-panel' + (chosen.length ? '' : ' idle')} aria-label="右栏">
      <nav>
        {c && isGen(c) ? (
          <>
            <button className={tab === 'make' ? 'active' : ''} aria-current={tab === 'make' || undefined} onClick={() => show('make')}>
              {lost ? '提示词' : '生成'}
            </button>
            <button className={tab === 'past' ? 'active' : ''} aria-current={tab === 'past' || undefined} onClick={() => show('past')}>
              版本
              <span className="small">{mine.length || ''}</span>
            </button>
          </>
        ) : (
          <button className="active">{c ? NAMES[c.kind] : chosen.length ? '选中 ' + chosen.length + ' 张' : '这张画布'}</button>
        )}
        <button className="quiet end" aria-label="收起右栏" title="收起右栏，点卡片会再打开" onClick={close}>
          <PanelRight />
        </button>
      </nav>
      <div className="pane">
        {c && isGen(c) ? tab === 'make' ? <Make {...p} c={c} mine={mine} past={() => show('past')} /> : <Past {...p} c={c} mine={mine} />
          : lost ? <section className="block">
            <p>调度失联，画布只读。请先复制需要的文字。</p>
            {c?.kind === 'text' && <textarea aria-label="提示词" readOnly value={c.text ?? ''} />}
            {c?.media && <Media canvas={p.id} file={{ media: c.media }} show alt={c.name ?? '图片'} />}
          </section>
          : c ? <Plain {...p} c={c} /> : chosen.length ? <Several {...p} /> : <Whole {...p} />}
      </div>
    </aside>
  )
}
const Row = ({ name, value }: { name: string; value: string }) => (
  <div className="kv">
    <span>{name}</span>
    <span className="mark" title={value}>
      {value}
    </span>
  </div>
)

// 什么都没选：整张画布的情况。
function Whole({ id, doc, runs, leave, blocked, flush, revive }: Props) {
  const [asking, ask] = useState(false)
  const [error, warn] = useState('')
  const made = runs.filter((r) => r.status === 'done')
  const lone = orphans(doc, runs)
  return (
    <>
      <section className="block fixed">
        <div className="title">
          <h3>概况</h3>
        </div>
        <Row name="卡片" value={doc.cards.length + ' 张，' + doc.edges.length + ' 条线'} />
        <Row name="生成" value={made.length ? '成功 ' + made.length + ' 次' : '还没有'} />
        <Row name="花费" value={spentText(runs) || '还没有'} />
      </section>
      {lone.length > 0 && <section className="block cv-lone">
        <div className="title">
          <h3>没有卡片的生成记录</h3>
          <span className="small">{lone.length}</span>
        </div>
        <p className="small">卡片删掉以后，生成过的结果和花费还在。放回卡片就能查看版本、停止或接着取。</p>
        <ul className="plain">
          {lone.map((mine) => {
            const last = mine.at(-1)!
            return <li key={last.card}>
              <span title={last.prompt}>{last.name} · {nowText(last)}{mine.length > 1 && ' · 共 ' + mine.length + ' 次'}{spentText(mine) && ' · ' + spentText(mine)}
                <small className="cv-lone-text">{last.prompt || '没有提示词'}</small></span>
              <button disabled={blocked} onClick={() => revive(last.card)}>放回卡片</button>
            </li>
          })}
        </ul>
      </section>}
      <section className="block">
        <div className="title">
          <h3>怎么用</h3>
        </div>
        <ul className="plain cv-tips">
          <li>从卡片右边的圆点拉一条线，放到要生成的卡片上</li>
          <li>拖空白处移动，双指捏合或 {windows ? 'Ctrl' : '⌘'} 加滚轮缩放</li>
          <li>按住 Shift 拖出一个框，一次选中多张</li>
          <li>图片可以直接拖进来或粘贴</li>
          <li>{modKey}Z 撤销，{modKey}D 复制，删除键删除</li>
        </ul>
        <button className="quiet" disabled={blocked} onClick={() => ask(true)}>
          <Trash2 />
          移走这张画布
        </button>
      </section>
      {asking && (
        <Modal title={'移走“' + doc.title + '”'} close={() => ask(false)}>
          <p>画布和里面的图片、视频会移到 Corvix 的数据目录，不会删除，需要时可以搬回来。</p>
          {error && <p className="conflict">{error}</p>}
          <div className="actions">
            <button onClick={() => ask(false)}>取消</button>
            <button
              className="red"
              onClick={async () => {
                if (!(await flush())) return warn('画布还没有保存，请先保存再移走')
                const r = await askCanvas('remove', { canvas: id })
                if (r.error) warn(r.error)
                else leave()
              }}
            >
              <Trash2 />
              移走
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
function Several({ chosen, remove }: Props) {
  return (
    <section className="block">
      <p>可以一起拖动，{modKey}D 一起复制，{modKey}0 放大到正好看全。</p>
      <button onClick={remove}>
        <Trash2 />
        删除这 {chosen.length} 张
      </button>
    </section>
  )
}
// 文字和图片卡片。
function Plain({ id, doc, c, remove }: Props & { c: CanvasCard }) {
  const to = doc.edges.filter((e) => e.from === c.id).length
  return (
    <>
      {c.media && (
        <section className="block">
          <Media canvas={id} file={{ media: c.media }} show alt={c.name ?? '图片'} />
          <Save id={id} media={c.media} title={c.name?.replace(/\.\w+$/, '') ?? doc.title} />
        </section>
      )}
      <section className="block fixed">
        <div className="title">
          <h3>{c.kind === 'text' ? '提示词' : '素材'}</h3>
        </div>
        {c.kind === 'text' && <Row name="字数" value={(c.text ?? '').length.toLocaleString()} />}
        <Row name="用在" value={to ? to + ' 张卡片' : '还没有连到别的卡片'} />
        {!to && <p className="small">从卡片右边的圆点拉一条线，放到要生成的卡片上。</p>}
        <button className="quiet" onClick={remove}>
          <Trash2 />
          删除卡片
        </button>
      </section>
    </>
  )
}
function Save({ id, media, title }: { id: string; media: string; title: string }) {
  const [said, say] = useState('')
  return (
    <div className="tools">
      <button
        onClick={async () => {
          const r = await askCanvas('export', { canvas: id, media, title })
          if (!r.canceled) say(r.error ?? '已存为 ' + r.saved)
        }}
      >
        <Download />
        存到电脑
      </button>
      {said && (
        <span className="small" role="status">
          {said}
        </span>
      )}
    </div>
  )
}

// ---------- 生成 ----------
// 右栏的目标始终是生成卡片。一次找齐它的下游，避免每个候选都重新查环。
// 这里只筛选下拉选项，选中后仍由 link 核对连线。
function sourceOptions(doc: CanvasDoc, target: string) {
  const next = new Map<string, string[]>()
  const connected = new Set<string>()
  for (const { from, to } of doc.edges) {
    if (to === target) connected.add(from)
    if (!next.has(from)) next.set(from, [])
    next.get(from)!.push(to)
  }
  const downstream = new Set([target])
  for (const id of downstream) {
    for (const to of next.get(id) ?? []) downstream.add(to)
  }
  return doc.cards.filter(c => c.kind !== 'gen-video' && !connected.has(c.id) && !downstream.has(c.id))
}

const ROLE: Record<LinkRole, string> = { first: '首帧', last: '尾帧', ref: '参考图' }
function Make({ id, doc, runs, c, mine, profiles, blocked, edit, flush, remove, configure, used, past }: Props & { c: CanvasCard; mine: CanvasRun[]; past: () => void }) {
  const lost = useCanvasOffline()
  const profile = profiles.find((p) => p.id === c.profile)
  const { list, error: listError, loading, reload } = useModels(lost ? undefined : profile)
  const kind = c.kind === 'gen-image' ? 'image' : 'video'
  const options = list.filter((m) => m.kind === kind)
  const model = knownModel(c, options)
  const [got, setQuote] = useState<{ key: string; quote: CanvasQuote } | null>(null)
  const [error, warn] = useState('')
  const [sending, send] = useState(false)
  const clicked = useRef(false)
  const pasteLimit = useCanvasPasteLimit()
  const set = (more: Partial<CanvasCard>) => {
    edit((d) => change(d, c.id, more))
    used({ ...c, ...more })
  }
  const param = (more: CanvasParams) => set({ params: { ...c.params, ...more } })
  // 内容、参数或素材一变，先存好，再重新核对要发什么、多少钱。核对完之前不能点生成。
  // 报价记着它是按什么内容算的，和现在的对不上就不算数：晚到的旧报价不能让按钮重新能点。
  const key = quoteKey(doc, runs, c.id) + JSON.stringify([profile?.keySet, profile?.baseUrl])
  const now = useRef(key)
  now.current = key
  const quote = got?.key === key ? got.quote : null
  const turn = useRef(0)
  const check = useCallback(async () => {
    const mine = ++turn.current
    const at = now.current
    setQuote(null)
    if (!(await flush())) return
    const r = await askCanvas('quote', { canvas: id, card: c.id })
    if (mine === turn.current && at === now.current) setQuote({ key: at, quote: r.quote ?? { card: c.id, prompt: '', images: [], problem: r.error } })
  }, [id, c.id, flush])
  useEffect(() => {
    // 内容一变，正在路上的那次核对立刻作废，不等下一次开始。
    turn.current++
    setQuote(null)
    if (lost) return
    const wait = setTimeout(() => void check(), 250)
    return () => clearTimeout(wait)
  }, [key, check, lost])
  const doing = mine.find(busy)
  const last = mine.at(-1)
  if (lost) return (
    <section className="block">
      <p>调度失联，请重开核实生成结果和费用。</p>
      {error && <p className="conflict" role="status">{error}</p>}
      <textarea aria-label="这张卡片自己的提示词" readOnly value={c.text ?? ''} />
    </section>
  )
  const go = async () => {
    if (!quote?.hash || clicked.current) return
    const at = key
    clicked.current = true
    send(true)
    warn('')
    const error = await sendOne(id, quote, askCanvas, flush, () => at === now.current)
    clicked.current = false
    send(false)
    if (error) warn(error)
    void check()
  }
  const from = sourcesOf(doc, c.id)
  const texts = from.filter((x) => x.card.kind === 'text')
  const pictures = from.filter((x) => isPicture(x.card))
  const role = (edge: CanvasEdge, to: LinkRole) => edit((d) => ({ ...d, edges: d.edges.map((e) => (e.from === edge.from && e.to === edge.to ? { ...e, role: to } : e)) }))
  const cut = (edge: CanvasEdge) => edit((d) => ({ ...d, edges: d.edges.filter((e) => !(e.from === edge.from && e.to === edge.to)) }))
  const roles: LinkRole[] = [...(model?.frames?.includes('first_frame') ? (['first'] as const) : []), ...(model?.frames?.includes('last_frame') ? (['last'] as const) : []), ...(model?.refs.max ? (['ref'] as const) : [])]
  const usable = profiles.filter((p) => p.keySet)
  if (!profiles.length || !usable.length)
    return (
      <section className="block">
        <p>还没有能用的模型服务。添加 Base URL、API Key 和模型 ID 后即可选择。</p>
        <button className="primary" onClick={configure}>
          <Gear />
          打开设置 · 模型服务
        </button>
      </section>
    )
  const more = sourceOptions(doc, c.id)
  return (
    <>
      <section className="block cv-form">
        <div className="title">
          <h3>{NAMES[c.kind]}</h3>
          <button className="quiet end" onClick={configure} title="配置模型服务" aria-label="配置模型服务"><Gear /></button>
          {last && <span className={'mark ' + (busy(last) ? 'run' : last.status === 'done' ? 'green' : 'red')}>{nowText(last)}</span>}
        </div>
        <label>
          模型服务
          <select value={profile?.id ?? ''} onChange={(e) => {
            const chosen = profiles.find((p) => p.id === e.target.value)
            if (chosen) set({ model: undefined, params: undefined, ...generationDefaults(c.kind, [chosen]) })
          }}>
            {!profile && <option value="">请选择</option>}
            {profiles.map((p) => (
              <option key={p.id} value={p.id} disabled={!p.keySet}>
                {profileLabel(p, profiles)}
                {!p.keySet && '（没有 Key）'}
              </option>
            ))}
          </select>
        </label>
        <label>
          模型
          <select
            value={model ? c.model : ''}
            disabled={!options.length}
            onChange={(e) => {
              const m = options.find((x) => x.id === e.target.value)
              if (m) set({ model: m.id, params: suited(m, c.params) })
            }}
          >
            {!model && <option value="">{loading ? '正在读取模型列表…' : !profile ? '请先选择服务' : !profile.keySet ? '当前服务没有 Key，请更换服务' : c.model ? '模型不在目录中，请重新选' : !options.length ? '服务未提供这类模型' : `请选择，共 ${options.length} 个`}</option>}
            {options.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        {listError && (
          <p className="conflict">
            {listError}{' '}
            <button className="link" onClick={reload}>
              再试一次
            </button>
          </p>
        )}
        {model && (
          <div className="cv-two">
            {!!model.duration?.length && <Choice name="时长" list={model.duration} value={c.params?.duration} text={(n) => n + ' 秒'} set={(duration) => param({ duration })} />}
            {!!model.resolution.length && <Choice name="清晰度" list={model.resolution} value={c.params?.resolution} set={(resolution) => param({ resolution })} />}
            {!!model.aspect.length && <Choice name="画幅" list={model.aspect} value={c.params?.aspect} text={(x) => (x === 'auto' ? '自动' : x)} set={(aspect) => param({ aspect })} />}
            {!!model.quality?.length && <Choice name="画质" list={['', ...model.quality]} value={c.params?.quality ?? ''} text={(x) => x || '服务默认'} set={(quality) => param({ quality: quality || undefined })} />}
            {(model.count ?? 1) > 1 && <Choice name="张数" list={Array.from({ length: model.count! }, (_, i) => i + 1)} value={c.params?.n ?? 1} text={(n) => n + ' 张'} set={(n) => param({ n })} />}
            {model.audio && <Choice name="声音" list={['no', 'yes']} value={c.params?.audio ? 'yes' : 'no'} text={(x) => (x === 'yes' ? '要' : '不要')} set={(x) => param({ audio: x === 'yes' })} />}
          </div>
        )}
      </section>
      <section className="block">
        <div className="title">
          <h3>用到的图片</h3>
          <span className="mark">{model && kind === 'image' ? (model.refs.max ? '最多 ' + model.refs.max + ' 张' : '这个模型不支持') : pictures.length ? '来自连线' : ''}</span>
        </div>
        {!!pictures.length && (
          <ul className="cv-refs">
            {pictures.map(({ card, edge }) => {
              const file = card.media ? { media: card.media } : shownFile(card, runs).file
              return (
                <li key={card.id}>
                  {file ? <Media key={file.media} canvas={id} file={file} show alt={card.name ?? NAMES[card.kind]} /> : <span className="cv-media none">还没生成</span>}
                  {kind === 'video' ? (
                    <select aria-label="这张图怎么用" value={edge.role} onChange={(e) => role(edge, e.target.value as LinkRole)}>
                      {[...new Set([edge.role ?? 'first', ...roles])].map((r) => (
                        <option key={r} value={r} disabled={!!model && !roles.includes(r)}>
                          {ROLE[r]}
                          {model && !roles.includes(r) ? '（不支持）' : ''}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="small">参考图</span>
                  )}
                  <button className="quiet" aria-label={'不用这张' + (card.name ?? NAMES[card.kind])} title="断开连线" onClick={() => cut(edge)}>
                    <X />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {more.length > 0 && (
          <select className="cv-add" aria-label="连一张卡片进来" value="" onChange={(e) => e.target.value && edit((d) => link(d, e.target.value, c.id, model))}>
            <option value="">连一张卡片进来…</option>
            {more.map((x) => (
              <option key={x.id} value={x.id}>
                {NAMES[x.kind]} · {(x.name || x.text || '空').slice(0, 24)}
              </option>
            ))}
          </select>
        )}
      </section>
      <section className="block">
        <div className="title">
          <h3>提示词</h3>
          {!!texts.length && <span className="mark">先用连进来的 {texts.length} 张文字卡</span>}
        </div>
        {texts.map(({ card, edge }) => (
          <p className="cv-quote" key={card.id}>
            {card.text || '（空的）'}
            <button className="quiet" aria-label="不用这张文字卡" title="断开连线" onClick={() => cut(edge)}>
              <X />
            </button>
          </p>
        ))}
        <textarea aria-label="这张卡片自己的提示词" value={c.text ?? ''} maxLength={20000} placeholder={texts.length ? '还想补充的，写在这里' : '写要生成什么'}
          onPaste={pasteLimit.onPaste} onInput={pasteLimit.clear} onChange={(e) => edit((d) => change(d, c.id, { text: e.target.value }), 'text ' + c.id)} />
        {pasteLimit.notice && <p className="conflict" role="alert">{pasteLimit.notice}</p>}
        {quote?.host && !quote.granted && !quote.problem && (
          <p className="cv-consent">
            第一次发给 <code>{quote.host}</code>，请确认：这张画布的提示词和连进来的图片会发给它，按服务计费。同意后，这张画布不再另问，但每次生成仍要你点。
          </p>
        )}
        {doing ? (
          <button className="cv-go" onClick={() => void askCanvas('stop', { canvas: id, run: doing.id }).then((r) => r.error && warn(r.error))}>
            <Square />
            停止 · {nowText(doing)} <Elapsed since={doing.began} />
          </button>
        ) : (
          <button className="primary cv-go" disabled={blocked || sending || !quote?.hash} onClick={go}>
            <Play />
            {!quote ? '正在核对…' : (quote.granted === false && !quote.problem ? '同意并生成' : filesOf(runs, c.id).length ? '再生成一次' : '生成') + (quote.hash ? ' · ' + costText(quote.estimate) : '')}
          </button>
        )}
        {(error || quote?.problem) && !doing && (
          <p className="conflict" role="status">
            {error || quote?.problem}
          </p>
        )}
        {quote?.hash && !doing && (
          <p className="small">
            提示词{quote.images.length ? '和 ' + quote.images.length + ' 张图' : ''}会发给 {quote.host}，按服务计费。{quote.estimate ? '金额按公开价格估算，以实际扣费为准。' : '这个模型按用量计费，事先算不准。'}
          </p>
        )}
        {doing && <p className="small">{doing.kind === 'video' ? '视频一般要几分钟。关掉 Corvix 也没关系，重开后会接着取。现在停止不会退款。' : '停止只是不再等结果，服务可能已经扣费。'}</p>}
        {last && !doing && last.status !== 'done' && <Trouble id={id} run={last} />}
      </section>
      <section className="block">
        <button className="quiet" onClick={remove}>
          <Trash2 />
          删除卡片
        </button>
        {mine.length > 0 && (
          <button className="quiet" onClick={past}>
            看 {mine.length} 次生成记录
          </button>
        )}
      </section>
    </>
  )
}
function Choice<T extends string | number>({ name, list, value, set, text = String }: { name: string; list: T[]; value?: T; set: (v: T) => void; text?: (v: T) => string }) {
  return (
    <label>
      {name}
      <select value={value === undefined ? '' : String(value)} onChange={(e) => set(list.find((x) => String(x) === e.target.value)!)}>
        {(value === undefined || !list.includes(value)) && <option value={value === undefined ? '' : String(value)}>{value === undefined ? '请选择' : text(value) + '（不支持）'}</option>}
        {list.map((x) => (
          <option key={x} value={x}>
            {text(x)}
          </option>
        ))}
      </select>
    </label>
  )
}
// 没成功时：原因、有没有可能已经扣费、还能不能接着取。
function Trouble({ id, run }: { id: string; run: CanvasRun }) {
  const lost = useCanvasOffline()
  const [error, warn] = useState('')
  return (
    <div className="cv-trouble">
      <p className="conflict">
        <AlertTriangle />
        {run.error ?? (run.sent ? '已停止等待' : '已停止，没有发送')}
      </p>
      <p className="small">
        {run.cost != null ? '服务报告扣费 ' + dollars(run.cost) + '。' : run.sent === false ? '没有扣费。' : '费用未确认，服务可能已经扣费，重新生成会再算一次钱。'}
        {!lost && (run.resumable || run.kept) && '任务还在，接着取不会再扣一次。'}
      </p>
      {!lost && (run.resumable || run.kept) && (
        <button onClick={() => void askCanvas('resume', { canvas: id, run: run.id }).then((r) => r.error && warn(r.error))}>
          <RefreshCw />
          接着取
        </button>
      )}
      {error && <p className="conflict">{error}</p>}
    </div>
  )
}

// ---------- 版本 ----------
function Past({ id, doc, c, mine, runs, edit }: Props & { c: CanvasCard; mine: CanvasRun[] }) {
  const lost = useCanvasOffline()
  const now = shownFile(c, runs).file?.media
  if (!mine.length)
    return (
      <section className="block">
        <p className="muted">还没有生成过。</p>
      </section>
    )
  return (
    <>
      {[...mine].reverse().map((r) => (
        <section className="block cv-run" key={r.id}>
          <div className="title">
            <h3>{new Date(r.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</h3>
            <span className={'mark ' + (busy(r) && !lost ? 'run' : r.status === 'done' ? '' : 'red')}>{lost && busy(r) ? '待核实' : r.status === 'done' ? (r.cost == null ? '金额未知' : '扣费 ' + dollars(r.cost)) : nowText(r)}</span>
          </div>
          {!!r.files?.length && (
            <ul className="cv-files">
              {r.files.map((f) => (
                <li key={f.media} className={f.media === now ? 'on' : ''}>
                  <Media canvas={id} file={f} show alt={'这一版的' + (r.kind === 'image' ? '图片' : '视频')} />
                  <div className="row">
                    <button disabled={lost || f.media === now} onClick={() => edit((d) => change(d, c.id, { pick: f.media }))}>
                      {f.media === now ? <Check /> : null}
                      {f.media === now ? '正在用' : '用这个'}
                    </button>
                    {!lost && <Save id={id} media={f.media} title={doc.title} />}
                  </div>
                  <span className="small">{[f.w && f.w + ' × ' + f.h, f.type.toUpperCase(), bytes(f.bytes)].filter(Boolean).join('，')}</span>
                </li>
              ))}
            </ul>
          )}
          {r.note && <p className="small">{r.note}</p>}
          {!busy(r) && r.status !== 'done' && <Trouble id={id} run={r} />}
          <details>
            <summary>
              {r.name}
              {r.seconds ? ' · 用时 ' + long(r.seconds) : ''}
            </summary>
            <p className="small">{[paramText(r.params), r.images.length && '用了 ' + r.images.length + ' 张图', '发给 ' + r.host].filter(Boolean).join(' · ')}</p>
            {r.intent && <p className="small">请求编号 {r.intent}</p>}
            <p className="cv-quote">{r.prompt || '没有提示词'}</p>
            {!lost && r.prompt && r.prompt !== c.text && (
              <button className="quiet" onClick={() => edit((d) => change(d, c.id, { text: r.prompt }))}>
                把这段提示词放回卡片
              </button>
            )}
          </details>
        </section>
      ))}
    </>
  )
}

// ---------- 一次运行多张 ----------
export function Batch({ id, doc, runs, cards, flush, notice, close }: { id: string; doc: CanvasDoc; runs: CanvasRun[]; cards: CanvasCard[]; flush: () => Promise<boolean>; notice?: string; close: () => void }) {
  // 打开时的那几张；之后边生成边变少，不影响这份清单。
  const [list] = useState(cards)
  const [quotes, set] = useState(new Map<string, CanvasQuote>())
  const [checkError, warn] = useState('')
  const [off, skip] = useState<Set<string>>(new Set())
  const [failed, fail] = useState<string[]>([])
  const [state, work] = useState<'ask' | 'sending' | 'stopping' | 'ended'>('ask')
  const [sent, count] = useState(0)
  const [unknown, setUnknown] = useState<string>()
  // 取消要管到正在等待的那一步：每次等完、每次发之前都看它。
  const halt = useRef(false)
  useEffect(() => () => void (halt.current = true), [])
  const busyNow = state === 'sending' || state === 'stopping'
  const quit = () => {
    halt.current = true
    if (busyNow) work('stopping')
    else close()
  }
  useEffect(() => {
    if (notice) return
    let on = true
    halt.current = false
    void (async () => {
      const saved = await flush()
      if (!on) return
      if (!saved) return warn('画布没有保存。请返回画布，按保存提示处理后重试。')
      for (const c of list) {
        const r = await askCanvas('quote', { canvas: id, card: c.id })
        if (!on) return
        if (r.lost) return warn(r.error ?? '调度失联，请退出并重开核实。')
        set((was) => new Map(was).set(c.id, r.quote ?? { card: c.id, prompt: '', images: [], problem: r.error }))
      }
    })()
    return () => {
      on = false
    }
  }, [notice])
  // 只有确认前能断定本批还没提交。已经点过生成的，继续按实际回执提示用户核对。
  if (state === 'ask' && (notice || checkError)) {
    return (
      <Modal title="一次生成多张" close={quit}>
        <p className="conflict" role="alert">本批尚未提交。{notice || checkError}</p>
        <div className="actions"><button onClick={quit}>返回画布</button></div>
      </Modal>
    )
  }
  const ready = list.flatMap((c) => {
    const q = quotes.get(c.id)
    return q?.hash && !off.has(c.id) ? [q] : []
  })
  const hosts = [...new Set(ready.filter((q) => !q.granted).map((q) => q.host!))]
  const go = async () => {
    if (state !== 'ask') return
    work('sending')
    const result = await sendAll(id, ready, askCanvas, () => halt.current, count)
    // 中途停下或有没发成的，留在这里说清楚；都顺利才自己关掉。
    if (!result.errors.length && !halt.current) return close()
    setUnknown(result.unknown)
    fail(result.errors)
    work('ended')
  }
  return (
    <Modal title="一次生成多张" close={quit}>
      <p>同时最多生成 3 张，其余自动排队。要等上游图片的，这次先跳过，上游生成完再点一次。</p>
      <ul className="cv-batch">
        {list.map((c) => {
          const q = quotes.get(c.id)
          const done = runsOf(runs, c.id).some((r) => busy(r) || r.status === 'done')
          return (
            <li key={c.id}>
              <label className="radio">
                <input
                  type="checkbox"
                  disabled={!q?.hash || busyNow}
                  checked={!!q?.hash && !off.has(c.id)}
                  onChange={() =>
                    skip((was) => {
                      const next = new Set(was)
                      if (!next.delete(c.id)) next.add(c.id)
                      return next
                    })
                  }
                />
                <span className="grow">
                  <b>{NAMES[c.kind]}</b> {(q?.prompt || c.text || '').replace(/\s+/g, ' ').slice(0, 60)}
                </span>
                <span className="mark">{!q ? '正在核对' : done && failed.length ? '已开始' : q.problem ? '' : costText(q.estimate)}</span>
              </label>
              {q?.problem && <p className="small">{q.problem}</p>}
              {q?.model && !q.problem && (
                <details>
                  <summary className="small">{[q.model.name, paramText(q.params), q.images.length && '用 ' + q.images.length + ' 张图', '发给 ' + q.host].filter(Boolean).join(' · ')}</summary>
                  <p className="cv-quote">{q.prompt || '没有提示词'}</p>
                </details>
              )}
            </li>
          )
        })}
      </ul>
      {!!hosts.length && (
        <p className="cv-consent">
          第一次发给 <code>{hosts.join('、')}</code>：“{doc.title}”的提示词和连进来的图片会发给它，按服务计费。
        </p>
      )}
      {failed.map((x, i) => (
        <p className="conflict" key={i}>
          {x}
        </p>
      ))}
      <div className="actions">
        <span className="small grow" role="status">
          {state === 'ask'
            ? `${ready.length} 张卡片，共 ${ready.reduce((n, q) => n + (q.params?.n ?? 1), 0)} 个结果，${totalText(ready.map((q) => q.estimate))}，以实际扣费为准`
            : state === 'sending'
              ? (sent ? `已受理 ${sent} 张，等待下一张回执` : '等待调度器确认，未收到回执前请勿重复提交')
              : state === 'stopping'
                ? '正在停止后续提交，等待当前回执'
                : batchSummary(sent, unknown)}
        </span>
        {state !== 'ended' && (
          <button disabled={state === 'stopping'} onClick={quit}>
            {state === 'ask' ? '取消' : state === 'stopping' ? '正在停下…' : '停止后面的'}
          </button>
        )}
        {state === 'ended' ? (
          <button className="primary" onClick={close}>
            知道了
          </button>
        ) : (
          <button className="primary" disabled={!ready.length || quotes.size < list.length || state !== 'ask'} onClick={go}>
            <Play />
            {hosts.length ? '同意并生成' : '生成'}
          </button>
        )}
      </div>
    </Modal>
  )
}
