// 新文件的差异正文由自己生成：格式要和 git 的一致，文件很多时也不能拖住调度器。
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { tempDir } from './helpers/harness.mjs'

const { snapshot } = createRequire(import.meta.url)('../runtime/snapshot.cjs')
const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', env }).trim()
function repo(t) {
  const dir = tempDir(t, 'cx-snap-')
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'base')
  return [dir, git(dir, 'rev-parse', 'HEAD')]
}

test('和 git diff --no-index 的输出逐字一致', (t) => {
  const [dir, head] = repo(t)
  const samples = {
    'one.txt': '一行\n',
    'many.txt': 'a\nb\n\nc\n',
    'no-newline.txt': 'a\nb',
    'single-no-newline.txt': 'x',
    'empty.txt': '',
    'only-newline.txt': '\n',
    'crlf.txt': 'a\r\nb\r\n',
    'space name.txt': 'a\n',
    'dir b/x.txt': 'a\n',
    'dash.txt': '-- a\n+++ b\ndiff --git a/x b/x\n',
    'bin.dat': Buffer.from([1, 2, 0, 3]),
    'late-nul.dat': Buffer.concat([Buffer.alloc(9000, 97), Buffer.from([0, 10])]),
    'run.sh': '#!/bin/sh\n',
  }
  for (const [f, c] of Object.entries(samples)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), c)
  }
  fs.chmodSync(path.join(dir, 'run.sh'), 0o755)
  const got = snapshot(dir, head, 1).untracked
  assert.deepEqual(got.map((u) => u.file).sort(), Object.keys(samples).sort())
  for (const u of got) {
    const want = spawnSync('git', ['-C', dir, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--no-index', '--', '/dev/null', u.file], { encoding: 'utf8', env }).stdout
    assert.equal(u.text, want, u.file)
  }
})

const NAMES = ['中文 名.txt', 'a"b.txt', 'back\\slash', 'x\ndiff --git a/y b/y', 'tab\tname', 'ctl\u0001\u0007\u001f\u007f']
test('特殊文件名：除了中文显示原文，转义和 git 一致；换行类字符不会伪造差异头', (t) => {
  const [dir, head] = repo(t)
  for (const f of [...NAMES, 'sep\u2028diff --git a/z b/z\u2029']) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), 'a\n')
  }
  const text = Object.fromEntries(snapshot(dir, head, 1).untracked.map((u) => [u.file, u.text]))
  assert.match(text['中文 名.txt'], /^diff --git a\/中文 名\.txt b\/中文 名\.txt\n/)
  assert.match(text['a"b.txt'], /^diff --git "a\/a\\"b\.txt"/)
  for (const x of Object.values(text)) assert.equal(x.match(/^diff --git /gm).length, 1)
  for (const f of NAMES) {
    const want = spawnSync('git', ['-C', dir, '-c', 'core.quotePath=false', 'diff', '--no-color', '--no-index', '--', '/dev/null', f], { encoding: 'utf8', env }).stdout
    assert.equal(text[f], want, JSON.stringify(f))
  }
})

test('.gitattributes 标成二进制或不显示差异的，和 git 一样只留提示；内容变了版本照样变', (t) => {
  const [dir, head] = repo(t)
  fs.writeFileSync(path.join(dir, '.gitattributes'), '*.blob binary\n*.lock -diff\n*.txt diff\n')
  for (const f of ['a.blob', 'b.lock', 'c.txt']) fs.writeFileSync(path.join(dir, f), '正文 ' + f + '\n')
  const snap = snapshot(dir, head, 1)
  const text = Object.fromEntries(snap.untracked.map((u) => [u.file, u.text]))
  for (const f of ['a.blob', 'b.lock']) assert.match(text[f], new RegExp('Binary files /dev/null and b/' + f + ' differ\\n$'))
  assert.ok(!text['a.blob'].includes('正文') && text['c.txt'].includes('+正文 c.txt'))
  fs.writeFileSync(path.join(dir, 'a.blob'), '正文 改了\n')
  assert.notEqual(snapshot(dir, head, 1).hash, snap.hash)
})

test('内容、可执行位变了版本就变；一千个新文件也在两秒内拍完', (t) => {
  const [dir, head] = repo(t)
  fs.writeFileSync(path.join(dir, 'a'), '1\n')
  const first = snapshot(dir, head, 1).hash
  assert.equal(snapshot(dir, head, 1).hash, first)
  fs.writeFileSync(path.join(dir, 'a'), '2\n')
  const second = snapshot(dir, head, 1).hash
  assert.notEqual(second, first)
  fs.chmodSync(path.join(dir, 'a'), 0o755)
  assert.notEqual(snapshot(dir, head, 1).hash, second)
  for (let i = 0; i < 1000; i++) fs.writeFileSync(path.join(dir, 'f' + i), 'line ' + i + '\n')
  const at = Date.now()
  assert.equal(snapshot(dir, head, 1).untracked.length, 1001)
  assert.ok(Date.now() - at < 2000, '用了 ' + (Date.now() - at) + ' ms')
})
