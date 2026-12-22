// 项目对话的分步计划（A8c）。模型把计划写在 ```corvix-plan 代码块里，内容是 JSON；模型服务和 Codex 用同一种格式。
// 这里只解析和校验。计划要用户确认后才生效，解析不了就如实说明，不猜、不补。
const MAX_STEPS = 12
const FENCE = /```corvix-plan[^\S\n]*\n([\s\S]*?)```/

const PROMPT = [
  '- 任务较大时先给出分步计划，写在一个代码块里，格式如下（1 到 12 步，每步能单独验收，每步 1 到 10 条验收条件）：',
  '```corvix-plan',
  '{"steps":[{"title":"一句话标题","goal":"这一步要达到什么","conditions":["可以逐条核实的验收条件"]}]}',
  '```',
  '  用户可以修改计划，确认后会一步一步发给你。收到哪一步就只做哪一步，做完说明改了什么、怎么验证的。要调整计划时，重新给出还没做的步骤。',
].join('\n')

const line = (v, max) => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null)
// 返回 { steps } 或 { error }。conditions 统一成 [{ id, text }]，和任务的验收条件同一种形状。
function normalize(list) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_STEPS) return { error: `计划需要 1 到 ${MAX_STEPS} 步` }
  const steps = []
  for (const [i, s] of list.entries()) {
    const at = '第 ' + (i + 1) + ' 步'
    const title = line(s?.title, 80)
    const goal = line(s?.goal, 2000)
    if (!title) return { error: at + '缺标题，或标题超过 80 字' }
    if (!goal) return { error: at + '缺目标，或目标超过 2000 字' }
    if (!Array.isArray(s.conditions) || !s.conditions.length || s.conditions.length > 10) return { error: at + '需要 1 到 10 条验收条件' }
    const conditions = s.conditions.map((c) => line(typeof c === 'string' ? c : c?.text, 300))
    if (conditions.some((c) => !c)) return { error: at + '有空的验收条件，或某条超过 300 字' }
    steps.push({ title, goal, conditions: conditions.map((text, k) => ({ id: 'C' + (k + 1), text })) })
  }
  return { steps }
}
// 从一段回复里取出计划。没有计划返回 null；rest 是去掉代码块后的正文。
function extract(text) {
  const hit = FENCE.exec(String(text ?? ''))
  if (!hit) return null
  const rest = (text.slice(0, hit.index).trimEnd() + '\n\n' + text.slice(hit.index + hit[0].length).trimStart()).trim()
  try {
    return { rest, ...normalize(JSON.parse(hit[1])?.steps) }
  } catch {
    return { rest, error: '计划不是合法的 JSON' }
  }
}
// 开始某一步时发给模型的话。
function stepMessage(step, index, total) {
  return [
    `开始第 ${index} 步（共 ${total} 步）：${step.title}`,
    '',
    '目标：' + step.goal,
    '验收条件：',
    ...step.conditions.map((c) => c.id + '. ' + c.text),
    '',
    '只做这一步。做完说明改了哪些文件、怎么验证的，以及没做或没验证的部分。',
  ].join('\n')
}

module.exports = { PROMPT, MAX_STEPS, normalize, extract, stepMessage }
