// 界面预览：用假数据模拟调度器，在浏览器里查看各个场景。只用于开发，不进构建产物。
// 场景：empty | running | review | approve | stale | stale-failed | history | accept | unknown | agent | agent-command
// 参数：delay=毫秒，打开仓库的模拟延迟
import type { Data, Task } from '../src/model'

const params = new URLSearchParams(location.search)
const scene = params.get('scene') ?? 'review'
// 打开仓库的模拟延迟（毫秒），用来复现“结果在途时改路径”。
const openDelay = Number(params.get('delay') ?? 30)
const now = Date.now()
const at = (s: number) => now - s * 1000
const hash1 = '3f9a1c2e7b5d40a18e6c2f0b9d7e4a1c'
const hash2 = '8b2d4e6f1a3c5e7092b4d6f8a0c2e4f6'
const diff = `diff --git a/src/export.js b/src/export.js
index 1a2b3c4..5d6e7f8 100644
--- a/src/export.js
+++ b/src/export.js
@@ -1,6 +1,14 @@
-export function exportOrders(orders) {
-  return ['订单号,数量', ...orders.map((o) => [o.id, o.qty].join(','))].join('\\n')
+const escape = (v) => (/[",\\r\\n]/.test(v) ? '"' + v.replaceAll('"', '""') + '"' : v)
+
+export function exportOrders(orders, { withNote = false } = {}) {
+  const head = withNote ? '订单号,数量,备注' : '订单号,数量'
+  const rows = orders.map((o) => {
+    const cells = [o.id, o.qty]
+    if (withNote) cells.push(escape(o.note ?? ''))
+    return cells.join(',')
+  })
+  return [head, ...rows].join('\\n')
 }
`
const testDiff = `diff --git a/test/export.test.js b/test/export.test.js
new file mode 100644
--- /dev/null
+++ b/test/export.test.js
@@ -0,0 +1,6 @@
+import { exportOrders } from '../src/export.js'
+test('默认导出保持两列', () => {
+  expect(exportOrders([{ id: 'A001', qty: 1 }])).toBe('订单号,数量\\nA001,1')
+})
`
const findings = [
  { id: 'F1', file: 'src/export.js', line: 9, severity: 'blocker' as const, title: '备注里的换行没有转义成合法 CSV', detail: 'escape 只在包含特殊字符时加引号，但 \\r\\n 混用时 Excel 会拆行。建议统一处理 \\r\\n 并补一个包含换行和双引号的测试。' },
  { id: 'F2', file: 'test/export.test.js', line: null, severity: 'minor' as const, title: '缺少勾选备注时的测试', detail: '只测了默认两列，建议补 withNote: true 的用例，覆盖空备注、逗号和双引号。' },
]
const review = (version: number, hash: string, stale: boolean) => ({
  id: 'r-' + version,
  version,
  hash,
  url: 'https://gateway.example.com/v1/chat/completions',
  host: 'gateway.example.com',
  model: 'deepseek-chat',
  files: [{ path: 'src/export.js', layer: '未暂存', bytes: 812, sent: 812 }],
  sentBytes: 4381,
  status: 'done' as const,
  findings,
  usage: { input: 1840, output: 236 },
  at: at(240),
  ended: at(225),
  stale,
})
const events: Task['events'] = [
  { seq: 1, at: at(900), title: '创建工作树 · 分支 corvix/1c2f9a0b · 基线 a1b2c3d', version: 1 },
  { seq: 2, at: at(880), title: '记录版本 v1.1', version: 1 },
  { seq: 3, at: at(600), title: '申请由 Codex 实施 · codex-cli 0.179.0', version: 1 },
  { seq: 4, at: at(590), title: '命令已受理 · 单次批准', version: 1 },
  { seq: 5, at: at(589), title: 'Codex 进程 51234 已启动', version: 1, output: true, kind: 'status' },
  { seq: 6, at: at(588), title: '会话 01a298fc-4317-7601-a02c-cb3bb0496fbb', version: 1, output: true, kind: 'session' },
  { seq: 7, at: at(560), title: '我先读导出器和现有测试，再按开关追加备注列。', version: 1, output: true, kind: 'message' },
  { seq: 8, at: at(540), title: '命令完成 · 退出码 0 · /bin/zsh -lc "npm test"', version: 1, output: true, kind: 'command' },
  { seq: 9, at: at(520), title: '已按开关追加备注列，默认导出保持两列；新增 test/export.test.js。换行加双引号的组合还没有测。', version: 1, output: true, kind: 'message', final: true },
  { seq: 10, at: at(519), title: '本轮结束 · 输入 72173（其中缓存 58962）· 输出 445 tokens', version: 1, output: true, kind: 'usage' },
  { seq: 11, at: at(515), title: '进程组退出，已核对磁盘', version: 2 },
  { seq: 12, at: at(514), title: '记录版本 v1.2', version: 2 },
]
const implementOp = {
  id: 'op-1',
  kind: 'implement',
  phase: '正常退出',
  generation: 1,
  version: 1,
  exit: 0,
  toolExit: 0,
  session: '01a298fc-4317-7601-a02c-cb3bb0496fbb',
  usage: { input: 72173, cached: 58962, output: 445 },
  lastMessage: '已按开关追加备注列，默认导出保持两列；新增 test/export.test.js。换行加双引号的组合还没有测。',
  ended: at(515),
}
function task(over: Partial<Task> = {}): Task {
  const base: Task = {
    id: '1c2f9a0b-5d6e-4f70-8a9b-0c1d2e3f4a5b',
    type: 'repo',
    title: '订单导出新增可选备注列',
    goal: '给订单导出增加可选的“备注”列。不勾选时保持旧模板的列名、顺序和内容；勾选后在末尾追加备注，空值、逗号、双引号和换行都要能正确还原。',
    conditions: [
      { id: 'C1', text: '不勾选时导出与旧模板逐字一致' },
      { id: 'C2', text: '勾选后只在末尾追加备注列' },
      { id: 'C3', text: '空值、逗号、双引号、换行都能正确还原' },
    ],
    state: '待返工',
    repo: {
      baseline: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      source: '/Users/demo/code/order-service',
      workspace: '/Users/demo/Applications/CorvixData/local/worktrees/1c2f9a0b-5d6e-4f70-8a9b-0c1d2e3f4a5b',
      branch: 'corvix/1c2f9a0b',
    },
    rev: 9,
    versions: [
      { hash: hash1, criteria: 1, head: 'a1b2c3d4e5f6', ref: 'corvix/1c2f9a0b', diff: [], untracked: [] },
      {
        hash: hash2,
        criteria: 1,
        head: 'a1b2c3d4e5f6',
        ref: 'corvix/1c2f9a0b',
        diff: [{ layer: '未暂存', file: 'src/export.js', text: diff }],
        untracked: [
          { file: 'test/export.test.js', bytes: 214, text: testDiff },
          { file: 'fixtures/big-sample.csv', bytes: 3_400_000, skipped: '超过 1 MB，不生成差异正文' },
        ],
      },
    ],
    events,
    evidence: [],
    decisions: [],
    operations: [implementOp],
    reviews: [review(2, hash2, false)],
    changed: true,
    locked: false,
    old: false,
    results: [
      { item: 'C1', status: '待验证' },
      { item: 'C2', status: '待验证' },
      { item: 'C3', status: '待验证' },
    ],
    passed: false,
  }
  return { ...base, ...over }
}

function make(): Data {
  const data: Data = {
    selected: undefined,
    history: 0,
    epoch: 1,
    serial: 1,
    outage: '',
    tasks: [],
    tools: { status: 'runnable', path: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', version: 'codex-cli 0.179.0' },
    opened: { path: '/Users/demo/code/order-service', branch: 'main', head: 'a1b2c3d4e5f6', dirty: false, dirtyCount: 0 },
    settings: {
      executor: { kind: 'cli', tool: 'codex' },
      reviewer: { kind: 'api', profile: 'p-0a1b2c3d', origin: 'settings' },
      envReviewer: { baseUrl: 'https://openrouter.ai/api/v1', model: 'env-model' },
      profiles: [
        {
          id: 'p-0a1b2c3d',
          name: 'OpenRouter',
          baseUrl: 'https://openrouter.ai/api/v1',
          model: 'deepseek/deepseek-v4.1-flash-1214',
          host: 'openrouter.ai',
          keySet: true,
          check: { ok: true, at: at(3600), stage: '文本响应', message: '收到回复：OK' },
        },
      ],
      clis: null,
    },
  }
  if (scene === 'empty') return data
  let t = task()
  if (scene === 'running')
    t = task({
      state: '执行中',
      locked: true,
      reviews: [],
      operations: [],
      op: { id: 'op-2', kind: 'implement', phase: '执行中', generation: 1, version: 1, pid: 51234, child: 51240 },
      events: events.slice(0, 10),
      versions: [task().versions[0]],
    })
  if (scene === 'unknown')
    t = task({
      state: '状态未知 · 停止未确认',
      locked: true,
      op: { id: 'op-3', kind: 'rework', phase: '状态未知 · 停止未确认', generation: 2, version: 2, pid: 51290, stopping: true },
    })
  if (scene === 'approve')
    t = task({
      reviews: [],
      state: '待复核',
      preview: {
        id: 'p-1',
        kind: 'review',
        phase: '',
        generation: 0,
        version: 2,
        url: 'https://gateway.example.com/v1/chat/completions',
        host: 'gateway.example.com',
        model: 'deepseek-chat',
        files: [
          { path: 'src/export.js', layer: '未暂存', bytes: 812, sent: 812 },
          { path: 'test/export.test.js', layer: '新文件', bytes: 214, sent: 214 },
        ],
        totalBytes: 4381,
        truncated: false,
        cost: '未知',
        body: '{"model":"deepseek-chat","stream":false,"messages":[{"role":"system","content":"你是一名独立的代码复核者……"},{"role":"user","content":"## 需求\\n给订单导出增加可选的“备注”列……"}]}',
      },
    })
  if (scene === 'stale') {
    const v3 = { ...task().versions[1], hash: 'c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3' }
    t = task({
      state: '待复验',
      versions: [...task().versions, v3],
      reviews: [review(2, hash2, true)],
      operations: [implementOp, { ...implementOp, id: 'op-r', kind: 'rework', version: 2, ended: at(60) }],
    })
  }
  // 内置智能体提出补丁，等待批准。
  if (scene === 'agent' || scene === 'agent-command')
    t = task({
      state: '执行中',
      locked: true,
      reviews: [],
      operations: [],
      versions: [task().versions[0]],
      events: events.slice(0, 6),
      op: {
        id: 'op-a',
        kind: 'implement',
        phase: '执行中',
        generation: 1,
        version: 1,
        pid: 52001,
        tool: { name: 'agent', path: '内置智能体', version: 'OpenRouter · deepseek/deepseek-v4.1-flash-1214' },
        pending:
          scene === 'agent'
            ? {
                id: 'pd-1',
                kind: 'patch',
                at: at(5),
                summary: '给导出增加可选备注列，默认关闭时保持旧模板不变',
                files: [
                  { path: 'src/export.js', action: 'modify', bytes: 812, diff: '@@ 第 3 行起 @@\n-export function exportOrders(orders) {\n+export function exportOrders(orders, { withNote = false } = {}) {\n+  const header = withNote ? [...BASE, \'备注\'] : BASE' },
                  { path: 'test/export.test.js', action: 'create', bytes: 214, diff: '@@ 第 1 行起 @@\n+import test from \'node:test\'\n+// 勾选备注时的用例' },
                ],
              }
            : { id: 'pd-2', kind: 'command', at: at(3), cmd: 'npm', args: ['test'], cwd: '任务工作树', purpose: '运行现有测试，确认默认导出未变' },
      } as any,
    })
  // 旧版本复核仍有效、当前版本的新复核失败：过期提示必须还在。
  if (scene === 'stale-failed') {
    const v3hash = 'c3d5e7f9a1b3c5d7e9f1a3b5c7d9e1f3'
    const v3 = { ...task().versions[1], hash: v3hash }
    t = task({
      state: '待复验',
      versions: [...task().versions, v3],
      reviews: [
        review(2, hash2, true),
        { ...review(3, v3hash, false), status: 'failed' as const, findings: undefined, usage: undefined, error: 'HTTP 502 · Bad Gateway' },
      ],
      operations: [implementOp, { ...implementOp, id: 'op-r', kind: 'rework', version: 2, ended: at(60) }],
    })
  }
  if (scene === 'accept')
    t = task({
      state: '待验证',
      reviews: [{ ...review(2, hash2, false), findings: [] }],
      evidence: [
        { item: 'C1', passed: true, at: at(120), source: 'manual', reference: 'npm test + 手工导出对比', note: '旧模板 3 笔订单逐字一致', version: 2 },
        { item: 'C2', passed: false, at: at(60), source: 'manual', reference: '导出文件', note: '备注列出现在第二列，不在末尾', version: 2 },
      ],
      results: [
        { item: 'C1', status: '通过' },
        { item: 'C2', status: '不通过' },
        { item: 'C3', status: '待验证' },
      ],
    })
  data.tasks = [t, task({ id: 'a7b8c9d0-0000-4000-8000-000000000002', title: '修复登录超时', state: '已验收', repo: { ...t.repo, source: '/Users/demo/code/account', branch: 'corvix/a7b8c9d0' } })]
  data.selected = t.id
  if (scene === 'settings-invalid' && data.settings) data.settings = { ...data.settings, reviewer: { kind: 'invalid', origin: 'settings' } }
  // 历史版本：查看 v1.1，复核记录属于 v1.2，不能混进来。
  if (scene === 'history') data.history = 1
  return data
}

let data = make()
const listeners = new Set<(m: { id?: string; data?: Data; error?: string }) => void>()
const emit = (id?: string, error?: string) => {
  data = { ...data, serial: data.serial + 1 }
  for (const cb of listeners) cb({ id, data, error })
}
window.workbench = {
  subscribe(cb) {
    listeners.add(cb)
    return () => listeners.delete(cb)
  },
  command(req: any) {
    // 只模拟少量交互，足够查看界面。
    const wait = req.type === 'pick-repo' || req.type === 'open-repo' ? openDelay : 30
    setTimeout(() => {
      // 打开仓库：结果带上请求编号。路径里含 fail 时模拟打开失败（调度器会作废旧结果）。
      if (req.type === 'pick-repo' || req.type === 'open-repo') {
        const path = req.path ?? '/Users/demo/code/order-service'
        if (/fail/.test(path)) {
          data = { ...data, opened: null }
          return emit(req.id, '不是 Git 仓库：' + path)
        }
        data = { ...data, opened: { branch: 'main', head: 'a1b2c3d4e5f6', dirty: false, dirtyCount: 0, path, req: req.id } }
        return emit(req.id)
      }
      // 设置：只模拟显示，不碰钥匙串。
      if (req.type === 'settings') {
        const st = data.settings!
        if (req.action === 'detect')
          data = {
            ...data,
            settings: {
              ...st,
              clis: {
                codex: { tool: 'codex', status: 'runnable', path: '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex', version: 'codex-cli 0.179.0' },
                claude: { tool: 'claude', status: 'login-unknown', path: '/Users/demo/.nvm/versions/node/v22.14.0/bin/claude', version: 'claude 2.1.351 (Claude Code)' },
              },
            },
          }
        else if (req.action === 'set-role')
          data = { ...data, settings: { ...st, [req.role]: req.value && { ...req.value, ...(req.role === 'reviewer' ? { origin: 'settings' } : {}) } } }
        else if (req.action === 'save-profile') {
          if (/^http:\/\/(?!127\.0\.0\.1|localhost)/.test(req.profile.baseUrl)) return emit(req.id, '复核服务地址必须是 https，或本机回环地址上的 http')
          const id = req.profile.id ?? 'p-' + Math.random().toString(16).slice(2, 10)
          const host = new URL(req.profile.baseUrl).host
          const next = { id, name: req.profile.name, baseUrl: req.profile.baseUrl, model: req.profile.model, host, keySet: !!req.key || !!st.profiles.find((p) => p.id === id)?.keySet }
          data = { ...data, settings: { ...st, profiles: [...st.profiles.filter((p) => p.id !== id), next] } }
        } else return emit(req.id, '预览页只模拟显示，不执行「' + req.action + '」')
        return emit(req.id)
      }
      if (req.type === 'select') {
        data = { ...data, selected: req.task, history: req.history ?? 0 }
        return emit(req.id)
      }
      emit(req.id, req.type === 'read' ? undefined : '预览页只模拟显示，不执行「' + req.type + '」')
    }, wait)
  },
}
await import('../src/main.tsx')
