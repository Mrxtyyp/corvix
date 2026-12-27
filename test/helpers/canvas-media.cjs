// --compare-media。复用生产画布存储和媒体读取，只用临时目录里的合成文件。
const assert = require('node:assert/strict')
const { nativeImage } = require('electron')
const store = require('../../runtime/canvas-store.cjs')

function picture(width, height, seed) {
  // 固定图样和噪声，避免等色图片在压缩后只有几 KB。
  const pixels = Buffer.alloc(width * height * 4)
  for (let i = 0; i < pixels.length; i += 4) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    pixels[i] = seed >>> 24
    pixels[i + 1] = i / 4 % width
    pixels[i + 2] = i / 4 / width
    pixels[i + 3] = 255
  }
  return nativeImage.createFromBitmap(pixels, { width, height }).toPNG()
}

exports.create = (root, width, rows, doc, runs) => {
  const db = store.create({ root, exposes: () => false })
  const id = db.make(doc.title)
  const height = width * 3 / 4
  const files = Array.from({ length: 16 }, (_, i) => db.addMedia(id, picture(width, height, i + 1), 'image'))
  assert.equal(new Set(files.map(f => f.media)).size, files.length)
  assert.ok(files.every(f => f.w === width && f.h === height))
  // 480 张卡轮用八对原图。首列和次列错开一对，防止两张目标卡引用同一图片。
  const pairs = new Map(doc.cards.map((c, i) => {
    const start = ((i + Math.floor(i / rows)) % 8) * 2
    return [c.id, files.slice(start, start + 2)]
  }))
  assert.equal(runs.length, pairs.size * 2)
  for (const [i, run] of runs.entries()) run.files = [pairs.get(run.card)[i % 2]]
  db.save(id, 1, doc)
  db.change(id, log => { log.runs = runs })
  function reply(req) {
    if (req.kind === 'list') return { list: db.list().filter(b => b.id === id) }
    assert.equal(req.canvas, id)
    if (req.kind === 'open') return { doc: db.doc(id), runs: db.runs(id).runs }
    assert.equal(req.kind, 'save')
    return { rev: db.save(id, req.rev, req.doc).rev }
  }
  async function check({ js, frame, point, click }) {
    const targets = ['c0-0', 'c1-0']
    const url = (card, index) => 'corvix-media://' + id + '/' + pairs.get(card)[index].media
    const decoded = async (selector, expected) => {
      await frame(`() => document.querySelector(${JSON.stringify(selector)})?.src === ${JSON.stringify(expected)}`)
      const [src, w, h] = await js(async s => {
        const img = document.querySelector(s)
        await img.decode()
        return [img.currentSrc, img.naturalWidth, img.naturalHeight]
      }, selector)
      assert.deepEqual([src, w, h], [expected, width, height])
    }
    const open = async first => {
      await frame(() => !!document.querySelector('.boards li button'))
      const pos = await point('.boards li button')
      const start = performance.now()
      click(pos)
      await Promise.all(targets.map((c, i) => decoded('[data-card=' + c + '] img', url(c, i ? 1 : first))))
      const elapsed = performance.now() - start
      assert.deepEqual(await js(() => ['[data-card]', '[data-edge]'].map(s => document.querySelectorAll(s).length)), [480, 912])
      return elapsed.toFixed(1)
    }
    const initial = await open(1)
    const select = [], version = []
    // 4 轮预热，20 轮计时，最后单独把第一张留在旧版再重开。
    for (let i = 0; i <= 24; i++) {
      const card = targets[i % 2]
      const target = await point('[data-card=' + card + '] header')
      const begin = performance.now()
      click(target)
      await frame(`() => !!document.querySelector('[data-card=${card}].on')`)
      const selected = performance.now() - begin
      click(await point('.cv-panel nav button:nth-child(2)'))
      await frame(() => document.querySelectorAll('.cv-files img').length === 2)
      const expected = url(card, Math.floor(i / 2) % 2)
      const pos = await point('.cv-files li:not(.on) .row button:first-child')
      const start = performance.now()
      click(pos)
      await Promise.all(['.cv-card.on img', '.cv-files .on img'].map(s => decoded(s, expected)))
      if (i >= 4 && i < 24) {
        version.push(performance.now() - start)
        select.push(selected)
      }
    }
    click(await point('[aria-label=全部画布]'))
    await frame(() => !!document.querySelector('.boards li button'))
    assert.deepEqual(targets.map(c => db.doc(id).cards.find(k => k.id === c).pick), targets.map((c, i) => pairs.get(c)[i].media))
    assert.deepEqual(db.runs(id).runs, runs)
    const reopened = await open(0)
    console.log('compare-media', width, height, 'files', files.length, 'bytes', files.reduce((sum, f) => sum + f.bytes, 0),
      'open/reopen ms', initial, reopened)
    for (const [name, times] of Object.entries({ select, version })) {
      assert.equal(times.length, 20)
      times.sort((a, b) => a - b)
      console.log(name, 'n', times.length, 'p50/p95 ms', times[9].toFixed(1), times[18].toFixed(1))
    }
  }
  return { reply, check }
}
