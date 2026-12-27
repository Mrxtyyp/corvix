import type { Task } from './model'

// 表单校验长度和实际发送使用同一组字段，包含当前任务和版本。
export function commandHeader(t: Task | undefined, epoch: number | undefined, id: string, type: string) {
  return {
    id,
    type,
    protocol: 1,
    task: t?.id,
    rev: t?.rev,
    epoch,
    version: t?.versions.length,
    op: t?.op?.id || t?.preview?.id,
    generation: t?.op?.generation,
  }
}
