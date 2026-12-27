// 单独成文件，避免之前的大批模型回放影响等正文时的回收时序。
// 在桌面运行时对照回收时序，可在仓库执行：
// ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron --expose-gc test/review-body-timeout.test.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import review from '../runtime/review.cjs'

for (const [method, stage] of [['probe', '连接'], ['probeTools', '工具调用']]) {
  test('远程检测：响应头先到、正文迟迟不来，报超时而不是格式错误 · ' + method, async (t) => {
    let requests = 0
    let collections = 0
    let forced = false
    const jobs = []
    const server = createServer((req, res) => {
      if (forced) return res.destroy()
      requests++
      req.resume()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write(' ')
      // 显式用 --expose-gc 运行时，在响应头和完整正文之间做回收压力对照。
      if (global.gc) {
        for (const delay of [30, 60, 100, 160]) jobs.push(setTimeout(() => {
          global.gc()
          collections++
        }, delay))
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      for (const timer of jobs) clearTimeout(timer)
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    })
    // 只给回环替身兜底清理。若 200 毫秒的请求超时失效，测试仍必须失败。
    jobs.push(setTimeout(() => {
      forced = true
      server.closeAllConnections()
    }, 3000))
    const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`
    const result = await review[method]({ url, model: 'm', key: 'local-example-only', timeout: 200, env: {} })
    assert.equal(forced, false, method + ' 未在清理前报超时，Node ' + process.version + '，undici ' + process.versions.undici)
    if (global.gc) assert.ok(collections > 0, '超时前未触发回收')
    assert.equal(requests, 1, '检测只发出一条请求')
    assert.deepEqual([result.ok, result.stage], [false, stage])
    assert.match(result.message, /可能已经送达并计费/)
  })
}
