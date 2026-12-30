// 复核者用本机 CLI（只读）：Claude Code 或 Codex。
// 发出的材料与模型服务复核相同（需求、验收条件、所选差异），拼成一段提示词经标准输入交给 CLI。
// - Claude Code：禁用全部工具（--tools ""），不加载 MCP、设置文件、技能，不保存会话；工作目录是空目录。
//   发出去的就是预览里的提示词；用户级 CLAUDE.md 可能被附带，预览里写明。
// - Codex：只读沙箱（-s read-only），工作目录是任务工作树，可以读取其中的文件和 AGENTS.md，预览里写明。
// 输出用 JSON Schema 约束，解析规则与模型服务复核相同（review.findings），不合格整份标为未能解析。
const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const review = require('./review.cjs')
const { deepScrub } = require('./redact.cjs')

const MAX_OUTPUT = 2 * 1024 * 1024
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'file', 'line', 'severity', 'title', 'detail'],
        properties: {
          id: { type: 'string' },
          file: { type: 'string' },
          line: { type: ['integer', 'null'] },
          severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
          title: { type: 'string' },
          detail: { type: 'string' },
        },
      },
    },
  },
}

// 把模型服务复核的请求体转成一段提示词：系统说明 + 用户材料。
function promptFrom(body) {
  const messages = JSON.parse(body).messages
  return messages.map((m) => m.content).join('\n\n')
}

function command({ tool, model, workspace, scratch }) {
  if (tool === 'claude') {
    const args = [
      '-p',
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(SCHEMA),
      '--tools',
      '',
      '--strict-mcp-config',
      '--setting-sources',
      '',
      '--disable-slash-commands',
      '--no-session-persistence',
      // 显式关闭全部 hooks（官方文档给出的做法）。
      '--settings',
      JSON.stringify({ disableAllHooks: true }),
    ]
    if (model) args.push('--model', model)
    return { args, cwd: scratch }
  }
  const schemaFile = path.join(scratch, 'schema.json')
  const args = ['exec', '--json', '-s', 'read-only', '-C', workspace, '--output-schema', schemaFile]
  if (model) args.push('-m', model)
  args.push('-')
  return { args, cwd: workspace, schemaFile }
}

// 预览里展示的说明：用哪个工具、在哪里运行、能看到什么。
function disclosure(tool) {
  return tool === 'claude'
    ? 'Claude Code 以非交互方式运行：禁用全部内置工具（--tools ""），不加载 MCP、设置文件和技能，显式关闭 hooks（组织托管的 hooks 除外）；工作目录是空目录。交给它的提示词就是下方内容，但你的用户级 CLAUDE.md 等上下文可能被一并附带。'
    : 'Codex 在只读沙箱里运行，工作目录是任务工作树：除了下方提示词，它还可以读取工作树里的文件（包括 AGENTS.md），不能修改。'
}

// 从 CLI 输出中取出模型的最终回答文本和用量。
function extract(tool, stdout) {
  if (tool === 'claude') {
    let r
    try {
      r = JSON.parse(stdout)
    } catch {
      return { content: null, raw: stdout }
    }
    if (r?.is_error) return { error: String(r.result ?? r.subtype ?? '运行失败'), raw: stdout }
    const content = r?.structured_output && typeof r.structured_output === 'object' ? JSON.stringify(r.structured_output) : r?.result
    const u = r?.usage
    return {
      content: typeof content === 'string' ? content : null,
      usage: u ? { input: u.input_tokens ?? null, output: u.output_tokens ?? null } : null,
      cost: typeof r?.total_cost_usd === 'number' ? r.total_cost_usd : null,
      raw: stdout,
    }
  }
  // Codex：直接读原始事件，不用 normalize（它会把消息截到 2000 字，复核 JSON 可能更长）。
  let content = null
  let final = false
  let usage = null
  for (const line of stdout.split('\n')) {
    let e
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (e.type === 'item.completed' && e.item?.type === 'agent_message' && typeof e.item.text === 'string') {
      const isFinal = e.item.phase === 'final_answer'
      if (isFinal || !final) {
        content = e.item.text
        final = isFinal
      }
    }
    if (e.type === 'turn.completed' && e.usage) usage = { input: e.usage.input_tokens ?? null, output: e.usage.output_tokens ?? null }
  }
  return { content, usage, raw: stdout }
}

// 运行一次只读复核。结果形状与 review.send 相同：{ status, findings?, raw?, error?, usage?, responseText }。
function run({ tool, bin, model, workspace, scratch, prompt, env, redact, timeout = 300000 }) {
  fs.mkdirSync(scratch, { recursive: true, mode: 0o700 })
  const cmd = command({ tool, model, workspace, scratch })
  if (cmd.schemaFile) fs.writeFileSync(cmd.schemaFile, JSON.stringify(SCHEMA), { mode: 0o600 })
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let done = false
    const finish = (r) => {
      if (done) return
      done = true
      resolve(r)
    }
    let child
    try {
      const start = process.platform === 'win32' ? require('./windows-host.cjs').run : spawn
      child = start(bin, cmd.args, { cwd: cmd.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (e) {
      return finish({ status: 'failed', error: '无法启动 ' + tool + ' · ' + (e.code || e.message), responseText: '' })
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch {}
      finish({ status: 'failed', error: '超时', responseText: redact(out).slice(0, MAX_OUTPUT) })
    }, timeout)
    // 按 UTF-8 解码后再拼接：一个汉字可能正好被切在两块输出之间。
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (c) => {
      if (out.length < MAX_OUTPUT) out += c
    })
    child.stderr.on('data', (c) => {
      if (err.length < 4000) err += c
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      finish({ status: 'failed', error: '无法启动 ' + tool + ' · ' + (e.code || e.message), responseText: '' })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(prompt)
    child.on('close', (code) => {
      clearTimeout(timer)
      const safe = redact(out)
      const x = extract(tool, safe)
      if (code !== 0 && !x.content)
        return finish({ status: 'failed', error: `退出码 ${code} · ` + redact(x.error || err || safe).slice(0, 300), responseText: safe })
      if (x.error) return finish({ status: 'failed', error: redact(x.error).slice(0, 300), responseText: safe })
      if (typeof x.content !== 'string') return finish({ status: 'unparsed', raw: safe.slice(0, 4000), usage: x.usage, responseText: safe })
      const list = review.findings(x.content)
      finish(
        list
          ? { status: 'done', findings: deepScrub(list, redact), usage: x.usage, cost: x.cost ?? null, responseText: safe }
          : { status: 'unparsed', raw: redact(x.content).slice(0, 4000), usage: x.usage, responseText: safe },
      )
    })
  })
}

module.exports = { SCHEMA, promptFrom, command, disclosure, extract, run }
