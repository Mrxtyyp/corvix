// Skills：看、选、写、装、分享技能。技能是一个文件夹，里面有 SKILL.md；格式是公开标准，Codex 等工具也能读。
// 列表和操作结果不在完整投影里，每个请求单独回复。
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, Check, Download, File, FileText, FolderInput, FolderOutput, MessageSquare, PanelRight, Pencil, Plus, RefreshCw, Search, Sparkles, Trash2, X } from 'lucide-react'
import { Modal } from './views'
import { diffLines } from './diff'
import { filterSkills, originText, scripts, size, type Scope } from './skill-view'
import type { Skill, SkillFile, SkillItem, SkillReply } from './model'

// ---------- 请求 ----------

const waiting = new Map<string, (r: SkillReply) => void>()
let bound = false
let disconnected = false
const lostMessage = '调度失联，请退出并重开核实'
// 发一个请求，等它自己的回复。失败时回复里带 error，不抛出。
export function askSkills(kind: string, task: string | null, extra: object = {}): Promise<SkillReply> {
  // 此窗口不会自动重连。失联后的聚焦、切页和迟到回调都不能再登记新请求。
  if (disconnected) return Promise.resolve({ id: '', kind, error: lostMessage })
  if (!bound) {
    bound = true
    window.workbench.subscribe(({ skills, lost }) => {
      if (lost) {
        disconnected = true
        for (const [id, done] of waiting) done({ id, kind: '', error: lostMessage })
        waiting.clear()
        return
      }
      if (!skills) return
      waiting.get(skills.id)?.(skills)
      waiting.delete(skills.id)
    })
  }
  const id = crypto.randomUUID()
  const request = { type: 'skills', protocol: 1, id, task, kind, ...extra }
  // 与主进程的消息上限一致。转义后的长度也要算上，否则超长请求会被丢弃，永远等不到回执。
  if (JSON.stringify(request).length > 600000) return Promise.resolve({ id, kind, error: '内容太长，请缩短后重试。' })
  return new Promise((done) => {
    waiting.set(id, done)
    window.workbench.command(request)
  })
}

export type Library = { list: Skill[]; project: string; error: string; ready: boolean; reload: () => Promise<void> }
type Loaded = { task: string | null; list: Skill[]; project: string; error: string }
// 技能列表跟着当前任务走（项目里的技能属于那个项目）。窗口重新获得焦点时再读一次，在别处改过就能看到。
export function useLibrary(task: string | null, ready: boolean): Library {
  const [got, set] = useState<Loaded | null>(null)
  const last = useRef(0)
  const reload = useCallback(async () => {
    const mine = ++last.current
    const r = await askSkills('list', task)
    // 只认最近一次：切换任务时，上一个任务的结果不能盖回来。读失败时不沿用旧列表，只能重新读。
    if (!disconnected && mine === last.current) set({ task, list: r.error ? [] : (r.list ?? []), project: r.project ?? '', error: r.error ?? '' })
  }, [task])
  useEffect(() => {
    if (!ready) return
    void reload()
    const again = () => void reload()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [reload, ready])
  // 刚换任务、新列表还没到：只留“我的”，上一个项目的技能不能再选。
  if (!got || got.task !== task) return { list: got?.list.filter((s) => s.origin === 'mine') ?? [], project: '', error: '', ready: false, reload }
  return { list: got.list, project: got.project, error: got.error, ready: true, reload }
}

// ---------- 页面 ----------

type Dialog = { kind: 'new' | 'github' | 'import' } | { kind: 'enable' | 'edit' | 'export' | 'remove' | 'update'; skill: Skill } | { kind: 'file'; skill: Skill; file: string }

export function SkillsPage({ library, task, blocked, chosen, choose, use, menu, notice }: { library: Library; task: string | null; blocked: boolean; chosen: string; choose: (id: string) => void; use: (s: Skill) => void; menu: ReactNode; notice?: string }) {
  const [query, search] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [dialog, open] = useState<Dialog | null>(null)
  const [error, warn] = useState('')
  const [said, say] = useState('')
  const { list } = library
  const shown = filterSkills(list, scope, query)
  const s = list.find((x) => x.id === chosen)
  // 做完一件事：关掉弹窗，刷新列表，需要时选中结果并说明。
  const done = async (text = '', pick?: string) => {
    // 用户可能已关掉之前的窗口并新建了另一份草稿。只收起发起操作的那个弹窗。
    open(current => current === dialog ? null : current)
    warn('')
    say(text)
    await library.reload()
    if (pick) {
      setScope('all')
      search('')
      choose(pick)
    }
  }
  const toggle = async (x: Skill, on: boolean, hash = x.hash) => {
    const r = await askSkills('toggle', task, { skill: x.id, on, hash })
    if (r.error) {
      warn(r.error)
      await library.reload()
    } else await done(r.note ?? (on ? '' : x.name + ' 已停用，不会再发给新的模型。用过它的对话里，原来的模型仍记得。'))
  }
  // 项目带来的技能是别人写的，启用前先给你看内容。
  const flip = (x: Skill) => (!x.enabled && (x.origin === 'project' || x.changed) ? open({ kind: 'enable', skill: x }) : void toggle(x, !x.enabled))
  const close = () => open(null)
  const unavailable = blocked ? notice || '当前仅能查看技能，请重开核实。' : ''
  const part = { task, close, done, unavailable }
  const scopes: [Scope, string][] = [
    ['all', '全部'],
    ['mine', '我的'],
    ['project', '这个项目'],
    ['github', 'GitHub'],
  ]
  return (
    <>
      <main>
        <header>
          {menu}
          <h1>Skills</h1>
          <span className="end" />
          <button disabled={blocked} title="选一个技能文件夹，或别人发给你的压缩包" onClick={() => open({ kind: 'import' })}>
            <FolderInput />
            导入
          </button>
          <button disabled={blocked} onClick={() => open({ kind: 'github' })}>
            <Download />
            从 GitHub 安装
          </button>
          <button className="primary" disabled={blocked} onClick={() => open({ kind: 'new' })}>
            <Plus />
            新建技能
          </button>
        </header>
        {notice && (
          <div role="alert">
            <AlertTriangle />
            {notice}
          </div>
        )}
        {(error || library.error) && (
          <div role="alert">
            <AlertTriangle />
            {error || library.error}
            <button className="end" disabled={blocked && !error} onClick={() => (error ? warn('') : void library.reload())}>
              {error ? '关闭' : '重新读取'}
            </button>
          </div>
        )}
        <div className="center skills">
          <div className="row">
            <label className="searchbox">
              <Search />
              <input type="text" aria-label="搜索技能" placeholder="按名称或用途搜索" value={query} onChange={(e) => search(e.target.value)} />
            </label>
            <div className="segment" role="group" aria-label="筛选">
              {scopes
                .filter(([k]) => k !== 'project' || library.project)
                .map(([k, name]) => (
                  <button key={k} className={scope === k ? 'active' : ''} aria-pressed={scope === k} onClick={() => setScope(k)}>
                    {name} {filterSkills(list, k, '').length}
                  </button>
                ))}
            </div>
          </div>
          {said && (
            <p className="note" role="status">
              {said}
            </p>
          )}
          {shown.length > 0 && (
            <ul className="skill-list">
              {shown.map((x) => (
                <li key={x.id} className={x.id === chosen ? 'chosen' : ''}>
                  <button className="line" aria-current={x.id === chosen || undefined} onClick={() => choose(x.id)}>
                    <code>{x.name}</code>
                    <span className="use">{x.error ? <span className="conflict">{x.error}</span> : x.description}</span>
                    <span className={'mark ' + (x.changed || x.unsaved ? 'yellow' : '')}>{x.changed ? '内容变了' : x.unsaved ? '暂时停用' : originText(x)}</span>
                  </button>
                  <Switch label={'启用 ' + x.name} on={x.enabled} disabled={blocked || !!x.error} flip={() => flip(x)} />
                </li>
              ))}
            </ul>
          )}
          {library.ready && !library.error && !shown.length && (
            <div className="empty">
              {list.length ? (
                <p>没有找到。换个词，或看看“全部”。</p>
              ) : (
                <>
                  <h2>把常用的做法写成技能</h2>
                  <p>比如提交前要检查哪几条、更新说明怎么写。写一次，之后在对话里输入 / 就能用，也能发给别人。</p>
                </>
              )}
            </div>
          )}
          {list.length > 0 && (
            <p className="muted">
              在对话里输入 / 选用。“我的”放在 <code>~/.agents/skills</code>，Codex 也会自己读取这个文件夹和项目里的 <code>.agents/skills</code>；在这里停用只影响 Corvix，想让 Codex 也不用，请把它移走。
            </p>
          )}
        </div>
      </main>
      {s && <Detail key={s.id} s={s} task={task} blocked={blocked} open={open} use={use} flip={() => flip(s)} close={() => choose('')} />}
      {dialog?.kind === 'new' && <Write {...part} />}
      {dialog?.kind === 'edit' && <Edit s={dialog.skill} {...part} />}
      {dialog?.kind === 'import' && <Install from="local" {...part} />}
      {dialog?.kind === 'github' && <Install from="github" {...part} />}
      {dialog?.kind === 'update' && <Update s={dialog.skill} {...part} />}
      {dialog?.kind === 'export' && <Export s={dialog.skill} {...part} />}
      {dialog?.kind === 'remove' && <Remove s={dialog.skill} {...part} />}
      {dialog?.kind === 'file' && <Preview s={dialog.skill} file={dialog.file} task={task} close={close} />}
      {dialog?.kind === 'enable' && <Enable s={dialog.skill} task={task} close={close} unavailable={unavailable} enable={(hash) => toggle(dialog.skill, true, hash)} />}
    </>
  )
}

function Switch({ on, label, disabled, flip }: { on: boolean; label: string; disabled: boolean; flip: () => void }) {
  return (
    <button className="switch" role="switch" aria-checked={on} aria-label={label} title={on ? '已启用，点一下停用' : '已停用，点一下启用'} disabled={disabled} onClick={flip}>
      <i />
    </button>
  )
}

// 打开就读一次内容；内容变了（保存、更新）再读。
function useText(s: Skill, file: string, task: string | null) {
  const [got, set] = useState<SkillReply | null>(null)
  useEffect(() => {
    let live = true
    set(null)
    if (s.closed) return
    void askSkills('read', task, { skill: s.id, path: file }).then((r) => live && set(r))
    return () => {
      live = false
    }
  }, [s.id, s.hash, file])
  return got
}

function Detail({ s, task, blocked, open, use, flip, close }: { s: Skill; task: string | null; blocked: boolean; open: (d: Dialog) => void; use: (s: Skill) => void; flip: () => void; close: () => void }) {
  const [tab, setTab] = useState<'about' | 'files'>('about')
  const got = useText(s, 'SKILL.md', task)
  const mine = s.origin === 'mine' && !s.linked
  const run = scripts(s.files)
  return (
    <aside className="panel" aria-label="技能详情">
      <nav>
        <button className={tab === 'about' ? 'active' : ''} aria-current={tab === 'about' || undefined} onClick={() => setTab('about')}>
          说明
        </button>
        <button className={tab === 'files' ? 'active' : ''} aria-current={tab === 'files' || undefined} onClick={() => setTab('files')}>
          文件
          <span className="small">{s.files.length}</span>
        </button>
        <button className="quiet close" aria-label="收起右栏" onClick={close}>
          <PanelRight />
        </button>
      </nav>
      <div className="pane">
        {tab === 'files' ? (
          <section className="explorer">
            <Files files={s.files} open={(file) => open({ kind: 'file', skill: s, file })} />
            <p className="small">脚本不会自动运行。模型要用时会先提出命令，仍由你批准；Codex 按它自己的沙箱规则。</p>
          </section>
        ) : (
          <>
            <section className="block">
              <div className="title">
                <h3 className="mono">{s.name}</h3>
                <span className={'mark ' + (s.error ? 'red' : s.changed || s.unsaved ? 'yellow' : '')}>{s.error ? '不能用' : s.changed ? '内容变了' : s.unsaved ? '暂时停用' : s.enabled ? '已启用' : '已停用'}</span>
              </div>
              {s.error ? <p className="conflict">{s.error}</p> : <p>{s.description}</p>}
              {s.changed && <p className="warn">启用之后内容变过，已经自动停用。看过再启用。</p>}
              {!s.changed && s.unsaved && <p className="warn">当前内容没能记进磁盘，以后变了会认不出来，所以暂时停用。请检查磁盘空间，存上后会自动恢复。</p>}
              {s.warnings.map((w) => (
                <p className="small" key={w}>
                  {w}
                </p>
              ))}
              <div className="tools">
                {s.enabled ? (
                  <button className="primary" disabled={blocked} onClick={() => use(s)}>
                    <MessageSquare />
                    在对话里用
                  </button>
                ) : (
                  !s.error && (
                    <button className="primary" disabled={blocked} onClick={flip}>
                      <Check />
                      {s.origin === 'project' || s.changed ? '看过再启用' : '启用'}
                    </button>
                  )
                )}
                {mine && !s.closed && (
                  <button disabled={blocked} onClick={() => open({ kind: 'edit', skill: s })}>
                    <Pencil />
                    编辑
                  </button>
                )}
                <button disabled={blocked || !!s.closed} onClick={() => open({ kind: 'export', skill: s })}>
                  <FolderOutput />
                  分享
                </button>
                {mine && s.from && !s.closed && (
                  <button disabled={blocked} onClick={() => open({ kind: 'update', skill: s })}>
                    <RefreshCw />
                    检查更新
                  </button>
                )}
              </div>
            </section>
            {!s.closed && (
            <section className="block">
              <div className="title">
                <h3>内容</h3>
                {got?.masked && <span className="mark red">有已保存的密钥，已遮住</span>}
              </div>
              {!got ? <p className="muted">正在读取…</p> : got.error ? <p className="conflict">{got.error}</p> : <pre className="skill-text">{got.body || got.text}</pre>}
            </section>
            )}
            <section className="block fixed">
              <div className="title">
                <h3>来源</h3>
              </div>
              <Row name="位置" value={s.place} mono />
              {s.from && <Row name="GitHub" value={s.from.repo + (s.from.path ? '/' + s.from.path : '')} mono />}
              {s.from && <Row name="版本" value={s.from.sha.slice(0, 7) + (s.from.touched ? '，你改过' : '')} />}
              {!s.closed && <Row name="文件" value={s.files.length + ' 个，' + (run ? run + ' 个脚本' : '没有脚本')} />}
              {s.license && <Row name="许可" value={s.license} />}
              {s.compatibility && <Row name="适用" value={s.compatibility} />}
              {s.tools && <Row name="它想要的工具" value={s.tools} />}
              {s.tools && <p className="small">这一项只是作者的声明，Corvix 不会因此少问你。</p>}
              {s.linked && <p className="small">这是一个链接，请到它原来的位置修改。</p>}
              {s.origin === 'project' && <p className="small">来自这个项目的仓库，请在项目里修改。</p>}
              {mine && (
                <button className="quiet" disabled={blocked} onClick={() => open({ kind: 'remove', skill: s })}>
                  <Trash2 />
                  移走
                </button>
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  )
}
function Row({ name, value, mono }: { name: string; value: string; mono?: boolean }) {
  return (
    <div className="kv">
      <span>{name}</span>
      <span className={'mark ' + (mono ? 'mono' : '')} title={value}>
        {value}
      </span>
    </div>
  )
}
function Files({ files, open, at }: { files: SkillFile[]; open: (path: string) => void; at?: string }) {
  return (
    <ul className="tree">
      {files.map((f) => (
        <li key={f.path}>
          <button className="node" title={f.path} aria-current={f.path === at || undefined} onClick={() => open(f.path)}>
            {f.path === 'SKILL.md' ? <FileText /> : <File />}
            <span>{f.path}</span>
            <b className={'mark ' + (f.script ? 'mod' : '')}>{f.script ? '脚本' : size(f.bytes)}</b>
          </button>
        </li>
      ))}
    </ul>
  )
}
function Numbered({ text }: { text: string }) {
  return (
    <div className="filetext" tabIndex={0} aria-label="文件内容">
      <pre aria-hidden="true">{text.split('\n').map((_, i) => i + 1).join('\n')}</pre>
      <pre>{text || '空文件'}</pre>
    </div>
  )
}
function Preview({ s, file, task, close }: { s: Skill; file: string; task: string | null; close: () => void }) {
  const got = useText(s, file, task)
  return (
    <Modal title={s.name + '/' + file} close={close}>
      {!got ? <p className="muted">正在读取…</p> : got.error ? <p className="conflict">{got.error}</p> : <Numbered text={got.text ?? ''} />}
    </Modal>
  )
}

type Done = (text?: string, pick?: string) => Promise<void>
type Part = { task: string | null; close: () => void; done: Done; unavailable: string }

function Enable({ s, task, close, enable, unavailable }: Omit<Part, 'done'> & { s: Skill; enable: (hash: string) => void }) {
  const got = useText(s, 'SKILL.md', task)
  const run = scripts(s.files)
  return (
    <Modal title={'启用 ' + s.name} close={close}>
      <p>{s.origin === 'project' ? '它是这个项目的仓库带来的，不是你写的。' : '这个技能的文件内容发生过变化。'} 选用时，模型会照着下面的内容做，请先看一遍。</p>
      {unavailable || got?.error ? <p className="conflict">{unavailable || got?.error}</p> : <Reader files={s.files} look={(path) => askSkills('read', task, { skill: s.id, path })} />}
      <p className="small">
        共 {s.files.length} 个文件，{run ? run + ' 个脚本' : '没有脚本'}。内容之后有任何变化，会自动停用。
      </p>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!!unavailable || !got?.hash} onClick={() => enable(got!.hash!)}>
          <Check />
          看过了，启用
        </button>
      </div>
    </Modal>
  )
}

function SaveStatus({ unavailable, error, busy }: { unavailable: string; error: string; busy: boolean }) {
  if (unavailable) return <p role="alert" className="conflict">{unavailable} 请先复制草稿。若已点过保存，请核实结果。</p>
  if (busy) return <p role="status">正在保存。关闭窗口不会取消保存。</p>
  return error ? <p className="conflict">{error}</p> : null
}

function Write({ task, close, done, unavailable }: Part) {
  const [name, setName] = useState('')
  const [description, setUse] = useState('')
  const [body, setBody] = useState('')
  const [error, warn] = useState('')
  const [busy, work] = useState(false)
  const [leaving, leave] = useState(false)
  const locked = busy || !!unavailable
  const dirty = !!(name || description || body)
  const dismiss = () => dirty && !leaving ? leave(true) : close()
  const nameLong = name.length > 64
  const descriptionLong = description.length > 1024
  const bodyLong = body.length > 40000
  const limit = [nameLong && '名称最多 64 个字符', descriptionLong && '用途说明最多 1024 字',
    bodyLong && '正文最多 40000 字'].filter(Boolean).join('，')
  const invalid = (bad: boolean) => bad ? { 'aria-invalid': true, 'aria-describedby': 'skill-limit' } : {}
  const bad = !!name && !nameLong && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)
  const save = async () => {
    if (locked || limit) return
    work(true)
    const r = await askSkills('create', task, { name, description, body })
    if (!r.error) return done(name + ' 已保存。在对话里输入 / 就能选用。' + (r.note ?? ''), r.made)
    warn(r.error)
    work(false)
  }
  return (
    <Modal title="新建技能" close={dismiss}>
      <section className="form" onChange={() => leave(false)}>
        <label className="field">
          名称
          <input type="text" className="mono" autoFocus readOnly={locked} value={name} {...invalid(nameLong)} placeholder="review-checklist" onChange={(e) => setName(e.target.value)} />
          <span className={bad ? 'conflict' : 'small'}>小写字母、数字和短横线。别的工具也按这个规则，所以不能用中文</span>
        </label>
        <label className="field">
          什么时候用
          <input type="text" readOnly={locked} value={description} {...invalid(descriptionLong)} placeholder="提交前按清单逐项检查。用户说“提交前看看”时使用。" onChange={(e) => setUse(e.target.value)} />
          <span className="small">写一行。Codex 会靠它判断要不要用这个技能</span>
        </label>
        <label className="field">
          做法
          <textarea className="mono tall" readOnly={locked} value={body} {...invalid(bodyLong)} placeholder={'# 提交前检查\n\n1. 改动是否只涉及这次的需求\n2. 新增的分支有没有测试\n3. 有没有留下调试代码'} onChange={(e) => setBody(e.target.value)} />
          <span className="small">选用时整段发给模型。不要写密钥</span>
        </label>
        {limit && <p className="conflict" id="skill-limit" role="alert">{limit}。请缩短后再保存。</p>}
      </section>
      <SaveStatus unavailable={unavailable} error={error} busy={busy} />
      {leaving && dirty && <p className="warn">再关一次会放弃当前草稿。</p>}
      <div className="actions">
        <button onClick={dismiss}>{busy ? '关闭' : '取消'}</button>
        <button className="primary" disabled={locked || !!limit || !name || bad || !description.trim() || !body.trim()} onClick={save}>
          <Check />
          保存
        </button>
      </div>
    </Modal>
  )
}

function Edit({ s, task, close, done, unavailable }: Part & { s: Skill }) {
  // 打开时的内容和指纹各记一份：别处改过就不能直接盖掉。
  const [got, set] = useState<SkillReply | null>(null)
  const [text, setText] = useState('')
  const [error, warn] = useState('')
  const [busy, work] = useState(false)
  const [leaving, leave] = useState(false)
  useEffect(() => {
    void askSkills('read', task, { skill: s.id, path: 'SKILL.md' }).then((r) => {
      set(r)
      setText(r.text ?? '')
    })
  }, [])
  const dirty = !!got && text !== (got.text ?? '')
  const locked = busy || !!unavailable
  const dismiss = () => dirty && !leaving ? leave(true) : close()
  const save = async () => {
    work(true)
    const r = await askSkills('save', task, { skill: s.id, text, hash: got!.hash })
    if (!r.error) return done(s.name + ' 已保存。')
    warn(r.error)
    work(false)
  }
  return (
    <Modal title={'编辑 ' + s.name} close={dismiss}>
      {!got ? (
        <p className="muted">正在读取…</p>
      ) : got.error ? (
        <p className="conflict">{got.error}</p>
      ) : got.masked ? (
        <p className="conflict">里面有已保存的密钥，这里显示的是遮住后的内容，不能直接编辑。请用别的编辑器打开 {s.place}/SKILL.md，把密钥删掉。</p>
      ) : (
        <textarea className="mono tall" aria-label="SKILL.md" spellCheck={false} readOnly={locked} value={text} onChange={(e) => { setText(e.target.value); leave(false) }} />
      )}
      <p className="small">开头 --- 之间是名称和用途，名称要和文件夹名一致；下面是发给模型的做法。{s.from ? '这个技能来自 GitHub，更新时会先给你看差异。' : ''}</p>
      <SaveStatus unavailable={unavailable} error={error} busy={busy} />
      {leaving && dirty && <p className="warn">再关一次会放弃当前草稿。</p>}
      <div className="actions">
        <button onClick={dismiss}>{busy ? '关闭' : '取消'}</button>
        <button className="primary" disabled={locked || !dirty || !!got?.masked} onClick={save}>
          <Check />
          保存
        </button>
      </div>
    </Modal>
  )
}

// 导入和安装是同一个流程：先拿到内容给你看，选好再写进 ~/.agents/skills。看到的就是装上的。
function Install({ task, from, close, done, unavailable }: Part & { from: 'local' | 'github' }) {
  const [source, setSource] = useState('')
  const [got, set] = useState<SkillReply | null>(null)
  const [picks, pick] = useState<Set<number>>(new Set())
  const [busy, work] = useState('')
  const [error, warn] = useState('')
  const live = useRef(true)
  // 截短后的路径可能仍有效，却指向另一个目录。按钮和表单回车使用相同判断。
  const tooLong = source.length > 500
  const blocked = !!unavailable || !!busy || (from === 'github' && (tooLong || !source.trim()))
  const look = async () => {
    if (blocked) return
    work(from === 'github' ? '正在从 GitHub 读取…' : '正在选择…')
    warn('')
    const r = await askSkills(from === 'github' ? 'github' : 'pick', task, from === 'github' ? { source: source.trim() } : {})
    if (!live.current) return
    work('')
    if (r.canceled) return close()
    if (r.error) return warn(r.error)
    set(r)
    const fine = (r.items ?? []).flatMap((x, i) => (x.problem ? [] : [i]))
    // 只有一个时直接选上；有很多时让你自己挑。
    pick(new Set(fine.length === 1 ? fine : []))
  }
  useEffect(() => {
    live.current = true
    if (from === 'local') void look()
    return () => {
      live.current = false
    }
  }, [])
  const install = async () => {
    work('正在安装…')
    const r = await askSkills('install', task, { token: got!.token, picks: [...picks] })
    work('')
    if (r.error) return warn(r.error)
    const [ok, bad] = [(r.done ?? []).filter((d) => !d.error), (r.done ?? []).filter((d) => d.error)]
    const text = [ok.length && '已装好 ' + ok.map((d) => d.name).join('、') + '。', r.note, ...bad.map((d) => d.name + ' 没装上：' + d.error)].filter(Boolean).join(' ')
    await done(text, ok[0]?.id)
  }
  const items = got?.items ?? []
  const chosen = items.filter((_, i) => picks.has(i))
  const run = chosen.reduce((n, x) => n + scripts(x.files), 0)
  return (
    <Modal title={from === 'github' ? '从 GitHub 安装' : '导入技能'} close={close}>
      {!got && from === 'github' && (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault()
            if (!blocked) void look()
          }}
        >
          <label className="field">
            仓库
            <input type="text" className="mono" autoFocus readOnly={!!unavailable || !!busy} value={source}
              aria-invalid={tooLong || undefined} aria-describedby={tooLong ? 'skill-source-limit' : undefined}
              placeholder="owner/repo，或 GitHub 上某个文件夹的网址" onChange={(e) => setSource(e.target.value)} />
            {tooLong && <span className="conflict" id="skill-source-limit" role="alert">仓库地址最多 500 个字符，请缩短后再读取。</span>}
            <span className="small">只支持公开仓库。会访问 api.github.com 和 codeload.github.com 下载内容，不带你的账号信息。先给你看，不会直接装。</span>
          </label>
        </form>
      )}
      {!got && from === 'local' && !error && <p className="muted">请在弹出的窗口里选技能文件夹，或 ZIP 压缩包。</p>}
      {got && (
        <>
          <p>
            {got.source ? (
              <>
                <code>{got.source.repo}</code> 的 <code>{got.source.sha.slice(0, 7)}</code> 版本里有 {items.length} 个技能。
              </>
            ) : (
              <>找到 {items.length} 个技能。</>
            )}
            模型会照着技能的内容做事，请只装你信得过的，并先看一遍。
          </p>
          <div className="picks">
            {items.map((x, i) => (
              <Candidate
                key={x.path + i}
                x={x}
                look={(path) => askSkills('peek', task, { token: got.token, item: i, path })}
                on={picks.has(i)}
                flip={() => {
                  const next = new Set(picks)
                  if (!next.delete(i)) next.add(i)
                  pick(next)
                }}
              />
            ))}
          </div>
        </>
      )}
      {busy && (
        <p className="muted" role="status">
          {busy}
        </p>
      )}
      {(unavailable || error) && <p className="conflict">{unavailable || error}</p>}
      <div className="actions">
        {got && <span className="small grow">{chosen.length ? `会写入 ~/.agents/skills${run ? `，包含 ${run} 个脚本，不会自动运行` : ''}` : '勾选要安装的技能'}</span>}
        <button onClick={close}>取消</button>
        {got ? (
          <button className="primary" disabled={!!unavailable || !picks.size || !!busy} onClick={install}>
            <Download />
            安装{picks.size > 1 ? ' ' + picks.size + ' 个' : ''}
          </button>
        ) : (
          <button className="primary" disabled={blocked} onClick={look}>
            {from === 'github' ? <Search /> : <FolderInput />}
            {from === 'github' ? '看看有什么' : '重新选择'}
          </button>
        )}
      </div>
    </Modal>
  )
}
// 一个文件一个文件地看全文：先显示 SKILL.md，点别的文件就换成它。
function Reader({ files, look, first = 'SKILL.md' }: { files: SkillFile[]; look: (path: string) => Promise<SkillReply>; first?: string }) {
  const [path, show] = useState(first)
  const [got, set] = useState<SkillReply | null>(null)
  useEffect(() => {
    let live = true
    set(null)
    void look(path).then((r) => live && set(r))
    return () => {
      live = false
    }
  }, [path])
  return (
    <>
      {files.length > 1 && <Files files={files} open={show} at={path} />}
      <p className="small">
        <code>{path}</code>
        {got?.masked && ' 里面有已保存的密钥，已遮住'}
      </p>
      {!got ? <p className="muted">正在读取…</p> : got.error ? <p className="conflict">{got.error}</p> : <Numbered text={got.text ?? ''} />}
    </>
  )
}
function Candidate({ x, on, flip, look }: { x: SkillItem; on: boolean; flip: () => void; look: (path: string) => Promise<SkillReply> }) {
  const [open, show] = useState(false)
  return (
    <article className={x.problem ? 'off' : ''}>
      <label className="radio">
        <input type="checkbox" checked={on} disabled={!!x.problem} onChange={flip} />
        <code>{x.name}</code>
        <span className="small">{x.files.length} 个文件</span>
        {!!scripts(x.files) && <span className="mark yellow">{scripts(x.files)} 个脚本</span>}
      </label>
      {x.problem ? <p className="conflict">{x.problem}</p> : <p>{x.description}</p>}
      {x.warnings.map((w) => (
        <p className="small" key={w}>
          {w}
        </p>
      ))}
      {!!x.files.length && (
        <details onToggle={(e) => show(e.currentTarget.open)}>
          <summary>看内容和文件</summary>
          {open && <Reader files={x.files} look={look} />}
        </details>
      )}
    </article>
  )
}

const ACTIONS = { create: '新增', modify: '修改', delete: '删除' }
function Update({ s, task, close, done, unavailable }: Part & { s: Skill }) {
  const [got, set] = useState<SkillReply | null>(null)
  const [error, warn] = useState('')
  const [busy, work] = useState(false)
  useEffect(() => {
    let live = true
    void askSkills('check-update', task, { skill: s.id }).then((r) => {
      if (!live) return
      if (r.same) return void done(s.name + ' 已经是最新的。')
      set(r)
    })
    return () => {
      live = false
    }
  }, [])
  const apply = async () => {
    work(true)
    const r = await askSkills('update', task, { token: got!.token })
    if (!r.error) return done(s.name + ' 已更新。原来的一份在 ' + r.kept + '。' + (r.note ?? ''))
    warn(r.error)
    work(false)
  }
  return (
    <Modal title={'更新 ' + s.name} close={close}>
      {!got ? (
        <p className="muted">正在从 GitHub 读取 {s.from?.repo}…</p>
      ) : got.error ? (
        <p className="conflict">{got.error}</p>
      ) : (
        <>
          <p>
            新版本 <code>{got.sha?.slice(0, 7)}</code>，改了 {got.changes?.length} 个文件。{got.touched && <strong>你改过这个技能，更新会换成新版本，你的那一份会另外留着。</strong>}
          </p>
          <div className="picks">
            {got.changes?.map((c) => (
              <article key={c.path}>
                <h3>
                  <code>{c.path}</code>
                  <span className="mark">{ACTIONS[c.action]}</span>
                  {c.script && <span className="mark yellow">脚本</span>}
                </h3>
                <pre className="diff">
                  {diffLines(c.diff).map(([line, kind], i) => (
                    <div className={kind} key={i}>
                      {line || ' '}
                    </div>
                  ))}
                </pre>
                {c.cut && (
                  <details>
                    <summary>改动太长，上面只有前一部分。看新版本全文</summary>
                    <Reader files={[]} first={c.path} look={(path) => askSkills('peek', task, { token: got.token, path })} />
                  </details>
                )}
              </article>
            ))}
          </div>
        </>
      )}
      {(unavailable || error) && <p className="conflict">{unavailable || error}</p>}
      <div className="actions">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!!unavailable || busy || !got?.token} onClick={apply}>
          <RefreshCw />
          换成新版本
        </button>
      </div>
    </Modal>
  )
}

function Export({ s, task, close, done, unavailable }: Part & { s: Skill }) {
  const [got, set] = useState<SkillReply | null>(null)
  const [error, warn] = useState('')
  const [busy, work] = useState(false)
  const check = () => askSkills('export-check', task, { skill: s.id }).then(set)
  useEffect(() => void check(), [])
  const save = async () => {
    work(true)
    warn('')
    // 只导出检查过的那一份。检查之后又变了，就重新检查给你看。
    const r = await askSkills('export', task, { skill: s.id, name: s.name, hash: got!.hash })
    if (r.to) return done('已导出到 ' + r.to + '。')
    if (r.error) {
      warn(r.error)
      await check()
    }
    work(false)
  }
  const stop = !!got?.blocked?.length
  return (
    <Modal title={'分享 ' + s.name} close={close}>
      <p>导出成 ZIP 发给别人，对方在这个页面点“导入”，或解压到自己的 <code>~/.agents/skills</code>。</p>
      <p>想让更多人用，把文件夹放进你自己的 GitHub 公开仓库，对方填“用户名/仓库名”就能安装。</p>
      {!got ? (
        <p className="muted">正在检查有没有不该发出去的内容…</p>
      ) : got.error ? (
        <p className="conflict">{got.error}</p>
      ) : stop ? (
        <>
          <p className="conflict">先处理这些才能导出：</p>
          <ul className="plain">
            {got.blocked!.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </>
      ) : got.personal?.length ? (
        <p className="warn">
          <AlertTriangle /> 这些文件里有你电脑上的个人路径，发出去前看一下：{got.personal.join('、')}
        </p>
      ) : (
        <p className="muted">没有发现已保存的密钥、凭据文件或个人路径。没有在 Corvix 里保存过的密钥认不出来，发出去前请自己再看一眼。</p>
      )}
      {(unavailable || error) && <p className="conflict">{unavailable || error}</p>}
      <div className="actions">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!!unavailable || busy || !got || !!got.error || stop} onClick={save}>
          <FolderOutput />
          导出 ZIP
        </button>
      </div>
    </Modal>
  )
}

function Remove({ s, task, close, done, unavailable }: Part & { s: Skill }) {
  const [error, warn] = useState('')
  const go = async () => {
    const r = await askSkills('remove', task, { skill: s.id })
    if (r.error) return warn(r.error)
    await done(s.name + ' 已移走，放在 ' + r.kept + '，需要时可以搬回来。' + (r.note ?? ''))
  }
  return (
    <Modal title={'移走 ' + s.name} close={close}>
      <p>
        会从 <code>{s.place}</code> 移到 Corvix 的数据目录，不会删除。Codex 等读取这个文件夹的工具也会看不到它。
      </p>
      {(unavailable || error) && <p className="conflict">{unavailable || error}</p>}
      <div className="actions">
        <button onClick={close}>取消</button>
        <button className="red" disabled={!!unavailable} onClick={go}>
          <Trash2 />
          移走
        </button>
      </div>
    </Modal>
  )
}

// ---------- 输入框里选用 ----------

export type Pick = { id: string; name: string }
export type PendingPick = { skill: Pick; bind: string }
export function applyPendingPick(task: string, pending: PendingPick, bind: string) {
  if (!pending.bind || pending.bind !== bind) return false
  pickSkill(task, pending.skill, bind)
  return true
}
// 技能页和输入框共享一份草稿。绑定在选择时记录，不能等发送时再用当前服务补上。
const picked = new Map<string, { bind: string; list: Pick[] }>()
export function draftSkills(task: string, bind: string): Pick[] {
  const entry = picked.get(task)
  return entry?.bind === bind ? entry.list : []
}
export function saveDraftSkills(task: string, bind: string, list: Pick[]) {
  if (bind && list.length) picked.set(task, { bind, list })
  else picked.delete(task)
}
export function pickSkill(task: string, s: Pick, bind: string) {
  const now = draftSkills(task, bind)
  if (!now.some((x) => x.id === s.id)) saveDraftSkills(task, bind, [...now, { id: s.id, name: s.name }].slice(-3))
}
export function SkillChips({ list, drop }: { list: Pick[]; drop?: (id: string) => void }) {
  if (!list.length) return null
  return (
    <div className="chips">
      {list.map((s) => (
        <span className="chip" key={s.id}>
          <code>{s.name}</code>
          {drop && (
            <button aria-label={'不用 ' + s.name} onClick={() => drop(s.id)}>
              <X />
            </button>
          )}
        </span>
      ))}
    </div>
  )
}
export const menuId = (i: number) => 'skill-option-' + i
export function SkillMenu({ list, at, move, pick, full, empty, manage }: { list: Skill[]; at: number; move: (i: number) => void; pick: (s: Skill) => void; full: boolean; empty: boolean; manage: () => void }) {
  const here = useRef<HTMLButtonElement>(null)
  // 要用花括号：新版 Chromium 的 scrollIntoView 返回 Promise，直接返回会被当成清理函数。
  useEffect(() => {
    here.current?.scrollIntoView({ block: 'nearest' })
  }, [at])
  return (
    <div className="skill-menu">
      {full ? (
        <p className="small">一次最多用 3 个技能，先去掉一个。</p>
      ) : empty ? (
        <p className="small">还没有启用的技能。</p>
      ) : (
        <div role="listbox" id="skill-options" aria-label="选用技能">
          {list.map((s, i) => (
            // 用 mousedown 选，输入框不会失去焦点。
            <button
              key={s.id}
              id={menuId(i)}
              ref={i === at ? here : undefined}
              role="option"
              tabIndex={-1}
              aria-selected={i === at}
              onMouseMove={() => i !== at && move(i)}
              onMouseDown={(e) => {
                e.preventDefault()
                pick(s)
              }}
            >
              <code>{s.name}</code>
              <span>{s.description}</span>
              <span className="mark">{originText(s)}</span>
            </button>
          ))}
        </div>
      )}
      <button className="quiet" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={manage}>
        <Sparkles />
        管理 Skills
      </button>
    </div>
  )
}
