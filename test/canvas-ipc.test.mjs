// 画布接进调度器和主进程之后（A10）：接收方、密钥遮蔽、重启接着取，以及显示图片视频的专用地址。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { alive, harness, tempDir, until } from './helpers/harness.mjs'
import { png, studio } from './helpers/media.mjs'

const files = createRequire(import.meta.url)('../runtime/media-files.cjs')
function ask(w, kind, extra = {}) {
  const id = randomUUID()
  return new Promise((done) => {
    const on = (m) => {
      if (m.canvas?.id !== id) return
      w.child.off('message', on)
      done(m.canvas)
    }
    w.child.on('message', on)
    w.child.send({ protocol: 1, type: 'canvas', id, kind, ...extra })
  })
}
async function open(t, opts) {
  const s = await studio(t, opts)
  const key = 'sk-board-' + randomUUID()
  const h = harness(t, { env: { CORVIX_MEDIA_EVERY: '40' } })
  const w = h.launch()
  await w.ready()
  await w.command('settings', { action: 'save-profile', profile: { name: '演示服务', baseUrl: s.base, model: 'x' }, key })
  const profile = w.data.settings.profiles[0].id
  const { canvas } = await ask(w, 'create', { title: '宣传片' })
  const save = async (x, cards, edges = []) => {
    const { doc } = await ask(x, 'open', { canvas })
    return ask(x, 'save', { canvas, rev: doc.rev, doc: { title: '宣传片', cards, edges } })
  }
  return { ...s, key, h, w, profile, canvas, save }
}
const at = { x: 0, y: 0, w: 240 }

test('从新建到出图：没同意不发，同意绑定这个接收方；进展主动推给界面；重新绑定 Key 后要重新同意', async (t) => {
  const { w, profile, canvas, save, posts, key } = await open(t)
  const pushed = []
  w.child.on('message', (m) => m.canvas?.event === 'run' && pushed.push(m.canvas.run.status))
  await save(w, [{ id: 'g', kind: 'gen-image', ...at, profile, model: 'acme/paint', text: '乌鸦' }])
  const { models } = await ask(w, 'models', { profile })
  assert.deepEqual(models.map((m) => [m.id, m.kind]), [['acme/paint', 'image'], ['acme/film', 'video']])
  assert.ok(!('skus' in models[1]))
  const { quote } = await ask(w, 'quote', { canvas, card: 'g' })
  assert.equal(quote.granted, false)
  assert.match((await ask(w, 'run', { canvas, card: 'g', hash: quote.hash })).error, /还没有同意/)
  assert.match((await ask(w, 'grant', { canvas, card: 'g', bind: 'x' })).error, /刚刚变了/)
  assert.equal((await ask(w, 'grant', { canvas, card: 'g', bind: quote.bind })).error, undefined)
  assert.equal((await ask(w, 'run', { canvas, card: 'g', hash: quote.hash })).error, undefined)
  await until(() => pushed.includes('done'))
  assert.deepEqual([...new Set(pushed)], ['queued', 'working', 'done'])
  assert.equal(posts()[0].auth, 'Bearer ' + key)
  const { runs } = await ask(w, 'open', { canvas })
  assert.equal(runs[0].files.length, 1)
  // 换一个 Key 就是另一个接收方。
  await w.command('settings', { action: 'save-profile', profile: { id: profile, name: '演示服务', baseUrl: w.data.settings.profiles[0].baseUrl, model: 'x' }, key: 'sk-other-' + randomUUID() })
  const again = await ask(w, 'quote', { canvas, card: 'g' })
  assert.equal(again.quote.granted, false)
  assert.match((await ask(w, 'run', { canvas, card: 'g', hash: again.quote.hash })).error, /还没有同意/)
  assert.equal(posts().length, 1)
})

test('没绑定 Key、服务删掉、内容里有密钥，都说清；提示词里后来才保存的密钥也遮住', async (t) => {
  const { h, w, profile, canvas, save, key } = await open(t)
  const later = 'sk-later-' + randomUUID()
  assert.match((await save(w, [{ id: 't', kind: 'text', ...at, text: '用 ' + key }])).error, /已保存的密钥/)
  await save(w, [{ id: 'g', kind: 'gen-image', ...at, profile, model: 'acme/paint', text: '用 ' + later }])
  const dir = path.join(h.root, 'canvases', canvas)
  const add = (k, error) => w.command('settings', { action: 'save-profile', profile: { name: '另一个', baseUrl: 'https://x.example.invalid/v1', model: 'm' }, key: k }, error)
  const quote = async () => (await ask(w, 'quote', { canvas, card: 'g' })).quote
  // 画布写不进去、还没清理完时：界面照样遮住，生成也拦下。
  fs.chmodSync(dir, 0o500)
  try {
    await add(later, /没能清理/)
    assert.ok(!JSON.stringify(await ask(w, 'open', { canvas })).includes(later))
    const q = await quote()
    assert.match(q.problem, /已保存的密钥/)
    assert.equal(q.hash, undefined)
  } finally {
    fs.chmodSync(dir, 0o700)
  }
  // 清理完以后提示词里已经没有原文，用户看到和将要发出的都是遮住后的文字。
  await add('sk-next-' + randomUUID())
  const clean = await quote()
  assert.deepEqual([clean.problem, clean.prompt], [undefined, '用 ***'])
  await save(w, [{ id: 'g', kind: 'gen-image', ...at, profile: 'gone', model: 'acme/paint', text: '画' }])
  assert.match((await ask(w, 'quote', { canvas, card: 'g' })).quote.problem, /不在设置里/)
  for (const kind of ['nope', undefined]) assert.match((await ask(w, kind, { canvas })).error, /无效请求/)
  assert.match((await ask(w, 'open', { canvas: '../x' })).error, /没有这张画布/)
})

test('多层批量重开：上游未完成先阻止下游，选定旧版后按原编号恢复视频', { timeout: 45000 }, async (t) => {
  let release
  const { h, w, profile, canvas, save, posts, jobs, seen } = await open(t, {
    polls: ['pending'],
    hook({ at, body }, end) {
      if (at !== '/images' || !body.prompt.endsWith('甲')) return false
      release = () => end(200, { data: [1, 2].map(i => ({ b64_json: png(8, 6, [i, 20, 90]).toString('base64'), media_type: 'image/png' })), usage: { cost: 0.06 } })
      return true
    },
  })
  const cards = [
    { ...at, id: 't', kind: 'text', text: '演示' },
    { ...at, x: 270, id: 'a', kind: 'gen-image', profile, model: 'acme/paint', text: '甲', params: { n: 2 } },
    { ...at, x: 270, y: 320, id: 'b', kind: 'gen-image', profile, model: 'acme/paint', text: '乙' },
    { ...at, x: 550, id: 'v', kind: 'gen-video', profile, model: 'acme/film', text: '镜头', params: { duration: 4, resolution: '720p' } },
  ]
  const edges = [{ from: 't', to: 'a' }, { from: 't', to: 'b' },
    { from: 'a', to: 'v', role: 'first' }, { from: 'b', to: 'v', role: 'last' }]
  assert.ok((await save(w, cards, edges)).rev)
  const runs = () => JSON.parse(fs.readFileSync(path.join(h.root, 'canvases', canvas, 'runs.json'), 'utf8')).runs
  const run = id => runs().find(r => r.card === id)
  const quote = async card => (await ask(w, 'quote', { canvas, card })).quote
  const submit = async q => {
    const reply = await ask(w, 'run', { canvas, card: q.card, hash: q.hash })
    assert.equal(reply.error, undefined)
    return reply.run
  }
  const a = await quote('a')
  assert.equal((await ask(w, 'grant', { canvas, card: 'a', bind: a.bind })).error, undefined)
  await submit(a)
  await submit(await quote('b'))
  await until(() => !!release)
  try {
    const early = await quote('v')
    assert.match(early.problem, /先生成/)
    assert.equal(early.hash, undefined)
    assert.equal(posts().filter(x => x.at === '/videos').length, 0)
  } finally {
    release()
  }
  await until(() => ['a', 'b'].every(id => run(id)?.status === 'done'))
  const old = await quote('v')
  const [first, second] = run('a').files
  assert.notEqual(first.media, second.media)
  assert.equal(old.images[0].media, second.media)
  cards[1].pick = first.media
  assert.ok((await save(w, cards, edges)).rev)
  assert.ok((await ask(w, 'run', { canvas, card: 'v', hash: old.hash })).error)
  const chosen = await quote('v')
  assert.deepEqual(chosen.images, [{ role: 'first', media: first.media }, { role: 'last', media: run('b').files[0].media }])
  const video = await submit(chosen)
  await until(() => run('v')?.job === 'job-1')
  await w.close()
  const polls = () => seen.filter(x => x.at === '/videos/job-1').length
  const previous = polls()
  const next = h.launch()
  await next.ready()
  await until(() => polls() > previous)
  assert.equal((await ask(next, 'stop', { canvas, run: video.id })).error, undefined)
  await until(() => run('v').status === 'stopped')
  assert.equal(run('v').cost ?? null, null)
  const { doc } = await ask(next, 'open', { canvas })
  assert.deepEqual(doc.edges, edges)
  assert.equal(doc.cards.find(c => c.id === 'a').pick, first.media)
  jobs.set('job-1', ['completed'])
  assert.equal((await ask(next, 'resume', { canvas, run: video.id })).error, undefined)
  await until(() => run('v').status === 'done')
  assert.deepEqual([run('v').id, run('v').job, run('v').cost], [video.id, 'job-1', 0.6])
  assert.deepEqual(posts().map(x => x.at), ['/images', '/images', '/videos'])
  assert.equal(runs().length, 3)
})

test('视频生成中退出 Corvix 再打开：调度器能马上退出，重开后自己接着取，只提交一次', async (t) => {
  const { h, w, profile, canvas, save, posts } = await open(t, { polls: [...Array(40).fill('in_progress'), 'completed'] })
  await save(w, [{ id: 'v', kind: 'gen-video', ...at, profile, model: 'acme/film', text: '平移', params: { duration: 4, resolution: '720p' } }])
  const { quote } = await ask(w, 'quote', { canvas, card: 'v' })
  await ask(w, 'grant', { canvas, card: 'v', bind: quote.bind })
  await ask(w, 'run', { canvas, card: 'v', hash: quote.hash })
  await until(() => posts().length === 1)
  // until 不等异步条件，这里自己循环，确认任务编号真的落盘了再退出。
  while (!JSON.parse(fs.readFileSync(path.join(h.root, 'canvases', canvas, 'runs.json'), 'utf8')).runs[0].job) await new Promise((r) => setTimeout(r, 20))
  const from = Date.now()
  await w.close()
  assert.ok(Date.now() - from < 3000, '退出不等生成')
  const w2 = h.launch()
  await w2.ready()
  let run
  for (let i = 0; i < 200 && run?.status !== 'done'; i++) {
    run = (await ask(w2, 'open', { canvas })).runs[0]
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.deepEqual([run.status, run.cost, posts().length], ['done', 0.6, 1])
})

test('调度器跨进程重启：停掉只读恢复中的视频，补存、重开都不再查询', async (t) => {
  const { h, w, profile, canvas, save, posts, jobs, seen } = await open(t, { polls: ['in_progress'] })
  await save(w, [{ id: 'v', kind: 'gen-video', ...at, profile, model: 'acme/film', text: '平移' }])
  const { quote } = await ask(w, 'quote', { canvas, card: 'v' })
  await ask(w, 'grant', { canvas, card: 'v', bind: quote.bind })
  const { run } = await ask(w, 'run', { canvas, card: 'v', hash: quote.hash })
  const dir = path.join(h.root, 'canvases', canvas)
  const record = () => JSON.parse(fs.readFileSync(path.join(dir, 'runs.json'), 'utf8')).runs[0]
  await until(() => record().job === 'job-1' && seen.some((x) => x.at === '/videos/job-1'))
  const beat = path.join(dir, 'work', run.id, 'alive')
  const pid = Number(fs.readFileSync(beat, 'utf8'))
  await w.close()
  await until(() => !alive(pid))
  fs.utimesSync(beat, new Date(0), new Date(0))
  const count = seen.length
  // 在恢复时和按停止时都保持只读，避免把测试结果建立在争抢定时器上。
  fs.chmodSync(dir, 0o500)
  const next = h.launch()
  try {
    await next.ready()
    const current = (await ask(next, 'open', { canvas })).runs[0]
    assert.deepEqual([current.status, current.now], ['working', 'checking'])
    const result = await ask(next, 'stop', { canvas, run: run.id })
    assert.equal(result.error, undefined)
    assert.equal(record().status, 'working')
  } finally {
    fs.chmodSync(dir, 0o700)
  }
  await until(() => record().status === 'stopped', 3000)
  await next.close()
  const final = h.launch()
  await final.ready()
  await new Promise((resolve) => setTimeout(resolve, 650))
  const stopped = (await ask(final, 'open', { canvas })).runs[0]
  assert.deepEqual([stopped.status, stopped.job, stopped.sent, stopped.resumable], ['stopped', 'job-1', true, true])
  assert.equal(seen.length, count)
  jobs.set('job-1', ['completed'])
  assert.equal((await ask(final, 'resume', { canvas, run: run.id })).error, undefined)
  await until(() => record().status === 'done')
  assert.equal(posts().length, 1)
  assert.deepEqual(seen.slice(count).map((r) => r.at), ['/videos/job-1', '/videos/job-1/content?index=0'])
})

test('画布文件坏了：只影响那一张，任务和别的画布照常打开', async (t) => {
  const { h, w, canvas } = await open(t)
  await ask(w, 'create', { title: '好的' })
  await w.close()
  fs.writeFileSync(path.join(h.root, 'canvases', canvas, 'canvas.json'), '{坏')
  const w2 = h.launch()
  await w2.ready()
  const { list } = await ask(w2, 'list')
  assert.deepEqual(list.map((c) => [c.title, !!c.error]).sort(), [['好的', false], ['打不开的画布', true]].sort())
  assert.match((await ask(w2, 'open', { canvas })).error, /没有改动它/)
})

test('专用地址只给画布里登记过的文件；区间按要求给；链接、越界、别的名字都是 404', async (t) => {
  const base = tempDir(t, 'cx-media-')
  const id = randomUUID()
  const name = 'a'.repeat(64) + '.png'
  fs.mkdirSync(path.join(base, id, 'media'), { recursive: true })
  const data = png(20, 20)
  fs.writeFileSync(path.join(base, id, 'media', name), data)
  fs.writeFileSync(path.join(base, id, 'canvas.json'), '{}')
  fs.symlinkSync('/etc/hosts', path.join(base, id, 'media', 'b'.repeat(64) + '.png'))
  const get = async (url, range) => {
    const r = files.serve(base, new Request(url, range ? { headers: { range } } : {}))
    return [r.status, Buffer.from(await r.arrayBuffer()), r.headers]
  }
  const url = `corvix-media://${id}/${name}`
  const [ok, all, head] = await get(url)
  assert.deepEqual([ok, all.equals(data), head.get('content-type')], [200, true, 'image/png'])
  const [part, some, h2] = await get(url, 'bytes=2-5')
  assert.deepEqual([part, some.equals(data.subarray(2, 6)), h2.get('content-range')], [206, true, `bytes 2-5/${data.length}`])
  assert.ok((await get(url, 'bytes=-3'))[1].equals(data.subarray(-3)))
  for (const bad of ['bytes=9999-', 'bytes=5-2', 'bytes=', 'x']) assert.equal((await get(url, bad))[0], 416, bad)
  for (const bad of [`corvix-media://${id}/canvas.json`, `corvix-media://${id}/../canvas.json`, `corvix-media://${id}/${'b'.repeat(64)}.png`, `corvix-media://${id}/${'c'.repeat(64)}.png`, `corvix-media://x/${name}`, `file:///${name}`]) assert.equal((await get(bad))[0], 404, bad)
})

test('重启后打开画布，按失联前的点击编号核对已完成记录，不再提交', async (t) => {
  const { w, h, profile, canvas, save, posts } = await open(t)
  await save(w, [{ id: 'g', ...at, kind: 'gen-image', profile, model: 'acme/paint', text: '测试' }])
  const { quote } = await ask(w, 'quote', { canvas, card: 'g' })
  await ask(w, 'grant', { canvas, card: 'g', bind: quote.bind })
  const intent = randomUUID()
  let done = false
  w.child.on('message', (m) => {
    if (m.canvas?.event === 'run' && m.canvas.run.status === 'done') done = true
  })
  // 不消费 run 的应答，只等服务真正收到和调度器落盘。
  w.child.send({ type: 'canvas', protocol: 1, id: intent, kind: 'run', canvas, card: 'g', hash: quote.hash })
  await until(() => done)
  await w.close()
  const next = h.launch()
  await next.ready()
  const { runs } = await ask(next, 'open', { canvas })
  const result = runs.find((r) => r.intent === intent)
  assert.deepEqual([result?.status, result?.cost, posts().length], ['done', 0.03, 1])
})

test('设置页只读公开模型目录，不带凭据，保存仅画布服务后重开可报价，不触发生成', async (t) => {
  const s = await studio(t)
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  const key = randomUUID()
  const preview = await ask(w, 'catalog', { baseUrl: s.base })
  assert.deepEqual(preview.models.map((m) => m.id), ['acme/paint', 'acme/film'])
  assert.ok(s.seen.every((r) => !r.auth && r.method === 'GET'))
  assert.equal(s.seen.length, 2)
  const profile = { name: '图和视频', baseUrl: s.base, models: [], imageModel: 'acme/paint', videoModel: 'acme/film' }
  await w.command('settings', { action: 'save-profile', key, profile })
  assert.equal(s.seen.length, 2)
  const id = w.data.settings.profiles[0].id
  await w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'api', profile: id } }, /无效/)
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile: id, model: profile.videoModel } }, /无效/)
  assert.ok((await ask(w, 'catalog', { baseUrl: s.base + '/' + key })).error)
  assert.equal(s.seen.length, 2)
  await w.close()
  const x = h.launch()
  await x.ready()
  const p = x.data.settings.profiles[0]
  assert.deepEqual([p.keySet, p.model, p.imageModel, p.videoModel], [true, '', 'acme/paint', 'acme/film'])
  assert.ok(!JSON.stringify(x.data).includes(key))
  assert.ok(!fs.readFileSync(path.join(h.root, 'settings.json'), 'utf8').includes(key))
  const { canvas } = await ask(x, 'create', { title: '模型复验' })
  const cards = [{ id: 'g', ...at, kind: 'gen-image', profile: id, model: p.imageModel, text: '风景' }]
  assert.equal((await ask(x, 'save', { canvas, rev: 1, doc: { cards, edges: [] } })).error, undefined)
  const { quote } = await ask(x, 'quote', { canvas, card: 'g' })
  assert.ok(quote.hash)
  assert.equal(quote.granted, false)
  assert.equal(s.posts().length, 0)
})

test('媒体模型不能包含已知密钥，旧版编辑不会擦掉画布默认值，使用中的对话角色不能被清空', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  const key = randomUUID()
  const profile = { name: '共享', baseUrl: 'https://mock.invalid/api/v1', model: 'chat' }
  for (const field of ['imageModel', 'videoModel']) await w.command('settings', { action: 'save-profile', key, profile: { ...profile, [field]: key } }, /不能包含密钥/)
  await w.command('settings', { action: 'save-profile', key, profile: { ...profile, imageModel: 'paint' } })
  const id = w.data.settings.profiles[0].id
  await w.command('settings', { action: 'save-profile', profile: { ...profile, id } })
  assert.equal(w.data.settings.profiles[0].imageModel, 'paint')
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: { kind: 'api', profile: id } })
  await w.command('settings', { action: 'save-profile', profile: { ...profile, id, models: [] } }, /保留对话模型/)
  assert.equal(w.data.settings.profiles[0].model, 'chat')
  await w.command('settings', { action: 'save-profile', profile: { ...profile, id, imageModel: '' } })
  assert.equal(w.data.settings.profiles[0].imageModel, undefined)
})
