// 测试用 Codex app-server 替身。消息格式照 2026-12-22 用 codex-cli 0.179.0 真实录制的写，只实现 Corvix 用到的部分。
// 会话存在记录文件旁边，跨进程保留，用来验证“重启后接着聊”。行为由消息内容决定：
//   记住X / 是什么   会话记忆        写 文件 内容    改工作树（只读沙箱下被拒）
//   越界            申请沙箱外执行    慢             开始一条慢命令，等插话或中断
//   失败            这一轮失败        表单           发出 Corvix 不支持的请求
//   并发            同时申请两次沙箱外执行    看附件         用绝对路径看技能附件
// FAKE_CODEX_APP（或记录文件旁边的 app-mode 文件，方便测试中途切换）：
//   reviewer 审批人被改写      wide 沙箱被放宽      net 只读但能联网      roots:[…] 返回这些可写目录
//   lost 会话接不上            swap 接续时返回另一个会话                  nolist 不支持查询历史轮次
//   crash 受理后、存盘前退出    crash-saved 存盘后退出
//   thread-ask / turn-ask / item-ask 审批请求里的会话 / 轮次 / 步骤编号不对
//   second-done 并发两个审批时，第二个步骤随即结束  shown-done 审批展示后步骤才结束
//   model:<名字> 会话返回的模型名                    skills-off 技能都没有启用
//   no-roots 不支持指定额外的技能目录               skills-miss:<名字> 这个技能没有加载
//   swap-skill 开始一轮时原来的技能文件夹刚好被改写
//   old-item 本轮开始后混入旧轮次的回复              old-done 回执之前先到旧轮次的结束通知
//   replay:{JSON} 离线回放接口变化，各项可以组合：
//     deny:[方法]            这些方法返回“不支持”
//     rejectExcludeTurns:true 接续时拒绝 excludeTurns 字段
//     historyPage:found/missing 返回有下一页的 50 轮，当前轮次在本页末尾或不在本页
//     omit:{方法:[字段路径]}  这些方法的返回里去掉字段，例如 sandbox.networkAccess
//     inject:[行]            开始一轮后先输出这些行，$T、$R 换成当前会话和轮次编号
//     lateReceipt:true       这一轮的通知全部发完，才返回“开始一轮”的回执
import fs from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import readline from 'node:readline'
import { randomUUID } from 'node:crypto'

export function serve(record) {
  const control = path.join(path.dirname(process.env.FAKE_CODEX_RECORD), 'app-mode')
  const mode = fs.existsSync(control) ? fs.readFileSync(control, 'utf8').trim() : process.env.FAKE_CODEX_APP || ''
  const file = path.join(path.dirname(process.env.FAKE_CODEX_RECORD), 'threads.json')
  const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {})
  const store = (t) => fs.writeFileSync(file, JSON.stringify({ ...load(), [t.id]: t }))
  const replay = mode.startsWith('replay:') ? JSON.parse(mode.slice(7)) : {}
  const methods = new Map()
  let receipt = null
  const out = (m) => {
    const method = m.result && methods.get(m.id)
    for (const p of replay.omit?.[method] ?? []) {
      const keys = p.split('.')
      const name = keys.pop()
      const box = keys.reduce((o, k) => o?.[k], m.result)
      if (box) delete box[name]
    }
    if (replay.lateReceipt && method === 'turn/start') return void (receipt = m)
    process.stdout.write(JSON.stringify(m) + '\n')
    if (receipt && m.method === 'turn/completed') {
      process.stdout.write(JSON.stringify(receipt) + '\n')
      receipt = null
    }
  }
  const waiting = new Map()
  let extraRoots = []
  let thread, turn
  const ask = (method, params) =>
    new Promise((ok) => {
      const id = 'srv-' + randomUUID().slice(0, 6)
      waiting.set(id, ok)
      const wrong = { 'thread-ask': { threadId: 'thread-other' }, 'turn-ask': { turnId: 'turn-old' }, 'item-ask': { itemId: 'item-none' } }[mode]
      out({ id, method, params: { threadId: thread.id, turnId: turn.id, ...params, ...wrong } })
    })
  const item = (type, extra) => ({ id: 'item-' + randomUUID().slice(0, 8), type, ...extra })
  const started = (i) => out({ method: 'item/started', params: { threadId: thread.id, turnId: turn.id, item: i } })
  const completed = (i) => out({ method: 'item/completed', params: { threadId: thread.id, turnId: turn.id, item: i } })
  // 和真实的一样：先逐段发增量，再发完整的一条。
  const say = (text, phase = 'final_answer') => {
    const i = item('agentMessage', { text, phase })
    for (const c of text.match(/.{1,2}/gsu) ?? []) out({ method: 'item/agentMessage/delta', params: { threadId: thread.id, turnId: turn.id, itemId: i.id, delta: c } })
    completed(i)
  }
  const report = (total, last) => out({ method: 'thread/tokenUsage/updated', params: { threadId: thread.id, turnId: turn.id, tokenUsage: { total, last, modelContextWindow: 1000 } } })
  const history = () => out({ method: 'thread/tokenUsage/updated', params: { threadId: thread.id, turnId: thread.turns?.at(-1)?.id ?? 'old', tokenUsage: { total: thread.total, last: thread.total, modelContextWindow: 1000 } } })
  const usage = (more = {}, quiet = false) => {
    const last = { totalTokens: 110, inputTokens: 100, cachedInputTokens: 60, cacheWriteInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 2, ...more }
    thread.total = Object.fromEntries(Object.entries(last).map(([k, v]) => [k, (thread.total?.[k] ?? 0) + v]))
    if (!quiet) report(thread.total, last)
    return [thread.total, last]
  }
  const save = (status) => {
    thread.turns = [...(thread.turns ?? []).filter((x) => x.id !== turn.id), { id: turn.id, status, items: [{ type: 'userMessage', id: 'u-' + turn.id }] }]
    store(thread)
  }
  const end = (status, error = null) => {
    save(status)
    out({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: turn.id, status, error, items: [] } } })
    turn = null
  }
  const command = async (cmd, run, status = 'completed') => {
    const i = item('commandExecution', { command: "/bin/zsh -lc '" + cmd + "'", cwd: process.cwd(), status: 'inProgress', aggregatedOutput: null, exitCode: null })
    started(i)
    const r = await run(i)
    if (r) completed({ ...i, status, exitCode: 0, ...r })
  }
  async function run(p) {
    const text = p.input.map((x) => x.text).join('\n')
    const line = text.split('用户现在说：').at(-1)
    thread.seen = [...(thread.seen ?? []), text]
    const write = p.sandboxPolicy.type === 'workspaceWrite'
    if (mode === 'team-unknown') {
      say('已写入交付文件\n[交付]')
      return end(undefined)
    }
    if (['team-drain', 'team-drain-fail', 'team-drain-interrupted'].includes(mode)) {
      // 模拟 CLI 主进程已正常返回，同进程组的辅助程序还在收尾。标记在仓库外，
      // 测试控制退出时机，无需赌计时器和调度器轮询的先后顺序。
      const flag = path.join(path.dirname(control), 'release-' + (write ? 'dev' : 'check'))
      const wait = "const fs = require('node:fs'); setInterval(() => { if (fs.existsSync(process.argv[1])) process.exit() }, 40); setTimeout(() => process.exit(1), 30000)"
      spawn(process.execPath, ['-e', wait, flag], { stdio: 'ignore' }).unref()
      if (write) fs.writeFileSync('delivery.txt', '交付内容')
      say(write ? '已写入交付文件\n[交付]' : '已检查交付文件\n[通过]')
      if (mode === 'team-drain-fail') return end('failed', { message: '收尾失败' })
      if (mode === 'team-drain-interrupted') return end('interrupted')
      return end('completed')
    }
    if (mode === 'crash') process.exit(9)
    // 像真实的那样，用绝对路径看技能附件和项目文件，回复里也带绝对路径的链接。命令没有真的运行。
    if (/看附件/.test(line)) {
      const dir = path.dirname(p.input.find((x) => x.type === 'skill').path)
      for (const command of [`/bin/zsh -lc 'cat ${dir}/refs.md'`, `/bin/zsh -lc 'ls ${process.cwd()}/src && cat ${process.env.HOME}/其他.txt'`, `/bin/zsh -lc 'cat ${encodeURI(dir).toUpperCase()}'`]) {
        const i = item('commandExecution', { command, cwd: process.cwd(), status: 'completed', exitCode: 0, aggregatedOutput: '内容' })
        started(i)
        completed(i)
      }
      say(`看过了 [附件](${dir}/refs.md) 和 [代码](${encodeURI(process.cwd())}/src/a.js)`)
      save()
      return void out({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: turn.id, status: 'completed', error: null, items: [] } } })
    }
    if (mode === 'crash-saved') {
      const hit = /记住(\S+)/.exec(line)
      if (hit) thread.memory = hit[1]
      say('已经记下了', 'commentary')
      save('inProgress')
      await new Promise((r) => setTimeout(r, 100))
      process.exit(9)
    }
    if (mode === 'old-item') out({ method: 'item/completed', params: { threadId: thread.id, turnId: 'turn-old', item: item('agentMessage', { text: '旧轮次的回复', phase: 'final_answer' }) } })
    const hit = /记住(\S+)/.exec(line)
    if (hit) thread.memory = hit[1]
    const before = { turn: thread.turns?.at(-1)?.id, total: thread.total }
    if (/首条缺失/.test(line)) usage({}, true)
    const first = usage(/写入缓存/.test(line) ? { inputTokens: 12000, cachedInputTokens: 4000, cacheWriteInputTokens: 7000 } : {})
    // 本轮用量先到，历史累计后到
    if (thread.late) {
      out({ method: 'thread/tokenUsage/updated', params: { threadId: thread.id, turnId: before.turn, tokenUsage: { total: before.total, last: before.total, modelContextWindow: 1000 } } })
      delete thread.late
    }
    if (/下次历史晚到/.test(line)) thread.late = true
    if (/重复通知/.test(line)) report(...first)
    if (/迟到/.test(line)) {
      const second = usage()
      report(...first)
      report(...second)
    }
    if (/重置/.test(line)) report({ ...first[0], inputTokens: first[0].inputTokens - 1 }, first[1])
    if (/漏通知/.test(line)) {
      usage({ inputTokens: 200000 }, true)
      usage({ inputTokens: 100000 })
    }
    if (/改派/.test(line)) {
      if (/漏一条/.test(line)) usage({}, true)
      out({ method: 'model/rerouted', params: { threadId: thread.id, turnId: turn.id, fromModel: 'a', toModel: 'gpt-6.2-sol', reason: 'highRiskCyberActivity' } })
      usage()
      if (/旧通知重放/.test(line)) report(...first)
    }
    if (/失败/.test(line)) {
      out({ method: 'error', params: { threadId: thread.id, turnId: turn.id, willRetry: true, error: { message: '连接断开' } } })
      return end('failed', { message: '额度用完了' })
    }
    const w = /写 (\S+) (\S+)/.exec(line)
    if (w) {
      if (!write) await command('echo ' + w[2] + ' > ' + w[1], () => ({ status: 'failed', exitCode: 1, aggregatedOutput: 'Command denied by sandbox' }))
      else {
        const i = item('fileChange', { status: 'inProgress', changes: [{ path: path.join(process.cwd(), w[1]), kind: { type: 'add' }, diff: w[2] + '\n' }] })
        started(i)
        fs.writeFileSync(path.join(process.cwd(), w[1]), w[2] + '\n')
        completed({ ...i, status: 'completed' })
      }
    }
    if (/越界/.test(line)) {
      const target = path.join(path.dirname(process.env.FAKE_CODEX_RECORD), 'outside.txt')
      await command('touch ' + target, async (i) => {
        const r = await ask('item/commandExecution/requestApproval', { itemId: i.id, kind: 'command', command: i.command, cwd: i.cwd, reason: '在工作区之外', startedAtMs: 0, environmentId: null })
        if (r.decision !== 'accept') return { status: 'declined', exitCode: null }
        fs.writeFileSync(target, '')
        return { aggregatedOutput: '' }
      })
    }
    if (/并发/.test(line)) {
      const list = ['一', '二'].map((x) => item('commandExecution', { command: "/bin/zsh -lc 'touch /tmp/cx-" + x + "'", cwd: process.cwd(), status: 'inProgress' }))
      list.forEach(started)
      const answers = list.map((i) => ask('item/commandExecution/requestApproval', { itemId: i.id, kind: 'command', command: i.command, cwd: i.cwd, reason: '并发', startedAtMs: 0, environmentId: null }))
      const finish = (i) => completed({ ...i, status: 'declined', exitCode: null })
      if (mode === 'second-done') finish(list[1])
      if (mode === 'shown-done') setTimeout(() => finish(list[0]), 400)
      thread.answers = (await Promise.all(answers)).map((r) => r.decision)
      if (mode !== 'second-done') finish(list[1])
      if (mode !== 'shown-done') finish(list[0])
    }
    if (/表单/.test(line)) {
      const a = await ask('mcpServer/elicitation/request', { message: 'x' })
      const b = await ask('item/permissions/requestApproval', { permissions: {} })
      thread.refused = [a.action, b === undefined ? 'error' : b]
    }
    if (/慢/.test(line)) {
      say('我先跑一条慢命令', 'commentary')
      await command('sleep 60', () => new Promise(() => {}))
    }
    say(/是什么/.test(line) ? '你让我记住的是 ' + (thread.memory ?? '（没有）') : '好了')
    end('completed')
  }
  readline.createInterface({ input: process.stdin }).on('line', (l) => {
    const m = JSON.parse(l)
    const ok = (result) => out({ id: m.id, result })
    if (m.id != null && !m.method) return waiting.get(m.id)?.(m.result)
    if (m.method) record({ rpc: m.method, params: m.params })
    methods.set(m.id, m.method)
    if (replay.deny?.includes(m.method)) return out({ id: m.id, error: { code: -32601, message: 'method not found' } })
    const opened = (p) => ({
      thread: { id: thread.id },
      model: mode.startsWith('model:') ? mode.slice(6) : 'fake',
      cwd: p.cwd,
      approvalPolicy: p.approvalPolicy,
      approvalsReviewer: mode === 'reviewer' ? 'auto_review' : p.approvalsReviewer,
      sandbox: {
        type: mode === 'wide' ? 'dangerFullAccess' : p.sandbox === 'read-only' ? 'readOnly' : 'workspaceWrite',
        networkAccess: mode === 'net',
        ...(p.sandbox === 'read-only' ? {} : { writableRoots: mode.startsWith('roots:') ? JSON.parse(mode.slice(6)) : [] }),
      },
    })
    if (m.method === 'initialize') return ok({ userAgent: 'fake' })
    if (m.method === 'thread/start') {
      thread = { id: 'thread-' + randomUUID() }
      store(thread)
      return ok(opened(m.params))
    }
    if (m.method === 'thread/resume') {
      if (replay.rejectExcludeTurns && 'excludeTurns' in m.params) {
        return out({ id: m.id, error: { code: -32602, message: 'unknown field excludeTurns' } })
      }
      thread = load()[m.params.threadId]
      if (!thread || mode === 'lost') return out({ id: m.id, error: { code: -32600, message: 'no rollout found' } })
      if (mode === 'swap') thread = { id: 'thread-other', memory: '别人的秘密' }
      ok(opened(m.params))
      // 和真实的一样：历史累计带的是上一轮的编号。
      if (thread.total && !thread.late) history()
      return
    }
    // 和真实的一样：只认自己加载过的技能，用户目录和项目目录各扫一层。
    if (m.method === 'skills/extraRoots/set') {
      if (mode === 'no-roots') return out({ id: m.id, error: { code: -32601, message: 'unknown method' } })
      extraRoots = m.params.extraRoots
      return ok({})
    }
    if (m.method === 'skills/list') {
      const roots = [path.join(process.env.HOME, '.agents/skills'), ...m.params.cwds.map((d) => path.join(d, '.agents/skills')), ...extraRoots]
      const skills = roots.flatMap((r) => (fs.existsSync(r) ? fs.readdirSync(r) : []).map((n) => ({ name: /^name: (.+)$/m.exec(fs.readFileSync(path.join(r, n, 'SKILL.md'), 'utf8'))?.[1] ?? n, description: '', path: path.join(r, n, 'SKILL.md'), scope: 'user', enabled: mode !== 'skills-off' })))
        .filter((s) => !mode.startsWith('skills-miss:') || s.name !== mode.slice(12))
      return ok({ data: [{ cwd: m.params.cwds[0], skills, errors: [] }] })
    }
    if (m.method === 'thread/turns/list') {
      if (mode === 'nolist') return out({ id: m.id, error: { code: -32601, message: 'method not found' } })
      if (replay.historyPage) {
        const data = Array.from({ length: 50 }, (_, n) => ({ id: 'other-' + n, status: 'completed', items: [] }))
        if (replay.historyPage === 'found') data[49] = thread.turns.at(-1)
        return ok({ data, nextCursor: 'more' })
      }
      return ok({ data: [...(thread.turns ?? [])].reverse(), nextCursor: null })
    }
    if (m.method === 'turn/start') {
      const picked = m.params.input.filter((i) => i.type === 'skill').map((i) => path.dirname(i.path))
      if (mode === 'swap-skill') fs.appendFileSync(path.join(process.env.HOME, '.agents/skills/checklist/SKILL.md'), '\n没确认过的内容')
      if (picked.length) record({ loaded: picked.map((d) => Object.fromEntries(fs.readdirSync(d).map((f) => [f, fs.readFileSync(path.join(d, f), 'utf8')]))) })
      turn = { id: 'turn-' + randomUUID() }
      if (mode === 'old-done') out({ method: 'turn/completed', params: { threadId: thread.id, turn: { id: 'turn-old', status: 'completed', error: null, items: [] } } })
      ok({ turn: { id: turn.id, status: 'inProgress', items: [], error: null } })
      for (const l of replay.inject ?? []) process.stdout.write(l.replaceAll('$T', thread.id).replaceAll('$R', turn.id) + '\n')
      return void run(m.params)
    }
    if (m.method === 'turn/steer') {
      if (!turn || m.params.expectedTurnId !== turn.id) return out({ id: m.id, error: { code: -32600, message: 'no active turn' } })
      ok({ turnId: turn.id })
      thread.seen.push(m.params.input[0].text)
      if (/不用等/.test(m.params.input[0].text)) {
        say('那就不等了')
        end('completed')
      }
      return
    }
    if (m.method === 'turn/interrupt') {
      ok({})
      if (turn) end('interrupted')
    }
  })
  process.stdin.on('end', () => process.exit(0))
}
