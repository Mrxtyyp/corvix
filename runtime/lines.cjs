// 进程之间逐行传 JSON 时用的读行器，只在 \n 处断行（行尾的 \r 去掉）。
// 不用 node:readline：Node 24 起它把 U+2028、U+2029 也当成换行，而 JSON 字符串里可以原样出现这两个字符，
// 用户粘贴的文字或模型的回复里带上一个，整条消息就会被切成两段坏数据。
const { EventEmitter } = require('node:events')
const { StringDecoder } = require('node:string_decoder')

// 返回的对象会发出 line 和 close 事件，也能用 for await 或 next() 逐行读，两种用法选一种。
function createLines(input) {
  const out = new EventEmitter()
  const decoder = new StringDecoder('utf8')
  // 没收完的一行按块存着，到换行时才拼接：几十 MB 的单行不会每来一块就从头再找一遍。
  let parts = []
  let ended = false
  const emit = () => {
    const line = parts.join('')
    parts = []
    out.emit('line', line.endsWith('\r') ? line.slice(0, -1) : line)
  }
  const feed = (text) => {
    let from = 0
    for (let at; (at = text.indexOf('\n', from)) >= 0; from = at + 1) {
      parts.push(text.slice(from, at))
      emit()
    }
    if (from < text.length) parts.push(text.slice(from))
  }
  const end = () => {
    if (ended) return
    ended = true
    feed(decoder.end())
    if (parts.length) emit()
    out.emit('close')
  }
  input.on('data', (chunk) => feed(typeof chunk === 'string' ? chunk : decoder.write(chunk)))
  input.on('end', end)
  input.on('close', end)

  out[Symbol.asyncIterator] = () => {
    const ready = []
    const waiting = []
    let closed = ended
    out.on('line', (value) => (waiting.length ? waiting.shift()({ value, done: false }) : ready.push(value)))
    out.on('close', () => {
      closed = true
      for (const done of waiting.splice(0)) done({ value: undefined, done: true })
    })
    return {
      next: () =>
        ready.length ? Promise.resolve({ value: ready.shift(), done: false })
          : closed ? Promise.resolve({ value: undefined, done: true })
            : new Promise((resolve) => waiting.push(resolve)),
    }
  }
  return out
}

module.exports = { createLines }
