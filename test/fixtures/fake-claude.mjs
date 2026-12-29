// 测试用 Claude Code 替身：--version、auth status、-p 只读复核。
//   FAKE_CLAUDE_LOGGED_IN = 0 时 auth status 报未登录
//   FAKE_CLAUDE_RECORD    = 文件路径，记录参数、工作目录和标准输入
//   FAKE_CLAUDE_REPLY     = 复核回复（JSON 字符串，作为 structured_output）；为 raw:<文本> 时只给 result 文本
import fs from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log((process.env.FAKE_CLAUDE_VERSION || '9.9.9') + ' (Claude Code)')
  process.exit(0)
}
if (args[0] === 'auth') {
  const ok = process.env.FAKE_CLAUDE_LOGGED_IN !== '0'
  console.log(JSON.stringify({ loggedIn: ok, authMethod: 'fake' }))
  process.exit(ok ? 0 : 1)
}
let input = ''
process.stdin.setEncoding('utf8')
for await (const c of process.stdin) input += c
if (process.env.FAKE_CLAUDE_RECORD)
  fs.appendFileSync(process.env.FAKE_CLAUDE_RECORD, JSON.stringify({ args, cwd: process.cwd(), input }) + '\n')
// 执行者模式（stream-json）：在工作目录里追加 notes.txt，按官方 stream-json 格式输出事件。
//   FAKE_CLAUDE_SLOW = 1 时不结束，等停止信号（SIGTERM 时以 143 退出，与官方文档一致）
if (args.includes('stream-json')) {
  process.on('SIGTERM', () => process.exit(143))
  const emit = (e) => console.log(JSON.stringify(e))
  emit({ type: 'system', subtype: 'init', session_id: 'fake-claude-session', model: 'fake-model', tools: ['Read', 'Edit'] })
  emit({ type: 'assistant', message: { content: [{ type: 'text', text: '先看看仓库结构' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'notes.txt' } }] } })
  if (process.env.FAKE_CLAUDE_SLOW === '1') {
    setInterval(() => {}, 1000)
  } else {
    fs.appendFileSync('notes.txt', 'hello from claude\n')
    emit({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok', is_error: false }] } })
    emit({ type: 'user', message: { content: [{ type: 'tool_result', content: 'Bash not allowed', is_error: true }] } })
    emit({ type: 'result', subtype: 'success', is_error: false, result: '已新建 notes.txt', session_id: 'fake-claude-session', total_cost_usd: 0.0123, num_turns: 2, usage: { input_tokens: 1200, cache_read_input_tokens: 800, output_tokens: 90 }, permission_denials: [{ tool_name: 'Bash' }] })
    process.exit(0)
  }
} else {
if (process.env.FAKE_CLAUDE_REVIEW_DELAY) await new Promise(resolve => setTimeout(resolve, Number(process.env.FAKE_CLAUDE_REVIEW_DELAY)))
const reply = process.env.FAKE_CLAUDE_REPLY ?? '{"findings":[]}'
const out = reply.startsWith('raw:')
  ? { type: 'result', subtype: 'success', is_error: false, result: reply.slice(4) }
  : { type: 'result', subtype: 'success', is_error: false, result: '已完成', structured_output: JSON.parse(reply) }
console.log(JSON.stringify({ ...out, usage: { input_tokens: 321, output_tokens: 45 }, total_cost_usd: 0.0012 }))
}
