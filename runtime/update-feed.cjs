const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { OFFICIAL } = require('./official-site.cjs')
const { requireThat: guard } = require('./repository.cjs')

const LIMIT = 1024 ** 3
const channelOK = channel => channel === 'stable' || channel === 'beta'
const version = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})(?:-(beta|rc)\.([1-9]\d{0,4}))?$/
const build = /^[1-9]\d{0,3}\.(?:0|[1-9]\d?)\.(?:0|[1-9]\d?)$/

function parts(value) {
  const m = typeof value === 'string' && version.exec(value)
  guard(m, '版本号无效')
  return [+m[1], +m[2], +m[3], m[4] === 'beta' ? 0 : m[4] === 'rc' ? 1 : 2, Number(m[5] || 0)]
}
function compare(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}
function newer(release, current) {
  guard(typeof current.build === 'string' && (build.test(current.build) || current.build === '0.0.0'), '无法核对当前构建号')
  return compare(parts(release.version), parts(current.version)) >= 0 &&
    compare(release.build.split('.').map(Number), current.build.split('.').map(Number)) > 0
}

function validate(data, channel) {
  const invalid = '版本信息不完整或来源不符，请稍后重新检查。'
  if (data?.available === false && Object.keys(data).length === 1) return null
  guard(channelOK(channel) && data?.available === true && data.approved === true &&
    data.channel === channel && data.platform === 'darwin' && data.arch === 'arm64', invalid)
  const { version: name, build: id, sha256, size, commit, releaseNotes, publishedAt } = data
  guard((parts(name)[3] < 2) === (channel === 'beta') && typeof id === 'string' && build.test(id) &&
    typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit) &&
    typeof sha256 === 'string' && /^[0-9a-f]{64}$/.test(sha256) &&
    Number.isSafeInteger(size) && size > 0 && size <= LIMIT &&
    typeof publishedAt === 'string' && Number.isFinite(Date.parse(publishedAt)) &&
    [releaseNotes, data.releaseNotesEn].every(lines => Array.isArray(lines) && lines.length > 0 && lines.length <= 10 &&
      lines.every(t => typeof t === 'string' && t.trim() && [...t].length <= 200 && !/[\r\n\0]/.test(t))), invalid)
  const tag = 'v' + name + '-build.' + id
  const fileName = 'Corvix-' + id + '-' + commit.slice(0, 7) + '-arm64-notarized.dmg'
  const downloadUrl = 'https://github.com/iquhe/corvix/releases/download/' + tag + '/' + fileName
  guard(data.tag === tag && data.fileName === fileName && data.downloadUrl === downloadUrl, invalid)
  return { version: name, build: id, channel, commit, fileName, downloadUrl, size, sha256, releaseNotes, publishedAt }
}

async function latest(channel, signal, request = fetch) {
  guard(channelOK(channel), '请选择更新通道')
  const url = OFFICIAL + '/api/releases/latest?platform=darwin&arch=arm64&channel=' + channel
  const res = await request(url, { redirect: 'error', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]) })
  guard(res.status === 200 && res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json',
    '暂时无法获取版本信息，请稍后重试。')
  const chunks = []
  let size = 0
  for await (const b of res.body) {
    size += b.length
    guard(size <= 32768, '版本信息过大')
    chunks.push(b)
  }
  return validate(JSON.parse(Buffer.concat(chunks).toString('utf8')), channel)
}

// GitHub 的资产会重定向到短时有效的下载地址。只信任精确主机，不把签名查询串传给界面。
async function responseFor(release, signal, request) {
  let url = new URL(release.downloadUrl)
  guard(url.origin === 'https://github.com' && !url.username && !url.password &&
    url.pathname.startsWith('/iquhe/corvix/releases/download/'), '下载来源不符')
  for (let i = 0; i < 4; i++) {
    const response = await request(url.href, { signal, redirect: 'manual', credentials: 'omit' })
    if (response.status === 200) return response
    await response.body?.cancel()
    const next = response.headers.get('location')
    guard([301, 302, 303, 307, 308].includes(response.status) && next, '下载暂时不可用')
    url = new URL(next, url)
    guard(url.origin === 'https://release-assets.githubusercontent.com' && !url.username && !url.password,
      '下载跳转地址不受信任，已停止。')
  }
  throw Error('下载跳转次数过多')
}

async function download(release, dir, cancel, progress, request = fetch) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(15 * 60 * 1000)])
  const res = await responseFor(release, signal, request)
  const length = res.headers.get('content-length')
  guard(!length || Number(length) === release.size, '文件大小不符，已停止。')
  const dest = path.join(dir, release.fileName)
  const fd = await fs.promises.open(dest, 'wx', 0o600)
  const hash = createHash('sha256')
  let received = 0, last = -1
  try {
    for await (const b of res.body) {
      signal.throwIfAborted()
      received += b.length
      guard(received <= release.size, '文件大小不符，已停止。')
      hash.update(b)
      await fd.writeFile(b)
      const percent = Math.floor(received * 100 / release.size)
      if (percent !== last) progress(last = percent)
    }
    signal.throwIfAborted()
    guard(received === release.size && hash.digest('hex') === release.sha256, '文件不完整或摘要不符，已停止。')
    await fd.sync()
    return dest
  } finally {
    await fd.close()
  }
}

module.exports = { latest, validate, newer, download, channelOK }
