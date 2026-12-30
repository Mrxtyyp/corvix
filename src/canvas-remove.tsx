// 删除正在生成的卡片：先停下再删。停不下来就不删，免得请求照常计费、界面上却找不到。
import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { askCanvas } from './canvas-api'
import type { CanvasRun } from './model'
import { Modal } from './views'

export function RemoveBusy({ id, runs, blocked, close, done }: { id: string; runs: CanvasRun[]; blocked: boolean; close: () => void; done: () => void }) {
  const [pending, wait] = useState(false)
  const [error, warn] = useState('')
  const waiting = runs.filter((r) => r.status === 'queued' && !r.job).length
  const stop = async () => {
    wait(true)
    warn('')
    const replies = await Promise.all(runs.map((r) => askCanvas('stop', { canvas: id, run: r.id })))
    wait(false)
    // 点下去的同时刚好结束，也可以删：结果留在画布概况的“没有卡片的生成记录”里。
    const failed = replies.find((r) => r.error && !r.error.includes('已经结束'))
    if (failed) return warn(failed.error + '。卡片没有删除。')
    done()
  }
  return (
    <Modal title="卡片正在生成" close={() => !pending && close()}>
      {runs.length ? <p>{waiting === runs.length ? '还在排队，没有发出，停止后不会扣费。' : (waiting ? waiting + ' 张还在排队，停止后不会扣费。' : '') + '已经发出的请求停止后不再等结果，服务可能已经扣费。'}</p>
        : <p>这次生成已经结束，可以删除了。</p>}
      <p className="small">删掉以后，生成记录和花费仍可在画布概况里查看，也能把卡片放回来。</p>
      {error && <p className="conflict" role="alert">{error}</p>}
      <div className="actions">
        <button disabled={pending} onClick={close}>取消</button>
        <button className="red" disabled={pending || blocked} onClick={() => void stop()}><Trash2 />{pending ? '正在停止…' : runs.length ? '停止并删除' : '删除'}</button>
      </div>
    </Modal>
  )
}
