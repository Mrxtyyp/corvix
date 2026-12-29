// 只为技能的导入、导出和 GitHub 下载服务的最小 ZIP 读写。内容来自别人，按不可信处理：
// 先看完整目录、核对数量、大小和路径，再按需解压单个文件；从不直接写盘。
const zlib = require('node:zlib')

const LIMITS = { archive: 60 * 1024 * 1024, entries: 20000, file: 5 * 1024 * 1024 }
const fail = (m) => {
  throw Error(m)
}

// 压缩包里的路径：只接受普通的相对路径。
function safePath(name) {
  if (!name || name.length > 512 || /[\\\u0000-\u001f\u007f]/.test(name) || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return ''
  const parts = name.replace(/\/$/, '').split('/')
  if (process.platform === 'win32' && !require('./platform.cjs').safeWindowsPath(parts.join('/'))) return ''
  return parts.some((p) => !p || p === '.' || p === '..' || p.length > 255) ? '' : parts.join('/')
}

// 读目录。返回 [{ path, bytes, exec, link, read() }]，只含文件。read 解压时再核对大小和校验和。
function readZip(buf) {
  if (buf.length > LIMITS.archive) fail('压缩包超过 60 MB')
  let end = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--)
    if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      end = i
      break
    }
  if (end < 0) fail('不是有效的 ZIP 压缩包')
  const n = buf.readUInt16LE(end + 10)
  let at = buf.readUInt32LE(end + 16)
  if (n === 0xffff || at === 0xffffffff) fail('不支持 ZIP64 格式的压缩包')
  if (n > LIMITS.entries) fail('压缩包里的文件太多')
  const out = []
  const seen = new Set()
  for (let i = 0; i < n; i++) {
    if (at + 46 > end || buf.readUInt32LE(at) !== 0x02014b50) fail('压缩包目录损坏')
    const flags = buf.readUInt16LE(at + 8)
    const method = buf.readUInt16LE(at + 10)
    const crc = buf.readUInt32LE(at + 16)
    const packed = buf.readUInt32LE(at + 20)
    const bytes = buf.readUInt32LE(at + 24)
    const [nameLen, extraLen, noteLen] = [28, 30, 32].map((o) => buf.readUInt16LE(at + o))
    const mode = buf.readUInt32LE(at + 38) >>> 16
    const local = buf.readUInt32LE(at + 42)
    if (at + 46 + nameLen > end) fail('压缩包目录损坏')
    const raw = buf.toString('utf8', at + 46, at + 46 + nameLen)
    at += 46 + nameLen + extraLen + noteLen
    const name = safePath(raw)
    if (!name) fail('压缩包里有不安全的路径：' + JSON.stringify(raw.slice(0, 80)))
    if (raw.endsWith('/')) continue
    // macOS 默认不分大小写，两个只差大小写的名字会互相覆盖。
    const key = name.normalize('NFC').toLowerCase()
    if (seen.has(key)) fail('压缩包里有重名的文件：' + name)
    seen.add(key)
    out.push({
      path: name,
      bytes,
      exec: !!(mode & 0o111),
      link: (mode & 0o170000) === 0o120000,
      read() {
        if (flags & 1) fail('压缩包加了密，读不了：' + name)
        if (![0, 8].includes(method)) fail('不支持的压缩方式：' + name)
        if (bytes > LIMITS.file) fail('文件超过 5 MB：' + name)
        if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) fail('压缩包内容损坏：' + name)
        const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
        if (from + packed > buf.length) fail('压缩包内容损坏：' + name)
        const body = buf.subarray(from, from + packed)
        let data
        try {
          // 声明的大小就是上限：实际解出来更大的（压缩炸弹）直接报错。
          data = method === 0 ? Buffer.from(body) : zlib.inflateRawSync(body, { maxOutputLength: Math.max(1, bytes) })
        } catch {
          fail('压缩包内容损坏，或实际大小和声明的不符：' + name)
        }
        if (data.length !== bytes || zlib.crc32(data) !== crc) fail('压缩包内容校验不通过：' + name)
        return data
      },
    })
  }
  return out
}

// 写压缩包。files：[{ path, data, exec }]。时间固定，同样的内容得到同样的压缩包。
function writeZip(files) {
  const parts = []
  const dir = []
  let at = 0
  for (const f of files) {
    const name = Buffer.from(f.path, 'utf8')
    const packed = zlib.deflateRawSync(f.data)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(0x0800, 6)
    head.writeUInt16LE(8, 8)
    head.writeUInt16LE(0x21, 12)
    head.writeUInt32LE(zlib.crc32(f.data), 14)
    head.writeUInt32LE(packed.length, 18)
    head.writeUInt32LE(f.data.length, 22)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE((3 << 8) | 20, 4)
    head.copy(entry, 6, 4, 30)
    entry.writeUInt32LE(((0o100000 | (f.exec ? 0o755 : 0o644)) << 16) >>> 0, 38)
    entry.writeUInt32LE(at, 42)
    parts.push(head, name, packed)
    dir.push(entry, name)
    at += head.length + name.length + packed.length
  }
  const list = Buffer.concat(dir)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, list, end])
}

module.exports = { LIMITS, readZip, writeZip, safePath }
