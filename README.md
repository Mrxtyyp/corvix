[English](README.md) / [简体中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/corvix-logo-origami-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/corvix-logo-origami-light.svg">
  <img alt="Corvix" src="docs/assets/corvix-logo-origami-light.svg" width="72" height="72">
</picture>

# Corvix

**Build, test and review code with a team of agents on your Mac or Windows PC. Create images and videos on a local canvas.**

Corvix is a local-first desktop workbench. Set up a service or CLI once and pick a compatible model for each agent, conversation, task, review or canvas card. Coding tasks use separate Git worktrees, with reviews and acceptance records tied to each version. The canvas works without a repository.

> **Alpha · macOS on Apple silicon and Windows x64 developer preview · Chinese interface**
> Source on `alpha/integration` is at `0.2.0-beta.1` (unreleased). The [Apple silicon prerelease 104.5.11](https://github.com/iquhe/corvix/releases/tag/v0.1.4-rc.5-build.104.5.11) is an earlier build. See the [release notes](CHANGELOG.md).

[Quick start](#quick-start) · [Task center](#task-center) · [Install and upgrade](docs/product/install-checklist.en.md) · [Project board](https://github.com/users/iquhe/projects/1/views/1) · [Available tasks](https://github.com/users/iquhe/projects/1/views/5)

![Light workbench with a dedicated Skills entry](docs/assets/desk-start.png)

**Light workbench.** The source build now uses a single light interface, including for existing profiles. Your projects and model settings carry over. Earlier installers keep their original interface.

- Enter a goal in 对话 (Chats) to preview a plan, or select 项目对话 to open a local project. Local planning runs offline. Optional advice and dispatch each require confirmation.
- Press **⌘K** (**Ctrl+K** on Windows) and start typing. Use ↑ or ↓ to select a task, conversation, member, Skill or changed file name. Press Return to open it or Esc to cancel. [See search in action](docs/assets/desk-search.png). Use **⌘B** (**Ctrl+B** on Windows) to toggle the list or use the menu at the top left in a narrow window.
- **Find team tasks by project.** In global search or 资料库 (Library), enter `门店 导出 架构` to find a store export task with an architect. For records without a project name, try `独立空间 架构 检查`. Terms can appear in any order and must match the same record. [Project search](docs/assets/desk-project-search.png) · [Independent workspace](docs/assets/desk-project-independent.png) · [Library](docs/assets/desk-project-library.png)
- For duplicate task titles, the [inbox](docs/assets/desk-project-inbox.png), search results and library show the project name. When project names also match, search for the displayed code such as `#15c209b`. Filtering never dispatches a task. [Acceptance checks](docs/product/acceptance.en.md#a26-projects)
- Browse runs by project in 会话 (Sessions). Inspect files and changes in 工作区 (Workspace), look up versions in 资料库 (Library) and edit templates in 自动化 (Automation).
- The inbox separates pending, running, failed and unresolved work. The latest delivery shows formal results. Open the task center to read replies to separate questions.
- **Inbox → Projects (收件箱 → 项目).** See running tasks, items awaiting action and exceptions by project. Click a count to open a single task or choose from several. A parallel review counts once. [Exceptions awaiting verification appear first](docs/assets/desk-project-verify.png). Opening a task never retries it. [Counting rules](docs/product/acceptance.en.md#a26-overview) · [Parallel project checks](docs/product/acceptance.en.md#a26-parallel)
- If parallel reviews stop, follow the [inbox arrow](docs/assets/desk-inbox-recovery.png) to check each role. A process can exit with its result still unknown. Check the original conversation, worktree and bill before previewing who will retry. Canceling sends nothing. Confirming may incur another charge. [Recovery checks](docs/product/acceptance.en.md#a25-recovery)
- Usage covers local runs, preparation requests and independent reviews. Missing charges are marked unknown. Check each canvas for generation costs and your account for official credit transactions.

![Open the two pending tasks for one project in the inbox](docs/assets/desk-project-overview.png)

*Screenshots use the macOS desktop build and isolated demo data. Model responses, costs and reviews are illustrative.*

## What it does

- **Task center.** Send one delivery to separate testing and architecture roles in parallel. Confirm the round and version before requesting changes or accepting a delivery. If the task changes, check the new version before confirming.
- **Infinite canvas.** Connect text and reference images to image or video generation cards. Run cards in batches and compare versions. The canvas list counts missing charges and updates the total when the provider reports them.
- **Agent center.** Start from a template and configure a role's instructions, model, skills, working directory and permissions. Browse chat history by role.
- **Project conversations.** Open a project and talk it through before changing anything. For larger work, ask for a step-by-step plan, confirm it, then review and accept one step at a time.
- **Single tasks.** For small work with a clear goal, write the acceptance criteria and hand it over.
- **Shared model settings.** Manage service URLs, API keys and local CLIs in one place. Switch models in project chats or keep an agent's conversations tied to its configured model.
- **Independent review.** Filter files by path, expand diffs and check your selection. Corvix flags file count and path length limits before preview. Inspect the request before sending and choose which findings to send back for rework.
- **Privacy cleanup.** Text saved later as a model key is removed from canvases, moved canvases and generation records. File names containing a saved key are masked in the change list, and cleanup state survives restarts.
- **Skills.** Write a routine down once as a skill, then type `/` in a conversation to use it. Skills can be written, imported and exported, or installed and updated from public GitHub repositories.
- **Acceptance by version.** You record the evidence for each criterion. The executor’s own account and the review findings are for reference only. If you make a mistake, check the criterion again on the same version. The latest check counts.
- **Visible usage.** Each turn shows the model, duration, cache hit rate and cost. Codex usage is converted at OpenAI’s list prices as an equivalent, OpenRouter shows the charge it reports, and anything that cannot be worked out is shown as unknown.

![Versioned changes and review scope in the workspace.](docs/assets/desk-workspace.png)

## Quick start

### Windows x64 developer preview

**Test installer.** Verify the source and checksum, exit Corvix and double-click the preview MSI. It adds desktop and Start menu shortcuts for the current user. To upgrade, quit Corvix and open a newer MSI. Uninstalling from Windows Settings keeps your projects, canvases, settings and system credentials. Keep extracted ZIP files outside the MSI installation folder.

[Installer checks](docs/product/acceptance.en.md#a23-msi) · [Windows About screenshot](docs/assets/windows-about.png)

**From source.** Use Git for Windows, Node.js 22.14 or later, npm 11 or later and .NET Framework 4.x. In PowerShell, open the source directory and run the following commands.

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run runtime
npm.cmd start
```

Source builds keep data under `installs` in the repository. When testing the preview ZIP, extract it first and start `Corvix.exe`. Data stays in `%LOCALAPPDATA%\Corvix\local`. Select native `.exe` files for local CLIs. MSI and ZIP builds are unsigned and for local testing only. No public Windows release or online updates are available. Stop if Windows blocks the package. [Build and test](scripts/windows/README.md) · [Verification](docs/product/acceptance.en.md#a23)

### Installing the macOS test DMG

Apple silicon test build `104.5.11` is Developer ID signed and notarized by Apple. It declares macOS 13 as its minimum. Verify the source, filename and [SHA-256 digest](docs/product/acceptance.en.md#a22-notary). Share only the final `-notarized.dmg`. Keep intermediate and ad hoc builds local. If macOS blocks the app, stop, record the message and see [Apple’s guidance](https://support.apple.com/en-us/102445).

1. Drag Corvix into Applications. Eject the disk image and open the installed copy.
2. Before updating, finish any running tasks, quit and replace only the app. New installs use `~/Library/Application Support/Corvix/local` for data and `~/Library/Logs/Corvix` for logs.
3. **Upgrading from an older build?** The first upgrade in place keeps the original `CorvixData`. If you moved the app first and see an empty list, choose **Corvix → 接续旧版数据…** in the menu bar. Select the original `CorvixData` folder, confirm, quit and reopen. Use **显示当前数据文件夹** to locate the active store.

![Drag Corvix into Applications in the private DMG](docs/assets/mac-install-notarized.png)

Finish reviews, handoffs, model checks and canvas generation before switching. Corvix records the location and keeps both stores separate. Leave the original data and parent folders in place to preserve worktree paths. Avoid downgrading until compatibility has been verified. [Upgrade checklist](docs/product/install-checklist.en.md) · [Build, sign and notarize the DMG](scripts/macos/README.md)

### Check for updates on macOS

Open **Corvix → 关于 Corvix** (About) or use the same tab in Settings. Choose a channel and click **检查更新**. Stable is the default. Enable periodic checks to check at startup and every 24 hours while running. No sign-in is required. Downloading and restarting each require your approval.

Save drafts first. If work is running or its outcome is uncertain, finish it or verify the result before restarting. Switching channels clears the pending update and never downgrades the app. Build `104.5.11` needs a manual upgrade when the first updater-enabled DMG becomes available. The update service has to be enabled separately.

![Update panel with a simulated beta release](docs/assets/desk-updates.png)

[Verification and limitations](docs/product/acceptance.en.md#a22-update) · [Small window](docs/assets/desk-updates-small.png)

### Run from source on macOS

Use a Mac with Apple silicon, Git, Xcode Command Line Tools, Node.js 22.14 or later and npm 11 or later. Source builds compile the local PTY helper with Clang. The packaged app includes the helper. The first installation downloads the dependencies and the Electron runtime.

```sh
git clone --branch alpha/integration https://github.com/iquhe/corvix.git
cd corvix
git rev-parse --short HEAD
npm ci --ignore-scripts
npm run runtime
mkdir -p installs
npm start
```

The first launch creates a locally signed `Corvix.app` under `.cache/` and reuses it afterward. The official Electron installation is not modified.

### Sign in from the desktop app

Select the bottom-left avatar to sign in or register. Enter the username or email and password you registered on the website. Use [前往官网注册](https://corvix.cc/register) to register or choose browser authorization and enter the one-time code from your own computer. Third-party sign-in becomes available when the service is configured.

Sign-in is optional. The desktop session lasts 30 days and is stored in macOS Keychain or Windows Credential Manager. Signing in does not sync projects, chats or boards. If you choose a hosted chat model, requests pass through the Corvix service to the provider. Each request spends credits, including model checks and additional calls within a turn. Your own API services and local CLIs do not spend Corvix credits. Earlier private test DMGs lack this sign-in screen.

**Upgrading from an older build?** Sign in again with your existing [corvix.cc](https://corvix.cc) account or [pair your device](https://corvix.cc/device). Corvix does not forward old sign-in credentials to the new domain. Review and revoke unused devices in your [account](https://corvix.cc/account).

For a unique match on the same account and model, choose 更新旧版授权 (Update previous authorization). Confirm to keep the service ID and role selections while replacing the key for `https://corvix.cc/v1`. Run the model check again and review data-sharing permissions before use. Checks may consume credits. If the match is ambiguous, review the old configuration, then add and select the service manually. [Migration and rollback checklist in Chinese](docs/product/official-domain.md)

![Sign in, authorize a device or continue locally.](docs/assets/desk-login.png)

![An example user reviews the new authorization before updating the saved service. No model request is sent.](docs/assets/desk-account-migration.png)

### Try the canvas

![Local canvas and connected cards](docs/assets/desk-canvas.png)

1. Select 画布 → 新建画布 (Canvas → New canvas). Choose 放一组示例 (Add example cards), drag in a local image or add a text card. You can arrange, connect and save cards without a model.
2. Drag from the dot on the right of a card to 生成图片 (Generate image) or 生成视频 (Generate video). Choose the service, model and parameters in the right panel. Check the prompt, reference images, recipient and cost before submitting.
3. Results are kept as versions. Choose 用这个 (Use this) to select the result for connected cards. When a video job has a remote ID, Corvix can resume checking it after a restart. Stopping local polling may leave the remote job running and billable. If the submission status is unclear, check the provider's records before submitting again.
4. Deleting a card that is still generating asks whether to stop it first. Results and costs from deleted cards are listed under 没有卡片的生成记录 (Runs without a card) in the canvas overview. Select 放回卡片 (Put card back) to view them again.

### Start a project conversation

1. **Open a project.** On the [home screen](docs/assets/desk-first.png), select 项目对话 and open a local project. If Codex is unavailable, [check the CLI path or connect a model service](docs/assets/desk-cli-fix.png). Register your endpoint, credentials or CLI path once in shared settings.
2. **Select a model.** Enter the chat model ID in [Model services](docs/assets/desk-chat-models.png) and save. The optional 远程检测 action sends up to three fixed samples and may incur charges. An API model must pass the tool check before use in chat. Select 用于当前对话, verify the destination and select 同意，继续 if prompted. This sends no conversation content and leaves other chats and the global executor unchanged.
3. **Approve changes.** With a model service, you approve every patch and every command. Codex edits the task worktree directly inside its sandbox and asks only when it needs network access or wants to write elsewhere. A 新建任务 run has no such prompts, so network access and extra writable folders stay off.
4. **Review and accept.** Request a review under 变更 (Changes) in the right panel, then record your evidence for each criterion under 验收 (Acceptance).

![Use a checked model in the current conversation](docs/assets/desk-use-here.png)

If a plan needs a developer, select [补充开发岗](docs/assets/desk-fill-role.png). From a project conversation the editor can reuse its project and model reference. Roles start read-only. Verify the directory and explicitly enable isolated worktree edits when needed. Save, then select 返回计划 and review the assignments and permissions before dispatch. Canvas shares the same service list and shows image and video fields first.

**Review costs and rate limits**

Consecutive HTTP 429 errors show a count. Expand the notice for times, redacted details and exit status. Retries are manual. [Usage and costs](docs/assets/desk-usage.png) covers local tasks, consultations, preparation and independent reviews. Expand 最近运行 for individual entries. Unknown amounts may still be billed. The total excludes planning assistance, remote checks, canvas generation and the official credits ledger. If a planning request has an unknown result, open its verification section from Home, Inbox or Usage and check the provider’s records first.

**Resume after an interruption**

- A model check interrupted by shutdown may already have been billed. Check the provider’s usage history, then [open model settings](docs/assets/desk-recovery-check.png) to confirm another check if needed. Restarting never resumes a check automatically.
- If a process exited with an unknown result, inspect the worktree and usage first. Review the destination and possible charge before retrying. Cancel sends nothing.
- Retrying the original turn keeps returned steering text separate. Edit and send it yourself, save it in 下一轮, or select 已处理，不发送 to release the return marker. Ordinary drafts live in the current window.

![The retry dialog shows the recipient and keeps the returned text separate](docs/assets/desk-recovery-retry.png)

**Steer now or save for later**

- Use 插话 to send a correction to the running executor. Once handed to the executor, it cannot be withdrawn from the draft queue.
- Use 下一轮 to save plain text locally for later. Each project or agent chat holds up to 10 drafts of 4,000 characters each. [The sidebar shows the count even when you switch chats](docs/assets/desk-next-turn-narrow.png).
- Expand 下一轮待发 to edit, reorder or withdraw drafts. When the current run ends, select 预览第一条 and check the text, model, permissions and billing source. Confirm to send only the first item. Canceling, changing models and restarting never send drafts automatically. Collapse the list to hide it or use 停止 to stop a run.
- If the executor returns unused input, edit it and save it for the next turn. Select 已处理，不发送 to acknowledge it without sending anything. The composer keeps the text.

![Two pending messages in a conversation](docs/assets/desk-next-turn.png)

**Ask several agents in a project chat**

1. Type `@` or `＠`, or click the @ button. Choose with ↑ ↓ and add with Return or Tab. Repeat for up to six recipients. Select a name to replace it, × to remove it, or press Backspace with an empty draft to remove the last recipient.
2. Enter a shared question of up to 2,000 characters. Choose 预览咨询 to [inspect each destination, model, billing source and message](docs/assets/desk-consult-preview.png). Canceling keeps the draft and recipients. Confirmation sends one request per agent. Your provider balance or Corvix credits may be charged.
3. [Read replies and usage in the original chat](docs/assets/desk-consult-replies.png). Preview and confirm a retry for a failed recipient individually. After correcting a profile or re-enabling the agent, review the updated instructions and destination before resending the original question. If delivery is uncertain, check the provider bill or credit history first. Restarting never resends or restores a previous approval.

![Adding another recipient to a consultation](docs/assets/desk-consult-picker.png)

Consultations use enabled text API agents assigned to this project or a private space. Each agent receives only the question and its own role instructions. Chat history, project files, Skills and replies from peers stay out of the request. For CLI execution, edits or formal review, use 协作计划 (Collaboration plan).

**If a preview expires.** Changing the executor, review service or model invalidates the old approval, even if you switch back. Running a new capability check for the built-in agent also requires a new preview. Reviews configured through environment variables also need a fresh preview after a restart. Select 重新预览 (Preview again) to reuse the selected files or findings. Check the new recipient and content before approving. If you removed the recipient, cancel and configure a replacement in Models and tools.

Earlier interface example — [When the reviewer changes, the expired preview explains why and offers Cancel and Preview again.](docs/assets/corvix-alpha-preview.png)

**Changing API services.** Check the service, host and model before you agree. You can cancel and return to the previous service if its authorization is still valid. Confirming the switch sends no chat message. When you send the next message, the new service receives the conversation and summaries of past actions. Corvix excludes the other API service’s raw command output, private reasoning, skill text and attachments. Your draft text stays in the composer. Select any skills you need again. Models under the same service authorization can still share enabled skills.

Earlier interface example — [An API service change with the destination, sharing rules and a button to return to the previous service.](docs/assets/corvix-alpha-receiver.png)

**Switching models in a long conversation.** When you switch to an API model, text handed over from other models shares a [72,000 UTF-16 code unit limit](https://github.com/iquhe/corvix/issues/54). This includes headings, separators and omission notices. Corvix keeps recent turns first and fits older user messages into the remaining space. It drops whole units to avoid cutting through skills or tool summaries. Your current request survives retries across models. The limit excludes that request and the receiving model’s own history and summary. It measures only the handoff text. Codex CLI uses a separate rule for background context.

[Handoff test #32](https://github.com/iquhe/corvix/issues/32) used three local mock models in the order A → B → C → A. Three turns with B exceeded 75,000 UTF-16 code units. C received 62,361 units of handoff text. After a file read and a failed request, a manual retry with A carried 62,400 units. The latest decision, request and skill text stayed intact. A could see which file C read without receiving its contents or C’s private reasoning. Run `node --test --test-name-pattern="共享交接预算按 UTF-16" test/chat-models.test.mjs` to see the measurements for each request.

Earlier interface example — [After a model switch, the next model uses the agreed column names and order in a sample CSV.](docs/assets/corvix-alpha-handoff.png)

![Permissions and executor controls in a project conversation.](docs/assets/desk-chat.png)

### Shared model settings

Under 模型服务 (Model services), enter the base URL without an endpoint, query string or credentials. Use HTTPS for remote services. HTTP is also supported on loopback addresses. Keys stay in macOS Keychain or Windows Credential Manager. Leave the key field empty to retain the key for the original service. If you change the host, enter the key again. Whitespace in the key blocks saving and chat model discovery.

- **Chat models.** Confirm the destination for a single `GET /models` request. This sends no project or conversation content. Corvix reuses a saved key only for the matching base URL. An exact model ID appears first in search results. Each page shows up to 100 matches. Selections persist across pages and searches. You can also enter up to 20 IDs, one per line. The first is the default.
- **Canvas models.** Set one optional default each for images and videos. Enter model IDs or load the public `/images/models` and `/videos/models` catalogs without a key. Generation requires compatible catalogs and the corresponding `/images` or `/videos` endpoints. Saving a service does not start generation.
- **[Terminal agents](docs/assets/desk-terminal-agents.png)** — Open 模型与工具 → 终端智能体. Refresh the list and expand a tool. Leave the path blank for auto-discovery or browse for a trusted executable. Windows accepts local native `.exe` files. Saving checks the version and login state without sending a model request.
- **After a Codex upgrade**, expand Codex and verify the path and version. If the status is 登录未知 (login unknown), run `codex login` using that same installation and click 刷新 (Refresh). Reopen the original conversation and check its last reply before retrying. [Sign-in example](docs/assets/desk-cli-login.png) · [Compatibility and recovery](docs/product/codex-compatibility.en.md)
- **Shared choices** — For Codex and Claude Code, register up to 20 model IDs per tool or use the tool default. Agents and project chats support Codex and API models. Claude Code supports individual tasks and reviews. Verify your login to use it in project chats. Changing to a new Codex path requires confirmation before sending.
- **Antigravity project chat** — Install [Antigravity CLI](https://antigravity.google/docs/getting-started/?tab=cli) and sign in locally with `agy login`. In 终端智能体, expand Antigravity and select 连接并读取模型. Choose a model in the project chat picker, check the executable and recipient, and confirm. Connecting and granting access do not submit a prompt. On Windows select a native `agy.exe`.
- **Disable and restore** — Disabling an entry hides it from new selections and keeps its path, models and existing assignments. Active work shows its owner and blocks changes. Wait for completion or resolve uncertain work first. Re-enabling restores the assignment. Stale task previews still require a new confirmation.

If your previous settings used two paths for the same tool, both are preserved. Avoid opening agent conversations or saving the new `cliCatalog` settings with older builds.

![Terminal agents, supported uses and shared model choices shown with offline test fixtures.](docs/assets/desk-terminal-agents.png)

[Model services screenshot](docs/assets/desk-models.png) · [Desktop checks](docs/product/acceptance.en.md#a24)

[View the service, CLI and role settings overview](docs/assets/corvix-alpha-models.png)

### Open a CLI from project chat

![Choose how new project chats open. Shown with a local test program.](docs/assets/desk-pty-settings.png)

1. Configure a trusted local executable once in 模型与工具 → 终端智能体. Set the opening preference for Codex or a chat-enabled Claude Code entry. Choosing CLI shows a confirmation for new Git project chats. Changing the preference leaves existing conversations alone.
2. In a regular Git project chat, select Codex, Claude Code or a connected Antigravity entry. Click **CLI** at the top, check the executable, model and working directory, then choose 启动 CLI. The terminal reuses your selection. DeepSeek Harness Desktop currently supports ACP text chat only.
3. Type directly into the terminal. Multiline pastes require confirmation. Use the tool's own quit action, or select 返回聊天 and confirm. Restarting Corvix never relaunches a terminal automatically.

![Chinese input in an embedded terminal running an offline test program.](docs/assets/desk-pty-session.png)

The program runs in this chat's Git worktree with its own account, permissions and local configuration. It can access files, connect to services and incur charges. Each launch needs fresh consent. Chat messages, Skills and previous approvals stay out of the terminal. Corvix keeps no transcript and never treats output as task completion. The tool may retain its own records. Stopping the process cannot retract a submitted request. On macOS a service that detaches into its own session may keep running.

[Desktop checks and limitations](docs/product/acceptance.en.md#interactive-terminal)

### Follow up with DeepSeek Harness or Claude Code

Set up each tool once in **模型与工具 → 终端智能体**. In a project chat, select the tool and model below the input, check the recipient and click 同意，继续. Send the first message when ready.

- **DeepSeek Harness** — Choose 连接并读取模型 and select a provider and model from your local Harness configuration. Corvix recognizes standalone `dsh`, native Windows `dsh.exe` and supported desktop bundles. On Windows, select `DeepSeek Harness.exe` for the desktop app. A catalog can appear even without an active account. Check provider pricing before sending.
- **Claude Code** — Use version 2.1.268 or later. Sign in with `claude auth login` and choose 验证登录并启用对话. Use the tool default or save preferred model IDs. Corvix checks the account before each send. Verify again after changing the account or executable. Account usage rules apply.
- **Multi-role work** — Use 任务中心 (Task center) for development, testing and architecture reviews. Corvix does not manage Claude Agent Teams. Its embedded Claude CLI requests that this experiment stay off for the session, leaving your saved settings unchanged. See the [evaluation and verification notes](docs/product/acceptance.en.md#claude-agent-teams) and [settings screenshot](docs/assets/desk-claude-boundary.png).

![Two follow-up messages in DeepSeek Harness after switching from Claude Code. Replies use an offline fixture.](docs/assets/desk-terminal-chat.png)

Each turn starts in a fresh empty directory. Across restarts, Corvix includes up to six completed text exchanges from this chat for the same connection and model, capped at 24,000 characters of history. Local CLI settings still apply. Corvix excludes project files and Skills and denies tool access. If a request ends without a clear result, check usage before choosing whether to retry.

[Shared settings](docs/assets/desk-terminal-multi.png) · [Desktop checks and limitations](docs/product/acceptance.en.md#terminal-chat)

### Antigravity chat scope

![Connect and read the model list using offline fixtures.](docs/assets/desk-acp-settings.png)

- [ACP](https://antigravity.google/docs/ide/extensions/acp/) supports plain text in regular project chats. Task execution, reviews, reusable agents and team mode remain separate. Each turn starts in a fresh empty directory. Corvix sends the current text and up to six completed text exchanges for this connection and model. It excludes repository paths, project files, other models’ history and Skills.
- Corvix provides no filesystem or terminal capabilities and rejects ACP tool permission requests. Use only trusted binaries. The CLI’s own login, pre-authorized actions and storage rules still apply. Keep sensitive material out of the prompt.
- Check the recipient when switching models, changing binaries or reconnecting. Stop requests cancellation. If the final receipt is missing, check your usage before retrying. Corvix never resends automatically. Your Google account determines usage and billing. Unreported figures remain unknown.
- [Mac text check](docs/assets/desk-acp-chat.png) · [Desktop validation](docs/product/acceptance.en.md#acp)

### Agent center

Open 成员 (Members) to create a role with instructions, a model from the shared list and up to three enabled skills. The first message includes the skill instructions. Check and rebind a skill if its contents change. Agents are stored locally in the SQLite `agents` table. Copies start without chat history or grants. Editing a role makes previous chats read-only. Disabling a role blocks new messages until you enable it again.

Each chat starts read-only and requires recipient consent. Use a private space, a read-only folder or an isolated worktree for a Git repository with commits. API roles may disallow command requests. Each permitted patch or command still needs approval. Codex uses its own local configuration and sandbox, which does not restrict reads to the selected directory.

![Member settings and recent role activity.](docs/assets/desk-agents.png)

**Follow a role.** Expand a status in chat or open 成员 (Members) to check active work, approvals, process exits and unresolved requests. Select the task name to return to its conversation. Collapsing the details leaves work running. Text consultation holds no worktree. Request context shows the reported input for a single request only. Totals and estimates are labeled separately. [Verification notes](docs/product/acceptance.en.md#a20-roles)

![A role’s activity, source conversation and usage](docs/assets/desk-member-progress.png)

### Task center

A collaboration chat opens with the goal, acceptance criteria, round, version and attached Skills. Unsent dispatches are marked separately. Select 查看派发原文 to inspect the original instructions and version fingerprint. Verdicts come from the recorded run. A separate question cannot replace a formal review. Select 查看任务 to return to the task.

![Collaboration brief with numbered checks and the architect’s verdict](docs/assets/desk-team-chat.png)

[See the 720 × 520 window](docs/assets/desk-team-chat-narrow.png)

**Start in a project chat.** Write a goal and select 协作计划. Only the draft text carries over. The original stays in the chat. You can also use 一句话新建 in the task center. Local suggestions show the project, step dependencies, roles and permissions. Change the assignments, checks or rework limit before creating a task.

![A sample export plan with role permissions and two editable checks](docs/assets/desk-plan-draft.png)

**Optional planning help.** Pick an enabled text API agent and choose 只讨论 for clarification or 建议验收条件 for suggested checks. [Inspect the destination, model, billing source and text](docs/assets/desk-advice-preview.png) before selecting 确认发送一次. One request can use your provider balance or Corvix credits. Add suggested checks explicitly.

After closing the plan dialog, reopen it from the same place in the current window to check the latest reply and cost. Editing the goal leaves the old reply available for reference only. If the outcome is unknown, check your provider bill or credit history before selecting 已核实上次请求，不重发. Restarting the app will never resend the request automatically.

**Dispatch separately.** 创建并预览 saves the task locally and opens a preview of the first batch. Cancel to keep the task without sending work. Each batch needs its own approval.

**Answer a collaboration question**

Choose 待答复 in the inbox to see who asked, the round, the version and the question first. Select the role to check its conversation and return to continue typing. Expand the task background and acceptance criteria as needed. Opening a task normally preserves its usual layout. Preview sends nothing. Check the recipients, material and potential cost before confirming. Approvals and uncertain actions from ordinary chats remain in those chats.

[Standard answer in a small window](docs/assets/desk-reply-small.png) · [Workflow answer in a small window](docs/assets/desk-node-reply-small.png)

**Keep writing after checking context**

When answering a question in a standard task or [a workflow batch](docs/assets/desk-node-reply.png), you can inspect an agent’s conversation, return to your original project chat or switch tasks. Return to the same question to resume editing. Each step, round, version and recipient has its own draft. If only one reviewer needs another check, inspect the earlier joint answer and copy the relevant text yourself. Canceling the preview keeps your text and sends nothing. Drafts stay in this window only. Keep a separate copy before quitting if needed.

![A pending answer after returning from the original conversation](docs/assets/desk-reply.png)

**Return from the inbox.** Open an item by role, round and version. Reading leaves the item pending. Select [返回原对话](docs/assets/desk-inbox-focus.png) to resume at your reading position with your draft intact in the same window. [A20 first-stage verification](docs/product/acceptance.en.md#a20-plan-inbox)

**Review a delivery and request changes**

Open 核对交付 in a collaboration chat or the task center. Check the current round, version, formal results and original dispatch text. Pick a file and use 加入意见 beside a changed section, a criterion or a review result. Continue editing in the task center in the same window.

Choose 预览批量返工 to inspect the combined text. A standard collaboration sends the confirmed request to the developer. A workflow starts a new round and requires separate dispatch approval. Locate comments again if the version changes. Review the new delivery before accepting it. Acceptance never commits, merges or pushes Git code. [A20 acceptance record](docs/product/acceptance.en.md#a20-close)

![Collect review feedback and file comments for the next revision](docs/assets/desk-delivery-feedback.png)

**Find what needs you.** 待我处理 groups requests for permission, uncertain results, questions, rework, human decisions and dispatches. Search narrows the list. The sidebar shows the total across tasks. New files stay unselected until you explicitly choose them. [Workflow instructions and the acceptance trial](docs/product/workflow-templates.md).

![Review the same version with your team before accepting a delivery.](docs/assets/desk-teams.png)

**Resume a plan after adding agents**

If an assignment is missing in 使用此流程, open 智能体中心 and select [返回计划](docs/assets/desk-plan-return.png). The unsaved workflow nodes and [task form](docs/assets/desk-template.png) stay in this window. You can also use 返回编辑 to revise the flow. Check any changed steps and assignments. Excluding uncommitted edits and dispatching a batch still need explicit approval.

**Run a template.** Open 任务中心 → 流程模板 (Task center → Workflow templates), choose a template and click 使用此流程. Describe the goal and check the suggested agents. They reuse their configured models or CLI. Creating the task freezes the plan locally. Preview each batch before approving any model requests.

Ready read-only roles can run together. A standalone development step has exclusive access to the delivery worktree and can write only with the agent’s existing permissions. Select a node to see its results, elapsed time, tokens and reported cost. A human must confirm each approval point. Rework starts a fresh round. Restarting the app never resends work automatically. [Execution and recovery](docs/product/workflow-templates.md#从模板运行任务).

![Revisit task versions and open the original task from the library.](docs/assets/desk-library.png)

**Plan a workflow offline.** Open 任务中心 → 流程模板 (Workflow templates) and choose a development or bug-fix example. Edit steps, assign simulated roles and connect prerequisites. The preview identifies parallel work and mandatory human decisions. Cycles, missing roles and unchecked exits must be fixed before saving. Use 保存副本 to keep a local copy. The editor never runs a task, sends a model request or records a real approval. [Examples and design notes](docs/product/workflow-templates.md).

![The offline template editor with parallel review and a manual checkpoint.](docs/assets/desk-workflow.png)

**Find a task.** Search by title or the names of assigned roles. Separate terms with spaces to require every term to match the same task. For example, `导出 架构` finds an export task with an architect assigned. Matching ignores case. You can filter the results by status, and each tab shows the matching count.

Clear the search box to keep the current status filter. If nothing matches, choose 查看全部 (Show all) to reset both filters. Searches stay local and are not saved. Goals, conversations, worktree paths and model replies are excluded.

For an order export, the developer writes a CSV exporter, the tester checks Chinese text, quotes and line breaks, and the architect checks compatibility with the existing interface. You can then request an optional UTF-8 BOM for Excel and have both reviewers check the same new version.

1. Configure roles in 成员 (Members). Editing code requires write access to a Git repository with a commit. Reviewers can use the same project or an independent space.
2. Open 任务中心 → 新建协作. Enter the goal, constraints and one acceptance criterion per line. Confirm the suggested roles or select your own. Creating a plan stays local.
3. Check the recipients, permissions and material before approving each round. One turn can make multiple model requests and the cost may be unknown.

**Prepare checks while development runs.** Select 测试用例 (test cases), 架构风险 (architecture risks), or both before previewing a development dispatch. Both options start off. Once you approve the recipients and the exact content, each selected API role gets one text request that may incur charges. These requests contain the task requirements and current note, with no tools, project files or conversation history. The suggestions appear under 提前准备 and have not been tested. Dispatching development again marks the old list as expired. An interrupted request stays unknown and is never retried automatically. After checking the outcome and charges with the provider, use 核实并归档 to clear that request’s hold on the worktree cleanup preview. [See the example and offline tests](docs/product/parallel-preparation.md).

Earlier interface example — [Task center shows an example order export in progress. The two panels list proposed test cases and architecture risks awaiting verification.](docs/assets/corvix-alpha-preparation.png)

After delivery, select any new files to include with the diff and approve the parallel checks. Reviewers assigned to the same project can read the worktree, including files omitted from the message. Roles with an independent space receive no project mount. Reviewers reply separately. Check the evidence behind their reports before accepting. Use @ to ask a private question or forward a selected reply.

| Task center status | What to do |
| --- | --- |
| 等待进程组退出 · Waiting for the process group to exit | The exit receipt is saved and the worktree stays locked. Corvix checks the version when the group exits. No new dispatch is needed. |
| 执行结果待核实 · Verification needed | Open the role, confirm the processes have exited and select 核实进程与磁盘 (Check processes and disk). Restarting does not resend work. An interrupted CLI turn, a missing receipt or a changed version prevents acceptance of an earlier verdict. |
| 交付待复验 · Ready for review | Check the version and diff before approving parallel reviews. You can allow zero to three rework rounds. Each new delivery needs fresh checks. |
| 已到返工上限 · Rework limit reached | Review the request. Select 追加一轮返工 (Add a rework round) if it is valid, or 不采纳返工意见 (Do not adopt) and give a reason, then accept the delivery yourself. Neither step dispatches work. |
| 复验通过 · 待验收 · Ready for acceptance | Inspect the output and test evidence before recording your decision. Acceptance stays local and does not commit, merge or push code. Committing the same content yourself later keeps the task completed. |

If a file tracked at the task baseline disappears from the index or commit but a copy remains on disk, check the new version before accepting. A teammate checking out that commit will be missing the file. [Acceptance checks](docs/product/acceptance.en.md#pr253) · [Rework options](docs/assets/desk-rework-limit.png)

Retrying a developer run that did not deliver requires fresh approval and stays in the same round. Parallel checks share one approval and can succeed or fail independently. Keep older builds without the task center away from the new data directory.

**When one reviewer has no verdict**, open 待我处理 (Needs my attention) in a task created with 新建协作. If testing timed out and the architecture review passed, the task shows 待核实 (Verify first). Check the test conversation and the provider’s bill, or the credit ledger for a hosted model. Select 预览复验重试 (Preview retry) to verify that only the tester will run again this round. Reopening the task or cancelling the preview sends nothing. Confirming another run may incur another charge.

**When one reviewer asks a question and another is interrupted**, verify the interrupted process and workspace first. In the task details choose 答复 (Reply) or 重试 (Retry). The drafts are separate. Check the recipients and potential charges before approving each group. Approving one group never dispatches the other group or a reviewer who already passed. [Team task](docs/assets/desk-review-scope-standard.png) · [Workflow](docs/assets/desk-review-scope-flow.png) · [Acceptance checks](docs/product/acceptance.en.md#a25-scope)

If all remaining reviewers asked questions, the task shows 待答复 (Reply needed). Enter your answer and preview it. All recipients in that reply group receive the same text. A separate @ consultation cannot replace a formal review.

![The architecture review passed. The task center identifies the tester as the only retry recipient and asks the user to check the previous charge.](docs/assets/desk-review-retry.png)

Earlier interface example — [The task center shows two matches for the export and architecture search terms, with acceptance criteria and read-only review progress for the selected CSV export.](docs/assets/corvix-alpha-task-center.png)

### Parallel work in one repository

Open **任务中心 → 同仓并行** to compare Git tasks managed by the current Corvix profile. Filter by repository or task. Plain folders and read-only review subtasks are excluded. This view does not scan other contributors’ clones, remote branches or unmanaged worktrees.

- **Overlaps and conflicts** shows both tasks, their baselines and relative paths. It distinguishes existing unmerged index entries from simulated text conflicts and simple overlap. Select a task to inspect its changes. Changes split between the index and working tree, different baselines, binary files and inconclusive checks need manual review.
- **Task changes** lists committed, staged, unstaged and untracked paths. Refresh after external edits.
- **Cleanup preview** lists blockers such as local changes, commits missing from the source HEAD, open tasks, pending approvals and locks. Even a worktree ready for manual review stays intact. The preview never removes directories or branches or changes the index.

Earlier interface example — [Two tasks share three paths. Two text comparisons report conflicts and one pair has identical contents.](docs/assets/corvix-alpha-parallel.png)

See the [comparison rules and local reproduction steps](docs/product/parallel-worktrees.md). A text comparison cannot guarantee that the entire branch will merge cleanly.

### Two-way handoff center

Open **交接中心** in a project conversation or on the parent task in Task center. Select goals, completed steps, open questions or file paths. Pick an enabled agent with a verified API model. File entries include only relative paths and change status. You can also send a note on its own.

1. Preview the destination, model and material. Expand the request to inspect the role prompt. Cancel to send nothing. Approval sends one independent text request, subject to the provider’s charges.
2. The receiving agent can only read the selected text. It gets no previous conversation, working directory, file contents, skills, CLI session or command access. Check free text for sensitive information before sending.
3. Pick individual lines from the reply, preview and confirm the return. Corvix saves it in the source task’s local handoff records. This step sends no second request, changes no code and leaves acceptance to the owner.
4. A changed source version makes old results historical. Restarting discards pending approvals. If delivery is uncertain, check the provider’s records and charges before archiving. Archiving never resends the request. Closed team tasks only allow viewing records. The panel loads ten records at a time. Local history is retained until you remove the associated data.

**When switching projects**, check the conversation title and handoff preview. Unsent text and selected skills stay with each conversation in the current window. To keep text across restarts, put it in 下一轮 (Next turn) and confirm before sending. The queue never sends automatically. Project skills have separate permissions for attachments. Selecting a file for handoff shares only its relative path and change status. [Example](docs/assets/desk-project-isolation.png) · [Isolation checks](docs/product/acceptance.en.md#a26-isolation)

Earlier interface example — [The handoff center lets you select goals, steps and relative paths on the left, then choose a receiving agent and add a note on the right.](docs/assets/corvix-alpha-handoff-center.png)

### Using skills

A skill is a folder whose `SKILL.md` says when to use it and what to do. The format follows the open [Agent Skills specification](https://agentskills.io/specification), so Codex and other tools can read it too.

- **Use.** Type `/` in the message box and pick up to three. They are sent with that message.
- **Reselecting skills.** After a failed send, reselecting some skills from that message keeps your original words and includes only those skills. A direct retry keeps the original selection if it is still valid.
- **Install.** On the Skills page, select 导入 (Import) for a folder or ZIP file, or 从 GitHub 安装 (Install from GitHub) and enter `owner/repository`. You can read every file first, and what you read is what gets installed.
- **Update.** Skills installed from GitHub can be checked for updates. You see the diff before replacing anything, and the old copy is kept.
- **Share.** Export a ZIP file. Export is blocked if the skill contains a saved key or a credential file, and you are warned about personal paths.
- **Content changes.** A personal Skill is disabled when its files change. Read the current files and enable it again to approve the new content. Project Skills use the same content-bound enablement rule.

![The dedicated Skills page for finding, importing and enabling skills.](docs/assets/desk-skills.png)

## What it touches

| | Rule |
| --- | --- |
| Your repository | Registers one worktree and one local branch starting with `corvix/`. Files in your working directory and your other branches are left alone |
| Commits | In a step-by-step conversation, each accepted step is committed to that `corvix/` branch. Nothing else is committed. Corvix never merges or pushes |
| Outbound data | A review shows the full request first, and cancelling sends nothing. A conversation names the recipient first. Changing the service, address, key or executor asks again. Switching models hands over a tidied version of the earlier conversation, without command output and with recognized local paths removed |
| Skills | `~/.agents/skills` changes only when you create, edit, install, update or remove a skill. Other tools share this folder. Removed skills move to the task data folder and are not deleted. Test profiles can pass `--cx-user-home=/absolute/path` to isolate the Codex user Skill directory without changing the normal app HOME |
| GitHub | `api.github.com` and `codeload.github.com` are contacted only when you install a skill or check for updates. No account information is sent |
| API keys | Stored only in macOS Keychain or Windows Credential Manager. Saved keys are masked before anything reaches the task database, logs or interface |
| Optional account | The session uses the system credential store. Official models use credits per request. Signing in does not upload projects or boards |
| Canvas | Boards and media stay on your computer. Generation sends the card's prompt, parameters and connected reference images to the selected service. A batch may incur multiple charges |
| Local data | Source builds use `installs/CorvixData/development/` inside the checkout. Installed builds use the user Library or the original `CorvixData/local/` when linked. Each store is separate |

Limits to be aware of:

- Commands you approve do not run in a file system sandbox. They can do whatever you could do in a terminal.
- A skill is a set of instructions written by someone else, and the model follows it once you use it. Install only what you trust. A skill never loosens any permission, and its scripts do not run on their own. Skills that come with a project start disabled. You read them before enabling, and any change disables them again.
- Disabling a skill affects Corvix only. It is no longer sent to new models, but a model that has already used it in a conversation still remembers it. Codex also reads `~/.agents/skills` and the project’s `.agents/skills` by itself.
- The Codex sandbox restricts writing and network access, not reading, so Codex may read files outside the project. It also keeps its own copy of the session in `~/.codex`.

## Known limitations

- Tested on an Apple silicon Mac and a GitHub-hosted Windows x64 runner. Installation and upgrade on a Windows 11 PC and a second Mac still need verification.
- API chat and review use Chat Completions-compatible services. The canvas uses the media endpoints described above.
- API reviews and remote model checks in Settings read `https_proxy`/`HTTPS_PROXY` and `no_proxy`/`NO_PROXY` from the app launch environment. Lowercase takes precedence. An empty `https_proxy` disables the proxy. Loopback and matching exceptions connect directly. Corvix does not read macOS network settings for this feature. Project chat, canvas, media and local CLIs keep their existing network behavior.
- On macOS, we verified real DeepSeek Harness catalog discovery and the signed-out Claude Code prompt. Multi-turn messages used offline fixtures for both tools. Live model replies and billing remain unverified.
- Codex conversations rely on an interface that Codex marks as experimental. It was verified with codex-cli 0.179.0 and may need changes after an upgrade.
- The T08 / #35 validation used the real Codex CLI `0.180.0-alpha.5.1` and the public GitHub Skill `obra/superpowers/systematic-debugging` locked to commit `522986d`. The GitHub preview, `SKILL.md` display, install, update check, removal, content-change auto-disable and failure recovery were checked in a Computer Use macOS window. The Codex round read a Skill attachment through the isolated Skill copy. `read_skill_file` is an internal tool for the built-in API agent, while Codex CLI reads the read-only Skill copy directly. Only public repositories are supported.
- [List prices and coverage](docs/usage-pricing.md) were checked on 2026-12-26. USD estimates may lag provider prices. Check OpenRouter charges against its statement and Corvix credits separately in the account ledger.

## Verification

For source builds, include the commit from `git rev-parse --short HEAD` in bug reports and mention any local changes. For a packaged build, include the original filename and digest.

```sh
npm run typecheck
npm run build
npm test
```

Pull requests to `alpha/integration` run all three automatically on macOS with Node.js 22.14.0 and 24. The window tests in `test/*.electron.cjs` need a desktop, so run them locally.

### Website migration and review retries

The desktop portions of [website migration #39](https://github.com/iquhe/corvix/issues/39) and [hosted model accounting #42](https://github.com/iquhe/corvix/issues/42) passed offline integration checks. Sign in again at [corvix.cc](https://corvix.cc). Live registration, device pairing and actual charges or refunds still require verification. [Scope and reproduction steps](docs/product/acceptance.en.md#web-39-42)

### UI-01 · Light workbench integration

On 2026-12-28 the [UI-01](https://github.com/iquhe/corvix/issues/211) integration build passed type checking, the production build and all 1,016 Node.js tests on an Apple silicon Mac, with no skips. The 11 upgrade scenarios, 29 Electron suites and 10 additional desktop checks also passed. [Scope and reproduction steps](docs/product/acceptance.en.md#ui-01).

### Integration checks for PRs #147–#210

On 2026-12-27, the combined source at `e8c5dc1` passed type checking and the production build on an Apple silicon Mac. All 1,011 Node.js 22.14.0 tests passed with no skips. The 11 upgrade scenarios and 28 Electron window suites passed separately. See the [acceptance record and commands](docs/product/acceptance.en.md#pr-147-210).

### Earlier source verification

On 2026-12-27, commit `a108041` passed type checking and the production build on an Apple silicon Mac with Node.js 22.24.0. Running `node --test --test-concurrency=3 test/*.test.mjs` covered the same files as `npm test`. All 937 tests passed.

- To repeat the 89 upgrade, restart and isolation tests included in that total, run `node --test --test-concurrency=2 test/recovery-rc5.test.mjs test/reboot.test.mjs test/runtime-isolation.test.mjs`. See the [recovery checklist in Chinese](docs/product/recovery-rc5.md).
- After building, run `node_modules/.bin/electron test/canvas-receipt.electron.cjs` separately. All four simulated canvas receipt scenarios passed and are counted separately.
- [`node scripts/snapshot-benchmark.mjs`](scripts/snapshot-benchmark.mjs) added as many new files as tracked files in temporary repositories with 100, 1,000 and 10,000 tracked files. In the largest case, the saved diff contained 2,097,152 of 3,887,228 bytes. Changing only the last byte beyond the saved excerpt still changed the snapshot hash.

These checks used synthetic data. Large real-world repositories and installation and upgrades on a second Mac still need verification.

### Earlier checks

On 2026-12-26, the merged `alpha/integration` baseline passed type checking and the production build on macOS. Its full suite ran 911 tests and all 911 passed. PR #140 adds focused regression coverage, with review-proxy 6/6, proxy-lab 4/4, proxy 35/35, review-chain 19/19, runtime-isolation 76/76 and chat-steps-guard 7/7 passing. That round did not repeat the full suite after adding the focused tests. The 10 approved collaborator PRs in this batch (#128, #129, #130, #131, #132, #135, #136, #137, #138 and #139) and privacy cleanup PR #134 were independently reviewed, merged and included in the baseline.

PR #134 resolved its CHANGELOG conflict at fixed commit `0d39f7a`. The focused privacy suites `test/late-key-masking.test.mjs`, `test/canvas-ipc.test.mjs` and `test/chat-purge.test.mjs` passed 44/44. A temporary merge with `alpha/integration` passed the related 54/54 regression set. That round did not cover the post-merge full suite, Electron windows, the system Keychain or a live model service.

Issue #35 has completed local validation for the current Skills implementation. `npm run typecheck`, `npm run build` and the Skills-focused suites passed. The main-process isolation and Skills suites ran with `node --test --test-concurrency=2 test/runtime-isolation.test.mjs test/skills.test.mjs test/skills-codex.test.mjs test/skills-chat.test.mjs`, with 142 tests passing. The real Codex round used read-only permissions and left its worktree clean. That round did not repeat the full repository suite. Showing the diff for a real upstream change still needs verification.

The review proxy path in [#45](https://github.com/iquhe/corvix/issues/45) is covered by dedicated offline tests for proxy routing, authentication, timeout handling, IPv6 literals and the desktop scheduler environment boundary.

In [the real multi-agent trial #30](https://github.com/iquhe/corvix/issues/30), candidate `3616af5` completed six role runs using a signed-in Codex CLI and synthetic orders. A tester and an architect reviewed the CSV exporter in parallel, then checked the updated version after the developer added the BOM option. Neither restart resent work. The integrated desktop build was checked with offline fixtures. [Installation on a second Mac](https://github.com/iquhe/corvix/issues/43) remains open.

- **Automated tests** use local stand-ins for Codex, the model services and GitHub. They never call a real model or touch the keychain.
- **Building Corvix with Corvix.** In [repository trial #33](https://github.com/iquhe/corvix/issues/33), Corvix created an isolated worktree from its clean client repository. Codex CLI implemented task search, reviewed it in read-only sessions and made two rounds of revisions. Earlier reviews became read-only after changes. The maintainer checked each criterion on the final version. Codex and DeepSeek on OpenRouter have also been tested in the same conversation.
- **Remaining checks** include large real-world repositories, extended runs, other platforms, the full path from plan to automatic commit with the real Codex CLI, and real Skill update diffs.

### Try a two-way handoff offline

Download the repository and open [dev/handoff/index.html](dev/handoff/index.html) directly. In the order export example, select progress notes, open questions and file paths. Check exactly what the reviewer will receive, then confirm. On the review side, select what to send back and confirm again.

This [prototype evaluation](docs/product/handoff-evaluation.md) uses fictional data in memory and resets on reload. No model, account or local server is required. This demo runs independently of the desktop handoff center.

![The offline prototype shows a material checklist and a live preview of the text the reviewer will receive.](docs/assets/corvix-handoff-prototype.png)

## Product and architecture

- [Requirements and Alpha status](docs/product/requirements.en.md)
- [Modules and where the code lives](docs/architecture/modules.en.md)
- [Acceptance scenarios and coverage](docs/product/acceptance.en.md)
- [Install and upgrade checklist for a second Mac](docs/product/install-checklist.en.md)

## Contributing

Check the [roadmap](https://github.com/users/iquhe/projects/1/views/2), choose an [available task](https://github.com/users/iquhe/projects/1/views/5) and coordinate in the issue before starting. Branch from `alpha/integration`. Include verification steps, results and remaining gaps in your PR. Use `Closes #number` only for a task the PR completes. Leave the parent issue open when delivering a subtask.

## Feedback

Report issues through [GitHub Issues](https://github.com/iquhe/corvix/issues). Include the version, environment, steps, expected result and actual result. Use fictional or redacted examples. Leave out credentials, private code, personal paths and customer data.
