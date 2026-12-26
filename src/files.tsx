// 项目对话右栏的“文件”页签：看这个对话正在用的目录结构和文件内容。只读，范围和模型能读到的一致。
import { useEffect, useRef, useState } from 'react'
import { AtSign, ChevronRight, File, FileDiff, Folder, FolderOpen, Link2, RefreshCw } from 'lucide-react'
import { Modal } from './views'
import type { FileMark, FileReply, Model } from './model'

const join = (dir: string, name: string) => (dir ? dir + '/' + name : name)

// 展开了哪些目录按对话记住，切走再回来不用重新点。
const opened = new Map<string, Set<string>>()

export function Files({ m, masks, mention, go }: { m: Model; masks?: number; mention: (path: string) => void; go: (i: number) => void }) {
  const { t, history, lost } = m
  const [open, setOpen] = useState(() => opened.get(t.id) ?? new Set(['']))
  const [dirs, setDirs] = useState(new Map<string, FileReply>())
  const [file, setFile] = useState<FileReply | null>(null)
  const [viewing, view] = useState<{ path: string; mark?: FileMark } | null>(null)
  // 回复只带请求编号，对应哪个路径记在这里。每个目录只认最近一次请求，预览只认当前打开的那个文件。
  const listing = useRef(new Map<string, string>())
  const reading = useRef('')
  const ask = (kind: 'list' | 'read', path: string) => {
    if (lost) return
    const id = crypto.randomUUID()
    if (kind === 'read') reading.current = id
    else {
      for (const [k, p] of listing.current) if (p === path) listing.current.delete(k)
      listing.current.set(id, path)
    }
    window.workbench.command({ type: 'files', protocol: 1, id, task: t.id, kind, path })
  }
  useEffect(
    () =>
      lost ? undefined : window.workbench.subscribe(({ files }) => {
        if (!files) return
        if (files.kind === 'read') return files.id === reading.current ? setFile(files) : undefined
        const path = listing.current.get(files.id)
        if (path === undefined) return
        listing.current.delete(files.id)
        setDirs((d) => new Map(d).set(path, files))
      }),
    [lost],
  )
  const close = () => {
    reading.current = ''
    setFile(null)
    view(null)
  }
  // 刚打开、版本变了、一轮做完时，重新读已经展开的目录和正在看的文件。
  const refresh = () => {
    for (const d of open) ask('list', d)
    if (viewing) {
      setFile(null)
      ask('read', viewing.path)
    }
  }
  useEffect(refresh, [t.versions.length, t.operations.length])
  // 新保存了密钥：手里的文件名和内容可能不该再显示，先清空再重新读。
  const known = useRef(masks)
  useEffect(() => {
    if (known.current === masks) return
    known.current = masks
    close()
    setDirs(new Map())
    for (const d of open) ask('list', d)
  }, [masks])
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
  const show = (path: string, mark?: FileMark) => {
    setFile(null)
    view({ path, mark })
    ask('read', path)
  }

  // 失联后文件查询没有回执。弹窗会挡住主界面的提示，也要能单独说明原因。
  if (lost) {
    const reason = '调度失联，无法核对当前文件。请退出并重开。'
    return (
      <section className="explorer">
        <p className="conflict">{reason}</p>
        {viewing && <Modal title={viewing.path} close={close}><p role="alert">{reason}</p></Modal>}
      </section>
    )
  }

  const branch = (dir: string, depth: number) => {
    const got = dirs.get(dir)
    const pad = { paddingLeft: 8 + depth * 14 }
    if (!got) return <li className="muted" style={pad}>正在读取…</li>
    if (got.error) return <li className="conflict" style={pad}>{got.error}</li>
    const list = got.entries ?? []
    return (
      <>
        {list.map((e, i) => {
          const path = join(dir, e.name)
          const mark = history ? undefined : e.mark
          if (history && e.type === 'gone') return null
          if (e.type === 'dir')
            return (
              <li key={path}>
                <button className="node" style={pad} aria-expanded={open.has(path)} onClick={() => toggle(path)} title={path}>
                  <ChevronRight className="arrow" />
                  {open.has(path) ? <FolderOpen /> : <Folder />}
                  <span>{e.name}</span>
                  {e.touched && !history && <i className="dot" aria-label="里面有改动" />}
                </button>
                {open.has(path) && <ul>{branch(path, depth + 1)}</ul>}
              </li>
            )
          const off = e.type === 'gone' || e.type === 'hidden'
          return (
            <li key={path + i}>
              <button className={'node leaf ' + e.type} style={pad} disabled={off} onClick={() => show(path, mark)} title={e.type === 'hidden' ? '名称里有已保存的密钥，不能打开' : path}>
                {e.type === 'link' ? <Link2 /> : <File />}
                <span>{e.name}</span>
                {mark && <b className={'mark ' + (mark === '新增' ? 'add' : mark === '删除' ? 'del' : 'mod')}>{mark}</b>}
              </button>
            </li>
          )
        })}
        {!list.length && <li className="muted" style={pad}>空目录</li>}
        {!!got.more && <li className="muted" style={pad}>还有 {got.more} 项没有列出</li>}
        {!!got.skipped && <li className="muted" style={pad}>{got.skipped} 项不显示</li>}
      </>
    )
  }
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
        <Modal title={viewing.path} close={close}>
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
              <div className="actions inline">
                {viewing.mark && (
                  <button
                    onClick={() => {
                      close()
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
                      close()
                      mention(viewing.path)
                    }}
                  >
                    <AtSign />
                    在对话里提到它
                  </button>
                )}
              </div>
            </>
          )}
        </Modal>
      )}
    </section>
  )
}
