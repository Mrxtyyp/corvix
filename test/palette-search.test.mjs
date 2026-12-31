import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = await readFile(new URL('../src/palette-search.ts', import.meta.url), 'utf8')
const { extraTeams, paletteLimit, projectName, teamProjects, matchTask } = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`)

const order = {
  id: 'order', title: 'API 订单导出',
  team: { people: [{ title: '技术架构师', role: 'arch', detail: '评审' }, { title: 'QA 工程师' }] },
  body: '正文', repo: { path: '/private' },
}
const other = { id: 'other', title: '结算', team: { people: [{ title: '产品设计师' }] } }
const queue = {
  teams: [{ id: 'order', turns: [{ kind: 'ask', title: '临时咨询' }] }, { id: 'other' }, { id: 'order' }],
  tasks: new Map([['other', other], ['order', order], ['hidden', { ...order, title: '未入队' }]]),
  agents: [{ name: '未分配' }],
}

function search(query, direct = [], used = direct.length) {
  return extraTeams(queue, query, new Set(direct), paletteLimit - used)
}

test('标题和岗位任意顺序，忽略大小写和多余空白，只提示用到的岗位', () => {
  for (const query of ['导出 架构', '架构 导出', '  aPi　 架构\t导出 ', '架构 技术']) {
    assert.deepEqual(search(query), [{ id: order.id, title: order.title, hint: '技术架构师' }])
  }
  assert.equal(search('架构 qa')[0].hint, '技术架构师、QA 工程师')
  assert.equal(search('导出 订单')[0].hint, '')
})

test('不跨任务，不搜索岗位内部字段、咨询、正文、路径或队列外数据', () => {
  for (const query of ['订单 产品', '结算 架构', 'arch', '评审', '临时咨询', '正文', 'private', '未分配', '未入队']) {
    assert.deepEqual(search(query), [], query)
  }
})

test('空搜索不追加，按队列顺序去重并跳过直接命中的任务', () => {
  assert.deepEqual(search('  \t'), [])
  assert.deepEqual(search('师').map(t => t.id), ['order', 'other'])
  assert.deepEqual(search('师', ['order']).map(t => t.id), ['other'])
})

test('直接入口占位后仅补满到 80 项', () => {
  const teams = Array.from({ length: 85 }, (_, i) => ({ id: String(i) }))
  const tasks = new Map(teams.map(({ id }) => [id, { ...order, id }]))
  const fill = used => extraTeams({ teams, tasks }, '架构', new Set(), paletteLimit - used)
  assert.equal(fill(0).length, 80)
  assert.deepEqual(fill(79).map(t => t.id), ['0'])
  assert.deepEqual(fill(80), [])
})

const make = (id, source, title = '订单导出') => ({ ...order, id, title, repo: { source } })
const group = (...items) => ({ teams: items.map(({ id }) => ({ id })), tasks: new Map(items.map(t => [t.id, t])) })
const shop = make('abc12310','/Users/demo/会计/商城')
const store = make('abc12321','C:\\Users\\demo\\销售\\门店\\')
const receipts = make('single','/work/门店','开具发票')

test('短名支持两端路径、尾分隔符和空来源，不展示本机用户目录及独立空间编号', () => {
  assert.equal(projectName(shop), '商城')
  assert.equal(projectName(store), '门店')
  assert.equal(projectName(make('a', String.raw`\\server\share\大客户\API`)), 'API')
  for (const source of [undefined, '/', 'C:\\', 'C:\\Users\\demo', '/Users/demo', '/home/demo/', '/data/agent-spaces/uuid', '.', '..']) {
    assert.equal(projectName(make('a',source)), '')
  }
})

test('仅同标题显示项目，目录同名时按编号消歧，编号前缀碰撞和列表重排不影响定位', () => {
  const third = make('abc12319','/tmp/门店')
  const rows = [shop,store,third,receipts]
  const p = teamProjects(group(...rows))
  assert.equal(p.get(shop.id).repeat, true)
  assert.equal(p.get(receipts.id).repeat, false)
  assert.ok(!p.get(shop.id).code)
  assert.ok(p.get(store.id).code && p.get(third.id).code)
  assert.notEqual(p.get(store.id).code,p.get(third.id).code)
  assert.deepEqual(p,teamProjects(group(...rows.reverse())))
  const missing = group(make('n1'),make('n2'))
  assert.notEqual(teamProjects(missing).get('n1').code,teamProjects(missing).get('n2').code)
})

test('项目、标题和岗位在同一任务内组合，项目可单独检索，不搜路径、对话、目标或隐藏任务', () => {
  const q = group(shop, store, receipts)
  q.tasks.set('off',make('off','/tmp/未入队'))
  const find = text => extraTeams(q,text,new Set(),80).map(r=>r.id)
  assert.deepEqual(find(' 门店　 架构  订单'),[store.id])
  assert.deepEqual(find('订单 架构 商城'),[shop.id])
  assert.deepEqual(find('门店'),[store.id,receipts.id])
  assert.deepEqual(find('  票  门店 '),[receipts.id])
  for (const text of ['商城 发票','demo','Users','销售','会计','未入队','正文','评审','门店 产品','C:']) assert.deepEqual(find(text), [])
  assert.deepEqual(extraTeams(q,'门店',new Set([store.id]),1).map(r=>r.id),[receipts.id])
})

test('资料库可筛选普通项目记录，协作岗位仅匹配本条任务的已分配名称', () => {
  const t = { ...shop, team:undefined }
  assert.ok(matchTask(t, ['商城','导出']))
  assert.equal(matchTask(t,['架构']),undefined)
  assert.equal(matchTask(shop,['架构','商城']).hint,'技术架构师')
  assert.equal(matchTask(shop,['架构','门店']),undefined)
  assert.equal(matchTask(shop,['客户姓名']),undefined)
  assert.ok(matchTask(shop,[]))
})
