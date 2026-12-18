const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { inspect, audit, requireThat, resolve, identity, sha } = require('./repository.cjs')
const { base, addition, check } = require('./orders.cjs')
const { parse, argsFor, checkRoot } = require('./faults.cjs')
const [op, role, task, generationText, action, ...args] = process.argv.slice(2)
const wait = (ms) => new Promise((done) => setTimeout(done, ms))

// 旁证本身也会写盘。只有启动参数、实际工作目录和请求相符后才创建。
function enter() {
  const witness = require('./witness.cjs')({
    op,
    role,
    task,
    generation: Number(generationText),
    kind: action,
  })
  witness('process-enter')
  process.once('exit', (code) => witness('process-exit', { code }))
  return witness
}

process.stdout.on('error', () => {})
run().catch((e) => {
  console.log(JSON.stringify({ error: e.code || '样例前像或检查不匹配' }))
  process.exitCode = 2
})

async function run() {
  const { profile, fault } = parse(args)
  const cwd = fs.realpathSync.native(process.cwd())
  checkRoot(profile, cwd)
  if (role === 'descendant') {
    requireThat(fault === 'orphan')
    enter()
    // 测试用存活子进程，无文件操作入口，超时自然退出。
    setTimeout(() => process.exit(0), 45000)
    return
  }
  requireThat(role === 'worker')
  let input = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) input += chunk
  const { root, rootId, repo, generation, kind, hash, criteria, fault: requested = '' } = JSON.parse(input)
  const record = (event, extra = {}) =>
    audit(root, { event, op, generation, task: repo.id, kind, ...extra })
  requireThat(requested === fault && root === cwd && identity('.') === rootId && identity(root) === rootId)
  requireThat(action === kind && task === repo.id && generation === Number(generationText))
  // 等待输入期间，路径或档案标记也可能被替换。
  checkRoot(profile, cwd)
  const witness = enter()
  witness('input-verified', { hash })
  record('start')
  let stopping = false
  process.on('SIGTERM', () => {
    if (!stopping) {
      stopping = true
      record('signal')
      setTimeout(() => process.exit(143), fault === 'stopping' ? 14000 : 850)
    }
  })
  if (fault === 'orphan') {
    const child = spawn(
      process.execPath,
      [__filename, op, 'descendant', task, generationText, action, ...argsFor(profile, fault)],
      { stdio: 'ignore', env: process.env },
    )
    record('descendant', { child: child.pid })
    console.log(JSON.stringify({ child: child.pid }))
    child.unref()
    return
  }
  console.log(
    JSON.stringify({ message: kind === 'write' ? '核对工作树与订单代码前像' : '核对检查输入与版本' }),
  )
  await wait(fault === 'stopping' ? 60000 : kind === 'write' ? 1800 : 850)
  if (stopping) return
  checkRoot(profile, root)
  requireThat(identity(root) === rootId && inspect(root, repo, criteria).hash === hash, '已过期')
  const dir = resolve(root, repo)
  const file = dir + '/orders.cjs'
  if (kind === 'write') {
    const { O_RDWR, O_APPEND, O_NOFOLLOW } = fs.constants
    const fd = fs.openSync(file, O_RDWR | O_APPEND | O_NOFOLLOW)
    try {
      const before = fs.fstatSync(fd)
      requireThat(
        before.isFile() &&
          before.nlink === 1 &&
          before.ino === fs.lstatSync(file).ino &&
          fs.readFileSync(fd, 'utf8') === base,
      )
      const payload = Buffer.from(addition(fault))
      // 调用前、系统调用返回、同步并回读成功是三个不同事实。中间缺失时保留未知。
      const attempt = require('node:crypto').randomUUID()
      witness('write-attempt', {
        attempt,
        file: 'orders.cjs',
        before: sha(base),
        ino: before.ino,
        bytes: payload.length,
        payload: sha(payload),
      })
      const bytes = fs.writeSync(fd, payload)
      witness('write-return', { attempt, bytes })
      requireThat(bytes === payload.length)
      fs.fsyncSync(fd)
      const after = sha(fs.readFileSync(file))
      requireThat(fs.lstatSync(file).ino === before.ino && after === sha(base + addition(fault)))
      witness('write-fsync', { attempt, bytes, after })
      record('write', { bytes, after })
    } finally {
      fs.closeSync(fd)
    }
    console.log(JSON.stringify({ message: 'orders.cjs 已追加备注导出逻辑', written: true }))
    if (fault === 'db-after') await wait(22000)
  } else {
    const result = check(fs.readFileSync(file, 'utf8'), kind)
    record('check', { ...result })
    console.log(JSON.stringify({ result }))
    if (!result.passed) process.exitCode = 1
  }
}
