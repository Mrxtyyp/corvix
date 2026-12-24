function succeeded(node, role, turn) {
  if (turn?.phase !== '正常退出') return false
  // 并行中的开发岗也只做检查，只有独立开发步骤需要交付凭据。
  if (node.kind === 'step' && role === 'dev') {
    const pin = turn.delivered
    return turn.kind === 'dev' && turn.verdict === '交付' &&
      typeof pin?.hash === 'string' && pin.hash.trim() !== '' &&
      Number.isSafeInteger(pin.version) && pin.version > 0
  }
  return turn.kind === 'check' && turn.verdict === '通过'
}

function progress(nodes, turns, approvals, round) {
  const latest = new Map()
  for (const turn of turns) {
    // 未消费的授权不能覆盖同岗已有结论。
    if (turn.round !== round || turn.skipped) continue
    const key = turn.node + ':' + turn.role
    const previous = latest.get(key)
    if (!previous || turn.seq > previous.seq) latest.set(key, turn)
  }
  const approved = new Set(approvals.filter(a => a.round === round).map(a => a.node))
  const byId = new Map(nodes.map(node => [node.id, node]))
  const results = new Map()

  function resolve(id) {
    if (results.has(id)) return results.get(id)
    const node = byId.get(id)
    function finish(status, pending = []) {
      const result = { id, status, pending }
      results.set(id, result)
      return result
    }

    // A17 已保证无环。先递归确认依赖，避免下游历史结论绕过前置条件。
    if (!node.needs.every(dep => resolve(dep).status === 'done')) return finish('blocked')
    if (node.kind === 'approval') return finish(approved.has(id) ? 'done' : 'approval')

    const records = node.roles.map(role => latest.get(id + ':' + role))
    if (records.some(t => t?.active)) return finish('running')
    if (records.some(t => t?.kind === 'check' && t.phase === '正常退出' && t.verdict === '返工')) {
      return finish('rework')
    }
    const pending = node.roles.filter((role, i) => !succeeded(node, role, records[i]))
    if (!pending.length) return finish('done')
    return finish(records.some(Boolean) ? 'retry' : 'ready', pending)
  }

  return nodes.map(node => resolve(node.id))
}

module.exports = { progress }
