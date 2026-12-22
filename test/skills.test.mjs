// Skills（A9）：解析、压缩包、安装、更新、导出和状态。恶意样例一律拒绝，磁盘上不留残余。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { harness, makeRepo, tempDir } from './helpers/harness.mjs'
import { ask, find, github, listed, md, put, zip } from './helpers/skills.mjs'

const require = createRequire(import.meta.url)
const kit = require('../runtime/skills.cjs')
const { readZip, writeZip } = require('../runtime/zip.cjs')
const { parseSource } = require('../runtime/skills-github.cjs')
const SHA = (c) => c.repeat(40)
async function open(t, opts = {}) {
  const h = harness(t, opts)
  const w = h.launch()
  await w.ready()
  return { h, w, mine: path.join(h.dir, '.agents', 'skills') }
}
// 目录里除了给定的名字，什么都没留下（含隐藏的临时文件夹）。
const only = (dir, ...names) => assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [], names.sort())

test('解析说明：引号、多行、折叠、键值、注释和 Windows 换行都认；看不懂的字段跳过', () => {
  const head = (s, body = '正文') => kit.parse('---\n' + s + '\n---\n\n' + body, 'demo')
  assert.equal(head('name: demo\ndescription: 用于: 冒号也行 # 注释').description, '用于: 冒号也行')
  assert.equal(head('name: demo\ndescription: "带 \\"引号\\" 和 \\u4e2d"').description, '带 "引号" 和 中')
  assert.equal(head("name: demo\ndescription: 'it''s'").description, "it's")
  assert.equal(head('name: demo\ndescription: >-\n  第一行\n  第二行\n\n  另一段').description, '第一行 第二行\n\n另一段')
  assert.equal(head('name: demo\ndescription: |\n  一\n    二').description, '一\n  二')
  assert.equal(head('name: demo\ndescription: 一行\n  接着写').description, '一行 接着写')
  const full = head('name: demo\ndescription: x\nlicense: MIT\nallowed-tools: Bash(git:*) Read\nmetadata:\n  author: 甲\n怪字段: [1, 2]\nhooks:\n  - a')
  assert.deepEqual([full.license, full.tools, full.error, full.warnings], ['MIT', 'Bash(git:*) Read', undefined, []])
  assert.equal(kit.parse('\uFEFF---\r\nname: demo\r\ndescription: x\r\n---\r\n正文\r\n', 'demo').body, '正文')
  assert.match(kit.parse('# 没有说明', 'demo').error, /缺少 ---/)
  assert.match(head('name: demo').error, /用途说明/)
  assert.match(head('name: demo\ndescription: x', '').error, /没有正文/)
  assert.match(head('name: demo\ndescription: x', '字'.repeat(40001)).error, /超过 40000/)
  assert.match(head('name: other\ndescription: x').warnings[0], /不一致/)
  assert.equal(head('__proto__: 坏\nname: demo\ndescription: x').description, 'x')
})

test('名称规则：小写字母、数字、短横线，1 到 64 个字符', () => {
  for (const ok of ['a', 'a-b', 'x1', 'a'.repeat(64)]) assert.ok(kit.NAME.test(ok), ok)
  for (const bad of ['', '-a', 'a-', 'a--b', 'A', 'a_b', 'a b', '..', 'a/b', '中文', 'a'.repeat(65)]) assert.ok(!kit.NAME.test(bad), bad)
})

test('压缩包：写了能读回来，可执行位保留；内容相同压缩包就相同', () => {
  const files = [{ path: 'x/SKILL.md', data: Buffer.from('中文内容'.repeat(500)), exec: false }, { path: 'x/run.sh', data: Buffer.from(''), exec: true }]
  const buf = writeZip(files)
  assert.deepEqual(readZip(buf).map((e) => [e.path, e.exec, e.link, e.read().toString()]), [['x/SKILL.md', false, false, '中文内容'.repeat(500)], ['x/run.sh', true, false, '']])
  assert.ok(buf.equals(writeZip(files)))
})

test('压缩包恶意样例：路径穿越、绝对路径、重名、链接、谎报大小、改过内容、加密、截断', () => {
  for (const p of ['../a', 'a/../../b', '/etc/x', 'C:/x', 'a\\b', 'a//b', './a', 'a/\u0000b']) assert.throws(() => readZip(writeZip([{ path: p, data: Buffer.from('x') }])), /不安全的路径/, p)
  assert.throws(() => readZip(zip({ 'a/SKILL.md': 'x', 'A/skill.MD': 'y' })), /重名/)
  const one = () => writeZip([{ path: 'a.txt', data: Buffer.from('x'.repeat(5000)) }])
  const dir = (b) => b.readUInt32LE(b.length - 6)
  const small = one()
  small.writeUInt32LE(10, dir(small) + 24)
  assert.throws(() => readZip(small)[0].read(), /损坏|不符/)
  const huge = one()
  huge.writeUInt32LE(2 ** 31, dir(huge) + 24)
  assert.throws(() => readZip(huge)[0].read(), /超过 5 MB/)
  const wrong = one()
  wrong.writeUInt32LE(1, dir(wrong) + 16)
  assert.throws(() => readZip(wrong)[0].read(), /校验不通过/)
  const locked = one()
  locked.writeUInt16LE(1, dir(locked) + 8)
  assert.throws(() => readZip(locked)[0].read(), /加了密/)
  const link = one()
  link.writeUInt32LE((0o120777 << 16) >>> 0, dir(link) + 38)
  assert.equal(readZip(link)[0].link, true)
  for (const b of [Buffer.alloc(0), Buffer.from('不是压缩包'), one().subarray(0, 60), one().subarray(20)]) assert.throws(() => readZip(b))
  // 很小的压缩包解出很大的内容：按声明的大小截住，不会撑爆内存。
  const bomb = writeZip([{ path: 'b', data: Buffer.from('x') }])
  const packed = zlib.deflateRawSync(Buffer.alloc(50 * 1024 * 1024))
  const forged = Buffer.concat([bomb.subarray(0, 31), packed, bomb.subarray(31 + bomb.readUInt32LE(18))])
  const end = forged.length - 22
  const at = 31 + packed.length
  forged.writeUInt32LE(at, end + 16)
  forged.writeUInt32LE(packed.length, at + 20)
  assert.throws(() => readZip(forged)[0].read(), /损坏|不符/)
})

test('地址：只认 github.com 上的公开仓库写法', () => {
  assert.deepEqual(parseSource('https://github.com/acme/skills/tree/v1/skills/a'), { owner: 'acme', repo: 'skills', ref: 'v1', path: 'skills/a' })
  assert.deepEqual(parseSource(' acme/skills.git '), { owner: 'acme', repo: 'skills', ref: '', path: '' })
  for (const bad of ['', 'acme', 'https://evil.example/a/b', 'https://github.com.evil.example/a/b', 'https://github.com@evil.example/a/b', 'http://github.com/a/b', 'https://github.com:8443/a/b', 'a/..', 'a/b/../c', 'https://github.com/a/b/%2e%2e/%2e%2e/etc/%2e%2e%2f', 'git@github.com:a/b', '-a/b']) assert.throws(() => parseSource(bad), Error, bad)
  // 网址里的 .. 会先被浏览器规则化掉，剩下的就是普通路径。
  assert.equal(parseSource('https://github.com/a/b/tree/../x').path, 'x')
})

test('列出：我的和项目里的分开；坏的说明原因，不影响别的；项目里的默认停用', async (t) => {
  const { h, w, mine } = await open(t)
  put(mine, 'good', { 'scripts/run.sh': 'echo 1' })
  put(mine, 'broken', { 'SKILL.md': '没有说明' })
  fs.mkdirSync(path.join(mine, 'empty'))
  const outside = put(path.join(h.dir, 'elsewhere'), 'linked')
  fs.symlinkSync(outside, path.join(mine, 'linked'))
  const repo = makeRepo(t)
  put(path.join(repo, '.agents/skills'), 'proj')
  fs.symlinkSync(outside, path.join(repo, '.agents/skills/escape'))
  const { execFileSync } = await import('node:child_process')
  execFileSync('git', ['-C', repo, 'add', '.'])
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x'])
  assert.deepEqual((await listed(w)).map((s) => s.name), ['broken', 'good', 'linked'])
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo })
  const list = await listed(w)
  const by = Object.fromEntries(list.map((s) => [s.name, s]))
  assert.deepEqual([by.good.enabled, by.good.origin, by.good.files.filter((f) => f.script).map((f) => f.path)], [true, 'mine', ['scripts/run.sh']])
  assert.match(by.broken.error, /缺少 ---/)
  assert.equal(by.broken.enabled, false)
  assert.equal(by.linked.linked, true)
  assert.deepEqual([by.proj.origin, by.proj.enabled], ['project', false])
  assert.match(by.escape.error, /项目外面/)
  assert.ok(!JSON.stringify(list).includes(h.dir), '不把完整的本机路径交给界面')
  // 启用的是看过的那一份：内容不对不能启用，之后内容变了自动回到停用。
  assert.match((await ask(w, 'toggle', { skill: by.proj.id, on: true, hash: 'x' })).error, /重新看过/)
  assert.equal((await ask(w, 'toggle', { skill: by.proj.id, on: true, hash: by.proj.hash })).error, undefined)
  assert.equal((await find(w, 'proj')).enabled, true)
  fs.appendFileSync(path.join(w.task().repo.workspace, '.agents/skills/proj/SKILL.md'), '\n偷偷加一句')
  const after = await find(w, 'proj')
  assert.deepEqual([after.enabled, after.changed], [false, true])
  assert.match((await ask(w, 'save', { skill: after.id, text: md('proj'), hash: after.hash })).error, /项目里/)
  assert.match((await ask(w, 'remove', { skill: by.linked.id })).error, /链接/)
})

test('自己写：保存成标准格式，重启后仍在；停用只记在 Corvix 里；移走后能找回', async (t) => {
  const { h, w, mine } = await open(t)
  const made = { name: 'my-skill', description: '引号 " 和: 冒号', body: '# 做法\n\n一步一步来' }
  for (const [bad, re] of [[{ name: '../x' }, /名称只能/], [{ name: 'My' }, /名称只能/], [{ description: '两\n行' }, /写一行/], [{ body: ' ' }, /正文/]]) assert.match((await ask(w, 'create', { ...made, ...bad })).error, re)
  only(mine)
  assert.equal((await ask(w, 'create', made)).error, undefined)
  assert.match((await ask(w, 'create', made)).error, /同名/)
  only(mine, 'my-skill')
  const s = await find(w, 'my-skill')
  assert.deepEqual([s.description, s.warnings, s.enabled], [made.description, [], true])
  const text = fs.readFileSync(path.join(mine, 'my-skill/SKILL.md'), 'utf8')
  assert.match((await ask(w, 'save', { skill: s.id, text: text + '\n新增', hash: 'x' })).error, /别处改过/)
  assert.match((await ask(w, 'save', { skill: s.id, text: text.replace('my-skill', 'renamed'), hash: s.hash })).error, /名称要和文件夹名一致/)
  assert.equal((await ask(w, 'save', { skill: s.id, text: text + '\n新增', hash: s.hash })).error, undefined)
  await ask(w, 'toggle', { skill: s.id, on: false })
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  const again = await find(w2, 'my-skill')
  assert.equal(again.enabled, false)
  assert.ok((await ask(w2, 'read', { skill: again.id })).text.endsWith('新增'))
  const gone = await ask(w2, 'remove', { skill: again.id })
  only(mine)
  assert.ok(fs.readFileSync(path.join(h.root, 'skills-removed', path.basename(gone.kept), 'SKILL.md'), 'utf8').includes('新增'))
})

test('导入文件夹和压缩包：先看清再装，看到的就是装上的；同名、链接、过期都拒绝', async (t) => {
  const { h, w, mine } = await open(t)
  const src = path.join(h.dir, 'src')
  put(src, 'one', { 'scripts/a.sh': 'echo', '.git/config': 'x' })
  put(src, 'two')
  const look = await ask(w, 'open', { path: src })
  assert.deepEqual(look.items.map((x) => [x.name, x.problem, x.files.map((f) => f.path)]), [['one', undefined, ['SKILL.md', 'scripts/a.sh']], ['two', undefined, ['SKILL.md']]])
  only(mine)
  assert.match((await ask(w, 'install', { token: 'x', picks: [0] })).error, /过期/)
  assert.match((await ask(w, 'install', { token: look.token, picks: [5] })).error, /请先选/)
  assert.deepEqual((await ask(w, 'install', { token: look.token, picks: [0] })).done.map((d) => d.error), [undefined])
  only(mine, 'one')
  assert.match((await ask(w, 'open', { path: src })).items[0].problem, /同名/)
  fs.symlinkSync('/etc/hosts', path.join(src, 'two/link'))
  assert.match((await ask(w, 'open', { path: src })).error, /链接/)
  // 压缩包看过之后换掉文件，装的仍是看过的那份。
  const file = path.join(h.dir, 'pack.zip')
  fs.writeFileSync(file, zip({ 'three/SKILL.md': md('three', { body: '原来的' }), '__MACOSX/three/._x': 'x' }))
  const z = await ask(w, 'open', { path: file })
  fs.writeFileSync(file, zip({ 'three/SKILL.md': md('three', { body: '换掉的' }) }))
  await ask(w, 'install', { token: z.token, picks: [0] })
  assert.match(fs.readFileSync(path.join(mine, 'three/SKILL.md'), 'utf8'), /原来的/)
  fs.writeFileSync(file, writeZip([{ path: '../../evil', data: Buffer.from('x') }]))
  assert.match((await ask(w, 'open', { path: file })).error, /不安全的路径/)
  fs.writeFileSync(file, zip({ 'readme.md': '没有技能' }))
  assert.match((await ask(w, 'open', { path: file })).error, /没有找到 SKILL\.md/)
  only(mine, 'one', 'three')
  assert.ok(!fs.existsSync(path.join(h.dir, 'evil')))
})

test('从 GitHub 安装：只在点了之后联网，不带账号信息；锁定提交；更新先看差异，旧的留着', async (t) => {
  const repos = { 'acme/skills': { sha: SHA('a'), files: { 'README.md': 'x', 'skills/one/SKILL.md': md('one'), 'skills/one/old.txt': '旧', 'skills/two/SKILL.md': md('two') } } }
  const gh = await github(t, repos)
  const { h, w, mine } = await open(t, { env: gh.env })
  await listed(w)
  assert.equal(gh.seen.length, 0)
  const look = await ask(w, 'github', { source: 'https://github.com/acme/skills' })
  assert.deepEqual([look.source, look.items.map((x) => [x.name, x.path])], [{ repo: 'acme/skills', sha: SHA('a') }, [['one', 'skills/one'], ['two', 'skills/two']]])
  for (const r of gh.seen) assert.deepEqual([r.headers['user-agent'], r.headers.authorization, r.headers.cookie], ['Corvix', undefined, undefined])
  await ask(w, 'install', { token: look.token, picks: [0] })
  const s = await find(w, 'one')
  assert.deepEqual([s.from.repo, s.from.path, s.from.sha, s.from.touched], ['acme/skills', 'skills/one', SHA('a'), false])
  assert.equal((await ask(w, 'check-update', { skill: s.id })).same, true)
  repos['acme/skills'] = { sha: SHA('b'), files: { 'skills/one/SKILL.md': md('one', { body: '新做法' }), 'skills/one/run.sh': 'echo 新' } }
  const up = await ask(w, 'check-update', { skill: s.id })
  assert.deepEqual(up.changes.map((c) => [c.path, c.action, !!c.script]), [['SKILL.md', 'modify', false], ['old.txt', 'delete', false], ['run.sh', 'create', true]])
  assert.match(up.changes[0].diff, /\+新做法/)
  // 看过之后本地又改了：不覆盖。
  fs.appendFileSync(path.join(mine, 'one/SKILL.md'), '我改的')
  assert.match((await ask(w, 'update', { token: up.token })).error, /又改过/)
  const again = await ask(w, 'check-update', { skill: s.id })
  assert.equal(again.touched, true)
  const done = await ask(w, 'update', { token: again.token })
  assert.equal(done.error, undefined)
  assert.deepEqual(fs.readdirSync(path.join(mine, 'one')).sort(), ['SKILL.md', 'run.sh'])
  assert.match(fs.readFileSync(path.join(h.root, 'skills-removed', path.basename(done.kept), 'SKILL.md'), 'utf8'), /我改的/)
  assert.equal((await find(w, 'one')).from.sha, SHA('b'))
  only(mine, 'one')
})

test('GitHub 出错说清原因：不存在、改名、限流、下载地址不对，都不留残余', async (t) => {
  let mode = ''
  const repos = { 'acme/skills': { sha: SHA('a'), files: { 'SKILL.md': md('skills') } } }
  const gh = await github(t, repos, (req, end) => {
    if (mode === 'moved' && req.url.includes('/commits/')) return end(301, '', { location: 'https://evil.example/' }), true
    if (mode === 'limit') return end(403, '', { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.ceil(Date.now() / 1000) + 600) }), true
    if (mode === 'sha' && req.url.includes('/commits/')) return end(200, '../../x'), true
    if (mode === 'host' && req.url.includes('/zipball/')) return end(302, '', { location: 'http://127.0.0.1:9/x' }), true
    if (mode === 'junk' && req.url.startsWith('/file/')) return end(200, '不是压缩包'), true
  })
  const { w, mine } = await open(t, { env: gh.env })
  assert.match((await ask(w, 'github', { source: 'acme/none' })).error, /没有找到/)
  for (const [m, re] of [['moved', /改名或搬走/], ['limit', /限制了访问次数.*1[01] 分钟后/], ['sha', /提交号不对/], ['host', /不是 GitHub 的/], ['junk', /不是有效的 ZIP/]]) {
    mode = m
    assert.match((await ask(w, 'github', { source: 'acme/skills' })).error, re, m)
  }
  mode = ''
  assert.match((await ask(w, 'github', { source: 'acme/skills/nope' })).error, /没有这个路径/)
  // 仓库根目录就是一个技能。
  const root = await ask(w, 'github', { source: 'acme/skills' })
  assert.deepEqual(root.items.map((x) => [x.name, x.path, x.problem]), [['skills', '', undefined]])
  only(mine)
})

test('导出：别处能直接用；有已保存的密钥或凭据文件就拦下，个人路径先提醒', async (t) => {
  const { h, w, mine } = await open(t)
  const key = 'sk-skill-' + randomUUID()
  await w.command('settings', { action: 'save-profile', profile: { name: '服务', baseUrl: 'https://x.example.invalid/v1', model: 'm' }, key })
  put(mine, 'share', { 'scripts/a.sh': '#!/bin/sh\necho', 'references/x.md': '在 /Users/someone/code 里' })
  const s = await find(w, 'share')
  assert.deepEqual(await ask(w, 'export-check', { skill: s.id }).then((r) => [r.blocked, r.personal]), [[], ['references/x.md']])
  const to = path.join(h.dir, 'out.zip')
  assert.equal((await ask(w, 'export', { skill: s.id, to })).error, undefined)
  assert.deepEqual(readZip(fs.readFileSync(to)).map((e) => e.path), ['share/SKILL.md', 'share/references/x.md', 'share/scripts/a.sh'])
  fs.rmSync(to)
  for (const [file, text] of [['notes.md', '用 ' + key], ['.env', 'A=1'], ['cert.pem', 'x']]) {
    fs.writeFileSync(path.join(mine, 'share', file), text)
    const r = await ask(w, 'export-check', { skill: s.id })
    assert.equal(r.blocked.length, 1, file)
    assert.ok(!JSON.stringify(r).includes(key))
    assert.match((await ask(w, 'export', { skill: s.id, to })).error, /不能导出/)
    fs.rmSync(path.join(mine, 'share', file))
  }
  assert.ok(!fs.existsSync(to))
  assert.match((await ask(w, 'create', { name: 'leak', description: 'x', body: '密钥 ' + key })).error, /已保存的密钥/)
})

test('状态文件坏了：项目里的技能回到停用，原文件留一份', (t) => {
  const dir = tempDir(t, 'cx-skill-')
  fs.writeFileSync(path.join(dir, 'skills.json'), '{坏了')
  const store = require('../runtime/skill-store.cjs').create({ root: dir, home: dir, exposes: () => false, clean: (s) => s, env: {} })
  assert.deepEqual(store.all(null), [])
  assert.equal(fs.readFileSync(path.join(dir, 'skills.json.broken'), 'utf8'), '{坏了')
})
