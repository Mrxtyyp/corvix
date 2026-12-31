# Codex upgrades and conversation recovery

[简体中文与完整回放矩阵](codex-compatibility.md) · [Tracking issue #46](https://github.com/iquhe/corvix/issues/46)

## Continue a conversation after an upgrade

1. Open 模型与工具 → 终端智能体, expand Codex and click 刷新 (Refresh). Check the executable path and version. A manually chosen path takes priority. If the file moved, restore it or select the new executable and confirm where your messages will go.
2. If the status reads [登录未知 (login unknown)](../assets/desk-cli-login.png), run `codex login` with that installation. Refresh again. Checking the version and login does not send a chat message. Corvix also checks availability before sending.
3. Reopen the original conversation and check the last reply. For a pending operation, check the workspace and provider activity. Once the process and its children have exited, use 核实进程与磁盘 (Verify process and disk). If the original outcome is unknown, review it before sending anything again.
4. Ask the next question. If the installed CLI lacks a resume method, Corvix explains why it starts a new thread and includes recent history. A change in permissions or a mismatched thread blocks delivery.

## What we checked on December 31, 2026

**Live on Apple silicon** · In an isolated empty directory, we used the official npm binaries for Codex 0.179.0 and 0.180.0 through one manually selected test entry point. We checked package integrity and macOS signatures. Four read-only synthetic requests ran on an existing subscription. The system installation and everyday login were unchanged.

| Check | Observed result |
| --- | --- |
| First question on 0.179.0 | The reply arrived before the last helper exited. The original run required manual verification and its outcome remained unknown. |
| Missing executable, then a blank login profile on 0.180.0 | Both attempts were blocked before a new operation or remote request. Refresh reflected the restored login. |
| Two follow-ups on 0.180.0 | The original thread resumed twice. Each turn sent only its new question. The third turn also had a late helper exit and completed automatically with the fix. |
| Stop in a separate thread | One interrupt was sent. Local exit was verified. There was no final remote event, so cancellation and billing remain unconfirmed. |

Computer Use covered path selection, login state, refresh, one live follow-up and checks after reopening the app. The other requests ran through the same profile's scheduler. We did not test a live token expiring mid-session, other version pairs, real Windows accounts or provider outages.

**Offline regression** · [Candidate c1bc586](https://github.com/iquhe/corvix/commit/c1bc5866e88cafb95393eb37053313fa5cdbbc7e) · [Windows x64 CI](https://github.com/iquhe/corvix/actions/runs/52893962438)

The Windows native fixture runs the same JavaScript protocol replay as macOS. Run `node scripts/windows/build-host.cjs` first on Windows. The first two commands below exercise the Windows CLI job. The last command runs the broader macOS suite.

```sh
node --test test/codex-continuity.test.mjs
node --test --test-name-pattern="手选路径同址升级|重启后接口降级|这个版本不支持|不支持接续旧会话|存盘后断开再重启|结束通知缺轮次编号" test/codex-replay.test.mjs
node --test --test-concurrency=2 test/cli-discovery.test.mjs test/codex-replay.test.mjs test/chat-codex.test.mjs test/claude-executor.test.mjs test/cli-review.test.mjs test/codex-continuity.test.mjs
```

- Old protocol methods, rejected resume parameters and incomplete history are tested with fixtures. Reconstruction keeps up to 60,000 UTF-16 code units of background, dropping a whole surrogate pair if the cut falls inside it. The current question and interruption notice stay intact.
- On Windows, Corvix asks the wrapper to interrupt the turn before the process tree timeout. Repeated stops issue one interrupt. If an older CLI refuses and a child keeps the pipe open, allow up to 7.5 seconds for the fallback. A local stop cannot establish the provider's final outcome.
- On macOS an ordinary Codex chat can finish after a late helper exits when delivery, completion, identity, workspace version and exit receipts match. A restart still requires manual verification. A changed workspace or failed exit leaves the outcome unknown.

## Other tools

Earlier [Claude Code and DeepSeek Harness tests](acceptance.md#terminal-chat) covered Claude Code 2.1.351 login diagnostics, DeepSeek Harness 0.3.0-rc.2 discovery and model listing, and offline chat replays. Live multi-turn replies remain unverified for both. [Antigravity 1.6.5](acceptance.md#acp) had one live text exchange on Mac and offline ACP recovery tests on both platforms. These results do not establish live recovery after an upgrade for any of the three tools.
