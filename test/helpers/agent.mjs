// 内置智能体测试的公用部分：回环模拟的模型服务按脚本发起工具调用，不调用真实服务。
import { randomUUID } from 'node:crypto'
import { harness, makeRepo, mockReview, newTask, until } from './harness.mjs'

export const chat = (message) =>
  JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } })
export const call = (name, args) => ({ content: null, tool_calls: [{ id: 'call-' + name + '-' + randomUUID().slice(0, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] })

// 同一个模拟服务既回答远程检测（echo_number），也按脚本扮演智能体。
export function service(script, { tools = true } = {}) {
  return (body) => {
    const b = JSON.parse(body)
    if (!b.tools) return { text: chat({ content: 'OK' }) }
    if (b.tools.some((t) => t.function.name === 'echo_number')) {
      if (!tools) return { text: chat({ content: '我不会调用工具' }) }
      if (b.messages.some((m) => m.role === 'tool')) return { text: chat({ content: '收到 7' }) }
      return { text: chat(call('echo_number', { n: 7 })) }
    }
    const turn = b.messages.filter((m) => m.role === 'assistant').length
    return { text: chat(script[turn] ?? call('finish', { summary: '脚本结束' })) }
  }
}

export async function setup(t, script, opts = {}) {
  const key = 'sk-agent-' + randomUUID()
  const mock = await mockReview(t, opts.wrap ? opts.wrap(service(script, opts)) : service(script, opts))
  const repo = makeRepo(t)
  const h = harness(t, { env: opts.env ?? {} })
  const w = h.launch()
  await newTask(w, repo)
  await w.command('settings', { action: 'save-profile', profile: { name: '模拟服务', baseUrl: mock.base, model: 'agent-m' }, key })
  const id = w.data.settings.profiles[0].id
  await w.command('settings', { action: 'check-profile', profile: id, confirm: true })
  await until(() => w.data.settings.profiles[0].check && w.data.settings.profiles[0].check.stage !== '检测中')
  await w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'api', profile: id } })
  return { key, mock, h, w, repo }
}
export const agentRequests = (mock) => mock.requests.filter((r) => !r.body.includes('echo_number') && r.body.includes('"tools"')).map((r) => r.body)

export async function start(t, script, opts) {
  const ctx = await setup(t, script, opts)
  await ctx.w.command('preview', { item: 'implement' })
  await ctx.w.command('approve')
  return ctx
}
export const waitPending = (w, kind) => until(() => w.task().op?.pending?.kind === kind)
export const decideOn = (w, decision) => w.command('agent-decide', { pending: w.task().op.pending.id, decision })
export const toolResults = (mock) => agentRequests(mock).flatMap((b) => JSON.parse(b).messages.filter((m) => m.role === 'tool').map((m) => m.content))
