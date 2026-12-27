// 分步对话的自动提交：哪些情况必须拒绝，提交的内容和验收的是不是同一份。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { until } from './helpers/harness.mjs'
import { git, STEPS, setup, start, verify, accept, stepOne } from './helpers/steps.mjs'

test('不该提交的情况：凭据类文件、已保存的密钥、分支被切走', async (t) => {
  const { w, repo, save } = await setup(t)
  await w.command('chat-plan', { steps: STEPS })
  await start(w, 'S1')
  const wt = w.task().repo.workspace
  const head = git(wt, 'rev-parse', 'HEAD')
  // 改动工作树，等后台扫描发现新版本，再核实和验收。
  const change = async (act) => {
    const n = w.task().versions.length
    act()
    await until(() => w.task().versions.length > n)
  }
  const again = async (act, expected) => {
    await change(act)
    await verify(w)
    await accept(w, expected)
    assert.equal(git(wt, 'rev-parse', 'HEAD'), head)
    assert.equal(w.task().plan[0].status, 'doing')
  }
  await again(() => fs.writeFileSync(path.join(wt, '.env.local'), 'A=1\n'), /凭据类文件，不能自动提交：\.env\.local/)
  await change(() => fs.rmSync(path.join(wt, '.env.local')))
  const key = 'sk-in-file-' + randomUUID()
  await save('乙', 'm2', key)
  await again(() => fs.writeFileSync(path.join(wt, 'conf.txt'), key + '\n'), /出现了已保存的密钥/)
  await change(() => fs.rmSync(path.join(wt, 'conf.txt')))
  // 二进制文件没有差异正文，也要查内容。
  await again(() => fs.writeFileSync(path.join(wt, 'data.bin'), Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(key)])), /出现了已保存的密钥/)
  await change(() => fs.rmSync(path.join(wt, 'data.bin')))
  await again(() => fs.writeFileSync(path.join(wt, 'big.bin'), Buffer.alloc(17 * 1024 * 1024)), /超过 16 MB/)
  await change(() => fs.rmSync(path.join(wt, 'big.bin')))
  await again(() => {
    git(wt, 'init', '-q', 'inner')
    fs.writeFileSync(path.join(wt, 'inner', 'a.txt'), 'a\n')
    git(path.join(wt, 'inner'), 'add', '.')
    git(path.join(wt, 'inner'), '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'inner')
  }, /另一个 Git 仓库，不能自动提交：inner\//)
  await change(() => fs.rmSync(path.join(wt, 'inner'), { recursive: true }))
  await again(() => git(wt, 'switch', '-q', '-c', 'other'), /已经不在任务分支/)
  await change(() => git(wt, 'switch', '-q', w.task().repo.branch))
  await verify(w)
  await accept(w)
  assert.equal(git(repo, 'rev-parse', 'other'), head)
})

test('R 复核反例：git mv 的大小写改名、删除、可执行位都照原样提交，路径逐字一致', async (t) => {
  const { w, wt, change, tree } = await stepOne(t)
  await change(() => {
    git(wt, 'mv', 'orders.csv', 'Orders.csv')
    fs.writeFileSync(path.join(wt, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 })
    fs.writeFileSync(path.join(wt, 'staged.txt'), '暂存过\n')
    git(wt, 'add', 'staged.txt')
  })
  await accept(w)
  assert.equal(git(wt, 'status', '--porcelain'), '')
  assert.ok(tree().includes('Orders.csv') && !tree().includes('orders.csv'))
  assert.deepEqual(fs.readdirSync(wt).filter((f) => f !== '.git').sort(), tree().sort(), '提交里的路径和磁盘上逐字相同')
  assert.equal(git(wt, 'show', 'HEAD:staged.txt'), '暂存过')
  assert.match(git(wt, 'ls-tree', 'HEAD', 'run.sh'), /^100755/)
})

test('R 复核反例：暂存区和磁盘不一样、只改大小写没用 git mv：都不提交，内容原样留着', async (t) => {
  const { w, wt, change } = await stepOne(t)
  const head = git(wt, 'rev-parse', 'HEAD')
  await change(() => {
    fs.writeFileSync(path.join(wt, 'a.txt'), '暂存时\n')
    git(wt, 'add', 'a.txt')
    fs.writeFileSync(path.join(wt, 'a.txt'), '后来\n')
  })
  await accept(w, /暂存区和工作区的内容不一样，不能自动提交：a\.txt/)
  assert.equal(git(wt, 'show', ':a.txt'), '暂存时')
  await change(() => fs.rmSync(path.join(wt, 'a.txt')))
  await accept(w, /暂存区和工作区的内容不一样/)
  assert.equal(git(wt, 'show', ':a.txt'), '暂存时', '只在暂存区里的内容还在')
  await change(() => git(wt, 'rm', '-q', '--cached', 'a.txt'))
  fs.renameSync(path.join(wt, 'orders.csv'), path.join(wt, 'tmp'))
  fs.renameSync(path.join(wt, 'tmp'), path.join(wt, 'Orders.csv'))
  if (fs.existsSync(path.join(wt, 'orders.csv'))) {
    await new Promise((r) => setTimeout(r, 1500))
    await verify(w)
    await accept(w, /只改了名称的大小写，Git 没有认出来：Orders\.csv/)
    fs.renameSync(path.join(wt, 'Orders.csv'), path.join(wt, 'tmp'))
    fs.renameSync(path.join(wt, 'tmp'), path.join(wt, 'orders.csv'))
  }
  assert.equal(git(wt, 'rev-parse', 'HEAD'), head)
})

test('R 复核反例：链接换了目标就是新版本；子模块有改动时不提交', async (t) => {
  const { w, wt, change } = await stepOne(t)
  await change(() => fs.symlinkSync('alpha', path.join(wt, 'link')))
  const n = w.task().versions.length
  // 链接目标故意不存在。直接删除链接本身，避免部分 Node 版本的 rmSync 留下悬空链接。
  fs.unlinkSync(path.join(wt, 'link'))
  fs.symlinkSync('bravo', path.join(wt, 'link'))
  await until(() => w.task().versions.length > n)
  await accept(w, /验收条件/)
  assert.match(w.task().versions.at(-1).untracked.find((u) => u.file === 'link').skipped, /指向 bravo/)
  await verify(w)
  await accept(w)
  assert.equal(git(wt, 'cat-file', '-p', 'HEAD:link'), 'bravo')
  // 第 2 步：任务分支里已经有一个子模块，里面有没提交的改动。
  const sub = path.join(wt, 'sub')
  const inner = (...a) => git(sub, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a)
  git(wt, 'init', '-q', 'sub')
  fs.writeFileSync(path.join(sub, 'a.txt'), '1\n')
  inner('add', '.')
  inner('commit', '-qm', 'one')
  git(wt, 'add', 'sub')
  git(wt, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'add sub')
  await new Promise((r) => setTimeout(r, 1500))
  await start(w, 'S2')
  const head = git(wt, 'rev-parse', 'HEAD')
  await change(() => fs.writeFileSync(path.join(sub, 'a.txt'), '2\n'))
  fs.writeFileSync(path.join(sub, 'a.txt'), '3\n')
  await new Promise((r) => setTimeout(r, 1500))
  await accept(w, /改动涉及子模块，内容进不了这次提交，不能自动提交：sub/)
  assert.equal(git(wt, 'rev-parse', 'HEAD'), head)
  assert.equal(w.task().plan[1].status, 'doing')
})

// 任务库（含 WAL）和执行日志里有没有这段文字。
const stored = (root, word) => ['state.db', 'state.db-wal'].filter((f) => fs.existsSync(path.join(root, f)) && fs.readFileSync(path.join(root, f)).includes(word))

for (const staged of [false, true])
  test('R 复核反例：' + (staged ? '已暂存' : '未跟踪') + '的链接，目标里有已保存的密钥：不显示、不入库、不提交', async (t) => {
    const { w, h, repo, save, wt, change } = await stepOne(t)
    const key = 'sk-in-link-' + randomUUID()
    await save('乙', 'm2', key)
    const [head, main] = [git(wt, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'HEAD')]
    const link = path.join(wt, 'ref-link')
    await change(() => {
      fs.symlinkSync('docs/' + key, link)
      if (staged) git(wt, 'add', 'ref-link')
    })
    const index = git(wt, 'ls-files', '--stage')
    await accept(w, /出现了已保存的密钥，不能自动提交/)
    assert.deepEqual([git(wt, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'HEAD')], [head, main])
    assert.equal(git(wt, 'ls-files', '--stage'), index, '暂存区没有动')
    assert.equal(fs.readlinkSync(link), 'docs/' + key, '链接原样留着')
    assert.equal(w.task().plan[0].status, 'doing')
    assert.ok(!JSON.stringify([w.data, w.lives]).includes(key))
    assert.deepEqual(stored(h.root, key), [])
    if (!staged) assert.equal(w.task().versions.at(-1).untracked.find((u) => u.file === 'ref-link').skipped, '符号链接，指向 docs/***')
    // 换成同样长度的普通目标：是新版本，核实后可以提交。
    const plain = 'docs/' + 'x'.repeat(key.length)
    await change(() => {
      fs.unlinkSync(link)
      fs.symlinkSync(plain, link)
      if (staged) git(wt, 'add', 'ref-link')
    })
    await accept(w)
    assert.equal(git(wt, 'cat-file', '-p', 'HEAD:ref-link'), plain)
    assert.equal(git(repo, 'rev-parse', 'HEAD'), main)
  })

test('R 复核反例：链接先建好、密钥后保存：历史里的目标一起清掉，仍不能提交；文件名里有密钥也不提交', async (t) => {
  const { w, h, save, wt, change } = await stepOne(t)
  const key = 'sk-later-link-' + randomUUID()
  const head = git(wt, 'rev-parse', 'HEAD')
  await change(() => fs.symlinkSync(key, path.join(wt, 'ref-link')))
  assert.ok(stored(h.root, key).length, '保存之前确实在库里')
  const n = w.task().versions.length
  await save('乙', 'm2', key)
  assert.deepEqual(stored(h.root, key.slice(0, 20)), [])
  assert.ok(!JSON.stringify(w.data).includes(key.slice(0, 20)))
  assert.equal(w.task().versions.length, n, '清理不产生新版本')
  await accept(w, /符号链接的目标里出现了已保存的密钥/)
  await change(() => {
    fs.unlinkSync(path.join(wt, 'ref-link'))
    fs.writeFileSync(path.join(wt, 'n-' + key + '.txt'), 'a\n')
  })
  await accept(w, /文件名里出现了已保存的密钥/)
  assert.equal(git(wt, 'rev-parse', 'HEAD'), head)
})
