import { analyze, type Role, type Workflow, type WorkflowNode } from './workflow-plan'

export const roleNames: Record<Role, string> = { analyst: '需求分析', dev: '开发', qa: '测试', arch: '架构' }
export const kindNames = { step: '顺序步骤', parallel: '并行分工', approval: '人工确认' } as const

export const examples: Workflow[] = [
  { version: 1, name: '常规研发', nodes: [
    { id: 'spec', title: '梳理需求', kind: 'step', roles: ['analyst'], needs: [] },
    { id: 'code', title: '实现功能', kind: 'step', roles: ['dev'], needs: ['spec'] },
    { id: 'review', title: '测试与架构复核', kind: 'parallel', roles: ['qa', 'arch'], needs: ['code'] },
    { id: 'docs', title: '整理交付说明', kind: 'step', roles: ['analyst'], needs: ['code'] },
    { id: 'accept', title: '确认交付', kind: 'approval', roles: [], needs: ['review', 'docs'] },
  ] },
  { version: 1, name: '缺陷修复', nodes: [
    { id: 'repro', title: '复现问题', kind: 'step', roles: ['qa'], needs: [] },
    { id: 'scope', title: '确认修复范围', kind: 'approval', roles: [], needs: ['repro'] },
    { id: 'fix', title: '修复缺陷', kind: 'step', roles: ['dev'], needs: ['scope'] },
    { id: 'verify', title: '回归与影响评估', kind: 'parallel', roles: ['qa', 'arch'], needs: ['fix'] },
    { id: 'accept', title: '确认修复', kind: 'approval', roles: [], needs: ['verify'] },
  ] },
]

export function blank(name: string): Workflow {
  return { version: 1, name, nodes: [
    { id: 'start', kind: 'step', title: '分析任务', roles: ['analyst'], needs: [] },
    { id: 'end', kind: 'approval', title: '确认结果', roles: [], needs: ['start'] },
  ] }
}

// 插入串行步骤时保留原有汇合关系。选中出口时插到确认之前，不会自动放行出口。
export function insert(nodes: WorkflowNode[], selected: WorkflowNode): WorkflowNode[] {
  const before = !nodes.some((n) => n.needs.includes(selected.id)) && selected.kind === 'approval'
  const at = nodes.indexOf(selected) + (before ? 0 : 1)
  let index = 1
  while (nodes.some((n) => n.id === 's' + index)) index++
  const step: WorkflowNode = { id: 's' + index, title: '新步骤 ' + index, kind: 'step', roles: ['dev'],
    needs: before ? selected.needs : [selected.id] }
  const next = nodes.map((n) => {
    if (before) return n === selected ? { ...n, needs: [step.id] } : n
    return { ...n, needs: n.needs.map((id) => id === selected.id ? step.id : id) }
  })
  next.splice(at, 0, step)
  return next
}

// 删除只撤掉指向该节点的边，绝不推断用户希望绕过哪一个前置条件。
export const withoutNode = (nodes: WorkflowNode[], id: string) =>
  nodes.filter((n) => n.id !== id).map((n) => ({ ...n, needs: n.needs.filter((x) => x !== id) }))

const key = 'corvix.workflow.v1'
const maxItems = 24
export const labelLimit = 36
export type Library = { items: Workflow[]; raw: string | null; error?: string }
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>

// 这里仅保存短标签和结构。禁止把路径、指令正文或明显的凭据当作名称写入本地模板。
const validLabel = (name: string) => name.length <= labelLimit && !!name.trim() &&
  /^[\p{L}\p{N} _·.（）()—、-]+$/u.test(name) &&
  !/(?:\bsk-|gh[pousr]_|github_pat_|bearer |[a-zA-Z0-9_-]{24})/i.test(name)
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
export const taken = (name: string, items: Workflow[]) => [...examples, ...items].some((x) => sameName(x.name, name))
export function unused(base: string, items: Workflow[], copy = false) {
  const prefix = base.slice(0, copy ? 26 : 30).replace(/[\ud800-\udbff]$/, '').trimEnd()
  const root = copy ? prefix + ' 副本' : prefix
  let name = root
  for (let i = 2; taken(name, items); i++) name = root + ' ' + i
  return name
}

// 编辑中的草稿已有固定结构，允许并列呈现全部名称问题。读取存储时仍先检查未知数据的结构。
export function analyzeDraft(draft: Workflow) {
  const result = analyze(draft)
  const hint = '请使用简短名称，不填路径、密钥或指令。'
  // 长度问题已由 analyze 报出，避免同一处再提示一次。
  const illegal = (value: string) => value.length <= labelLimit && !!value.trim() && !validLabel(value)
  if (illegal(draft.name)) result.issues.push({ message: '模板名称 · ' + hint })
  for (const node of draft.nodes) {
    if (illegal(node.title)) result.issues.push({ node: node.id, message: hint })
  }
  if (result.issues.length) result.levels = []
  return result
}

function validTemplate(item: Workflow) {
  return analyze(item).issues.length === 0 && validLabel(item.name) && item.nodes.every((n) => validLabel(n.title))
}

export function readLibrary(storage?: StoragePort): Library {
  try {
    const raw = (storage ?? window.localStorage).getItem(key)
    if (raw === null) return { raw, items: [] }
    if (raw.length > 512000) throw new Error()
    const items = JSON.parse(raw)
    if (!Array.isArray(items) || items.length > maxItems ||
      items.some((item, i) => !validTemplate(item) || taken(item.name, items.slice(0, i)))) throw new Error()
    return { raw, items }
  } catch {
    return { raw: null, items: [], error: '无法读取本地模板，已保护原数据。仍可编辑示例和预览。' }
  }
}

// 个人模板只在明确保存或删除时重写。若另一窗口已修改，保留原数据和本次编辑。
export function updateLibrary(previous: Library, original: string | null, draft: Workflow | null, storage?: StoragePort): Library {
  if (previous.error) throw new Error(previous.error)
  const items = [...previous.items]
  const index = original === null ? items.length : items.findIndex((item) => item.name === original)
  if (index < 0 || (!draft && original === null)) throw new Error('未找到个人模板')
  if (draft) {
    if (!validTemplate(draft)) throw new Error('请检查依赖和名称。名称只用简短文字，不要填写路径、密钥或指令。')
    if (taken(draft.name, items.filter((_, i) => i !== index))) throw new Error('模板名称已存在，请换个名称')
    if (index >= maxItems) throw new Error('最多保存 24 个个人模板')
    items[index] = draft
  } else items.splice(index, 1)
  const raw = JSON.stringify(items)
  try {
    const target = storage ?? window.localStorage
    if (target.getItem(key) !== previous.raw) throw new Error()
    target.setItem(key, raw)
  } catch {
    throw new Error('本地存储不可用或模板已变更。编辑仍保留，请检查存储或重新打开流程模板。')
  }
  return { raw, items }
}
