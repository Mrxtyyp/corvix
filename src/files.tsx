// 项目对话右栏的“文件”页签：看这个对话正在用的目录结构和文件内容。只读，范围和模型能读到的一致。
import { useEffect, useMemo, useRef, useState } from 'react'
import { AtSign, ChevronRight, File, FileDiff, Folder, FolderOpen, Link2, RefreshCw } from 'lucide-react'
import { Modal } from './views'
import type { FileEntry, FileReply, Model, Version } from './model'

type Mark = '新增' | '修改' | '删除'
// 当前版本里每个文件是新增、修改还是删除。后面的层说了算：暂存后又删掉的算删除。
function changes(v: Version): Map<string, Mark> {
  const out = new Map<string, Mark>()
  for (const layer of ['已提交', '已暂存', '未暂存'])
    for (const d of v.diff.filter((x) => x.layer === layer)) {
      const head = d.text.slice(0, d.text.indexOf('\n@@') < 0 ? 2000 : d.text.indexOf('\n@@'))
      if (/^deleted file mode/m.test(head)) out.set(d.file, '删除')
      else if (/^new file mode/m.test(head)) out.set(d.file, '新增')
      else if (out.get(d.file) !== '新增') out.set(d.file, '修改')
    }
  for (const u of v.untracked ?? []) out.set(u.file, '新增')
  return out
}
const join = (dir: string, name: string) => (dir ? dir + '/' + name : name)
const parent = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')

// 展开了哪些目录按对话记住，切走再回来不用重新点。
const opened = new Map<string, Set<string>>()

export function Files({ m, mention, go }: { m: Model; mention: (path: string) => void; go: (i: number) => void }) {
  const { t, v, history } = m
  const [open, setOpen] = useState(() => opened.get(t.id) ?? new Set(['']))
  const [dirs, setDirs] = useState(new Map<string, FileReply>())
  const [file, setFile] = useState<FileReply | null>(null)
  const [viewing, view] = useState<string | null>(null)
  // 只认每个路径最近一次请求的结果。
  const asked = useRef(new Map<string, string>())
  const ask = (kind: 'list' | 'read', path: string) => {
    const id = crypto.randomUUID()
    asked.current.set(kind + path, id)
    window.workbench.command({ type: 'files', protocol: 1, id, task: t.id, kind, path })
  }
  useEffect(
    () =>
      window.workbench.subscribe(({ files }) => {
        if (!files || asked.current.get(files.kind + files.path) !== files.id) return
        if (files.kind === 'read') setFile(files)
        else setDirs((d) => new Map(d).set(files.path, files))
      }),
    [],
  )
  // 刚打开、版本变了、一轮做完时，重新读已经展开的目录和正在看的文件。
  const refresh = () => {
    for (const d of open) ask('list', d)
    if (viewing) ask('read', viewing)
  }
  useEffect(refresh, [t.versions.length, t.operations.length])
  const toggle = (dir: string) => {
    // 从记下的那份算，连着点两个目录时后一次不会盖掉前一次。
    const next = new Set(opened.get(t.id) ?? open)
    if (!next.delete(dir)) {
      next.add(dir)
      ask('list', dir)
    }
    opened.set(t.id, next)
    setOpen(next)
  }
  const show = (path: string) => {
    setFile(null)
    view(path)
    ask('read', path)
  }
  const marks = useMemo(() => (history || t.repo.plain ? new Map<string, Mark>() : changes(v)), [v, history])
  const touched = useMemo(() => {
    const out = new Set<string>()
    for (const p of marks.keys()) for (let d = parent(p); d && !out.has(d); d = parent(d)) out.add(d)
    return out
  }, [marks])

  const branch = (dir: string, depth: number) => {
    const got = dirs.get(dir)
    const pad = { paddingLeft: 8 + depth * 14 }
    if (!got) return <li className="muted" style={pad}>正在读取…</li>
    if (got.error) return <li className="conflict" style={pad}>{got.error}</li>
    const list: FileEntry[] = got.entries ?? []
    // 已删除的文件目录里没有了，单独补上。
    const names = new Set(list.map((e) => e.name))
    const gone = [...marks].filter(([p, k]) => k === '删除' && parent(p) === dir && !names.has(p.slice(dir ? dir.length + 1 : 0))).map(([p]) => ({ name: p.slice(dir ? dir.length + 1 : 0), type: 'gone' as const }))
    return (
      <>
        {[...list, ...gone].map((e) => {
          const path = join(dir, e.name)
          const mark = marks.get(path)
          if (e.type === 'dir')
            return (
              <li key={path}>
                <button className="node" style={pad} aria-expanded={open.has(path)} onClick={() => toggle(path)} title={path}>
                  <ChevronRight className="arrow" />
                  {open.has(path) ? <FolderOpen /> : <Folder />}
                  <span>{e.name}</span>
                  {touched.has(path) && <i className="dot" aria-label="里面有改动" />}
                </button>
                {open.has(path) && <ul>{branch(path, depth + 1)}</ul>}
              </li>
            )
          const off = e.type === 'gone' || e.type === 'hidden'
          return (
            <li key={path}>
              <button className={'node leaf ' + e.type} style={pad} disabled={off} onClick={() => show(path)} title={e.type === 'hidden' ? '文件名里有已保存的密钥，不能打开' : path}>
                {e.type === 'link' ? <Link2 /> : <File />}
                <span>{e.name}</span>
                {mark && <b className={'mark ' + (mark === '新增' ? 'add' : mark === '删除' ? 'del' : 'mod')}>{mark}</b>}
              </button>
            </li>
          )
        })}
        {!list.length && !gone.length && <li className="muted" style={pad}>空目录</li>}
        {!!got.more && <li className="muted" style={pad}>还有 {got.more} 项没有列出</li>}
        {!!got.skipped && <li className="muted" style={pad}>{got.skipped} 项不显示</li>}
      </>
    )
  }
  const mark = viewing ? marks.get(viewing) : undefined
  return (
    <section className="explorer">
      <div className="row">
        <span className="small grow">{history ? '正在看历史版本，这里仍是当前的文件' : t.repo.plain ? '这个文件夹' : '这个对话的工作树，不是你的源目录'}</span>
        <button className="quiet" aria-label="重新读取目录" onClick={refresh}>
          <RefreshCw />
        </button>
      </div>
      <ul className="tree">{branch('', 0)}</ul>
      <p className="small">依赖、构建产物和 .env 等凭据类文件不显示，内置智能体也读不到。</p>
      {viewing && (
        <Modal title={viewing} close={() => view(null)}>
          {!file ? (
            <p className="muted">正在读取…</p>
          ) : file.error ? (
            <p className="conflict">{file.error}</p>
          ) : (
            <>
              {file.masked && <p className="conflict">里面有已保存的密钥，已显示成 ***。</p>}
              <div className="filetext" tabIndex={0} aria-label="文件内容">
                <pre aria-hidden="true">{Array.from({ length: file.content!.split('\n').length }, (_, i) => i + 1).join('\n')}</pre>
                <pre>{file.content || '空文件'}</pre>
              </div>
            </>
          )}
          <div className="actions inline">
            {mark && (
              <button
                onClick={() => {
                  view(null)
                  go(1)
                }}
              >
                <FileDiff />
                看改动
              </button>
            )}
            {!history && (
              <button
                className="primary"
                onClick={() => {
                  view(null)
                  mention(viewing)
                }}
              >
                <AtSign />
                在对话里提到它
              </button>
            )}
          </div>
        </Modal>
      )}
    </section>
  )
}
