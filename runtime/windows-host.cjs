const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { executable, systemEnv, findTool } = require('./platform.cjs')
const app = path.dirname(__dirname)
const installed = app.endsWith(path.sep + path.join('resources','app'))
const helper = path.join(installed ? __dirname : path.join(app, '.cache'), 'CorvixHost.exe')

// 只用随当前构建交付的宿主。缺失时拒绝派发，不退化为启动未受控的进程。
function run(file, args, options) {
  const env = { ...systemEnv(), ...options.env }
  const bin = path.isAbsolute(file) ? path.normalize(file) : /^(?:[\w-]+)(?:\.exe)?$/i.test(file)
    ? findTool(file.replace(/\.exe$/i,''), env.PATH) : null
  if (!bin || !executable(bin) || !executable(helper)) throw Error('未找到受支持的 Windows .exe 或任务宿主')
  return spawn(helper, ['run', bin, ...args], { ...options, detached:false, windowsHide:true, env })
}

function credential(args, input) {
  if (!executable(helper)) return { status: null }
  return spawnSync(helper, args, {
    input: input ?? '', env: systemEnv(), windowsHide:true, encoding:'utf8',
    timeout:10000, maxBuffer:4096, stdio:['pipe','pipe','ignore'],
  })
}
module.exports = { run, credential }
