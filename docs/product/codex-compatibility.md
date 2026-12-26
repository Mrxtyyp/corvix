# Codex 接口兼容矩阵

Corvix 的项目对话通过 `codex app-server` 工作，这个接口仍标为实验性。下表区分两种验证：替身回放只说明 Corvix 遇到这种情况时怎么处理，不能证明某个 Codex 版本可用。

## 真实 CLI 验证

| 版本 | 日期 | 范围 |
| --- | --- | --- |
| codex-cli 0.179.0 | 2026-12-22 | 项目对话的接口，见 `runtime/codex-chat-runner.cjs` 开头的说明 |
| 其他版本 | 未验证 | 升级后需要重新核对 |

## 替身回放

运行 `node --test test/codex-replay.test.mjs test/chat-codex.test.mjs`。不启动真实 Codex，不联网。

| 情况 | 处理 | 用例 |
| --- | --- | --- |
| 返回里没有审批人、沙箱类型、联网状态或可写目录 | 不发送消息，说明原因 | `codex-replay` |
| 审批人被改写，或沙箱比要求的宽 | 不发送消息，说明原因 | `chat-codex` |
| 接续旧会话时权限字段不全 | 不发送，也不改用新会话绕过 | `codex-replay` |
| 接续时返回另一个会话 | 不发送 | `chat-codex` |
| 不支持 `initialize`、`thread/start` 或 `turn/start` | 这一轮失败，写明接口名 | `codex-replay` |
| 不支持 `thread/resume` | 新开会话并带上之前的对话 | `codex-replay` |
| 不支持 `thread/turns/list`，无法核实上一条消息 | 新开会话并带上全部对话 | `chat-codex` |
| 回执晚于回复和结束通知 | 按轮次编号归到本轮，只记一次 | `codex-replay` |
| 别的会话或旧轮次的结果迟到 | 忽略，不提前结束本轮 | 两个文件都有 |
| 通知缺少字段 | 忽略这一条并写明类型，本轮继续 | `codex-replay` |
| 没见过的通知 | 忽略 | `codex-replay` |
| 审批请求缺字段或编号对不上 | 自动拒绝，不拿给用户 | 两个文件都有 |
| 开始一轮的返回里没有轮次编号 | 这一轮失败并结束进程 | `codex-replay` |

## 未覆盖

- 其他 Codex 版本的真实行为，以及登录、额度和网络错误。
- 受理后一直没有结束通知时，对话会等到用户点停止，目前不会自动判定失败。
- 结束通知本身缺少轮次编号时无法归属，处理同上。
