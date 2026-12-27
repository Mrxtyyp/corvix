// 画布和右栏只共享这张画布已读取的公开模型目录。每个服务最多保留一个地址。
import { createContext } from 'react'
import type { CanvasModel, Profile } from './model'

export type Catalog = { url: string; models: CanvasModel[] }
export const ModelCatalog = createContext<{
  lists: Map<string, Catalog>
  save: (id: string, value: Catalog) => void
}>({ lists: new Map(), save: () => {} })

export function modelsFor(lists: Map<string, Catalog>, profile?: Profile) {
  if (!profile?.keySet) return
  const entry = lists.get(profile.id)
  return entry?.url === profile.baseUrl ? entry.models : undefined
}
