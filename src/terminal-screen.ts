import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { windows } from './platform'

export type Screen=ReturnType<typeof screen>
export function screen(host:HTMLElement, session:string, multiline:(text:string)=>void, notice:(msg:string)=>void) {
  const io=(op:string,body:object)=>window.workbench.command({type:'terminal-io',op,session,...body})
  const term=new Terminal({
    cols:90,rows:26,scrollback:1600,fontSize:14,lineHeight:1.22,
    fontFamily:'"SF Mono", Menlo, Consolas, "Microsoft YaHei", monospace',
    theme:{background:'#171921',foreground:'#e6e8f1',cursor:'#b2a0ff',selectionBackground:'#494466',cyan:'#86d7d1'},
    cursorBlink:true,allowProposedApi:false,linkHandler:null,
    ...(windows?{windowsPty:{backend:'conpty' as const}}:{})
  })
  const fit=new FitAddon()
  term.loadAddon(fit)
  // 终端输出只能绘制字符。禁用标题、超链接、剪贴板和图像等带外指令。
  for(const code of [0,1,2,8,52,1337]) term.parser.registerOscHandler(code,()=>true)
  term.open(host)
  term.textarea?.setAttribute('aria-label','终端输入')
  term.onData(text=>{
    if(new TextEncoder().encode(text).byteLength>65536) return notice('输入过长，请分段发送。')
    io('write',{text})
  })
  term.onResize(({cols,rows})=>io('resize',{cols,rows}))
  const fitNow=()=>{
    if(host.clientWidth && host.clientHeight) {
      const d=fit.proposeDimensions()
      if(d)term.resize(Math.max(10,Math.min(500,d.cols)),Math.max(2,Math.min(250,d.rows)))
    }
  }
  const observer=new ResizeObserver(fitNow)
  observer.observe(host)
  const off=window.workbench.onTerminal!(chunk=>{
    if(chunk.id!==session)return
    term.write(chunk.text,()=>io('ack',{offset:chunk.offset}))
  })
  function pasted(e:ClipboardEvent) {
    const text=e.clipboardData?.getData('text/plain') || ''
    e.preventDefault()
    e.stopImmediatePropagation()
    if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text))return notice('粘贴内容包含控制字符，请先移除。')
    if(new TextEncoder().encode(text).byteLength>64000)return notice('粘贴内容过长，请分段发送。')
    notice('')
    if(/[\r\n]/.test(text))multiline(text)
    else term.paste(text)
  }
  host.addEventListener('paste',pasted,true)
  return {
    dimensions:()=>({cols:term.cols,rows:term.rows}),
    focus(){fitNow();term.focus()},
    paste:(text:string)=>term.paste(text),
    dispose(){off();observer.disconnect();host.removeEventListener('paste',pasted,true);term.dispose()}
  }
}
