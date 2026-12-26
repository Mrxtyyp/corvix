// 对话步骤和概况共用同一份判断。null 表示没有启动或还没收到结果。
type Status = { result: string; ok: boolean }

function exitStatus(code?: number | null): Status {
  return { result: code === 0 ? '正常' : code == null ? '结果未知' : '退出码 ' + code, ok: code === 0 }
}

export function agentCommand(r?: string): Status | null {
  // 长输出可能截断，状态字段在 stdout、stderr 之前。启动失败的结果以 code:null 开头。
  if (r == null || /^\{"(rejected|halted|error)":/.test(r) || /"notStarted":true/.test(r) || /^\{"code":null,"error":/.test(r)) return null
  if (/^\{"interrupted":true/.test(r)) return { result: '结果未知', ok: false }
  if (/"timedOut":true/.test(r)) return { result: '超时', ok: false }
  if (/"groupGone":false/.test(r)) return { result: '待核实', ok: false }
  const code = /"code":(\d+)/.exec(r)?.[1]
  return exitStatus(code == null ? null : Number(code))
}

export function codexCommand(status?: string, exit?: number | null): Status | null {
  if (status === 'declined' || status === 'inProgress') return null
  if (status === 'interrupted') return { result: '已中断', ok: false }
  if (status === 'failed' && !exit) return { result: '失败', ok: false }
  if (status != null && status !== 'completed' && status !== 'failed') return { result: '结果未知', ok: false }
  return exitStatus(exit)
}
