import { createContext } from 'react'
import { modelsOf, type Profile } from './model'

// 同一扇设置窗口共享连接状态。服务编辑器还要核对保存前的版本和服务列表。
export const SettingsStatus = createContext({ readOnly: false, serial: 0, profiles: [] as Profile[], uncertain: () => {} })

type Draft = { id?: string; name: string; baseUrl: string; models: string[]; imageModel: string; videoModel: string }

// 新增时不能把已有的同名服务当作保存结果。编辑时核对原编号、配置和绑定状态，不读取密钥。
export function matchesSavedProfile(p: Profile, before: Profile[], draft: Draft) {
  if (!p.id || !p.keySet || (draft.id ? p.id !== draft.id : before.some(old => old.id === p.id))) return false
  const models = modelsOf(p)
  return p.name === draft.name && p.baseUrl === draft.baseUrl && (p.imageModel || '') === draft.imageModel &&
    (p.videoModel || '') === draft.videoModel && models.length === draft.models.length &&
    models.every((m, i) => m.model === draft.models[i])
}
