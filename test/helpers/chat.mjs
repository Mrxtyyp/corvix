// 项目对话测试的公用部分：回环模拟的模型服务，按收到的对话决定怎么回复。
import { randomUUID } from 'node:crypto'
import { chat, call } from './agent.mjs'
import { harness, makeRepo, mockReview, until } from './harness.mjs'

const isProbe = (b) => (b.tools ? b.tools.some((t) => t.function.name === 'echo_number') : b.messages.some((m) => String(m.content).includes('只回复两个字母')))
function probe(b) {
  if (!b.tools) return chat({ content: 'OK' })
  return chat(b.messages.some((m) => m.role === 'tool') ? { content: '收到 7' } : call('echo_number', { n: 7 }))
}
// node:test 按注册顺序执行 after，一项报错会跳过后面的清理。
// 先关闭服务以中断在途请求，再关调度器、删临时源仓库。等全部尝试后再报告错误。
function chatScope(t) {
  const hooks = []
  t.after(async () => {
    const errors = []
    for (const close of hooks) {
      try {
        await close()
      } catch (e) {
        errors.push(e)
      }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, '对话测试清理失败')
  })
  return { after: fn => hooks.push(fn) }
}

// answer(b, n)：b 是请求正文，n 是第几次对话请求（从 1 开始）。返回消息，或 { status, text }。
export async function openChat(t, answer, { env, repo, grant = true, extra = {} } = {}) {
  const scope = chatScope(t)
  const key = 'sk-chat-' + randomUUID()
  const seen = []
  const mock = await mockReview(scope, async (raw) => {
    const b = JSON.parse(raw)
    if (isProbe(b)) return { text: probe(b) }
    seen.push(b)
    const r = await answer(b, seen.length)
    return r?.status || r?.text || r?.sse ? r : { text: chat(r) }
  })
  const h = harness(scope, { env })
  if (repo === undefined) repo = makeRepo(scope)
  const w = h.launch()
  await w.ready()
  const save = (name, model, k = 'sk-more-' + randomUUID()) => w.command('settings', { action: 'save-profile', profile: { name, baseUrl: mock.base, model }, key: k })
  const check = async (id) => {
    await w.command('settings', { action: 'check-profile', profile: id, confirm: true })
    const p = () => w.data.settings.profiles.find((x) => x.id === id)
    await until(() => p().check && p().check.stage !== '检测中')
  }
  const use = (id) => w.command('settings', { action: 'set-role', role: 'executor', value: { kind: 'api', profile: id } })
  await save('模拟服务', 'chat-m', key)
  const id = w.data.settings.profiles[0].id
  await check(id)
  await use(id)
  await w.command('open-repo', { path: repo })
  await w.command('new', { item: 'chat', path: repo, ...extra })
  if (grant) await w.command('chat-grant', { bind: w.data.chatTarget.bind })
  return { key, mock, seen, h, w, repo, profile: id, save, check, use }
}
export const idle = (w) => until(() => w.task() && !w.task().op)
// 发一条消息并等这一轮结束。
export async function say(w, text, extra = {}) {
  await w.command('chat-send', { text, ...(extra.skills?.length ? { bind: w.data.chatTarget.bind } : {}), ...extra })
  await idle(w)
}
export const items = (w, kind) => w.data.chat.items.filter((x) => !kind || x.kind === kind)
export const roles = (b) => b.messages.map((m) => m.role[0]).join('')
export { call }
