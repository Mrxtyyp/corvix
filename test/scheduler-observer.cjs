// 仅由测试调度器预加载。旁听真实 ChildProcess，不接管 spawn、IPC 或退出。
if (require.main === module) return
const fs = require('node:fs')
const { subscribe } = require('node:diagnostics_channel')
const { createHook } = require('node:async_hooks')

function record(row) {
  fs.appendFileSync('observer.ndjson', JSON.stringify({ scheduler: process.pid, ...row }) + '\n')
}

subscribe('child_process', ({ process: child }) => {
  for (const event of ['exit', 'close']) {
    child.once(event, (code, signal) => record({ event, pid: child.pid, code, signal }))
  }
})

// getActiveResourcesInfo 不列出 unref 的轮询定时器。同时核对 Timeout 的销毁。
const timers = new Set()
createHook({
  init(id, type) {
    if (type === 'Timeout') timers.add(id)
  },
  destroy(id) {
    timers.delete(id)
  },
}).enable()
process.once('uncaughtExceptionMonitor', (error) => record({ event: 'uncaught', code: error.code }))
process.once('beforeExit', () => record({ event: 'drained', timers: timers.size }))
