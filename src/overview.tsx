// 右栏“概况”：计划、验收条件、改动、运行过的命令、复核、提交和现场，一屏看全。每一块都能点进对应的页签。
import type { ReactNode } from 'react'
import { conditionText, executorLabel, lineCount, ofVersion } from './repo'
import { finished, type Run } from './runs'
import { tone } from './views'
import { type Data, type Model, type Version } from './model'

// 同一个文件可能分在几层里，合成一行。
export function changed(v: Version): { file: string; count: string }[] {
  const texts = new Map<string, string>()
  for (const d of v.diff) texts.set(d.file, (texts.get(d.file) ?? '') + '\n' + d.text)
  for (const u of v.untracked ?? []) texts.set(u.file, u.text ?? '')
  return [...texts].map(([file, text]) => ({ file, count: lineCount(text) || (text ? '' : '无正文') }))
}

// 对话里运行过的命令：内置智能体的在工具调用里，Codex 的在步骤里。单个任务从执行输出里取。
function commands({ t }: Model, data: Data): Run[] {
  if (t.mode !== 'chat') return t.events.flatMap((e) => finished(e.kind, e.title) ?? [])
  const out: Run[] = []
  const waiting = new Map<string, Run>()
  for (const x of data.chat?.task === t.id ? data.chat.items : []) {
    if (x.kind === 'step' && x.name === 'command') out.push({ text: x.title ?? '', result: x.exit == null ? '没有结果' : x.exit ? '退出码 ' + x.exit : '正常', ok: x.exit === 0 })
    for (const c of x.calls ?? []) {
      if (c.name !== 'run_command') continue
      let a: { cmd?: string; args?: string[] } = {}
      try {
        a = JSON.parse(c.args)
      } catch {}
      const run = { text: [a.cmd, ...(a.args ?? [])].join(' ') || '命令', result: '等待中', ok: false }
      out.push(run)
      waiting.set(c.id, run)
    }
    const run = x.kind === 'tool' && x.call ? waiting.get(x.call) : undefined
    if (run) {
      const code = /"code":(\d+)/.exec(x.text)?.[1]
      Object.assign(run, { result: code === '0' ? '正常' : code ? '退出码 ' + code : /"rejected":true/.test(x.text) ? '你拒绝了' : '没有结果', ok: code === '0' })
      waiting.delete(x.call!)
    }
  }
  return out
}

// fixed：标签是固定几个字，放不下时只截右边的值。
function Block({ title, note, onOpen, fixed, children }: { title: string; note?: ReactNode; onOpen?: () => void; fixed?: boolean; children?: ReactNode }) {
  return (
    <section className={'block ' + (fixed ? 'fixed' : '')}>
      <div className="title">
        <h3>{onOpen ? <button className="quiet" onClick={onOpen}>{title}</button> : title}</h3>
        <span className="small">{note}</span>
      </div>
      {children}
    </section>
  )
}
function Row({ name, value, kind = '', mono, title }: { name: ReactNode; value?: ReactNode; kind?: string; mono?: boolean; title?: string }) {
  return (
    <div className="kv" title={title}>
      <span className={mono ? 'mono' : ''}>{name}</span>
      <span className={'mark ' + kind}>{value}</span>
    </div>
  )
}
const LAST = 5

export function Overview({ m, data, reviewer, go, plan, goal }: { m: Model; data: Data; reviewer?: string; go: (i: number) => void; plan?: ReactNode; goal?: ReactNode }) {
  const { t, v, n, history, state, results } = m
  const passed = results.filter((e) => e.status === '通过').length
  const files = m.unverified ? [] : changed(v)
  const runs = history ? [] : commands(m, data)
  const reviews = [...(t.reviews ?? [])].reverse()
  const commits = (t.plan ?? []).filter((s) => s.commit)
  const used = [...t.operations, ...(t.op ? [t.op] : [])].reduce((a, o) => [a[0] + (o.usage?.input ?? 0), a[1] + (o.usage?.output ?? 0)], [0, 0])
  const repo = t.repo
  return (
    <div className="overview">
      {plan}
      {!repo.plain && (
        <Block title="验收条件" note={results.length ? passed + '/' + results.length : ''} onOpen={results.length ? () => go(2) : undefined}>
          {results.map((c) => (
            <Row key={c.item} name={conditionText(t, c.item)} title={c.item + ' ' + conditionText(t, c.item)} value={c.status} kind={tone(c.status) === 'neutral' ? 'yellow' : tone(c.status)} />
          ))}
          {goal}
        </Block>
      )}
      {files.length > 0 && (
        <Block title={history ? '改动 v1.' + n : '改动'} note={files.length + ' 个文件'} onOpen={() => go(1)}>
          {files.slice(0, 8).map((f) => (
            <Row key={f.file} name={f.file} title={f.file} value={f.count} mono />
          ))}
          {files.length > 8 && <p className="muted">还有 {files.length - 8} 个文件</p>}
        </Block>
      )}
      {runs.length > 0 && (
        <Block title="运行过的命令" note={runs.length + ' 次'}>
          {runs.slice(-LAST).reverse().map((r, i) => (
            <Row key={i} name={r.text} title={r.text} value={r.result} kind={r.ok ? '' : 'yellow'} mono />
          ))}
        </Block>
      )}
      {reviews.length > 0 && (
        <Block title="复核记录" note={reviews.length + ' 次'} onOpen={() => go(3)}>
          {reviews.slice(0, LAST).map((r) => {
            const found = r.findings?.length ?? 0
            const text = r.status === 'done' ? (found ? found + ' 个问题' : '没有发现问题') : r.status === 'sending' ? '复核中' : '没有结果'
            return <Row key={r.id} name={'v1.' + r.version + '，' + r.model} title={r.model} value={text + (ofVersion(r, v) ? '' : '，其他版本')} kind={r.status !== 'done' || found ? 'yellow' : ofVersion(r, v) ? 'green' : ''} />
          })}
        </Block>
      )}
      {commits.length > 0 && (
        <Block title="提交" note={commits.length + ' 个'}>
          {commits.map((s) => (
            <Row key={s.id} name={s.title} title={s.title} value={s.commit!.slice(0, 7)} />
          ))}
        </Block>
      )}
      <Block title={history ? '历史现场 v1.' + n : '现场'} note={state} fixed>
        <Row name={repo.plain ? '文件夹' : '源仓库'} value={repo.source?.replace(/^\/Users\/[^/]+/, '~')} title={repo.source} />
        {!repo.plain && (
          <>
            <Row name="工作树" value={repo.workspace?.split('/').pop()} title={repo.workspace} />
            <Row name="任务分支" value={repo.branch} title={repo.branch} />
            <Row name="基线" value={repo.baseline.slice(0, 7)} />
            <Row name="当前提交" value={m.unverified ? '待核实' : (v.ref || '分离 HEAD') === repo.branch ? v.head.slice(0, 7) : (v.ref || '分离 HEAD') + ' ' + v.head.slice(0, 7)} />
            <Row name="版本" value={m.unverified ? '待核实' : 'v1.' + n + '，' + v.hash.slice(0, 10)} />
          </>
        )}
        <Row name="实施" value={executorLabel(data, t)} title={executorLabel(data, t)} />
        <Row name="复核" value={reviewer} />
        {used[0] + used[1] > 0 && <Row name="用量" value={'输入 ' + used[0].toLocaleString() + '，输出 ' + used[1].toLocaleString()} />}
        {!history && t.op && (
          <>
            <Row name="占用代次" value={t.op.generation} />
            <Row name="进程组" value={t.op.pid ?? '未知'} />
          </>
        )}
      </Block>
    </div>
  )
}
