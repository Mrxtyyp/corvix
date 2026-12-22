// 画布的请求：每个请求等自己的回复；生成的进展由后台主动推来，另外订阅。
import type { CanvasQuote, CanvasReply, CanvasRun } from './model'

const waiting = new Map<string, (r: CanvasReply) => void>()
const watching = new Set<(canvas: string, run: CanvasRun) => void>()
let bound = false
function bind() {
  if (bound) return
  bound = true
  window.workbench.subscribe(({ canvas, lost }) => {
    if (lost) {
      for (const [id, done] of waiting) done({ id, kind: '', error: '调度失联，请退出并重开核实' })
      waiting.clear()
    }
    if (canvas?.event === 'run' && canvas.canvas && canvas.run) for (const f of watching) f(canvas.canvas, canvas.run)
    else if (canvas) {
      waiting.get(canvas.id)?.(canvas)
      waiting.delete(canvas.id)
    }
  })
}
export function askCanvas(kind: string, extra: object = {}): Promise<CanvasReply> {
  bind()
  return new Promise((done) => {
    const id = crypto.randomUUID()
    waiting.set(id, done)
    window.workbench.command({ type: 'canvas', protocol: 1, id, kind, ...extra })
  })
}
export function watchRuns(f: (canvas: string, run: CanvasRun) => void): () => void {
  bind()
  watching.add(f)
  return () => void watching.delete(f)
}

// ---------- 发出 ----------
// 两个函数都不碰界面，ask 由调用方给，方便测试“等待期间情况变了”。
type Ask = (kind: string, extra: object) => Promise<CanvasReply>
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
export async function sendAll(canvas: string, list: CanvasQuote[], ask: Ask, halted: () => boolean, started: (n: number) => void): Promise<string[]> {
  const lost: string[] = []
  const agreed = new Set<string>()
  let n = 0
  for (const q of list) {
    if (halted()) break
    if (!q.granted && !agreed.has(q.bind!)) {
      const r = await ask('grant', { canvas, card: q.card, bind: q.bind })
      if (halted()) break
      if (r.error) {
        lost.push(r.error)
        continue
      }
      agreed.add(q.bind!)
    }
    const r = await ask('run', { canvas, card: q.card, hash: q.hash })
    if (r.error) lost.push(r.error)
    else started(++n)
  }
  return lost
}
