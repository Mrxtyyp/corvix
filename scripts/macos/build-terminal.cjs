// 仅开发与测试需要本机编译器。安装版使用随应用签名的辅助程序。
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const dir = path.resolve(__dirname, '../../.cache')
fs.mkdirSync(dir, { recursive: true })
if (fs.realpathSync.native(dir) !== dir) throw Error('开发缓存目录不接受链接')
const output = path.join(dir,'CorvixTerminal')
const source = path.join(__dirname,'terminal.c')
if (!(fs.statSync(output,{throwIfNoEntry:false})?.mtimeMs >= fs.statSync(source).mtimeMs)) {
  const candidate = output + '-' + process.pid
  execFileSync('/usr/bin/xcrun',['clang','-Wall','-Werror','-O2',source,'-o',candidate],{stdio:'inherit'})
  fs.renameSync(candidate,output)
}
