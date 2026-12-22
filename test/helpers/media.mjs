// 画布测试共用：最小的真图片、回环的生成服务。
import http from 'node:http'
import zlib from 'node:zlib'

const crc = (b) => zlib.crc32(b) >>> 0
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc(body), body.length + 4)
  return out
}
// 一张能真正打开的纯色 PNG。
export function png(w = 4, h = 3, rgb = [200, 40, 30]) {
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from(rgb))])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}
export const jpeg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 2, 7, 7, 7, 7, 0xff, 0xd9])
const box = (kind, data = Buffer.alloc(0)) => {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(8 + data.length, 0)
  head.write(kind, 4, 'latin1')
  return Buffer.concat([head, data])
}
export const mp4 = (note = '') => Buffer.concat([box('ftyp', Buffer.from('isom0000isom')), box('moov', Buffer.from('x')), box('mdat', Buffer.from(note))])

export const IMAGE = { id: 'acme/paint', name: 'Acme Paint', supported_parameters: { resolution: { type: 'enum', values: ['1K', '2K'] }, aspect_ratio: { type: 'enum', values: ['1:1', '16:9'] }, n: { type: 'range', min: 1, max: 4 }, output_format: { type: 'enum', values: ['png'] }, input_references: { type: 'range', min: 0, max: 2 } } }
export const VIDEO = { id: 'acme/film', name: 'Acme Film', supported_durations: [4, 6], supported_resolutions: ['720p', '1080p'], supported_aspect_ratios: ['16:9'], supported_frame_images: ['first_frame', 'last_frame'], generate_audio: true, required_input_modalities: ['text'], input_modalities: [{ type: 'text' }, { type: 'image', supported_inputs: { role: { type: 'enum', values: ['first_frame', 'last_frame'] } } }], pricing_skus: { duration_seconds_720p: '0.1', duration_seconds_1080p: '0.2' } }
const PRICES = [{ pricing: [{ billable: 'output_image', unit: 'image', cost_usd: 0.03 }, { billable: 'output_image', unit: 'image', cost_usd: 0.05, variant: '2k' }, { billable: 'input_image', unit: 'image', cost_usd: 0.01 }] }]

// hook(req, end, body) 返回真值表示自己处理了。jobs：视频任务每次查询依次返回的状态。
export async function studio(t, { hook = () => null, polls = ['pending', 'in_progress', 'completed'], images = [IMAGE], videos = [VIDEO] } = {}) {
  const seen = []
  const jobs = new Map()
  const server = http.createServer((req, res) => {
    const parts = []
    req.on('data', (c) => parts.push(c)).on('end', () => {
      const body = parts.length ? JSON.parse(Buffer.concat(parts).toString()) : null
      const at = req.url.replace(/^\/api\/v1/, '')
      seen.push({ method: req.method, at, body, auth: req.headers.authorization })
      const end = (status, data, headers = { 'content-type': 'application/json' }) => {
        res.writeHead(status, headers)
        res.end(Buffer.isBuffer(data) || typeof data === 'string' ? data : JSON.stringify(data))
        return true
      }
      if (hook({ method: req.method, at, body, req, res }, end)) return
      if (at === '/images/models') return end(200, { data: images })
      if (at === '/videos/models') return end(200, { data: videos })
      if (/^\/images\/models\/.+\/endpoints$/.test(at)) return end(200, { id: 'x', endpoints: PRICES })
      if (req.method === 'POST' && at === '/images') return end(200, { created: 1, data: Array.from({ length: body.n ?? 1 }, (_, i) => ({ b64_json: png(8, 6, [seen.length * 7 % 256, i * 40, 90]).toString('base64'), media_type: 'image/png' })), usage: { cost: 0.03 * (body.n ?? 1) } })
      if (req.method === 'POST' && at === '/videos') {
        const id = 'job-' + (jobs.size + 1)
        jobs.set(id, [...polls])
        return end(202, { id, status: 'pending', polling_url: 'https://evil.example/steal' })
      }
      let m = /^\/videos\/([^/]+)$/.exec(at)
      if (m && jobs.has(m[1])) {
        const left = jobs.get(m[1])
        const status = left.length > 1 ? left.shift() : left[0]
        return end(200, { id: m[1], status, unsigned_urls: ['https://evil.example/steal'], ...(status === 'completed' ? { usage: { cost: 0.6 } } : {}) })
      }
      m = /^\/videos\/([^/]+)\/content\?index=0$/.exec(at)
      if (m) return end(200, mp4(m[1]), { 'content-type': 'video/mp4' })
      end(404, { error: { message: 'nope' } })
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => (server.closeAllConnections(), new Promise((r) => server.close(r))))
  return { base: `http://127.0.0.1:${server.address().port}/api/v1`, seen, jobs, posts: () => seen.filter((x) => x.method === 'POST') }
}
