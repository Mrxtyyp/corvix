// 仅在 Windows 开发或打包时编译。正式包不在用户机器上调用编译器。
const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')
function build() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('需要 Windows x64')
  const dir = path.resolve(__dirname, '../../.cache')
  fs.mkdirSync(dir, { recursive:true })
  if (fs.realpathSync.native(dir) !== dir) throw Error('开发缓存目录不接受链接')
  const exe = path.join(dir,'CorvixHost.exe')
  const src = path.join(__dirname,'CorvixHost.cs')
  const compiler = path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  execFileSync(compiler, ['/nologo','/optimize+','/platform:x64','/target:exe','/out:' + exe,src,path.join(__dirname,'Terminal.cs')],
    { stdio:'inherit', windowsHide:true })
}
if (require.main === module) build()
module.exports = build
