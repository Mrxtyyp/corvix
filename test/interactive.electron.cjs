// 通过正式渲染器、IPC、调度器和系统 PTY 验证。宿主路径由本测试生成，绝不运行已登录的工具。
const { app } = require('electron')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const { setTimeout: wait } = require('node:timers/promises')
assert.ok(process.argv.some(arg=>/^--cx-test=desktop-[a-zA-Z0-9]+$/.test(arg)))
const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'cx-interactive-')))
const repo=path.join(dir,'demo')
execFileSync('git',['clone','--quiet','--local','--no-hardlinks','--config','core.autocrlf=false','--single-branch',path.resolve(__dirname,'..'),repo])
const gen="import {fixture} from './test/helpers/interactive.mjs'; process.stdout.write(fixture(process.argv[1]))"
process.env.CORVIX_CODEX_PATH=execFileSync('node',['--input-type=module','-e',gen,dir],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'})
assert.equal(path.dirname(process.env.CORVIX_CODEX_PATH),dir)
process.env.CORVIX_CLAUDE_PATH=path.join(dir,'missing.exe')
const url=pathToFileURL(path.resolve(__dirname,'../dist/index.html')).href
const timer=setTimeout(()=>fail(Error('终端桌面测试超时')),70000)
function fail(e){console.error(e);app.exit(1)}
async function exercise(win){
  const wc=win.webContents
  const js=(fn,...args)=>wc.executeJavaScript('('+fn+')(...'+JSON.stringify(args)+')',true)
  async function until(fn,hint){
    for(let n=0;n<180;n++){ if(await fn())return; await wait(60) }
    throw Error('等待失败 · '+hint+' · '+await js(()=>document.body.innerText.slice(-360)))
  }
  const click=label=>until(()=>js(v=>{
    const b=[...document.querySelectorAll('button:enabled')].find(b=>b.getClientRects().length &&
      [b.getAttribute('aria-label'),b.textContent.trim()].includes(v))
    if(b)b.click()
    return !!b
  },label),label)
  const text=v=>until(()=>js(v=>document.body.innerText.includes(v),v),v)
  await click('新建项目对话')
  await js(p=>{
    const el=document.querySelector('[aria-label="文件夹路径"]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,p)
    el.dispatchEvent(new Event('input',{bubbles:true}))
  },repo)
  await click('打开')
  await click('开始对话')
  await click('打开 Codex 交互终端')
  await text('在当前工作树启动 CLI')
  await click('启动 CLI')
  const match=s=>until(()=>js(v=>document.querySelector('.xterm-rows')?.textContent.includes(v),s),s)
  await match('TTY READY')
  const typed=async v=>{
    await js(()=>document.querySelector('.xterm-helper-textarea').focus())
    await wc.insertText(v)
    wc.sendInputEvent({type:'keyDown',keyCode:'Enter'})
    wc.sendInputEvent({type:'keyUp',keyCode:'Enter'})
  }
  await typed('中文输入')
  await match('已收到 · 中文输入')
  const paste=value=>js(text=>{
    const transfer=new DataTransfer()
    transfer.setData('text/plain',text)
    document.querySelector('.xterm-helper-textarea').dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))
  },value)
  await paste('first\nsecond')
  await text('确认粘贴')
  await click('取消')
  assert.equal(await js(()=>document.querySelector('.xterm-rows').textContent.includes('first')),false)
  await paste('中'.repeat(2700)+'长输入完成')
  await match('长输入完成')
  wc.sendInputEvent({type:'keyDown',keyCode:'Enter'})
  wc.sendInputEvent({type:'keyUp',keyCode:'Enter'})
  await until(()=>js(()=>document.querySelector('.xterm-rows').textContent.trimEnd().endsWith('›')),'长粘贴后可继续输入')
  const size=()=>js(()=>document.querySelectorAll('.xterm-rows>div').length)
  const rows=await size()
  win.setContentSize(740,520)
  await until(async()=>await size()<rows,'缩放后行数减少')
  await typed('osc')
  await match('已收到 · osc')
  assert.ok(!win.title.includes('fake title'))
  await click('结束终端')
  await click('继续使用')
  await typed('exit')
  await text('终端已关闭')
  await click('返回聊天')
  await until(()=>js(()=>!document.querySelector('.tty-dialog')),'返回对话')
  assert.equal(await js(()=>document.body.innerText.includes('中文输入')),false)
  console.log('Corvix interactive OK',process.platform,'UTF-8 resize exit')
  clearTimeout(timer)
  app.quit()
}
app.once('browser-window-created',(_,win)=>{
  win.webContents.on('did-finish-load',()=>{if(win.webContents.getURL()===url)exercise(win).catch(fail)})
})
require('../runtime/main.cjs')
