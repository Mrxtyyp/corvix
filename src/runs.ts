// 从执行记录和对话里找出运行过的命令。对话里的参数来自模型，可能是任何形状，不能直接当成对象用。
import type { ChatItem } from './model'
export type Run = { text: string; result: string; ok: boolean }

// 从 JSON 文本里取一个字符串字段；文本可能被截断，所以不整体解析。
export function field(json: string, name: string): string {
  const m = new RegExp('"' + name + '"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|-?\\d+)').exec(json)
  if (!m) return ''
  try {
    return String(JSON.parse(m[1]))
  } catch {
    return ''
  }
}
// run_command 的参数写成一行命令。形状不对返回空；超长被截断的只写程序名。
export function commandText(json: string): string {
  let a: unknown
  try {
    a = JSON.parse(json)
  } catch {
    const cmd = field(json, 'cmd')
    return cmd && cmd + ' …'
  }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return ''
  const { cmd, args } = a as { cmd?: unknown; args?: unknown }
  if (typeof cmd !== 'string' || !cmd || (args != null && !Array.isArray(args))) return ''
  // 与执行记录保持相同的转换方式。参数里也可能有无法转成字符串的对象。
  try {
    return [cmd, ...((args as unknown[] | undefined) ?? []).map(String)].join(' ')
  } catch {
    return ''
  }
}
// 工具结果按“属于哪条回复 + 调用编号”配对：有的模型每条回复都从同一个编号重新开始。
export function pairResults(items: ChatItem[]): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>()
  let owner = ''
  for (const x of items) {
    if (x.kind === 'assistant') owner = x.id
    else if (x.kind === 'tool' && owner && !out.has(owner + ' ' + x.call)) out.set(owner + ' ' + x.call, x.text)
  }
  return out
}
// 一条命令的结果。没有运行（被拒绝、参数无效、没启动、还没结果）返回 null。
function ended(r?: string): Omit<Run, 'text'> | null {
  if (r == null || /^\{"(rejected|halted|error)":/.test(r) || /"notStarted":true/.test(r)) return null
  if (/^\{"interrupted":true/.test(r)) return { result: '结果未知', ok: false }
  if (/"timedOut":true/.test(r)) return { result: '超时', ok: false }
  const code = /"code":(\d+)/.exec(r)?.[1]
  return { result: code === '0' ? '正常' : code ? '退出码 ' + code : '结果未知', ok: code === '0' }
}
// 对话里真正运行过的命令：内置智能体的在工具调用里，Codex 的在步骤里。
export function chatRuns(items: ChatItem[]): Run[] {
  const results = pairResults(items)
  return items.flatMap((x) => {
    if (x.kind === 'step' && x.name === 'command') return [{ text: x.title ?? '', result: x.exit == null ? '结果未知' : x.exit ? '退出码 ' + x.exit : '正常', ok: x.exit === 0 }]
    return (x.calls ?? []).flatMap((c) => {
      const end = c.name === 'run_command' ? ended(results.get(x.id + ' ' + c.id)) : null
      const text = end && commandText(c.args)
      return end && text ? [{ text, ...end }] : []
    })
  })
}
// 单个任务的执行记录里，命令结束的那一行：内置智能体写“命令结束”并带秒数，Codex 写“完成/失败/结束”。读文件、改文件不算命令。
export function finished(kind?: string, title = ''): Run | null {
  const m = kind === 'command' ? /^命令(?:完成|失败|结束) · 退出码 ([^\s（]+)(（.*?）)? · (?:[\d.]+ 秒 · )?([\s\S]+)$/.exec(title) : null
  if (!m) return null
  const why = m[2]?.slice(1, -1)
  const result = m[1] === '0' ? '正常' : /^\d+$/.test(m[1]) ? '退出码 ' + m[1] : ''
  return { text: m[3], result: [result, why].filter(Boolean).join('，') || '结果未知', ok: m[1] === '0' && !why }
}
// Codex 用登录 shell 包了一层，界面上只显示里面的命令；解不开的原样显示。写法和 runtime/codex-chat-runner.cjs 的 plain 一致。
export function unwrap(command: string): string {
  const m = /^\/bin\/(?:zsh|bash|sh) -lc (?:'([^']*)'|"((?:[^"\\]|\\.)*)")$/s.exec(command)
  return m ? (m[1] ?? m[2].replace(/\\(["\\$`])/g, '$1')) : command
}
// 连着三条以上的设置变更（换模型、同意接收方、切权限）合成一组。只认明确标记过的：别的提醒、报错和没有标记的旧记录都单独显示。
// keep 的那条后面还要跟别的内容，也单独留着。
export function foldNotes(items: ChatItem[], keep: (x: ChatItem) => boolean = () => false): ChatItem[][] {
  const out: ChatItem[][] = []
  const plain = (x: ChatItem) => x.kind === 'note' && !!x.setup && !x.tone && !keep(x)
  for (let i = 0; i < items.length; ) {
    let j = i
    while (j < items.length && plain(items[j])) j++
    if (j - i >= 3) out.push(items.slice(i, j))
    else for (const x of items.slice(i, Math.max(j, i + 1))) out.push([x])
    i = Math.max(j, i + 1)
  }
  return out
}
