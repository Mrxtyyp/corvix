// 把画布目录里的图片和视频交给界面显示。地址是 corvix-media://画布编号/文件名，
// 文件名是内容的指纹，只认这两样，别的路径一律 404。视频按区间返回，才能拖动进度。
const fs = require('node:fs')
const path = require('node:path')
const { Readable } = require('node:stream')

const SCHEME = 'corvix-media'
const NAME = /^[0-9a-f]{64}\.(png|jpeg|webp|mp4|webm)$/
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const TYPE = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4', webm: 'video/webm' }

// 返回 { fd, size, type } 或 null。打开后再核对是不是普通文件，不跟随链接。
function open(base, url) {
  let u
  try {
    u = new URL(url)
  } catch {
    return null
  }
  const name = u.pathname.slice(1)
  if (u.protocol !== SCHEME + ':' || !UUID.test(u.hostname) || !NAME.test(name)) return null
  let fd
  try {
    fd = fs.openSync(path.join(base, u.hostname, 'media', name), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
    const st = fs.fstatSync(fd)
    if (st.isFile()) return { fd, size: st.size, type: TYPE[name.split('.')[1]] }
  } catch {}
  if (fd !== undefined) fs.closeSync(fd)
  return null
}
// 解析 Range，只支持一段。返回 [起, 止]，null 是没有要求，false 是要求不合理。
function range(header, size) {
  if (!header) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return false
  const from = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const to = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1
  return from <= to && from < size ? [from, to] : false
}
function serve(base, req) {
  const file = open(base, req.url)
  if (!file) return new Response(null, { status: 404 })
  const part = range(req.headers.get('range'), file.size)
  if (part === false || !file.size) {
    fs.closeSync(file.fd)
    return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + file.size } })
  }
  const [start, end] = part ?? [0, file.size - 1]
  const headers = { 'content-type': file.type, 'content-length': String(end - start + 1), 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', ...(part ? { 'content-range': `bytes ${start}-${end}/${file.size}` } : {}) }
  return new Response(Readable.toWeb(fs.createReadStream(null, { fd: file.fd, start, end })), { status: part ? 206 : 200, headers })
}

module.exports = { SCHEME, NAME, open, range, serve }
