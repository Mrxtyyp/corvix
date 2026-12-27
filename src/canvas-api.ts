// 画布的请求：每个请求等自己的回复；生成的进展由后台主动推来，另外订阅。
import type { CanvasQuote, CanvasReply, CanvasRun } from './model'
import { nowText } from './canvas-view'
import { dollars } from './usage'

const waiting = new Map<string, (r: CanvasReply) => void>()
const watching = new Set<(canvas: string, run: CanvasRun) => void>()
let bound = false
// 只有主进程的失联通知会让当前窗口永久离线。单条回执超时仍可按原编号核对。
let disconnected = false
function bind() {
  if (bound) return
  bound = true
  window.workbench.subscribe(({ canvas, lost }) => {
    if (lost) {
      disconnected = true
      for (const [id, done] of waiting) done({ id, kind: '', lost: true, error: '调度失联，请退出并重开核实' })
      waiting.clear()
    }
    if (disconnected) return
    if (canvas?.event === 'run' && canvas.canvas && canvas.run) for (const f of watching) f(canvas.canvas, canvas.run)
    else if (canvas) {
      waiting.get(canvas.id)?.(canvas)
      waiting.delete(canvas.id)
    }
  })
}
// 投递前只记点击编号，收到回执才删除。即使没有失联通知、窗口先关闭，也能按原编号查回。
const pendingKey = (canvas: string) => 'canvas.pending.' + canvas
function track(canvas: string, intent: string, add: boolean) {
  try {
    const key = pendingKey(canvas)
    const ids = new Set(localStorage.getItem(key)?.split(',') ?? [])
    if (add) ids.add(intent)
    else ids.delete(intent)
    if (ids.size) localStorage.setItem(key, [...ids].join(','))
    else localStorage.removeItem(key)
    return true
  } catch {
    // 写入失败不能派发。清理失败则保留编号，下次打开时仍可核对。
    return false
  }
}
export function lookupIntent(intent: string, runs: CanvasRun[]) {
  const r = runs.find((x) => x.intent === intent)
  const label = '上次未收到回执的请求 ' + intent.slice(0, 8)
  if (!r) return label + ' 未找到记录，可能已扣费，请先核对服务账单。'
  const cost = r.cost != null ? '服务报费 ' + dollars(r.cost) : r.sent === false ? '没有发送' : '费用未确认'
  return label + ' · ' + nowText(r) + ' · ' + cost
}
export function reconcile(canvas: string, runs: CanvasRun[]) {
  try {
    const key = pendingKey(canvas)
    const ids = localStorage.getItem(key)?.split(',') ?? []
    const messages = ids.map((id) => lookupIntent(id, runs))
    for (const id of ids) {
      if (runs.some((r) => r.intent === id && !['queued', 'working'].includes(r.status))) track(canvas, id, false)
    }
    return messages.join(' ')
  } catch {
    // 存储不可用时仍可在卡片的历史记录里按编号人工核对。
    return ''
  }
}
export function askCanvas(kind: string, extra: { canvas?: string; [key: string]: unknown } = {}): Promise<CanvasReply> {
  bind()
  return new Promise((done) => {
    const id = crypto.randomUUID()
    // 尚未投递，不记录点击编号，也不能把这次拒绝当成提交结果未知。
    if (disconnected) return done({ id, kind, error: '调度失联，没有发送，请退出并重开核实' })
    const canvas = kind === 'run' && extra.canvas
    if (canvas && !track(canvas, id, true)) {
      return done({ id, kind, error: '无法在本机记录请求编号，没有发送。请检查本机存储。' })
    }
    // 只限本机调度器回执，不限制生成时长。超时停止后续派发，迟到的回复不能续发。
    const timer = kind === 'run' || kind === 'grant' ? setTimeout(() => {
      waiting.get(id)?.({ id, kind, lost: true, error: '未收到调度回执' })
      waiting.delete(id)
    }, 5000) : undefined
    waiting.set(id, (reply) => {
      clearTimeout(timer)
      if (canvas) {
        if (reply.lost) return done({ ...reply, kind, error: '未收到调度回执，请重开画布核对请求 ' + id.slice(0, 8) + '，可能已扣费。' })
        track(canvas, id, false)
      }
      done(reply)
    })
    window.workbench.command({ ...extra, type: 'canvas', protocol: 1, id, kind })
  })
}
export function watchRuns(f: (canvas: string, run: CanvasRun) => void): () => void {
  bind()
  watching.add(f)
  return () => void watching.delete(f)
}

// ---------- 发出 ----------
// 两个函数都不碰界面，ask 由调用方给，方便测试“等待期间情况变了”。
type Ask = (kind: string, extra: { canvas: string; card: string; hash?: string; bind?: string }) => Promise<CanvasReply>
// 生成一张。每次等待之后都再确认一遍看到的还是这一份；返回空表示已经受理。
export async function sendOne(canvas: string, quote: CanvasQuote, ask: Ask, flush: () => Promise<boolean>, same: () => boolean): Promise<string> {
  const stale = '内容刚刚变了，没有发送，请看过再生成'
  if (!quote.hash) return quote.problem ?? '还没有核对好'
  if (!(await flush())) return '画布还没有保存，没有发送'
  if (!same()) return stale
  if (!quote.granted) {
    const r = await ask('grant', { canvas, card: quote.card, bind: quote.bind })
    if (r.error) return r.error
    if (!same()) return stale
  }
  return (await ask('run', { canvas, card: quote.card, hash: quote.hash })).error ?? ''
}
// 按顺序生成多张。halted 一变成真就不再往下发，包括正在等同意回复的那一张。
export async function sendAll(canvas: string, list: CanvasQuote[], ask: Ask, halted: () => boolean, started: (n: number) => void): Promise<{ errors: string[]; unknown?: string }> {
  const errors: string[] = []
  const agreed = new Set<string>()
  let n = 0
  for (const q of list) {
    if (halted()) break
    if (!q.granted && !agreed.has(q.bind!)) {
      const r = await ask('grant', { canvas, card: q.card, bind: q.bind })
      if (halted()) break
      if (r.lost) return { errors: [...errors, r.error ?? '调度失联'] }
      if (r.error) {
        errors.push(r.error)
        continue
      }
      agreed.add(q.bind!)
    }
    const r = await ask('run', { canvas, card: q.card, hash: q.hash })
    if (r.lost) return { errors: [...errors, r.error ?? '调度失联'], unknown: r.id }
    if (r.error) errors.push(r.error)
    else if (r.run?.sent === false) errors.push(r.run.error ?? '没有发送')
    else started(++n)
  }
  return { errors }
}
export function batchSummary(sent: number, unknown?: string) {
  if (unknown) return (sent ? '已受理 ' + sent + ' 张。' : '') + '还有 1 张提交结果未知，可能已扣费。已停止后续提交，请先核对再决定是否重试。'
  return sent ? '已受理 ' + sent + ' 张，其余没有发送。可在卡片上查看进度或停止。' : '一张都没有发送，没有扣费'
}
