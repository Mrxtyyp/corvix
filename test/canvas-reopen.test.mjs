// 画布保存、关闭、重开的一致性（#58）：首尾帧、文字和多个生成版本放在同一张画布里。
// 只读写临时目录，不起媒体服务；生成记录直接写入，不发请求。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { tempDir } from './helpers/harness.mjs'
import { png } from './helpers/media.mjs'

const require = createRequire(import.meta.url)
const canvas = require('../runtime/canvas-store.cjs')
const out = await build({ entryPoints: [path.resolve(import.meta.dirname, '../src/canvas-view.ts')], bundle: true, format: 'esm', write: false, platform: 'neutral' })
const view = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'))

// 文字 → 生成图片（三个版本）→ 视频首帧；导入的图片 → 视频尾帧；文字也连到视频。
function scene(t) {
  const root = fs.realpathSync(tempDir(t, 'cx-reopen-'))
  const open = () => canvas.create({ root, exposes: () => false })
  const store = open()
  const id = store.make('山湖')
  const source = path.join(root, '参考图 一.png')
  fs.writeFileSync(source, png(8, 6, [10, 20, 30]))
  const last = store.importPicture(id, source)
  const made = [1, 2, 3].map((n) => store.addMedia(id, png(8, 6, [n * 40, 0, 0]), 'image'))
  const run = (n, files) => ({ id: 'r' + n, card: 'g', kind: 'image', at: n, status: 'done', params: {}, prompt: '湖', images: [], files, cost: 0.03, sent: true })
  store.change(id, (all) => void all.runs.push(run(1, made.slice(0, 2)), run(2, made.slice(2))))
  const doc = {
    title: '山湖',
    cards: [
      { id: 't', kind: 'text', x: -120.25, y: 40.5, w: 220, text: '月色\n到日出' },
      { id: 'g', kind: 'gen-image', x: 200, y: 0, w: 260, text: '湖', profile: 'p1', model: 'acme/paint', params: { resolution: '2K', n: 2 }, pick: made[0].media },
      { id: 'i', kind: 'image', x: 200, y: 400.75, w: 240, media: last.media, name: last.name },
      { id: 'v', kind: 'gen-video', x: 600, y: 120, w: 300, text: '平移', profile: 'p1', model: 'acme/film', params: { duration: 6, audio: false } },
    ],
    edges: [{ from: 't', to: 'g' }, { from: 't', to: 'v' }, { from: 'g', to: 'v', role: 'first' }, { from: 'i', to: 'v', role: 'last' }],
    view: { x: -30.5, y: 12, z: 0.8 },
  }
  store.save(id, store.doc(id).rev, doc)
  return { root, open, id, doc, made, last }
}
const body = ({ title, cards, edges, view }) => ({ title, cards, edges, view })
const shown = (store, id) => view.shownFile(store.doc(id).cards.find((c) => c.id === 'g'), store.runs(id).runs)

test('保存后重开：位置、文字、参数、连线、首尾帧和视图都不变，反复存取也不漂移', (t) => {
  const s = scene(t)
  for (let i = 0; i < 3; i++) {
    const store = s.open()
    const now = store.doc(s.id)
    assert.deepEqual(body(now), s.doc)
    store.save(s.id, now.rev, body(now))
  }
  const now = s.open().doc(s.id)
  assert.deepEqual(body(now), s.doc)
  assert.equal(now.rev, 5, '新建是 1，存过四次')
  assert.deepEqual(view.sourcesOf(now, 'v').map((x) => [x.card.id, x.edge.role]), [['t', undefined], ['g', 'first'], ['i', 'last']])
})

test('版本选择：每次改选后重开都是选中的那一版；取消选择就用最近一次的；下游连线不受影响', (t) => {
  const s = scene(t)
  for (const [pick, index] of [[s.made[1].media, 1], [s.made[2].media, 2], [s.made[0].media, 0], [undefined, 2]]) {
    const store = s.open()
    const now = store.doc(s.id)
    store.save(s.id, now.rev, view.change(body(now), 'g', { pick }))
    const again = s.open()
    assert.deepEqual([shown(again, s.id).index, shown(again, s.id).file.media, shown(again, s.id).total], [index, s.made[index].media, 3])
    assert.equal(again.doc(s.id).cards.find((c) => c.id === 'g').pick, pick)
    assert.deepEqual(again.doc(s.id).edges, s.doc.edges)
    assert.ok(again.readMedia(s.id, shown(again, s.id).file.media, 'image').length, '选中的文件能读出来')
  }
})

test('重开后又生成了新版本：已选的保持不动，没选的跟到最新', (t) => {
  const s = scene(t)
  const store = s.open()
  const next = store.addMedia(s.id, png(8, 6, [0, 200, 0]), 'image')
  store.change(s.id, (all) => void all.runs.push({ ...all.runs[0], id: 'r3', at: 3, files: [next] }))
  assert.equal(shown(s.open(), s.id).file.media, s.made[0].media)
  const now = store.doc(s.id)
  store.save(s.id, now.rev, view.change(body(now), 'g', { pick: undefined }))
  assert.equal(shown(s.open(), s.id).file.media, next.media)
})

test('素材文件不见了：画布照常打开和保存，卡片和连线都留着，读取时说清是哪种问题', (t) => {
  const s = scene(t)
  const media = (name) => path.join(s.root, 'canvases', s.id, 'media', name)
  fs.renameSync(media(s.last.media), path.join(s.root, 'moved.png'))
  fs.writeFileSync(media(s.made[0].media), png(8, 6, [9, 9, 9]))
  const store = s.open()
  const now = store.doc(s.id)
  assert.deepEqual(body(now), s.doc)
  assert.throws(() => store.readMedia(s.id, s.last.media, 'image'), /这个文件不在了/)
  assert.throws(() => store.readMedia(s.id, s.made[0].media, 'image'), /被改过或损坏了，请重新导入/)
  // 靠卡片上的文件名能找到是哪一张。
  assert.deepEqual(now.cards.filter((c) => c.media === s.last.media).map((c) => [c.id, c.name]), [['i', '参考图 一.png']])
  store.save(s.id, now.rev, view.change(body(now), 't', { x: 5 }))
  const again = s.open().doc(s.id)
  assert.equal(again.cards.length, 4)
  assert.deepEqual(again.edges, s.doc.edges)
  // 原来就有的素材缺了不拦保存；新放进来的必须真的在。
  const ghost = { id: 'x', kind: 'image', x: 0, y: 0, w: 240, media: 'f'.repeat(64) + '.png' }
  assert.throws(() => store.save(s.id, again.rev, { ...body(again), cards: [...again.cards, ghost] }), /这个文件不在了/)
  assert.equal(s.open().doc(s.id).rev, again.rev, '被拒绝的保存不改动画布')
  // 放回去就恢复。
  fs.renameSync(path.join(s.root, 'moved.png'), media(s.last.media))
  assert.ok(s.open().readMedia(s.id, s.last.media, 'image').length)
})
