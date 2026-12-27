// 测试用 Codex 替身，模拟 Corvix 用到的命令：--version、login status、exec，以及 app-server（见 fake-app-server.mjs）。
// 输出格式照抄 codex-real-events.jsonl（2026-12-21 真实运行录制）。
// 场景由环境变量决定，测试会生成一个 shell 包装脚本把变量写进去：
//   FAKE_CODEX_SCENARIO = write（默认）| fail | slow | orders | orders-rework
//   FAKE_CODEX_LOGIN    = out 时 login status 返回 1
//   FAKE_CODEX_RECORD   = 文件路径，记录收到的参数和环境变量名
//   FAKE_CODEX_VERSION  = 同路径升级回放里要报告的版本
//   FAKE_CODEX_IGNORE_TERM = 1 时忽略 SIGTERM
//   FAKE_CODEX_ECHO = 工作树里的文件名：把该文件内容原样写进输出、错误输出和最后一条消息，
//                     另以 JSON 转义（首字符写成 \uXXXX）再写一行，模拟 Codex 读到用户文件里的敏感值
//   FAKE_CODEX_LINGER = 毫秒：输出写完后再等这么久才退出，供测试在运行中扫描文件
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const scenario = process.env.FAKE_CODEX_SCENARIO || 'write'
// 一启动就装好信号处理，避免停止信号早于处理函数到达时被默认动作杀掉。
process.on('SIGTERM', () => {
  if (!process.env.FAKE_CODEX_IGNORE_TERM) process.exit(143)
})
function record(extra = {}) {
  if (!process.env.FAKE_CODEX_RECORD) return
  const env = Object.keys(process.env).filter((k) => !k.startsWith('FAKE_CODEX_')).sort()
  fs.appendFileSync(process.env.FAKE_CODEX_RECORD, JSON.stringify({ args, env, cwd: process.cwd(), ...extra }) + '\n')
}
if (args[0] !== 'exec') record()
if (args[0] === '--version') {
  console.log('codex-cli ' + (process.env.FAKE_CODEX_VERSION || '0.0.0-fake'))
  process.exit(0)
}
if (args[0] === 'login' && args[1] === 'status') process.exit(process.env.FAKE_CODEX_LOGIN === 'out' ? 1 : 0)
if (args[0] === 'app-server') {
  const { serve } = await import('./fake-app-server.mjs')
  serve(record)
  await new Promise(() => {})
}
if (args[0] !== 'exec') process.exit(2)

const dir = args[args.indexOf('-C') + 1]
// Corvix 已不再传 -o；保留兼容，传了才写。
const last = args.includes('-o') ? args[args.indexOf('-o') + 1] : null
let prompt = ''
process.stdin.setEncoding('utf8')
for await (const chunk of process.stdin) prompt += chunk
record({ prompt })
const emit = (event) => console.log(JSON.stringify(event))

emit({ type: 'thread.started', thread_id: 'fake-thread-0001' })
// 只读复核：不写任何文件，最终回答是 FAKE_CODEX_REVIEW（默认空问题列表）。
if (args.includes('read-only')) {
  emit({ type: 'turn.started' })
  emit({ type: 'item.completed', item: { id: 'item_r', type: 'agent_message', text: process.env.FAKE_CODEX_REVIEW || '{"findings":[]}', phase: 'final_answer' } })
  emit({ type: 'turn.completed', usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 7 } })
  process.exit(0)
}
emit({ type: 'turn.started' })
if (scenario === 'slow') {
  emit({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: '开始一个很慢的任务', phase: 'commentary' } })
  setTimeout(() => process.exit(0), 60000)
} else if (scenario === 'orders' || scenario === 'orders-rework') {
  const { base, addition } = await import('../../runtime/orders.cjs')
  const file = path.join(dir, 'orders.cjs')
  const current = fs.readFileSync(file, 'utf8')
  const first = current === base
  if (!first && current !== base + addition('bad-default')) throw Error('订单样例已变化')
  fs.writeFileSync(file, base + addition(first && scenario === 'orders-rework' ? 'bad-default' : ''))
  emit({ type: 'item.completed', item: { id: 'item_1', type: 'file_change', changes: [{ path: file, kind: 'update' }], status: 'completed' } })
  emit({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 10 } })
} else {
  const command = "/bin/zsh -lc \"printf 'hello\\\\n' > notes.txt\""
  emit({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command, aggregated_output: '', exit_code: null, status: 'in_progress' } })
  // 追加而不是覆盖：返工时内容会变化，才能形成新版本。
  fs.appendFileSync(path.join(dir, 'notes.txt'), 'hello\n')
  emit({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command, aggregated_output: '', exit_code: 0, status: 'completed' } })
  emit({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: '已新建 notes.txt。提示词长度 ' + prompt.length, phase: 'final_answer' } })
  emit({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 20, cache_write_input_tokens: 0, output_tokens: 10, reasoning_output_tokens: 0 } })
  const echo = process.env.FAKE_CODEX_ECHO
  if (echo) {
    const c = fs.readFileSync(path.join(dir, echo), 'utf8').trim()
    emit({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: '读到 ' + c, phase: 'commentary' } })
    const escaped = '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0') + c.slice(1)
    console.log('{"type":"item.completed","item":{"id":"item_4","type":"agent_message","text":"转义 ' + escaped + '","phase":"commentary"}}')
    console.error('错误输出 ' + c)
    emit({ type: 'item.completed', item: { id: 'item_5', type: 'agent_message', text: '最后一条 ' + c, phase: 'final_answer' } })
    if (last) fs.writeFileSync(last, '最后一条 ' + c)
  } else if (last) fs.writeFileSync(last, '已新建 notes.txt')
  const linger = Number(process.env.FAKE_CODEX_LINGER || 0)
  setTimeout(() => process.exit(scenario === 'fail' ? 1 : 0), linger)
}
