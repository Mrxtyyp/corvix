import { windows } from './platform'
// 图像视频画布：移动、缩放、摆卡片、连线。生成的参数、价格和版本在右栏（canvas-panel.tsx）。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as Pointer, type ReactNode } from 'react'
import { AlertTriangle, ChevronLeft, Film, Frame, ImagePlus, ImageUp, KeyRound, Minus, PanelRight, Play, Plus, Redo2, Type, Undo2 } from 'lucide-react'
import { askCanvas, reconcile, watchRuns } from './canvas-api'
import { Card } from './canvas-cards'
import { ModelCatalog, modelsFor, type Catalog } from './canvas-models'
import { createCanvasSave } from './canvas-save'
import { CanvasOffline, useCanvasOffline } from './canvas-offline'
import { Batch, knownModel, Panel } from './canvas-panel'
import { RemoveBusy } from './canvas-remove'
import { boxOf, busy, busyIn, change, depthsOf, duplicate, fit, freeSpot, fresh, generationDefaults, HEIGHT, isGen, link, linkTargets, notMade, overlap, remember, revived, roomOf, runsOf, spentText, srcOf, step, toBoard, WIDTH, whyNot, wire, without, zoomAt, type Past } from './canvas-view'
import { Boundary } from './boundary'
import { useCanvasPasteLimit } from './canvas-paste'
import { when } from './sidebar'
import { dollars } from './usage'
import type { CanvasBrief, CanvasCard, CanvasDoc, CanvasRun, CanvasView, CardKind, Profile } from './model'

type Shared = { profiles: Profile[]; blocked: boolean; notice?: string; menu: ReactNode; configure: () => void }
// 上次开着哪张画布，切走再回来接着看。
let opened = ''
// 失联后不能重读。只在本窗口保留当时打开的画布，切页回来仍能复制文字。
let offline: { id: string; doc: CanvasDoc; runs: CanvasRun[]; saved: boolean } | undefined
const lastUsed = new Map<CardKind, Pick<CanvasCard, 'profile' | 'model' | 'params'>>()

// 只传图片内容。读取中止、失败或空文件都跳过，不暴露系统错误中的路径。
function readPicture(file: File) {
  return new Promise<string>((done) => {
    const reader = new FileReader()
    reader.onload = () => done(String(reader.result).split(',')[1] ?? '')
    reader.onerror = reader.onabort = () => done('')
    reader.readAsDataURL(file)
  }).catch(() => '')
}

// 左栏要显示的：有几张画布，有没有正在生成的。
export function useBoards(ready: boolean) {
  const [count, set] = useState(0)
  const [active, act] = useState<Set<string>>(new Set())
  const reload = useCallback(async () => {
    const r = await askCanvas('list')
    if (r.list) set(r.list.length)
  }, [])
  useEffect(() => {
    if (!ready) return
    void reload()
    return watchRuns((_, run) =>
      act((was) => {
        const next = new Set(was)
        if (busy(run)) next.add(run.id)
        else next.delete(run.id)
        return next
      }),
    )
  }, [ready, reload])
  return { count, active: active.size, reload }
}

export function CanvasPage({ lost, changed, ...shared }: Shared & { lost: boolean; changed: () => void }) {
  const [id, show] = useState(opened)
  const open = (next: string) => {
    opened = next
    show(next)
    changed()
  }
  return id ? <CanvasOffline value={lost}><Board key={id} id={id} back={() => open('')} {...shared} /></CanvasOffline> : <Gallery open={open} {...shared} />
}

// ---------- 全部画布 ----------
// 列表只有合计，无法区分未生成与确实报零。只有正金额或未报费次数才显示。
function briefCost({ spent, unknown }: CanvasBrief) {
  if (!spent) return unknown ? '费用未知 ' + unknown + ' 次' : ''
  return '已花 ' + dollars(spent) + (unknown ? '，另有 ' + unknown + ' 次未知' : '')
}

function Gallery({ open, blocked, notice, menu, configure }: Shared & { open: (id: string) => void }) {
  const [list, set] = useState<CanvasBrief[] | null>(null)
  const [error, warn] = useState('')
  const [listError, setListError] = useState('')
  useEffect(() => {
    if (blocked) return
    let last = 0
    let timer = 0
    const reload = async () => {
      timer = 0
      const mine = ++last
      const r = await askCanvas('list')
      if (mine !== last) return
      setListError(r.error ?? '')
      if (r.list) set(r.list)
    }
    void reload()
    // 只在费用或状态改变时重读本机摘要。合并同一批通知，不随每一帧进度扫描画布。
    const seen = new Map<string, string>()
    const off = watchRuns((canvas, run) => {
      const key = canvas + ' ' + run.id
      const stamp = [run.status, run.sent, run.cost].join(' ')
      if (seen.get(key) === stamp) return
      seen.set(key, stamp)
      if (!timer) timer = window.setTimeout(reload, 250)
    })
    return () => {
      last++
      off()
      clearTimeout(timer)
    }
  }, [blocked])
  const make = async () => {
    const r = await askCanvas('create', { title: '未命名画布' })
    if (r.canvas) open(r.canvas)
    else warn(r.error ?? '没有建成')
  }
  return (
    <main>
      <header>
        {menu}
        <h1>画布</h1>
        <span className="end" />
        <button onClick={configure} disabled={blocked}><KeyRound />模型服务</button>
        <button className="primary" disabled={blocked} onClick={make}>
          <Plus />
          新建画布
        </button>
      </header>
      {(notice || error || listError) && (
        <div role="alert">
          <AlertTriangle />
          {notice || error || listError}
        </div>
      )}
      <div className="center boards">
        {list?.length ? (
          <ul>
            {list.map((c) => (
              <li key={c.id}>
                <button disabled={blocked || !!c.error} onClick={() => open(c.id)}>
                  <span className="cover">{c.cover && <img src={srcOf(c.id, c.cover)} alt="" decoding="async" />}</span>
                  <b>{c.title}</b>
                  <span className={c.error ? 'conflict' : 'small'}>{c.error ?? [c.cards + ' 张卡片', when(c.at)].filter(Boolean).join(' · ')}</span>
                  {!c.error && (c.spent > 0 || c.unknown > 0) && <span className="small cv-fee">{briefCost(c)}</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          list && (
            <div className="empty">
              <h2>用卡片和连线生成图片、视频</h2>
              <p>写一张文字卡片，连到“生成图片”，满意的图再连到“生成视频”。用的是设置里已有的模型服务，每次生成前都能看到大概要花多少钱。</p>
              <button className="primary" disabled={blocked} onClick={make}>
                <Plus />
                新建画布
              </button>
            </div>
          )
        )}
      </div>
    </main>
  )
}

function useCardModels(profiles: Profile[]) {
  const [lists, setLists] = useState(() => new Map<string, Catalog>())
  const save = useCallback((id: string, value: Catalog) => setLists(prev => new Map(prev).set(id, value)), [])
  const active = useMemo(() => new Map(profiles.map(p => [p.id, p])), [profiles])
  useEffect(() => {
    setLists(prev => {
      const next = new Map([...prev].filter(([id]) => modelsFor(prev, active.get(id))))
      return next.size === prev.size ? prev : next
    })
  }, [active])
  const lookup = useCallback((c?: CanvasCard) => {
    if (c?.profile && c.model) return knownModel(c, modelsFor(lists, active.get(c.profile)))
  }, [lists, active])
  // 导入文件可能还在等待系统选择框。放下图片时使用那一刻的目录。
  const current = useRef(lookup)
  useLayoutEffect(() => { current.current = lookup }, [lookup])
  return { lookup, current, catalog: { lists, save } }
}

// ---------- 一张画布 ----------
type Act =
  | { type: 'pan'; px: number; py: number; view: CanvasView; moved: boolean }
  | { type: 'move'; px: number; py: number; ids: Set<string>; moved: boolean; only: string }
  | { type: 'size'; px: number; id: string; w: number }
  | { type: 'link'; from: string }
  | { type: 'pick'; x: number; y: number; had: Set<string> }
const NONE: Set<string> = new Set()
const NO_RUNS: CanvasRun[] = []
const typing = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest('input, textarea, select, dialog')
const GRID = 8

// 预览和松手用相同的坐标换算。最后一次移动可能还没绘制，松手时重新计算。
function cardShift(a: Extract<Act, { type: 'move' }>, e: Pointer, z: number) {
  const dx = e.clientX - a.px, dy = e.clientY - a.py
  if (!a.moved && Math.hypot(dx, dy) <= 3) return null
  const snap = (n: number) => e.altKey ? n : Math.round(n / GRID) * GRID
  return { ids: a.ids, dx: snap(dx / z), dy: snap(dy / z) }
}
function cardWidth(a: Extract<Act, { type: 'size' }>, e: Pointer, z: number) {
  return Math.round(Math.min(1200, Math.max(160, a.w + (e.clientX - a.px) / z)))
}

function Board({ id, back, profiles, blocked, notice, menu, configure }: Shared & { id: string; back: () => void }) {
  const lost = useCanvasOffline()
  const [doc, setDoc] = useState<CanvasDoc | null>(null)
  const [runs, setRuns] = useState<CanvasRun[]>([])
  const [error, warn] = useState('')
  const [importError, reportImport] = useState('')
  const pasteLimit = useCanvasPasteLimit()
  const [view, setView] = useState<CanvasView>({ x: 0, y: 0, z: 1 })
  // 键盘操作只针对当前选区：一组卡片或一条连线。
  const [selection, select] = useState<Set<string> | string>(NONE)
  const sel = typeof selection === 'string' ? NONE : selection
  const edge = typeof selection === 'string' ? selection : ''
  const [sizes, setSizes] = useState(new Map<string, number>())
  const [shift, setShift] = useState<{ ids: Set<string>; dx: number; dy: number } | null>(null)
  const [sizing, setSizing] = useState<{ id: string; w: number } | null>(null)
  const [line, setLine] = useState<{ from: string; x: number; y: number; over: string } | null>(null)
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const { lookup: knownModel, current: currentModel, catalog } = useCardModels(profiles)
  const [batch, setBatch] = useState(false)
  const [removing, setRemoving] = useState<Set<string>>()
  const [past, setPast] = useState<Past>(fresh)
  const [saved, setSaved] = useState<'yes' | 'no' | 'bad'>('yes')
  const [side, setSide] = useState(window.innerWidth > 940)
  const board = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const act = useRef<Act | null>(null)
  // 拖动画布时直接改样式，停下来才写进状态，卡片多也不卡。
  const live = useRef(view)

  // ---------- 打开和保存 ----------
  const save = useMemo(() => createCanvasSave(
    (rev, doc) => askCanvas('save', { canvas: id, rev, doc }),
    (state, error) => {
      setSaved(state)
      if (error) warn('没有保存 · ' + error)
    },
  ), [id])
  const { flush } = save
  useEffect(() => {
    if (lost) return () => clearTimeout(settle.current)
    let on = true
    void askCanvas('open', { canvas: id }).then((r) => {
      if (!on) return
      if (!r.doc) return warn(r.error ?? '打不开这张画布')
      const { rev, title, cards, edges, view } = r.doc
      const doc = { title, cards, edges, view }
      save.open(rev, doc)
      setDoc(doc)
      setRuns(r.runs ?? [])
      const checked = reconcile(id, r.runs ?? [])
      if (checked) warn(checked)
      live.current = view
      setView(view)
    })
    const off = watchRuns((canvas, run) => {
      if (canvas === id) setRuns((was) => (was.some((r) => r.id === run.id) ? was.map((r) => (r.id === run.id ? run : r)) : [...was, run]))
    })
    const leave = () => void flush()
    window.addEventListener('blur', leave)
    return () => {
      on = false
      off()
      window.removeEventListener('blur', leave)
      clearTimeout(settle.current)
      void flush()
    }
  }, [id, flush, save, lost])
  useLayoutEffect(() => {
    if (doc && !lost) save.change(doc.view === live.current ? doc : { ...doc, view: live.current })
  }, [doc, save, lost])
  useLayoutEffect(() => {
    if (!lost) return
    if (doc) {
      offline = { id, doc: { ...doc, view: live.current }, runs, saved: saved === 'yes' }
    } else if (offline?.id === id) {
      setDoc(offline.doc)
      setRuns(offline.runs)
      setSaved(offline.saved ? 'yes' : 'bad')
      live.current = offline.doc.view
      setView(offline.doc.view)
    }
  }, [lost, doc, runs, saved, id])

  // ---------- 改动 ----------
  const now = useRef(doc)
  // 平移和缩放仍可用，但不再把视图或迟到的导入写进画布。
  now.current = lost ? null : doc
  const edit = useCallback((next: (d: CanvasDoc) => CanvasDoc, merge = '') => {
    const was = now.current
    if (!was) return false
    const to = next(was)
    if (to === was) return false
    // 与 canvas-store 的数量上限一致。超限时不写入撤销记录，也不选中未添加的卡片。
    const limit = to.cards.length > 500 ? '500 张卡片' : to.edges.length > 2000 ? '2000 条连线' : ''
    if (limit) {
      warn('一张画布最多容纳 ' + limit + '。请减少数量后重试。')
      return false
    }
    now.current = to
    setPast((p) => remember(p, was, merge))
    setDoc(to)
    return true
  }, [])
  const travel = (back: boolean) => {
    const r = doc && step(past, doc, back)
    if (!r) return
    const gone = new Set(doc.cards.filter((c) => !r.doc.cards.some((x) => x.id === c.id)).map((c) => c.id))
    if (busyIn(runs, gone).length) return warn('这一步会移走正在生成的卡片，请先停止生成，或等它结束。')
    setPast(r.past)
    setDoc(r.doc)
    select(new Set([...sel].filter((x) => r.doc.cards.some((c) => c.id === x))))
  }
  const write = useCallback((card: string, text: string) => edit((d) => change(d, card, { text }), 'text ' + card), [edit])
  const remove = (ids: Set<string>) => {
    if (!ids.size) return
    if (busyIn(runs, ids).length) return setRemoving(ids)
    edit((d) => without(d, ids))
    select(NONE)
  }
  // 删掉的卡片用原编号放回来，之前的版本、花费和停止按钮就都接上了。
  const revive = (card: string) => {
    const mine = runsOf(runs, card)
    if (!mine.length || !now.current) return
    const r = rect()
    const mid = toBoard(live.current, r.width / 2, r.height / 2)
    const back = revived(mine, { x: 0, y: 0 })
    Object.assign(back, freeSpot(now.current.cards, sizes, { x: mid.x - back.w / 2, y: mid.y - HEIGHT[back.kind] / 2 }, { w: back.w, h: roomOf(back, sizes) }))
    if (edit((d) => (d.cards.some((c) => c.id === card) ? d : { ...d, cards: [...d.cards, back] }))) select(new Set([card]))
  }

  // ---------- 视图 ----------
  const paint = useCallback((v: CanvasView) => {
    if (inner.current) inner.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`
    if (board.current) {
      const g = 24 * v.z * (v.z < 0.4 ? 4 : 1)
      board.current.style.backgroundSize = `${g}px ${g}px`
      board.current.style.backgroundPosition = `${v.x}px ${v.y}px`
    }
  }, [])
  useLayoutEffect(() => paint(view), [view, paint, !doc])
  useLayoutEffect(() => {
    if (!lost || !act.current) return
    act.current = null
    setShift(null)
    setSizing(null)
    setLine(null)
    setBox(null)
    paint(view)
  }, [lost, paint, view])
  const settle = useRef(0)
  // 视图不进撤销记录，但会随画布保存。
  const look = useCallback(
    (v: CanvasView, wait = 160) => {
      // 平移预览只更新样式，确认后的视图才参与后续保存。
      live.current = v
      paint(v)
      // 缩放后立即关窗也要保留当前视图，不必等渲染节流结束。
      if (now.current) save.change({ ...now.current, view: v })
      clearTimeout(settle.current)
      settle.current = window.setTimeout(() => {
        setView(v)
      }, wait)
    },
    [paint, save],
  )
  const rect = () => board.current!.getBoundingClientRect()
  const panView = (a: Extract<Act, { type: 'pan' }>, e: Pointer) => {
    const dx = e.clientX - a.px, dy = e.clientY - a.py
    if (!a.moved && Math.hypot(dx, dy) <= 3) return null
    return { ...a.view, x: a.view.x + dx, y: a.view.y + dy }
  }
  const at = (e: { clientX: number; clientY: number }) => {
    const r = rect()
    return toBoard(live.current, e.clientX - r.left, e.clientY - r.top)
  }
  const zoom = (f: number) => {
    const r = rect()
    look(zoomAt(live.current, r.width / 2, r.height / 2, live.current.z * f), 0)
  }
  const all = () => {
    const r = rect()
    look(fit(boxOf(sel.size > 1 ? doc!.cards.filter((c) => sel.has(c.id)) : doc!.cards, sizes), r.width, r.height), 0)
  }
  // 触控板双指移动、捏合缩放；鼠标滚轮移动，按住 Command 缩放。
  useEffect(() => {
    const el = board.current
    if (!el) return
    const on = (e: WheelEvent) => {
      e.preventDefault()
      const v = live.current
      const r = el.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) look(zoomAt(v, e.clientX - r.left, e.clientY - r.top, v.z * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.01)))
      else look({ ...v, x: v.x - (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey && !e.deltaX ? 0 : e.deltaY) })
    }
    el.addEventListener('wheel', on, { passive: false })
    return () => el.removeEventListener('wheel', on)
  }, [look, !doc])
  // 卡片的实际高度，连线要用。
  const measure = useMemo(
    () =>
      new ResizeObserver((list) =>
        setSizes((was) => {
          const next = new Map(was)
          for (const e of list) next.set((e.target as HTMLElement).dataset.card!, Math.round(e.borderBoxSize[0].blockSize))
          return next
        }),
      ),
    [],
  )
  const ids = doc?.cards.map((c) => c.id).join()
  useEffect(() => {
    for (const el of inner.current?.querySelectorAll('[data-card]') ?? []) measure.observe(el)
    return () => measure.disconnect()
  }, [ids, measure])

  // ---------- 鼠标 ----------
  const down = (e: Pointer) => {
    if (e.button || !doc) return
    const t = e.target as HTMLElement
    if (t.closest('.cv-float')) return
    const card = t.closest<HTMLElement>('[data-card]')?.dataset.card
    const start = (a: Act) => {
      act.current = a
      board.current!.setPointerCapture(e.pointerId)
      e.preventDefault()
      ;(document.activeElement as HTMLElement | null)?.blur?.()
      board.current!.focus({ preventScroll: true })
    }
    if (edge) select(NONE)
    if (!card) {
      const hit = t.closest<SVGElement>('[data-edge]')?.dataset.edge
      if (hit) return select(hit)
      if (e.shiftKey) return start({ type: 'pick', ...at(e), had: sel })
      return start({ type: 'pan', px: e.clientX, py: e.clientY, view: live.current, moved: false })
    }
    if (t.closest('[data-out]')) {
      start({ type: 'link', from: card })
      return setLine({ from: card, ...at(e), over: '' })
    }
    if (t.closest('[data-size]')) return start({ type: 'size', px: e.clientX, id: card, w: doc.cards.find((c) => c.id === card)!.w })
    const add = e.shiftKey || e.metaKey || (windows && e.ctrlKey)
    const next = add ? new Set(sel.has(card) ? [...sel].filter((x) => x !== card) : [...sel, card]) : sel.has(card) ? sel : new Set([card])
    select(next)
    if (!add && !side && window.innerWidth > 940) setSide(true)
    if (lost || t.closest('textarea, video, button')) return
    start({ type: 'move', px: e.clientX, py: e.clientY, ids: next, moved: false, only: add ? '' : card })
  }
  const targetCard = (e: Pointer) => document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-card]')?.dataset.card ?? ''
  const pickBox = (a: Extract<Act, { type: 'pick' }>, e: Pointer) => {
    const p = at(e)
    const b = { x: Math.min(p.x, a.x), y: Math.min(p.y, a.y), w: Math.abs(p.x - a.x), h: Math.abs(p.y - a.y) }
    const inside = doc!.cards.filter((c) => overlap(b, { x: c.x, y: c.y, w: c.w, h: sizes.get(c.id) ?? HEIGHT[c.kind] }))
    select(new Set([...a.had, ...inside.map((c) => c.id)]))
    return b
  }
  const move = (e: Pointer) => {
    const a = act.current
    if (!a) return
    const z = live.current.z
    if (a.type === 'pan') {
      const preview = panView(a, e)
      if (!preview) return
      a.moved = true
      paint(preview)
    } else if (a.type === 'move') {
      const next = cardShift(a, e, z)
      if (!next) return
      a.moved = true
      setShift(next)
    } else if (a.type === 'size') setSizing({ id: a.id, w: cardWidth(a, e, z) })
    else if (a.type === 'link') {
      const over = targetCard(e)
      setLine({ from: a.from, ...at(e), over: over === a.from ? '' : over })
    } else setBox(pickBox(a, e))
  }
  const up = (e: Pointer, dropped = true) => {
    const a = act.current
    act.current = null
    if (!a) return
    if (a.type === 'pan') {
      if (!dropped) return paint(live.current)
      const end = panView(a, e)
      if (end) look(end, 0)
      else select(NONE)
    } else if (a.type === 'move') {
      if (dropped) {
        const end = cardShift(a, e, live.current.z)
        if (end && (end.dx || end.dy)) edit((d) => ({ ...d, cards: d.cards.map((c) => (end.ids.has(c.id) ? { ...c, x: c.x + end.dx, y: c.y + end.dy } : c)) }))
        else if (!end && a.only) select(new Set([a.only]))
      }
      setShift(null)
    } else if (a.type === 'size') {
      if (dropped) {
        const w = cardWidth(a, e, live.current.z)
        if (w !== a.w) edit((d) => change(d, a.id, { w }))
      }
      setSizing(null)
    } else if (a.type === 'link') {
      // 快速松手时 React 可能还没有绘制最后一帧，以松手落点为准。
      const target = dropped ? targetCard(e) : ''
      if (target && target !== a.from) {
        const no = whyNot(doc!, a.from, target)
        if (no) warn(no)
        else {
          warn('')
          const linked = edit((d) => link(d, a.from, target, knownModel(d.cards.find((c) => c.id === target))))
          if (linked) select(new Set([target]))
        }
      }
      setLine(null)
    } else {
      // 松手和最后一帧预览的范围可能不同。取消时只恢复起始选区。
      if (dropped) pickBox(a, e)
      else select(a.had)
      setBox(null)
    }
  }

  // ---------- 放卡片 ----------
  // 新放的文字卡片直接能打字。
  const writing = useRef('')
  useEffect(() => {
    if (!writing.current) return
    inner.current?.querySelector<HTMLTextAreaElement>(`[data-card="${writing.current}"] textarea`)?.focus({ preventScroll: true })
    writing.current = ''
  }, [ids])
  const place = useCallback(
    (kind: CardKind, more: Partial<CanvasCard> = {}, spot?: { x: number; y: number }) => {
      const d = now.current
      if (!d) return ''
      const id = crypto.randomUUID()
      const from = isGen({ kind }) ? d.cards.filter((c) => sel.has(c.id) && c.kind !== 'gen-video') : []
      const r = rect()
      const mid = toBoard(live.current, r.width / 2, r.height / 2)
      // 选着一张生成卡片时加文字或图片，多半是给它用的：放在左边并连上。
      const only = sel.size === 1 ? d.cards.find((c) => sel.has(c.id)) : undefined
      const into = !isGen({ kind }) && !spot && only && isGen(only) ? only : undefined
      const size = { w: WIDTH[kind], h: HEIGHT[kind] }
      const want = spot ?? (into ? { x: into.x - size.w - 80, y: into.y } : from.length ? { x: Math.max(...from.map((c) => c.x + c.w)) + 80, y: Math.min(...from.map((c) => c.y)) } : { x: mid.x - size.w / 2, y: mid.y - size.h / 2 })
      const like = [...d.cards].reverse().find((c) => c.kind === kind && c.model) ?? lastUsed.get(kind)
      const base = generationDefaults(kind, profiles, like)
      const card: CanvasCard = { id, kind, x: 0, y: 0, w: size.w, ...JSON.parse(JSON.stringify(base)), ...more }
      Object.assign(card, freeSpot(d.cards, sizes, want, { w: card.w, h: roomOf(card, sizes) }))
      const added = edit((d) => {
        const next = { ...d, cards: [...d.cards, card] }
        return into ? link(next, id, into.id, currentModel.current(into)) : from.reduce((x, c) => link(x, c.id, id, currentModel.current(card)), next)
      })
      if (!added) return ''
      select(new Set([id]))
      if (kind === 'text' && !more.text) writing.current = id
      return id
    },
    [edit, profiles, sel, sizes, currentModel],
  )
  const pickPictures = async () => {
    const r = await askCanvas('pick', { canvas: id })
    if (!board.current || r.canceled) return
    reportImport(r.error ?? r.bad?.join('；') ?? '')
    for (const p of r.pictures ?? []) {
      if (!place('image', { media: p.media, name: p.name })) break
    }
  }
  // 逐张读取，后面的成功不会抹掉同批失败的原因。离开画布后不再处理迟到的结果。
  const takeFiles = useCallback(
    async (files: File[], spot?: { x: number; y: number }) => {
      if (!board.current) return
      reportImport('')
      const failed: string[] = []
      for (const f of files) {
        if (!f.type.startsWith('image/')) failed.push('只能放 PNG、JPEG 和 WebP 图片')
        else if (f.size > 25 * 1024 * 1024) failed.push('图片超过 25 MB')
        else {
          const data = await readPicture(f)
          if (!board.current) return
          if (!data) {
            failed.push('无法读取图片')
            continue
          }
          const r = await askCanvas('paste', { canvas: id, data })
          if (!board.current) return
          if (r.lost) return reportImport(r.error ?? '调度失联，已停止导入')
          const picture = r.pictures?.[0]
          if (!picture) failed.push(r.error ?? '没有导入图片')
          else if (!place('image', { media: picture.media, name: f.name }, spot)) break
        }
      }
      if (failed.length) reportImport(failed.length + ' 个文件未导入。' + [...new Set(failed)].join('；'))
    },
    [id, place],
  )

  // ---------- 键盘 ----------
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    if (!doc || e.isComposing || document.querySelector('dialog[open]')) return
    const cmd = e.metaKey || e.ctrlKey
    if (typing(e.target)) {
      if (e.key === 'Escape') (e.target as HTMLElement).blur()
      return
    }
    if (lost && (cmd ? ['d', 'z'].includes(e.key.toLowerCase()) : ['Backspace', 'Delete'].includes(e.key) || e.key.startsWith('Arrow'))) return e.preventDefault()
    const run = (f: () => void) => (e.preventDefault(), f())
    // 拖动尚未结束时，删除或撤销可能移除正在使用的卡片（例如连线起点）。
    if (act.current && (cmd ? e.key.toLowerCase() === 'z' : e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault()
      return
    }
    if (cmd && e.key.toLowerCase() === 'z') return run(() => travel(!e.shiftKey))
    if (cmd && e.key === 'a') return run(() => select(new Set(doc.cards.map((c) => c.id))))
    if (cmd && e.key === 'd' && sel.size)
      return run(() => {
        const r = duplicate(doc, sel, () => crypto.randomUUID())
        // 复制可能一次翻倍。只在这里按 UTF-8 预估大小，避免每次输入都序列化整张画布。
        const bytes = new TextEncoder().encode(JSON.stringify({ ...r.doc, view: live.current })).byteLength
        if (bytes > 4 * 1024 * 1024) {
          warn('复制后画布内容将超过 4 MiB。请减少选中的卡片后重试。')
          return
        }
        if (edit(() => r.doc)) select(r.ids)
      })
    if (cmd && (e.key === '=' || e.key === '+')) return run(() => zoom(1.25))
    if (cmd && e.key === '-') return run(() => zoom(0.8))
    if (cmd && e.key === '0') return run(all)
    if (cmd) return
    if (e.key === 'Escape') return run(() => (act.current ? up(e as never, false) : select(NONE)))
    if (e.key === 'Delete' || e.key === 'Backspace')
      return run(() => {
        if (!edge) return remove(sel)
        edit((d) => ({ ...d, edges: d.edges.filter((x) => x.from + ' ' + x.to !== edge) }))
        select(NONE)
      })
    const way = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
    if (way && sel.size)
      return run(() => {
        const n = e.shiftKey ? 40 : GRID
        edit((d) => ({ ...d, cards: d.cards.map((c) => (sel.has(c.id) ? { ...c, x: c.x + way[0] * n, y: c.y + way[1] * n } : c)) }), 'nudge ' + [...sel].join())
      })
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => keys.current(e)
    const paste = (e: ClipboardEvent) => {
      // 弹窗中粘贴的密钥或地址不能变成文字卡片。
      if (document.querySelector('dialog[open]')) return
      const files = [...(e.clipboardData?.files ?? [])]
      if (files.some((f) => f.type.startsWith('image/'))) return e.preventDefault(), void takeFiles(files)
      const text = e.clipboardData?.getData('text/plain').trim()
      if (!text || typing(e.target)) return
      e.preventDefault()
      if (text.length > 20000) return reportImport('一张卡片最多写 20000 字。请分段粘贴。')
      reportImport('')
      place('text', { text })
    }
    window.addEventListener('keydown', key)
    if (!lost) window.addEventListener('paste', paste)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('paste', paste)
    }
  }, [takeFiles, place, lost])

  const grouped = useMemo(() => {
    const m = new Map<string, CanvasRun[]>()
    for (const r of runs) m.set(r.card, [...(m.get(r.card) ?? []), r])
    return m
  }, [runs])

  const depths = useMemo(() => depthsOf(doc?.edges ?? []), [doc?.edges])
  const fromId = line?.from
  const targets = useMemo(() => doc && fromId ? linkTargets(doc, fromId) : null, [doc?.cards, doc?.edges, fromId])
  const left = useMemo(() => doc ? notMade(doc, runs, depths) : [], [doc?.cards, runs, depths])
  if (!doc)
    return (
      <main>
        <header>
          {menu}
          <button className="quiet" onClick={back}>
            <ChevronLeft />
            全部画布
          </button>
        </header>
        {(notice || error) && (
          <div role="alert">
            <AlertTriangle />
            {notice || error}
          </div>
        )}
      </main>
    )

  // ---------- 画出来 ----------
  const pos = (c: CanvasCard) => {
    const s = shift?.ids.has(c.id) ? shift : null
    return { x: c.x + (s?.dx ?? 0), y: c.y + (s?.dy ?? 0), w: sizing?.id === c.id ? sizing.w : c.w, h: sizes.get(c.id) ?? HEIGHT[c.kind] }
  }
  const r = board.current?.getBoundingClientRect()
  const seen = r ? { ...toBoard(view, -400, -400), w: (r.width + 800) / view.z, h: (r.height + 800) / view.z } : null
  const by = new Map(doc.cards.map((c) => [c.id, c]))
  const chosen = doc.cards.filter((c) => sel.has(c.id))
  const wires = doc.edges.map((e) => {
    const [a, b] = [pos(by.get(e.from)!), pos(by.get(e.to)!)]
    return { key: e.from + ' ' + e.to, d: wire({ x: a.x + a.w, y: a.y + a.h / 2 }, { x: b.x, y: b.y + b.h / 2 }), on: sel.has(e.from) || sel.has(e.to) }
  })
  const start = line && pos(by.get(line.from)!)
  const spent = spentText(runs)
  if (lost) notice = '调度失联 · 画布只读。请先复制需要的文字，再退出并重开核实。'
  return (
    <>
      <main onPaste={pasteLimit.onPaste} onInput={pasteLimit.clear}>
        <header>
          {menu}
          <button className="quiet" aria-label="全部画布" title="全部画布" disabled={lost} onClick={async () => { if (await flush()) back() }}>
            <ChevronLeft />
          </button>
          <input type="text" className="cv-title" aria-label="画布名称" readOnly={lost} value={doc.title} maxLength={80} onChange={(e) => edit((d) => ({ ...d, title: e.target.value }), 'title')} />
          <span className={'small ' + (saved === 'bad' ? 'conflict' : '')} role="status">
            {doc.cards.length} 张卡片 · {saved === 'yes' ? '已保存' : lost ? '保存待核实' : saved === 'no' ? '正在保存' : '没有保存'}
          </span>
          <span className="end" />
          {spent && <span className="small cv-spent">这张画布{spent}</span>}
          <button className="quiet cv-service" title="配置模型服务、Base URL 和 API Key" aria-label="模型服务" disabled={blocked} onClick={configure}>
            <KeyRound /><span>模型服务</span>
          </button>
          <button className="quiet" aria-label="撤销" title={windows ? '撤销（Ctrl+Z）' : '撤销（⌘Z）'} disabled={lost || !past.undo.length} onClick={() => travel(true)}>
            <Undo2 />
          </button>
          <button className="quiet" aria-label="重做" title={windows ? '重做（Shift+Ctrl+Z）' : '重做（⇧⌘Z）'} disabled={lost || !past.redo.length} onClick={() => travel(false)}>
            <Redo2 />
          </button>
          {left.length > 0 && (
            <button disabled={blocked} title={`运行没生成的 ${left.length} 张`} onClick={() => setBatch(true)}>
              <Play />
              运行没生成的 {left.length} 张
            </button>
          )}
          <button className={'quiet cv-open' + (side ? ' shown' : '')} aria-label="展开右栏" title="展开右栏" onClick={() => setSide(true)}>
            <PanelRight />
          </button>
        </header>
        {pasteLimit.notice && <div role="alert">{pasteLimit.notice}<button className="end" onClick={pasteLimit.clear}>关闭</button></div>}
        {(notice || error || importError) && (
          <div role="alert">
            <AlertTriangle />
            {notice || error || importError}
            {!notice && (
              <button className="end" onClick={() => (error ? warn('') : reportImport(''), saved === 'bad' && void flush())}>
                {saved === 'bad' ? '再存一次' : '关闭'}
              </button>
            )}
          </div>
        )}
        <div
          ref={board}
          className={'board' + (line ? ' linking' : '')}
          tabIndex={0}
          role="application"
          aria-label={(lost ? '只读画布。' : '画布。方向键移动选中的卡片，删除键删除，') + (windows ? 'Ctrl' : 'Command') + ' 加 0 看全部'}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={(e) => up(e, false)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={lost ? (e) => e.preventDefault() : (e) => {
            e.preventDefault()
            if (e.dataTransfer.files.length) void takeFiles([...e.dataTransfer.files], at(e))
          }}
        >
          <div className="board-in" ref={inner}>
            <svg className="cv-wires" aria-hidden="true">
              {wires.map((w) => (
                <g key={w.key} data-edge={w.key} className={edge === w.key ? 'on' : w.on ? 'near' : ''}>
                  <path className="hit" d={w.d} />
                  <path d={w.d} />
                </g>
              ))}
              {line && start && <path className="draft" d={wire({ x: start.x + start.w, y: start.y + start.h / 2 }, line)} />}
            </svg>
            {doc.cards.map((c) => {
              const p = pos(c)
              return (
                <Card
                  key={c.id}
                  canvas={id}
                  card={c}
                  runs={grouped.get(c.id) ?? NO_RUNS}
                  x={p.x}
                  y={p.y}
                  w={p.w}
                  on={sel.has(c.id)}
                  show={!seen || overlap(seen, p)}
                  aim={line && line.from !== c.id && isGen(c) ? (!targets?.has(c.id) ? 'no' : line.over === c.id ? 'ok' : '') : ''}
                  modelName={knownModel(c)?.name ?? c.model?.split('/').at(-1) ?? ''}
                  write={write}
                />
              )
            })}
            {box && <div className="cv-box" style={{ transform: `translate(${box.x}px, ${box.y}px)`, width: box.w, height: box.h }} />}
          </div>
          {!doc.cards.length && (
            <div className="cv-hint">
              <h2>从下面放一张卡片</h2>
              <p>写一张文字，连到“生成图片”。也可以把图片直接拖进来，或者粘贴。</p>
              <button
                className="cv-float"
                disabled={blocked}
                onClick={() => {
                  const r = rect()
                  const mid = toBoard(live.current, r.width / 2, r.height / 2)
                  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()]
                  const base = generationDefaults('gen-image', profiles, lastUsed.get('gen-image'))
                  edit((d) => link({ ...d, cards: [{ id: a, kind: 'text', x: mid.x - 290, y: mid.y - 140, w: WIDTH.text, text: '一只折纸质感的乌鸦，水墨晕染，留白多，宣纸纹理，一点朱红' }, { id: b, kind: 'gen-image', x: mid.x + 20, y: mid.y - 160, w: WIDTH['gen-image'], ...base }] }, a, b))
                  select(new Set([b]))
                }}
              >
                放一组示例
              </button>
            </div>
          )}
          <div className="cv-float cv-zoom" role="group" aria-label="缩放">
            <button aria-label="缩小" title={windows ? '缩小（Ctrl+-）' : '缩小（⌘-）'} onClick={() => zoom(0.8)}>
              <Minus />
            </button>
            <button title="回到原大小" onClick={() => zoom(1 / live.current.z)}>
              {Math.round(view.z * 100)}%
            </button>
            <button aria-label="放大" title={windows ? '放大（Ctrl++）' : '放大（⌘+）'} onClick={() => zoom(1.25)}>
              <Plus />
            </button>
            <button title={windows ? '看全部（Ctrl+0）' : '看全部（⌘0）'} onClick={all}>
              <Frame />
              看全部
            </button>
          </div>
          <div className="cv-float cv-dock" role="toolbar" aria-label="放卡片">
            <button disabled={blocked} onClick={() => place('text')}>
              <Type />
              文字
            </button>
            <button disabled={blocked} onClick={() => void pickPictures()}>
              <ImageUp />
              导入图片
            </button>
            <button disabled={blocked} onClick={() => place('gen-image')}>
              <ImagePlus />
              生成图片
            </button>
            <button disabled={blocked} onClick={() => place('gen-video')}>
              <Film />
              生成视频
            </button>
          </div>
        </div>
      </main>
      {side && (
        <Boundary><ModelCatalog value={catalog}>
          <Panel
            key={chosen.length === 1 ? chosen[0].id : 'all'}
            id={id}
            doc={doc}
            runs={runs}
            chosen={chosen}
            profiles={profiles}
            blocked={blocked}
            edit={edit}
            flush={flush}
            remove={() => remove(sel)}
            revive={revive}
            leave={back}
            configure={configure}
            close={() => setSide(false)}
            used={(c) => lastUsed.set(c.kind, { profile: c.profile, model: c.model, params: c.params })}
          />
        </ModelCatalog></Boundary>
      )}
      {removing && <RemoveBusy id={id} runs={busyIn(runs, removing)} blocked={blocked} close={() => setRemoving(undefined)} done={() => {
        setRemoving(undefined)
        edit((d) => without(d, removing))
        select(NONE)
      }} />}
      {batch && <Batch id={id} doc={doc} runs={runs} cards={left} flush={flush} notice={notice} close={() => setBatch(false)} />}
    </>
  )
}
