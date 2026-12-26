// 右栏“概况”：计划、验收条件、改动、运行过的命令、复核、提交和现场，一屏看全。每一块都能点进对应的页签。
import type { ReactNode } from 'react'
import { lineCount } from './diff'
import { reviewOf } from './panes'
import { baselineOf, executorLabel, LOST, NO_TEXT } from './repo'
import { chatRuns, finished, unwrap } from './runs'
import { hitRate, tokens, totalMoney } from './usage'
import { tone } from './views'
import { type Data, type Model, type Version } from './model'

// 同一个文件可能分在几层里，合成一行。
export function changed(v: Version): { file: string; count: string }[] {
  const texts = new Map<string, string>()
  for (const d of v.diff) texts.set(d.file, (texts.get(d.file) ?? '') + '\n' + d.text)
  for (const u of v.untracked ?? []) texts.set(u.file, u.text ?? '')
  return [...texts].map(([file, text]) => ({ file, count: lineCount(text) || (text ? '' : '无正文') }))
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
  // 看历史版本时只列属于那个版本的。命令、提交、用量是整项任务累计的，分不到某一版，就不显示。
  const runs = history ? [] : t.mode === 'chat' ? chatRuns(data.chat?.task === t.id ? data.chat.items : []) : t.events.flatMap((e) => finished(e.kind, e.title) ?? [])
  const reviews = (t.reviews ?? []).filter((r) => !history || reviewOf(m, r)).reverse()
  // 单任务的旧事件只有退出码，缺失时无法判断是启动失败还是进程中断。
  const uncertain = t.mode !== 'chat' && runs.some((r) => r.result === '结果未知')
  const commits = history ? [] : (t.plan ?? []).filter((s) => s.commit)
  const baseline = baselineOf(m)
  const spent = [...t.operations, t.op]
  const rough = spent.some((o) => o?.usage?.estimated)
  const hit = hitRate(spent.map((o) => o?.usage))
  const cost = totalMoney(spent)
  const used = [...t.operations, ...(t.op ? [t.op] : [])].reduce((a, o) => [a[0] + (o.usage?.input ?? 0), a[1] + (o.usage?.output ?? 0)], [0, 0])
  const repo = t.repo
  return (
    <div className="overview">
      {plan}
      {!repo.plain && (
        <Block title="验收条件" note={t.lostConditions ? '无法核实' : results.length ? passed + '/' + results.length : ''} onOpen={results.length ? () => go(2) : undefined}>
          {results.map((c) => (
            <Row key={c.item} name={c.text ?? c.item + '（' + NO_TEXT + '）'} title={c.item + ' ' + (c.text ?? NO_TEXT)} value={t.lostConditions ? '有核实记录' : c.status} kind={tone(c.status) === 'neutral' ? 'yellow' : tone(c.status)} />
          ))}
          {history && !results.length && <p className="muted">{t.lostConditions ? LOST : '当时还没有验收条件。'}</p>}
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
        <Block title={uncertain ? '命令记录' : '运行过的命令'} note={runs.length + (uncertain ? ' 条' : ' 次')}>
          {runs.slice(-LAST).reverse().map((r, i) => (
            <Row key={i} name={unwrap(r.text)} title={r.text} value={r.result} kind={r.ok ? '' : 'yellow'} mono />
          ))}
        </Block>
      )}
      {reviews.length > 0 && (
        <Block title="复核记录" note={reviews.length + ' 次'} onOpen={() => go(3)}>
          {reviews.slice(0, LAST).map((r) => {
            const found = r.findings?.length ?? 0
            const text = r.status === 'done' ? (found ? found + ' 个问题' : '没有发现问题') : r.status === 'sending' ? '复核中' : '没有结果'
            return <Row key={r.id} name={'v1.' + r.version + '，' + r.model} title={r.model} value={text + (reviewOf(m, r) ? '' : '，其他版本')} kind={r.status !== 'done' || found ? 'yellow' : reviewOf(m, r) ? 'green' : ''} />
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
            <Row name="基线" value={baseline?.slice(0, 7) ?? '没有记录'} />
            <Row name={history ? '当时提交' : '当前提交'} value={m.unverified ? '待核实' : (v.ref || '分离 HEAD') === repo.branch ? v.head.slice(0, 7) : (v.ref || '分离 HEAD') + ' ' + v.head.slice(0, 7)} />
            <Row name="版本" value={m.unverified ? '待核实' : 'v1.' + n + '，' + v.hash.slice(0, 10)} />
          </>
        )}
        {!history && (
          <>
            <Row name="实施" value={executorLabel(data, t)} title={executorLabel(data, t)} />
            <Row name="复核" value={reviewer} />
            {used[0] + used[1] > 0 && <Row name="累计用量" value={'输入 ' + tokens(used[0], rough) + '，输出 ' + tokens(used[1], rough)} />}
            {hit && <Row name="缓存命中" value={hit} title="累计输入里命中缓存的比例，不含没报缓存的轮次" />}
            {cost && <Row name="金额" value={cost.text.replace(/^金额/, '')} title={cost.title} />}
          </>
        )}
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
