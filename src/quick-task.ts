import type { AgentProfile, Job } from './model'
import type { Workflow } from './workflow-plan'
import { examples } from './workflow-library'

export const quickPlans: Workflow[] = [
  { version: 1, name: '快速研发', nodes: [
    { id: 'build', title: '实现需求', kind: 'step', roles: ['dev'], needs: [] },
    { id: 'review', title: '测试与架构复核', kind: 'parallel', roles: ['qa', 'arch'], needs: ['build'] },
    { id: 'accept', title: '确认交付', kind: 'approval', roles: [], needs: ['review'] },
  ] },
  examples[1],
  { version: 1, name: '只读复核', nodes: [
    { id: 'review', title: '测试与架构复核', kind: 'parallel', roles: ['qa', 'arch'], needs: [] },
    { id: 'accept', title: '确认结论', kind: 'approval', roles: [], needs: ['review'] },
  ] },
]

// 三个创建入口都保留原始输入。先提示超限，再由用户缩短，避免漏掉末尾的只读要求。
export function teamLimits(title: string, goal: string, checks: string[], note = '') {
  const issues = {
    title: title.length > 80 && '任务名称最多 80 字',
    goal: goal.length > 2000 && '需求最多 2000 字',
    checks: (checks.length > 10 || checks.some(c => c.length > 300)) && '验收条件最多 10 条，每条最多 300 字',
    note: note.length > 1000 && '约束与参考文件最多 1000 字',
  }
  return {
    message: Object.values(issues).filter(Boolean).join('，'),
    field: (key: keyof typeof issues) => issues[key] ? { 'aria-invalid': true, 'aria-describedby': 'team-limit' } : {},
  }
}

// 只在本机建议。否定写入的要求优先；意图不明确时先只读。
export function suggestFlow(goal: string) {
  const readOnly = /只读|(?:只|仅)(?:做|需)?(?:看|查|检查|审查|复核|分析|评估|查看|测试|调研)|(?:不|别|禁止|无需|暂缓).{0,6}(?:改|写|动|修|开发|实施|新增|添加)|read[ -]?only|(?:do not|don't|never) (?:edit|write|change|modify)/i
  const inquiry = /^(?:(?:请|帮我|麻烦|你|先|给我|please)\s*)*(?:看看|看下|检查|排查|分析|审查|复核|评估|调研|如何|怎么|review\b|check\b|inspect\b|audit\b)|是否|有没有|支持吗/i
  if (readOnly.test(goal) || inquiry.test(goal.trim())) return quickPlans[2]
  if (/修复|修正|解决.{0,12}(?:错误|故障|崩溃|异常)|\bfix\b/i.test(goal)) return quickPlans[1]
  if (/新增|添加|增加|实现|开发|改造|优化|改成|改为|补充|\b(?:add|implement|build)\b/i.test(goal)) return quickPlans[0]
  return quickPlans[2]
}

export function suggestTitle(goal: string) {
  const first = goal.trim().split(/[。！？\r\n]/)[0].trim() || goal.trim()
  return first.length > 48 ? first.slice(0, 47).replace(/[\ud800-\udbff]$/, '') + '…' : first
}

export const usable = (a: AgentProfile) => a.enabled && (!a.directory || !a.plain) &&
  (a.executor?.kind === 'api' || a.executor?.tool === 'codex')
const names = { analyst: /分析|产品|需求|analyst/i, qa: /测试|\bqa\b/i, dev: /开发|程序员|developer/i, arch: /架构|复核|architect/i }
export const roleOrder: Job[] = ['dev', 'analyst', 'qa', 'arch']

export function recommend(roles: Job[], list: AgentProfile[], picked: Partial<Record<Job, string>> = {}) {
  const available = list.filter(usable)
  const chosen: Partial<Record<Job, string>> = {}
  for (const r of roles) if (picked[r] !== undefined) chosen[r] = picked[r]
  // 项目不明确时，不能让先被推荐的测试岗反过来决定开发仓库。
  const waitForProject = roles.includes('dev') && !available.some((a) => a.id === chosen.dev && a.directory) &&
    new Set(available.filter((a) => a.access === 'write').map((a) => a.directory)).size > 1
  let dir = available.find((a) => a.directory && Object.values(chosen).includes(a.id))?.directory
  for (const r of roles) {
    if (chosen[r] !== undefined) continue
    if (waitForProject && r === 'dev') continue
    const free = available.filter((a) => !Object.values(chosen).includes(a.id) &&
      (!a.directory || (!waitForProject && (!dir || a.directory === dir))))
    const matches = free.filter((a) => names[r].test(a.name))
    const agent = r === 'dev'
      ? matches.find((a) => a.access === 'write' && !names.qa.test(a.name)) ??
        free.find((a) => a.access === 'write' && !names.qa.test(a.name) && !names.arch.test(a.name)) ??
        matches.find((a) => !names.qa.test(a.name))
      : matches[0]
    if (agent) {
      chosen[r] = agent.id
      if (agent.directory) dir = agent.directory
    }
  }
  return chosen
}
