// Codex CLI 的发现、启动参数、环境和事件解析。
// 事件格式在 2026-12-21 用 codex-cli 0.179.0-alpha.5.1 实测核对过，见 test/fixtures/codex-real-events.jsonl。
const os = require('node:os')
const { windows, systemEnv, executable, findTool } = require('./platform.cjs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { PROMPT: PLAN_PROMPT } = require('./plan.cjs')

// ChatGPT 桌面应用自带的官方 CLI。它通常不在 PATH 里。
const BUNDLED = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
// 这些参数会跳过确认、放宽沙箱或持久写入信任，Corvix 一律不传。
const FORBIDDEN = [
  '--dangerously-bypass-approvals-and-sandbox',
  '--approve-for-me',
  '--dangerously-bypass-hook-trust',
  '--trust',
  '--add-dir',
  '--full-auto',
  '--yolo',
]

// 明确指定了 CORVIX_CODEX_PATH 时只用它，不再往下找，避免悄悄换成另一个程序。
function locate(env, fallback = BUNDLED) {
  if (env.CORVIX_CODEX_PATH) {
    const p = env.CORVIX_CODEX_PATH
    return path.isAbsolute(p) && executable(p) ? p : null
  }
  const found = findTool('codex', env.CORVIX_USER_PATH)
  if (found) return found
  return fallback && executable(fallback) ? fallback : null
}

// 只放行 Codex 运行需要的变量。CORVIX_REVIEW_* 等复核密钥绝不会进入 Codex 的环境。
function env(source = process.env) {
  const info = os.userInfo()
  const out = {
    HOME: source.CORVIX_USER_HOME || info.homedir,
    PATH: source.CORVIX_USER_PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
    USER: info.username,
    LOGNAME: info.username,
    ...(windows ? systemEnv(source) : { SHELL: info.shell || '/bin/zsh' }),
    LANG: 'en_US.UTF-8',
  }
  if (windows) {
    const temp = source.CORVIX_USER_TMPDIR || out.HOME
    Object.assign(out, { USERPROFILE:out.HOME, APPDATA:path.join(out.HOME, 'AppData', 'Roaming'),
      LOCALAPPDATA:path.join(out.HOME, 'AppData', 'Local'), TEMP:temp, TMP:temp })
  }
  if (source.CORVIX_USER_TMPDIR) out.TMPDIR = source.CORVIX_USER_TMPDIR
  if (source.CODEX_HOME) out.CODEX_HOME = source.CODEX_HOME
  return out
}

// 两条命令都不发模型请求：--version 判断能否运行，login status 判断登录。
function detect(source = process.env, fallback = BUNDLED) {
  const bin = locate(source, fallback)
  if (!bin) return { status: 'missing', at: Date.now() }
  const run = (args) =>
    spawnSync(bin, args, { windowsHide:true, encoding: 'utf8', timeout: 10000, env: env(source), stdio: ['ignore', 'pipe', 'pipe'] })
  const v = run(['--version'])
  if (v.status !== 0) return { status: 'missing', path: bin, reason: '无法运行', at: Date.now() }
  const version = v.stdout.trim().split('\n')[0].slice(0, 80)
  const login = run(['login', 'status'])
  return { status: login.status === 0 ? 'runnable' : 'login-unknown', path: bin, version, at: Date.now() }
}

// 不再用 -o 让 Codex 自己写最后一条消息：那个文件会先以明文落盘，再由我们改写，中间有窗口。
// 最后一条消息改由包装进程从已遮蔽的事件流里取。
function execArgs({ workspace, model }) {
  // 用户的 Codex 配置可能给沙箱开了联网或额外可写目录。没有人在旁边逐条批准，这里一律关掉，和项目对话的要求一致。
  const box = ['-c', 'sandbox_workspace_write.network_access=false', '-c', 'sandbox_workspace_write.writable_roots=[]']
  const args = ['exec', '--json', '-C', workspace, '-s', 'workspace-write', ...box, ...(model ? ['-m', model] : []), '-']
  if (args.some((a) => FORBIDDEN.includes(a))) throw Error('启动参数包含禁止项')
  return args
}

function prompt(task) {
  const conditions = task.conditions.map((c) => c.id + '. ' + c.text).join('\n')
  return [
    '你在 Corvix 为这个任务建立的独立 Git 工作树里工作。',
    '',
    '任务目标：',
    task.goal,
    '',
    '验收条件：',
    conditions,
    '',
    '要求：',
    '- 只修改当前目录里的文件。',
    '- 不要执行 git commit、git push，也不要切换或新建分支。改动保持未提交状态，留给用户复核。',
    '- 完成后用几句话说明改了哪些文件、怎样验证，以及还有什么没做或没验证。',
  ].join('\n')
}

// 项目对话的说明，作为开发者指令交给 Codex；权限由每一轮的沙箱保证，这里只是告诉它现状。
function chatInstructions(access, plain) {
  if (plain)
    return [
      '你在和用户就一个本地文件夹对话，帮用户看懂内容、理清思路。它不是 Git 仓库，这个对话只能看，不能修改任何文件。',
      '- 先看内容再下结论。需求不清楚就直接提问，不要猜。',
      '- 需要改文件时，告诉用户先在这个文件夹里建 Git 仓库并提交一次，再重新打开。',
      '- 不要读取或输出任何密钥。用中文回复。',
    ].join('\n')
  return [
    '你在和用户就一个本地 Git 项目对话，帮用户弄清需求、定下计划、一步步完成较大的改动。当前目录是 Corvix 为这个对话建立的独立 Git 工作树，不影响用户自己的工作区。',
    '- 先看代码再下结论。需求不清楚就直接提问，不要猜。',
    PLAN_PROMPT,
    access === 'write'
      ? '- 现在允许改代码：只修改当前目录里的文件。需要联网或写到目录以外时，会由用户逐次批准；被拒绝就说明情况，不要换别的办法绕过。'
      : '- 现在是只读讨论，不能改文件。需要动手时，请用户在输入框旁边切换到“允许改代码”。',
    '- 不要执行 git commit、git push，也不要切换或新建分支。改动保持未提交状态，留给用户复核。',
    '- 不要读取或输出任何密钥。用中文回复。',
  ].join('\n')
}

// 交给 Codex 会话的文字，由它还没看过的对话记录拼成：末尾连续的用户消息是这次要说的，再之前的（例如中间换成模型服务聊过）作为背景。
// broken：上一轮中途断开过，提醒它先看现状，避免把做过的事再做一遍。
const CONTEXT_MAX = 60000
// said：技能已经另外附上时，最后这几条只发用户的原话；背景部分始终带全文。
function conversationText(rows, broken = false, said = false) {
  let i = rows.length
  while (i > 0 && rows[i - 1].kind === 'user') i--
  const say = (rows.slice(i).map((r) => (said && r.said !== undefined ? r.said : r.text)).join('\n\n') || '请继续刚才没有完成的部分。') + (broken ? '\n\n（上一轮中途断开了，可能已经做过一部分。请先核对工作树现状，不要重复做过的事。）' : '')
  if (!i) return say
  const before = rows.slice(0, i).map((r) => (r.kind === 'user' ? '【用户】' : '【助手】') + r.text).join('\n\n')
  let start = Math.max(0, before.length - CONTEXT_MAX)
  // 从代理对中间截断会让 JSON 接收方读到孤立的低代理项。整对略去，既不超预算也不改本轮问题。
  if (start && before.codePointAt(start - 1) > 0xffff) start++
  const context = start ? '（更早的部分已省略）…' + before.slice(start) : before
  return '下面是这个对话里你还没看到的部分，供你了解背景：\n\n' + context + '\n\n以上是背景。用户现在说：\n\n' + say
}

// 复核问题的文字清单，返工提示词和项目对话共用。
function listFindings(findings) {
  return findings
    .map((f, i) => {
      const where = f.file ? `（${f.file}${f.line ? ':' + f.line : ''}）` : ''
      return `${i + 1}. [${f.severity}] ${f.title}${where}\n   ${f.detail || '无补充说明'}`
    })
    .join('\n')
}
// 在项目对话里交回复核问题：上下文都在对话里，只写问题和要求。
function findingsText(findings) {
  return ['独立复核指出了下面这些问题，请修复：', '', listFindings(findings), '', '只处理这些问题。完成后逐条说明怎么处理的；没有处理的，说明原因。'].join('\n')
}

// 返工一律开新会话（exec resume 会退回只读沙箱），所以要把原需求和选中的问题完整带上。
function reworkPrompt(task, findings) {
  const conditions = task.conditions.map((c) => c.id + '. ' + c.text).join('\n')
  const items = listFindings(findings)
  return [
    '你在 Corvix 为这个任务建立的独立 Git 工作树里工作。这是一次返工，当前目录里已经有上一轮的改动。',
    '',
    '任务目标：',
    task.goal,
    '',
    '验收条件：',
    conditions,
    '',
    '独立复核指出了下面这些问题，用户选定由你修复：',
    items,
    '',
    '要求：',
    '- 只修改当前目录里的文件，只处理上面列出的问题。',
    '- 不要执行 git commit、git push，也不要切换或新建分支。改动保持未提交状态。',
    '- 完成后逐条说明每个问题是怎么处理的；没有处理的，说明原因。',
  ].join('\n')
}

const clip = (text, n = 2000) => {
  const s = String(text ?? '')
  return s.length > n ? s.slice(0, n) + '…' : s
}

// 把一行 JSONL 转成界面用的事件。返回 null 表示这一行不单独显示（例如工具调用的外壳）。
// 认不出的事件原样显示，不丢弃。
function normalize(line) {
  let e
  try {
    e = JSON.parse(line)
  } catch {
    return { type: 'unknown', text: clip(line) }
  }
  const item = e.item || {}
  switch (e.type) {
    case 'thread.started':
      return { type: 'session', sessionId: String(e.thread_id ?? ''), text: '会话 ' + e.thread_id }
    case 'turn.started':
      return { type: 'turn', text: 'Codex 开始执行' }
    case 'turn.completed': {
      const u = e.usage || {}
      const usage = {
        input: u.input_tokens ?? null,
        cached: u.cached_input_tokens ?? null,
        written: u.cache_write_input_tokens ?? null,
        output: u.output_tokens ?? null,
        reasoning: u.reasoning_output_tokens ?? null,
      }
      return {
        type: 'usage',
        usage,
        text: `本轮结束 · 输入 ${usage.input ?? '未知'}（其中缓存 ${usage.cached ?? '未知'}）· 输出 ${usage.output ?? '未知'} tokens`,
      }
    }
    case 'turn.failed':
      return { type: 'error', text: 'Codex 本轮失败 · ' + clip(e.error?.message ?? JSON.stringify(e.error ?? e)) }
    case 'error':
      return { type: 'error', text: 'Codex 报错 · ' + clip(e.message ?? JSON.stringify(e)) }
    case 'item.started':
    case 'item.completed': {
      const done = e.type === 'item.completed'
      if (item.type === 'agent_message')
        return done ? { type: 'message', final: item.phase === 'final_answer', text: clip(item.text) } : null
      if (item.type === 'command_execution') {
        if (!done) return { type: 'command', text: '执行命令 · ' + clip(item.command, 300) }
        const result = item.status === 'completed' ? '完成' : item.status === 'failed' ? '失败' : '结束'
        return {
          type: 'command',
          text: `命令${result} · 退出码 ${item.exit_code ?? '未知'} · ${clip(item.command, 300)}`,
        }
      }
      if (item.type === 'tool_call') return null
      if (item.type === 'file_change')
        return done ? { type: 'file-change', text: '文件改动 · ' + clip(JSON.stringify(item.changes ?? item), 600) } : null
      return done ? { type: 'unknown', text: clip(line) } : null
    }
    default:
      return { type: 'unknown', text: clip(line) }
  }
}

module.exports = { BUNDLED, FORBIDDEN, locate, env, detect, execArgs, prompt, reworkPrompt, chatInstructions, conversationText, findingsText, normalize }
