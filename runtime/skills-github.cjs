// 从 GitHub 的公开仓库取技能。只在用户点了之后才联网，只访问 api.github.com 和 codeload.github.com，不带任何账号或本机信息。
// 接口依据 2026-12-22 查到的 GitHub 官方文档：commits/{ref} 取提交号，zipball/{sha} 给出下载地址。
const { LIMITS } = require('./zip.cjs')

const API = 'https://api.github.com'
const FILES = 'codeload.github.com'
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/
const REPO = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/
const REF = /^(?!.*\.\.)(?!\/)[A-Za-z0-9._\/-]{1,200}$/
const fail = (m) => {
  throw Error(m)
}

// 认得的写法：用户名/仓库、用户名/仓库/路径、GitHub 网页链接（含 /tree/分支/路径）。
function parseSource(input) {
  let s = String(input ?? '').trim()
  if (!s || s.length > 500) fail('请填 用户名/仓库，或 GitHub 链接')
  let ref = ''
  if (/^https?:\/\//i.test(s)) {
    let u
    try {
      u = new URL(s)
    } catch {
      fail('链接格式不对')
    }
    if (u.protocol !== 'https:' || !['github.com', 'www.github.com'].includes(u.hostname) || u.port || u.username) fail('只支持 https://github.com 上的公开仓库')
    try {
      s = decodeURIComponent(u.pathname)
    } catch {
      fail('链接格式不对')
    }
  }
  const parts = s.replace(/^\/+|\/+$/g, '').split('/')
  const [owner, name = '', ...rest] = parts
  const repo = name.replace(/\.git$/, '')
  if (!OWNER.test(owner) || !REPO.test(repo)) fail('请填 用户名/仓库，或 GitHub 链接')
  if (['tree', 'blob'].includes(rest[0])) {
    ref = rest[1] ?? ''
    rest.splice(0, 2)
    if (!REF.test(ref)) fail('链接里的分支或标签不对')
  }
  if (rest.at(-1) === 'SKILL.md') rest.pop()
  if (rest.some((p) => !p || p === '.' || p === '..' || /[\\\u0000-\u001f]/.test(p))) fail('路径不对')
  return { owner, repo, ref, path: rest.join('/') }
}

// 测试用回环地址代替 GitHub；别的地址一律不认。
function base(env = process.env) {
  try {
    const u = new URL(env.CORVIX_GITHUB_API ?? '')
    if (u.protocol === 'http:' && u.hostname === '127.0.0.1') return u.origin
  } catch {}
  return API
}
async function request(url, accept, timeout) {
  try {
    return await fetch(url, { headers: { accept, 'user-agent': 'Corvix' }, redirect: 'manual', signal: AbortSignal.timeout(timeout) })
  } catch (e) {
    fail(e.name === 'TimeoutError' ? '连接 GitHub 超时' : '连不上 GitHub · ' + String(e.cause?.code || e.code || e.message))
  }
}
function explain(res) {
  if ([403, 429].includes(res.status) && (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.get('retry-after'))) {
    const at = Number(res.headers.get('x-ratelimit-reset')) * 1000
    fail('GitHub 限制了访问次数（不登录每小时 60 次）' + (at > Date.now() ? '，' + Math.ceil((at - Date.now()) / 60000) + ' 分钟后再试' : '，请稍后再试'))
  }
  if ([301, 302, 307, 308].includes(res.status)) fail('这个仓库改名或搬走了，请用新的地址')
  if (res.status === 404) fail('没有找到。仓库可能不存在，或者不是公开的')
  if (res.status === 422) fail('没有这个分支、标签或提交')
  fail('GitHub 返回 HTTP ' + res.status)
}
async function body(res, limit) {
  const chunks = []
  let n = 0
  try {
    for await (const c of res.body) {
      n += c.length
      if (n > limit) fail('内容超过 ' + Math.round(limit / 1024 / 1024) + ' MB，太大了')
      chunks.push(c)
    }
  } catch (e) {
    if (/太大了/.test(e.message)) throw e
    fail('下载中断，请重试')
  }
  return Buffer.concat(chunks)
}

async function latest(src, env) {
  const res = await request(`${base(env)}/repos/${src.owner}/${src.repo}/commits/${encodeURIComponent(src.ref || 'HEAD')}`, 'application/vnd.github.sha', 20000)
  if (res.status !== 200) explain(res)
  const sha = (await body(res, 1024 * 1024)).toString('utf8').trim()
  if (!/^[0-9a-f]{40}$/.test(sha)) fail('GitHub 返回的提交号不对')
  return sha
}
// 下载某个提交的完整内容。提交号固定，看到的和装上的是同一份。
async function archive(src, sha, env) {
  const root = base(env)
  const res = await request(`${root}/repos/${src.owner}/${src.repo}/zipball/${sha}`, 'application/vnd.github+json', 20000)
  if (res.status !== 302) explain(res)
  let to
  try {
    to = new URL(res.headers.get('location'))
  } catch {
    fail('GitHub 没有给出下载地址')
  }
  if (root === API ? to.protocol !== 'https:' || to.hostname !== FILES || to.port : to.origin !== root) fail('下载地址不是 GitHub 的，已停止')
  const file = await request(to.href, '*/*', 120000)
  if (file.status !== 200) explain(file)
  return body(file, LIMITS.archive)
}

module.exports = { parseSource, latest, archive }
