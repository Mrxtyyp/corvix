// F20 固定事件发生器。只核对示范参数，不查找或调用外部 CLI。
const [scenario, tools, list, flag, resume] = process.argv.slice(2)
if (tools !== '--tools' || list !== '') throw Error('样例只接受空工具列表')
if (flag !== undefined && (flag !== '--resume' || !resume)) throw Error('缺少会话号')

function emit(event) {
  console.log(JSON.stringify({ session_id: 'demo-order', ...event }))
}

emit({ type: 'system', subtype: 'init' })
if (scenario === 'wait') {
  // 等待测试方主动停止，超时后也会自行退出。
  setTimeout(() => { process.exitCode = 3 }, 15000)
} else {
  const text = resume ? '请提供虚构订单。' : '未提供订单。'
  const content = [{ type: 'text', text }]
  if (scenario === 'tool') content.push({ type: 'tool_use', name: 'Read' })
  if (scenario === 'overflow') content.push({ type: 'text', text: 'x'.repeat(20000) })
  emit({
    type: 'assistant',
    session_id: scenario === 'mixed' ? 'other' : 'demo-order',
    message: { content },
  })
  if (scenario !== 'missing') {
    emit({ type: 'result', is_error: false, permission_denials: scenario === 'denied' ? [{ tool_name: 'Read' }] : [] })
  }
  if (scenario === 'failed') process.exitCode = 2
}
