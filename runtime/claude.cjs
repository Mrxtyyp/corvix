// Claude Code 作为开发执行者：非交互运行（-p），事件流（stream-json）归一成与 Codex 相同的事件格式。
// 权限：只开放读写文件所需的工具，编辑自动批准（acceptEdits）；未授权的工具调用在 -p 模式下被拒绝。
// 不加载用户的 MCP、设置文件和技能；再用 --settings 显式关闭全部 hooks（官方文档给出的做法），避免个人配置带来副作用。
// 不开放 Bash：官方文档说明 Bash 沙箱不是安全边界。需要审批的调用直接拒绝（--permission-prompts none）。
// 不传任何跳过权限检查的参数。
const FORBIDDEN = ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', 'bypassPermissions']
const TOOLS = 'Read,Edit,Write,Glob,Grep'
const NO_HOOKS = JSON.stringify({ disableAllHooks: true })

function args({ model } = {}) {
  const out = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    'acceptEdits',
    '--tools',
    TOOLS,
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--permission-prompts',
    'none',
    '--settings',
    NO_HOOKS,
  ]
  if (model) out.push('--model', model)
  if (out.some((a) => FORBIDDEN.includes(a))) throw Error('启动参数包含禁止项')
  return out
}

const clip = (text, n = 2000) => {
  const s = String(text ?? '')
  return s.length > n ? s.slice(0, n) + '…' : s
}

function toolText(block) {
  const i = block.input || {}
  const target = i.file_path || i.path || i.pattern || i.command || ''
  return clip(block.name + (target ? ' · ' + target : ''), 300)
}

// 一行 stream-json → 事件；一行可能含多个内容块，所以返回数组。
function normalize(line) {
  let e
  try {
    e = JSON.parse(line)
  } catch {
    return [{ type: 'unknown', text: clip(line) }]
  }
  if (e.type === 'system' && e.subtype === 'permission_denied')
    return [{ type: 'error', text: '权限被拒绝 · ' + clip(e.tool_name ?? e.message ?? JSON.stringify(e), 300) }]
  if (e.type === 'system' && e.subtype === 'init')
    return [{ type: 'session', sessionId: String(e.session_id ?? ''), text: '会话 ' + (e.session_id ?? '') + (e.model ? ' · ' + e.model : '') }]
  if (e.type === 'assistant') {
    const out = []
    for (const b of e.message?.content ?? []) {
      if (b.type === 'text' && b.text?.trim()) out.push({ type: 'message', text: clip(b.text) })
      if (b.type === 'tool_use')
        out.push({ type: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(b.name) ? 'file-change' : 'command', text: '调用工具 · ' + toolText(b) })
    }
    return out
  }
  if (e.type === 'user') {
    const out = []
    for (const b of e.message?.content ?? [])
      if (b.type === 'tool_result' && b.is_error)
        out.push({ type: 'error', text: '工具调用被拒绝或失败 · ' + clip(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), 300) })
    return out
  }
  if (e.type === 'result') {
    const u = e.usage || {}
    const usage = {
      input: u.input_tokens ?? null,
      cached: u.cache_read_input_tokens ?? null,
      output: u.output_tokens ?? null,
      reasoning: null,
    }
    const out = []
    if (typeof e.result === 'string' && e.result.trim()) out.push({ type: 'message', final: true, text: clip(e.result) })
    if (Array.isArray(e.permission_denials) && e.permission_denials.length)
      out.push({ type: 'error', text: '本轮有 ' + e.permission_denials.length + ' 次工具调用因权限被拒绝（只开放读写文件，不能执行命令）' })
    out.push({
      type: e.is_error ? 'error' : 'usage',
      usage,
      text:
        (e.is_error ? 'Claude Code 本轮失败 · ' + clip(e.subtype ?? '', 100) + ' · ' : '本轮结束 · ') +
        `输入 ${usage.input ?? '未知'}（其中缓存 ${usage.cached ?? '未知'}）· 输出 ${usage.output ?? '未知'} tokens` +
        (typeof e.total_cost_usd === 'number' ? ` · 约 $${e.total_cost_usd.toFixed(4)}` : ''),
    })
    return out
  }
  return []
}

module.exports = { FORBIDDEN, TOOLS, NO_HOOKS, args, normalize }
