// 真实调度器和本机回环。提问岗与超时岗轮换，按接收方记录实际请求。
import { openChat } from './chat.mjs'
import { until } from './harness.mjs'

export async function mixedReview(t, flow, question = 'qa', env = {}, interrupt = false, repoFixture) {
  const retry = question === 'qa' ? 'arch' : 'qa'
  const sent = []
  const initial = flow ? 4 : 3
  const ctx = await openChat(t, body => {
    const role = body.messages[0].content.split('职责为').at(-1).trim()
    const again = sent.some(r => r.role === role)
    sent.push({role, text:body.messages.at(-1).content})
    if (role === 'dev') return {content:'已保留订单行序。\n[交付]'}
    if (role === question && !again) return {content:'空备注应显示什么？\n[提问]'}
    if (role === retry && !again) return interrupt ? new Promise(()=>{}) : {status:503,text:'模拟收件人暂不可用'}
    return {content:'核对通过。\n[通过]'}
  }, {env,repo:repoFixture})
  const {w,repo,profile} = ctx
  const people = {}
  const profiles = [['dev','客户端开发'],['qa','测试工程师'],['arch','技术架构师']]
  if (flow) profiles.push(['analyst','需求分析师'])
  for (const [role,name] of profiles) {
    await w.command('agent-profile',{action:'save',profile:{
      name, prompt:'职责为'+role, directory:repo, access:role==='dev'?'write':'read',
      executor:{kind:'api',profile,model:'chat-m'},
    }})
    const {id,rev} = w.data.agents.at(-1)
    people[role] = {id,rev}
  }
  const workflow = {version:1,name:'交付核对',nodes:[
    {id:'build',title:'开发',kind:'step',roles:['dev'],needs:[]},
    {id:'check',title:'独立复验',kind:'parallel',roles:['qa','arch','analyst'],needs:['build']},
    {id:'confirm',title:'验收',kind:'approval',roles:[],needs:['check']},
  ]}
  const team = () => w.data.teams[0]
  const send = (action,fields={},error) => w.command('team',{action,teamId:team()?.id,teamRev:team()?.rev,...fields},error)
  const start = async () => {
    await send('prepare')
    await send('approve',{preview:team().preview.id})
  }
  await send('create',{title:'订单导出 · 核对备注列',goal:'新增可选备注列，保持原始行序。',
    conditions:['核对空备注和重复行'],people,limit:1,workflow:flow?workflow:undefined})
  await start()
  await until(()=>team().turns[0]?.verdict==='交付')
  await start()
  await until(()=>sent.length===initial && team().turns.some(r=>r.verdict==='提问') &&
    team().turns.filter(r=>r.active).length===(interrupt?1:0))
  return {...ctx,sent,initial,question,retry,team,send}
}
