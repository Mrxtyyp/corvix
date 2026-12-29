// 仅开发与测试需要本机编译器。安装版使用随应用签名的辅助程序。
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const dir = path.resolve(__dirname, '../../.cache')
fs.mkdirSync(dir, { recursive: true })
if (fs.realpathSync.native(dir) !== dir) throw Error('开发缓存目录不接受链接')
const temp = fs.mkdtempSync(path.join(dir,'.pty-'))
try {
  const candidate = path.join(temp,'CorvixTerminal')
  execFileSync('/usr/bin/xcrun',['clang','-Wall','-Werror','-O2',path.join(__dirname,'terminal.c'),'-o',candidate],{stdio:'inherit'})
  fs.renameSync(candidate,path.join(dir,'CorvixTerminal'))
} finally { fs.rmSync(temp,{recursive:true,force:true}) }
