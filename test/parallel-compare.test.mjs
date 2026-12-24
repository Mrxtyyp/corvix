import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

const require = createRequire(import.meta.url)
const { compare } = require('../runtime/parallel-compare.cjs')
const { gitEnv } = require('../runtime/repo.cjs')
const bytes = (s) => Buffer.from(s)
const base = bytes('私密原文\n中间\n中间\n末尾')
const left = bytes('左侧\n中间\n中间\n末尾')
const right = bytes('私密原文\n中间\n中间\n右侧')
const empty = bytes('')

test('不存在与空文件有区别，新增和删除按基线判断', () => {
  for (const [a, b, c, kind] of [
    [null, null, null, 'same'],
    [base, null, null, 'same'],
    [base, left, Buffer.from(left), 'same'],
    [null, empty, empty, 'same'],
    [null, empty, null, 'clean'],
    [base, base, null, 'clean'],
    [base, left, base, 'clean'],
    [null, empty, right, 'conflict'],
    [base, null, empty, 'conflict'],
  ]) {
    assert.equal(compare(a, b, c).kind, kind)
    assert.deepEqual(compare(a, c, b), compare(a, b, c))
  }
})

test('不可信输入优先于相等和单侧判断', () => {
  const limit = 256 * 1024
  for (const value of [undefined, '私密原文', {}, new Uint8Array(), bytes('a\0b'), Buffer.from([1]),
    Buffer.from([0xc3, 0x28]), Buffer.alloc(limit + 1, 97)]) {
    assert.equal(compare(value, left, left).kind, 'unknown')
    assert.equal(compare(base, value, base).kind, 'unknown')
    assert.equal(compare(base, base, value).kind, 'unknown')
  }
  assert.equal(compare(null, null, Buffer.alloc(limit, 97)).kind, 'clean')
})

test('可以按 UTF-8 解码的已知二进制格式也必须待核实', () => {
  for (const file of [bytes('!<arch>\n'), bytes('P6\n1 1\n255\nABC'), bytes('P6\n# first\n# second\n1 1\n255\nABC'),
    bytes('P5\n1 # width\n1\n255\nA'), bytes('P4\n1\n# height\n1\nA'), bytes('%PDF-1.5\nhello'), bytes('GIF89aXYZ')]) {
    assert.equal(compare(null, file, file).kind, 'unknown')
    assert.equal(compare(null, null, file).kind, 'unknown')
  }
})

test('普通需求标题不是 Netpbm 图片头', () => {
  for (const text of ['P4 需求说明', 'P4 2026 12 项目计划\n', 'P5 优先级', 'P6 项目清单']) {
    assert.equal(compare(null, bytes(text), bytes(text)).kind, 'same')
  }
})

test('实际 Git 试算远隔修改、同段修改、空文本和末尾换行', () => {
  assert.equal(compare(base, left, right).kind, 'clean')
  assert.equal(compare(base, left, bytes('其他\n中间\n中间\n末尾')).kind, 'conflict')
  assert.equal(compare(empty, left, right).kind, 'conflict')
  assert.equal(compare(base, empty, right).kind, 'conflict')
  assert.equal(compare(bytes('a'), bytes('a\n'), bytes('b')).kind, 'conflict')
  assert.equal(compare(bytes('a\n'), bytes('a'), bytes('b\n')).kind, 'conflict')
})

test('独占目录只写共享行号，子进程和结果不携带原文', (t) => {
  const dirs = new Set()
  const spawn = childProcess.spawnSync
  t.mock.method(childProcess, 'spawnSync', (exe, args, options) => {
    const { cwd } = options
    assert.equal(exe, '/usr/bin/git')
    assert.deepEqual(args, ['merge-file', '--stdout', '-q', 'left', 'base', 'right'])
    assert.equal(path.dirname(cwd), fs.realpathSync('/tmp'))
    assert.equal(dirs.has(cwd), false)
    assert.equal(fs.statSync(cwd).mode & 0o777, 0o700)
    assert.deepEqual(options.env, { ...gitEnv, GIT_CEILING_DIRECTORIES: path.dirname(cwd) })
    assert.equal(options.stdio, 'ignore')
    assert.equal(options.input, undefined)
    assert.ok(options.timeout > 0)
    assert.deepEqual(fs.readdirSync(cwd).sort(), ['base', 'left', 'right'])
    for (const [name, expected] of Object.entries({ base: '1\n2\n2\n3', left: '4\n2\n2\n3', right: '1\n2\n2\n5' })) {
      const file = path.join(cwd, name)
      assert.equal(fs.statSync(file).mode & 0o777, 0o600)
      assert.equal(fs.readFileSync(file, 'utf8'), expected)
    }
    dirs.add(cwd)
    return spawn(exe, args, options)
  })
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(compare(base, left, right), { kind: 'clean', reason: '本次文本试算未发现冲突' })
    for (const dir of dirs) assert.equal(fs.existsSync(dir), false)
  }
  assert.equal(dirs.size, 2)
})

test('进程异常、超时和异常退出均待核实，不回显并清理目录', (t) => {
  const error = new Error('私密原文')
  let dir
  const mock = t.mock.method(childProcess, 'spawnSync')
  for (const result of [null, { status: 0, error }, { status: null, signal: 'SIGKILL' }, { status: 128 }, { status: 255 }]) {
    dir = undefined
    mock.mock.mockImplementation((exe, args, options) => {
      dir = options.cwd
      if (!result) throw error
      return { ...result, stdout: '私密原文', stderr: '私密原文' }
    })
    assert.deepEqual(compare(base, left, right), { kind: 'unknown', reason: '本次内容试算无法确认，待核实' })
    assert.ok(dir)
    assert.equal(fs.existsSync(dir), false)
  }
})

test('第二份临时文件写入失败时清理已创建的文件，不启动 Git', (t) => {
  const open = fs.openSync
  const write = fs.writeFileSync
  const paths = []
  t.mock.method(fs, 'openSync', (file, flags, mode) => {
    if (flags === 'wx') paths.push(file)
    return open(file, flags, mode)
  })
  t.mock.method(fs, 'writeFileSync', (fd, data) => {
    if (paths.length === 2) throw new Error('私密原文')
    return write(fd, data)
  })
  const spawn = t.mock.method(childProcess, 'spawnSync', () => ({ status: 0 }))
  assert.deepEqual(compare(base, left, right), { kind: 'unknown', reason: '本次内容试算无法确认，待核实' })
  assert.equal(paths.length, 2)
  assert.equal(fs.existsSync(path.dirname(paths[0])), false)
  assert.equal(spawn.mock.callCount(), 0)
})
