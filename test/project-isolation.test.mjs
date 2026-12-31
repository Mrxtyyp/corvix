// 只传合成材料到回环替身。窗口可见的任务索引不等同于当前对话、交接材料或实际发出的请求。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { call, idle, items, say } from './helpers/chat.mjs'
import { waitPending, decideOn } from './helpers/agent.mjs'
import { alive, git, until } from './helpers/harness.mjs'
import { ask, find } from './helpers/skills.mjs'
import { pair, select } from './helpers/project-isolation.mjs'

const absent = (data, marker) => assert.ok(!JSON.stringify(data).includes(marker), '出现另一项目或未选材料')
const clean = (...rows) => rows.forEach(row => assert.equal(git(row.source, 'status', '--porcelain'), ''))
const nextTurn = (w, action, fields, error) => w.command('next-turn', {
  queueRev:w.task().queueRev ?? 0, action, ...fields,
}, error)

test('同名仓库与同名技能：各自启用，按需读取各自附件，重启后反向接续', async t => {
  const { a, b, h, w, seen } = await pair(t, (body, n) => {
    if (n === 1 || n === 3) return call('read_skill_file', { skill:'audit', path:'refs/columns.md' })
    return { content:n === 2 ? '青柠已核对' : n === 4 ? '蓝莓已核对' : '收到' }
  }, { skills:true })
  let first
  for (const [row, other] of [[a,b],[b,a]]) {
    await select(w,row)
    const skill = await find(w, 'audit')
    assert.equal(skill.origin,'project')
    assert.equal(skill.enabled,false)
    const before = seen.length
    if (first) {
      assert.notEqual(skill.id,first)
      await w.command('chat-send', {text:'不应发出', bind:w.data.chatTarget.bind, skills:[first]}, /重新选择/)
      assert.equal(seen.length,before)
    } else first = skill.id
    await ask(w, 'toggle', {skill:skill.id, hash:skill.hash, on:true})
    assert.equal((await find(w,'audit')).enabled,true)
    await say(w, row.tag+'第一问', {skills:[skill.id]})
    const calls = seen.slice(before)
    assert.equal(calls.length,2)
    assert.ok(JSON.stringify(calls[0].messages).includes(row.tag+'专用核对步骤'))
    absent(calls[0],'附件内容')
    const tool = calls[1].messages.find(m=>m.role==='tool')
    assert.equal(JSON.parse(tool.content).content,row.tag+'附件内容')
    absent(calls,other.tag)
    absent(w.data.chat,other.tag)
  }
  await w.close()
  const restored=h.launch()
  await restored.ready()
  assert.equal(seen.length,4)
  for (const [row,other] of [[b,a],[a,b]]) {
    await select(restored,row)
    assert.equal(restored.task().repo.source,row.source)
    // 工具调用本身有一条无正文的助手记录，随后才是最终答复。
    assert.deepEqual(items(restored,'assistant').map(x=>x.text),['',row.tag+'已核对'])
    absent(restored.data.chat,other.tag)
    await say(restored,'只接着上轮说')
    const history=JSON.stringify(seen.at(-1).messages)
    assert.ok(history.includes(row.tag+'第一问') && history.includes(row.tag+'已核对'))
    absent(history,other.tag)
    absent(history,'不应发出')
  }
  assert.equal(seen.length,6)
  clean(a,b)
})

test('暂存消息仅对当前项目展示，过期预览和取消不发送，重启不自动消费', async t => {
  const { a,b,w,h,seen }=await pair(t,()=>({content:'收到'}))
  await nextTurn(w,'add',{text:a.tag+'暂存'})
  const item=w.task().nextMessages[0].id
  await nextTurn(w,'prepare',{item})
  const preview=w.data.nextPreview.id
  await select(w,b)
  assert.ok(!w.data.nextPreview)
  assert.equal(w.data.tasks.find(x=>x.id===a.id).nextMessages,undefined)
  await nextTurn(w,'add',{text:b.tag+'暂存'})
  const other=w.task().nextMessages[0].id
  await nextTurn(w,'approve',{item,preview,confirm:true},/按队列顺序预览/)
  await nextTurn(w,'approve',{item:other,preview,confirm:true},/待发预览已失效/)
  await nextTurn(w,'prepare',{item:other})
  const cancel=w.data.nextPreview.id
  await nextTurn(w,'cancel',{preview:cancel})
  await nextTurn(w,'approve',{item:other,preview:cancel,confirm:true},/失效/)
  await w.close()
  const restored=h.launch()
  await restored.ready()
  for(const row of [a,b]) {
    await select(restored,row)
    assert.deepEqual(restored.task().nextMessages.map(m=>m.text),[row.tag+'暂存'])
    assert.ok(!restored.data.nextPreview)
  }
  assert.equal(seen.length,0)
  await nextTurn(restored,'prepare',{item:other})
  await nextTurn(restored,'approve',{item:other,preview:restored.data.nextPreview.id,confirm:true})
  await idle(restored)
  assert.equal(seen.length,1)
  absent(seen,a.tag)
  assert.equal(seen[0].messages.at(-1).content,b.tag+'暂存')
  await select(restored,a)
  assert.equal(restored.task().nextMessages[0].id,item)
  assert.equal(items(restored,'user').length,0)
})

test('两个同名补丁同时等待：旧审批不能作用到另一任务，批准和拒绝分别落盘与留痕', async t => {
  const { a,b,w,h,seen }=await pair(t,body=>{
    const last=body.messages.at(-1)
    return last.role==='user' ? call('propose_patch',{summary:'生成核对记录',files:[
      {path:'notes.txt',action:'create',content:last.content},
    ]}) : {content:'已收到决定'}
  })
  const begin=async row=>{
    await select(w,row)
    await w.command('chat-access',{access:'write'})
    await w.command('chat-send',{text:row.tag+'补丁'})
    await waitPending(w,'patch')
    const op=w.task().op
    return {op:op.id,generation:op.generation,pending:op.pending.id,decision:'approve'}
  }
  const first=await begin(a)
  const second=await begin(b)
  assert.notEqual(first.pending,second.pending)
  await w.command('agent-decide',first,/占用已改变/)
  await w.command('agent-decide',{...second,pending:first.pending},/失效/)
  assert.equal(seen.length,2)
  assert.equal(w.task().op.pending.id,second.pending)
  for(const row of [a,b]) assert.ok(!fs.existsSync(path.join(row.dir,'notes.txt')))
  await decideOn(w,'reject')
  await idle(w)
  await select(w,a)
  assert.equal(w.task().op.pending.id,first.pending)
  await decideOn(w,'approve')
  await idle(w)
  assert.equal(seen.length,4)
  assert.equal(fs.readFileSync(path.join(a.dir,'notes.txt'),'utf8'),a.tag+'补丁')
  assert.ok(!fs.existsSync(path.join(b.dir,'notes.txt')))
  absent([seen[0],seen[3]],b.tag)
  absent([seen[1],seen[2]],a.tag)
  await w.close()
  const restored=h.launch()
  await restored.ready()
  for (const [row,id,approved] of [[a,first.pending,true],[b,second.pending,false]]) {
    await select(restored,row)
    const records=restored.task().operations.flatMap(op=>op.decisions??[])
    assert.deepEqual(records.map(d=>[d.id,d.approved]),[[id,approved]])
    assert.ok(!restored.task().op)
  }
  assert.equal(seen.length,4)
  clean(a,b)
})

// 这里只登记回环服务的模拟接收方，不会启动 CLI、真实智能体或外部服务。
async function receiver(w, profile, name, directory='') {
  await w.command('agent-profile',{action:'save',profile:{
    name, directory, prompt:name+'核对清单', access:'read', commands:false, skills:[],
    executor:{kind:'api',profile,model:'chat-m'},
  }})
  const {id,rev}=w.data.agents.find(a=>a.name===name)
  return {id,rev}
}
const hand = (w,action,more={},error) => w.command('handoff',{action,...more},error)
const record = w => w.data.handoff.records[0]
async function packet(w,note,ids=[],error) {
  const {rev,targets:[target]}=w.data.handoff
  await hand(w,'prepare',{sourceRev:rev,ids,note,agentId:target.id,agentRev:target.rev,bind:target.bind},error)
  return w.data.handoff.preview
}

test('交接材料跟随来源：切换、取消、晚到答复和部分交回均不会带到另一项目', async t=>{
  const gate=Promise.withResolvers()
  const {w,h,a,b,profile,seen,mock}=await pair(t,body=>body.tools?{content:'私有答复'}:gate.promise)
  await receiver(w,profile,'合成复核岗')
  await say(w,a.tag+'私有对话')
  fs.writeFileSync(path.join(a.dir,'columns.md'),'禁止外发的文件正文')
  fs.writeFileSync(path.join(b.dir,'store.md'),'另一仓库的文件正文')
  await hand(w,'open')
  const chosen=w.data.handoff.rows.find(r=>r.group==='file' && r.text.includes('columns.md'))
  assert.ok(chosen)
  const old=await packet(w,'未确认的说明',[chosen.id])
  await select(w,b)
  assert.ok(!w.data.handoff)
  await hand(w,'open')
  assert.equal(w.data.handoff.task,b.id)
  assert.ok(w.data.handoff.rows.some(r=>r.text.includes('store.md')))
  absent(w.data.handoff.rows,'columns.md')
  await hand(w,'approve',{preview:old.id},/预览已失效/)
  await packet(w,'错误来源',[chosen.id],/材料|选择|清单|变化/)
  const canceled=await packet(w,b.tag+'取消样例')
  await hand(w,'cancel',{preview:canceled.id})
  await hand(w,'approve',{preview:canceled.id},/预览已失效/)
  assert.equal(seen.length,1)
  await select(w,a)
  await hand(w,'open')
  const draft=await packet(w,'只检查指定列',[chosen.id])
  await hand(w,'approve',{preview:draft.id})
  try {
    await until(()=>seen.length===2)
    assert.equal(mock.requests.at(-1).body,draft.body)
    assert.ok(draft.body.includes('columns.md'))
    for(const word of [a.tag,b.tag,'私有答复','文件正文','store.md',a.source,a.dir,b.source,b.dir]) absent(draft.body,word)
    await select(w,b)
    await hand(w,'open')
    assert.equal(w.data.handoff.total,0)
  } finally {gate.resolve({content:'核对列顺序\n另有未选建议'})}
  await until(()=>w.data.tasks.find(x=>x.id===a.id).handoffStatus==='ready')
  assert.equal(w.data.handoff.total,0)
  absent(w.data.chat,'核对列顺序')
  absent(w.data.handoff,'核对列顺序')
  await select(w,a)
  await hand(w,'open')
  assert.equal(record(w).status,'ready')
  const reply=w.data.handoff.rows.find(r=>r.text==='核对列顺序')
  await hand(w,'prepare',{sourceRev:w.data.handoff.rev,ids:[reply.id],record:draft.id,note:''})
  await hand(w,'approve',{preview:w.data.handoff.preview.id})
  assert.equal(record(w).result.text,'核对列顺序')
  assert.equal(seen.length,2)
  await w.close()
  const restored=h.launch()
  await restored.ready()
  for (const row of [b,a]) {
    await select(restored,row)
    await hand(restored,'open')
    assert.equal(restored.data.handoff.total,row===a?1:0)
    if (row===a) assert.equal(record(restored).result.text,'核对列顺序')
    await hand(restored,'close')
    await say(restored,'普通追问')
    absent(seen.at(-1),'核对列顺序')
    absent(seen.at(-1),'未选建议')
    if(row===b)absent(seen.at(-1),a.tag)
  }
  assert.equal(seen.length,4)
  clean(a,b)
})

test('并行咨询只接收本项目岗位和独立岗位，切换后迟到的两份答复仅回到原对话', async t=>{
  const gate=Promise.withResolvers()
  const {a,b,w,profile,seen}=await pair(t,async body=>{
    if(body.tools)return {content:'正常答复'}
    await gate.promise
    return {content:body.messages[0].content.includes('模拟测试')?'合成测试意见':'合成架构意见'}
  })
  const qa=await receiver(w,profile,'模拟测试',a.source)
  const arch=await receiver(w,profile,'模拟架构')
  const other=await receiver(w,profile,'门店验收',b.source)
  const prepare=(agents,error)=>w.command('consult',{action:'prepare',agents,text:a.tag+'列顺序如何核对'},error)
  const approve=(preview,error)=>w.command('consult',{action:'approve',preview,confirm:true},error)
  await prepare([qa,other],/其他项目/)
  await prepare([qa,arch])
  const old=w.data.consult.id
  await select(w,b)
  assert.ok(!w.data.consult)
  await approve(old,/失效/)
  assert.equal(seen.length,0)
  await select(w,a)
  await prepare([qa,arch])
  const draft=w.data.consult
  assert.deepEqual(draft.packets.map(x=>x.agentId),[qa.id,arch.id])
  await approve(draft.id)
  try {
    await until(()=>seen.length===2)
    for(const p of draft.packets) assert.equal(seen.filter(r=>JSON.stringify(r)===p.body).length,1)
    absent(seen,'门店验收')
    await select(w,b)
  } finally {gate.resolve()}
  await until(()=>w.data.tasks.find(x=>x.id===a.id).consults[0].items.every(i=>i.status==='ready'))
  assert.ok(!w.data.tasks.find(x=>x.id===b.id).consults?.length)
  absent(w.data.chat,'合成测试意见')
  absent(w.data.chat,'合成架构意见')
  await say(w,b.tag+'下一问')
  assert.equal(seen.length,3)
  for(const token of [a.tag,'合成测试意见','合成架构意见']) absent(seen.at(-1),token)
  await select(w,a)
  const batch=w.data.chat.items.find(x=>x.consult).consult
  assert.deepEqual(batch.items.map(i=>i.summary).sort(),['合成测试意见','合成架构意见'].sort())
  await say(w,'不带入咨询答复')
  assert.equal(seen.length,4)
  for(const token of [b.tag,'合成测试意见','合成架构意见']) absent(seen.at(-1),token)
})

test('甲交接在途时切到乙并重启：乙可继续，甲保留未知，旧批准和核实归档不重投', async t=>{
  const gate=Promise.withResolvers()
  const {a,b,h,w,profile,seen}=await pair(t,body=>body.tools?{content:'乙已收到'}:gate.promise)
  await receiver(w,profile,'合成接手岗')
  await hand(w,'open')
  const draft=await packet(w,a.tag+'等待答复')
  await hand(w,'approve',{preview:draft.id})
  try {
    await until(()=>seen.length===1)
    assert.equal(record(w).status,'sending')
    await select(w,b)
    await w.close()
    const next=h.launch()
    await next.ready()
    await select(next,b)
    await hand(next,'open')
    assert.equal(next.data.handoff.total,0)
    await hand(next,'archive',{record:draft.id,confirm:true},/无法结束/)
    await hand(next,'close')
    assert.equal(seen.length,1)
    await say(next,b.tag+'恢复后提问')
    absent(seen[1],a.tag)
    await select(next,a)
    await hand(next,'open')
    assert.equal(record(next).status,'unknown')
    assert.ok(!next.data.handoff.preview)
    await hand(next,'approve',{preview:draft.id},/预览已失效/)
    await packet(next,'不该重发',[],/先核实/)
    await hand(next,'archive',{record:draft.id,confirm:true})
    assert.equal(record(next).previous,'unknown')
    assert.equal(record(next).status,'archived')
    assert.equal(seen.length,2)
  } finally {gate.resolve({content:'无效的迟到消息'})}
})

test('待审批期间重启，核实前后均不复用旧决定，也不自动发送另一项目的队首', async t=>{
  const {a,b,h,w,seen}=await pair(t,()=>call('propose_patch',{
    summary:'未批准的补丁',files:[{path:'pending.md',action:'create',content:'尚未获准'}],
  }))
  await select(w,b)
  await nextTurn(w,'add',{text:b.tag+'等待确认'})
  await select(w,a)
  await w.command('chat-access',{access:'write'})
  await w.command('chat-send',{text:a.tag+'等批准'})
  await waitPending(w,'patch')
  const {pid,id:op,generation,pending}=w.task().op
  const stale={op,generation,pending:pending.id,decision:'approve'}
  await w.close()
  await until(()=>!alive(pid))
  const next=h.launch()
  await next.ready()
  await select(next,b)
  await next.command('agent-decide',stale,/占用已改变/)
  assert.equal(next.task().nextMessages[0].text,b.tag+'等待确认')
  assert.ok(!next.data.chat.retry)
  await select(next,a)
  await next.command('agent-decide',stale,/不在运行|已失效|占用已改变/)
  if(next.task().op) await next.command('verify')
  await idle(next)
  assert.equal(next.data.chat.retry,true)
  await next.command('agent-decide',stale,/占用已改变/)
  assert.equal(next.task().operations.length,1)
  assert.ok(!next.task().operations[0].decisions?.length)
  await select(next,b)
  assert.equal(next.task().operations.length,0)
  assert.equal(next.task().nextMessages[0].text,b.tag+'等待确认')
  assert.equal(seen.length,1)
  absent(seen,b.tag)
  for (const row of [a,b]) assert.ok(!fs.existsSync(path.join(row.dir,'pending.md')))
  clean(a,b)
})

test('甲的答复在乙的会话中到达：只更新甲，乙的下一轮消息不被消费', async t=>{
  const gate=Promise.withResolvers()
  const {a,b,w,seen}=await pair(t,(_,n)=>n===1 ? gate.promise : {content:'蓝莓已完成'})
  try {
    await w.command('chat-send',{text:a.tag+'异步提问'})
    await until(()=>seen.length===1)
    await select(w,b)
    await say(w,b.tag+'独立问题')
    await nextTurn(w,'add',{text:b.tag+'保留在下一轮'})
    assert.equal(seen.length,2)
    absent(seen[1],a.tag)
  } finally {gate.resolve({content:'青柠迟到答复'})}
  await until(()=>!w.data.tasks.find(x=>x.id===a.id).op)
  assert.equal(w.data.chat.task,b.id)
  absent(w.data.chat,a.tag)
  assert.equal(w.task().nextMessages[0].text,b.tag+'保留在下一轮')
  await select(w,a)
  assert.equal(items(w,'assistant').at(-1).text,'青柠迟到答复')
  absent(w.data.chat,b.tag)
  await select(w,b)
  assert.equal(items(w,'assistant').at(-1).text,'蓝莓已完成')
  assert.equal(seen.length,2)
})
