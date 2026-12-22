export type Run = { text: string; result: string; ok: boolean }
// 执行记录里命令结束的那一行：内置智能体写“命令结束”并带秒数，Codex 写“完成/失败/结束”。读文件、改文件不算命令。
export function finished(kind?: string, title = ''): Run | null {
  const m = kind === 'command' ? /^命令(?:完成|失败|结束) · 退出码 ([^\s（]+)(（.*?）)? · (?:[\d.]+ 秒 · )?([\s\S]+)$/.exec(title) : null
  if (!m) return null
  const ok = m[1] === '0' && !m[2]
  return { text: m[3], result: (m[1] === '0' ? '正常' : /^\d+$/.test(m[1]) ? '退出码 ' + m[1] : '没有结果') + (m[2] ?? ''), ok }
}
