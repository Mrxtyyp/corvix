// Claude Code 替身：记下每次收到的参数和正文，按环境变量回复。
import fs from 'node:fs'
import path from 'node:path'
import { tempDir } from './harness.mjs'

export function fakeClaude(t, vars = {}) {
  const dir = tempDir(t, 'cx-fc-')
  const record = path.join(dir, 'claude-calls.ndjson')
  const file = path.join(dir, 'claude')
  const lines = Object.entries({ FAKE_CLAUDE_RECORD: record, ...vars }).map(([k, v]) => `export ${k}='${v}'`)
  const script = path.join(import.meta.dirname, '../fixtures/fake-claude.mjs')
  fs.writeFileSync(file, ['#!/bin/sh', ...lines, `exec '${process.execPath}' '${script}' "$@"`, ''].join('\n'), { mode: 0o755 })
  const calls = () => (fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [])
  return { file, calls }
}
