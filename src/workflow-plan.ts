export type Role = 'analyst' | 'dev' | 'qa' | 'arch'
export type WorkflowNode = {
  id: string
  title: string
  kind: 'step' | 'parallel' | 'approval'
  roles: Role[]
  needs: string[]
}
export type Workflow = { version: 1; name: string; nodes: WorkflowNode[] }

// 编辑和派发共用同一个纯函数，避免两套依赖规则发生漂移。
export { analyze } from '../runtime/workflow-plan.mjs'
