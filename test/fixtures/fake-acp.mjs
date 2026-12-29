// 标准流替身只认识本地测试使用的 ACP 消息。凭据和真实服务均不可用。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
const [log, ...args] = process.argv.slice(2)
if (args[0] === '--version') { console.log('1.5.32-test'); process.exit(0) }
assert.deepEqual(args, ['acp', '--sandbox', '--include-default-customizations=false', '--disable-telemetry'])
assert.ok(!process.env.CODEX_HOME && !process.env.CORVIX_REVIEW_API_KEY)
const sid = 'acp-session-test'
let q, held, mode = fs.existsSync(log + '.mode') ? fs.readFileSync(log + '.mode','utf8') : ''
const write = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg })+'\n')
const chunk = (text, sessionId=sid) => write({method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
const ids = ['demo-a', 'demo-b']
const opts = (m = ids[0]) => [
  { id:'model', currentValue:m, options:ids.map(value=>({value})) },
  { id:'mode', currentValue:mode === 'auto' ? 'auto' : 'default' },
]
const stream = readline.createInterface({input:process.stdin})
for await (const line of stream) {
  const msg = JSON.parse(line)
  const { id, method, params } = msg
  fs.appendFileSync(log,JSON.stringify(msg)+'\n')
  if ((mode==='hang-connect' && method==='initialize') || (mode==='hang-turn' && method==='session/prompt')) {
    // 模拟不转交信号的包装脚本和继承管道的孙进程。安全定时器避免失败时无限残留。
    const script = "process.on('SIGTERM',()=>{});require('fs').writeFileSync(process.argv[1],JSON.stringify({pid:process.pid,dir:process.cwd()}));setTimeout(()=>process.exit(),20000)"
    spawn(process.execPath,['-e',script,log+'.inner'],{stdio:['ignore','inherit','ignore']})
    process.on('SIGTERM',()=>{})
    setTimeout(()=>process.exit(),20000)
    break
  }
  if (method==='initialize') {
    assert.deepEqual(params.clientCapabilities,{})
    write({id,result:{protocolVersion:mode==='protocol'?2:1,agentCapabilities:{sessionCapabilities:{close:{}}}}})
  } else if (method==='session/new') {
    assert.deepEqual(params.mcpServers,[])
    assert.equal(fs.realpathSync(params.cwd),fs.realpathSync(process.cwd()))
    assert.deepEqual(fs.readdirSync('.'),[])
    if (mode==='auth') write({id,error:{code:-32000,message:'auth required /private/stub'}})
    else write({id,result:{sessionId:sid, configOptions:opts()}})
  } else if (method==='session/set_config_option') {
    assert.equal(params.configId,'model')
    write({id,result: mode==='elevate'
      ? {configOptions:opts(params.value).slice(0,1),modes:{currentModeId:'auto'}}
      : {configOptions:opts(mode==='wrong'?'demo-a':params.value)}})
  } else if (method==='session/close') write({id,result:{}})
  else if (method==='session/cancel') {
    assert.equal(params.sessionId,sid)
    write({id:q,result:{stopReason:'cancelled'}})
  } else if (method==='session/prompt') {
    assert.equal(params.sessionId,sid)
    assert.equal(params.prompt.length,1)
    q = id
    const text=params.prompt[0].text
    if (text.endsWith('断线')) process.exit(0)
    if (text.endsWith('错误帧')) { console.log('broken');continue }
    if (text.endsWith('等待')) { chunk('请稍等');continue }
    if (text.endsWith('失败')) { write({id,error:{code:-1,message:'private-error-token'}});continue }
    chunk('其他会话不能混入', 'wrong-id')
    if (text.endsWith('权限')) {
      held=true
      write({id:88,method:'session/request_permission',params:{sessionId:sid,toolCall:{toolCallId:'t'},options:[
        {kind:'allow_once',optionId:'ok'},{kind:'reject_once',optionId:'deny'}]}})
      continue
    }
    chunk('已收到')
    chunk('文字')
    write({id:q,result:{stopReason:'end_turn'}})
  } else if(held && id===88) {
    assert.equal(msg.result.outcome.optionId,'deny')
    chunk('未执行')
    write({id:q,result:{stopReason:'end_turn'}})
  } else assert.fail('意外调用')
}
