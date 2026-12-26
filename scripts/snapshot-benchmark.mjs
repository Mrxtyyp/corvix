// node scripts/snapshot-benchmark.mjs。只在临时 Git 仓库造数据，不依赖已有仓库或工作树。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { git } from '../runtime/repo.cjs'
import { snapshot, version } from '../runtime/snapshot.cjs'

const longName = 'z/' + 'segment-0123456789/'.repeat(12) + 'tail.txt'
const binary = Buffer.from([0, 1, 2, 3])
const tail = 'a'.repeat(255)

function generate(dir, count) {
  git(dir, ['init', '-q', '-b', 'main', '--template='])
  for (let i = 0; i < count; i++) fs.writeFileSync(path.join(dir, i + '.txt'), 'base ' + i + '\n')
  git(dir, ['add', '.'])
  git(dir, ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base'])
  fs.appendFileSync(path.join(dir, '0.txt'), 'changed\n')
  for (let i = 0; i < count - 2; i++) fs.writeFileSync(path.join(dir, 'new-' + i + '.txt'), tail + '\n')
  fs.writeFileSync(path.join(dir, 'sample.bin'), binary)
  fs.mkdirSync(path.join(dir, path.dirname(longName)), { recursive: true })
  fs.writeFileSync(path.join(dir, longName), tail + 'A')
}

// 每次扫描单独启动 Node。计时只含 snapshot，峰值为该进程截至扫描结束的 RSS（含 Node，不含 Git 子进程）。
function measure(dir) {
  const baseline = git(dir, ['rev-parse', 'HEAD']).trim()
  const start = performance.now()
  const snap = snapshot(dir, baseline, 1)
  const ms = performance.now() - start
  const peakKiB = process.resourceUsage().maxRSS
  const saved = version(snap, 1)
  const bytes = (files) => files.reduce((sum, f) => sum + Buffer.byteLength(f.text ?? ''), 0)
  assert.deepEqual(snap.layers.map((x) => x.file), ['0.txt'])
  assert.match(snap.untracked.find((x) => x.file === 'sample.bin').text, /Binary files/)
  assert.equal(snap.untracked.at(-1).file, longName)
  return {
    ms: Number(ms.toFixed(2)), peakKiB, files: snap.untracked.length, hash: snap.hash,
    diffBytes: bytes(snap.layers) + bytes(snap.untracked),
    savedBytes: bytes(saved.diff) + bytes(saved.untracked),
    truncated: saved.truncated, tailBytes: Buffer.byteLength(saved.untracked.at(-1).text),
  }
}

function benchmark(count) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-snapshot-'))
  try {
    generate(dir, count)
    const scan = () => JSON.parse(execFileSync(process.execPath, [import.meta.filename, '--scan', dir], { encoding: 'utf8' }))
    const first = scan()
    const repeat = scan()
    assert.equal(first.files, count)
    assert.equal(repeat.hash, first.hash)
    // 只改长路径文件的最后一个字节。最大样例中整个文件的正文都在留档上限之外。
    fs.writeFileSync(path.join(dir, longName), tail + 'B')
    const changed = scan()
    assert.notEqual(changed.hash, first.hash)
    assert.equal(changed.diffBytes, first.diffBytes)
    if (count === 10000) {
      assert.ok(first.truncated && changed.truncated)
      assert.equal(first.tailBytes, 0)
      assert.equal(changed.tailBytes, 0)
      assert.ok(first.savedBytes < first.diffBytes)
    } else {
      assert.equal(first.truncated, false)
      assert.equal(first.savedBytes, first.diffBytes)
    }
    return {
      tracked: count, untracked: first.files, firstMs: first.ms, repeatMs: repeat.ms, changedMs: changed.ms,
      peakKiB: Math.max(first.peakKiB, repeat.peakKiB, changed.peakKiB),
      diffBytes: first.diffBytes, savedBytes: first.savedBytes, truncated: first.truncated,
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--scan') {
  console.log(JSON.stringify(measure(process.argv[3])))
} else {
  console.log(process.version, process.platform, process.arch)
  console.table([100, 1000, 10000].map(benchmark))
}
