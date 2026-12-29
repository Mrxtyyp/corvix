import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, SquareTerminal, X } from 'lucide-react'
import type { Command, Data, Settings, TerminalView } from './model'
import { catalog, cliName } from './model-picker'
import type { Screen } from './terminal-screen'
import './interactive.css'

export function TerminalButton({data,role,send,disabled}:{
  data:Data; role?:Settings['executor']; send:Command; disabled:boolean
}) {
  if (!data.settings || role?.kind !== 'cli' || !data.chatTarget?.ok ||
      data.chatTarget.kind !== role.tool || !['codex','claude','agy'].includes(role.tool)) return null
  // 老版本对话仅存路径，与调度器使用相同的主、备入口解析规则。
  const entry = catalog(data.settings).find(c=>c.tool===role.tool &&
    (role.cliId ? c.id===role.cliId : (c.path || '')===(role.path || '')))
  if (!entry || entry.disabled || (entry.tool !== 'codex' && !entry.link)) return null
  const busy=data.settings.cliBusy?.[entry.id]
  return <button type="button" className="open-terminal" aria-label={'打开 ' + cliName(role.tool) + ' 交互终端'}
    disabled={disabled || !!busy || !!data.settings.detectingCli || !!data.settings.connecting}
    title={busy || '在当前工作树打开独立 CLI'} onClick={()=>send('terminal',{action:'prepare'})}>
    <SquareTerminal size={15}/>CLI
  </button>
}

export function TerminalDialog({state, send, error}:{state:TerminalView; send:Command; error?:string}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const host=useRef<HTMLDivElement>(null)
  const term=useRef<Screen | null>(null)
  const [ready,setReady]=useState(false)
  const [message,notice]=useState('')
  const [confirm,ask]=useState(false)
  const [paste,setPaste]=useState('')
  const {phase,id}=state
  const preview=phase==='preview'
  const running=phase==='running'
  const stopping=phase==='stopping'
  const name=cliName(state.tool)
  const close=()=>send('terminal',{action:'close',session:id})
  const back=()=>running?ask(true):close()
  useEffect(()=>{
    dialog.current?.showModal()
    let disposed=false
    import('./terminal-screen').then(({screen})=>{
      if (disposed) return
      term.current=screen(host.current!,id,setPaste,notice)
      setReady(true)
    }).catch(()=>notice('无法加载终端，请返回聊天并重开客户端。'))
    return ()=>{disposed=true;term.current?.dispose();term.current=null}
  },[id])
  useEffect(()=>{
    if (running && !confirm && !paste) term.current?.focus()
  },[running,confirm,paste])
  function start() {
    if(!term.current) return
    setReady(false)
    send('terminal',{action:'start',session:id,confirm:true,...term.current.dimensions()})
  }
  const status=running?'运行中':stopping?'正在退出…':phase==='ended'?'已退出':'启动失败或异常退出'
  return <dialog ref={dialog} aria-label={name+' 交互终端'} className={'tty-dialog '+(preview?'tty-preview':'tty-live')}
    onCancel={e=>{e.preventDefault();if(preview || (!running && !stopping))close();else{ask(false);setPaste('')}}}>
    <div className="tty-title">
      <SquareTerminal size={19}/><h2>{name}</h2><span className="tty-model">{state.model || '工具默认模型'}</span>
      {!preview && <small data-live={running}>{status}</small>}
      <button className="end quiet" disabled={stopping} onClick={back} aria-label="返回聊天">
        {preview?<X/>:<><ArrowLeft size={15}/>返回聊天</>}
      </button>
    </div>
    {preview && <section>
      <h3>在当前工作树启动 CLI？</h3>
      <dl><dt>程序</dt><dd>{state.bin}</dd><dt>目录</dt><dd>{state.cwd}</dd></dl>
      <p>工具使用自己的登录和权限，可能读写文件、联网并产生费用。请确认你信任此程序和项目。</p>
      <p>不会带入聊天记录或已有批准。关闭后 Corvix 不保留终端内容，工具自身可能留存记录。</p>
      <div className="row actions"><button className="end" onClick={close}>取消</button>
        <button className="primary" disabled={!ready || !!error} onClick={start}>启动 CLI <ChevronRight size={14}/></button>
      </div>
    </section>}
    <div className="tty-screen" ref={host} hidden={preview}/>
    {(message || error) && <p className="tty-error" role="alert">{message || error}</p>}
    {!preview && <div className="tty-foot">
      {running && confirm ? <><span>结束本次终端并返回聊天？已发出的请求可能仍会计费。</span>
        <button onClick={()=>ask(false)}>继续使用</button><button className="primary" onClick={close}>结束终端</button></>
      : running && paste ? <><span>粘贴 {paste.split(/\r\n|\r|\n/).length} 行文字可能直接执行命令。</span>
        <button onClick={()=>setPaste('')}>取消</button><button onClick={()=>{term.current?.paste(paste);setPaste('')}}>确认粘贴</button></>
      : <><span title={state.cwd}>{running ? state.project+' · 独立工作树' : stopping ? '等待程序退出' :
        phase==='failed' ? '请检查工具安装和登录状态。不会自动重启。' : '终端已关闭，工作树中的修改已保留。'}</span>
        {running && <button onClick={back}>结束终端</button>}</>}
    </div>}
  </dialog>
}
