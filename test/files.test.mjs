// 项目对话右栏的“文件”页签：目录和内容查询。只读，范围和模型的读取工具一致，结果不进投影和任务库。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { openChat } from './helpers/chat.mjs'
import { until } from './helpers/harness.mjs'

async function setup(t, opts) {
  const ctx = await openChat(t, () => ({ content: '好' }), opts)
  const { w } = ctx
  const got = []
  w.child.on('message', (m) => m.files && got.push(m))
  const ask = async (kind, p, extra = {}) => {
    const id = randomUUID()
    w.child.send({ type: 'files', protocol: 1, id, task: w.task().id, kind, path: p, ...extra })
    await until(() => got.some((m) => m.files.id === id))
    const hit = got.filter((m) => m.files.id === id)
    assert.equal(hit.length, 1)
    assert.deepEqual(Object.keys(hit[0]), ['files'], '不带投影')
    assert.ok(!('path' in hit[0].files), '不带回路径')
    return hit[0].files
  }
  return { ...ctx, ask, wt: w.task().repo.workspace }
}

test('目录在前、按名称排；依赖和凭据类文件不列出，如实说明有几项；看的是任务工作树', async (t) => {
  const { w, repo, seen, ask, wt } = await setup(t)
  for (const d of ['src/deep', 'node_modules/x', 'lib']) fs.mkdirSync(path.join(wt, d), { recursive: true })
  for (const f of ['src/b.js', 'src/a.js', 'src/deep/c.js', '.env', 'node_modules/x/i.js']) fs.writeFileSync(path.join(wt, f), f + '\n')
  const root = await ask('list', '')
  const dirs = root.entries.filter((e) => e.type === 'dir').map((e) => e.name)
  assert.deepEqual(root.entries.slice(0, dirs.length).map((e) => e.name), dirs, '目录在前')
  assert.ok(dirs.includes('src') && dirs.includes('lib') && !dirs.includes('node_modules'))
  assert.ok(!root.entries.some((e) => /^\.(env|git)$/.test(e.name)))
  assert.equal(root.skipped, 3, '.git、.env、node_modules')
  // 只看顺序和类型：后台轮询可能已经扫到这些新文件并加上“新增”标记，标记另有用例核对。
  assert.deepEqual((await ask('list', 'src')).entries.map((e) => [e.name, e.type]), [['deep', 'dir'], ['a.js', 'file'], ['b.js', 'file']])
  const file = await ask('read', 'src/deep/c.js')
  assert.deepEqual([file.content, file.lines, file.masked], ['src/deep/c.js\n', 2, false])
  assert.ok(!fs.existsSync(path.join(repo, 'src/deep')), '源目录没有变化')
  assert.equal(seen.length, 0, '看文件不会发请求给模型')
  for (let i = 0; i < 510; i++) fs.writeFileSync(path.join(wt, 'lib', 'f' + i), '')
  const big = await ask('list', 'lib')
  assert.deepEqual([big.entries.length, big.more], [500, 10])
  // 查询本身不留档。后台轮询可能正好在这时记录上面写的新文件，每记一个版本修订号加一，要扣掉。
  const saved = () => w.task().rev - w.task().versions.length
  const before = saved()
  await ask('read', 'src/a.js')
  assert.equal(saved(), before)
})

test('越界、版本库内部、凭据、指向外面的链接、二进制和过大的文件都打不开', async (t) => {
  const { h, ask, wt } = await setup(t)
  const outside = path.join(h.root, '..', 'outside.txt')
  fs.writeFileSync(outside, '外面的内容')
  fs.symlinkSync(outside, path.join(wt, 'out'))
  fs.symlinkSync(path.join(wt, '.git'), path.join(wt, 'meta'))
  fs.writeFileSync(path.join(wt, '.env'), 'A=1')
  fs.symlinkSync('.env', path.join(wt, 'alias'))
  fs.writeFileSync(path.join(wt, 'bin'), Buffer.from([1, 0, 2]))
  fs.writeFileSync(path.join(wt, 'big.txt'), 'x'.repeat(300 * 1024))
  // 硬链接：普通名称指向受保护的文件，或指向工作树外的文件。
  fs.linkSync(path.join(wt, '.env'), path.join(wt, 'hard1'))
  fs.linkSync(outside, path.join(wt, 'hard2'))
  for (const p of ['../outside.txt', outside, 'out', '.git', '.git/config', '.GIT/config', 'meta', '.env', 'alias', 'hard1', 'hard2', 'bin', 'big.txt', 'no-such', '', 'a'.repeat(1025), 7, null]) {
    const r = await ask('read', p)
    assert.ok(r.error && r.content === undefined, String(p).slice(0, 40))
    assert.ok(!/外面的内容|A=1/.test(JSON.stringify(r)))
  }
  for (const p of ['..', '/', '.git', 'meta', 'out', 'node_modules', 'big.txt']) assert.ok((await ask('list', p)).error, p)
  for (const extra of [{ kind: 'write' }, { task: randomUUID() }, { task: undefined }, { protocol: 2 }]) assert.ok((await ask('list', '', extra)).error)
  // 工作树被换成别的目录：不再读。
  fs.renameSync(wt, wt + '-moved')
  fs.mkdirSync(wt)
  fs.writeFileSync(path.join(wt, 'fake.txt'), '假的')
  assert.ok((await ask('list', '')).error)
  assert.ok((await ask('read', 'fake.txt')).error)
})

test('内容和文件名里有已保存的密钥：内容显示成 ***，文件名遮住且不能打开', async (t) => {
  const { key, ask, wt } = await setup(t)
  fs.writeFileSync(path.join(wt, 'conf.js'), 'const k = "' + key + '"\n')
  fs.mkdirSync(path.join(wt, 'd-' + key))
  const r = await ask('read', 'conf.js')
  assert.deepEqual([r.content, r.masked], ['const k = "***"\n', true])
  const root = await ask('list', '')
  assert.ok(!JSON.stringify(root).includes(key))
  assert.deepEqual(root.entries.filter((e) => e.type === 'hidden'), [{ name: 'd-***', type: 'hidden' }])
  // 知道原名也打不开：直接读、列目录、经普通名称的链接、不存在的路径；出错时不带回原名。
  fs.writeFileSync(path.join(wt, 'f-' + key), '正文')
  fs.writeFileSync(path.join(wt, 'd-' + key, 'in.txt'), '正文')
  fs.symlinkSync('f-' + key, path.join(wt, 'plain-link'))
  fs.symlinkSync('d-' + key, path.join(wt, 'plain-dir'))
  for (const [kind, p] of [['read', 'f-' + key], ['list', 'd-' + key], ['read', 'd-' + key + '/in.txt'], ['read', 'plain-link'], ['list', 'plain-dir'], ['read', 'plain-dir/in.txt'], ['read', 'no-' + key]]) {
    const x = await ask(kind, p)
    assert.match(x.error, /名称里有已保存的密钥/, p)
    assert.ok(!JSON.stringify(x).includes(key) && !JSON.stringify(x).includes('正文'))
  }
})

test('R 复核反例：标记和删除的文件由调度器给出，同样遮住密钥、不显示凭据类文件；事后保存密钥会通知界面重读', async (t) => {
  const { w, mock, ask, wt } = await setup(t)
  const later = 'sk-later-' + randomUUID()
  const git = (...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8' })
  fs.mkdirSync(path.join(wt, 'src', 'deep'), { recursive: true })
  for (const f of ['src/deep/new.js', 'gone-' + later, '.env.backup', 'gone.txt']) fs.writeFileSync(path.join(wt, f), 'x\n')
  git('add', '-f', '.')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x')
  for (const f of ['gone-' + later, '.env.backup', 'gone.txt']) fs.rmSync(path.join(wt, f))
  fs.appendFileSync(path.join(wt, 'orders.csv'), 'A002,2\n')
  const by = async () => Object.fromEntries((await ask('list', '')).entries.map((e) => [e.name, [e.type, e.mark, e.touched]]))
  await until(() => w.task().versions.at(-1).diff.some((d) => d.file === 'orders.csv'))
  assert.deepEqual(await by(), {
    src: ['dir', undefined, true],
    'orders.csv': ['file', '修改', undefined],
    ['gone-' + later]: ['gone', '删除', undefined],
    'gone.txt': ['gone', '删除', undefined],
  })
  assert.deepEqual((await ask('list', 'src/deep')).entries, [{ name: 'new.js', type: 'file', mark: '新增' }])
  const masks = w.data.masks
  // 路径不改写，保存时会如实说明；密钥本身已经生效。
  await w.command('settings', { action: 'save-profile', profile: { name: '后加的', baseUrl: mock.base, model: 'm2' }, key: later }, /处路径或编号里也有和密钥相同的文字/)
  assert.ok(w.data.masks > masks)
  const after = await by()
  assert.ok(!JSON.stringify(after).includes(later))
  assert.deepEqual(after['gone-***'], ['hidden', undefined, undefined])
})

test('只能看当前选中的项目对话', async (t) => {
  const { w, repo, ask } = await setup(t)
  const first = w.task().id
  assert.ok((await ask('list', '')).entries)
  await w.command('new', { item: 'repo', path: repo, title: '小任务', goal: '写说明', conditions: ['有说明'] })
  assert.match((await ask('list', '')).error, /不是项目对话/)
  assert.match((await ask('list', '', { task: first })).error, /任务已切换/)
})

test('普通文件夹也能看；仓库的源目录有没提交的改动时，看到的是工作树里的版本', async (t) => {
  const { w, h, repo, ask } = await setup(t)
  const tracked = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' }).split('\n')[0]
  const before = fs.readFileSync(path.join(repo, tracked), 'utf8')
  fs.writeFileSync(path.join(repo, tracked), '源目录里改过')
  assert.equal((await ask('read', tracked)).content, before)
  const dir = path.join(fs.realpathSync.native(path.dirname(repo)), '资料')
  fs.mkdirSync(path.join(dir, '会议'), { recursive: true })
  fs.writeFileSync(path.join(dir, '会议', '纪要.md'), '# 纪要\n')
  await w.command('open-repo', { path: dir, plain: true })
  await w.command('new', { item: 'chat', path: dir })
  assert.deepEqual((await ask('list', '')).entries, [{ name: '会议', type: 'dir' }])
  assert.equal((await ask('read', '会议/纪要.md')).content, '# 纪要\n')
  assert.ok(h)
})
