// 画布的请求：每个请求等自己的回复；生成的进展由后台主动推来，另外订阅。
import type { CanvasReply, CanvasRun } from './model'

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
