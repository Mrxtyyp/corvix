import { createContext, useContext } from 'react'

// 只在主进程确认调度失联后切换。数据库写入故障期间，仍可停止已有生成。
export const CanvasOffline = createContext(false)
export function useCanvasOffline() {
  return useContext(CanvasOffline)
}
