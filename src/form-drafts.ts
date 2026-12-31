import { useEffect, useRef, useState } from 'react'

// 表单草稿只留在当前窗口：离开页面、返回或取消后再打开，接着填。保存成功或用户清空才丢掉，关掉应用就没有了。
const drafts = new Map<string, unknown>()

// value 是现在填的内容，initial 是没动过时的样子；没改过就不留草稿。
export function useFormDraft<T>(key: string, value: T, initial: T) {
  const now = JSON.stringify(value)
  const first = useRef(JSON.stringify(initial))
  useEffect(() => {
    if (now === first.current) drafts.delete(key)
    else drafts.set(key, JSON.parse(now))
  }, [key, now])
}
// 打开表单时取一次。restored 用来提示用户这是上次没填完的。
export function useSavedDraft<T>(key: string) {
  const [saved, set] = useState(() => drafts.get(key) as T | undefined)
  return { saved, forget: () => { drafts.delete(key); set(undefined) } }
}
export const dropDraft = (key: string) => void drafts.delete(key)

// 点了保存就离开页面，也要在确认成功后清掉草稿，免得下次又恢复出来重复创建。没有回执就留着。
export function dropOnReceipt(key: string, id: string) {
  const stop = window.workbench.subscribe((m) => {
    if (m.id !== id && !m.lost) return
    clearTimeout(expiry)
    stop()
    if (m.id === id && !m.lost && !m.error && m.data && !m.data.outage) drafts.delete(key)
  })
  const expiry = setTimeout(stop, 60_000)
}
