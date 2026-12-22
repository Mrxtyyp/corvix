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
  stdin: { contents: `export * from './canvas-view'\nexport { suited, Panel } from './canvas-panel'\nexport { sendAll, sendOne } from './canvas-api'\nexport { Card } from './canvas-cards'\nexport { createElement } from 'react'\nexport { renderToStaticMarkup } from 'react-dom/server'`, resolveDir: path.resolve(import.meta.dirname, '../src'), loader: 'ts' },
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
  assert.deepEqual([await going, sent], [[], ['grant a']])
  halt = false
  sent = []
  await go([quote('a'), quote('b'), quote('d')], async (kind, x) => (sent.push(kind + ' ' + x.card), kind === 'run' && (halt = true), {}))
  assert.deepEqual(sent, ['grant a', 'run a'])
  halt = false
  sent = []
  const lost = await go([quote('a'), quote('b'), quote('d', { bind: 'other' })], async (kind, x) => (sent.push(kind + ' ' + x.card), kind === 'run' && x.card === 'a' ? { error: '价格变了' } : {}))
  assert.deepEqual([lost, sent], [['价格变了'], ['grant a', 'run a', 'run b', 'grant d', 'run d']])
})
