const { isUtf8 } = require('node:buffer')
const childProcess = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { gitEnv } = require('./repo.cjs')

const MAX_BYTES = 256 * 1024

function valid(value) {
  if (value === null) return true
  if (!Buffer.isBuffer(value) || value.length > MAX_BYTES || !isUtf8(value)) return false
  // 极小的二进制图片也可能全是可打印字节。名称和 Git 属性由调用方另外核对。
  const text = value.toString()
  if (/^P[4567](?:\s|#)/.test(text)) {
    // Netpbm 尺寸之间也可带多行注释，先按标记分隔，避免把普通的 P4 需求标题当作图片。
    const header = value.toString('latin1').replace(/#[^\r\n]*/g, (s) => ' '.repeat(s.length))
    if (/^P7\s+(?:WIDTH|HEIGHT|DEPTH|MAXVAL|TUPLTYPE)\s/.test(header)) return false
    const fields = /^P4\s+(\d+)\s+(\d+)\s/.exec(header) ?? /^P[56]\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(header)
    if (fields) {
      const width = Number(fields[1]), height = Number(fields[2]), max = Number(fields[3] ?? 1)
      const row = header[1] === '4' ? Math.ceil(width / 8) : width * (header[1] === '6' ? 3 : 1) * (max < 256 ? 1 : 2)
      if (width > 0 && height > 0 && max > 0 && max < 65536 && row * height <= value.length - fields[0].length) return false
    }
  }
  if (/^(?:!<(?:arch|thin)>\n|GIF8[79]a|%PDF-|RIFF.{4}WEBP)/.test(text)) return false
  return !/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)
}

function equal(a, b) {
  return a === b || (a !== null && b !== null && a.equals(b))
}

function trial(base, left, right, dataRoot) {
  // 共用编号，只保留行的相等关系。保留末尾 LF 的有无，空文件不产生编号。
  const ids = new Map()
  function encode(buffer) {
    return buffer.toString().replace(/[^\n]*\n|[^\n]+$/g, (line) => {
      if (!ids.has(line)) ids.set(line, ids.size + 1)
      return ids.get(line) + (line.endsWith('\n') ? '\n' : '')
    })
  }

  // Windows 没有固定 /tmp。只用调度器已经核实的本机数据目录，不信任仓库或 TEMP。
  const root = process.platform === 'win32' ? dataRoot : fs.realpathSync('/tmp')
  if (!root || fs.realpathSync.native(root) !== root) return null
  const dir = fs.mkdtempSync(path.join(root, 'corvix-compare-'))
  const created = []
  function write(name, buffer) {
    const file = path.join(dir, name)
    const fd = fs.openSync(file, 'wx', 0o600)
    created.push(file)
    try {
      fs.writeFileSync(fd, encode(buffer))
    } finally {
      fs.closeSync(fd)
    }
  }

  try {
    write('base', base)
    write('left', left)
    write('right', right)
    const result = childProcess.spawnSync(require('./platform.cjs').gitBin, ['merge-file', '--stdout', '-q', 'left', 'base', 'right'], {
      windowsHide: true, cwd: dir,
      env: { ...gitEnv, GIT_CEILING_DIRECTORIES: root },
      stdio: 'ignore',
      timeout: 2000,
      killSignal: 'SIGKILL',
    })
    if (result.error || result.signal) return null
    return result.status
  } finally {
    // 即使某项清理失败也尝试其余项，绝不递归删除未知文件。
    let failed = false
    for (const file of created) {
      try { fs.unlinkSync(file) } catch { failed = true }
    }
    fs.rmdirSync(dir)
    if (failed) throw new Error('临时文件清理失败')
  }
}

// 调用方还须核对文件类型和 Git 属性，不能只靠字节推断文本格式。
function compare(base, left, right, dataRoot) {
  const unknown = { kind: 'unknown', reason: '本次内容试算无法确认，待核实' }
  try {
    if (![base, left, right].every(valid)) return unknown
    if (equal(left, right)) return { kind: 'same', reason: '本次对比两侧内容相同' }
    if (equal(base, left) || equal(base, right)) return { kind: 'clean', reason: '本次对比仅一侧有变化' }
    if (base === null) return { kind: 'conflict', reason: '本次对比两侧新增内容不同' }
    if (left === null || right === null) return { kind: 'conflict', reason: '本次对比一侧删除，另一侧修改' }

    const status = trial(base, left, right, dataRoot)
    if (status === 0) return { kind: 'clean', reason: '本次文本试算未发现冲突' }
    // merge-file 返回冲突数，最多 127。其他退出状态不能当作试算结论。
    if (Number.isInteger(status) && status > 0 && status <= 127) {
      return { kind: 'conflict', reason: '本次文本试算发现区段冲突' }
    }
  } catch {
    // 文件系统和进程异常可能含路径或输入细节，不向调用方透传。
  }
  return unknown
}

module.exports = { compare }
