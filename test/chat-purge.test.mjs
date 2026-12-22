// 事后保存密钥的清理：不破坏任务结构和占用；没清理完的会重试，直到清完；启动时才认识的密钥也清日志。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { call, idle, items, openChat, say } from './helpers/chat.mjs'
import { until } from './helpers/harness.mjs'

const redact = createRequire(import.meta.url)('../runtime/redact.cjs')

// 数据目录里我们自己写的文件里，还能读出这段文字的有哪些。
function leaks(root, text) {
  const hits = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!['worktrees', 'home', 'samples'].includes(e.name)) walk(file)
        continue
      }
      // 清理时会先写临时文件再改名：枚举之后刚好被换掉的，跳过这个名字，正式文件仍会扫到。
      let bytes
      try {
        bytes = fs.readFileSync(file)
      } catch (err) {
        if (err.code === 'ENOENT' && e.name.endsWith('.tmp')) continue
        throw err
      }
      if (bytes.includes(text)) hits.push(path.relative(root, file))
    }
  }
  walk(root)
  return hits
}
const read = (h, sql) => {
  const db = new DatabaseSync(path.join(h.root, 'state.db'), { readOnly: true })
  try {
    return db.prepare(sql).all()
  } finally {
    db.close()
  }
}

// blocked：这个词是协议里的固定用词，请求里总会有，只能停止发送并说明原因。
for (const [word, blocked] of [['generation'], ['workspace'], ['tool_calls', true], ['assistant', true]])
  test('R 复核反例：密钥和内部字段或取值同名（' + word + '），任务结构、占用和历史都不坏', async (t) => {
    let release
    const gate = new Promise((r) => (release = r))
    const { w, h, seen, save } = await openChat(t, async (b, n) => {
      if (n === 1) {
        await gate
        return call('list_dir', { path: '.' })
      }
      return { content: '提到 ' + word + ' 了' }
    })
    await w.command('chat-send', { text: '说说 ' + word })
    await until(() => seen.length === 1)
    const op = w.task().op
    const repo = w.task().repo
    // 路径里也有同样文字时，会提示没有改写；这里只有 workspace 这个词可能碰上。
    await save('后加的', 'm2', word).catch((e) => assert.match(e.message, /没有改写/))
    const body = JSON.parse(read(h, 'SELECT body FROM tasks')[0].body)
    assert.equal(body.op.generation, op.generation)
    assert.deepEqual(body.repo, repo)
    assert.equal(read(h, 'SELECT owner FROM leases')[0].owner, op.id)
    release()
    await idle(w)
    assert.equal(w.task().operations.length, 1, '只归档一次')
    assert.equal(w.task().operations[0].phase, blocked ? '非零退出' : '正常退出')
    if (blocked) assert.match(items(w, 'note').map((x) => x.text).join('|'), /待发请求里出现了已知密钥，已停止，没有发送/)
    assert.equal(read(h, 'SELECT owner FROM leases')[0].owner, null, '占用已释放')
    assert.equal(items(w, 'user')[0].text, '说说 ***', '正文里的照样遮住')
    if (blocked) return
    await say(w, '继续')
    assert.deepEqual(seen.at(-1).messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'user'])
    await w.close()
    const w2 = h.launch()
    await w2.ready()
    await say(w2, '重启后继续')
    assert.equal(w2.task().operations.at(-1).phase, '正常退出')
  })

test('只清理正文字段；编号、路径里的同样文字不改，但会数出来', () => {
  const key = 'secret-value-123'
  const task = {
    id: key,
    title: '标题 ' + key,
    repo: { workspace: '/x/' + key, dir: '1-2' },
    conditions: [{ id: 'C1', text: key }],
    op: { id: 'o', generation: 3, queued: [{ id: 'q', text: key }], pending: { id: 'p', kind: 'patch', files: [{ path: key + '.txt', diff: '+' + key }] } },
    versions: [{ hash: 'h', diff: [{ layer: '未暂存', file: 'a', text: '+' + key }] }],
  }
  const out = redact.scrubFields(task, redact.cleaner([key]), redact.taskText)
  assert.deepEqual(redact.skeleton(out, redact.taskText), redact.skeleton(task, redact.taskText))
  assert.deepEqual([out.title, out.conditions[0].text, out.op.queued[0].text, out.op.pending.files[0].diff, out.versions[0].diff[0].text], ['标题 ***', '***', '***', '+***', '+***'])
  assert.deepEqual([out.id, out.repo.workspace, out.op.pending.files[0].path], [key, '/x/' + key, key + '.txt'])
  assert.deepEqual(redact.residue(out, [key], redact.taskText), { text: 0, fixed: 3 })
})

test('R 复核反例：任务库没清成功，会提示；故障解除后重存同一个密钥就能清掉', async (t) => {
  const plain = 'sk-later-' + randomUUID()
  const { w, h, save } = await openChat(t, () => ({ content: '看到 ' + plain }))
  await say(w, '配置是 ' + plain)
  const run = (sql) => {
    const db = new DatabaseSync(path.join(h.root, 'state.db'))
    db.exec(sql)
    db.close()
  }
  run("CREATE TRIGGER block BEFORE UPDATE ON chat BEGIN SELECT RAISE(ABORT, 'blocked'); END")
  await w.command('settings', { action: 'save-profile', profile: { name: '乙', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key: plain }, /1 处旧记录还没能清理/)
  assert.ok(leaks(h.root, plain).length)
  run('DROP TRIGGER block')
  await save('再存一次', 'm3', plain)
  assert.deepEqual(leaks(h.root, plain), [])
  assert.equal(items(w, 'user')[0].text, '配置是 ***')
})

test('R 复核反例：日志目录不可写，会提示；恢复后不用再保存，也会自动重试；重启同样会接着清', async (t) => {
  const plain = 'sk-later-' + randomUUID()
  const { w, h } = await openChat(t, () => ({ content: '看到 ' + plain }))
  await say(w, '配置是 ' + plain)
  const dir = path.join(h.root, 'runs', fs.readdirSync(path.join(h.root, 'runs'))[0])
  fs.chmodSync(dir, 0o500)
  const failed = /1 处旧记录还没能清理/
  await w.command('settings', { action: 'save-profile', profile: { name: '乙', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key: plain }, failed)
  // 没清完之前，再做别的设置也继续提示。
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: null }, failed)
  assert.deepEqual(leaks(h.root, plain), [path.relative(h.root, path.join(dir, 'agent.jsonl'))])
  await w.close()
  fs.chmodSync(dir, 0o700)
  const w2 = h.launch()
  await w2.ready()
  await until(() => !leaks(h.root, plain).length)
  await w2.command('settings', { action: 'set-role', role: 'reviewer', value: null })
  for (const l of fs.readFileSync(path.join(dir, 'agent.jsonl'), 'utf8').split('\n').filter(Boolean)) JSON.parse(l)
})

test('R 复核反例：启动时才从环境变量认识的密钥，也清理任务库和执行日志', async (t) => {
  const plain = 'sk-env-' + randomUUID()
  const env = {}
  const { w, h } = await openChat(t, () => ({ content: '看到 ' + plain }), { env })
  await say(w, '配置是 ' + plain)
  assert.ok(leaks(h.root, plain).length >= 2)
  await w.close()
  Object.assign(env, { CORVIX_REVIEW_BASE_URL: 'http://127.0.0.1:9/v1', CORVIX_REVIEW_MODEL: 'm', CORVIX_REVIEW_API_KEY: plain })
  const w2 = h.launch()
  await w2.ready()
  await until(() => !leaks(h.root, plain).length)
  await w2.command('refresh')
  assert.ok(!JSON.stringify(w2.data).includes(plain))
  assert.equal(items(w2, 'user')[0].text, '配置是 ***')
})

test('清理完成后记下钥匙串条目名，不记密钥；再启动不重复清理', async (t) => {
  const { h, save } = await openChat(t, () => ({ content: '好' }))
  const plain = 'sk-later-' + randomUUID()
  await save('乙', 'm2', plain)
  const refs = read(h, 'SELECT ref FROM purged').map((r) => r.ref)
  assert.equal(refs.length, 2)
  assert.ok(refs.every((r) => /^p-[0-9a-f]{8}-k-[0-9a-f]{8}$/.test(r)))
  assert.deepEqual(leaks(h.root, plain), [])
})

test('R 复核反例：正文是 JSON 时键名也算正文；带签名的思考记录整段移除；清完能接着聊，重启后也没有', async (t) => {
  const word = 'abcdefghijklmnopqrst'
  const plain = 'sk-later-' + randomUUID()
  const { w, h, seen } = await openChat(t, (b, n) => {
    const more = n === 1 ? { reasoning: '想到 ' + plain, reasoning_details: [{ type: 'reasoning.text', text: '想', signature: 'sig' }, { type: 'reasoning.encrypted', data: 'x' + plain }] } : {}
    return { content: JSON.stringify({ [word]: 1, 说明: { [word]: '值' } }), ...more }
  })
  const put = (name, key, reason) => w.command('settings', { action: 'save-profile', profile: { name, baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key }, reason)
  await say(w, JSON.stringify({ [word]: '用户写的', 其他: plain }))
  await put('乙', word)
  await put('丙', plain, /已整段移除/)
  for (const x of [word, plain]) {
    assert.deepEqual(leaks(h.root, x), [], x)
    assert.ok(!JSON.stringify(w.data).includes(x), x)
  }
  assert.match(items(w, 'user')[0].text, /^\{"\*\*\*":"用户写的"/)
  await say(w, '继续')
  assert.equal(seen.length, 2, '没有被出站检查拦住')
  assert.equal(seen[1].messages[2].reasoning, '想到 ***')
  assert.ok(!('reasoning_details' in seen[1].messages[2]))
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  await say(w2, '再继续')
  assert.equal(seen.length, 3)
  for (const x of [word, plain]) assert.deepEqual(leaks(h.root, x), [], x)
})

test('没有命中的思考记录和 JSON 正文原样保留，不改格式', () => {
  const row = { role: 'assistant', content: '{ "a" : 1 }', reasoning_details: [{ type: 'reasoning.text', text: 't', signature: 's' }], tool_calls: [{ id: 'c', type: 'function', function: { name: 'f', arguments: '{ "path" : "." }' } }] }
  assert.deepEqual(redact.scrubFields(row, redact.cleaner(['sk-not-here-123456']), redact.rowText), row)
})

// 收集调度器发出的每一帧。
const watch = (w) => {
  const frames = []
  w.child.on('message', (m) => frames.push(JSON.stringify(m)))
  return frames
}
test('R 复核反例：启动时才认识的密钥，从第一帧起就看不到', async (t) => {
  const plain = 'sk-env-' + randomUUID()
  const env = {}
  const { w, h } = await openChat(t, () => ({ content: '看到 ' + plain }), { env })
  await say(w, '配置是 ' + plain)
  await w.command('chat-conditions', { goal: '用 ' + plain, conditions: ['包含 ' + plain] })
  await w.close()
  Object.assign(env, { CORVIX_REVIEW_BASE_URL: 'http://127.0.0.1:9/v1', CORVIX_REVIEW_MODEL: 'm', CORVIX_REVIEW_API_KEY: plain })
  const w2 = h.launch()
  const frames = watch(w2)
  await w2.ready()
  await until(() => !leaks(h.root, plain).length)
  await w2.command('refresh')
  assert.ok(frames.length >= 2)
  assert.ok(frames.every((f) => !f.includes(plain)))
  assert.equal(w2.task().conditions[0].text, '包含 ***')
})

test('R 复核反例：任务库暂时写不进去时，界面从保存那一刻起也看不到', async (t) => {
  const plain = 'sk-later-' + randomUUID()
  const { w, h } = await openChat(t, () => ({ content: '好' }))
  await w.command('chat-conditions', { goal: '用 ' + plain, conditions: ['包含 ' + plain] })
  const run = (sql) => {
    const db = new DatabaseSync(path.join(h.root, 'state.db'))
    db.exec(sql)
    db.close()
  }
  run("CREATE TRIGGER block BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT, 'blocked'); END")
  const frames = watch(w)
  await w.command('settings', { action: 'save-profile', profile: { name: '乙', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key: plain }, /还没能清理/)
  run('DROP TRIGGER block')
  await w.command('settings', { action: 'set-role', role: 'reviewer', value: null })
  assert.ok(frames.length >= 2)
  assert.ok(frames.every((f) => !f.includes(plain)))
  assert.deepEqual(leaks(h.root, plain), [])
})

for (const how of ['换成新密钥', '解除绑定', '删除服务'])
  test('R 复核反例：没清理完就' + how + '，旧密钥留到清理完才删；重启后也能接着清', async (t) => {
    const k1 = 'sk-one-' + randomUUID()
    const { w, h } = await openChat(t, () => ({ content: '看到 ' + k1 }))
    await say(w, '配置是 ' + k1)
    const dir = path.join(h.root, 'runs', fs.readdirSync(path.join(h.root, 'runs'))[0])
    const vault = () => fs.readFileSync(path.join(h.dir, 'secrets.json'), 'utf8')
    fs.chmodSync(dir, 0o500)
    const failed = /还没能清理/
    const base = { name: '乙', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }
    await w.command('settings', { action: 'save-profile', profile: base, key: k1 }, failed)
    const id = w.data.settings.profiles.find((p) => p.name === '乙').id
    if (how === '换成新密钥') await w.command('settings', { action: 'save-profile', profile: { ...base, id }, key: 'sk-two-' + randomUUID() }, failed)
    else await w.command('settings', { action: how === '解除绑定' ? 'unbind-key' : 'remove-profile', profile: id }, failed)
    assert.ok(vault().includes(k1), '清理完之前还要靠它')
    await w.command('settings', { action: 'purge-keys' }, /要等旧记录清理完才能删除/)
    await w.close()
    fs.chmodSync(dir, 0o700)
    const w2 = h.launch()
    await w2.ready()
    await until(() => !leaks(h.root, k1).length)
    await until(() => !vault().includes(k1))
    await w2.command('settings', { action: 'set-role', role: 'reviewer', value: null })
    assert.equal(w2.data.settings.pendingDelete, 0)
  })

for (const kind of ['patch', 'command'])
  test('R 复核反例：等待批准时保存了' + (kind === 'patch' ? '补丁' : '命令') + '里的密钥，清理成功、失败、重试后都只能拒绝', async (t) => {
    const plain = 'sk-later-' + randomUUID()
    const first = kind === 'patch' ? call('propose_patch', { summary: 'x', files: [{ path: 'x.txt', action: 'create', content: plain + '\n' }] }) : call('run_command', { cmd: '/usr/bin/touch', args: [plain], purpose: 'x' })
    const { w, h } = await openChat(t, (b, n) => (n === 1 ? first : { content: '好' }))
    const run = (sql) => {
      const db = new DatabaseSync(path.join(h.root, 'state.db'))
      db.exec(sql)
      db.close()
    }
    await w.command('chat-access', { access: 'write' })
    await w.command('chat-send', { text: '动手' })
    await until(() => w.task().op?.pending?.kind === kind)
    const id = w.task().op.pending.id
    const frames = watch(w)
    run("CREATE TRIGGER block BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT, 'blocked'); END")
    const save = () => w.command('settings', { action: 'save-profile', profile: { name: '乙', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key: plain }, /还没能清理/)
    await save()
    const refuse = async () => {
      assert.equal(w.task().op.masked, id, '界面同步禁用批准')
      await w.command('agent-decide', { pending: id, decision: 'approve' }, /只能拒绝/)
    }
    // 清理失败时
    assert.ok(leaks(h.root, plain).includes('state.db') || leaks(h.root, plain).includes('state.db-wal'))
    await refuse()
    run('DROP TRIGGER block')
    // 故障已解除、还没重试
    await refuse()
    // 重试成功后
    await w.command('settings', { action: 'set-role', role: 'reviewer', value: null })
    await refuse()
    assert.ok(frames.every((f) => !f.includes(plain) || !f.includes('"pending":{') || f.includes('"masked":"' + id)))
    await w.command('agent-decide', { pending: id, decision: 'reject' })
    await idle(w)
    const wt = w.task().repo.workspace
    assert.deepEqual(fs.readdirSync(wt).filter((f) => f === 'x.txt' || f === plain), [])
    assert.equal(w.task().operations.at(-1).phase, '正常退出')
    assert.deepEqual(leaks(h.root, plain), [])
  })

test('执行进程自己也会在写入前核对：批准已经发出，但刚学到补丁里的密钥，就不写', async (t) => {
  const plain = 'sk-later-' + randomUUID()
  const { spawn } = await import('node:child_process')
  const http = await import('node:http')
  const ws = fs.realpathSync(fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'cx-w-')))
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }))
  let n = 0
  const server = http.createServer((q, r) => {
    q.resume().on('end', () => {
      const message = ++n === 1 ? { role: 'assistant', ...call('propose_patch', { summary: 'x', files: [{ path: 'x.txt', action: 'create', content: plain }] }) } : { role: 'assistant', content: '好' }
      r.end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => server.close())
  const child = spawn(process.execPath, [path.join(import.meta.dirname, '../runtime/agent-runner.cjs'), randomUUID(), 'worker'], { cwd: ws, stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = []
  let rest = ''
  child.stdout.on('data', (c) => {
    const parts = (rest + c).split('\n')
    rest = parts.pop()
    for (const l of parts) lines.push(JSON.parse(l))
  })
  child.stdin.write(JSON.stringify({ workspace: ws, url: `http://127.0.0.1:${server.address().port}/`, model: 'm', key: 'sk-k-12345678', runDir: path.join(ws, '.run'), home: path.join(ws, '.home'), userPath: '/usr/bin:/bin', chat: { access: 'write', history: [{ id: 'u', message: { role: 'user', content: '写' } }] } }) + '\n')
  await until(() => lines.some((l) => l.pending))
  child.stdin.write(JSON.stringify({ secrets: [plain] }) + '\n' + JSON.stringify({ decision: { id: lines.find((l) => l.pending).pending.id, approved: true } }) + '\n')
  await until(() => lines.some((l) => l.done))
  assert.ok(!fs.existsSync(path.join(ws, 'x.txt')))
  assert.ok(lines.some((l) => /刚保存的密钥，没有执行/.test(l.event?.text ?? '')))
})

// 展示和执行必须一致：界面会遮住的，一律不能执行；没遮住的，批准后照原样执行一次。
const PIECES = { 完整: (k) => k, 前半截: (k) => k.slice(0, 18), 后半截: (k) => k.slice(-18), 无关: () => 'plain-text-0001' }
for (const [name, piece] of Object.entries(PIECES))
  for (const kind of ['patch', 'command'])
    test('R 复核反例：审批展示与执行一致（' + name + ' · ' + (kind === 'patch' ? '补丁' : '命令') + '）', async (t) => {
      const key = 'sk-piece-' + randomUUID()
      const word = piece(key)
      const offer = kind === 'patch' ? call('propose_patch', { summary: '写', files: [{ path: 'x.txt', action: 'create', content: word }] }) : call('run_command', { cmd: '/usr/bin/touch', args: [word], purpose: '写' })
      const { w, h, seen, save } = await openChat(t, (b) => (b.messages.at(-1).role === 'user' ? { ...offer, tool_calls: [{ ...offer.tool_calls[0], id: 'c-' + randomUUID() }] } : { content: '好' }))
      await w.command('chat-access', { access: 'write' })
      const wt = w.task().repo.workspace
      const made = () => fs.readdirSync(wt).filter((f) => f === 'x.txt' || f === word)
      const pending = () => w.task().op?.pending
      const shown = () => (kind === 'patch' ? pending().files[0].diff : pending().args[0])
      const run = (sql) => {
        const db = new DatabaseSync(path.join(h.root, 'state.db'))
        db.exec(sql)
        db.close()
      }
      // 等待批准期间才保存密钥，而且清理失败。
      await w.command('chat-send', { text: '动手' })
      await until(pending)
      assert.ok(shown().includes(word))
      run("CREATE TRIGGER block BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT, 'blocked'); END")
      const saved = { action: 'save-profile', profile: { name: '乙', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, key }
      if (name === '无关') await w.command('settings', saved)
      else await w.command('settings', saved, /还没能清理/)
      run('DROP TRIGGER block')
      const decide = (decision, expected) => w.command('agent-decide', { pending: pending().id, decision }, expected)
      // 看得到原文：能批准，并且照原样执行。看不到：批准会被拒绝，什么都不发生。
      const settle = async () => {
        const visible = shown().includes(word)
        assert.equal(!!w.task().op.masked, !visible)
        if (visible) await decide('approve')
        else {
          await decide('approve', /只能拒绝/)
          await decide('reject')
        }
        await idle(w)
        assert.equal(w.task().operations.at(-1).phase, '正常退出')
        assert.equal(made().length, visible ? 1 : 0)
        if (visible && kind === 'patch') assert.equal(fs.readFileSync(path.join(wt, 'x.txt'), 'utf8'), word)
        for (const f of made()) fs.rmSync(path.join(wt, f))
        return visible
      }
      const visible = await settle()
      if (name === '完整') assert.equal(visible, false)
      if (name === '无关') assert.equal(visible, true)
      // 密钥早就保存过：要么同样看得到原文，要么根本不会提到用户面前。
      await save('丙', 'm3')
      const n = seen.length
      await w.command('chat-send', { text: '再试一次' })
      await until(() => !w.task().op || pending())
      if (pending()) return void assert.equal(await settle(), true)
      assert.equal(visible, false)
      assert.equal(seen.length, n + 2)
      assert.match(seen.at(-1).messages.at(-1).content, /已知密钥，已拒绝/)
      assert.deepEqual(made(), [])
    })
