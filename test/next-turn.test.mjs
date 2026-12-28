import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { openChat, idle } from './helpers/chat.mjs'
import { until } from './helpers/harness.mjs'

function queue(w, action, fields = {}, error) {
  return w.command('next-turn', { action, queueRev: w.task().queueRev ?? 0, ...fields }, error)
}
const head = w => w.task().nextMessages[0].id
const prepare = async w => {
  await queue(w, 'prepare', { item:head(w) })
  return w.data.nextPreview
}
const approve = (w,p,error) => queue(w,'approve',{ item:p.item,preview:p.id,confirm:true },error)

test('下一轮与插话分开，在途暂存、修改、撤回、换序均不接触模型，结束后手动确认只发第一条', async t => {
  const held = Promise.withResolvers()
  const {w,seen} = await openChat(t, (_,n) => n === 1 ? held.promise : {content:'收到'})
  try {
    await w.command('chat-send',{text:'第一轮'})
    await until(()=>seen.length === 1)
    await queue(w,'add',{text:'第二轮'})
    await queue(w,'add',{text:'第三轮'})
    await queue(w,'add',{text:'撤回我'})
    const [a,b,c] = w.task().nextMessages
    assert.ok(!w.task().op.queued)
    await queue(w,'prepare',{item:a.id},/当前轮/)
    await queue(w,'move',{item:b.id,by:-1})
    await queue(w,'edit',{item:b.id,text:'优先消息'})
    await queue(w,'remove',{item:c.id})
    assert.deepEqual(w.task().nextMessages.map(x=>x.text),['优先消息','第二轮'])
    assert.equal(seen.length,1)
  } finally { held.resolve({content:'已结束'}) }
  await idle(w)
  assert.equal(seen.length,1)
  const p = await prepare(w)
  assert.equal(p.text,'优先消息')
  assert.equal(p.access,'read')
  assert.equal(p.billing,'自备 API')
  assert.equal(p.model,'chat-m')
  await queue(w,'cancel',{preview:p.id})
  await approve(w,p,/失效/)
  const next = await prepare(w)
  await approve(w,next)
  await idle(w)
  await approve(w,next,/顺序|失效/)
  assert.equal(seen.length,2)
  assert.equal(seen[1].messages.at(-1).content,'优先消息')
  assert.doesNotMatch(JSON.stringify(seen),/第二轮|撤回我|第三轮/)
  assert.equal(w.task().nextCount,1)
})

test('改稿、切权限、磁盘漂移和更换服务撤销旧许可，队列历史只读且跨重启不续发',async t=>{
  const {w,h,seen,save,check,use}=await openChat(t,()=>({content:'收到'}))
  const task=w.data.selected
  await queue(w,'add',{text:'原文'})
  const first=await prepare(w)
  await queue(w,'edit',{item:first.item,text:'新稿'})
  await approve(w,first,/失效/)
  await queue(w,'edit',{item:first.item,text:'旧稿',queueRev:1},/队列已变化/)
  const second=await prepare(w)
  await w.command('chat-access',{access:'write'})
  await approve(w,second,/失效/)
  const third=await prepare(w)
  writeFileSync(path.join(w.task().repo.workspace,'extra.txt'),'新版本')
  await approve(w,third,/变化/)
  const fourth=await prepare(w)
  await save('另一服务','alt')
  const id=w.data.settings.profiles.at(-1).id
  await check(id)
  await use(id)
  assert.equal(w.data.nextPreview,undefined)
  await approve(w,fourth,/同意|失效/)
  await w.command('chat-grant',{bind:w.data.chatTarget.bind})
  const fifth=await prepare(w)
  assert.equal(fifth.model,'alt')
  await w.command('select',{task,history:1})
  assert.equal(w.task().nextMessages,undefined)
  await queue(w,'remove',{item:first.item},/只读/)
  await w.command('select',{task,history:0})
  const last=await prepare(w)
  await w.close()
  const restart=h.launch()
  await restart.ready()
  await restart.command('select',{task,history:0})
  assert.equal(restart.data.nextPreview,undefined)
  assert.equal(restart.task().nextMessages[0].text,'新稿')
  await approve(restart,last,/失效/)
  assert.equal(seen.length,0)
})

test('拒绝敏感文字、额外技能、越界调整、非队首和超长消息', async t=>{
  const {w,key,seen}=await openChat(t,()=>({content:'收到'}))
  await queue(w,'add',{text:key},/敏感/)
  await queue(w,'add',{text:'测试',skills:['extra']},/技能/)
  await queue(w,'add',{text:'一'.repeat(4001)},/4000/)
  for(let i=0;i<10;i++) await queue(w,'add',{text:'草稿'+i})
  await queue(w,'add',{text:'超出'},/10 条/)
  await queue(w,'move',{item:head(w),by:-1},/调整/)
  await queue(w,'prepare',{item:w.task().nextMessages[1].id},/顺序/)
  assert.equal(seen.length,0)
})

test('迟到的插话在原操作退出后不能被解释为新一轮授权',async t=>{
  const {w,seen}=await openChat(t,()=>({content:'收到'}))
  await w.command('chat-send',{text:'原始请求'})
  const {id:op,generation}=w.task().op
  await idle(w)
  await w.command('chat-send',{text:'已迟到',op,generation},/当前轮已结束/)
  assert.equal(seen.length,1)
  assert.equal(w.task().operations.length,1)
  assert.ok(!w.task().op)
})

for (const move of [true,false]) test('未消费插话' + (move?'转为下一轮':'单独解除标记') + '后无需付费普通消息即可预览，重启保持', async t=>{
  const { w, seen, h } = await openChat(t,()=>new Promise(()=>{}))
  const task=w.data.selected
  await queue(w,'add',{text:'现有队列'})
  await w.command('chat-send',{text:'第一轮'})
  await until(()=>seen.length===1)
  await w.command('chat-send',{text:'退回的消息'})
  await w.command('stop')
  await idle(w)
  const returned=w.task().chat.unsent.id
  await queue(w,'prepare',{item:head(w)},/退回/)
  await queue(w,'resolve-return',{returned:'old',confirm:true},/变化/)
  await queue(w,'resolve-return',{returned,confirm:false},/确认/)
  await queue(w,'add',{returned:'old',text:'旧稿'},/变化/)
  assert.equal(w.task().chat.unsent.id,returned)
  if (move) await queue(w,'add',{returned,text:'修改后的插话'})
  else await queue(w,'resolve-return',{returned,confirm:true})
  const expected=move?['现有队列','修改后的插话']:['现有队列']
  assert.equal(w.task().chat.unsent,undefined)
  assert.deepEqual(w.task().nextMessages.map(x=>x.text),expected)
  assert.equal((await prepare(w)).text,'现有队列')
  await w.close()
  const restart=h.launch()
  await restart.ready()
  await restart.command('select',{task,history:0})
  assert.deepEqual(restart.task().nextMessages.map(x=>x.text),expected)
  assert.equal(restart.task().chat.unsent,undefined)
  assert.equal((await prepare(restart)).text,'现有队列')
  assert.equal(seen.length,1)
})
