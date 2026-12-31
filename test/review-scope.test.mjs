import assert from 'node:assert/strict'
import test from 'node:test'
import { alive, until } from './helpers/harness.mjs'
import { mixedReview } from './helpers/review-scope.mjs'

for (const flow of [false,true]) for (const answerFirst of [false,true]) {
  test((flow?'工作流':'普通协作')+' · '+(answerFirst?'先答复':'先重试')+'，两次确认各自只到一个岗位',async t=>{
    const { sent, initial, question, retry, team, send } = await mixedReview(t,flow,answerFirst?'arch':'qa')
    if (flow) assert.equal(team().turns.find(t=>t.role==='analyst').verdict,'通过')
    const order = answerFirst?['reply','retry']:['retry','reply']
    assert.deepEqual(team().reviewGroups,[{kind:'retry',roles:[retry]},{kind:'reply',roles:[question]}])
    await send('prepare',{text:'不允许合并发送'},/分别|选择/)
    await send('prepare',{reviewScope:'all'},/选择|失效/)
    await send('prepare',{reviewScope:'reply',text:'   '},/答复/)
    const attempted = []
    for (const kind of order) {
      const role=kind==='reply'?question:retry
      const text=kind==='reply'?'只给提问岗的答案':'只给失败岗的说明'
      const preview=async()=>{
        await send('prepare',{reviewScope:kind,text,roles:['dev','arch','qa']})
        const p=team().preview
        assert.deepEqual(p.packets.map(x=>[x.role,x.access]),[[role,'read']])
        assert.equal(p.reviewScope,kind)
        assert.ok(p.packets[0].text.includes(text))
        return p
      }
      const old=await preview()
      await send('cancel',{preview:old.id})
      const next=await preview()
      await send('approve',{preview:old.id},/失效/)
      assert.equal(sent.length,initial+attempted.length)
      await send('approve',{preview:next.id})
      attempted.push(role)
      await until(()=>sent.length===initial+attempted.length && !team().turns.some(x=>x.active))
      assert.equal(sent.at(-1).role,role)
      assert.equal(sent.at(-1).text,next.packets[0].text)
      assert.equal(team().round,1)
      if (attempted.length===1) await send('prepare',{reviewScope:kind,text},/失效/)
    }
    assert.deepEqual(sent.slice(initial).map(r=>r.role),attempted)
    if (flow) assert.equal(sent.filter(r=>r.role==='analyst').length,1)
    assert.equal(flow?team().gate:team().stage,flow?'n3':'accept')
    assert.equal(team().reviewGroups,undefined)
  })
}

for (const flow of [false,true]) {
  test((flow?'工作流':'普通协作')+' · 中断未核实不开放发送；核实后保留提问并隔离旧批准',async t=>{
    const { w,h,sent,team,initial }=await mixedReview(t,flow,'qa',{},true)
    const active=team().turns.find(r=>r.active)
    const child=w.data.tasks.find(x=>x.id===active.task)
    const pid=child.op.pid
    assert.equal(team().reviewGroups,undefined)
    await w.close()
    await until(()=>!alive(pid))
    const next=h.launch()
    await next.ready()
    const board=()=>next.data.teams[0]
    const send=(action,fields={},err)=>next.command('team',{teamId:board().id,teamRev:board().rev,action,...fields},err)
    await next.command('select',{task:child.id,history:0})
    assert.equal(board().reviewGroups,undefined)
    await send('prepare',{reviewScope:'retry'},/变化/)
    await next.command('verify')
    await until(()=>!next.task().op)
    assert.deepEqual(board().reviewGroups,[{kind:'retry',roles:['arch']},{kind:'reply',roles:['qa']}])
    await send('prepare',{reviewScope:'retry'})
    const old=board().preview.id
    await send('cancel',{preview:old})
    await send('prepare',{reviewScope:'reply',text:'请保留空列'})
    assert.deepEqual(board().preview.packets.map(x=>x.role),['qa'])
    await send('approve',{preview:old},/失效/)
    assert.equal(sent.length,initial)
  })
}

test('新节点、同岗旧节点、历史轮次、未消费与独立咨询不能改写本次分组',async()=>{
  const { reviewGroups,reviewPlan }=await import('../runtime/review-scope.cjs')
  const question={node:'c',round:2,role:'qa',kind:'check',phase:'正常退出',verdict:'提问'}
  const view={round:2,stage:'',next:[{node:'c',role:'qa',retry:true},{node:'c',role:'arch',retry:true},{node:'d',role:'analyst',retry:false}],
    turns:[question,{...question,role:'arch',phase:'异常退出'},{...question,verdict:'通过',skipped:true},
      {...question,role:'analyst',node:'c'},{...question,role:'analyst',node:'d',round:1},{...question,kind:'ask',verdict:undefined}]}
  assert.deepEqual(reviewGroups(view),[{kind:'retry',roles:['arch']},{kind:'reply',roles:['qa']},{kind:'first',roles:['analyst']}])
  assert.deepEqual(reviewPlan(view,{reviewScope:'first'}).next,[view.next[2]])
  assert.deepEqual(reviewPlan(view,{reviewScope:'reply',text:'补充'}).next,[view.next[0]])
  assert.equal(reviewGroups({...view,write:true}),undefined)
  assert.equal(reviewGroups({...view,turns:[...view.turns,{...question,active:true}]}),undefined)
})
