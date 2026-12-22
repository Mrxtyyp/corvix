// A7：内置智能体的本地工具。范围、补丁、命令。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { tempDir } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const tools = require('../runtime/agent-tools.cjs')

function workspace(t) {
  const ws = tempDir(t, 'cx-ws-')
  const outside = tempDir(t, 'cx-out-')
  fs.mkdirSync(path.join(ws, 'src'))
  fs.mkdirSync(path.join(ws, '.git'))
  fs.mkdirSync(path.join(ws, 'node_modules'))
  fs.writeFileSync(path.join(ws, 'src', 'a.js'), 'export const a = 1\nexport const b = 2\n')
  fs.writeFileSync(path.join(ws, '.env'), 'TOKEN=secret')
  fs.writeFileSync(path.join(ws, 'server.pem'), 'pem')
  fs.writeFileSync(path.join(ws, 'big.txt'), 'x'.repeat(tools.LIMITS.file + 1))
  fs.writeFileSync(path.join(ws, 'bin.dat'), Buffer.from([1, 0, 2]))
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside')
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(ws, 'link.txt'))
  fs.symlinkSync(outside, path.join(ws, 'linkdir'))
  return { ws, outside }
}

test('读取范围：越界、绝对路径、符号链接指向外部、.git、node_modules、.env、密钥文件、过大、二进制都被跳过并说明原因', (t) => {
  const { ws, outside } = workspace(t)
  const reason = (p) => tools.readFile(ws, p).error
  assert.match(reason('../x'), /越出工作树/)
  assert.match(reason(path.join(outside, 'secret.txt')), /相对路径/)
  assert.match(reason('link.txt'), /符号链接指向工作树外/)
  assert.match(reason('linkdir/secret.txt'), /符号链接指向工作树外/)
  assert.match(reason('.git/config'), /默认排除/)
  assert.match(reason('node_modules/x.js'), /默认排除/)
  assert.match(reason('.env'), /凭据类文件/)
  assert.match(reason('server.pem'), /凭据类文件/)
  assert.match(reason('big.txt'), /过大/)
  assert.match(reason('bin.dat'), /二进制/)
  const ok = tools.readFile(ws, 'src/a.js', 2, 2)
  assert.equal(ok.content, 'export const b = 2')
  const names = tools.listDir(ws, '.').entries.map((e) => e.name)
  assert.ok(!names.includes('.env') && !names.includes('.git') && !names.includes('node_modules') && !names.includes('server.pem'))
  const hits = tools.search(ws, 'TOKEN').hits
  assert.equal(hits.length, 0, '搜索不进入排除的文件')
  assert.equal(tools.search(ws, 'const b').hits[0].path, 'src/a.js')
})

test('补丁：先出方案不写；批准后写入；写前目标被改动则阻止并停止后续；新建重名阻止', (t) => {
  const { ws } = workspace(t)
  const { plan } = tools.planPatch(ws, [
    { path: 'src/a.js', action: 'modify', content: 'export const a = 10\nexport const b = 2\n' },
    { path: 'src/c.js', action: 'create', content: 'export const c = 3\n' },
  ])
  assert.equal(fs.existsSync(path.join(ws, 'src/c.js')), false, '出方案不写文件')
  assert.match(plan[0].diff, /-export const a = 1\n\+export const a = 10/)
  const done = tools.applyPatch(ws, plan)
  assert.deepEqual(done.results.map((r) => r.status), ['written', 'written'])
  assert.equal(fs.readFileSync(path.join(ws, 'src/c.js'), 'utf8'), 'export const c = 3\n')
  // 方案出好后文件被别人改了：阻止覆盖，后面的文件不再写。
  const second = tools.planPatch(ws, [
    { path: 'src/a.js', action: 'modify', content: 'changed\n' },
    { path: 'src/d.js', action: 'create', content: 'd\n' },
  ]).plan
  fs.appendFileSync(path.join(ws, 'src/a.js'), '// 用户改动\n')
  const blocked = tools.applyPatch(ws, second)
  assert.equal(blocked.stopped, true)
  assert.deepEqual(blocked.results.map((r) => r.status), ['not-written', 'not-written'])
  assert.match(blocked.results[0].reason, /被改动过/)
  assert.ok(fs.readFileSync(path.join(ws, 'src/a.js'), 'utf8').includes('// 用户改动'))
  assert.equal(fs.existsSync(path.join(ws, 'src/d.js')), false)
  assert.match(tools.planPatch(ws, [{ path: 'src/c.js', action: 'create', content: 'x' }]).error, /已存在/)
  assert.match(tools.planPatch(ws, [{ path: '.env', action: 'modify', content: 'x' }]).error, /凭据类文件/)
  assert.match(tools.planPatch(ws, [{ path: 'linkdir/new.txt', action: 'create', content: 'x' }]).error, /工作树外/)
})

test('命令：不经 shell、在工作树里运行、最小环境、有超时；输出遮蔽', async (t) => {
  const { ws } = workspace(t)
  const home = tempDir(t, 'cx-home-')
  const r = await tools.runCommand(ws, { cmd: '/bin/sh', args: ['-c', 'pwd; echo $HOME; env | wc -l; echo key-abc'] }, { home, redact: (s) => s.replaceAll('key-abc', '***') })
  assert.equal(r.code, 0)
  const lines = r.stdout.trim().split('\n')
  assert.equal(lines[0], fs.realpathSync.native(ws))
  assert.equal(lines[1], home)
  assert.ok(Number(lines[2]) <= 8, '环境变量很少：' + lines[2])
  assert.equal(lines[3], '***')
  // argv 形式：分号不会被当成 shell 分隔符。
  const literal = await tools.runCommand(ws, { cmd: '/bin/echo', args: ['a; rm -rf x'] }, { home })
  assert.equal(literal.stdout.trim(), 'a; rm -rf x')
  const slow = await tools.runCommand(ws, { cmd: '/bin/sleep', args: ['5'] }, { home, timeout: 300 })
  assert.equal(slow.timedOut, true)
})
