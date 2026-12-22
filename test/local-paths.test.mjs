// 对话交给别的模型之前，去掉本机路径（A9 第三次复核意见）。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'

const { create } = createRequire(import.meta.url)('../runtime/local-paths.cjs')
const home = '/Users/someone'
const work = home + '/我的 项目/demo'
const p = create([[work, '.'], [home, '~'], ['', 'x'], [undefined, 'x']])

test('换成相对的说法：原样、网址编码、命令行转义都认；名字只是开头相同的不误换', () => {
  assert.equal(p.text(`看 ${work}/src/a.js 和 ${home}/x`), '看 ./src/a.js 和 ~/x')
  assert.equal(p.text(`[a](${encodeURI(work)}/a.js)`), '[a](./a.js)')
  assert.equal(p.whole('cat ' + work.replace(' ', '\\ ') + '/a.js'), 'cat ./a.js')
  assert.equal(p.text(work.normalize('NFD') + '/a'), './a')
  assert.equal(p.text('没有路径\n第二行'), '没有路径\n第二行')
  assert.equal(p.text(null), '')
  // 替换内容里的 $ 不会被当成特殊写法。
  assert.equal(create([['/a/b', '技能 $&']]).text('/a/b/c'), '技能 $&/c')
})

test('换不干净的不外发：文字省略那一行，命令整条不给', () => {
  const odd = 'cat ' + home.toUpperCase() + '/secret'
  assert.equal(p.whole(odd), '')
  assert.equal(p.text('第一行\n' + odd + '\n第三行'), '第一行\n（这一行含本机路径，已省略）\n第三行')
  assert.equal(p.whole('cat %2FUsers%2Fsomeone/a'), '')
  assert.equal(p.whole('cat /Users/some\\one/a'), '')
  assert.equal(p.whole(home + '2/a'), '', '拿不准的宁可省略')
})
