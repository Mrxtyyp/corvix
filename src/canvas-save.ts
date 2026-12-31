import type { CanvasDoc, CanvasReply } from './model'

// 切换页面后上一次写入可能还没回来，退出时也要等它；没有脏数据的窗口不拦截退出。
const pending = new Set<() => Promise<boolean>>()
let closing = false
function beforeClose(event: BeforeUnloadEvent) {
  if (!pending.size) return
  event.preventDefault()
  event.returnValue = false
  if (closing) return
  closing = true
  void finishClose()
}

// 安装更新前先存完所有画布。没有未保存的内容也算存好了。
export async function flushAll() {
  return (await Promise.all([...pending].map((flush) => flush()))).every(Boolean)
}

async function finishClose() {
  let timeout = 0
  try {
    const done = flushAll()
    const limit = new Promise<boolean>((resolve) => { timeout = window.setTimeout(() => resolve(false), 15000) })
    const ok = await Promise.race([done, limit])
    if (!ok && pending.size) {
      if (!window.confirm('画布尚未确认保存。确定放弃未保存的修改并关闭窗口吗？取消可返回画布查看修改、复制文字。')) return
      window.removeEventListener('beforeunload', beforeClose)
    }
    // 让 Electron 先完成当前这次关闭的取消。期间有新编辑时，下一次关闭仍会经过检查。
    window.setTimeout(() => window.close(), 0)
  } finally {
    clearTimeout(timeout)
    closing = false
  }
}

type Write = (rev: number, doc: CanvasDoc) => Promise<Pick<CanvasReply, 'rev' | 'error'>>
export function createCanvasSave(write: Write, status: (state: 'yes' | 'no' | 'bad', error?: string) => void) {
  let rev = 0
  let want: CanvasDoc | null = null
  let saved: CanvasDoc | null = null
  let active: Promise<boolean> | null = null
  let timer = 0

  async function drain() {
    // 所有调用方等同一个循环。上一次回执只能确认它自己写入的快照。
    while (want && want !== saved) {
      const doc = want
      const reply = await write(rev, doc)
      if (reply.error || reply.rev !== rev + 1) {
        status('bad', reply.error ?? '保存回执的修订号不符，请核对画布')
        return false
      }
      saved = doc
      rev = reply.rev
    }
    pending.delete(flush)
    if (!pending.size) window.removeEventListener('beforeunload', beforeClose)
    status('yes')
    return true
  }
  function flush() {
    clearTimeout(timer)
    if (active) return active
    if (!want || want === saved) return Promise.resolve(true)
    active = drain().catch(() => {
      status('bad', '没有收到保存结果，请核对画布后重试')
      return false
    }).finally(() => { active = null })
    return active
  }
  return {
    flush,
    open(version: number, doc: CanvasDoc) {
      rev = version
      want = saved = doc
    },
    change(doc: CanvasDoc) {
      if (want === doc) return
      want = doc
      if (!pending.size) window.addEventListener('beforeunload', beforeClose)
      pending.add(flush)
      status('no')
      clearTimeout(timer)
      timer = window.setTimeout(() => void flush(), 500)
    },
  }
}
