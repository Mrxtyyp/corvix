export type Role = 'analyst' | 'dev' | 'qa' | 'arch'
export type WorkflowNode = {
  id: string
  title: string
  kind: 'step' | 'parallel' | 'approval'
  roles: Role[]
  needs: string[]
}
export type Workflow = { version: 1; name: string; nodes: WorkflowNode[] }

type Issue = { node?: string; message: string }
const roles = new Set<Role>(['analyst', 'dev', 'qa', 'arch'])
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(id)
const validText = (s: unknown) => typeof s === 'string' && s.length <= 36 && s.trim() !== '' && !/\p{Cc}/u.test(s)

// 只读取 JSON 数据字段，避免在校验过程中执行访问器。
function dataField(value: object, key: string) {
  const field = Object.getOwnPropertyDescriptor(value, key)
  return field?.enumerable && 'value' in field
}

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return (proto === Object.prototype || proto === null) &&
    Reflect.ownKeys(value).length === keys.length && keys.every(key => dataField(value, key))
}

function list(value: unknown, max: number): value is unknown[] {
  // 只接受当前上下文的普通 JSON 数组，避免调用输入自行替换的迭代方法。
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > max || Reflect.ownKeys(value).length !== value.length + 1) return false
  for (let i = 0; i < value.length; i++) {
    if (!dataField(value, String(i))) return false
  }
  return true
}

export function analyze(input: unknown): { levels: string[][]; issues: Issue[] } {
  const issues: Issue[] = []
  const invalid = { levels: [], issues }
  if (!record(input, ['version', 'name', 'nodes'])) {
    issues.push({ message: '流程必须且只能包含 version、name、nodes' })
    return invalid
  }
  if (input.version !== 1) issues.push({ message: '流程版本必须为 1' })
  if (!validText(input.name)) issues.push({ message: '流程名称须为 1 至 36 个字符，不能全为空白或含控制符' })
  if (!list(input.nodes, 16) || !input.nodes.length) {
    issues.push({ message: '流程须包含 1 至 16 个节点' })
    return invalid
  }

  const graph = new Map<string, string[]>()
  const work = new Set<string>()
  for (const [index, item] of input.nodes.entries()) {
    if (!record(item, ['id', 'title', 'kind', 'roles', 'needs'])) {
      const id: unknown = item && typeof item === 'object' ? Object.getOwnPropertyDescriptor(item, 'id')?.value : undefined
      issues.push({ ...(typeof id === 'string' && { node: id }), message: `第 ${index + 1} 个节点字段缺失或多余` })
      continue
    }
    const { id, title, kind, roles: assigned, needs } = item
    function report(message: string) {
      issues.push(typeof id === 'string' ? { node: id, message } : { message: `第 ${index + 1} 个节点：${message}` })
    }
    if (!validId(id)) {
      report('节点 ID 须以英文字母开头，限 1 至 32 位字母、数字、下划线或连字符')
      continue
    }
    if (graph.has(id)) report('节点 ID 重复')
    if (!validText(title)) report('标题须为 1 至 36 个字符，不能全为空白或含控制符')
    if (kind !== 'step' && kind !== 'parallel' && kind !== 'approval') report('节点类型无效')
    if (kind === 'step' || kind === 'parallel') work.add(id)
    if (!list(assigned, roles.size) || !assigned.every(role => roles.has(role as Role))) report('岗位列表无效')
    else if (new Set(assigned).size !== assigned.length) report('岗位不能重复')
    else if (kind === 'step' && assigned.length !== 1) report('工作步骤须指定一个岗位')
    else if (kind === 'parallel' && assigned.length < 2) report('并行步骤须指定至少两个不同岗位')
    else if (kind === 'approval' && assigned.length) report('人工确认由负责人执行，岗位须为空')

    if (!list(needs, 16) || !needs.every(validId)) report('前置节点列表或 ID 无效')
    else {
      if (new Set(needs).size !== needs.length) report('前置节点重复')
      graph.set(id, needs)
    }
  }
  // 即使名称、岗位尚未填好，只要依赖图完整，也应一次指出断链、成环和出口问题。
  if (graph.size !== input.nodes.length) return invalid
  if (!work.size) issues.push({ message: '至少需要一个工作步骤或并行步骤' })

  const used = new Set<string>()
  for (const [node, needs] of graph) {
    for (const dep of needs) {
      if (!graph.has(dep)) issues.push({ node, message: `前置节点 ${dep} 不存在` })
      used.add(dep)
    }
  }
  for (const node of work) {
    if (!used.has(node)) issues.push({ node, message: '流程终点必须是人工确认' })
  }

  // 最多 16 个节点，逐点检查能否沿依赖回到自身，避免把环的下游算入环中。
  for (const [node, needs] of graph) {
    const seen = new Set<string>()
    function reachesStart(id: string): boolean {
      if (id === node) return true
      if (seen.has(id)) return false
      seen.add(id)
      return graph.get(id)?.some(reachesStart) ?? false
    }
    if (needs.some(reachesStart)) issues.push({ node, message: '存在循环依赖' })
  }
  if (issues.length) return invalid

  // 整层选完再标记完成，保证汇合点等到所有上游完成，且同层保持输入顺序。
  const levels: string[][] = []
  const done = new Set<string>()
  while (done.size < graph.size) {
    const level: string[] = []
    for (const [id, needs] of graph) {
      if (!done.has(id) && needs.every(dep => done.has(dep))) level.push(id)
    }
    levels.push(level)
    for (const id of level) done.add(id)
  }
  return { levels, issues }
}
