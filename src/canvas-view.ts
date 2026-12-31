// 画布的纯逻辑：坐标换算、连线规则、摆放、撤销、文字写法。不碰界面，也不发请求。
import type { CanvasCard, CanvasDoc, CanvasEdge, CanvasModel, CanvasRun, CanvasView, CardKind, Estimate, LinkRole, Profile } from './model'
import { dollars } from './usage'

export type Size = { w: number; h: number }
export const NAMES: Record<CardKind, string> = { text: '文字', image: '图片', 'gen-image': '生成图片', 'gen-video': '生成视频' }
export const WIDTH: Record<CardKind, number> = { text: 220, image: 240, 'gen-image': 260, 'gen-video': 300 }
// 还没量出实际高度时先用这个
export const HEIGHT: Record<CardKind, number> = { text: 110, image: 200, 'gen-image': 210, 'gen-video': 230 }
export const isGen = (c: { kind: CardKind }) => c.kind === 'gen-image' || c.kind === 'gen-video'
export const isPicture = (c: { kind: CardKind }) => c.kind === 'image' || c.kind === 'gen-image'
export const busy = (r?: CanvasRun) => r?.status === 'queued' || r?.status === 'working'

// 只给新卡片或主动选择的服务套用默认值。已有卡片不随设置变化自动换服务。
export function generationDefaults(kind: CardKind, profiles: Profile[], previous?: Pick<CanvasCard, 'profile' | 'model' | 'params'>) {
  if (!isGen({ kind })) return {}
  const field = kind === 'gen-image' ? 'imageModel' : 'videoModel'
  const service = profiles.find((p) => p.keySet && p[field])
  if (service) return { profile: service.id, model: service[field] }
  if (previous?.profile && profiles.some((p) => p.id === previous.profile && p.keySet)) {
    return { profile: previous.profile, model: previous.model, params: previous.params }
  }
  return { profile: profiles.find((p) => p.keySet)?.id }
}

// ---------- 视图 ----------
export const ZOOM = { min: 0.1, max: 3 }
export const toBoard = (v: CanvasView, px: number, py: number) => ({ x: (px - v.x) / v.z, y: (py - v.y) / v.z })
// 以鼠标所在的点为中心缩放，那一点下面的内容不动。
export function zoomAt(v: CanvasView, px: number, py: number, z: number): CanvasView {
  const next = Math.min(ZOOM.max, Math.max(ZOOM.min, z))
  const p = toBoard(v, px, py)
  return { x: px - p.x * next, y: py - p.y * next, z: next }
}
export type Box = { x: number; y: number; w: number; h: number }
// 卡片要占多高。还没出图的生成卡片按画幅先留好位置，出图后变高也不会压住下面的。
export function roomOf(c: CanvasCard, sizes: Map<string, number>): number {
  const now = sizes.get(c.id) ?? HEIGHT[c.kind]
  if (!isGen(c)) return now
  const [w, h] = (c.params?.aspect ?? '').split(':').map(Number)
  return Math.max(now, Math.round((c.w * (w > 0 && h > 0 ? h / w : 9 / 16)) + 60))
}
export function boxOf(cards: CanvasCard[], sizes: Map<string, number>): Box | null {
  if (!cards.length) return null
  const x = Math.min(...cards.map((c) => c.x))
  const y = Math.min(...cards.map((c) => c.y))
  return { x, y, w: Math.max(...cards.map((c) => c.x + c.w)) - x, h: Math.max(...cards.map((c) => c.y + (sizes.get(c.id) ?? HEIGHT[c.kind]))) - y }
}
// 把给定范围放进窗口。最多放到原大小，卡片少时不会放得很大。
export function fit(box: Box | null, vw: number, vh: number, pad = 60): CanvasView {
  if (!box || vw <= 0 || vh <= 0) return { x: vw / 2, y: vh / 2, z: 1 }
  const z = Math.max(ZOOM.min, Math.min(1, (vw - pad * 2) / Math.max(1, box.w), (vh - pad * 2) / Math.max(1, box.h)))
  return { x: (vw - box.w * z) / 2 - box.x * z, y: (vh - box.h * z) / 2 - box.y * z, z }
}
export const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
// 离想放的位置最近、又不压住别的卡片的地方：往下找，放不下再往右一列。
export function freeSpot(cards: CanvasCard[], sizes: Map<string, number>, want: { x: number; y: number }, size: Size): { x: number; y: number } {
  const taken = cards.map((c) => ({ x: c.x - 16, y: c.y - 16, w: c.w + 32, h: roomOf(c, sizes) + 32 }))
  for (let col = 0; col < 40; col++) {
    let y = want.y
    const x = want.x + col * (size.w + 40)
    for (let n = 0; n < 40; n++) {
      const hit = taken.find((t) => overlap(t, { x, y, ...size }))
      if (!hit) return { x: Math.round(x), y: Math.round(y) }
      y = hit.y + hit.h
    }
  }
  return { x: Math.round(want.x), y: Math.round(want.y) }
}

// ---------- 连线 ----------
// 拖线时起点固定。沿反向连线一次找齐所有上游，连回其中任意一张都会绕圈。
// 已有直连也要排除，间接下游仍可连接。这里只生成预览，松手时另用 whyNot 校验。
export function linkTargets(doc: Pick<CanvasDoc, 'cards' | 'edges'>, from: string): Set<string> {
  const targets = new Set<string>()
  const source = doc.cards.find((c) => c.id === from)
  if (!source || source.kind === 'gen-video') return targets
  const parents = new Map<string, string[]>()
  const linked = new Set<string>()
  for (const { from: start, to } of doc.edges) {
    if (start === from) linked.add(to)
    if (!parents.has(to)) parents.set(to, [])
    parents.get(to)!.push(start)
  }
  const upstream = new Set([from])
  for (const id of upstream) {
    for (const parent of parents.get(id) ?? []) upstream.add(parent)
  }
  for (const c of doc.cards) {
    if (isGen(c) && !upstream.has(c.id) && !linked.has(c.id)) targets.add(c.id)
  }
  return targets
}

// 不能连时返回原因，能连返回空。规则和 runtime/canvas-store.cjs 一致。
export function whyNot(doc: Pick<CanvasDoc, 'cards' | 'edges'>, from: string, to: string): string {
  const [a, b] = [doc.cards.find((c) => c.id === from), doc.cards.find((c) => c.id === to)]
  if (!a || !b || a === b) return '要连到另一张卡片'
  if (!isGen(b)) return '只能连到“生成图片”或“生成视频”'
  if (a.kind === 'gen-video') return '视频还不能当素材'
  if (doc.edges.some((e) => e.from === from && e.to === to)) return '已经连过了'
  const next = new Map<string, string[]>()
  for (const e of doc.edges) next.set(e.from, [...(next.get(e.from) ?? []), e.to])
  const seen = new Set<string>()
  const reach = (id: string): boolean => id === from || (!seen.has(id) && (seen.add(id), (next.get(id) ?? []).some(reach)))
  return reach(to) ? '这样会绕成一圈' : ''
}
// 图片连到视频时先当首帧，有首帧了当尾帧；已经在用参考图，或模型只收参考图，就跟着当参考图。
export function roleFor(doc: Pick<CanvasDoc, 'cards' | 'edges'>, from: string, to: string, model?: CanvasModel): LinkRole | undefined {
  const [a, b] = [doc.cards.find((c) => c.id === from), doc.cards.find((c) => c.id === to)]
  if (!a || b?.kind !== 'gen-video' || !isPicture(a)) return undefined
  const used = doc.edges.filter((e) => e.to === to && e.role).map((e) => e.role)
  if (used.includes('ref') || (model && !model.frames?.length && model.refs.max)) return 'ref'
  return !used.includes('first') ? 'first' : !used.includes('last') ? 'last' : 'first'
}
export const link = (doc: CanvasDoc, from: string, to: string, model?: CanvasModel): CanvasDoc => {
  if (whyNot(doc, from, to)) return doc
  const role = roleFor(doc, from, to, model)
  return { ...doc, edges: [...doc.edges, { from, to, ...(role ? { role } : {}) }] }
}
export const without = (doc: CanvasDoc, ids: Set<string>): CanvasDoc => ({ ...doc, cards: doc.cards.filter((c) => !ids.has(c.id)), edges: doc.edges.filter((e) => !ids.has(e.from) && !ids.has(e.to)) })
export const change = (doc: CanvasDoc, id: string, more: Partial<CanvasCard>): CanvasDoc => ({ ...doc, cards: doc.cards.map((c) => (c.id === id ? { ...c, ...more } : c)) })
// 复制几张卡片：彼此之间的连线一起复制，连到外面的素材也保留；选过的版本属于原卡片，不带。
export function duplicate(doc: CanvasDoc, ids: Set<string>, make: () => string): { doc: CanvasDoc; ids: Set<string> } {
  const to = new Map([...ids].map((id) => [id, make()]))
  const cards = doc.cards.filter((c) => ids.has(c.id)).map(({ pick: _, ...c }) => ({ ...c, id: to.get(c.id)!, x: c.x + 30, y: c.y + 30 }))
  const edges = doc.edges.filter((e) => ids.has(e.to)).map((e) => ({ ...e, from: to.get(e.from) ?? e.from, to: to.get(e.to)! }))
  return { doc: { ...doc, cards: [...doc.cards, ...cards], edges: [...doc.edges, ...edges] }, ids: new Set(to.values()) }
}
export const sourcesOf = (doc: Pick<CanvasDoc, 'cards' | 'edges'>, id: string): { card: CanvasCard; edge: CanvasEdge }[] =>
  doc.edges.flatMap((edge) => {
    const card = edge.to === id ? doc.cards.find((c) => c.id === edge.from) : undefined
    return card ? [{ card, edge }] : []
  })
// 从右边的点连到左边的点，画一条平滑的线。
export const wire = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  const d = Math.max(40, Math.min(160, Math.abs(b.x - a.x) / 2))
  return `M${a.x} ${a.y}C${a.x + d} ${a.y} ${b.x - d} ${b.y} ${b.x} ${b.y}`
}

// ---------- 撤销 ----------
// 只记卡片和连线，移动视图不算一步。连着打字、拖同一个滑块合成一步：merge 相同就不另记。
export type Past = { undo: Pick<CanvasDoc, 'cards' | 'edges' | 'title'>[]; redo: Pick<CanvasDoc, 'cards' | 'edges' | 'title'>[]; merge: string }
export const fresh = (): Past => ({ undo: [], redo: [], merge: '' })
const snap = ({ cards, edges, title }: CanvasDoc) => ({ cards, edges, title })
export const remember = (past: Past, before: CanvasDoc, merge = ''): Past => (merge && merge === past.merge ? { ...past, redo: [] } : { undo: [...past.undo, snap(before)].slice(-100), redo: [], merge })
export function step(past: Past, doc: CanvasDoc, back: boolean): { past: Past; doc: CanvasDoc } | null {
  const from = back ? past.undo : past.redo
  const to = from.at(-1)
  if (!to) return null
  const rest = from.slice(0, -1)
  return { doc: { ...doc, ...to }, past: back ? { undo: rest, redo: [...past.redo, snap(doc)], merge: '' } : { undo: [...past.undo, snap(doc)], redo: rest, merge: '' } }
}

// ---------- 生成记录 ----------
export const runsOf = (runs: CanvasRun[], id: string) => runs.filter((r) => r.card === id)
export const filesOf = (runs: CanvasRun[], id: string) => runsOf(runs, id).flatMap((r) => (r.status === 'done' ? (r.files ?? []) : []))
// 现在用的是哪一版。和 runtime/canvas-runs.cjs 的取法一致。
export function shownFile(card: CanvasCard, runs: CanvasRun[]) {
  const files = filesOf(runs, card.id)
  const at = files.map((f) => f.media).lastIndexOf(card.pick ?? '')
  const i = at >= 0 ? at : files.length - 1
  return { file: files[i], index: i, total: files.length }
}
// 还没有任何成果、也没在生成的卡片，按从上游到下游的顺序。
export function depthsOf(edges: CanvasEdge[]): Map<string, number> {
  // 同一张参考图可以被多层复用。只沿每条边计算一次，避免按所有路径反复递归。
  const sources = new Map<string, string[]>()
  for (const { from, to } of edges) {
    if (!sources.has(to)) sources.set(to, [])
    sources.get(to)!.push(from)
  }
  const depths = new Map<string, number>()
  function depth(id: string): number {
    const known = depths.get(id)
    if (known !== undefined) return known
    depths.set(id, 0)
    let n = 0
    for (const from of sources.get(id) ?? []) n = Math.max(n, 1 + depth(from))
    depths.set(id, n)
    return n
  }
  for (const id of sources.keys()) depth(id)
  return depths
}
export function notMade(doc: CanvasDoc, runs: CanvasRun[], depths = depthsOf(doc.edges)): CanvasCard[] {
  const skip = new Set(runs.filter((r) => busy(r) || (r.status === 'done' && r.files?.length)).map((r) => r.card))
  return doc.cards.filter((c) => isGen(c) && !skip.has(c.id)).sort((a, b) => (depths.get(a.id) ?? 0) - (depths.get(b.id) ?? 0) || a.y - b.y)
}
// 删掉的卡片里，还有哪些生成没结束：不先停下，请求照常发出、照常计费，却没有地方能停、能看。
export const busyIn = (runs: CanvasRun[], ids: Set<string>) => runs.filter((r) => ids.has(r.card) && busy(r))
// 卡片已经不在画布上的生成记录，按卡片归在一起，最近的在前。
export function orphans(doc: CanvasDoc, runs: CanvasRun[]): CanvasRun[][] {
  const here = new Set(doc.cards.map((c) => c.id))
  const groups = new Map<string, CanvasRun[]>()
  for (const r of runs) if (!here.has(r.card)) groups.set(r.card, [...(groups.get(r.card) ?? []), r])
  return [...groups.values()].sort((a, b) => b.at(-1)!.at - a.at(-1)!.at)
}
// 用原来的编号把卡片放回来，版本、花费和停止按钮就都接上了。
export function revived(mine: CanvasRun[], place: { x: number; y: number }): CanvasCard {
  const last = mine.at(-1)!
  const kind = last.kind === 'image' ? 'gen-image' as const : 'gen-video' as const
  return { id: last.card, kind, ...place, w: WIDTH[kind], text: last.prompt, profile: last.profile, model: last.model, params: last.params }
}

// 这些变了就要重新核对价格和内容；位置、宽度、视图不影响。
export function quoteKey(doc: CanvasDoc, runs: CanvasRun[], id: string): string {
  const c = doc.cards.find((x) => x.id === id)
  return c ? JSON.stringify([c.text, c.profile, c.model, c.params, sourcesOf(doc, id).map(({ card, edge }) => [card.id, edge.role, card.kind === 'text' ? card.text : (card.media ?? shownFile(card, runs).file?.media)])]) : ''
}

// ---------- 文字 ----------
export function costText(e: Estimate | undefined): string {
  if (!e) return '金额未知'
  const [a, b] = [dollars(e.min), dollars(e.max)]
  return '约 ' + (a === b ? a : a + ' 到 ' + b)
}
// 几张合计。有算不准的就写明，不把它当零。
export function totalText(list: (Estimate | undefined)[]): string {
  const known = list.filter((e): e is NonNullable<Estimate> => !!e)
  const lost = list.length - known.length
  const sum = known.reduce((t, e) => ({ min: t.min + e.min, max: t.max + e.max }), { min: 0, max: 0 })
  return !known.length ? '金额未知' : costText(sum) + (lost ? `，另有 ${lost} 张算不准` : '')
}
export function spentText(runs: CanvasRun[]): string {
  const sum = runs.reduce((n, r) => n + (r.cost ?? 0), 0)
  // 与画布列表一致，已发出但尚未报费的记录都单列。只有明细能证明服务确实报了零。
  const lost = runs.filter(r => r.sent && r.cost == null).length
  if (!sum && lost) return '有 ' + lost + ' 次未知'
  if (!sum && !runs.some(r => r.cost === 0 && r.sent !== false)) return ''
  return '已花 ' + dollars(sum) + (lost ? '，另有 ' + lost + ' 次未知' : '')
}
const NOW: Record<string, string> = { submitting: '正在提交', pending: '服务排队中', in_progress: '生成中', working: '生成中', downloading: '正在下载', completed: '正在下载', checking: '正在核对上次的结果', saving: '正在保存' }
export const nowText = (r: CanvasRun) => (r.status === 'queued' ? '排队中' : r.status === 'working' ? (NOW[r.now ?? ''] ?? '生成中') : r.status === 'done' ? '已完成' : r.status === 'stopped' ? '已停止' : '没有成功')
export const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
}
export const long = (s: number) => (s < 60 ? s + ' 秒' : Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒')
export const bytes = (n: number) => (n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1024 / 1024).toFixed(1) + ' MB')
export const paramText = (p: CanvasParams | undefined) => [p?.resolution, p?.aspect, p?.quality && '画质 ' + p.quality, p?.duration && p.duration + ' 秒', p?.audio && '带声音', p?.n && p.n > 1 && p.n + ' 张'].filter(Boolean).join(' · ')
type CanvasParams = CanvasRun['params']
export const srcOf = (canvas: string, media: string) => `corvix-media://${canvas}/${media}`
