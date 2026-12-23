[English](README.md) / [简体中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/corvix-logo-origami-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/corvix-logo-origami-light.svg">
  <img alt="Corvix" src="docs/assets/corvix-logo-origami-light.svg" width="72" height="72">
</picture>

# Corvix

**Let a coding agent change the code, have another model review it, and accept each requirement yourself, version by version.**

Corvix is a local-first desktop workbench. It creates a separate worktree next to your Git repository and lets Codex or a model you configure work there. You decide what gets written, run and sent. When the code changes, earlier reviews and checks stay with the old version and never count toward the current one.

> **Status: Alpha, source only.** Verified on macOS (Apple silicon) only. There is no installer, and the interface is in Chinese. The source version is `0.1.4-rc.5`. See the [release notes](CHANGELOG.md) for recent changes.

![Blade theme. Conversations grouped by project on the left, a step-by-step conversation in the middle, and code changes awaiting review on the right.](docs/assets/corvix-alpha-blade.png)

![Ink theme. The model has proposed a patch and is waiting for approval.](docs/assets/corvix-alpha-ink.png)

*The two themes, 锋刃 (Blade) and 水墨 (Ink), shown with demo data.*

## What it does

- **Project conversations.** Open a project and talk it through before changing anything. For larger work, ask for a step-by-step plan, confirm it, then review and accept one step at a time.
- **Single tasks.** For small work with a clear goal, write the acceptance criteria and hand it over.
- **Two kinds of executor.** Use the local Codex CLI, or any model service compatible with OpenAI Chat Completions (base URL, API key and model name). You can switch between them mid-conversation and keep the context.
- **Independent review.** Choose files and send them to another model. You see the full request before it goes out, and you pick which findings to send back for rework.
- **Skills.** Write a routine down once as a skill, then type `/` in a conversation to use it. Skills can be written, imported and exported, or installed and updated from public GitHub repositories.
- **Acceptance by version.** You record the evidence for each criterion. The executor’s own account and the review findings are for reference only.
- **Visible usage.** Each turn shows the model, duration, cache hit rate and cost. Codex usage is converted at OpenAI’s list prices as an equivalent, OpenRouter shows the charge it reports, and anything that cannot be worked out is shown as unknown.

![The Skills page. A list of skills with switches in the middle, and the selected skill’s description, content and source on the right.](docs/assets/corvix-alpha-skills.png)

## Quick start

### Requirements

- macOS on Apple silicon, Node.js 22.14 or later, npm 11 or later, and the system Git
- For Codex: installed and signed in. The copy bundled with the ChatGPT desktop app is found automatically
- For a model service: its base URL, an API key and a model name. The model must support tool calls

### Install and run

The first installation downloads the dependencies and the Electron runtime.

```sh
npm ci --ignore-scripts
npm run runtime
mkdir -p installs
npm start
```

The first launch creates a locally signed `Corvix.app` under `.cache/` and reuses it afterward. The official Electron installation is not modified.

### First use

1. **Choose an executor and a reviewer.** Open 模型与工具 (Models and tools) at the bottom left. Register a service or a CLI once and select it under 执行与复核 (Execution and review). Run 远程检测 (remote check) to confirm tool support before using an API model for execution or chat.
2. **Start a conversation.** Select 项目对话 (project conversation), pick a Git repository, check who will receive the content, then agree. Conversations start in 只读讨论 (read-only). Switch to 允许改代码 (allow changes) when you are ready.
3. **Approve changes.** With a model service, you approve every patch and every command. Codex edits the task worktree directly inside its sandbox and asks only when it needs network access or wants to write elsewhere.
4. **Review and accept.** Request a review under 变更 (Changes) in the right panel, then record your evidence for each criterion under 验收 (Acceptance).

### Shared model settings and agents

Save a service URL and API key once under 模型服务 (Model services). Keys stay in the macOS Keychain. To discover chat models, confirm the destination for a single `GET /models` request. It carries the service key when available and excludes project and chat content. You can also enter up to 20 IDs, one per line. Canvas image and video defaults share the connection. Saving a service does not start generation.

Under 本机 CLI (Local CLI), leave the executable path blank for automatic detection or enter an absolute path. Register up to 20 model IDs per tool or use the tool default. Agents and project chats support Codex and API models. Single tasks and review also support Claude Code. Older settings with two paths for one tool retain both. Avoid opening agent conversations or saving the new `cliCatalog` settings with older builds.

Open 智能体 (Agents) to create a role with instructions, a model from the shared list, and up to three enabled skills. The first message includes their instructions. Agents are stored locally in the SQLite `agents` table. Copies start without chat history or grants. Editing a role leaves previous chats available for reading. Disabling a role blocks new messages.

Each chat starts read-only and requires recipient consent. Use a private space, a read-only folder or an isolated worktree for a Git repository with commits. API roles may disallow command requests. Each permitted patch or command still needs approval. Codex uses its own local configuration and sandbox, which does not restrict reads to the selected directory.

### Using skills

A skill is a folder whose `SKILL.md` says when to use it and what to do. The format follows the open [Agent Skills specification](https://agentskills.io/specification), so Codex and other tools can read it too.

- **Use.** Type `/` in the message box and pick up to three. They are sent with that message.
- **Install.** On the Skills page, select 导入 (Import) for a folder or ZIP file, or 从 GitHub 安装 (Install from GitHub) and enter `owner/repository`. You can read every file first, and what you read is what gets installed.
- **Update.** Skills installed from GitHub can be checked for updates. You see the diff before replacing anything, and the old copy is kept.
- **Share.** Export a ZIP file. Export is blocked if the skill contains a saved key or a credential file, and you are warned about personal paths.

## What it touches

| | Rule |
| --- | --- |
| Your repository | Registers one worktree and one local branch starting with `corvix/`. Files in your working directory and your other branches are left alone |
| Commits | In a step-by-step conversation, each accepted step is committed to that `corvix/` branch. Nothing else is committed. Corvix never merges or pushes |
| Outbound data | A review shows the full request first, and cancelling sends nothing. A conversation names the recipient first. Changing the service, address, key or executor asks again. Switching models hands over a tidied version of the earlier conversation, without command output and with recognized local paths removed |
| Skills | `~/.agents/skills` changes only when you create, edit, install, update or remove a skill. Other tools share this folder. Removed skills move to the task data folder and are not deleted |
| GitHub | `api.github.com` and `codeload.github.com` are contacted only when you install a skill or check for updates. No account information is sent |
| API keys | Stored only in the macOS keychain. Saved keys are masked before anything reaches the task database, logs or interface |
| Task data | Kept on your machine in `installs/CorvixData/development/` |

Limits to be aware of:

- Commands you approve do not run in a file system sandbox. They can do whatever you could do in a terminal.
- A skill is a set of instructions written by someone else, and the model follows it once you use it. Install only what you trust. A skill never loosens any permission, and its scripts do not run on their own. Skills that come with a project start disabled. You read them before enabling, and any change disables them again.
- Disabling a skill affects Corvix only. It is no longer sent to new models, but a model that has already used it in a conversation still remembers it. Codex also reads `~/.agents/skills` and the project’s `.agents/skills` by itself.
- The Codex sandbox restricts writing and network access, not reading, so Codex may read files outside the project. It also keeps its own copy of the session in `~/.codex`.

## Known limitations

- Verified only on macOS 27.3 (Apple silicon). There is no signing, notarization or installer.
- Model services must be compatible with OpenAI Chat Completions. The system proxy is not used.
- Claude Code can be selected in the settings but has not been verified with the real tool.
- Codex conversations rely on an interface that Codex marks as experimental. It was verified with codex-cli 0.179.0 and may need changes after an upgrade.
- Skills have been tested with local stand-ins only, not with the real Codex CLI or GitHub. Only public repositories are supported.
- List prices are part of the source. They were checked on 2026-12-22 and can fall behind the official ones.

## Verification

```sh
npm run typecheck
npm run build
npm test
```

All three commands and all 455 tests passed on 2026-12-22 on macOS 27.3 (arm64) with Node.js 22.14.0, npm 11.8.0, Git 2.54.0 and Electron 45.8.1.

- **Automated tests** use local stand-ins for Codex, the model services and GitHub. They never call a real model or touch the keychain.
- **Real tools** have had small-scale checks only. The real Codex CLI and DeepSeek on OpenRouter each completed small tasks and short conversations, and we switched between them within one conversation.
- **Not covered yet:** large repositories, long runs, other platforms, the full path from plan to automatic commit with the real Codex CLI, and skills in real use.

## Product and architecture

- [Requirements and Alpha status](docs/product/requirements.en.md)
- [Modules and where the code lives](docs/architecture/modules.en.md)
- [Acceptance scenarios and coverage](docs/product/acceptance.en.md)

## Feedback

Report issues through [GitHub Issues](https://github.com/iquhe/corvix/issues). Include the version, environment, steps, expected result and actual result. Use fictional or redacted examples. Leave out credentials, private code, personal paths and customer data.
