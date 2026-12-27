// 画布上的一张卡片。只管显示和把操作报上去；拖动、连线由画布统一处理。
import { memo, useEffect, useState } from 'react'
import { AlertTriangle, Film, ImagePlus } from 'lucide-react'
import { busy, clock, nowText, paramText, shownFile, srcOf } from './canvas-view'
import { dollars } from './usage'
import { useCanvasOffline } from './canvas-offline'
import type { CanvasCard, CanvasRun } from './model'

export function Elapsed({ since }: { since?: number }) {
  const [now, tick] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  return since ? <>{clock(now - since)}</> : null
}
const VIDEO = ['mp4', 'webm']
export function Media({ canvas, file, show, alt }: { canvas: string; file: { media: string; type?: string; w?: number; h?: number }; show: boolean; alt: string }) {
  const [lost, miss] = useState(false)
  const type = file.type ?? file.media.split('.')[1]
  const ratio = file.w && file.h ? file.w + ' / ' + file.h : VIDEO.includes(type) ? '16 / 9' : undefined
  if (lost) return <p className="cv-lost">这个文件不在了</p>
  // 离屏幕很远的先不加载，只留同样大小的空位。
  if (!show) return <div className="cv-media" style={{ aspectRatio: ratio ?? '4 / 3' }} />
  return VIDEO.includes(type) ? (
    <video className="cv-media" style={{ aspectRatio: ratio }} src={srcOf(canvas, file.media)} controls preload="metadata" aria-label={alt} onError={() => miss(true)} />
  ) : (
    <img className="cv-media" style={{ aspectRatio: ratio }} src={srcOf(canvas, file.media)} alt={alt} draggable={false} decoding="async" onError={() => miss(true)} />
  )
}

type Props = {
  canvas: string
  card: CanvasCard
  runs: CanvasRun[]
  x: number
  y: number
  w: number
  on: boolean
  show: boolean
  // 正在拉线时：ok 能连到这里，no 不能
  aim: '' | 'ok' | 'no'
  modelName: string
  write: (id: string, text: string) => void
}
export const Card = memo(function Card({ canvas, card, runs, x, y, w, on, show, aim, modelName, write }: Props) {
  const readOnly = useCanvasOffline()
  const made = shownFile(card, runs)
  const last = runs.at(-1)
  const pending = busy(last)
  const doing = pending && !readOnly ? last : undefined
  const bad = !pending && last && last.status !== 'done' ? last : undefined
  const title = card.kind === 'text' ? '文字' : card.kind === 'image' ? card.name || '图片' : card.kind === 'gen-image' ? '生成图片' : '生成视频'
  const gen = card.kind === 'gen-image' || card.kind === 'gen-video'
  const cost = made.file && runs.find((r) => r.files?.includes(made.file!))?.cost
  return (
    <article className={['cv-card', card.kind, on && 'on', aim && 'aim-' + aim].filter(Boolean).join(' ')} data-card={card.id} aria-label={title} style={{ width: w, transform: `translate(${x}px, ${y}px)` }}>
      <header>
        <b>{title}</b>
        {pending && readOnly ? <span className="mark">待核实</span> : doing ? (
          <span className="mark run">
            {nowText(doing)} <Elapsed since={doing.began} />
          </span>
        ) : bad ? (
          <span className="mark red" title={bad.error}>
            {nowText(bad)}
          </span>
        ) : (
          made.total > 0 && (
            <span className="mark">
              {made.index + 1} / {made.total}
            </span>
          )
        )}
      </header>
      {card.kind === 'image' && <Media canvas={canvas} file={{ media: card.media! }} show={show} alt={title} />}
      {/* 文件缺失状态只属于当前版本。 */}
      {gen && made.file && <Media key={made.file.media} canvas={canvas} file={made.file} show={show} alt={title + '的结果'} />}
      {doing && <div className="cv-bar" />}
      {card.kind === 'text' || (gen && !made.file) ? (
        <textarea readOnly={readOnly} value={card.text ?? ''} maxLength={20000} aria-label={title + '内容'} placeholder={card.kind === 'text' ? '写提示词，再连到要生成的卡片上' : '写要生成什么，或者连一张文字卡片'} onChange={(e) => write(card.id, e.target.value)} />
      ) : (
        gen && card.text && <p className="cv-prompt">{card.text}</p>
      )}
      {bad?.error && !made.file && (
        <p className="cv-error">
          <AlertTriangle />
          {bad.error}
        </p>
      )}
      {gen && (
        <footer>
          {card.kind === 'gen-image' ? <ImagePlus /> : <Film />}
          <span>{[modelName || '还没选模型', paramText(card.params)].filter(Boolean).join(' · ')}</span>
          {cost != null && <span className="mark">{dollars(cost)}</span>}
        </footer>
      )}
      {gen && <i className="cv-port in" data-in aria-hidden="true" />}
      {!readOnly && card.kind !== 'gen-video' && <i className="cv-port out" data-out aria-hidden="true" title="从这里拉一条线到要生成的卡片" />}
      {!readOnly && <i className="cv-size" data-size aria-hidden="true" />}
    </article>
  )
})
