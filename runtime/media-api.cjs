// 图片和视频的生成接口（A10）。按 OpenRouter 的官方文档写，2026-12-22 核对：
//   https://openrouter.ai/docs/guides/overview/multimodal/image-generation
//   https://openrouter.ai/docs/guides/overview/multimodal/video-generation
// 这里只管能力表、预计金额、请求正文和认文件，不保存任何东西；Key 由调用方给，只放进请求头。
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost'])
const LIMITS = { list: 8 * 1024 * 1024, image: 40 * 1024 * 1024, video: 500 * 1024 * 1024, response: 120 * 1024 * 1024, refs: 40 * 1024 * 1024, prompt: 20000 }
const fail = (m, more = {}) => {
  throw Object.assign(Error(m), more)
}
const arr = (x) => (Array.isArray(x) ? x : [])

// 服务地址：只接受 HTTPS，或本机回环（测试用）。返回末尾不带斜杠的地址。
function root(baseUrl) {
  let u
  try {
    u = new URL(baseUrl)
  } catch {
    fail('模型服务的地址不对')
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) fail('模型服务的地址必须是 https')
  if (u.username || u.password || u.search || u.hash) fail('模型服务的地址不能带账号或参数')
  return u.origin + u.pathname.replace(/\/+$/, '')
}

// 价格和金额：只认数字，或写成数字的文字。空值、空白、别的东西都是“不知道”，不能变成零。
const rate = (x) => (typeof x === 'number' ? (x >= 0 ? x : NaN) : typeof x === 'string' && /^\s*\d+(\.\d+)?(e-?\d+)?\s*$/i.test(x) ? Number(x) : NaN)

// ---------- 能力表 ----------
const text = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '')
const words = (x) => arr(x).filter((v) => typeof v === 'string' && v.length <= 32).slice(0, 60)
const range = (x) => (x?.type === 'range' && Number.isInteger(x.max) ? { min: Number.isInteger(x.min) ? x.min : 0, max: x.max } : null)
const FORMATS = ['png', 'jpeg', 'webp']
// 只留 Corvix 用得上的：要用声音、视频当输入的，或只能输出矢量图的，不列出来。
function imageModel(m) {
  const p = m?.supported_parameters ?? {}
  const formats = p.output_format ? words(p.output_format.values).filter((f) => FORMATS.includes(f)) : null
  if (typeof m?.id !== 'string' || m.id.length > 200 || (formats && !formats.length)) return null
  return {
    id: m.id,
    kind: 'image',
    name: text(m.name, 120) || m.id,
    resolution: words(p.resolution?.values),
    aspect: words(p.aspect_ratio?.values),
    quality: words(p.quality?.values),
    count: Math.min(range(p.n)?.max ?? 1, 4),
    refs: range(p.input_references) ?? { min: 0, max: 0 },
    ...(formats ? { format: formats[0] } : {}),
  }
}
function videoModel(m) {
  if (typeof m?.id !== 'string' || m.id.length > 200) return null
  const need = arr(m.required_input_modalities)
  if (need.some((x) => !['text', 'image'].includes(x))) return null
  const inputs = arr(m.input_modalities)
  // 列表里写了首尾帧的，没有公布能不能当参考图，就不提供；只写“接受图片”的，当参考图用，上限没公布，取 3 张。
  const pic = inputs.find((x) => x?.type === 'image')?.supported_inputs
  const refs = !inputs.some((x) => x?.type === 'image') ? 0 : Number.isInteger(pic?.references?.max) ? pic.references.max : pic?.role ? 0 : 3
  return {
    id: m.id,
    kind: 'video',
    name: text(m.name, 120) || m.id,
    resolution: words(m.supported_resolutions),
    aspect: words(m.supported_aspect_ratios),
    // -1 是“由模型决定时长”，金额算不出，不提供
    duration: arr(m.supported_durations).filter((n) => Number.isInteger(n) && n > 0 && n <= 120).sort((a, b) => a - b),
    frames: words(m.supported_frame_images).filter((x) => ['first_frame', 'last_frame'].includes(x)),
    refs: { min: 0, max: refs },
    audio: m.generate_audio === true,
    needs: need,
    fallback: text(m.default_resolution, 20),
    skus: Object.fromEntries(Object.entries(m.pricing_skus ?? {}).filter(([k]) => k.length <= 80).slice(0, 60).map(([k, v]) => [k, rate(v)])),
  }
}

// ---------- 预计金额 ----------
// 返回 { min, max }（美元），算不准返回 null。宁可说不知道，不猜。
const money = (list) => (list.length && list.every((x) => Number.isFinite(x) && x >= 0) ? { min: Math.min(...list), max: Math.max(...list) } : null)
const times = (r, n) => r && { min: r.min * n, max: r.max * n }
const plus = (a, b) => a && b && { min: a.min + b.min, max: a.max + b.max }
const ZERO = { min: 0, max: 0 }
// endpoints：这个图片模型的各家供应商。不知道会由哪家接，所以给范围。
function imageCost(endpoints, params, refs) {
  const each = arr(endpoints).map((e) => {
    const list = arr(e?.pricing)
    const pick = (what) => {
      const own = list.filter((x) => x?.billable === what)
      if (!own.length) return what === 'output_image' ? null : ZERO
      if (own.some((x) => x.unit !== 'image' && x.unit !== 'request')) return null
      // 有和所选清晰度对得上的档就用它，对不上就把所有可能都算进范围。
      const size = (params.resolution ?? '').toLowerCase()
      const quality = (params.quality ?? '').toLowerCase()
      const names = [quality && size && quality + '_' + size, size, quality].filter(Boolean)
      const hit = names.map((n) => own.filter((x) => String(x.variant ?? '').toLowerCase() === n)).find((x) => x.length)
      return money((hit ?? own).map((x) => rate(x.cost_usd)))
    }
    return plus(times(pick('output_image'), params.n ?? 1), times(pick('input_image'), refs))
  })
  return each.length && each.every(Boolean) ? { min: Math.min(...each.map((x) => x.min)), max: Math.max(...each.map((x) => x.max)) } : null
}
// 视频单价的字段名各家不同，只认确切见过的写法；按 token 计费的算不准。
const RATE = /^(reference_)?(?:(duration_seconds|video_output_seconds)|(cents_per_video_output_second|cents_per_second_output))(_with_audio|_without_audio)?(_low|_high)?(?:_(\d+p|\d+k))?$/i
function videoCost(model, params, { refs = 0, frames = 0 }) {
  if (!params.duration || Object.keys(model.skus).some((k) => k.startsWith('video_tokens'))) return null
  const rates = Object.entries(model.skus).flatMap(([k, v]) => {
    const m = RATE.exec(k)
    return m ? [{ ref: !!m[1], usd: rate(v) / (m[3] ? 100 : 1), audio: m[4], size: m[6]?.toLowerCase() }] : []
  })
  const size = (params.resolution || model.fallback || '').toLowerCase()
  let list = rates.filter((r) => !r.ref || refs)
  if (list.some((r) => r.audio)) list = list.filter((r) => r.audio === (params.audio ? '_with_audio' : '_without_audio')).concat(params.audio ? [] : list.filter((r) => r.audio === '_with_audio' && !list.some((x) => x.audio === '_without_audio')))
  if (size) {
    const own = list.filter((r) => r.size === size)
    list = own.length ? own : list.filter((r) => !r.size)
  }
  const base = times(money(list.map((r) => r.usd)), params.duration)
  const per = (k, n, cents) => (model.skus[k] !== undefined ? (rate(model.skus[k]) / (cents ? 100 : 1)) * n : 0)
  const images = per('cents_per_image_input', refs + frames, true) + per('reference_images', refs) + per('reference_input_images', refs)
  const least = per('minimum_cents_per_generation', 1, true)
  const sum = plus(base, { min: images, max: images })
  const out = sum && { min: Math.max(sum.min, least), max: Math.max(sum.max, least) }
  return out && Number.isFinite(out.min) && Number.isFinite(out.max) ? out : null
}

// ---------- 组请求 ----------
// 参数只认能力表里有的。images：[{ role: 'ref' | 'first' | 'last', url: data 地址 }]，顺序就是连线的顺序。
function settle(model, params = {}) {
  const out = {}
  const choose = (key, list, label) => {
    if (params[key] === undefined || params[key] === '' || !list.length) return
    if (!list.includes(params[key])) fail(label + '“' + String(params[key]).slice(0, 20) + '”这个模型不支持，请重新选')
    out[key] = params[key]
  }
  choose('resolution', model.resolution, '清晰度')
  choose('aspect', model.aspect, '画幅')
  if (model.kind === 'image') {
    choose('quality', model.quality, '画质')
    const n = params.n ?? 1
    if (!Number.isInteger(n) || n < 1 || n > model.count) fail('一次最多生成 ' + model.count + ' 张')
    out.n = n
  } else {
    if (model.duration.length) {
      choose('duration', model.duration, '时长')
      out.duration ??= model.duration[0]
    }
    if (model.audio) out.audio = params.audio === true
  }
  return out
}
function build(model, params, prompt, images) {
  const p = settle(model, params)
  const said = String(prompt ?? '').trim()
  if (said.length > LIMITS.prompt) fail('提示词超过 ' + LIMITS.prompt + ' 字')
  const url = (x) => ({ type: 'image_url', image_url: { url: x.url } })
  const refs = images.filter((x) => x.role === 'ref')
  const frames = images.filter((x) => x.role !== 'ref')
  const body = { model: model.id }
  if (model.kind === 'image') {
    if (!said) fail('还没有提示词。写在卡片里，或连一张文字卡片')
    if (frames.length) fail('首帧和尾帧只能用在视频上')
    if (refs.length > model.refs.max) fail(model.refs.max ? '参考图最多 ' + model.refs.max + ' 张，现在连了 ' + refs.length + ' 张' : '这个模型不支持参考图，请换一个模型或去掉连线')
    if (refs.length < model.refs.min) fail('这个模型至少要 ' + model.refs.min + ' 张参考图')
    Object.assign(body, { prompt: said, n: p.n }, p.resolution && { resolution: p.resolution }, p.aspect && { aspect_ratio: p.aspect }, p.quality && { quality: p.quality }, model.format && { output_format: model.format })
    if (refs.length) body.input_references = refs.map(url)
    return { path: '/images', body, params: p }
  }
  if (!said && (model.needs.includes('text') || !images.length)) fail('还没有提示词。写在卡片里，或连一张文字卡片')
  // 服务的规则：两样都给时参考图会被忽略，所以不让同时用。
  if (frames.length && refs.length) fail('首尾帧和参考图不能同时用，请把它们改成同一种')
  for (const [role, name, label] of [['first', 'first_frame', '首帧'], ['last', 'last_frame', '尾帧']]) {
    const n = frames.filter((x) => x.role === role).length
    if (n > 1) fail(label + '只能有一张')
    if (n && !model.frames.includes(name)) fail('这个模型不支持' + label)
  }
  if (frames.some((x) => x.role === 'last') && !frames.some((x) => x.role === 'first')) fail('有尾帧时也要有首帧')
  if (refs.length > model.refs.max) fail(model.refs.max ? '参考图最多 ' + model.refs.max + ' 张' : '这个模型不支持参考图，可以改成首帧')
  if (model.needs.includes('image') && !images.length) fail('这个模型要有一张图片，请连一张')
  Object.assign(body, said && { prompt: said }, p.duration && { duration: p.duration }, p.resolution && { resolution: p.resolution }, p.aspect && { aspect_ratio: p.aspect }, model.audio && { generate_audio: p.audio })
  if (frames.length) body.frame_images = frames.sort((a) => (a.role === 'first' ? -1 : 1)).map((x) => ({ ...url(x), frame_type: x.role + '_frame' }))
  if (refs.length) body.input_references = refs.map(url)
  return { path: '/videos', body, params: p }
}

// ---------- 认文件 ----------
// 按内容判断类型和尺寸，不信服务报的类型。认不出返回 null。
function sniff(b) {
  const ascii = (from, to) => b.toString('latin1', from, to)
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47 && ascii(12, 16) === 'IHDR') return size('png', b.readUInt32BE(16), b.readUInt32BE(20))
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < b.length; ) {
      if (b[i] !== 0xff) return null
      const mark = b[i + 1]
      if (mark === 0xff) {
        i++
        continue
      }
      if (mark >= 0xc0 && mark <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(mark)) return size('jpeg', b.readUInt16BE(i + 7), b.readUInt16BE(i + 5))
      i += mark === 0x01 || (mark >= 0xd0 && mark <= 0xd9) ? 2 : 2 + b.readUInt16BE(i + 2)
    }
    return null
  }
  if (b.length > 30 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    const kind = ascii(12, 16)
    if (kind === 'VP8X') return size('webp', 1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3))
    if (kind === 'VP8 ') return size('webp', b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff)
    if (kind === 'VP8L') return size('webp', 1 + (b.readUInt32LE(21) & 0x3fff), 1 + ((b.readUInt32LE(21) >>> 14) & 0x3fff))
    return null
  }
  if (b.length > 12 && ascii(4, 8) === 'ftyp') return { type: 'mp4', kind: 'video' }
  if (b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3) return { type: 'webm', kind: 'video' }
  return null
}
const size = (type, w, h) => (w > 0 && h > 0 && w <= 20000 && h <= 20000 ? { type, kind: 'image', w, h } : null)

// 文件是不是完整的一份：按各自的结构走一遍，截断的不认。返回类型信息或 null。
function whole(b) {
  const s = sniff(b)
  if (!s) return null
  if (s.type === 'png') {
    for (let i = 8; i + 12 <= b.length; ) {
      const next = i + 12 + b.readUInt32BE(i)
      if (next > b.length) return null
      if (b.toString('latin1', i + 4, i + 8) === 'IEND') return s
      i = next
    }
    return null
  }
  if (s.type === 'jpeg') {
    // 逐段走到画面数据，结束标记必须在它后面：照片里内嵌的缩略图也有自己的结束标记，不能算数。
    for (let i = 2; i + 4 <= b.length && b[i] === 0xff; ) {
      if (b[i + 1] === 0xff) i++
      else if (b[i + 1] === 0xda) return b.indexOf(Buffer.from([0xff, 0xd9]), i + 4) > 0 ? s : null
      else i += 2 + b.readUInt16BE(i + 2)
    }
    return null
  }
  if (s.type === 'webp') return b.readUInt32LE(4) + 8 <= b.length ? s : null
  if (s.type === 'webm') return b.indexOf(Buffer.from([0x18, 0x53, 0x80, 0x67])) > 0 ? s : null
  // MP4：逐个盒子走到底，要有画面数据和目录。
  const seen = new Set()
  for (let i = 0; i + 8 <= b.length; ) {
    const kind = b.toString('latin1', i + 4, i + 8)
    let n = b.readUInt32BE(i)
    if (n === 1) {
      if (i + 16 > b.length) return null
      n = Number(b.readBigUInt64BE(i + 8))
    }
    if (n === 0) n = b.length - i
    if (n < 8 || i + n > b.length) return null
    seen.add(kind)
    i += n
  }
  return seen.has('mdat') && (seen.has('moov') || seen.has('moof')) ? s : null
}

// ---------- 发请求 ----------
// 出错时说清：sent 表示服务可能已经收到，再发一次可能重复扣费。
async function send(url, { key, body, signal, timeout }) {
  const stop = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])])
  try {
    return await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { accept: 'application/json', 'user-agent': 'Corvix', ...(key ? { authorization: 'Bearer ' + key } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      // 不跟随跳转：Key 不能带到别的地址去。
      redirect: 'manual',
      signal: stop,
    })
  } catch (e) {
    const code = String(e.cause?.code || e.code || '')
    // 连都没连上的，可以确定没有发出去。
    const never = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID'].includes(code)
    fail(e.name === 'TimeoutError' ? '等太久没有回应' : signal?.aborted ? '已停止' : '连不上服务' + (code ? ' · ' + code : ''), { sent: !never })
  }
}
async function read(res, limit) {
  const chunks = []
  let n = 0
  try {
    for await (const c of res.body ?? []) {
      if ((n += c.length) > limit) fail('返回的内容超过 ' + Math.round(limit / 1024 / 1024) + ' MB', { big: true })
      chunks.push(c)
    }
  } catch (e) {
    if (e.big) throw e
    fail('接收到一半断开了', { sent: true })
  }
  return Buffer.concat(chunks)
}
// HTTP 拒绝只能说明服务没有正常返回结果，不能据此推断扣费为零。
const REASON = { 400: '服务不接受这组参数', 401: 'API Key 无效或已失效', 402: '余额不足，请先充值', 403: '这个 Key 没有权限，或内容被服务拒绝', 404: '服务没有这个接口或模型', 413: '图片太大', 429: '请求太频繁，请稍后再试' }
async function json(res, limit = LIMITS.response) {
  const raw = await read(res, limit)
  let data
  try {
    data = JSON.parse(raw.toString('utf8'))
  } catch {}
  if (!res.ok) {
    const detail = { status: res.status, sent: true, cost: cost(data?.usage) }
    if (res.status >= 300 && res.status < 400) fail('服务要求跳转到别的地址，已停止', detail)
    const more = data?.error?.message ?? data?.error ?? ''
    fail((REASON[res.status] ?? '服务返回 HTTP ' + res.status) + (typeof more === 'string' && more ? ' · ' + more.slice(0, 300) : ''), detail)
  }
  if (!data || typeof data !== 'object') fail('服务返回的不是有效的 JSON', { sent: true })
  return data
}

// 模型列表是公开的，不带 Key。
async function models(base, signal) {
  const get = async (path) => {
    const res = await send(base + path, { signal, timeout: 20000 })
    return res.status === 404 ? [] : arr((await json(res, LIMITS.list)).data)
  }
  const [images, videos] = await Promise.all([get('/images/models'), get('/videos/models')])
  return [...images.map(imageModel), ...videos.map(videoModel)].filter(Boolean).slice(0, 1000)
}
async function prices(base, id, signal) {
  const res = await send(base + '/images/models/' + id.split('/').map(encodeURIComponent).join('/') + '/endpoints', { signal, timeout: 20000 })
  return arr((await json(res, LIMITS.list)).endpoints).slice(0, 30).map((e) => ({ pricing: arr(e?.pricing).slice(0, 60).map((x) => ({ billable: text(x?.billable, 40), unit: text(x?.unit, 20), cost_usd: rate(x?.cost_usd), variant: text(x?.variant, 60) || undefined })) }))
}
const cost = (usage) => (Number.isFinite(rate(usage?.cost)) ? rate(usage.cost) : null)
async function image(base, key, body, signal) {
  const data = await json(await send(base + '/images', { key, body, signal, timeout: 300000 }))
  const files = arr(data.data).slice(0, 10).map((x) => (typeof x?.b64_json === 'string' ? Buffer.from(x.b64_json, 'base64') : null))
  return { files, cost: cost(data.usage) }
}
const JOB = /^[A-Za-z0-9._:-]{1,200}$/
async function submit(base, key, body, signal) {
  const data = await json(await send(base + '/videos', { key, body, signal, timeout: 120000 }))
  const billed = cost(data.usage)
  if (typeof data.id !== 'string' || !JOB.test(data.id)) fail('服务没有返回任务编号', { sent: true, cost: billed })
  return { job: data.id, cost: billed }
}
// 地址自己拼，不用服务返回的链接，Key 只会发给同一个服务。
async function poll(base, key, id, signal) {
  if (!JOB.test(id)) fail('任务编号不对')
  const data = await json(await send(base + '/videos/' + encodeURIComponent(id), { key, signal, timeout: 30000 }), LIMITS.list)
  const status = ['pending', 'in_progress', 'completed', 'failed', 'cancelled', 'expired'].includes(data.status) ? data.status : 'unknown'
  return { status, cost: cost(data.usage), error: text(typeof data.error === 'string' ? data.error : data.error?.message, 300) }
}
async function content(base, key, id, signal) {
  const res = await send(base + '/videos/' + encodeURIComponent(id) + '/content?index=0', { key, signal, timeout: 600000 })
  if (!res.ok) await json(res, LIMITS.list)
  return read(res, LIMITS.video)
}

module.exports = { LIMITS, root, imageModel, videoModel, imageCost, videoCost, settle, build, sniff, whole, models, prices, image, submit, poll, content }
