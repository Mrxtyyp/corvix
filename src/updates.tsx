import { windows } from './platform'
import { useEffect, useState } from 'react'
import { Download, RefreshCw, RotateCw } from 'lucide-react'
import logo from '../docs/assets/corvix-logo-origami-light.svg'
import './updates.css'

declare const __CORVIX_VERSION__: string

type Phase = 'idle' | 'checking' | 'current' | 'empty' | 'available' | 'downloading' | 'verifying' | 'ready' | 'installing' | 'error'
export type Update = {
  phase: Phase; channel: 'stable' | 'beta'; auto: boolean; version: string; build: string
  percent?: number; message?: string; installProblem?: string; canInstall: boolean
  release?: { version: string; build: string; size: number; releaseNotes: string[] }
}

export function useUpdates(open: () => void) {
  const [state, set] = useState<Update>()
  useEffect(() => window.workbench.onUpdate?.(next => {
    if ('open' in next) return open()
    set(next)
  }), [])
  return state
}

const status: Record<Phase, string> = {
  idle: '手动检查或开启定期检查', checking: '正在检查更新…', current: '已是最新版本',
  empty: '当前通道还没有可用版本', available: '发现新版本', downloading: '正在下载',
  verifying: '正在验证安装包和开发者签名…', ready: '已验证，可安装', installing: '正在确认更新…', error: '检查未完成',
}

export function About({ state }: { state?: Update }) {
  const [error, setError] = useState('')
  if (windows) return <section className="update-panel" aria-label="版本与更新">
    <header><img src={logo} alt="" /><div><h3>Corvix</h3>
      <p>{__CORVIX_VERSION__}{state?.build && ' · 构建 ' + state.build} · Windows x64 · 开发预览</p></div></header>
    <p>升级前请保存工作并退出 Corvix，再双击新版 MSI。卸载会保留本机项目、画布和设置。</p>
  </section>
  const request = async (op: string, value?: string | boolean) => {
    setError('')
    try {
      const result = await window.workbench.update?.(op, value)
      if (!result) setError('请稍后重试。')
      else if (result.message && (op === 'auto' || op === 'channel')) setError(result.message)
    } catch { setError('与应用的连接中断，请重新打开设置。') }
  }
  const phase = state?.phase ?? 'idle'
  const release = state?.release
  const busy = ['checking', 'downloading', 'verifying'].includes(phase)
  const locked = !state || phase === 'installing'
  const problem = error || state?.message || state?.installProblem
  return <section className="update-panel" aria-label="版本与更新">
    <header>
      <img src={logo} alt="" />
      <div><h3>Corvix</h3><p>{state?.version ?? __CORVIX_VERSION__} · {state?.build && state.build !== '0.0.0' ? '构建 ' + state.build : state?.installProblem ? '构建号未知' : '源码版'} · Apple 芯片</p></div>
    </header>
    <div className="update-row">
      <div role="status"><b>{state ? status[phase] : '未连接更新服务'}{release && ' · ' + release.version}</b>
        {release && <p>构建 {release.build} · {(release.size / 1048576).toFixed(1)} MB{phase === 'downloading' && ' · ' + (state?.percent ?? 0) + '%'}</p>}
      </div>
      <div className="update-actions">
        {busy && <button onClick={() => void request('cancel')}>取消</button>}
        {phase === 'available' && state?.canInstall && <button className="primary" onClick={() => void request('download')}><Download />下载更新</button>}
        {phase === 'ready' && <><button onClick={() => void request('cancel')}>放弃更新</button>
          <button className="primary" onClick={() => void request('install')}><RotateCw />更新并重启</button></>}
        {(!release || (phase === 'available' && !state?.canInstall)) && !busy &&
          <button className="primary" disabled={locked} onClick={() => void request('check')}><RefreshCw />{phase === 'error' ? '重新检查' : '检查更新'}</button>}
      </div>
    </div>
    {phase === 'downloading' && <progress max="100" value={state?.percent ?? 0} aria-label="更新下载进度" />}
    {problem && <p className="conflict" role="alert">{problem}</p>}
    {release && <div className="update-notes"><h4>更新内容</h4>
      <ul>{release.releaseNotes.map((note,i) => <li key={i}>{note}</li>)}</ul>
      {!state?.canInstall ? (!state?.installProblem && <p>源码版可检查版本，安装更新请使用公证版。</p>) :
        <p>{phase === 'ready' ? '请先保存草稿。可以先关闭此窗口，稍后再安装。' : '可以关闭窗口继续工作，下载完成后由你确认安装。'}</p>}
    </div>}
    <label className="update-row"><span>更新通道</span>
      <select aria-label="更新通道" value={state?.channel ?? 'stable'} disabled={locked} onChange={e => void request('channel',e.target.value)}>
        <option value="stable">稳定版</option><option value="beta">内测版</option>
      </select>
    </label>
    <label className="update-row"><span>定期检查更新<small>启动时及每 24 小时检查一次。不会自动下载或安装。</small></span>
      <input type="checkbox" role="switch" aria-label="定期检查更新" checked={state?.auto ?? false} disabled={locked}
        onChange={e => void request('auto',e.target.checked)} />
    </label>
    {state?.channel === 'beta' && <p className="update-hint">内测版可能不稳定。切回稳定版后不会降级。</p>}
  </section>
}
