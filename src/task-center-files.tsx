import { useRef } from 'react'

export function ReviewFiles({ files, tracked, selected, change }: {
  files: { file: string; layer: string }[]; tracked: number; selected: number[]; change: (indices: number[]) => void
}) {
  const details = useRef<HTMLDetailsElement>(null)
  const added = files.length - tracked
  const all = selected.filter((i) => i >= tracked).length === added
  function toggleNew() {
    // 只改变新增文件，不恢复用户已取消的其他差异。选中后展开，便于预览前逐项核对。
    const keep = selected.filter((i) => i < tracked)
    change(all ? keep : [...keep, ...files.slice(tracked).map((_, i) => i + tracked)])
    if (details.current) details.current.open = true
  }
  return <div className="tc-review-files">
    <details className="tc-files" ref={details}>
      <summary>随消息附上 {selected.length} / {files.length} 份差异{added > 0 && ' · 新文件需勾选'}</summary>
      <small>同项目岗位仍可读取工作树。凭据类文件和超限内容会从正文省略，请核对预览。</small>
      {files.map((f, i) => <label key={i}><input type="checkbox" checked={selected.includes(i)} onChange={(e) =>
        change(e.target.checked ? [...selected, i] : selected.filter((n) => n !== i))} />
        {f.file} · {f.layer}</label>)}
    </details>
    {added > 1 && <button className="quiet" onClick={toggleNew}>{all ? '取消全选新增文件' : '全选新增文件'}（{added}）</button>}
  </div>
}
