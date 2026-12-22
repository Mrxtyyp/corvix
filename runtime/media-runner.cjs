// 生成一次图片或视频（A10），每次单独一个进程。配置从标准输入的第一行来，Key 只在内存里。
// 过程写进自己的目录，调度器退出、应用重启后凭它接着处理：
//   alive        每两秒更新一次，说明还在做
//   job.json     视频任务编号，提交成功后立刻写下，之后只查询，不重新提交
//   result.json  最后结果，写完才算结束
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { randomUUID } = require('node:crypto')
const api = require('./media-api.cjs')
const { scrubber, exposes } = require('./redact.cjs')

const print = (m) => {
  try {
    process.stdout.write(JSON.stringify(m) + '\n')
  } catch {}
}
process.stdout.on('error', () => {})

async function main() {
  const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]()
  const cfg = JSON.parse((await lines.next()).value)
  const { kind, base, key, body, dir, secrets = [], every = 10000, patience = 60 * 60 * 1000 } = cfg
  let { job = '' } = cfg
  const known = [...secrets, key].filter(Boolean)
  const hide = scrubber(known)
  // 请求发出去以后就一直是 true。后面不管出什么错，都不能再说“没有扣费”。
  let posted = !!job
  const put = (name, data) => {
    const temp = path.join(dir, '.' + randomUUID())
    fs.writeFileSync(temp, data, { flag: 'wx', mode: 0o600 })
    fs.renameSync(temp, path.join(dir, name))
  }
  const beat = () => {
    try {
      fs.writeFileSync(path.join(dir, 'alive'), String(process.pid), { mode: 0o600 })
    } catch {}
  }
  beat()
  const pulse = setInterval(beat, 2000)
  const began = Date.now()
  const abort = new AbortController()
  let stopped = false
  let alone = false
  let wake = () => {}
  process.on('SIGTERM', () => {
    stopped = true
    abort.abort()
    wake()
  })
  // 调度器走了：图片等它做完，免得花了钱拿不到；视频有任务编号，下次启动再接着取。
  ;(async () => {
    for await (const line of { [Symbol.asyncIterator]: () => lines }) void line
    alone = true
    wake()
  })()
  const end = (result) => {
    clearInterval(pulse)
    const r = { ...result, ...(job ? { job } : {}), seconds: Math.round((Date.now() - began) / 1000) }
    if (r.error) r.error = hide(String(r.error)).slice(0, 600)
    try {
      put('result.json', JSON.stringify(r))
    } catch (e) {
      print({ lost: e.code ?? 'ERROR' })
    }
    print({ done: r })
    process.exit(0)
  }
  // 存下来的都是认得出的图片或视频；别的一律不写进磁盘。
  const keep = (buffers, want) => {
    const files = []
    let bad = 0
    for (const b of buffers) {
      const s = b && api.whole(b)
      if (s?.kind !== want) {
        bad++
        continue
      }
      const name = files.length + '.' + s.type
      put(name, b)
      files.push({ name, type: s.type, bytes: b.length, ...(s.w ? { w: s.w, h: s.h } : {}) })
    }
    return { files, bad }
  }
  let cost = null
  // 只有确认连接未建立，才可以说没有发送。
  const post = async (send) => {
    posted = true
    try {
      return await send()
    } catch (e) {
      if (e.sent === false) posted = false
      throw e
    }
  }
  try {
    if (kind === 'image') {
      print({ status: 'working' })
      const got = await post(() => api.image(base, key, body, abort.signal))
      cost = got.cost
      const { files, bad } = keep(got.files, 'image')
      if (!files.length) return end({ error: got.files.length ? '服务返回的不是能识别的图片' : '服务没有返回图片', sent: true, cost })
      return end({ ok: true, files, cost, ...(bad ? { note: bad + ' 张不是能识别的图片，没有保存' } : {}) })
    }
    if (!job) {
      print({ status: 'submitting' })
      const got = await post(() => api.submit(base, key, body, abort.signal))
      cost = got.cost
      // 任务编号要写进磁盘、拼进地址：里面混着密钥就不存、不查，也不重新提交。
      if (exposes(got.job, known)) return end({ error: '服务返回的任务编号里出现了已保存的密钥，没有保存，也没有继续查询。提交结果未知', sent: true, cost })
      job = got.job
      put('job.json', JSON.stringify({ job, cost, at: Date.now() }))
      print({ job, cost })
    }
    let misses = 0
    for (;;) {
      if (stopped) return end({ stopped: true, sent: true, cost })
      if (alone) process.exit(0)
      if (Date.now() - began > patience) return end({ error: '等了很久还没有完成，任务还在服务那边，可以稍后接着取', sent: true, resumable: true, cost })
      let now
      try {
        now = await api.poll(base, key, job, abort.signal)
        misses = 0
      } catch (e) {
        cost = e.cost ?? cost
        if (stopped) return end({ stopped: true, sent: true, cost })
        // 查询失败不影响任务本身，多试几次。Key 失效、任务不存在这类，再试也没用。
        if ([401, 402, 403, 404].includes(e.status) || ++misses > 20) return end({ error: '查询进度失败 · ' + e.message, sent: true, resumable: true, cost })
      }
      if (now) {
        cost = now.cost ?? cost
        print({ status: now.status })
        if (now.status === 'completed') break
        if (['failed', 'cancelled', 'expired'].includes(now.status)) return end({ error: { failed: '服务生成失败', cancelled: '任务在服务那边被取消了', expired: '任务过期了' }[now.status] + (now.error ? ' · ' + now.error : ''), sent: true, cost })
      }
      await new Promise((r) => {
        wake = r
        setTimeout(r, every)
      })
    }
    print({ status: 'downloading' })
    const { files } = keep([await api.content(base, key, job, abort.signal)], 'video')
    if (!files.length) return end({ error: '服务返回的不是能识别的视频', sent: true, cost, resumable: true })
    return end({ ok: true, files, cost })
  } catch (e) {
    cost = e.cost ?? cost
    if (stopped) return end({ stopped: true, sent: posted, cost })
    // 写磁盘的错误里带着本机路径，只留错误代码。
    const error = e.syscall ? (posted ? '服务已经返回，但没能写进磁盘' : '没能写进磁盘') + '（' + (e.code ?? '未知错误') + '）' : e.message
    return end({ error, sent: posted, cost, ...(job ? { resumable: true } : {}) })
  }
}
main().catch((e) => {
  print({ fatal: e.message })
  process.exit(1)
})
