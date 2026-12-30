// 画布的纯逻辑和右栏的显示（A10）。连线规则、选用版本和后台各有一份，这里同时跑两边，保证一致。
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const store = require('../runtime/canvas-store.cjs')
const out = await build({
  stdin: { contents: `export { addressError, ProfileForm, catalogAuthorization } from './model-service'\nexport { createCanvasSave, flushAll } from './canvas-save'\nexport * from './canvas-view'\nexport { suited, Panel } from './canvas-panel'\nexport { sendAll, sendOne, batchSummary, lookupIntent, askCanvas, reconcile } from './canvas-api'\nexport { Card } from './canvas-cards'\nexport { createElement } from 'react'\nexport { renderToStaticMarkup } from 'react-dom/server'`, resolveDir: path.resolve(import.meta.dirname, '../src'), loader: 'ts' },
  bundle: true, format: 'cjs', platform: 'node', jsx: 'automatic', write: false, loader: { '.svg': 'dataurl', '.css': 'empty' },
})
const mod = { exports: {} }
vm.runInThisContext('(function(module,exports,require){' + out.outputFiles[0].text + '\n})')(mod, mod.exports, require)
const v = mod.exports
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

const at = { x: 0, y: 0, w: 240 }
const card = (id, kind, more = {}) => ({ id, kind, ...at, ...(kind === 'image' ? { media: 'a'.repeat(64) + '.png' } : {}), ...more })
const doc = (cards, edges = []) => ({ title: 't', cards, edges, view: { x: 0, y: 0, z: 1 } })
const file = (n) => ({ media: String(n).repeat(64) + '.png', type: 'png', bytes: 2000, w: 1600, h: 900 })
const run = (id, card, more = {}) => ({ id, card, kind: 'image', at: 1, status: 'done', host: 'h', service: 's', name: '模型', params: {}, prompt: '画', images: [], estimate: null, files: [file(1)], cost: 0.03, sent: true, ...more })

test('缩放以鼠标为中心：那一点下面的内容不动；倍数有上下限', () => {
  const from = { x: 30, y: -20, z: 0.8 }
  const before = v.toBoard(from, 400, 300)
  for (const z of [0.01, 0.5, 2, 99]) {
    const to = v.zoomAt(from, 400, 300, z)
    const after = v.toBoard(to, 400, 300)
    assert.ok(Math.abs(after.x - before.x) < 1e-6 && Math.abs(after.y - before.y) < 1e-6)
    assert.ok(to.z >= v.ZOOM.min && to.z <= v.ZOOM.max)
  }
})

test('看全部：所有卡片都进窗口，卡片少时不放大；没有卡片、窗口没大小也不出错', () => {
  const cards = [card('a', 'text', { x: -500, y: -300 }), card('b', 'text', { x: 3000, y: 2000 })]
  const view = v.fit(v.boxOf(cards, new Map()), 1000, 700)
  for (const c of cards) {
    const [x, y] = [c.x * view.z + view.x, c.y * view.z + view.y]
    assert.ok(x >= 0 && y >= 0 && x + c.w * view.z <= 1000 && y + 110 * view.z <= 700)
  }
  assert.equal(v.fit(v.boxOf([cards[0]], new Map()), 1000, 700).z, 1)
  assert.deepEqual(v.fit(null, 800, 600), { x: 400, y: 300, z: 1 })
  assert.ok(Number.isFinite(v.fit(v.boxOf(cards, new Map()), 0, 0).z))
})

test('新卡片不压住别的；还没出图的生成卡片按画幅先留好高度', () => {
  const tall = card('g', 'gen-image', { params: { aspect: '9:16' }, w: 260 })
  const spot = v.freeSpot([tall], new Map([['g', 120]]), { x: 0, y: 200 }, { w: 220, h: 110 })
  assert.ok(spot.y > 460, JSON.stringify(spot))
  let cards = []
  for (let i = 0; i < 30; i++) cards.push(card('c' + i, 'text', v.freeSpot(cards, new Map(), { x: 0, y: 0 }, { w: 240, h: 110 })))
  for (const a of cards) for (const b of cards) if (a !== b) assert.ok(!v.overlap({ ...a, h: 110 }, { ...b, h: 110 }))
})

test('拖线预览与松手时逐张校验一致，区分上游、重复连线和可复用的下游', () => {
  const cards = [card('t', 'text'), card('i', 'image'), card('v', 'gen-video'),
    ...['a', 'b', 'c', 'd', 'e'].map(id => card(id, 'gen-image'))]
  const edges = [['t', 'a'], ['i', 'b'], ['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd'], ['d', 'e'], ['d', 'v']]
    .map(([from, to]) => ({ from, to }))
  for (const d of [doc(cards, edges), doc(cards, edges.slice(3)), doc(cards)]) {
    for (const from of [...cards.map(c => c.id), 'removed']) {
      const allowed = v.linkTargets(d, from)
      for (const c of cards) assert.equal(allowed.has(c.id), !v.whyNot(d, from, c.id), from + ' → ' + c.id)
    }
  }
})

test('拖线预览只扫描一遍连线，不为每个候选重建索引', () => {
  const cards = Array.from({ length: 100 }, (_, i) => card('c' + i, 'gen-image'))
  let reads = 0
  const edges = cards.slice(1).map((c, i) => ({
    get from() {
      reads++
      return cards[i].id
    },
    to: c.id,
  }))
  const allowed = v.linkTargets(doc(cards, edges), 'c50')
  assert.deepEqual([...allowed], cards.slice(52).map(c => c.id))
  assert.equal(reads, edges.length)
})

test('能不能连：界面和后台的判断一致，包括重复、绕圈、连到自己', () => {
  const kinds = ['text', 'image', 'gen-image', 'gen-video']
  const cards = kinds.flatMap((k) => [card(k + '1', k), card(k + '2', k)])
  const had = [{ from: 'text1', to: 'gen-image1' }, { from: 'gen-image1', to: 'gen-image2' }]
  for (const a of cards)
    for (const b of cards) {
      const ui = !v.whyNot(doc(cards, had), a.id, b.id)
      let back = true
      try {
        store.tidy(doc(cards, [...had, { from: a.id, to: b.id }]))
      } catch {
        back = false
      }
      assert.equal(ui, back, a.id + ' → ' + b.id)
    }
  assert.match(v.whyNot(doc(cards, had), 'gen-image2', 'gen-image1'), /绕成一圈/)
})

test('右栏素材选项与逐张连线判断一致，保留顺序，断开后重算', () => {
  const cards = [card('a', 'gen-image'), card('t', 'text'), card('b', 'gen-image'), card('v', 'gen-video'),
    card('c', 'gen-image'), card('i', 'image'), card('d', 'gen-image'), card('e', 'gen-image')]
  const edges = [['t', 'a'], ['a', 'b'], ['a', 'c'], ['b', 'd'], ['c', 'd'], ['d', 'v']].map(([from, to]) => ({ from, to }))
  for (const d of [doc(cards, edges), doc(cards, edges.slice(2)), doc(cards)]) {
    for (const c of cards.filter(v.isGen)) {
      const profiles = [{ id: 'p', name: '样例', keySet: true }]
      const html = v.renderToStaticMarkup(v.createElement(v.Panel, { doc: d, profiles, runs: [], chosen: [c] }))
      const select = html.match(/<select class="cv-add"[^>]*>(.*?)<\/select>/s)?.[1] ?? ''
      const ids = [...select.matchAll(/<option[^>]* value="([^"]+)"/g)].map(m => m[1])
      assert.deepEqual(ids, cards.filter(x => !v.whyNot(d, x.id, c.id)).map(x => x.id), c.id)
    }
  }
})

test('右栏列出候选素材时，遍历连线的次数不随候选数增长', () => {
  const cards = Array.from({ length: 100 }, (_, i) => card('c' + i, 'gen-image'))
  let reads = 0
  // 首卡无上游，报价和已连素材只需看终点。用起点读取数检查候选筛选，不限机器耗时。
  const edges = cards.slice(1).map((c, i) => ({
    get from() {
      reads++
      return cards[i].id
    },
    to: c.id,
  }))
  for (const profiles of [[], [{ id: 'p', name: '样例', keySet: true }]]) {
    reads = 0
    v.renderToStaticMarkup(v.createElement(v.Panel, { doc: doc(cards, edges), profiles, runs: [], chosen: [cards[0]] }))
    assert.ok(reads <= (profiles.length ? edges.length : 0), '读取连线起点 ' + reads + ' 次')
  }
})

test('图片连到视频：依次当首帧、尾帧；已经用参考图、或模型只收参考图时跟着当参考图', () => {
  let d = doc([card('a', 'image'), card('b', 'image'), card('c', 'gen-image'), card('t', 'text'), card('v', 'gen-video')])
  for (const id of ['a', 'b', 't']) d = v.link(d, id, 'v')
  assert.deepEqual(d.edges.map((e) => e.role), ['first', 'last', undefined])
  assert.equal(v.link({ ...d, edges: [{ from: 'a', to: 'v', role: 'ref' }] }, 'b', 'v').edges[1].role, 'ref')
  assert.equal(v.link({ ...d, edges: [] }, 'a', 'v', { frames: [], refs: { min: 0, max: 3 } }).edges[0].role, 'ref')
  assert.equal(v.link(d, 'a', 'v'), d, '连不了时原样返回')
})

test('复制：互相之间的线和外面的素材都带上，选过的版本不带；删除：相关的线一起删', () => {
  const d = doc([card('t', 'text'), card('g', 'gen-image', { pick: file(1).media }), card('h', 'gen-image')], [{ from: 't', to: 'g' }, { from: 'g', to: 'h' }])
  let n = 0
  const r = v.duplicate(d, new Set(['g', 'h']), () => 'n' + ++n)
  assert.deepEqual(r.doc.edges.slice(2), [{ from: 't', to: 'n1' }, { from: 'n1', to: 'n2' }])
  assert.equal(r.doc.cards.find((c) => c.id === 'n1').pick, undefined)
  store.tidy(r.doc)
  assert.deepEqual(v.without(d, new Set(['g'])).edges, [])
})

test('撤销：连着打字合成一步；撤销后再改，重做清空；移动视图不影响', () => {
  let d = doc([card('t', 'text', { text: '' })])
  let past = v.fresh()
  const edit = (next, merge) => ((past = v.remember(past, d, merge)), (d = next))
  for (const s of ['水', '水墨', '水墨乌鸦']) edit(v.change(d, 't', { text: s }), 'text t')
  edit(v.change(d, 't', { x: 99 }))
  d = { ...d, view: { x: 5, y: 5, z: 2 } }
  let r = v.step(past, d, true)
  assert.deepEqual([r.doc.cards[0].x, r.doc.cards[0].text, r.doc.view.z], [0, '水墨乌鸦', 2])
  r = v.step(r.past, r.doc, true)
  assert.equal(r.doc.cards[0].text, '')
  assert.equal(v.step(r.past, r.doc, true), null)
  r = v.step(r.past, r.doc, false)
  assert.equal(r.doc.cards[0].text, '水墨乌鸦')
  past = r.past
  d = r.doc
  edit(v.change(d, 't', { text: '新的' }), 'text t')
  assert.equal(v.step(past, d, false), null)
})

test('用哪一版：选过的优先，没选用最近一次成功的；没生成的按上游到下游排', () => {
  const runs = [run('1', 'g', { files: [file(1), file(2)] }), run('2', 'g', { files: [file(3)] }), run('3', 'g', { status: 'failed', files: undefined })]
  assert.deepEqual(v.shownFile(card('g', 'gen-image'), runs), { file: runs[1].files[0], index: 2, total: 3 })
  assert.equal(v.shownFile(card('g', 'gen-image', { pick: file(1).media }), runs).index, 0)
  assert.equal(v.shownFile(card('g', 'gen-image', { pick: file(9).media }), runs).index, 2, '选的那版不在了就用最近的')
  const d = doc([card('c', 'gen-video'), card('b', 'gen-image'), card('a', 'gen-image'), card('g', 'gen-image')], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }])
  assert.deepEqual(v.notMade(d, runs).map((c) => c.id), ['a', 'b', 'c'])
  assert.deepEqual(v.notMade(d, [...runs, run('4', 'a', { status: 'working', files: undefined })]).map((c) => c.id), ['b', 'c'])
})

test('要不要重新核对价格：内容、参数、素材变了才要；位置和视图不用', () => {
  const d = doc([card('t', 'text', { text: '甲' }), card('g', 'gen-image', { model: 'm' })], [{ from: 't', to: 'g' }])
  const key = v.quoteKey(d, [], 'g')
  assert.equal(v.quoteKey({ ...v.change(d, 'g', { x: 500, w: 400 }), view: { x: 1, y: 1, z: 2 } }, [], 'g'), key)
  for (const next of [v.change(d, 't', { text: '乙' }), v.change(d, 'g', { params: { n: 2 } }), { ...d, edges: [] }]) assert.notEqual(v.quoteKey(next, [], 'g'), key)
})

test('金额写法：范围、合计、算不准和没报的都如实写，不当成零', () => {
  assert.equal(v.costText({ min: 0.6, max: 0.6 }), '约 $0.60')
  assert.equal(v.costText({ min: 0.02, max: 0.079 }), '约 $0.02 到 $0.079')
  assert.equal(v.costText(null), '金额未知')
  assert.equal(v.totalText([{ min: 0.03, max: 0.03 }, null, { min: 0.6, max: 0.6 }]), '约 $0.63，另有 1 张算不准')
  assert.equal(v.totalText([null]), '金额未知')
  assert.equal(v.spentText([run('1', 'a'), run('2', 'a', { cost: null }), run('3', 'a', { status: 'stopped', sent: false, cost: null })]), '已花 $0.03，另有 1 次未知')
  assert.equal(v.spentText([]), '')
  assert.equal(v.spentText([run('0', 'a', { cost: 0 })]), '已花 $0')
  assert.equal(v.spentText([run('0', 'a', { cost: 0 }), run('1', 'b', { cost: null })]), '有 1 次未知')
  assert.equal(v.spentText([run('0', 'a', { cost: null, sent: false, status: 'stopped' })]), '')
  assert.equal(v.spentText([run('0', 'a', { cost: null, sent: true, status: 'working' })]), '有 1 次未知')
})

test('换模型：两边都支持的参数留着，不支持的换成稳妥的默认，清晰度不留空', () => {
  const m = { kind: 'video', resolution: ['1080p', '720p'], aspect: ['16:9', '9:16'], duration: [4, 6, 8], audio: true, refs: { min: 0, max: 0 } }
  assert.deepEqual(v.suited(m), { resolution: '720p', aspect: '16:9', duration: 6, audio: false })
  assert.deepEqual(v.suited(m, { resolution: '4K', aspect: '9:16', duration: 8, n: 3, quality: 'high' }), { resolution: '720p', aspect: '9:16', duration: 8, audio: false })
  assert.deepEqual(v.suited({ kind: 'image', resolution: [], aspect: ['1:1'], quality: ['low'], count: 2, refs: { min: 0, max: 0 } }, { n: 4 }), { aspect: '1:1', n: 2 })
})

test('卡片和右栏：提示词里的标签只当文字；没有能用的服务时引导去设置；没成功时写清扣没扣费', () => {
  const show = (c, runs = []) => v.renderToStaticMarkup(v.createElement(v.Card, { canvas: 'c', card: c, runs, x: 0, y: 0, w: 240, on: false, show: true, aim: '', modelName: '', write() {} }))
  const evil = '<img src=x onerror=alert(1)>'
  assert.ok(!show(card('t', 'text', { text: evil })).includes('<img'))
  assert.ok(!show(card('g', 'gen-image', { text: evil }), [run('1', 'g')]).includes('src="x"'))
  assert.match(show(card('g', 'gen-image'), [run('1', 'g')]), /src="corvix-media:\/\/c\/1{64}\.png"/)
  const c = card('g', 'gen-image', { profile: 'p' })
  const panel = (profiles, runs = []) => text(v.renderToStaticMarkup(v.createElement(v.Panel, { id: 'c', doc: doc([c]), runs, chosen: [c], profiles, blocked: false, edit() {}, flush: async () => true, remove() {}, leave() {}, configure() {}, close() {}, used() {} })))
  assert.match(panel([]), /还没有能用的模型服务.*打开设置/)
  const p = [{ id: 'p', name: '服务', baseUrl: 'b', keySet: true }]
  const lost = { status: 'failed', files: undefined, error: '断开了', cost: null }
  assert.match(panel(p, [run('1', 'g', { ...lost, sent: true })]), /可能已经扣费，重新生成会再算一次钱/)
  assert.match(panel(p, [run('1', 'g', { ...lost, sent: false })]), /没有扣费/)
  assert.match(panel(p, [run('1', 'g', { ...lost, sent: true, cost: 0 })]), /服务报告扣费 \$0/)
  assert.match(panel(p, [run('1', 'g', { ...lost, sent: true, cost: 0.03 })]), /服务报告扣费 \$0\.03/)
  assert.match(panel(p, [run('1', 'g', { ...lost, sent: true, cost: null })]), /费用未确认/)
  assert.match(panel(p, [run('1', 'g', { ...lost, sent: true, resumable: true })]), /接着取不会再扣一次.*接着取/)
})

// ---------- 复核意见的反例：等待期间情况变了 ----------
const later = () => {
  let go
  const wait = new Promise((r) => (go = r))
  return { wait, go }
}
const quote = (card, more = {}) => ({ card, prompt: '画', images: [], hash: 'h-' + card, bind: 'b', granted: false, ...more })

test('点了生成、还在等保存或等同意时内容变了：不发送', async () => {
  for (const at of ['保存', '同意']) {
    const sent = []
    let same = true
    const hold = later()
    const ask = async (kind) => (sent.push(kind), kind === 'grant' && at === '同意' && (await hold.wait), {})
    const going = v.sendOne('c', quote('g'), ask, async () => (at === '保存' && (await hold.wait), true), () => same)
    same = false
    hold.go()
    assert.match(await going, /内容刚刚变了，没有发送/)
    assert.ok(!sent.includes('run'), at)
  }
  assert.match(await v.sendOne('c', quote('g'), async () => ({}), async () => false, () => true), /还没有保存，没有发送/)
  const sent = []
  assert.equal(await v.sendOne('c', quote('g', { granted: true }), async (kind, x) => (sent.push([kind, x.hash]), {}), async () => true, () => true), '')
  assert.deepEqual(sent, [['run', 'h-g']])
})

test('批量：等同意时取消，一张都不发；第一张开始后停下，后面的不发；一张不成不影响别的', async () => {
  let halt = false
  const hold = later()
  let sent = []
  const go = (list, ask) => v.sendAll('c', list, ask, () => halt, () => {})
  let going = go([quote('a'), quote('b')], async (kind, x) => (sent.push(kind + ' ' + x.card), kind === 'grant' && (await hold.wait), {}))
  halt = true
  hold.go()
  assert.deepEqual([await going, sent], [{ errors: [] }, ['grant a']])
  halt = false
  sent = []
  await go([quote('a'), quote('b'), quote('d')], async (kind, x) => (sent.push(kind + ' ' + x.card), kind === 'run' && (halt = true), {}))
  assert.deepEqual(sent, ['grant a', 'run a'])
  halt = false
  sent = []
  const lost = await go([quote('a'), quote('b'), quote('d', { bind: 'other' })], async (kind, x) => (sent.push(kind + ' ' + x.card), kind === 'run' && x.card === 'a' ? { error: '价格变了' } : {}))
  assert.deepEqual([lost.errors, sent], [['价格变了'], ['grant a', 'run a', 'run b', 'grant d', 'run d']])
})

test('100 张图共享上游：16 层 128 条线只遍历一次建索引，仍按层级和纵坐标排', () => {
  const cards = Array.from({ length: 100 }, (_, i) => card('a' + i, 'gen-image', { y: 100 - i }))
  let reads = 0
  const edges = []
  for (let i = 2; i < 100; i++) {
    const sources = i < 32 ? [i - i % 2 - 2, i - i % 2 - 1] : [0]
    for (const from of sources) edges.push({ from: 'a' + from, get to() { reads++; return 'a' + i } })
  }
  assert.equal(edges.length, 128)
  const order = v.notMade(doc(cards, edges), []).map((c) => c.id)
  assert.deepEqual(order.slice(0, 3), ['a1', 'a0', 'a99'])
  assert.deepEqual(order.slice(-4), ['a29', 'a28', 'a31', 'a30'])
  assert.ok(reads <= edges.length * 2, '避免按路径反复扫描同一条边')
})

test('批量首张回执丢失：停止后面的，不显示零发送，按原编号核对而不重发', async () => {
  const calls = []
  const id = 'c2441b98-5f45-43d6-9ef3-07fd7dba7dd3'
  const result = await v.sendAll('c', [quote('a'), quote('b')], async (kind, r) => {
    calls.push([kind, r.card])
    return kind === 'grant' ? {} : { kind, id, lost: true, error: '调度失联' }
  }, () => false, () => assert.fail('回执丢失不计作成功'))
  assert.deepEqual(calls, [['grant', 'a'], ['run', 'a']])
  assert.equal(result.unknown, id)
  assert.match(v.batchSummary(0, id), /可能已扣费/)
  assert.doesNotMatch(v.batchSummary(1, id), /其余没有发送|没有扣费/)
  assert.match(v.lookupIntent(id, [run('1', 'a', { intent: id })]), /已完成.*0.03/)
  assert.match(v.lookupIntent(id, [run('2', 'a', { intent: '另一次' })]), /未找到.*可能已扣费/)
})

test('授权回执失联和明确取消仍为零发送，已受理后再失联只统计已确认部分', async () => {
  const list = [quote('a'), quote('b'), quote('d')]
  let calls = 0
  const lost = { id: '确认编号', lost: true, error: '调度失联' }
  const grant = await v.sendAll('c', list, async () => (++calls, lost), () => false, () => {})
  assert.equal(calls, 1)
  assert.match(v.batchSummary(0, grant.unknown), /一张都没有发送/)
  const counts = []
  const result = await v.sendAll('c', list, async (kind, x) => (++calls, x.card === 'b' ? lost : {}), () => false, (n) => counts.push(n))
  assert.deepEqual(counts, [1])
  assert.equal(calls, 4)
  assert.match(v.batchSummary(1, result.unknown), /已受理 1 张.*可能已扣费/)
})

test('调度失联：消息桥保留请求编号，重开后只读核对，不保存提示词或报文', async (t) => {
  const disk = new Map()
  const calls = []
  let reply
  globalThis.localStorage = { getItem: (k) => disk.get(k), setItem: (k, x) => disk.set(k, x), removeItem: (k) => disk.delete(k) }
  globalThis.window = { workbench: { command: (m) => calls.push(m), subscribe: (cb) => { reply = cb } } }
  t.after(() => { delete globalThis.window; delete globalThis.localStorage })
  // 调度器仍在线，只有这条回执丢了。关窗早于超时时，也要能查回原点击。
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const batch = v.sendAll('c', [quote('a', { granted: true }), quote('b', { granted: true })], v.askCanvas, () => false, () => assert.fail('无回执不能算已受理'))
  const intent = calls[0].id
  assert.deepEqual([...disk.values()], [intent])
  reply({ canvas: { event: 'run', canvas: 'c', run: run('1', 'a', { intent }) } })
  t.mock.timers.tick(6000)
  const result = await batch
  assert.equal(result.unknown, intent)
  assert.match(result.errors[0], /回执.*可能已扣费/)
  reply({ canvas: { id: intent, kind: 'run' } })
  assert.equal(calls.length, 1, '迟到的回执不能继续提交 B')
  assert.match(v.reconcile('c', [run('1', 'a', { intent })]), /已完成/)
  const normal = v.askCanvas('run', { canvas: 'c', card: 'c' })
  reply({ canvas: { id: calls[1].id, kind: 'run' } })
  await normal
  assert.equal(disk.size, 0, '有回执就立即清掉临时编号')

  const setItem = localStorage.setItem
  localStorage.setItem = () => { throw Error('存储已满') }
  const failed = await v.askCanvas('run', { canvas: 'c', card: 'd' })
  assert.match(failed.error, /没有发送/)
  localStorage.setItem = setItem
  assert.equal(calls.length, 2)

  // 主进程确认失联后，本窗口不能再发请求。已发的编号仍要留给重开核对。
  const pending = v.askCanvas('run', { canvas: 'c', card: 'a', hash: '不应写入' })
  reply({ lost: true })
  const r = await pending
  assert.equal(r.lost, true)
  assert.match(r.error, /可能已扣费/)
  assert.deepEqual([...disk.values()], [calls[2].id])
  assert.match(v.reconcile('c', []), /未找到/)
  const late = v.askCanvas('run', { canvas: 'c', card: 'b' })
  assert.equal(calls.length, 3)
  assert.match((await late).error, /没有发送/)
  assert.deepEqual([...disk.values()], [calls[2].id])
  assert.match(v.reconcile('c', [run('1', 'a', { intent: r.id })]), /已完成/)
  assert.equal(disk.size, 0)
  assert.equal(calls.length, 3)
})

function closeWindow(t) {
  const target = new EventTarget()
  let closed = 0, prompts = 0
  const close = () => {
    const e = new Event('beforeunload', { cancelable: true })
    if (target.dispatchEvent(e)) closed++
  }
  globalThis.window = Object.assign(target, { setTimeout, close, confirm() { prompts++; return false } })
  t.after(() => { delete globalThis.window })
  return { close, closed: () => closed, prompts: () => prompts }
}

test('更新前存完所有画布：没有修改直接算好；有修改就写完；写不进去算没存好', async (t) => {
  closeWindow(t)
  assert.equal(await v.flushAll(), true)
  let error
  const save = v.createCanvasSave(async (rev) => (error ? { error } : { rev: rev + 1 }), () => {})
  save.open(1, doc([]))
  save.change(doc([card('t', 'text', { text: '一' })]))
  assert.equal(await v.flushAll(), true)
  error = '不可写'
  save.change(doc([card('t', 'text', { text: '二' })]))
  assert.equal(await v.flushAll(), false)
  error = ''
  assert.equal(await v.flushAll(), true)
})

test('关闭时等待第一笔回执，再保存最后的文字、位置和连线，重复关闭不产生并发写入', async (t) => {
  const win = closeWindow(t)
  const first = later(), last = later()
  const writes = []
  const save = v.createCanvasSave((rev, value) => {
    writes.push([rev, value])
    return rev === 3 ? first.wait : last.wait
  }, () => {})
  save.open(3, doc([]))
  const a = doc([card('t', 'text', { text: '首次编辑' })])
  const b = doc([card('t', 'text', { text: '最后编辑', x: 123 }), card('p', 'gen-image')], [{ from: 't', to: 'p' }])
  save.change(a)
  const waiting = save.flush()
  save.change(b)
  win.close()
  win.close()
  assert.deepEqual(writes, [[3, a]])
  assert.equal(win.closed(), 0)
  first.go({ rev: 4 })
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(writes, [[3, a], [4, b]])
  assert.equal(win.closed(), 0)
  last.go({ rev: 5 })
  assert.ok(await waiting)
  await new Promise((r) => setTimeout(r, 25))
  assert.equal(win.closed(), 1)
  assert.equal(win.prompts(), 0)
})

test('关窗遇到写失败或无效回执：取消放弃，保留编辑并按原修订重试', async (t) => {
  const win = closeWindow(t)
  const writes = []
  const replies = [{ error: '不可写' }, { rev: 8 }, { rev: 2 }]
  const save = v.createCanvasSave(async (rev, value) => {
    writes.push([rev, value])
    return replies.shift()
  }, () => {})
  save.open(1, doc([]))
  const dirty = doc([card('t', 'text', { text: '保留' })])
  save.change(dirty)
  win.close()
  await new Promise((r) => setImmediate(r))
  assert.equal(win.prompts(), 1)
  assert.equal(win.closed(), 0)
  assert.equal(await save.flush(), false)
  assert.ok(await save.flush())
  win.close()
  assert.equal(win.closed(), 1)
  assert.deepEqual(writes, Array(3).fill([1, dirty]))
})

test('保存失败时只有明确确认放弃才关窗', async (t) => {
  const win = closeWindow(t)
  let asked = 0
  window.confirm = (message) => {
    assert.match(message, /放弃未保存的修改/)
    asked++
    return true
  }
  const save = v.createCanvasSave(async () => ({ error: '不可写' }), () => {})
  save.open(1, doc([]))
  save.change(doc([card('t', 'text', { text: '未写入' })]))
  win.close()
  await new Promise((r) => setTimeout(r, 25))
  assert.deepEqual([asked, win.closed()], [1, 1])
})

test('模型服务表单区分三种模型，地址须是服务根路径，已有密钥只显示状态', () => {
  for (const base of ['http://remote.invalid/v1', 'https://a.invalid/chat/completions', 'https://a.invalid/images/generations', 'https://a.invalid/v1?token=x', 'https://user@a.invalid', '']) assert.ok(v.addressError(base), base)
  for (const base of ['http://127.0.0.1:8484/v1', 'https://a.invalid/api/v1']) assert.equal(v.addressError(base), '')
  const initial = { id: 'p', baseUrl: 'https://a.invalid/api/v1', keySet: true, model: '', imageModel: 'acme/paint', videoModel: 'acme/film' }
  const html = v.renderToStaticMarkup(v.createElement(v.ProfileForm, { initial }))
  for (const item of ['Base URL', 'API Key', '图片模型 ID', '视频模型 ID', '对话模型 ID', 'acme/paint', 'acme/film', 'type="password"', '留空保留原密钥', '读取模型列表', '保存服务']) assert.ok(html.includes(item), item)
})

test('新增图片和视频卡选用各自服务默认值，跳过未绑定服务，保留旧版选型回退', () => {
  const image = { id: 'a', keySet: true, imageModel: 'acme/paint' }
  const video = { id: 'b', keySet: true, videoModel: 'acme/film' }
  const profiles = [{ ...image, id: 'x', keySet: false }, image, video]
  assert.deepEqual(v.generationDefaults('gen-image', profiles), { profile: 'a', model: 'acme/paint' })
  assert.deepEqual(v.generationDefaults('gen-video', profiles), { profile: 'b', model: 'acme/film' })
  assert.deepEqual(v.generationDefaults('text', profiles), {})
  const previous = { profile: 'b', model: 'old-image', params: { n: 2 } }
  assert.deepEqual(v.generationDefaults('gen-image', [video], previous), previous)
})

test('目录读取拒绝空白密钥，已绑定时也不能悄悄复用旧密钥', () => {
  const base = 'https://example.invalid/v1'
  const bound = { id: 'p-11223344', baseUrl: base, keySet: true }
  for (const input of ['   ', '\t', '\u3000\u00a0', ' temporary', 'temporary ', 'temp orary']) {
    assert.equal(v.catalogAuthorization({}, base, input), null)
    assert.equal(v.catalogAuthorization(bound, base, input), null)
    assert.equal(v.catalogAuthorization(bound, base + '/new', input), null)
  }
  assert.deepEqual(v.catalogAuthorization({}, base, ''), {})
  assert.deepEqual(v.catalogAuthorization(bound, base, ''), { profile: bound.id })
  assert.equal(v.catalogAuthorization(bound, base + '/new', ''), null)
})

test('读取对话目录的确认与实际授权一致，未绑定服务不会请求使用旧密钥', () => {
  const base = 'https://example.invalid/v1'
  const service = { id: 'p-11223344', baseUrl: base + '/', keySet: true }
  assert.deepEqual(v.catalogAuthorization(service, base, ''), { profile: service.id })
  assert.deepEqual(v.catalogAuthorization({ ...service, keySet: false }, base, ''), {})
  assert.deepEqual(v.catalogAuthorization({}, base, ''), {})
  assert.equal(v.catalogAuthorization(service, base + '/new', ''), null)
  assert.deepEqual(v.catalogAuthorization(service, base + '/new', 'temporary'), { key: 'temporary' })
})

test('卡片删掉以后：没结束的生成要先停；记录按卡片归在一起，放回来还是原来的编号', () => {
  const d = doc([card('a', 'gen-image')])
  const runs = [run('1', 'a', { status: 'working', at: 1 }), run('2', 'gone', { at: 2 }), run('3', 'film', { kind: 'video', status: 'queued', at: 3, prompt: '平移', profile: 'p', model: 'm', params: { duration: 6 } }), run('4', 'gone', { at: 4 })]
  assert.deepEqual(v.busyIn(runs, new Set(['a', 'gone'])).map((r) => r.id), ['1'])
  assert.deepEqual(v.orphans(d, runs).map((g) => g.map((r) => r.id)), [['2', '4'], ['3']])
  const back = v.revived([runs[2]], { x: 5, y: 6 })
  assert.deepEqual([back.id, back.kind, back.text, back.profile, back.model, back.params, back.x, back.y], ['film', 'gen-video', '平移', 'p', 'm', { duration: 6 }, 5, 6])
  assert.deepEqual(v.orphans({ ...d, cards: [...d.cards, back] }, runs).length, 1)
})
