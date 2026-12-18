// 只在本测试新建的运行时副本预加载。用虚构订单文件代替 Git 仓库，不生成或访问 Git 元数据。
const fs = require('node:fs')
const path = require('node:path')
const child = require('node:child_process')
if (require.main === module) return
const runtime = path.dirname(process.argv[1])
const { spawn } = child
child.spawnSync = () => {
  throw Error('测试不应运行 Git')
}
child.spawn = (exe, [file, ...args], options) => {
  if (exe !== process.execPath || file !== path.join(runtime, 'executor.cjs')) throw Error('未知执行器')
  return spawn(exe, ['--require', __filename, file, ...args], options)
}

const repository = require(path.join(runtime, 'repository.cjs'))
const { sha, identity, requireThat } = repository
const { base, known } = require(path.join(runtime, 'orders.cjs'))
function init(root, id) {
  const dir = path.join(root, 'samples', id)
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'orders.cjs'), base, { flag: 'wx' })
  return { id, dir: identity(dir), baseline: sha(base) }
}
function resolve(root, repo) {
  const dir = path.join(root, 'samples', repo.id)
  requireThat(identity(dir) === repo.dir)
  return dir
}
function inspect(root, repo, criteria) {
  const source = fs.readFileSync(path.join(resolve(root, repo), 'orders.cjs'), 'utf8')
  const code = sha(source)
  return { criteria, hash: sha(code + criteria), marker: code, code, clean: source === base, known: known.includes(source) }
}
Object.assign(repository, { init, inspect, stamp: inspect, resolve })
