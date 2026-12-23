// Skills 页面和输入框的纯函数。
import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const out = await build({ entryPoints: [path.resolve(import.meta.dirname, '../src/skill-view.ts')], format: 'cjs', write: false })
const mod = { exports: {} }
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url))
const { cutSlash, filterSkills, matchSkills, originText, size, slashAt } = mod.exports

const s = (name, more = {}) => ({ id: name, name, description: '', origin: 'mine', enabled: true, warnings: [], files: [], hash: '', place: '', ...more })
const names = (list) => list.map((x) => x.name)

test('“/”只在开头或空白后面才打开菜单，路径、网址和日期里的斜杠不算', () => {
  const at = (text) => slashAt(text, text.length)
  assert.deepEqual(at('/'), { from: 0, query: '' })
  assert.deepEqual(at('看看 /rev'), { from: 3, query: 'rev' })
  assert.deepEqual(at('第一行\n/a-b'), { from: 4, query: 'a-b' })
  for (const no of ['', 'src/a', 'https://x', '12/22', '/a b', '/中文', '/a/b', '看/a']) assert.equal(at(no), null, no)
  // 按光标位置算，不是按结尾。
  assert.deepEqual(slashAt('/re 后面', 3), { from: 0, query: 're' })
  assert.equal(slashAt('/re 后面', 6), null)
})

test('选好以后只去掉“/名字”，前后的文字都留着', () => {
  const text = '提交前 /rev 看看'
  assert.equal(cutSlash(text, slashAt(text, 8), 8), '提交前  看看')
})

test('搜索看名称和用途，名称对得上的排前面；筛选按来源分', () => {
  const list = [s('api-docs', { description: '也讲 review' }), s('my-review'), s('review-x', { origin: 'project' }), s('hub', { from: { repo: 'a/b' } })]
  assert.deepEqual(names(matchSkills(list, 'REVIEW')), ['review-x', 'my-review', 'api-docs'])
  assert.deepEqual(names(matchSkills(list, 'review 也讲')), ['api-docs'])
  assert.deepEqual(names(matchSkills(list, ' ')), names(list))
  assert.deepEqual(['all', 'mine', 'project', 'github'].map((k) => filterSkills(list, k, '').length), [4, 2, 1, 1])
  assert.deepEqual(list.map(originText), ['我的', '我的', '这个项目', 'GitHub · a/b'])
  assert.deepEqual([900, 2048, 3 * 1024 * 1024].map(size), ['900 B', '2 KB', '3.0 MB'])
})
