// A7：内置智能体的本地工具。范围、补丁、命令。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { tempDir } from './helpers/harness.mjs'

const require = createRequire(import.meta.url)
const tools = require('../runtime/agent-tools.cjs')
const { exposes, scrubber } = require('../runtime/redact.cjs')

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

test('R 复核反例：.env 各种前缀、大小写变体、树内别名都被排除；列目录和搜索也不出现', (t) => {
  const { ws } = workspace(t)
  for (const name of ['.envrc', '.env-example', '.ENV.prod']) fs.writeFileSync(path.join(ws, name), 'SECRET=' + name)
  fs.symlinkSync(path.join(ws, '.env'), path.join(ws, 'alias.txt'))
  fs.symlinkSync(path.join(ws, 'node_modules'), path.join(ws, 'deps'))
  fs.writeFileSync(path.join(ws, 'node_modules', 'x.js'), 'SECRET=dep')
  for (const p of ['.envrc', '.env-example', '.ENV.prod', '.GIT/config', 'NODE_MODULES/x.js', 'alias.txt', 'deps/x.js'])
    assert.ok(tools.readFile(ws, p).error, p + ' 应被拒绝')
  assert.match(tools.readFile(ws, 'alias.txt').error, /凭据类文件/)
  assert.match(tools.readFile(ws, 'deps/x.js').error, /排除的目录/)
  const names = tools.listDir(ws, '.').entries.map((e) => e.name)
  for (const n of ['.envrc', '.env-example', '.ENV.prod']) assert.ok(!names.includes(n), n)
  assert.equal(tools.search(ws, 'SECRET').hits.length, 0)
  assert.match(tools.planPatch(ws, [{ path: 'deps/new.js', action: 'create', content: 'x' }]).error, /排除的目录/)
  assert.match(tools.planPatch(ws, [{ path: '.Envrc', action: 'modify', content: 'x' }]).error, /凭据类文件/)
})

test('R 复审反例：临时文件重名时换名写入，已有的同名文件逐字节不变；一直重名就停止，不写也不删', (t) => {
  const { ws } = workspace(t)
  const mine = path.join(ws, 'taken.tmp')
  const bytes = Buffer.from('用户自己的内容\r\n\x01')
  fs.writeFileSync(mine, bytes)
  const plan = () =>
    tools.planPatch(ws, [
      { path: 'notes.txt', action: 'create', content: 'hello\n' },
      { path: 'src/a.js', action: 'modify', content: 'export const a = 9\n' },
    ]).plan
  const blocked = tools.applyPatch(ws, plan(), { nextName: () => 'taken.tmp' })
  assert.deepEqual(blocked.results.map((r) => r.status), ['not-written', 'not-written'])
  assert.match(blocked.results[0].reason, /临时文件名/)
  assert.equal(fs.existsSync(path.join(ws, 'notes.txt')), false)
  assert.equal(Buffer.compare(fs.readFileSync(mine), bytes), 0, '已有文件仍在且不变')
  // 第一个名字被占，第二个可用：照常写入。
  const names = ['taken.tmp', 'free-1.tmp', 'free-2.tmp']
  const done = tools.applyPatch(ws, plan(), { nextName: () => names.shift() })
  assert.deepEqual(done.results.map((r) => r.status), ['written', 'written'])
  assert.equal(Buffer.compare(fs.readFileSync(mine), bytes), 0)
  assert.deepEqual(fs.readdirSync(ws).filter((n) => n.startsWith('free-')), [], '自己的临时文件已清理')
})

test('清理前临时文件被换成别人的：不删；改写保留原文件的可执行权限', (t) => {
  const { ws } = workspace(t)
  const script = path.join(ws, 'src', 'run.sh')
  fs.writeFileSync(script, 'echo 1\n')
  // 显式设置权限，不受运行测试时的 umask 影响。
  fs.chmodSync(script, 0o755)
  const ok = tools.applyPatch(ws, tools.planPatch(ws, [{ path: 'src/run.sh', action: 'modify', content: 'echo 2\n' }]).plan)
  assert.equal(ok.results[0].status, 'written')
  assert.equal(fs.statSync(script).mode & 0o777, 0o755)
  // 在硬链接这一步，把临时文件换成另一个文件，并让链接失败。
  const plan = tools.planPatch(ws, [{ path: 'n.txt', action: 'create', content: 'x\n' }]).plan
  const link = fs.linkSync
  const tmp = path.join(ws, 'swap.tmp')
  fs.linkSync = () => {
    fs.unlinkSync(tmp)
    fs.writeFileSync(tmp, '别人的文件')
    throw Object.assign(Error('x'), { code: 'EIO' })
  }
  t.after(() => (fs.linkSync = link))
  const r = tools.applyPatch(ws, plan, { nextName: () => 'swap.tmp' })
  fs.linkSync = link
  assert.equal(r.results[0].status, 'unknown')
  assert.equal(fs.readFileSync(tmp, 'utf8'), '别人的文件')
})

test('R 第二次复审反例：命令只能用剩余时长，不向上补足；已经到点就不启动', async (t) => {
  const { ws } = workspace(t)
  const mark = path.join(ws, 'mark.txt')
  const run = (deadline) => tools.runCommand(ws, { cmd: '/bin/sh', args: ['-c', 'sleep 0.6; echo x > mark.txt'] }, { home: ws, deadline })
  const cut = await run(Date.now() + 250)
  assert.equal(cut.timedOut, true)
  assert.equal(cut.groupGone, true)
  assert.match(cut.note, /总时长已到/)
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(fs.existsSync(mark), false, '被终止后不会再写')
  let started = false
  const never = await tools.runCommand(ws, { cmd: '/usr/bin/touch', args: ['mark.txt'] }, { home: ws, deadline: Date.now() - 1, onStart: () => (started = true) })
  assert.equal(never.notStarted, true)
  assert.equal(started, false)
  assert.equal(fs.existsSync(mark), false)
  const ok = await run(Date.now() + 20000)
  assert.equal(ok.timedOut, false)
  assert.equal(fs.existsSync(mark), true)
})

test('非 UTF-8 文件：可以查看并注明，不能修改；原文件逐字节不变，仍可删除', (t) => {
  const { ws } = workspace(t)
  // “中文”的 GBK 编码，后面跟一行 ASCII。
  const gbk = Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\nconst a = 1\n')])
  const file = path.join(ws, 'src', 'gbk.js')
  fs.writeFileSync(file, gbk)
  const seen = tools.readFile(ws, 'src/gbk.js')
  assert.match(seen.note, /不是 UTF-8/)
  const r = tools.planPatch(ws, [{ path: 'src/gbk.js', action: 'modify', content: seen.content.replace('1', '2') }])
  assert.match(r.error, /不是 UTF-8.*不能修改/)
  assert.equal(r.plan, undefined)
  assert.deepEqual(fs.readFileSync(file), gbk)
  assert.equal(tools.readFile(ws, 'src/a.js').note, undefined)
  const gone = tools.planPatch(ws, [{ path: 'src/gbk.js', action: 'delete' }])
  assert.equal(gone.error, undefined)
  // 正常的 UTF-8 中文文件照常能改。
  fs.writeFileSync(path.join(ws, 'src', 'zh.js'), '// 中文\n')
  assert.equal(tools.planPatch(ws, [{ path: 'src/zh.js', action: 'modify', content: '// 中文二\n' }]).error, undefined)
})

test('命令留下脱离进程组的后台进程时，命令照常结束并说明，不等后台进程退出', { skip: process.platform === 'win32' && '进程组只在 macOS 和 Linux 上有' }, async (t) => {
  const { ws } = workspace(t)
  const pidFile = path.join(ws, 'pid')
  const code = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'inherit' })
    require('fs').writeFileSync('pid', String(c.pid)); c.unref(); console.log('主命令输出')`
  t.after(() => { try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL') } catch {} })
  const started = Date.now()
  const r = await tools.runCommand(ws, { cmd: process.execPath, args: ['-e', code] }, { path: process.env.PATH, home: ws, timeout: 15000 })
  assert.ok(Date.now() - started < 8000, '不等后台进程')
  assert.equal(r.code, 0)
  assert.equal(r.timedOut, false)
  assert.equal(r.detached, true)
  assert.match(r.note, /后台进程/)
  assert.match(r.stdout, /主命令输出/)
})

test('超时的命令即使有脱离进程组的后代，也按时结束', { skip: process.platform === 'win32' && '进程组只在 macOS 和 Linux 上有' }, async (t) => {
  const { ws } = workspace(t)
  const pidFile = path.join(ws, 'pid')
  const code = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'inherit' })
    require('fs').writeFileSync('pid', String(c.pid)); setInterval(() => {}, 1000)`
  t.after(() => { try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL') } catch {} })
  const started = Date.now()
  const r = await tools.runCommand(ws, { cmd: process.execPath, args: ['-e', code] }, { path: process.env.PATH, home: ws, timeout: 1000 })
  assert.ok(Date.now() - started < 9000)
  assert.equal(r.timedOut, true)
  assert.equal(r.detached, true)
  assert.equal(r.groupGone, true)
})

test('截断要说清楚：读文件只报实际给出的行，并能按提示接着读完', (t) => {
  const { ws } = workspace(t)
  const line = (i) => `const value_${i} = compute(${i}, "第 ${i} 行")`
  const all = Array.from({ length: 4000 }, (_, i) => line(i + 1))
  fs.writeFileSync(path.join(ws, 'src/long.js'), all.join('\n'))
  const got = []
  let from = 1
  for (let n = 0; n < 10 && from <= 4000; n++) {
    const sent = JSON.parse(tools.pack(tools.readFile(ws, 'src/long.js', from)))
    got.push(...sent.content.split('\n'))
    assert.equal(sent.content.split('\n').at(-1), line(sent.to), '声称读到的那一行确实在内容里')
    if (sent.to < 4000) assert.match(sent.note, new RegExp('start_line=' + (sent.to + 1)))
    else assert.equal(sent.truncated, undefined)
    from = sent.to + 1
  }
  assert.deepEqual(got, all)
  // 界面看文件不受这个上限影响。
  assert.equal(tools.readFile(ws, 'src/long.js', undefined, undefined, Infinity).to, 4000)
  // 一行就超过上限：只给这一行，写明中间省略，后面的行还能读到。落在裁口附近的密钥也不露出。
  const secret = 'sk-' + 'z'.repeat(40)
  fs.writeFileSync(path.join(ws, 'src/min.js'), ('x'.repeat(50) + secret).repeat(1500) + '\n尾行')
  const text = tools.pack(tools.readFile(ws, 'src/min.js'), (s) => s.replaceAll(secret, '***'))
  const min = JSON.parse(text)
  assert.equal(min.to, 1)
  assert.match(min.content, /中间省略约 \d+ 个字符/)
  assert.equal(min.truncated, true)
  assert.match(min.note, /start_line=2 继续读.*第 1 行太长，只给出开头和结尾.*读下一行也补不上/)
  assert.ok(!text.includes('zzz'))
  assert.equal(tools.readFile(ws, 'src/min.js', 2).content, '尾行')
})

test('截断要说清楚：目录和搜索写明没列全、没搜全；指定文件时只搜这个文件', (t) => {
  const { ws } = workspace(t)
  fs.mkdirSync(path.join(ws, 'many'))
  for (let i = 0; i < 503; i++) fs.writeFileSync(path.join(ws, 'many', 'f' + i), 'needle\n')
  const list = tools.listDir(ws, 'many')
  assert.deepEqual([list.entries.length, list.more], [500, 3])
  assert.match(list.note, /还有 3 项没有列出/)
  assert.equal(tools.listDir(ws, 'src').more, undefined)
  const found = tools.search(ws, 'needle')
  assert.deepEqual([found.hits.length, found.truncated], [200, true])
  const one = tools.search(ws, 'needle', 'many/f7')
  assert.deepEqual([one.hits.map((h) => h.path), one.truncated, one.note], [['many/f7'], false, undefined])
  fs.writeFileSync(path.join(ws, 'src/huge.js'), 'needle\n'.repeat(60000))
  assert.match(tools.search(ws, 'needle', 'src').note, /有 1 个文件超过 256 KB，没有搜/)
  const scan = tools.LIMITS.scan
  tools.LIMITS.scan = 10
  try {
    const part = tools.search(ws, '不存在的词', 'many')
    assert.deepEqual([part.hits.length, part.truncated], [0, true])
    assert.match(part.note, /没搜到不等于没有/)
  } finally {
    tools.LIMITS.scan = scan
  }
})

test('命令输出太长时保留开头和结尾；中文不乱码，裁口上的密钥不露半截，结果始终是完整的 JSON', async (t) => {
  const { ws } = workspace(t)
  const secret = 'sk-' + 'q'.repeat(60)
  const redact = (s) => s.replaceAll(secret, '***')
  const run = (code) => tools.runCommand(ws, { cmd: process.execPath, args: ['-e', code] }, { path: process.env.PATH, home: ws, redact })
  const r = await run(`for (let i = 0; i < 6000; i++) console.log('测试通过 ' + i); console.log('FAIL 最后的失败信息'); process.exitCode = 1`)
  assert.equal(r.code, 1)
  assert.match(r.stdout, /^测试通过 0\n/)
  assert.match(r.stdout, /中间省略约 \d+ 个字符/)
  assert.match(r.stdout, /FAIL 最后的失败信息\n$/)
  assert.ok(!r.stdout.includes('\ufffd'))
  assert.ok(r.stdout.length <= tools.LIMITS.output + 100)
  const masked = await run(`process.stdout.write(${JSON.stringify(secret)}.repeat(5000))`)
  assert.ok(!masked.stdout.includes('qq') && !masked.stdout.includes('sk-'))
  // 控制字符转义后会变长好几倍，也不能把 JSON 从中间切断。
  const wild = await run(`process.stdout.write('\\u0001'.repeat(100000)); process.stderr.write('\\u0001'.repeat(100000))`)
  const sent = tools.pack(wild, redact)
  assert.ok(sent.length <= tools.LIMITS.result)
  assert.equal(JSON.parse(sent).code, 0)
  assert.equal((await run('console.log("短")')).stdout, '短\n')
})

test('最后打包时裁掉的内容要标明；密钥带引号或反斜杠时，遮蔽后仍是合法 JSON', (t) => {
  const { ws } = workspace(t)
  fs.writeFileSync(path.join(ws, 'one.js'), 'a'.repeat(90000))
  const one = JSON.parse(tools.pack(tools.readFile(ws, 'one.js')))
  assert.deepEqual([one.from, one.to, one.totalLines, one.truncated], [1, 1, 1, true])
  assert.match(one.note, /第 1 行太长/)
  assert.match(JSON.parse(tools.pack({ code: 0, stdout: '\u0001'.repeat(60000), stderr: '' })).note, /输出太长/)
  // 没裁过的不加标记。
  assert.deepEqual(JSON.parse(tools.pack({ code: 0, stdout: '短', stderr: '' })), { code: 0, stdout: '短', stderr: '' })
  for (const key of ['synth"mark-0123456789', 'synth\\mark-0123456789', 'a"\\"b-0123456789', 'synth\nmark-0123456789']) {
    const redact = scrubber([key])
    for (const result of [
      { path: 'x', content: `他说 "你好" ${key} \\d+ 结束\n下一行` },
      { code: 1, stdout: `"q" ${key}`, stderr: JSON.stringify({ k: key }) },
      { query: 'q', hits: [{ path: 'x', line: 1, text: `"${key}"` }] },
      { content: ('"x" ' + key + ' ').repeat(9000) },
    ]) {
      const text = tools.pack(result, redact)
      const got = JSON.parse(text)
      assert.ok(text.length <= tools.LIMITS.result)
      assert.equal(exposes(text, [key]), false, key)
      assert.ok(!JSON.stringify(got).includes(JSON.stringify(key).slice(1, -1)), key)
    }
  }
  const kept = JSON.parse(tools.pack({ content: '他说 "你好" synth"mark-0123456789 结束' }, scrubber(['synth"mark-0123456789'])))
  assert.equal(kept.content, '他说 "你好" *** 结束')
})
