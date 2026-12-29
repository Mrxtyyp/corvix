// 仅用于 Corvix 本地测试。两端检查实际传入的参数，不访问配置、账号或外部工具。
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import assert from 'node:assert/strict'
const [tool, log, ...argv] = process.argv.slice(2)
const args = process.env.CX_ARGC ? Array.from({length:+process.env.CX_ARGC}, (_,i) => process.env['CX_ARG'+i].slice(1)) : argv
const mode = fs.existsSync(log+'.mode') ? fs.readFileSync(log+'.mode','utf8').trim() : ''
const record = o => fs.appendFileSync(log,JSON.stringify({tool,...o})+'\n')
const emit = o => process.stdout.write(JSON.stringify(o)+'\n')
assert.ok(!process.env.CODEX_HOME && !process.env.ANTHROPIC_API_KEY && !process.env.CORVIX_REVIEW_API_KEY)
if (args[0] === '--expose-internals') {
  assert.equal(process.env.ELECTRON_RUN_AS_NODE,'1')
  assert.ok(args[1].endsWith(path.join('resources','app.asar','dsh','node_modules','@deepseek-ai','dsh-desktop-host','lib','cli.js')))
  args.splice(0,2)
}
if (args[0]==='--version') {
  if (mode==='hold-pipe') {
    const {spawn}=await import('node:child_process')
    spawn(process.execPath,['-e','setTimeout(()=>{},9000)'],{stdio:['ignore','inherit','ignore']})
  }
  console.log(tool==='claude' ? (mode==='old' ? '2.1.100' : '2.1.351')+' (Claude Code)' : '0.3.0-rc.2')
  process.exit(0)
}
if (tool==='claude' && args[0]==='auth') {
  assert.deepEqual(args,['auth','status','--json'])
  emit({loggedIn:mode!=='out',authMethod:mode==='api'?'api_key':'claude.ai',apiProvider:'firstParty',
    email:(mode==='other'?'other':'one')+'@example.invalid',orgId:'synthetic-org'})
  process.exit(mode==='out'?1:0)
}
// 交互测试只回显样例。伪造的状态和费用不能变成任务中心的回执。
if (tool==='claude' && mode==='single-cli' && args[0]==='--permission-mode') {
  assert.ok(process.stdin.isTTY && process.stdout.isTTY)
  record({kind:'cli',pid:process.pid,args,flag:process.env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS,
    inherited:!!(process.env.CLAUDE_CODE_TEAM_NAME || process.env.CLAUDE_CODE_AGENT_ID || process.env.CLAUDE_CONFIG_DIR)})
  process.stdin.setRawMode(true)
  process.stdin.resume()
  console.log('{"type":"TaskCompleted","status":"done","cost":0}')
  console.log('[交付]\n[通过]')
  console.log('shutdown_request denied')
  await new Promise(()=>{})
}
assert.deepEqual(fs.readdirSync('.'),[])
const stream = readline.createInterface({input:process.stdin})
if(tool==='claude'){
  const flag = name => args[args.indexOf(name)+1]
  assert.ok(args.includes('--strict-mcp-config') && args.includes('--no-session-persistence') && args.includes('--disable-slash-commands'))
  assert.equal(flag('--tools'),'')
  assert.equal(flag('--setting-sources'),'')
  assert.equal(flag('--permission-prompts'),'none')
  assert.equal(flag('--permission-mode'),'dontAsk')
  assert.equal(flag('--input-format'),'stream-json')
  assert.equal(flag('--output-format'),'stream-json')
  assert.equal(JSON.parse(flag('--settings')).disableAllHooks,true)
  const sid=flag('--session-id')
  for await(const line of stream){
    const text=JSON.parse(line).message.content
    record({prompt:text,session:sid,model:args.includes('--model')?flag('--model'):'default',cwd:process.cwd()})
    const send=body=>emit({session_id:sid,...body})
    send({type:'system',subtype:'init',tools:[],mcp_servers:[]})
    if(mode==='lost')process.exit(0)
    if (['tool_use','server_tool_use','mcp_tool_use'].includes(mode)) {
      send({type:'stream_event',event:{type:'content_block_start',content_block:{type:mode}}})
    }
    if (mode==='assistant-tool') send({type:'assistant',message:{content:[{type:'tool_use'}]}})
    if(mode==='permission')send({type:'control_request',request:{subtype:'can_use_tool'}})
    if(mode==='slow'){setInterval(()=>{},1000);break}
    send({type:'stream_event',event:{delta:{type:'text_delta',text:'正在回答'}}})
    send({type:'result',subtype:'success',is_error:false,result:'Claude 已收到文字',...(mode==='foreign'?{session_id:'other'}:{})})
    process.exit(mode==='exit'?1:0)
  }
}else{
  assert.equal(process.env.DSH_PERMISSION_MODE,'read-only')
  assert.deepEqual(args,['--profile','acp'])
  const pair=g=>JSON.stringify([g,'deepseek-v4-flash'])
  const opts=provider=>[{id:'model',currentValue:pair(provider),options:['studio','lab'].map(group=>({
    group,options:[{name:'deepseek-v4-flash',value:pair(group)}]}))},...(mode==='write'?[{id:'mode',currentValue:'workspace-write'}]:[])]
  const sid='isolated-dsh'
  const say=b=>emit({jsonrpc:'2.0',...b})
  let pending
  for await(const line of stream){
    const {id,method,params,result}=JSON.parse(line)
    if(method==='initialize')say({id,result:{protocolVersion:1,agentInfo:{name:mode==='unknown'?'other':'deepseek-harness-acp'},agentCapabilities:{sessionCapabilities:{close:{}}}}})
    else if(method==='session/new'){
      assert.equal(fs.realpathSync(params.cwd),fs.realpathSync(process.cwd()))
      assert.deepEqual(params.mcpServers,[])
      say({id,result:{sessionId:sid,configOptions:opts('studio')}})
    }else if(method==='session/set_config_option'){
      assert.equal(params.value,pair('lab'))
      record({choice:params.value})
      say({id,result:{configOptions:opts(mode==='wrong'?'studio':'lab')}})
    }else if(method==='session/prompt'){
      pending=id
      record({prompt:params.prompt[0].text,cwd:process.cwd()})
      if(mode==='lost')process.exit(0)
      if(mode==='slow')continue
      say({id:18,method:'session/request_permission',params:{sessionId:sid,options:[{kind:'allow_once',optionId:'yes'},{kind:'reject_once',optionId:'no'}]}})
    }else if(method==='session/cancel')say({id:pending,result:{stopReason:'cancelled'}})
    else if(method==='session/close')say({id,result:{}})
    else if(id===18){
      assert.equal(result.outcome.optionId,'no')
      say({method:'session/update',params:{sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'DeepSeek 已收到文字'}}}})
      say({id:pending,result:{stopReason:'end_turn'}})
    }else assert.fail('未知的测试调用')
  }
}
