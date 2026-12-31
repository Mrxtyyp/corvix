// 进程之间逐行传 JSON：只在 \n 处断行，文字里原样出现的 U+2028、U+2029 不能把一条消息切成两段。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const { createLines } = require('../runtime/lines.cjs')
const NOTE = '甲\u2028乙\u2029丙'

async function read(chunks) {
  const input = new PassThrough()
  const lines = createLines(input)
  const got = []
  lines.on('line', (x) => got.push(x))
  const closed = new Promise((done) => lines.on('close', done))
  for (const c of chunks) input.write(c)
  input.end()
  await closed
  return got
}

test('只在 \\n 处断行：U+2028、U+2029 留在原文里，行尾 \\r 去掉，空行保留，最后一行没有换行也会交出', async () => {
  const json = JSON.stringify({ text: NOTE })
  assert.ok(json.includes('\u2028'), 'JSON 不转义这两个字符')
  assert.deepEqual(await read([json + '\n', 'a\r\n\nb']), [json, 'a', '', 'b'])
})

test('多字节字符和换行被拆进不同的数据块时，内容不变', async () => {
  const bytes = Buffer.from(JSON.stringify({ text: NOTE }) + '\n第二行\n')
  assert.deepEqual(await read([...bytes].map((b) => Buffer.from([b]))), [JSON.stringify({ text: NOTE }), '第二行'])
})

test('逐行等待：先到的行不丢，等待中的读取会收到后来的行，输入结束后返回 done', async () => {
  const input = new PassThrough()
  const it = createLines(input)[Symbol.asyncIterator]()
  input.write('一\n二\n')
  assert.equal((await it.next()).value, '一')
  assert.equal((await it.next()).value, '二')
  const later = it.next()
  input.end('三\n')
  assert.deepEqual(await later, { value: '三', done: false })
  assert.equal((await it.next()).done, true)
  assert.equal((await it.next()).done, true)
})

test('几十 MB 的单行不会越读越慢', async () => {
  const chunk = Buffer.alloc(64 * 1024, 'x')
  const started = Date.now()
  const got = await read([...Array(512).fill(chunk), '\n'])
  assert.equal(got[0].length, 512 * chunk.length)
  assert.ok(Date.now() - started < 5000)
})

// 桌面端实际用的是 Electron 自带的 Node，和跑测试的版本不同，这个问题只在它上面出现，所以要在它上面再跑一次。
const electron = (() => {
  try {
    const bin = require('electron')
    return typeof bin === 'string' && fs.existsSync(bin) ? bin : ''
  } catch {
    return ''
  }
})()
test('Electron 自带的 Node 上同样不断行', { skip: !electron && '没有安装 Electron' }, () => {
  const script = `
    const { createLines } = require(${JSON.stringify(path.join(here, '..', 'runtime', 'lines.cjs'))})
    const got = []
    createLines(process.stdin).on('line', (x) => got.push(JSON.parse(x).text)).on('close', () => process.stdout.write(JSON.stringify({ node: process.versions.node, got })))`
  const r = spawnSync(electron, ['-e', script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, input: JSON.stringify({ text: NOTE }) + '\n', encoding: 'utf8', timeout: 30000,
  })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout).got, [NOTE])
})

test('运行时不再使用 node:readline 读进程间的消息', () => {
  const dir = path.join(here, '..', 'runtime')
  const used = fs.readdirSync(dir).filter((f) => f.endsWith('.cjs') && /require\(['"](node:)?readline/.test(fs.readFileSync(path.join(dir, f), 'utf8')))
  assert.deepEqual(used, [])
})
