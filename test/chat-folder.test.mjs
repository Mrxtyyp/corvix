// 打开不是 Git 仓库的文件夹：可以对话，不能改代码，对文件夹不做任何写操作。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { call, items, openChat, say } from './helpers/chat.mjs'
import { harness, makeRepo, until } from './helpers/harness.mjs'

const { openFolder } = createRequire(import.meta.url)('../runtime/repo.cjs')
const NO_GIT = /不是 Git 仓库，只能对话/
function folder(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), 'cx-f-')))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, '说明.md'), '# 会议纪要\n')
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n')
  return dir
}
// 文件夹里每个文件的内容和修改时间，用来确认什么都没动。
const state = (dir) => fs.readdirSync(dir, { recursive: true }).sort().map((f) => [f, fs.statSync(path.join(dir, f)).mtimeMs, fs.statSync(path.join(dir, f)).isFile() ? fs.readFileSync(path.join(dir, f), 'utf8') : ''])
async function openPlain(w, dir) {
  await w.command('open-repo', { path: dir, plain: true })
  await w.command('new', { item: 'chat', path: dir })
}

test('模型服务：能读能聊，不能改；文件夹没有任何变化；重启后接着聊', async (t) => {
  const dir = folder(t)
  const before = state(dir)
  const { w, h, seen } = await openChat(t, (b, n) =>
    n === 1 ? { content: null, tool_calls: [...call('read_file', { path: '说明.md' }).tool_calls, ...call('read_file', { path: '.env' }).tool_calls, ...call('propose_patch', { summary: 'x', files: [{ path: 'x', action: 'create', content: 'x' }] }).tool_calls] } : { content: '这是会议纪要' },
  )
  await openPlain(w, dir)
  assert.equal(w.task().repo.plain, true)
  assert.match(items(w, 'note')[0].text, /不是 Git 仓库，只能对话/)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '这里面是什么')
  assert.equal(items(w, 'assistant').at(-1).text, '这是会议纪要')
  const results = seen[1].messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.match(results[0], /会议纪要/)
  assert.match(results[1], /凭据类文件默认排除/)
  assert.match(results[2], /只读讨论/)
  assert.match(seen[0].messages[0].content, /不是 Git 仓库，这个对话只能看/)
  assert.ok(!seen[0].messages[0].content.includes('corvix-plan'))
  for (const [type, extra] of [['chat-access', { access: 'write' }], ['chat-conditions', { goal: 'x', conditions: ['x'] }], ['chat-plan', { steps: [{ title: 'x', goal: 'x', conditions: ['x'] }] }]]) await w.command(type, extra, NO_GIT)
  await w.command('preview', { item: 'review', files: ['说明.md'] }, /还没有验收条件/)
  await w.command('accept', {}, /验收条件/)
  assert.equal(w.task().state, '对话中')
  assert.equal(w.task().versions.length, 1)
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  assert.equal(w2.task().state, '对话中')
  await say(w2, '还在吗')
  assert.equal(w2.task().versions.length, 1)
  assert.deepEqual(state(dir), before, '没有写入、没有建仓库')
})

test('Codex：只读沙箱，指令里说明不能改', async (t) => {
  const dir = folder(t)
  const before = state(dir)
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await openPlain(w, dir)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '写 x.txt 1')
  assert.equal(items(w, 'step').at(-1).status, 'failed')
  const rpc = (name) => h.calls().filter((c) => c.rpc === name).map((c) => c.params)
  assert.match(rpc('thread/start')[0].developerInstructions, /不是 Git 仓库，这个对话只能看/)
  assert.deepEqual(rpc('turn/start')[0].sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.equal(rpc('turn/start')[0].cwd, dir)
  assert.deepEqual(state(dir), before)
})

test('同一个文件夹可以开多个对话；文件夹被换掉或移走后不能继续', async (t) => {
  const dir = folder(t)
  const { w, seen } = await openChat(t, () => ({ content: '好' }))
  await openPlain(w, dir)
  await openPlain(w, dir)
  assert.equal(w.data.tasks.filter((x) => x.repo.plain).length, 2)
  await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  await say(w, '一')
  fs.renameSync(dir, dir + '-old')
  t.after(() => fs.rmSync(dir + '-old', { recursive: true, force: true }))
  await w.command('chat-send', { text: '二' }, /文件夹不在原来的位置/)
  fs.mkdirSync(dir)
  await until(() => /已经换成了另一个/.test(w.task().issue ?? ''))
  await w.command('chat-send', { text: '三' }, /已经换成了另一个/)
  assert.equal(seen.length, 1)
  fs.rmdirSync(dir)
  fs.renameSync(dir + '-old', dir)
  await until(() => !w.task().issue)
  await say(w, '四')
  assert.equal(seen.length, 2)
})

test('哪些能当普通文件夹打开：没提交过的仓库可以；正常仓库、仓库子目录、主目录、数据目录不行', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  const dir = folder(t)
  // 没带 plain（新建任务）时，照旧必须是 Git 仓库。
  await w.command('open-repo', { path: dir }, /不是 Git 仓库/)
  await w.command('open-repo', { path: dir, plain: true })
  assert.equal(w.data.opened.plain, '这个文件夹不是 Git 仓库')
  await w.command('new', { item: 'repo', path: dir, title: 'x', goal: 'x', conditions: ['x'] }, /不是 Git 仓库/)
  execFileSync('git', ['init', '-q', dir])
  await w.command('open-repo', { path: dir, plain: true })
  assert.equal(w.data.opened.plain, '这个仓库还没有任何提交')
  const repo = makeRepo(t)
  await w.command('open-repo', { path: repo, plain: true })
  assert.equal(w.data.opened.plain, undefined, '正常仓库照常按仓库打开')
  fs.mkdirSync(path.join(repo, 'sub'))
  await w.command('open-repo', { path: path.join(repo, 'sub'), plain: true }, /请选择仓库的根目录/)
  const home = folder(t)
  const project = path.join(home, 'project')
  fs.mkdirSync(project)
  assert.equal(openFolder(project, home, h.root).path, project)
  for (const p of [home, path.dirname(home), '/']) assert.throws(() => openFolder(p, home, h.root), /范围太大/, p)
  const link = path.join(home, 'link')
  fs.symlinkSync(home, link)
  assert.throws(() => openFolder(link, home, h.root), /范围太大/)
  assert.throws(() => openFolder(path.join(h.root, 'samples'), home, h.root), /数据目录/)
  // 版本库内部：直接选、经链接选、裸仓库、单独存放的版本库目录。
  const inside = /Git 仓库的内部目录/
  const meta = path.join(home, 'meta')
  fs.symlinkSync(path.join(repo, '.git'), meta)
  const bare = path.join(home, 'bare')
  execFileSync('git', ['init', '-q', '--bare', bare])
  const split = path.join(home, 'split')
  execFileSync('git', ['init', '-q', '--separate-git-dir', path.join(home, 'store'), split])
  for (const p of [path.join(repo, '.git'), path.join(repo, '.git', 'objects'), meta, path.join(meta, 'objects'), bare, path.join(bare, 'objects'), path.join(home, 'store')]) {
    assert.throws(() => openFolder(p, home, h.root), inside, p)
    await w.command('open-repo', { path: p, plain: true }, /Git 仓库/)
    assert.equal(w.data.opened, null)
  }
  // 主目录里的隐藏目录、资源库。
  for (const d of ['.ssh', '.config', 'Library']) {
    fs.mkdirSync(path.join(home, d, 'x'), { recursive: true })
    assert.throws(() => openFolder(path.join(home, d, 'x'), home, h.root), /隐藏目录或资源库/, d)
  }
  // 同级的其他数据档，直接选或经链接选。
  const other = path.join(path.dirname(h.root), 'development')
  fs.mkdirSync(other)
  const link2 = path.join(home, 'link2')
  fs.symlinkSync(other, link2)
  for (const p of [other, link2, path.dirname(h.root)]) await w.command('open-repo', { path: p, plain: true }, /数据目录/)
  const n = w.data.tasks.length
  await w.command('new', { item: 'chat', path: other }, /./)
  assert.equal(w.data.tasks.length, n, '没有建出对话')
})
