// 两个源目录都叫 orders。刻意共用一个服务、一个模型和一个客户端测试档。
import assert from 'node:assert/strict'
import path from 'node:path'
import { openChat } from './chat.mjs'
import { git, makeRepo } from './harness.mjs'
import { md, put } from './skills.mjs'

export const select = (w, row) => w.command('select', { task:row.id, history:0 })

export async function pair(t, answer, { skills = false, env, sourceScope = t } = {}) {
  const rows = ['青柠', '蓝莓'].map(tag => {
    const source = makeRepo(sourceScope)
    if (skills) {
      put(path.join(source, '.agents/skills'), 'audit', {
        'SKILL.md': md('audit', { body: tag + '专用核对步骤' }),
        'refs/columns.md': tag + '附件内容',
      })
      git(source, 'add', '.')
      git(source, 'commit', '-qm', 'test: 增加离线项目资料')
    }
    return { source, tag }
  })
  const [a, b] = rows
  assert.equal(path.basename(a.source), path.basename(b.source))
  assert.notEqual(a.source,b.source)
  const ctx = await openChat(t, answer, { repo:a.source, env })
  const { w } = ctx
  const current = () => ({ id:w.task().id, dir:w.task().repo.workspace })
  Object.assign(a, current())
  await w.command('open-repo', {path:b.source})
  await w.command('new', {item:'chat', path:b.source})
  await w.command('chat-grant', {bind:w.data.chatTarget.bind})
  Object.assign(b, current())
  assert.notEqual(a.id,b.id)
  assert.notEqual(a.dir,b.dir)
  await select(w,a)
  return { ...ctx, a, b }
}
