// 视频费用迟迟不返回（#57）：真实调度器跨进程重启，只连本机替身。每一步同时核对记录、请求次数和界面文字。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import { build } from 'esbuild'
import { harness } from './helpers/harness.mjs'
import { studio } from './helpers/media.mjs'

const require = createRequire(import.meta.url)
const out = await build({
  stdin: { contents: `export { Panel } from './canvas-panel'\nexport { spentText } from './canvas-view'\nexport { createElement } from 'react'\nexport { renderToStaticMarkup } from 'react-dom/server'`, resolveDir: path.resolve(import.meta.dirname, '../src'), loader: 'ts' },
  bundle: true, format: 'cjs', platform: 'node', jsx: 'automatic', write: false, loader: { '.svg': 'dataurl', '.css': 'empty' },
})
const mod = { exports: {} }
vm.runInThisContext('(function(module,exports,require){' + out.outputFiles[0].text + '\n})')(mod, mod.exports, require)
const ui = mod.exports

const card = { id: 'v', kind: 'gen-video', x: 0, y: 0, w: 240, model: 'acme/film', text: '平移', params: { duration: 6, resolution: '720p' } }
const FREE = /没有扣费|没有发送|免费|\$0(?!\.)/

// poll() 返回这一刻查询任务得到的 [状态码, 内容]。
async function bench(t, poll) {
  const service = await studio(t, { hook: ({ method, at }, end) => method === 'GET' && at === '/videos/job-1' && end(...poll()) })
  const h = harness(t, { env: { CORVIX_MEDIA_EVERY: '40' } })
  let w = h.launch()
  await w.ready()
  await w.command('settings', { action: 'save-profile', profile: { name: '演示服务', baseUrl: service.base, model: 'x' }, key: 'sk-board-' + randomUUID() })
  const profile = w.data.settings.profiles[0]
  const ask = (kind, extra = {}) => new Promise((done) => {
    const id = randomUUID()
    const on = (m) => {
      if (m.canvas?.id !== id) return
      w.child.off('message', on)
      done(m.canvas)
    }
    w.child.on('message', on)
    w.child.send({ protocol: 1, type: 'canvas', id, kind, ...extra })
  })
  const { canvas } = await ask('create', { title: '费用' })
  const { doc } = await ask('open', { canvas })
  const cards = [{ ...card, profile: profile.id }]
  await ask('save', { canvas, rev: doc.rev, doc: { title: '费用', cards, edges: [] } })
  const { quote } = await ask('quote', { canvas, card: 'v' })
  await ask('grant', { canvas, card: 'v', bind: quote.bind })
  const { run } = await ask('run', { canvas, card: 'v', hash: quote.hash, intent: randomUUID() })
  const now = async () => (await ask('open', { canvas })).runs[0]
  return {
    now,
    act: async (kind) => assert.equal((await ask(kind, { canvas, run: run.id })).error, undefined),
    async reach(check) {
      for (let i = 0; i < 400; i++) {
        const r = await now()
        if (check(r)) return r
        await sleep(25)
      }
      assert.fail('没有等到 ' + check + ' · ' + JSON.stringify(await now()))
    },
    async restart() {
      await w.close()
      w = h.launch()
      await w.ready()
    },
    queries: () => service.seen.filter((x) => x.at.startsWith('/videos/job-')).length,
    // 整个过程只提交过一次，查询和下载用的都是同一个编号。
    once() {
      assert.deepEqual(service.posts().map((x) => x.at), ['/videos'])
      const used = service.seen.map((x) => /^\/videos\/(job-[^/]+)/.exec(x.at)?.[1]).filter(Boolean)
      assert.deepEqual([...new Set(used)], ['job-1'])
    },
    shown(r, chosen = cards) {
      const html = ui.renderToStaticMarkup(ui.createElement(ui.Panel, { id: canvas, doc: { title: '费用', cards, edges: [], view: { x: 0, y: 0, z: 1 } }, runs: [r], chosen, profiles: [profile], blocked: false, edit() {}, flush: async () => true, remove() {}, leave() {}, configure() {}, close() {}, used() {} }))
      return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    },
  }
}
const waiting = [200, { id: 'job-1', status: 'pending' }]
const unknown = (b, r) => {
  assert.deepEqual([r.job, r.sent, r.cost ?? null], ['job-1', true, null])
  assert.equal(ui.spentText([r]), '有 1 次未知')
  assert.doesNotMatch(b.shown(r), FREE)
}

test('费用一直没返回：重启后停止、再次重启、查询失败都写未知，续取用原编号，最后回填真实金额', async (t) => {
  let reply = waiting
  const b = await bench(t, () => reply)
  await b.reach((r) => r.job && r.now === 'pending')
  await b.restart()
  // 重启后自动用原编号查询，服务仍在排队时停下。
  unknown(b, await b.reach((r) => r.status === 'working' && r.now === 'pending'))
  await b.act('stop')
  const stopped = await b.reach((r) => r.status === 'stopped')
  unknown(b, stopped)
  assert.equal(stopped.resumable, true)
  assert.match(b.shown(stopped), /费用未确认，服务可能已经扣费.*接着取不会再扣一次/)

  const count = b.queries()
  await b.restart()
  await sleep(400)
  assert.equal(b.queries(), count, '停止后再次重启也不自动查询')
  unknown(b, await b.now())

  reply = [401, { error: { message: 'x' } }]
  await b.act('resume')
  const failed = await b.reach((r) => r.status === 'failed')
  unknown(b, failed)
  assert.equal(failed.resumable, true)
  assert.match(b.shown(failed), /查询进度失败.*费用未确认/)

  // 续取途中再退出一次，重开后还是同一个任务。
  reply = waiting
  await b.act('resume')
  unknown(b, await b.reach((r) => r.now === 'pending'))
  await b.restart()
  reply = [200, { id: 'job-1', status: 'completed', usage: { cost: 0.6 } }]
  const done = await b.reach((r) => r.status === 'done')
  assert.deepEqual([done.cost, done.job, done.files.length], [0.6, 'job-1', 1])
  assert.equal(ui.spentText([done]), '已花 $0.60')
  await b.restart()
  assert.equal((await b.now()).cost, 0.6)
  b.once()
})

test('视频已经取回、服务始终没报费：仍写金额未知，不当成免费', async (t) => {
  let reply = waiting
  const b = await bench(t, () => reply)
  await b.reach((r) => r.now === 'pending')
  await b.act('stop')
  await b.reach((r) => r.status === 'stopped')
  reply = [200, { id: 'job-1', status: 'completed' }]
  await b.act('resume')
  const done = await b.reach((r) => r.status === 'done')
  unknown(b, done)
  assert.match(b.shown(done, []), /花费 有 1 次未知/)
  b.once()
})
