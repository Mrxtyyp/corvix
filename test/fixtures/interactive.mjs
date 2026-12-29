// 真正运行在伪终端内的离线样本。只回显测试输入，从不执行命令或联网。
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('codex-cli 0.179.0');process.exit(0) }
if (args[0] === 'login') process.exit(0)
if (process.env.CORVIX_REVIEW_API_KEY || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY ||
    !process.stdin.isTTY || !process.stdout.isTTY) process.exit(77)
process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
const screen = () => console.log('SIZE '+process.stdout.columns+'x'+process.stdout.rows)
process.stdout.on('resize',screen)
process.stdout.write('\x1b[36mCorvix CLI\x1b[0m  /  本机离线演示\r\n')
console.log('TTY READY '+process.pid+' '+args.join(' '))
screen()
console.log('在终端中输入文字，按回车确认。输入 exit 结束。')
let line = ''
process.stdout.write('› ')
process.stdin.on('data',chunk=>{
  for (const ch of chunk) {
    if (ch === '\r' || ch === '\n') {
      if (line === 'exit') process.exit(0)
      if (line === 'crash') process.exit(23)
      if (line === 'size') screen()
      if (line === 'osc') process.stdout.write('\x1b]52;c;dGVzdA==\x07\x1b]0;fake title\x07')
      process.stdout.write('\r\n已收到 · '+line+'\r\n› ')
      line = ''
    } else if (ch === '\x03') {
      process.stdout.write('^C\r\n› ')
      line = ''
    } else {
      line += ch
      process.stdout.write(ch)
    }
  }
})
