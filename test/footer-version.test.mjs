import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'

const root = path.resolve(import.meta.dirname, '..')

test('工作台构建保留根清单的完整版本，不嵌入启动命令和宿主版本', async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')))
  const { output } = await build({ root, envFile: false, logLevel: 'silent', build: { write: false } })
  const js = output.filter((item) => item.type === 'chunk').map((item) => item.code).join('\n')
  assert.ok(js.includes(JSON.stringify(pkg.version)))
  assert.ok(!js.includes(pkg.scripts.start))
  assert.ok(!js.includes(JSON.stringify(pkg.devDependencies.electron)))
})

test('构建配置只注入 version，保留预发布和构建标识', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'corvix-version-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const config = path.join(dir, 'vite.config.mjs')
  const version = '2.3.4-beta.6+build.7'
  fs.copyFileSync(path.join(root, 'vite.config.mjs'), config)
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version, private: true }))
  const { default: { define } } = await import(pathToFileURL(config).href)
  assert.deepEqual(define, { __CORVIX_VERSION__: JSON.stringify(version) })
})
