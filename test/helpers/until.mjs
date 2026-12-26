import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

// 只看测试进程里经过的时间。系统校时、模拟业务日期都不该改变轮询上限。
export async function until(check, ms = 15000, interval = 20) {
  const end = performance.now() + ms
  while (!check()) {
    assert.ok(performance.now() < end, '超时 ' + check)
    await sleep(interval)
  }
}
