// 验收内容不变时，跨批次检查提交中漏掉的文件。文件名里的方括号应作为普通字符处理。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { git, makeRepo } from './helpers/harness.mjs'
import snapshots from '../runtime/snapshot.cjs'

test('超过 200 个移出索引的基线文件，最后一项也不能沿用旧验收', t => {
  const dir = makeRepo(t)
  const files = path.join(dir, '订单 明细')
  fs.mkdirSync(files)
  for (let i = 0; i < 201; i++) {
    fs.writeFileSync(path.join(files, 'item[' + String(i).padStart(3,'0') + '].md'), '数据')
  }
  const commit = () => git(dir, 'commit', '-qm', 'test: 临时样例')
  git(dir, 'add', '.')
  commit()
  const base = git(dir, 'rev-parse', 'HEAD')
  const closed = { accepted: true, version: 1, hash: 'before', ...snapshots.seal(dir, base) }
  const accepted = () => snapshots.accepted({ team:{closed}, versions:[{}, { hash:'after', ...snapshots.seal(dir,base) }] })
  git(dir, 'rm', '-qr', '--cached', '--', '订单 明细')
  commit()
  assert.equal(git(dir, 'ls-tree', 'HEAD', '--', '订单 明细'), '')
  assert.equal(snapshots.seal(dir, base).strays.length, 402, '提交和暂存两个层面各漏 201 项')
  assert.equal(accepted(), false)
  git(dir, 'add', '.')
  git(dir, '--literal-pathspecs', 'rm', '-q', '--cached', '--', '订单 明细/item[200].md')
  commit()
  assert.equal(git(dir, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'), '订单 明细/item[200].md')
  assert.equal(accepted(), false)
  git(dir, 'add', '.')
  commit()
  assert.equal(accepted(), true)
})
