// 只在临时目录放可执行替身。禁用真实 Codex 的应用内回退路径。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import clis from '../runtime/clis.cjs'
import codex from '../runtime/codex.cjs'
import { tempDir } from './helpers/harness.mjs'

for (const tool of ['codex', 'claude']) {
  test(tool + ' · 手选、环境、搜索路径和失效路径的优先级', t => {
    const home = tempDir(t, 'cx-discovery-')
    const install = name => {
      const dir = path.join(home, name)
      fs.mkdirSync(dir)
      const bin = path.join(dir, tool)
      fs.writeFileSync(bin, `#!/bin/sh
case "$*" in
  --version) echo "1.2.3";;
  "auth status --json") echo '{"loggedIn":true}';;
  "login status") exit 0;;
  *) exit 2;;
esac
`, { mode: 0o755 })
      return bin
    }
    const first = install('首选 路径')
    const second = install('备用')
    const variable = tool === 'codex' ? 'CORVIX_CODEX_PATH' : 'CORVIX_CLAUDE_PATH'
    const env = { CORVIX_USER_HOME: home, CORVIX_USER_PATH: ['.', path.dirname(first), path.dirname(second)].join(':') }
    const auto = () => tool === 'codex' ? codex.detect(env, null) : clis.detect(tool, env)
    assert.equal(auto().path, first)
    env[variable] = second
    assert.equal(auto().path, second)
    const picked = clis.detect(tool, env, first)
    assert.deepEqual([picked.path, picked.status], [first, 'runnable'])
    fs.chmodSync(first, 0o600)
    for (const invalid of [first, home, './' + tool, path.join(home, 'absent')]) {
      assert.equal(clis.detect(tool, env, invalid).status, 'missing')
    }
    delete env[variable]
    assert.equal(auto().path, second)
    fs.unlinkSync(second)
    assert.equal(auto().status, 'missing')
  })

  test(tool + ' · 无法运行、登录未知与同路径升级后重新检测', t => {
    const home = tempDir(t, 'cx-upgrade-')
    const file = path.join(home, tool)
    const detect = () => clis.detect(tool, { CORVIX_USER_HOME: home, CORVIX_USER_PATH: home }, file)
    const install = script => fs.writeFileSync(file, '#!/bin/sh\n' + script + '\n', { mode: 0o755 })
    install('exit 1')
    assert.equal(detect().reason, '无法运行')
    install('if [ "$1" = "--version" ]; then echo 1.0.0; else echo private-demo; exit 1; fi')
    const before = detect()
    assert.equal(before.status, 'login-unknown')
    assert.doesNotMatch(JSON.stringify(before), /private-demo/)
    install('if [ "$1" = "--version" ]; then echo 2.0.0; else echo \'{"loggedIn":true}\'; fi')
    const after = detect()
    assert.equal(after.status, 'runnable')
    assert.match(after.version, /2\.0\.0/)
  })
}
