// #73 独立演示。只接受逐请求的合成记录，不读取应用数据库或任何本地配置。
import { pathToFileURL } from 'node:url'

const roles = new Map([['writer', '撰写岗'], ['reviewer', '复核岗']])
const models = new Map([['a', '模型甲'], ['b', '模型乙']])
const sources = new Set(['billed', 'list', 'byok', 'points'])
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null

function normalize(r) {
  if (![r.task, r.id].every(x => typeof x === 'string' && x.trim())) throw Error('缺少任务或请求编号')
  if (count(r.ended) === null || r.ended >= 253402300800000) throw Error('缺少有效结束时间')
  const source = sources.has(r.source) ? r.source : 'unknown'
  const role = roles.get(r.role) ?? '其他岗位'
  const model = models.get(r.model) ?? '其他模型'
  const input = count(r.input)
  const cached = input !== null && count(r.cached) !== null && r.cached <= input ? r.cached : null
  const output = count(r.output)
  const value = source === 'unknown' ? null : count(source === 'points' ? r.points : r.nanoUSD)
  return { ended: r.ended, role, model, source, input, cached, output, value }
}

function sum(a, b) {
  if (a === null || b === null) return null
  if (!Number.isSafeInteger(a + b)) throw Error('合计超过安全整数范围')
  return a + b
}

function dollars(n) {
  if (n === null) return null
  const digits = n.toString().padStart(10, '0')
  return digits.slice(0, -9) + '.' + digits.slice(-9)
}

export function summarize(records) {
  const seen = new Map()
  const groups = new Map()
  for (const raw of records) {
    const r = normalize(raw)
    // 编号仅用于去重和计数。只对核对字段比较，忽略提示词等附带内容。
    const identity = JSON.stringify([raw.task, raw.id])
    const signature = JSON.stringify(r)
    if (seen.has(identity)) {
      if (seen.get(identity) !== signature) throw Error('同一请求有冲突记录')
      continue
    }
    seen.set(identity, signature)
    const { role, model, source, value } = r
    const day = new Date(r.ended).toISOString().slice(0, 10)
    const key = [day, role, model].join('/')
    if (!groups.has(key)) groups.set(key, {
      day, role, model, tasks: new Set(), requests: 0, input: 0, output: 0, cached: 0,
      billed: null, estimate: null, points: null, unknown: 0, sources: new Set(),
    })
    const g = groups.get(key)
    g.tasks.add(raw.task)
    g.sources.add(source)
    g.requests++
    for (const k of ['input', 'output', 'cached']) g[k] = sum(g[k], r[k])
    if ([r.input, r.output, r.cached, value].includes(null)) g.unknown++
    if (value === null) continue
    if (source === 'points') g.points = sum(g.points ?? 0, value)
    else {
      const field = source === 'billed' ? 'billed' : 'estimate'
      g[field] = (g[field] ?? 0n) + BigInt(value)
    }
  }
  return [...groups.keys()].sort().map(key => {
    const g = groups.get(key)
    return { ...g, tasks: g.tasks.size, sources: [...g.sources].sort().join('+'),
      billed: dollars(g.billed), estimate: dollars(g.estimate) }
  })
}

// 所有文本单元格均来自固定枚举或 UTC 日期，不把记录中的自由文本拼进表格。
export function csv(records) {
  const lines = ['日期UTC,岗位,模型,任务数,请求数,输入,输出,缓存命中,已知实际USD,已知估算USD,已知积分,未知次数,来源,口径']
  for (const g of summarize(records)) {
    lines.push([g.day, g.role, g.model, g.tasks, g.requests, g.input, g.output, g.cached,
      g.billed, g.estimate, g.points, g.unknown, g.sources, '合成逐请求-v1'].join(','))
  }
  return lines.join('\n') + '\n'
}

const first = {
  task: 'demo1', id: 'r1', ended: Date.UTC(2026, 11, 24, 23, 59, 59), role: 'writer', model: 'a',
  input: 120, output: 20, cached: 30, source: 'billed', nanoUSD: 3000000,
}
export const sample = [
  first, { ...first },
  { ...first, task: 'demo2', source: 'list', nanoUSD: 250000 },
  { ...first, task: 'demo2', id: 'r2', source: 'points', points: 4, nanoUSD: undefined },
  { ...first, id: 'r3', role: 'reviewer', model: 'b', source: 'byok', nanoUSD: 1200000 },
  { ...first, id: 'r4', ended: first.ended + 1000, cached: null, nanoUSD: null },
]
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.stdout.write(csv(sample))
