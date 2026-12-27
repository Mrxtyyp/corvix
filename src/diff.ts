// 差异正文的行：显示、计数、默认展开都用这一份，免得各算各的。
export type DiffLine = [text: string, kind: '' | 'meta' | 'hunk' | 'add' | 'del']
// 逐行归类。文件头（diff --git 到第一个 @@ 之间）里的 ---、+++ 不是增删；正文里以 --、++ 开头的内容仍算增删。
// 结尾的换行只是分隔符，不另算一行。
function visitLines(text: string, visit: (line: string, kind: DiffLine[1]) => void) {
  let head = false
  let start = 0
  while (start < text.length) {
    const end = text.indexOf('\n', start)
    const line = end < 0 ? text.slice(start) : text.slice(start, end)
    if (line.startsWith('diff --git ')) head = true
    else if (line.startsWith('@@')) head = false
    visit(line, head ? 'meta' : line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '')
    if (end < 0) break
    start = end + 1
  }
}
export function diffLines(text = ''): DiffLine[] {
  const result: DiffLine[] = []
  visitLines(text, (line, kind) => result.push([line, kind]))
  return result
}
// 显示时去掉每个文件开头重复的几行：文件名上面已经写了。新增、删除、改名、改权限的说明留着。
export const shown = (lines: DiffLine[]): DiffLine[] => lines.filter(([line, kind]) => kind !== 'meta' || !/^(diff --git |index |--- |\+\+\+ )/.test(line))
// 加了几行、删了几行。
export function lineCount(text = ''): string {
  // 概况和折叠摘要只计数，无需为每一行分配文本和类型数组。
  let add = 0
  let del = 0
  visitLines(text, (_, kind) => {
    if (kind === 'add') add++
    if (kind === 'del') del++
  })
  return [add && '+' + add, del && '−' + del].filter(Boolean).join(' ')
}
// 从上往下默认展开，累计不超过 limit 行；超过之后的都收起，免得大改动一次渲染太多。
export function openFirst(list: [key: string, text: string][], limit = 400): Set<string> {
  const keys = new Set<string>()
  let total = 0
  for (const [key, text] of list) {
    // 只需知道是否超出展开行数。末尾的换行不再单算一行。
    let start = 0
    while (start < text.length) {
      if (++total > limit) return keys
      const end = text.indexOf('\n', start)
      if (end === -1) break
      start = end + 1
    }
    keys.add(key)
  }
  return keys
}
