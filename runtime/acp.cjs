// ACP v1，单连接只承载一个会话、一轮提问。只声明文本能力，不提供文件、终端或 MCP。
const MAX_FRAME = 1024 * 1024
const MAX_STREAM = 16 * MAX_FRAME
const MAX_TEXT = 128 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })

class AcpError extends Error {}
function check(ok, message = 'ACP 返回格式不正确，已断开连接') {
  if (!ok) throw new AcpError(message)
}
function errorMessage(error) {
  return error instanceof AcpError ? error.message : 'ACP 连接中断，请检查终端智能体'
}
const validId = s => typeof s === 'string' && s.length > 0 && s.length <= 512 && !/[\x00-\x1f]/.test(s)
const config = (reply, id) => reply.configOptions?.find(o => o.id === id)

// 对端的报错可能包含账号、文件路径或整段提示词。只返回客户端生成的诊断。
function remoteError(error, dsh) {
  if (error?.code === -32000 || /unauthenticated|sign in|auth.*required|log in/i.test(error?.message)) {
    return new AcpError(dsh ? '请在 DeepSeek Harness 中核对模型服务和授权后重连' : '需要登录，请在终端完成 agy login 后重新连接')
  }
  if (error?.code === -32601) return new AcpError('该版本不支持所需的 ACP 接口，请升级工具')
  return new AcpError('ACP 请求失败，请检查登录、模型可用性和剩余额度')
}

// Harness 以 [服务商, 模型] 的序列化结果区分同名模型，全程保留原值供 set_config_option 回传。
function harnessModel(value) {
  if (!validId(value) || value.length > 200) return
  try {
    const pair = JSON.parse(value)
    if (Array.isArray(pair) && pair.length === 2 && pair.every(x => typeof x === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/.test(x)) && JSON.stringify(pair) === value) return pair
  } catch { /* 协议值不是可识别的服务商与模型组合 */ }
}
function connect(child, { onText, onDenied, onTool, timeout = 30000, dsh = false } = {}) {
  let sequence = 0, session, pending, failure, cancelled = false, received = 0
  let chunks = [], bytes = 0, answer = ''
  function finish(err, value) {
    const request = pending
    pending = undefined
    if (!request) return
    clearTimeout(request.timer)
    if (err) request.reject(err)
    else request.resolve(value)
  }
  function fail(error) {
    failure ??= error
    finish(failure)
  }
  function send(msg) {
    if (!child.stdin.writable) throw new AcpError('ACP 连接已经关闭')
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  }
  function cancel() {
    if (cancelled) return
    cancelled = true
    if (pending?.method !== 'session/prompt') {
      fail(new AcpError('已取消连接'))
      return
    }
    try { send({ method: 'session/cancel', params: { sessionId: session } }) } catch (error) { fail(error) }
    if (pending) {
      clearTimeout(pending.timer)
      pending.timer = setTimeout(() => fail(new AcpError('停止未收到回执，原结果未知')), 3000)
    }
  }
  function request(method, params, ms = timeout, sent) {
    if (failure) throw failure
    check(!pending && !cancelled, '当前连接已关闭或正在处理请求')
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (method === 'session/prompt') cancel()
        fail(new AcpError('ACP 响应超时，请核实本轮结果'))
      }, ms)
      pending = { method, id, resolve, reject, timer }
      try {
        send({ id, method, params })
        sent?.()
      } catch (error) { fail(error) }
    })
  }
  function handle(frame) {
    const m = JSON.parse(decoder.decode(frame))
    check(m?.jsonrpc === '2.0' && !Array.isArray(m))
    if (!Object.hasOwn(m, 'method')) {
      check(pending && m.id === pending.id && Object.hasOwn(m,'result') !== Object.hasOwn(m,'error'))
      finish(Object.hasOwn(m, 'error') ? remoteError(m.error, dsh) : null, m.result)
      return
    }
    check(validId(m.method))
    const p = m.params
    const ours = session && pending?.method === 'session/prompt' && !cancelled && p?.sessionId === session
    if (Object.hasOwn(m,'id')) {
      check(validId(m.id) || Number.isSafeInteger(m.id))
      if (m.method === 'session/request_permission') {
        // 不将未知请求或其它会话的权限交给用户误批。只允许一次拒绝，绝不选择永久选项。
        const option = ours && Array.isArray(p.options) && p.options.find(o => o?.kind === 'reject_once' && validId(o.optionId))
        const reject = option && p.options.filter(o => o?.optionId === option.optionId).length === 1
        const outcome = reject ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' }
        send({ id: m.id, result: { outcome } })
        if (ours) onDenied?.()
      } else {
        send({ id: m.id, error: { code: -32601, message: 'Unsupported client capability' } })
      }
      return
    }
    if (m.method !== 'session/update' || !ours) return
    const u = p.update
    if (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') onTool?.()
    if (u?.sessionUpdate !== 'agent_message_chunk' || u.content?.type !== 'text') return
    check(typeof u.content.text === 'string' && answer.length + u.content.text.length <= MAX_TEXT, '回复过长，已断开连接')
    answer += u.content.text
    onText?.(answer)
  }
  child.stdout.on('data', data => {
    if (failure) return
    try {
      received += data.length
      check(received <= MAX_STREAM, 'ACP 输出超出上限')
      for (let start=0; start<data.length;) {
        const newline = data.indexOf(10, start)
        const part = data.subarray(start, newline < 0 ? data.length : newline)
        bytes += part.length
        check(bytes <= MAX_FRAME, 'ACP 单条消息过大')
        if (part.length) chunks.push(part)
        if (newline === -1) break
        if (bytes) {
          const frame = Buffer.concat(chunks, bytes)
          // 兼容 Windows 的 CRLF 空行，保留 JSON 消息本身的严格校验。
          if (bytes !== 1 || frame[0] !== 13) handle(frame)
        }
        chunks = []
        bytes = 0
        start = newline + 1
      }
    } catch (error) { fail(error instanceof AcpError ? error : new AcpError('ACP 消息损坏，已断开连接')) }
  })
  const lost = () => fail(new AcpError('ACP 连接中断，未收到完整回执'))
  child.stdin.on('error', lost)
  child.stdout.on('error', lost)
  child.stdout.on('end', lost)
  child.once('error', lost)
  child.once('close', lost)
  // 父程序已退出，孙进程却可能仍持有管道。只给正常缓冲区留一次排空机会。
  child.once('exit', () => setTimeout(lost, 250).unref())
  let closeSupported = false
  function defaultMode(reply) {
    const modes = [config(reply,'mode')?.currentValue, reply.modes?.currentModeId].filter(m => m != null)
    // Harness 0.3 通过 DSH_PERMISSION_MODE 配置，不声明 mode。若明确声明，只接受只读。
    if (dsh) return modes.every(m => m === 'read-only')
    return modes.length > 0 && modes.every(m => m === 'default')
  }
  async function open(cwd) {
    check(!sequence)
    const init = await request('initialize', { protocolVersion: 1, clientInfo: { name: 'Corvix', version: '1' }, clientCapabilities: {} })
    check(init?.protocolVersion === 1, '终端工具不支持 ACP v1')
    if (dsh) check(init.agentInfo?.name === 'deepseek-harness-acp', '未识别 DeepSeek Harness 的 ACP 服务')
    closeSupported = !!init.agentCapabilities?.sessionCapabilities?.close
    const s = await request('session/new', { cwd, mcpServers: [] })
    check(validId(s?.sessionId), '未取得 ACP 会话，检查工具登录状态')
    session = s.sessionId
    check(defaultMode(s), dsh ? 'DeepSeek Harness 没有进入只读模式' : '请将 Antigravity 权限模式调回 Default 后重连')
    const models = config(s, 'model')
    check(Array.isArray(models?.options), dsh ? '未能读取模型，请在 DeepSeek Harness 中配置模型服务' : '未能读取模型，请先使用 agy login 登录或更新工具')
    const values = models.options.flatMap(o => dsh && Array.isArray(o?.options) ? o.options.map(entry => entry?.value) : [o?.value])
    const ids = [...new Set(values.filter(v => dsh ? harnessModel(v) : validId(v) && /^[a-zA-Z0-9._:/-]{1,200}$/.test(v)))]
    check(ids.length, '当前登录未提供可用的模型')
    return { ids: ids.slice(0,20), current: models.currentValue }
  }
  async function prompt(model, catalog, text, submitted) {
    check(typeof text === 'string' && text.trim() && text.length <= 180000, '文字不能为空或过长')
    check(session && catalog.ids.includes(model), '模型已不可用，请重新读取模型')
    if (model !== catalog.current) {
      const s = await request('session/set_config_option', { sessionId: session, configId: 'model', value: model })
      check(config(s, 'model')?.currentValue === model && defaultMode(s),
        '工具没有确认所选模型或权限，未发送')
    }
    const reply = await request('session/prompt', { sessionId: session, prompt: [{ type: 'text', text }] }, 180000, submitted)
    if (cancelled && reply?.stopReason === 'cancelled') return { cancelled: true }
    check(!cancelled && reply?.stopReason === 'end_turn' && answer.trim(), '未收到完整的 ACP 结束回执')
    return { text: answer }
  }
  async function close() {
    if (session && closeSupported && !pending && !cancelled && !failure) {
      try { await request('session/close', { sessionId: session }, 1500) } catch { /* 关闭会话失败仍需关闭本轮进程 */ }
    }
    child.stdin.end()
  }
  return { open, prompt, close, cancel }
}
module.exports = { connect, AcpError, errorMessage, harnessModel }
