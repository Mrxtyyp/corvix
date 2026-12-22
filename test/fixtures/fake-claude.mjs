// 测试用 Claude Code 替身：--version、auth status、-p 只读复核。
//   FAKE_CLAUDE_LOGGED_IN = 0 时 auth status 报未登录
//   FAKE_CLAUDE_RECORD    = 文件路径，记录参数、工作目录和标准输入
//   FAKE_CLAUDE_REPLY     = 复核回复（JSON 字符串，作为 structured_output）；为 raw:<文本> 时只给 result 文本
import fs from 'node:fs'
const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('9.9.9 (Claude Code)')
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
const reply = process.env.FAKE_CLAUDE_REPLY ?? '{"findings":[]}'
const out = reply.startsWith('raw:')
  ? { type: 'result', subtype: 'success', is_error: false, result: reply.slice(4) }
  : { type: 'result', subtype: 'success', is_error: false, result: '已完成', structured_output: JSON.parse(reply) }
console.log(JSON.stringify({ ...out, usage: { input_tokens: 321, output_tokens: 45 }, total_cost_usd: 0.0012 }))
