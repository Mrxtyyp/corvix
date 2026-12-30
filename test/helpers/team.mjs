// 一个最小的协作任务：开发岗运行时改工作树，测试岗按给定的结论回复。
import fs from 'node:fs'
import path from 'node:path'
import { openChat } from './chat.mjs'
import { git, makeRepo, until } from './harness.mjs'

export const board = (w) => w.data.teams[0]
export const team = (w, action, extra, error) => w.command('team', { teamId: board(w)?.id, teamRev: board(w)?.rev, action, ...extra }, error)
export const task = (w) => w.data.tasks.find((x) => x.id === board(w).id)
export async function run(w, extra = {}, action = 'prepare') {
  await team(w, action, extra)
  await team(w, 'approve', { preview: board(w).preview.id })
  await until(() => board(w).turns.length > 0 && board(w).turns.every((x) => !x.active))
}
const role = (b) => b.messages[0].content.split('职责为').at(-1).trim()
const step = (id, needs, roles) => ({ id, kind: 'step', title: id, needs, roles })
const flow = { version: 1, name: '流程', nodes: [step('build', [], ['dev']), step('verify', ['build'], ['qa']), { id: 'accept', kind: 'approval', title: '验收', needs: ['verify'], roles: [] }] }
// verdicts：测试岗每次的结论，用完后重复最后一个。
export async function setup(t, { limit = 1, workflow, verdicts = ['通过'] } = {}) {
  let n = 0
  let dir
  const work = () => {
    // 三种改动都要有：改旧文件、新文件、删文件。开发岗运行期间写进工作树。
    const [first, second] = git(dir, 'ls-files').trim().split('\n')
    fs.writeFileSync(path.join(dir, 'export.md'), '导出说明')
    fs.appendFileSync(path.join(dir, first), '\n改动\n')
    if (second) fs.rmSync(path.join(dir, second), { force: true })
    return { content: '已完成\n[交付]' }
  }
  const ctx = await openChat(t, (b) => role(b) === 'dev' ? work()
    : { content: '第 ' + (n + 1) + ' 次核对\n[' + verdicts[Math.min(n++, verdicts.length - 1)] + ']' }, { repo: makeRepo(t) })
  const { w, repo, profile } = ctx
  const people = {}
  for (const name of ['dev', 'qa']) {
    await w.command('agent-profile', { action: 'save', profile: { name, prompt: '职责为' + name, access: 'write', commands: true, directory: repo, skills: [], executor: { kind: 'api', profile, model: 'chat-m' } } })
    const { id, rev } = w.data.agents.at(-1)
    people[name] = { id, rev }
  }
  await team(w, 'create', { title: '订单导出', goal: '导出订单明细', conditions: ['保留原顺序'], limit, people, ...(workflow ? { workflow: flow } : {}) })
  dir = task(w).repo.workspace
  const accept = () => workflow ? team(w, 'confirm-node', { confirm: true, node: board(w).gate }) : team(w, 'accept')
  return { ...ctx, dir, accept }
}
export const commit = (dir) => {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'feat: 导出')
}
