// 需求梳理与任务派发是两次独立许可。这里没有工作树、工具调用或任务创建能力。
const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { requireThat: guard } = require('./repository.cjs')
const { receive } = require('./handoff.cjs')
const { request, answers } = require('./handoff-packet.cjs')
const { OFFICIAL, modelEndpoint } = require('./official-site.cjs')

const prompts = {
  discuss: '仅讨论需求，提出最多三条需要用户明确的问题。不要输出计划、命令或操作结论。',
  suggest: '提炼最多五条可验证的验收条件，每行一条，每条不超过 200 字。不要分配权限、执行任务或给出验收结论。',
}
const unknown = '上一次建议请求的结果未知，可能已计费。请先核对服务商账单或官方积分流水。'

function create({ root, roster, destination, unsafe, finish, source }) {
  const file = path.join(root, 'plan-advice.pending')
  const lifetime = new AbortController()
  let active
  let pending
  let state
  // 写入一次性标识后才允许外发。重启不恢复正文、预览或任何发送许可。
  try {
    const stat = fs.lstatSync(file)
    guard(stat.isFile() && stat.size === 36, '记录异常')
    const id = fs.readFileSync(file, 'utf8')
    guard(/^[a-f0-9-]{36}$/.test(id), '记录异常')
    state = { id, status: 'unknown', error: unknown }
  } catch (error) {
    if (error.code !== 'ENOENT') state = { status: 'blocked', error: '无法核实上次规划记录。请检查本机数据目录。' }
  }
  function clear(id) {
    guard(id && fs.readFileSync(file, 'utf8') === id, '请求记录已变化，请重开核实')
    fs.unlinkSync(file)
  }
  function resolve(input, send) {
    const { agentId, agentRev, mode, goal } = input
    const agent = roster.checked(agentId, agentRev)
    guard(agent.enabled && agent.executor?.kind === 'api', '请选择启用的文字模型岗位')
    guard(typeof mode === 'string' && Object.hasOwn(prompts, mode), '规划方式无效')
    guard(typeof goal === 'string' && goal.trim() && goal.length <= 2000, '请输入不超过 2000 字的需求')
    const target = destination(agent.executor, send)
    guard(target.ok, target.reason)
    let body
    try {
      body = request(target.model, prompts[mode] + '\n岗位说明：\n' + agent.prompt, goal, unsafe, [], { planning: true })
    } catch (cause) {
      // 与交接共用防泄露校验，提示用户如何保留本机计划并修改外发材料。
      const part = cause.field === 'prompt' ? '岗位提示词' : '需求或模型名称'
      throw new Error('规划材料无法发送。请检查' + part + '，移除敏感内容或路径，改用编号列表，将分隔斜杠改为“或”。仍可在本机编辑。', { cause })
    }
    const official = modelEndpoint(target.baseUrl, OFFICIAL)
    const detail = { agent: agent.name, service: target.name, host: target.host, baseUrl: target.baseUrl,
      model: target.model, body, billing: official ? 'Corvix 官方积分' : '自备 API' }
    guard(!unsafe(JSON.stringify(detail)), '规划材料包含敏感信息')
    const signature = JSON.stringify([source(input.source), agentId, agentRev, mode, target.bind, detail])
    return { target, detail, signature }
  }
  function invalidate() {
    if (pending) state = { ...pending.identity, status: 'expired', error: '需求来源、岗位或服务已变化，请重新预览。' }
    pending = undefined
  }
  function valid() {
    if (!pending) return false
    try {
      return Date.now() < pending.until && pending.signature === resolve(pending.input, false).signature
    } catch { return false }
  }
  function view() {
    if (pending && !valid()) invalidate()
    return state
  }
  function done(job, result) {
    if (active !== job) return
    active = undefined
    const { id } = job.identity
    state = { id, status: 'unknown', error: unknown }
    if (result.status === 'unknown') return
    try { clear(id) } catch { return }
    let unchanged = false
    try { unchanged = resolve(job.input, false).signature === job.signature } catch { /* 接收方失效后禁止采用回复 */ }
    if (!unchanged) {
      state = { ...job.identity, status: 'expired', usage: result.usage, error: '请求已发出，但来源或接收方已变化。请核对费用，不采用本次回复。' }
      return
    }
    state = { ...job.identity, status: result.status, summary: result.summary, usage: result.usage,
      error: result.error && '建议请求未成功，请核对服务和费用后再试。' }
  }
  function action(req) {
    const { action, preview } = req
    if (action === 'acknowledge') {
      guard(state?.status === 'unknown' && state.id === preview && req.confirm === true, '待核实记录已变化')
      clear(state.id)
      state = undefined
      return
    }
    if (action === 'cancel') {
      // 关闭编辑器可能早于预览回执。只撤销该次预览，不触碰已提交或结果待核实的请求。
      if (pending && pending.identity.scope === req.scope && (!preview || pending.identity.id === preview)) {
        pending = undefined
        state = undefined
      }
      return
    }
    guard(!active && !['blocked', 'unknown'].includes(state?.status), '请先核实上一笔建议请求')
    if (action === 'preview') {
      pending = undefined
      state = undefined
      guard(typeof req.scope === 'string' && /^[a-f0-9-]{36}$/.test(req.scope), '无效的预览来源')
      const input = { source: req.source, agentId: req.agentId, agentRev: req.agentRev, mode: req.mode, goal: req.goal }
      const { detail, signature } = resolve(input, false)
      const identity = { id: randomUUID(), scope: req.scope, mode: input.mode, agentId: input.agentId, agentRev: input.agentRev }
      pending = { input, identity, signature, until: Date.now() + 600000 }
      state = { ...identity, status: 'preview', ...detail }
      return
    }
    guard(action === 'approve' && req.confirm === true && pending && preview === pending.identity.id &&
      req.scope === pending.identity.scope, '建议预览已失效，请重新核对')
    const job = pending
    invalidate()
    guard(job.until > Date.now() && req.source === job.input.source && req.goal === job.input.goal && req.agentId === job.input.agentId &&
      req.agentRev === job.input.agentRev && req.mode === job.input.mode, '需求或接收方已变化，请重新预览')
    const { target, detail, signature } = resolve(job.input, true)
    guard(job.signature === signature, '规划预览已变化，请重新预览')
    try { fs.writeFileSync(file, job.identity.id, { flag: 'wx', mode: 0o600, flush: true }) }
    catch { throw Error('无法保存本机请求编号，未发送。请重新核实。') }
    active = job
    state = { ...job.identity, status: 'sending' }
    receive(target, detail.body, detail.model, unsafe, lifetime.signal, (text, check) => {
      const lines = answers(text, check)
      const discuss = job.input.mode === 'discuss'
      guard(lines.length <= (discuss ? 3 : 5) && lines.every(r => r.text.length <= (discuss ? 300 : 200)), '建议超过上限')
      return lines
    }).then(result => finish(() => done(job, result)))
  }
  return { view, action, invalidate, close() { lifetime.abort() } }
}
module.exports = { create }
