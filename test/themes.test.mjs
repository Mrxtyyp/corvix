// 主界面改版：主题的保存、重启保留、非法值处理和颜色可读性，以及概况里的命令解析。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { harness, tempDir } from './helpers/harness.mjs'

const store = createRequire(import.meta.url)('../runtime/settings.cjs')
const css = (f) => fs.readFileSync(path.resolve(import.meta.dirname, '../src', f), 'utf8')

test('默认锋刃；切到水墨后写入设置，重启仍在，其他设置不受影响', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  assert.equal(w.data.settings.theme, 'blade')
  const { theme, ...before } = w.data.settings
  await w.command('settings', { action: 'set-theme', theme: 'ink' })
  const { theme: now, ...after } = w.data.settings
  assert.equal(now, 'ink')
  assert.deepEqual(after, before)
  assert.equal(store.readTheme(h.root), 'ink')
  await w.close()
  const w2 = h.launch()
  await w2.ready()
  assert.equal(w2.data.settings.theme, 'ink')
})

test('没有的主题被拒绝，原来的选择不变', async (t) => {
  const h = harness(t)
  const w = h.launch()
  await w.ready()
  await w.command('settings', { action: 'set-theme', theme: 'ink' })
  for (const bad of ['corvix-dark', '', null, { toString: 'ink' }]) await w.command('settings', { action: 'set-theme', theme: bad }, /没有这个主题/)
  assert.equal(w.data.settings.theme, 'ink')
})

test('开窗前读主题：没有文件、内容损坏或值不认识时用默认，也不改动文件', (t) => {
  const dir = tempDir(t, 'corvix-theme-')
  assert.equal(store.readTheme(dir), 'blade')
  const file = path.join(dir, store.FILE)
  for (const raw of ['{坏了', 'null', '[]', '{"theme":"x"}', '{"theme":["ink"]}']) {
    fs.writeFileSync(file, raw)
    assert.equal(store.readTheme(dir), 'blade', raw)
    assert.equal(fs.readFileSync(file, 'utf8'), raw)
  }
  assert.deepEqual(fs.readdirSync(dir), [store.FILE])
})

// 同一个主题的变量：先取深色基础，再用主题里的覆盖。
function vars(theme) {
  const out = {}
  const take = (text, want) => {
    for (const [, sel, body] of text.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (want(sel)) for (const [, k, v] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[k] = v.trim()
  }
  take(css('tokens.css'), (s) => s.includes('corvix-dark'))
  take(css('themes.css'), (s) => s.includes(`'${theme}'`))
  return out
}
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m)
  return (x + 0.05) / (y + 0.05)
}
for (const theme of store.THEMES)
  test(`主题 ${theme}：正文、次要文字和状态色在各层底色上的对比度都不低于 4.5`, () => {
    const v = vars(theme)
    const low = []
    for (const bg of ['--cx-bg-canvas', '--cx-bg-surface', '--cx-bg-elevated'])
      for (const fg of ['--cx-text-primary', '--cx-text-secondary', '--cx-text-muted', '--cx-success-text', '--cx-warning-text', '--cx-danger-text', '--cx-info-text']) {
        const c = contrast(v[fg], v[bg])
        if (!(c >= 4.5)) low.push(`${fg} / ${bg} = ${c.toFixed(2)}`)
      }
    // 选中的对话、分段开关里选中的一项、主按钮：各有自己的底色和文字。
    const read = (k) => (v[k].startsWith('var(') ? v[v[k].slice(4, -1)] : v[k])
    for (const [fg, bg] of [['--pick-text', '--pick'], ['--mark-on', '--pick'], ['--seg-text', '--seg-on'], ['--text-on', '--face-on']]) {
      const c = contrast(read(fg), read(bg))
      if (!(c >= 4.5)) low.push(`${fg} / ${bg} = ${c.toFixed(2)}`)
    }
    // 批准按钮的常态和悬停。水墨用朱印底图，按底图的颜色算。
    for (const bg of theme === 'ink' ? ['#b0261c'] : [v['--cx-accent-500'], v['--cx-accent-600']]) {
      const c = contrast(theme === 'ink' ? '#fbf7f2' : '#ffffff', bg)
      if (!(c >= 4.5)) low.push(`批准按钮 / ${bg} = ${c.toFixed(2)}`)
    }
    assert.deepEqual(low, [])
  })

test('概况里的命令：认得内置智能体和 Codex 的结束记录，读文件、改文件和未结束的不算', async () => {
  const out = await build({ entryPoints: [path.resolve(import.meta.dirname, '../src/runs.ts')], bundle: true, format: 'esm', write: false, platform: 'neutral' })
  const { finished } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'))
  assert.deepEqual(finished('command', '命令结束 · 退出码 0 · 0.1 秒 · node --test test/a.mjs'), { text: 'node --test test/a.mjs', result: '正常', ok: true })
  assert.deepEqual(finished('command', '命令完成 · 退出码 0 · npm test'), { text: 'npm test', result: '正常', ok: true })
  assert.deepEqual(finished('command', '命令失败 · 退出码 2 · sh -c "a · b"'), { text: 'sh -c "a · b"', result: '退出码 2', ok: false })
  assert.deepEqual(finished('command', '命令结束 · 退出码 无（超时） · 120 秒 · npm test'), { text: 'npm test', result: '超时', ok: false })
  assert.equal(finished('command', '命令结束 · 退出码 未知 · ls').ok, false)
  for (const [kind, title] of [['command', '读取文件 · src/a.js'], ['command', '执行命令 · npm test'], ['command', '提出命令，等待批准 · ls'], ['file-change', '命令结束 · 退出码 0 · ls']]) assert.equal(finished(kind, title), null, title)
})
