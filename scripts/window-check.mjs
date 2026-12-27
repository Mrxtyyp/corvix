// npm run build 后执行 node --test scripts/window-check.mjs。
// 从外部等真实窗口进程结束，才能检查 Electron 退出时有无迟写的临时文件。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import electron from 'electron'

const root = path.resolve(import.meta.dirname, '..')
const files = fs.readdirSync(path.join(root, 'test')).filter(name => name.endsWith('.electron.cjs')).sort()
assert.ok(files.length && fs.existsSync(path.join(root, 'dist/index.html')), '请在桌面仓库先执行 npm run build')
for (const file of files) {
  test(file + ' 退出后释放临时目录', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-window-'))
    try {
      const env = { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir }
      delete env.ELECTRON_RUN_AS_NODE
      const run = spawnSync(electron, [path.join('test', file)], {
        cwd: root, env, encoding: 'utf8', timeout: 180000, maxBuffer: 2 * 1024 * 1024,
      })
      if (run.error) throw run.error
      assert.equal(run.status, 0, run.stderr || run.signal || '窗口进程没有正常退出')
      const left = fs.readdirSync(dir).filter(name => name.startsWith('cx-'))
      assert.deepEqual(left, [], '窗口或调度器留下临时目录')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    }
  })
}
