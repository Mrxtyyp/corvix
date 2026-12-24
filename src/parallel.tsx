import { useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowLeft, ArrowUpRight, FileCode2, FolderGit2, GitBranch, GitCompare, LockKeyhole, RefreshCw } from 'lucide-react'
import type { Command, Data, Task } from './model'

type Kind = 'unmerged' | 'conflict' | 'unknown' | 'same' | 'clean'
type Pair = { a: string; b: string; file: string; other: string; kind: Kind; reason: string }
type Tree = {
  id: string; group?: string; name?: string; commit?: string; sourceHead?: string; baseline?: string; branch?: string; occupancy: string
  invalid?: boolean; dirty?: number; ignored?: number; unmerged?: number; reasons: string[]
  changes: { file: string; stages: string[] }[]
}
export type ParallelReport = {
  at: number; trees: Tree[]; pairs: Pair[]; stale?: boolean; partial?: boolean; incomplete?: boolean
} | { loading: true } | { error: string }
const rank = { unmerged: 0, conflict: 1, unknown: 2, same: 3, clean: 4 }
const labels = { unmerged: 'Git 未解决', conflict: '试算冲突', unknown: '待核实', same: '内容相同', clean: '仅路径重叠' }
const tabs = ['重叠与冲突', '任务变更', '回收预览'] as const
type Tab = typeof tabs[number]
type Props = { report: ParallelReport; data: Data; send: Command; menu: ReactNode; off: boolean; open: (id: string) => void }

function Branch({ tree }: { tree: Tree }) {
  return tree.invalid ? <small>工作树身份或 Git 状态待核实</small> :
    <small className="pc-branch"><GitBranch />{tree.branch} · 基线 {tree.baseline?.slice(0, 8)} → HEAD {tree.commit?.slice(0, 8)}</small>
}

function Overlap({ pair, trees, tasks, choose }: { pair: Pair; trees: Tree[]; tasks: Map<string, Task>; choose: (id: string) => void }) {
  return <article className={'pc-pair ' + pair.kind}>
    <div className="pc-line"><code>{pair.file}</code><span className="pc-flag">{labels[pair.kind]}</span></div>
    {pair.other !== pair.file && <code>{pair.other}</code>}
    <p>{pair.reason}</p>
    <div className="pc-sides">{[pair.a, pair.b].map((id, i) => {
      const tree = trees.find((x) => x.id === id)!
      const change = tree.changes.find((x) => x.file === (i ? pair.other : pair.file))
      return <button key={id} className="quiet" onClick={() => choose(id)}>
        <span><b>{tasks.get(id)?.title ?? tree.branch}</b><small>{change?.stages.join(' · ')} · 基线 {tree.baseline?.slice(0, 8)}</small></span><ArrowUpRight />
      </button>
    })}</div>
  </article>
}

function Worktree({ task, tree, preview, off, visit, stale }: {
  task?: Task; tree: Tree; preview: boolean; off: boolean; visit: () => void; stale: boolean
}) {
  const hold = !!tree.reasons.length || stale
  return <article className="pc-tree">
    <div className="pc-line"><b>{task?.title ?? '任务已变更'}</b>
      {preview ? <span className={hold ? 'pc-hold' : 'pc-check'}>{hold ? '暂不可回收' : '可进入人工复查'}</span>
        : <button type="button" className="quiet" disabled={!task || off} onClick={visit}>查看任务<ArrowUpRight /></button>}
    </div>
    <Branch tree={tree} />
    {preview ? <>
      <small>来源 HEAD · {tree.sourceHead?.slice(0, 8) ?? '未知'} · {tree.occupancy}</small>
      <ul>{tree.reasons.map((why) => <li key={why}>{why}</li>)}
        {stale && <li>请刷新后核对</li>}
        {!hold && <li>仍请人工核对备份、本机进程和未推送的提交。</li>}
      </ul>
    </> : <>
      {tree.invalid ? <p>{tree.reasons[0]}</p> : <details open={tree.changes.length <= 12}>
        <summary>{tree.changes.length} 个变更路径 · {tree.dirty} 个未提交项 · {tree.ignored} 个忽略项 · {tree.occupancy}</summary>
        {tree.changes.map((change, i) => <div className="pc-file" key={i}>
          <FileCode2 /><code>{change.file}</code><small>{change.stages.join(' · ')}</small>
        </div>)}
      </details>}
    </>}
  </article>
}

export function ParallelPage({ report, data, menu, send, off, open }: Props) {
  const [repo, setRepo] = useState('')
  const [focused, focus] = useState('')
  const [tab, setTab] = useState<Tab>('重叠与冲突')
  const loading = 'loading' in report
  const current = 'trees' in report ? report : undefined
  const groups = new Map<string, Tree[]>()
  const tasks = new Map(data.tasks.map((task) => [task.id, task]))
  for (const tree of current?.trees ?? []) {
    const key = tree.group ?? 'invalid'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(tree)
  }
  const pairs = [...(current?.pairs ?? [])].sort((a, b) => rank[a.kind] - rank[b.kind])
  const chosen = groups.has(repo) ? repo : pairs.length ? current?.trees.find((t) => t.id === pairs[0].a)?.group : groups.keys().next().value
  const trees = groups.get(chosen ?? '') ?? []
  const visible = trees.filter((x) => !focused || !trees.some((y) => y.id === focused) || x.id === focused)
  const overlaps = pairs.filter((pair) => visible.some((x) => x.id === pair.a || x.id === pair.b))
  // 索引冲突属于单个工作树。即使没有第二个任务改这个路径，也要报警。
  const unresolved = visible.flatMap((tree) => tree.changes
    .filter((change) => change.stages.includes('未解决') &&
      !overlaps.some((p) => (p.a === tree.id && p.file === change.file) || (p.b === tree.id && p.other === change.file)))
    .map((change) => ({ id: tree.id, file: change.file })))
  const stale = !!current?.stale || off
  const close = () => send('parallel', { action: 'close' })
  const refresh = () => send('parallel', { action: 'scan' })
  return <main className="ac pc">
    <header>{menu}
      <button className="quiet" aria-label="返回任务中心" onClick={close}><ArrowLeft /></button>
      <h1>同仓并行</h1><small className="pc-read"><LockKeyhole />只读核对</small>
      {current && <small className="end">{new Date(current.at).toLocaleTimeString()} 的快照</small>}
      <button className={current ? '' : 'end'} onClick={refresh} disabled={loading || off}><RefreshCw />刷新核对</button>
    </header>
    {loading ? <div className="ac-blank" role="status">正在核对本机工作树与文件交集…</div>
      : 'error' in report ? <div role="alert">{report.error}</div>
      : !trees.length ? <div className="ac-blank"><FolderGit2 /><h2>还没有可核对的工作树</h2>
        <p>请先在已提交的 Git 仓库中创建任务。普通文件夹和只读复验子任务不单独列出。</p></div>
      : <>
        {(stale || current?.incomplete) && <div role="alert"><AlertTriangle />
          {stale ? '任务状态已变化或连接中断，请重新核对。' : '核对不完整，部分目录、分支或变更需人工确认。'}
          {current?.partial && '交集超出本次检查范围。'}
        </div>}
        <div className="ac-body pc-body">
          <div className="ac-list pc-list">
            <h3>本机仓库</h3>
            {[...groups].map(([id, list]) => <button key={id} aria-pressed={chosen === id}
              onClick={() => { setRepo(id); focus('') }}>
              <FolderGit2 /><span><b>{list[0].name ?? '未核实工作树'}</b>
                <small>{list.length} 个工作树{id !== 'invalid' && ' · ' + id.slice(0, 8)}</small></span>
            </button>)}
            <h3>按任务查看</h3>
            <button aria-pressed={visible.length === trees.length} onClick={() => focus('')}>全部任务 · {trees.length}</button>
            {trees.map((x) => <button key={x.id} aria-pressed={focused === x.id} onClick={() => focus(focused === x.id ? '' : x.id)}>
              <span><b>{tasks.get(x.id)?.title}</b><small>{x.branch ?? '待核实'} · {x.invalid ? '未知' : x.changes.length + ' 个路径'}</small></span>
            </button>)}
          </div>
          <div className="ac-scroll pc-detail">
            <nav>{tabs.map((key) => <button key={key} aria-pressed={tab === key} onClick={() => {
              setTab(key)
              if (key === '回收预览' && tab !== key && !off) refresh()
            }}>{key}{key === '重叠与冲突' && <small>{overlaps.length + unresolved.length}</small>}</button>)}</nav>
            {tab === '重叠与冲突' ? <>
              <h2><GitCompare />{stale || current?.incomplete ? '核对不完整 · 已发现 ' : ''}{overlaps.filter((p) => rank[p.kind] < 2).length + unresolved.length} 项冲突预警</h2>
              <p>按相对路径比较本机任务。试算使用同基线的工作区最终文本，不预测整个分支的合并结果。</p>
              {unresolved.map(({ id, file }, i) => <article key={i} className="pc-pair unmerged">
                <div className="pc-line"><code>{file}</code><span className="pc-flag">Git 未解决</span></div>
                <p>{tasks.get(id)?.title} · 该工作树的索引存在未合并项。</p>
              </article>)}
              {!unresolved.length && !overlaps.length && <div className="pc-empty">{current?.incomplete || stale ? '尚不能确认是否存在其他重叠。' :
                trees.length === 1 ? '本仓库只有一项任务。' : '本次未发现路径重叠。'}</div>}
              {overlaps.map((pair, i) => <Overlap key={i} pair={pair} trees={trees} tasks={tasks} choose={(id) => { focus(id); setTab('任务变更') }} />)}
            </> : <>
              <h2>{tab === '任务变更' ? '工作树与变更来源' : '工作树回收预览'}</h2>
              <p>{tab === '任务变更' ? '包含已提交、暂存、未暂存和未跟踪的路径。改名按旧、新路径分别核对。'
                : '这里仅列出检查依据，不会删除目录或分支。外部改动后请刷新，回收前仍需人工确认。'}</p>
              {visible.map((tree) => <Worktree key={tree.id} tree={tree} task={tasks.get(tree.id)}
                off={off} preview={tab === '回收预览'} stale={stale} visit={() => { close(); open(tree.id) }} />)}
            </>}
          </div>
        </div>
      </>}
  </main>
}
