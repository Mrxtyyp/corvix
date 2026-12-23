// 技能测试共用：造技能、发技能请求、造压缩包和回环的 GitHub。
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'

const { writeZip } = createRequire(import.meta.url)('../../runtime/zip.cjs')
export const md = (name, { description = '示例用途', body = '# 做法\n\n按这里写的做。', more = '' } = {}) => `---\nname: ${name}\ndescription: ${description}\n${more}---\n\n${body}\n`
export function put(root, name, files = {}) {
  for (const [p, text] of Object.entries({ 'SKILL.md': md(name), ...files })) {
    const at = path.join(root, name, p)
    fs.mkdirSync(path.dirname(at), { recursive: true })
    fs.writeFileSync(at, text)
  }
  return path.join(root, name)
}
export const zip = (files) => writeZip(Object.entries(files).map(([p, v]) => ({ path: p, data: Buffer.from(v), exec: /\.sh$/.test(p) })))
// 发一个技能请求，等它自己的回复。
export function ask(w, kind, extra = {}) {
  const id = randomUUID()
  return new Promise((done) => {
    const on = (m) => {
      if (m.skills?.id !== id) return
      w.child.off('message', on)
      done(m.skills)
    }
    w.child.on('message', on)
    w.child.send({ protocol: 1, type: 'skills', id, task: w.data.selected ?? null, kind, ...extra })
  })
}
export const listed = async (w) => (await ask(w, 'list')).list
export const find = async (w, name) => (await listed(w)).find((s) => s.name === name)

// 回环的 GitHub：repos 是 { 'acme/skills': { sha, files } }，可以中途改。
export async function github(t, repos, hook = () => null) {
  const seen = []
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers })
    const end = (status, body, headers = {}) => (res.writeHead(status, headers), res.end(body))
    const special = hook(req, end)
    if (special) return
    let m = /^\/repos\/([^/]+\/[^/]+)\/commits\/(.+)$/.exec(req.url)
    if (m) return repos[m[1]] ? end(200, repos[m[1]].sha) : end(404, '{}')
    m = /^\/repos\/([^/]+\/[^/]+)\/zipball\/([0-9a-f]{40})$/.exec(req.url)
    if (m) return end(302, '', { location: `http://127.0.0.1:${server.address().port}/file/${m[1]}` })
    m = /^\/file\/(.+)$/.exec(req.url)
    if (m) return end(200, zip(Object.fromEntries(Object.entries(repos[m[1]].files).map(([p, v]) => ['acme-skills-abc/' + p, v]))))
    end(500, '')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => (server.closeAllConnections(), new Promise((r) => server.close(r))))
  return { env: { CORVIX_GITHUB_API: `http://127.0.0.1:${server.address().port}` }, seen }
}
