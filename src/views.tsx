import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check,
  ChevronRight,
  ClipboardCheck,
  FileCode2,
  GitBranch,
  History,
  ListChecks,
  Play,
  ShieldCheck,
  Square,
  Terminal,
  X,
} from 'lucide-react'
import { detail, summary, items, replaced, time, type Model, type Task } from './model'

// 状态文字该用什么语气。
export function tone(text: string): 'red' | 'yellow' | 'green' | 'neutral' {
  return /风险|失败|失联|不通过|未找到/.test(text)
    ? 'red'
    : /只读|过期|核实|停止|旧版本|未知|未能解析|待返工|待复验/.test(text)
      ? 'yellow'
      : /已验收|^通过$|^干净$|^可运行/.test(text)
        ? 'green'
        : 'neutral'
}
export function Badge({ text }: { text: string }) {
  return <span className={'badge ' + tone(text)}>{text}</span>
}
export function Modal({ title, close, children }: { title: string; close: (() => void) | undefined; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    ref.current?.showModal()
    // showModal 会将焦点移到首个按钮，等原生对话框打开后再定位到指定输入框。
    ref.current?.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close?.()
      }}
    >
      <div className="row">
        <h2>{title}</h2>
        <button className="quiet end" aria-label="关闭" disabled={!close} onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function Approval({ m }: { m: Model }) {
  const { t, v, n, send } = m
  const p = t.preview!
  const write = p.kind === 'write'
  const reject = () => send('reject')
  return (
    <Modal title={write ? '确认修改订单样例' : '批准本地检查 · ' + p.kind} close={reject}>
      <p>{write ? '仅在当前样例的 orders.cjs 末尾追加以下代码，保留 Git 索引。' : summary(p.kind)}</p>
      <dl>
        <dt>执行器</dt>
        <dd>本地模拟执行器 · 独立 Node 进程</dd>
        <dt>工作树</dt>
        <dd>samples/{t.id}</dd>
        <dt>版本</dt>
        <dd>
          v1.{n} · {v.hash.slice(0, 12)} · 条件 r{v.criteria}
        </dd>
        <dt>操作</dt>
        <dd>{p.id}</dd>
        <dt>调用</dt>
        <dd>
          Node executor.cjs &lt;操作 ID&gt; worker
          <br />
          {write
            ? 'write → orders.cjs'
            : p.kind === 'C1'
              ? 'C1 → exportOrders() / exportOrders(false)'
              : 'C2 → exportOrders(true)'}
        </dd>
        <dt>范围</dt>
        <dd>{write ? '1 个文件' : '只读比对 CSV 字节'} · 不提交 · 无网络 · 无费用</dd>
      </dl>
      {write && <pre className="patch">{p.patch?.trim()}</pre>}
      <div className="actions">
        <button onClick={reject}>拒绝</button>
        <button className="primary" onClick={() => send('approve')}>
          <ShieldCheck />
          仅批准本次
        </button>
      </div>
    </Modal>
  )
}
function Events({ t, n, history }: Pick<Model, 't' | 'n' | 'history'>) {
  const events = t.events.filter((e) => !history || e.version === n)
  const tail = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = tail.current
    if (el) el.scrollTop = el.scrollHeight
  }, [events.length])
  const out = events.filter((e) => e.output)
  return (
    <>
      <article>
        <h3>
          <History />
          执行事件 <span className="end small">按任务序号排列</span>
        </h3>
        <div ref={tail} className="timeline">
          {events
            .filter((e) => !e.output)
            .map((e) => (
              <div className="event" key={e.seq}>
                <time>{time(e.at)}</time>
                <span>{e.title}</span>
                <code className="end">
                  {e.op?.slice(0, 7)} · v1.{e.version}
                </code>
              </div>
            ))}
        </div>
      </article>
      <article>
        <h3>
          <Terminal />
          进程输出 <span className="end small">本地模拟执行器 · 只读</span>
        </h3>
        <pre className="console">
          {out.length
            ? out.map((e) => (
                <div key={e.seq}>
                  <time>{time(e.at)}　</time>
                  {e.title}
                </div>
              ))
            : '等待进程输出'}
        </pre>
      </article>
    </>
  )
}
export function Actions({ m }: { m: Model }) {
  const { t, history, locked, send } = m
  if (history || t.type === 'refund' || m.failure.startsWith('调度失联')) return null
  return (
    <div className="actions">
      {t.op ? (
        <>
          <button disabled={!!m.failure} onClick={() => send('verify')}>
            <ShieldCheck />
            核实进程与磁盘
          </button>
          {t.op.pid && (
            <button className="red" onClick={() => send('stop')}>
              <Square />
              请求停止
            </button>
          )}
        </>
      ) : (
        !locked && (
          <>
            {!t.changed && (
              <button className="primary" onClick={() => send('preview', { item: 'write' })}>
                <Play />
                执行订单修改
              </button>
            )}
            {items.map((item) => (
              <button
                className={t.changed ? 'primary' : ''}
                key={item}
                onClick={() => send('preview', { item })}
              >
                <ListChecks />
                检查 {item}
              </button>
            ))}
          </>
        )
      )}
    </div>
  )
}
export function Run({ m }: { m: Model }) {
  return (
    <>
      <article className="brief">
        <h3>
          <FileCode2 />
          开发者要求
        </h3>
        <p>
          {m.t.type === 'refund'
            ? '独立退款任务，仅用于核对消息归属，不执行订单操作。'
            : '保留默认订单导出格式。仅当开启备注时，在末尾增加一列，确保包含逗号、双引号和换行的内容可完整还原。'}
        </p>
      </article>
      <Events {...m} />
      <Actions m={m} />
    </>
  )
}
export function Review({ m }: { m: Model }) {
  const { t, v } = m
  if (m.unverified)
    return (
      <>
        <h2>工作树变更</h2>
        <article>
          <h3>
            <ShieldCheck />
            当前变更无法核实
          </h3>
          <p>{m.failure || t.issue?.replace(/^当前变更无法核实 · /, '')}</p>
          <p className="muted">已暂停写入与验收。上次核对的差异仅供在历史 v1.{m.n} 中查看。</p>
          {!t.op && !m.failure && <button onClick={() => m.send('refresh')}>重新核对</button>}
        </article>
        <Actions m={m} />
      </>
    )
  return (
    <>
      <div className="row">
        <h2>{m.history ? '历史变更 · v1.' + m.n : '工作树变更'}</h2>
        <code className="end">
          {t.repo.baseline.slice(0, 7)} → {v.head.slice(0, 7)}
        </code>
      </div>
      {['已提交', '已暂存', '未暂存', '未跟踪'].map((layer) => {
        const rows = v.diff.filter((e) => e.layer === layer)
        return (
          <section className="layer" key={layer}>
            <h3>
              {layer}
              <span className="count">{rows.length}</span>
            </h3>
            {rows.map((row) => (
              <details open key={row.file}>
                <summary>
                  <FileCode2 />
                  {row.file}
                </summary>
                <pre className="diff">
                  {row.text
                    .trimEnd()
                    .split('\n')
                    .map((line, i) => (
                      <div
                        className={
                          line.startsWith('+')
                            ? 'add'
                            : line.startsWith('-')
                              ? 'del'
                              : line.startsWith('@@')
                                ? 'hunk'
                                : ''
                        }
                        key={i}
                      >
                        {line || ' '}
                      </div>
                    ))}
                </pre>
              </details>
            ))}
          </section>
        )
      })}
      <p className="muted">当前仅提供 Git 差异。未接入模型，无独立复核结果。</p>
      <Actions m={m} />
    </>
  )
}
export function Acceptance({ m }: { m: Model }) {
  const { t, n, results, send, locked, history, v } = m
  const [modal, set] = useState('')
  const [note, write] = useState('')
  const [reference, setReference] = useState('')
  const [verdict, choose] = useState<'pass' | 'fail' | null>(null)
  const canRecord =
    (verdict === 'pass' || verdict === 'fail') &&
    !!reference.trim() &&
    reference.length <= 120 &&
    note.trim().length >= 4 &&
    note.length <= 300
  const decision = !m.unverified && t.decisions.find((d) => d.version === n)
  return (
    <>
      <div className="row">
        <h2>逐项验收</h2>
        <Badge text={m.state} />
        <code className="end">条件 r{v.criteria}</code>
      </div>
      {results.map(({ item, status }) => {
        const rows = m.unverified ? [] : t.evidence.filter((e) => e.item === item && e.version === n)
        const conflict = new Set(rows.filter((e) => !e.legacy && !replaced(rows, e)).map((e) => e.passed)).size > 1
        return (
          <article key={item}>
            <h3>
              <span className="accent">{item}</span>
              {detail(item)}
              <span className="end" />
              <Badge text={status} />
            </h3>
            <p>
              {summary(item)}
              {v.focus === item && ' 本修订需另附人工依据。'}
            </p>
            {conflict && (
              <p className="conflict">核实结果有冲突。本版保留所有记录，存在不通过的证据，不能确认验收。</p>
            )}
            {!rows.length && (
              <p className="muted">
                {m.unverified ? '当前变更无法核实，旧证据不能用于验收。' : '本版暂无证据'}
              </p>
            )}
            {rows.map((e, i) => (
              <div key={i} className="evidence">
                <div className="row">
                  <code>{time(e.at)}</code>
                  {e.source === 'manual' ? '本机用户 · 人工核实' : '本地检查 · ' + e.op?.slice(0, 8)}
                  <span className="end" />
                  <Badge text={e.legacy ? '旧版 · 未明确结论' : e.passed ? '通过' : '不通过'} />
                </div>
                {e.note ? (
                  <>
                    {replaced(rows, e) && <p className="muted">已被后来的核实取代，只留作记录。</p>}
                    {e.reference && <p className="muted">来源　{e.reference}</p>}
                    <p>
                      {e.legacy ? '旧版原文' : '实测'}　{e.note}
                    </p>
                  </>
                ) : (
                  <details>
                    <summary>查看实际 CSV 和预期值</summary>
                    {e.actual?.map((a, k) => (
                      <div key={k}>
                        <p>{item === 'C2' ? '开启' : k === 0 ? '省略开关' : '显式关闭'}</p>
                        <pre>
                          实际值{'\n'}
                          {a}
                        </pre>
                        <pre>
                          预期值{'\n'}
                          {e.expected?.[k]}
                        </pre>
                      </div>
                    ))}
                  </details>
                )}
              </div>
            ))}
            {!locked && (
              <div className="actions">
                <button
                  onClick={() => {
                    write('')
                    setReference('')
                    choose(null)
                    set(item)
                  }}
                >
                  人工核实 {item}
                </button>
                <button onClick={() => set('rev' + item)}>追加人工要求</button>
              </div>
            )}
          </article>
        )
      })}
      {decision && <p>已保存的用户决定 · {decision.label}</p>}
      {!locked && (
        <div className="actions">
          <button disabled={t.passed} onClick={() => set('risk')}>
            带风险结束
          </button>
          <button className="primary" disabled={!t.passed} onClick={() => set('accept')}>
            <Check />
            确认验收
          </button>
        </div>
      )}
      {!history && <p className="muted">检查请在执行或变更页单独申请。验收仅记录当前决定，不提交代码。</p>}
      {modal && !locked && (
        <Modal
          title={
            modal === 'accept'
              ? '确认本版验收'
              : modal === 'risk'
                ? '带风险结束'
                : modal.startsWith('rev')
                  ? '修订验收条件'
                  : '人工核实 · ' + modal
          }
          close={() => set('')}
        >
          {modal === 'accept' ? (
            <p>保存 v1.{n} 的逐项证据及用户决定。</p>
          ) : modal === 'risk' ? (
            <p>仍有未通过的条件。保存缺口并结束，不会标记为通过。</p>
          ) : modal.startsWith('rev') ? (
            <p>要求 {modal.slice(3)} 附人工依据。将建立新版本，所有旧证据仅供回看。</p>
          ) : (
            <>
              <p>
                v1.{n} · 条件 r{v.criteria}　{summary(modal)}
              </p>
              <fieldset className="verdict">
                <legend>核实结论</legend>
                {(['pass', 'fail'] as const).map((value) => (
                  <label key={value}>
                    <input
                      type="radio"
                      name="verdict"
                      value={value}
                      checked={verdict === value}
                      onChange={() => choose(value)}
                    />
                    {value === 'pass' ? '通过' : '不通过'}
                  </label>
                ))}
              </fieldset>
              <label className="field">
                核对来源
                <input
                  type="text"
                  value={reference}
                  maxLength={120}
                  placeholder="文件名或检查记录"
                  onChange={(e) => setReference(e.target.value)}
                />
              </label>
              <label className="field">
                实测依据
                <textarea
                  value={note}
                  maxLength={300}
                  placeholder="填写实测值和核对依据（至少 4 字）"
                  onChange={(e) => write(e.target.value)}
                />
              </label>
              <p className="muted">仅记录当前条件的人工结论。已有不通过的证据仍然有效。</p>
            </>
          )}
          <div className="actions">
            <button onClick={() => set('')}>取消</button>
            <button
              disabled={items.includes(modal) && !canRecord}
              className="primary"
              onClick={() => {
                if (items.includes(modal)) {
                  if (!canRecord || history || locked) return
                  send('manual', { item: modal, note, reference, verdict })
                } else if (modal.startsWith('rev')) send('criteria', { item: modal.slice(3) })
                else send(modal)
                set('')
              }}
            >
              确认记录
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
export function Inspector({ m, go }: { m: Model; go: (i: number) => void }) {
  const { t, v, n, history, state, results } = m
  const count = results.filter((e) => e.status === '通过').length
  return (
    <aside className="inspector">
      <section>
        <h3>
          <ClipboardCheck />
          验收条件 <span className="end small">{count} / 2</span>
        </h3>
        <div className="meter">
          <div className={'fill' + count} />
        </div>
        {results.map((c) => (
          <button className="criterion" onClick={() => go(2)} key={c.item}>
            <div className="row">
              <code className="accent">{c.item}</code>
              <strong>{detail(c.item)}</strong>
              <ChevronRight className="end" />
            </div>
            <p>{summary(c.item)}</p>
            <Badge text={c.status} />
          </button>
        ))}
      </section>
      <section>
        <h3>
          <GitBranch />
          {history ? '历史现场 · v1.' + n : '当前现场'}
        </h3>
        <dl>
          <dt>状态</dt>
          <dd>{state}</dd>
          <dt>工作树</dt>
          <dd>order-service · {t.id.slice(0, 8)}</dd>
          <dt>Git</dt>
          <dd>{m.unverified ? '待核实' : v.ref + ' @ ' + v.head.slice(0, 7)}</dd>
          <dt>快照</dt>
          <dd>{m.unverified ? '待核实' : 'v1.' + n + ' · ' + v.hash.slice(0, 10)}</dd>
          <dt>条件</dt>
          <dd>
            r{v.criteria}
            {v.focus && ' · ' + v.focus + ' 需人工依据'}
          </dd>
          <dt>差异</dt>
          <dd>{m.unverified ? '待核实' : v.diff.length + ' 项'}</dd>
          {!history && t.op && (
            <>
              <dt>占用代次</dt>
              <dd>{t.op.generation}</dd>
              <dt>进程组</dt>
              <dd>{t.op.pid ?? '未知'}</dd>
            </>
          )}
        </dl>
      </section>
    </aside>
  )
}
