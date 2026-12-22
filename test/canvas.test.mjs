// 图像视频画布的底层（A10）：能力表、金额、请求、保存、生成。只用回环服务，不联网、不花钱。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { tempDir, until } from './helpers/harness.mjs'
import { IMAGE, jpeg, mp4, png, studio, VIDEO } from './helpers/media.mjs'

const require = createRequire(import.meta.url)
const api = require('../runtime/media-api.cjs')
const canvas = require('../runtime/canvas-store.cjs')
const { create } = require('../runtime/canvas-runs.cjs')
const KEY = 'sk-canvas-test-key'
const card = (id, kind, more = {}) => ({ id, kind, x: 0, y: 0, w: 240, ...more })

// 一套画布底层。again() 模拟关掉再打开。
async function bench(t, opts = {}) {
  const root = fs.realpathSync(tempDir(t, 'cx-canvas-'))
  const s = await studio(t, opts)
  const events = []
  const open = []
  const service = (id) => (id === 'p1' ? { ok: true, id, name: '演示服务', host: '127.0.0.1', base: opts.base ?? s.base, key: KEY, bind: 'bind-1' } : { ok: false, reason: '没有这个模型服务' })
  const exposes = (x) => String(x).includes(KEY)
  const make = () => {
    const store = canvas.create({ root, exposes })
    const runs = create({ root, store, service, exposes, secrets: () => [KEY], clean: (x) => String(x).replaceAll(KEY, '***'), emit: (e) => events.push(e), every: 40 })
    open.push(runs)
    return { store, runs }
  }
  t.after(() => open.forEach((r) => r.close()))
  let now = make()
  const id = now.store.make('测试')
  const put = (cards, edges = []) => now.store.save(id, now.store.doc(id).rev, { title: '测试', cards, edges })
  const last = () => now.runs.runs(id).at(-1)
  const ended = async (n = 1) => (await until(() => now.runs.runs(id).filter((r) => !['queued', 'working'].includes(r.status)).length >= n), last())
  const go = async (c) => {
    const q = await now.runs.quote(id, c)
    assert.equal(q.problem, undefined)
    if (!q.granted) now.runs.grant(id, q.bind)
    return now.runs.run(id, c, q.hash)
  }
  return {
    ...s, root, id, events, put, last, ended, go,
    get store() { return now.store },
    get runs() { return now.runs },
    again() {
      now.runs.close()
      now = make()
      now.runs.restore()
    },
  }
}
const paint = (more = {}) => card('g', 'gen-image', { profile: 'p1', model: 'acme/paint', text: '一只乌鸦', ...more })
const film = (more = {}) => card('v', 'gen-video', { profile: 'p1', model: 'acme/film', text: '慢慢平移', params: { duration: 6, resolution: '720p' }, ...more })

test('能力表：只留用得上的模型；要声音视频输入的、只出矢量图的、没有编号的都不列', () => {
  assert.deepEqual(api.imageModel(IMAGE), { id: 'acme/paint', kind: 'image', name: 'Acme Paint', resolution: ['1K', '2K'], aspect: ['1:1', '16:9'], quality: [], count: 4, refs: { min: 0, max: 2 }, format: 'png' })
  assert.equal(api.imageModel({ id: 'x', supported_parameters: { output_format: { type: 'enum', values: ['svg'] } } }), null)
  assert.equal(api.imageModel({}), null)
  const v = api.videoModel(VIDEO)
  assert.deepEqual([v.duration, v.frames, v.refs.max, v.audio], [[4, 6], ['first_frame', 'last_frame'], 0, true])
  assert.equal(api.videoModel({ ...VIDEO, required_input_modalities: ['image', 'audio'] }), null)
  // -1 是由模型决定时长，不提供；只写“接受图片”的当参考图用。
  assert.deepEqual(api.videoModel({ ...VIDEO, supported_durations: [-1, 8, 4] }).duration, [4, 8])
  assert.equal(api.videoModel({ ...VIDEO, input_modalities: [{ type: 'image' }] }).refs.max, 3)
})

test('预计金额：按所选清晰度和张数算；多家供应商给范围；按 token 计费和没见过的写法说不知道', () => {
  const e = (...pricing) => ({ pricing })
  const out = (cost_usd, variant, unit = 'image') => ({ billable: 'output_image', unit, cost_usd, variant })
  const near = (r, min, max = min) => assert.ok(r && Math.abs(r.min - min) < 1e-9 && Math.abs(r.max - max) < 1e-9, JSON.stringify(r))
  near(api.imageCost([e(out(0.03), out(0.05, '2k'))], { resolution: '2K', n: 2 }, 0), 0.1)
  near(api.imageCost([e(out(0.03), out(0.05, '2k'))], { resolution: '1K', n: 1 }, 0), 0.03, 0.05)
  near(api.imageCost([e(out(0.04, 'low_1k'), out(0.09, 'high_1k'))], { resolution: '1K', quality: 'high' }, 0), 0.09)
  near(api.imageCost([e(out(0.03), { billable: 'input_image', unit: 'image', cost_usd: 0.01 }), e(out(0.05))], {}, 2), 0.05)
  assert.equal(api.imageCost([e(out(0.00003, undefined, 'token'))], {}, 0), null)
  assert.equal(api.imageCost([e(out(0.03)), e(out(0.00003, undefined, 'token'))], {}, 0), null)
  assert.equal(api.imageCost([], {}, 0), null)
  assert.equal(api.imageCost(null, {}, 0), null)
  const video = (skus, p = {}, c = {}) => api.videoCost({ skus, fallback: '' }, { duration: 6, ...p }, c)
  near(video({ duration_seconds_720p: '0.1', duration_seconds_1080p: '0.2' }, { resolution: '720p' }), 0.6)
  near(video({ duration_seconds_720p: '0.1', duration_seconds_1080p: '0.2' }), 0.6, 1.2)
  near(video({ duration_seconds_with_audio: '0.4', duration_seconds_without_audio: '0.2' }, { audio: false }), 1.2)
  near(video({ duration_seconds_with_audio: '0.4', duration_seconds_without_audio: '0.2' }, { audio: true }), 2.4)
  near(video({ cents_per_video_output_second_720p: '5', cents_per_image_input: '2' }, { resolution: '720p' }, { frames: 1 }), 0.32)
  near(video({ cents_per_second_output: '1', minimum_cents_per_generation: '56' }), 0.56)
  assert.equal(video({ video_tokens: '0.000007' }), null)
  assert.equal(video({ 没见过的写法: '1' }), null)
  assert.equal(video({}), null)
})

test('组请求：参数超出能力、缺提示词、参考图太多、首尾帧和参考图混用，都在发送前说清', () => {
  const m = api.imageModel(IMAGE)
  const v = api.videoModel(VIDEO)
  const pic = (role) => ({ role, url: 'data:x' })
  assert.deepEqual(api.build(m, { resolution: '2K', aspect: '16:9', n: 2 }, ' 画 ', [pic('ref')]).body, { model: 'acme/paint', prompt: '画', n: 2, resolution: '2K', aspect_ratio: '16:9', output_format: 'png', input_references: [{ type: 'image_url', image_url: { url: 'data:x' } }] })
  assert.deepEqual(api.build(v, { duration: 6, resolution: '720p' }, '动', [pic('last'), pic('first')]).body.frame_images.map((x) => x.frame_type), ['first_frame', 'last_frame'])
  assert.equal(api.build(v, {}, '动', []).body.duration, 4, '没选时长就用最短的，也写进请求')
  for (const [args, re] of [
    [[m, { resolution: '8K' }, '画', []], /清晰度“8K”这个模型不支持/],
    [[m, { n: 9 }, '画', []], /一次最多生成 4 张/],
    [[m, {}, '  ', []], /还没有提示词/],
    [[m, {}, '画', [pic('ref'), pic('ref'), pic('ref')]], /参考图最多 2 张，现在连了 3 张/],
    [[m, {}, '画', [pic('first')]], /只能用在视频上/],
    [[v, {}, '动', [pic('first'), pic('ref')]], /不能同时用/],
    [[v, {}, '动', [pic('first'), pic('first')]], /首帧只能有一张/],
    [[v, {}, '动', [pic('last')]], /也要有首帧/],
    [[v, {}, '动', [pic('ref')]], /不支持参考图/],
    [[v, { duration: 5 }, '动', []], /时长“5”这个模型不支持/],
  ]) assert.throws(() => api.build(...args), re)
})

test('认文件只看内容：图片尺寸读得对，网页、SVG、截断的和谎称类型的都不认', () => {
  assert.deepEqual(api.sniff(png(40, 30)), { type: 'png', kind: 'image', w: 40, h: 30 })
  assert.deepEqual(api.sniff(jpeg(640, 480)), { type: 'jpeg', kind: 'image', w: 640, h: 480 })
  assert.equal(api.sniff(mp4()).type, 'mp4')
  for (const bad of ['<svg xmlns="http://www.w3.org/2000/svg"/>', '<html>', '', 'GIF89a..........................']) assert.equal(api.sniff(Buffer.from(bad)), null)
  for (const cut of [png(4, 4).subarray(0, 20), jpeg(4, 4).subarray(0, 9), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])]) assert.equal(api.sniff(cut), null)
  assert.equal(api.sniff(png(0, 5)), null)
})

test('服务地址：只接受 https 和本机回环，不能夹带账号和参数', () => {
  assert.equal(api.root('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1')
  for (const bad of ['http://openrouter.ai/api/v1', 'https://a:b@openrouter.ai', 'https://openrouter.ai/?x=1', 'file:///etc/hosts', 'x']) assert.throws(() => api.root(bad))
})

test('画布内容：能连的才让连，不能绕圈；认不得的字段去掉，结构不对整份拒绝', () => {
  const ok = canvas.tidy({ title: ' 甲\n乙 ', cards: [card('t', 'text', { text: '字', 坏: 1 }), paint(), film()], edges: [{ from: 't', to: 'g', role: 'last' }, { from: 'g', to: 'v' }], view: { x: 1, y: 2, z: 99 } })
  assert.deepEqual([ok.title, ok.view.z, ok.edges, ok.cards[0]], ['甲 乙', 4, [{ from: 't', to: 'g' }, { from: 'g', to: 'v', role: 'first' }], { id: 't', kind: 'text', x: 0, y: 0, w: 240, text: '字' }])
  const g = (id) => paint({ id })
  for (const [doc, re] of [
    [{ cards: [g('a'), g('b')], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }] }, /绕成了一圈/],
    [{ cards: [g('a')], edges: [{ from: 'a', to: 'a' }] }, /没有连好/],
    [{ cards: [film(), g('b')], edges: [{ from: 'v', to: 'b' }] }, /不能连/],
    [{ cards: [card('t', 'text'), g('b')], edges: [{ from: 't', to: 'b' }, { from: 't', to: 'b' }] }, /连了两次/],
    [{ cards: [g('a'), g('a')], edges: [] }, /编号相同/],
    [{ cards: [card('t', 'text', { x: NaN })], edges: [] }, /位置不对/],
    [{ cards: [card('t', 'text', { text: 'x'.repeat(20001) })], edges: [] }, /最多写/],
    [{ cards: [card('i', 'image', { media: '../../etc/passwd' })], edges: [] }, /没有图片/],
    [{ cards: [card('x', 'script')], edges: [] }, /内容不对/],
    [null, /内容不对/],
  ]) assert.throws(() => canvas.tidy(doc), re)
})

test('保存：修订号对不上就拒绝；含已保存的密钥不写进磁盘；移走后能找回；名字不能带出目录', async (t) => {
  const b = await bench(t)
  const d = b.put([card('t', 'text', { text: '你好' })])
  assert.throws(() => b.store.save(b.id, d.rev - 1, d), /别处改过/)
  assert.throws(() => b.put([card('t', 'text', { text: '用 ' + KEY })]), /已保存的密钥/)
  assert.equal(b.store.doc(b.id).cards[0].text, '你好')
  const file = path.join(b.root, '我的图.png')
  fs.writeFileSync(file, png(10, 5))
  const pic = b.store.importPicture(b.id, file)
  assert.deepEqual([pic.w, pic.h, pic.name], [10, 5, '我的图.png'])
  b.put([card('i', 'image', { media: pic.media })])
  assert.throws(() => b.put([card('i', 'image', { media: 'a'.repeat(64) + '.png' })]), /不在了/)
  fs.writeFileSync(file, '<svg/>')
  assert.throws(() => b.store.importPicture(b.id, file), /只支持/)
  for (const bad of ['../canvas.json', '..', '', 'runs.json', pic.media + '/..']) assert.throws(() => b.store.mediaPath(b.id, bad), /没有这个文件/)
  const link = 'b'.repeat(64) + '.png'
  fs.symlinkSync('/etc/hosts', b.store.at(b.id, 'media', link))
  assert.throws(() => b.store.mediaPath(b.id, link), /不在了/)
  for (const bad of ['..', '../x', '']) assert.throws(() => b.store.doc(bad), /没有这张画布/)
  const kept = b.store.remove(b.id)
  assert.equal(b.store.list().length, 0)
  assert.ok(fs.existsSync(path.join(kept, 'media', pic.media)))
})

test('生成图片：点之前看得到要发什么；请求和看到的一致；只发给这个服务；结果、扣费都存下', async (t) => {
  const b = await bench(t)
  const file = path.join(b.root, 'a.png')
  fs.writeFileSync(file, png(9, 9))
  const pic = b.store.importPicture(b.id, file)
  b.put([card('t', 'text', { text: '水墨' }), card('i', 'image', { media: pic.media }), paint({ params: { resolution: '2K', n: 2 } })], [{ from: 't', to: 'g' }, { from: 'i', to: 'g' }])
  const q = await b.runs.quote(b.id, 'g')
  assert.deepEqual([q.prompt, q.host, q.granted, q.model.name, q.images], ['水墨\n\n一只乌鸦', '127.0.0.1', false, 'Acme Paint', [{ media: pic.media, role: 'ref' }]])
  assert.ok(Math.abs(q.estimate.max - 0.11) < 1e-9, JSON.stringify(q.estimate))
  assert.equal(b.posts().length, 0, '看价格不会发出生成请求')
  assert.ok(b.seen.every((x) => x.auth === undefined), '读公开列表不带 Key')
  await assert.rejects(b.runs.run(b.id, 'g', q.hash), /还没有同意/)
  b.runs.grant(b.id, q.bind)
  await b.runs.run(b.id, 'g', q.hash)
  const r = await b.ended()
  assert.deepEqual([r.status, r.files.length, r.cost, r.files[0].w], ['done', 2, 0.06, 8])
  const [post] = b.posts()
  assert.equal(b.posts().length, 1)
  assert.deepEqual([post.at, post.auth, post.body.prompt, post.body.n, post.body.resolution], ['/images', 'Bearer ' + KEY, '水墨\n\n一只乌鸦', 2, '2K'])
  assert.equal(post.body.input_references[0].image_url.url, 'data:image/png;base64,' + png(9, 9).toString('base64'))
  // Key 不落盘，临时目录清掉，内部字段不给界面。
  const all = fs.readdirSync(b.root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => fs.readFileSync(path.join(d.parentPath, d.name), 'latin1')).join('')
  assert.ok(!all.includes(KEY))
  assert.deepEqual(fs.readdirSync(b.store.at(b.id, 'work')), [])
  assert.ok(!('bind' in r) && !('base' in r))
  assert.equal(b.store.list()[0].spent, 0.06)
})

test('看过之后改了内容、换了图，原来的确认作废；没生成的上游、同一张卡片重复点都拦下', async (t) => {
  const b = await bench(t, { hook: ({ method, at }, end) => method === 'POST' && at === '/images' && void setTimeout(() => end(200, { data: [{ b64_json: png().toString('base64') }] }), 300) !== undefined })
  b.put([paint()])
  const q = await b.runs.quote(b.id, 'g')
  b.runs.grant(b.id, q.bind)
  b.put([paint({ text: '两只乌鸦' })])
  await assert.rejects(b.runs.run(b.id, 'g', q.hash), /刚刚变了/)
  b.put([paint(), paint({ id: 'h' })], [{ from: 'g', to: 'h' }])
  assert.match((await b.runs.quote(b.id, 'h')).problem, /还没有生成/)
  assert.equal(b.posts().length, 0)
})

for (const [name, reply, want, sent] of [
  ['余额不足', (end) => end(402, { error: { message: 'Insufficient credits' } }), /余额不足/, false],
  ['限流', (end) => end(429, { error: { message: 'slow' } }), /太频繁/, false],
  ['参数不对', (end) => end(400, { error: { message: 'bad size' } }), /不接受这组参数 · bad size/, false],
  ['服务出错', (end) => end(502, { error: { message: 'x' } }), /HTTP 502/, true],
  ['返回的不是图片', (end) => end(200, { data: [{ b64_json: Buffer.from('<svg/>').toString('base64') }], usage: { cost: 0.04 } }), /不是能识别的图片/, true],
  ['没有图片', (end) => end(200, { data: [] }), /没有返回图片/, true],
  ['要求跳转', (end) => end(302, '', { location: 'https://evil.example/' }), /跳转到别的地址/, false],
  ['不是 JSON', (end) => end(200, '<html>'), /不是有效的 JSON/, true],
  ['错误里带着 Key', (end) => end(400, { error: { message: 'bad key ' + KEY } }), /bad key \*\*\*/, false],
]) {
  test('图片生成失败 · ' + name + '：说清原因和可能不可能扣了费，不自动重发', async (t) => {
    const b = await bench(t, { hook: ({ method, at }, end) => method === 'POST' && at === '/images' && reply(end) })
    b.put([paint()])
    await b.go('g')
    const r = await b.ended()
    assert.equal(r.status, 'failed')
    assert.match(r.error, want)
    assert.equal(r.sent, sent)
    assert.equal(b.posts().length, 1)
    assert.ok(!JSON.stringify(r).includes(KEY))
  })
}

test('连不上服务：确定没有发出去', async (t) => {
  const b = await bench(t)
  b.put([paint()])
  const q = await b.runs.quote(b.id, 'g')
  b.runs.grant(b.id, q.bind)
  // 列表已经读到了，这时服务关掉。
  const http = await import('node:http')
  const dead = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)) }) })
  await assert.rejects(api.image(`http://127.0.0.1:${dead}`, KEY, {}), (e) => /连不上服务 · ECONNREFUSED/.test(e.message) && e.sent === false)
})

test('生成视频：只提交一次，按编号查到完成，从同一个服务下载；不理会返回的外部地址', async (t) => {
  const b = await bench(t)
  b.put([film()])
  const q = await b.runs.quote(b.id, 'v')
  assert.ok(Math.abs(q.estimate.max - 0.6) < 1e-9)
  await b.go('v')
  const r = await b.ended()
  assert.deepEqual([r.status, r.files[0].type, r.cost, r.job], ['done', 'mp4', 0.6, 'job-1'])
  assert.deepEqual(b.posts().map((x) => x.body), [{ model: 'acme/film', prompt: '慢慢平移', duration: 6, resolution: '720p', generate_audio: false }])
  assert.ok(b.seen.some((x) => x.at === '/videos/job-1/content?index=0'))
})

test('视频生成中关掉再打开：接着取，不重新提交', async (t) => {
  const b = await bench(t, { polls: [...Array(30).fill('in_progress'), 'completed'] })
  b.put([film()])
  await b.go('v')
  await until(() => b.last().job)
  b.again()
  const r = await b.ended()
  assert.deepEqual([r.status, r.job, b.posts().length], ['done', 'job-1', 1])
})

test('视频：服务说失败就如实说；查询一直不通时能手动接着取，不会再扣一次', async (t) => {
  const bad = await bench(t, { hook: ({ at }, end) => at === '/videos/job-1' && end(200, { id: 'job-1', status: 'failed', error: 'content policy' }) })
  bad.put([film()])
  await bad.go('v')
  const f = await bad.ended()
  assert.deepEqual([f.status, f.error, f.resumable], ['failed', '服务生成失败 · content policy', undefined])
  let down = true
  const b = await bench(t, { hook: ({ at }, end) => down && at === '/videos/job-1' && end(401, { error: { message: 'x' } }) })
  b.put([film()])
  await b.go('v')
  const r = await b.ended()
  assert.deepEqual([r.status, r.resumable], ['failed', true])
  down = false
  b.runs.resume(b.id, r.id)
  await until(() => b.last().status === 'done')
  assert.equal(b.posts().length, 1)
  assert.equal(b.last().error, undefined)
})

test('图片生成中关掉再打开：等上次的进程收完，图不丢；进程真的没了就说结果未知，不重发', async (t) => {
  let release
  const wait = () => new Promise((r) => (release = r))
  const slow = { hook: ({ method, at }, end) => method === 'POST' && at === '/images' && (wait().then(() => end(200, { data: [{ b64_json: png(7, 7).toString('base64') }], usage: { cost: 0.03 } })), true) }
  const b = await bench(t, slow)
  b.put([paint()])
  await b.go('g')
  await until(() => release)
  // 像电脑刚睡醒那样：心跳是很久以前的，但进程还活着。
  b.runs.close()
  const beat = path.join(b.store.at(b.id, 'work', b.runs.runs(b.id)[0].id), 'alive')
  const stop = setInterval(() => fs.utimesSync(beat, 1, 1), 5)
  b.again()
  await new Promise((r) => setTimeout(r, 1500))
  assert.equal(b.last().status, 'working', '还在等，没有当成丢了')
  clearInterval(stop)
  release()
  const r = await b.ended()
  assert.deepEqual([r.status, r.files[0].w, r.cost, b.posts().length], ['done', 7, 0.03, 1])

  release = null
  const c = await bench(t, slow)
  c.put([paint()])
  const { run } = await c.go('g')
  await until(() => release)
  const dir = c.store.at(c.id, 'work', run.id)
  c.runs.close()
  process.kill(Number(fs.readFileSync(path.join(dir, 'alive'), 'utf8')), 'SIGKILL')
  const old = Date.now() / 1000 - 60
  fs.utimesSync(path.join(dir, 'alive'), old, old)
  c.again()
  const u = await c.ended()
  assert.deepEqual([u.status, u.sent], ['failed', true])
  assert.match(u.error, /结果未知，可能已经扣费/)
  assert.equal(c.posts().length, 1)
})

test('同时最多三个，其余排队；排队的能直接停；停掉进行中的会说明可能已扣费；关掉时还在排队的不会自己开始', async (t) => {
  const held = []
  const b = await bench(t, { hook: ({ method, at }, end) => method === 'POST' && at === '/images' && !!held.push(() => end(200, { data: [{ b64_json: png().toString('base64') }] })) })
  b.put(['a', 'b', 'c', 'd', 'e'].map((id) => paint({ id, text: '第 ' + id })))
  for (const id of ['a', 'b', 'c', 'd', 'e']) await b.go(id)
  await until(() => held.length === 3)
  const by = (c) => b.runs.runs(b.id).find((r) => r.card === c)
  assert.deepEqual(['a', 'd', 'e'].map((c) => by(c).status), ['working', 'queued', 'queued'])
  b.runs.stop(b.id, by('d').id)
  assert.deepEqual([by('d').status, by('d').sent], ['stopped', false])
  b.runs.stop(b.id, by('a').id)
  await until(() => by('a').status === 'stopped')
  assert.equal(by('a').sent, true)
  await until(() => held.length === 4)
  held.splice(0).forEach((f) => f())
  await b.ended(5)
  assert.deepEqual(['b', 'c', 'e'].map((c) => by(c).status), ['done', 'done', 'done'])
  assert.equal(b.posts().length, 4)

  const q = await bench(t, { hook: ({ method, at }) => method === 'POST' && at === '/images' })
  q.put(['a', 'b', 'c', 'd'].map((id) => paint({ id })))
  for (const id of ['a', 'b', 'c', 'd']) await q.go(id)
  await until(() => q.posts().length === 3)
  q.again()
  const d = q.runs.runs(q.id).find((r) => r.card === 'd')
  assert.deepEqual([d.status, d.sent], ['stopped', false])
  assert.match(d.error, /没有发送/)
  assert.equal(q.posts().length, 3)
  for (const r of q.runs.runs(q.id).slice(0, 3)) try { process.kill(Number(fs.readFileSync(path.join(q.store.at(q.id, 'work', r.id), 'alive'), 'utf8')), 'SIGKILL') } catch {}
})

test('已经生成却存不下：不说成失败白花钱，腾出空间后能再收一次', async (t) => {
  const b = await bench(t)
  b.put([paint()])
  const media = b.store.at(b.id, 'media')
  fs.chmodSync(media, 0o555)
  t.after(() => fs.existsSync(media) && fs.chmodSync(media, 0o755))
  await b.go('g')
  const r = await b.ended()
  assert.match(r.error, /已经生成，但没能存进画布/)
  assert.deepEqual([r.kept, r.cost], [true, 0.03])
  fs.chmodSync(media, 0o755)
  b.runs.resume(b.id, r.id)
  assert.equal(b.last().status, 'done')
  assert.equal(b.posts().length, 1)
})
