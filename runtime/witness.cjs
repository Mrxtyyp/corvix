// 仅在本应用的隔离档使用。此文件不参与调度决策，独立于 SQLite 和调度日志。
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
function witness(context) {
  if (!/^test-[a-zA-Z0-9-]{1,32}$/.test(path.basename(process.cwd()))) return () => {}
  const file = 'witness.ndjson'
  const flags =
    fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW | fs.constants.O_CREAT
  const fd = fs.openSync(file, flags, 0o600)
  const s = fs.fstatSync(fd)
  if (!s.isFile() || s.nlink !== 1 || !require('./platform.cjs').owned(s)) throw Error('旁证文件身份无效')
  let seq = 0
  const instance = randomUUID()
  return (event, data = {}) => {
    const line = Buffer.from(
      JSON.stringify({
        event,
        at: Date.now(),
        ticks: String(process.hrtime.bigint()),
        instance,
        seq: ++seq,
        pid: process.pid,
        ppid: process.ppid,
        ...context,
        ...data,
      }) + '\n',
    )
    if (fs.writeSync(fd, line) !== line.length) throw Error('旁证不完整')
    fs.fsyncSync(fd)
  }
}
module.exports = witness
