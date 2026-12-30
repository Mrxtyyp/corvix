// 界面命令进调度器之前的关口：更新期间放行什么、被拒的怎么回复。
// 被拒的命令一定要有回执，否则界面会一直等：画布停在“正在保存”，之后也不再保存。
const CANVAS_LIMIT = 4.5 * 1024 * 1024
const LONG = ['chat-send', 'next-turn', 'chat-plan', 'agent-profile', 'team', 'plan-advice', 'consult', 'handoff', 'settings']

function limitOf(req) {
  if (req.type === 'terminal-io') return 400000
  if (req.type === 'canvas') return req.kind === 'paste' ? 36 * 1024 * 1024 : CANVAS_LIMIT
  if (req.type === 'skills') return 600000
  // 真实任务要带目标和验收条件，上限 8 KB；对话消息最长 2 万字，单独放宽。
  return LONG.includes(req.type) ? 65536 : 8192
}
// 画布保存只写本机文件，不启动任何东西。装好新版本、等着退出的那段时间也要能存，不然关窗时修改就丢了。
const savesCanvas = (req) => req?.type === 'canvas' && req.kind === 'save'

// 返回拒绝原因；空表示放行。
function refusal(req, swapping) {
  if (JSON.stringify(req).length > limitOf(req)) {
    if (savesCanvas(req)) return '画布内容太多，超过 4 MiB。请删减文字或卡片，会自动再保存'
    return '内容太长，没有发送，请缩短后重试'
  }
  if (swapping && !savesCanvas(req)) return '正在安装更新，没有执行。如果窗口一直没有关闭，请退出并重新打开 Corvix'
  return ''
}
// 按各类请求自己等的那种回执来回。没有编号的不用回。
function reply(req, error) {
  const { type, kind } = req
  const id = typeof req.id === 'string' ? req.id.slice(0, 64) : ''
  if (!id || type === 'terminal-io') return null
  if (type === 'canvas') return { canvas: { id, kind, error } }
  if (type === 'skills') return { skills: { id, kind, error } }
  if (type === 'files') return { files: { id, kind, error } }
  return { id, error }
}

// 更新前让界面先存完画布。界面没有回应、存不进去都算没存好，这时还没有动应用，可以放心停下。
function flushCanvases({ ipcMain, contents, timeout = 10000 }) {
  return new Promise((resolve) => {
    const id = require('node:crypto').randomUUID()
    const finish = (ok) => {
      clearTimeout(timer)
      ipcMain.off('canvas-flushed', receive)
      resolve(ok)
    }
    const receive = (event, asked, ok) => {
      if (event.sender === contents && asked === id) finish(ok === true)
    }
    const timer = setTimeout(() => finish(false), timeout)
    ipcMain.on('canvas-flushed', receive)
    try {
      contents.send('canvas-flush', id)
    } catch {
      finish(false)
    }
  })
}
module.exports = { refusal, reply, flushCanvases }
