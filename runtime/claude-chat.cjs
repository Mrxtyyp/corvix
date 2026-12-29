// Claude Code 的项目文字对话。单轮 print 只从 stdin 接收文字，历史由 Corvix 在本机重建。
const { createHash, randomUUID } = require('node:crypto')
const { AcpError } = require('./acp.cjs')

function account(raw) {
  let data
  try { data = JSON.parse(raw) } catch { /* 不回显认证输出 */ }
  if (data?.loggedIn !== true || data.authMethod !== 'claude.ai' || data.apiProvider !== 'firstParty') {
    throw new AcpError('请在终端执行 claude auth login，使用 Claude 订阅账号登录后重试')
  }
  // 不把邮箱、组织或账号原文写入对话、设置或日志。缺少身份时不能安全沿用旧授权。
  const user = data.accountUuid || data.email
  if (typeof user !== 'string' || !user.trim()) throw new AcpError('无法核对 Claude 登录账号，请更新工具后重试')
  return createHash('sha256').update(JSON.stringify([user, data.orgId || ''])).digest('hex')
}

const validModel = model => typeof model === 'string' && /^[a-zA-Z0-9][\w./:+-]{0,199}$/.test(model)
function args(model, session) {
  if (model && !validModel(model)) throw new AcpError('Claude 模型 ID 格式不正确')
  return ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--include-partial-messages', '--no-session-persistence', '--session-id', session,
    '--tools', '', '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands',
    '--settings', JSON.stringify({disableAllHooks:true}), ...(model ? ['--model', model] : [])]
}

const toolBlock = block => ['tool_use','server_tool_use','mcp_tool_use'].includes(block?.type)

// 一定要同时收到完整 result 与零退出。途中输出仅供显示，不能据此认定成功。
function exchange(child, { text, session, hooks, timeout = 180000 }) {
  return new Promise((resolve, reject) => {
    let ended = false, bytes = 0, partial = '', result, init = false
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let line = ''
    const finish = (error, value) => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      if (error) reject(new AcpError(error))
      else resolve(value)
    }
    const timer = setTimeout(() => finish('Claude 响应超时，请核实本轮结果'), timeout)
    const cancel = () => finish('已请求停止 Claude，未确认本轮结果')
    const broken = () => finish('Claude 连接中断，未收到完整回执')
    function event(e) {
      if (!e || typeof e.type !== 'string' || (e.session_id !== undefined && e.session_id !== session)) return broken()
      // 工具块可能先出现在增量帧，不能等最终 assistant 消息才拒绝。
      if (e.type === 'control_request' || e.subtype === 'permission_denied' ||
          toolBlock(e.event?.content_block) || e.message?.content?.some?.(toolBlock)) {
        hooks.onDenied?.()
        return finish('文字对话禁止使用工具')
      }
      if (e.type === 'system' && e.subtype === 'init') {
        if (init || e.session_id !== session || !Array.isArray(e.tools) || e.tools.length || e.mcp_servers?.length) {
          return finish('Claude 会话或工具权限与预期不符')
        }
        init = true
      } else if (e.type === 'stream_event' && init && e.session_id === session) {
        const delta = e.event?.delta
        if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
          if (partial.length + delta.text.length > 131072) return finish('Claude 回复过长')
          partial += delta.text
          hooks.onText?.(partial)
        }
      } else if (e.type === 'result') {
        if (result || !init || e.session_id !== session || e.subtype !== 'success' || e.is_error !== false ||
            e.permission_denials?.length || typeof e.result !== 'string' || !e.result.trim() || e.result.length > 131072) {
          return finish('Claude 未返回可信的完整文字，请核对登录、模型和用量')
        }
        result = e.result
      }
    }
    child.on('error',broken)
    child.stdin.on('error',broken)
    child.stdout.on('error',broken)
    child.stdout.on('data', chunk => {
      if (ended) return
      try {
        bytes += chunk.length
        if (bytes > 16 * 1024 * 1024) return broken()
        const rows = (line + decoder.decode(chunk,{stream:true})).split('\n')
        line = rows.pop()
        if (line.length > 1048576) return broken()
        for (const row of rows) {
          if (row.length > 1048576) return broken()
          if (row.trim()) event(JSON.parse(row))
          if (ended) break
        }
      } catch { broken() }
    })
    child.once('exit', () => setTimeout(broken, 300).unref())
    child.once('close', (code, signal) => {
      if (ended) return
      try {
        line += decoder.decode()
        if (line.trim()) event(JSON.parse(line))
      } catch { return broken() }
      if (code !== 0 || signal || !result) return broken()
      finish(null, {text:result})
    })
    hooks.started?.(child.pid, cancel)
    if (ended || !child.pid || !child.stdin.writable) return broken()
    try {
      child.stdin.end(JSON.stringify({type:'user', message:{role:'user',content:text}})+'\n')
      hooks.submitted?.()
    } catch { broken() }
  })
}

module.exports = { account, args, validModel, exchange, newSession: randomUUID }
