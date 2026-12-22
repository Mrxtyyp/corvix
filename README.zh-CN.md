[English](README.md) / [简体中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/corvix-logo-origami-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/corvix-logo-origami-light.svg">
  <img alt="Corvix" src="docs/assets/corvix-logo-origami-light.svg" width="72" height="72">
</picture>

# Corvix 鸦序

**让编码智能体改代码，请另一个模型复核，由你按版本逐条验收。**

Corvix 是本地优先的桌面工作台。它在你的 Git 仓库旁边另建工作树，让 Codex 或你配置的模型在里面工作，写入、运行、外发都由你决定。代码一变，之前的复核和核实自动归到旧版本，不会混进当前结论。

> **状态：Alpha，只能从源码运行。** 目前只在 macOS（Apple 芯片）上验证过，没有安装包，界面为中文。源码版本 `0.1.4-rc.5`，近期改动见[更新记录](CHANGELOG.zh-CN.md)。

![锋刃主题。左栏按项目列出对话，中间是分步对话，右栏是待复核的代码差异。](docs/assets/corvix-alpha-blade.png)

![水墨主题。模型提出补丁，等待用户批准。](docs/assets/corvix-alpha-ink.png)

*两套主题：锋刃和水墨。画面是演示数据。*

## 能做什么

- **项目对话：** 打开一个项目，多轮讨论后再动手。大任务先让模型给分步计划，你确认后一步一步做，每步单独复核和验收。
- **新建任务：** 目标和验收条件已经清楚的小任务，写好条件直接交给执行者。
- **两种执行者：** 本机的 Codex CLI，或任何兼容 OpenAI Chat Completions 的模型服务（填 baseUrl、API Key 和模型名）。对话中可以随时切换，上下文不断。
- **独立复核：** 选好文件，发给另一个模型。发送前能看到完整的请求正文，勾选的问题可以交回去返工。
- **Skills：** 把常用的做法写成技能，在对话里输入 `/` 选用。可以自己写、导入、导出，也能从公开的 GitHub 仓库安装和更新。
- **按版本验收：** 每条验收条件由你填写核实依据。执行者的自述和复核意见只作参考。
- **看得见的用量：** 每轮显示模型、用时、缓存命中率和金额。Codex 按 OpenAI 标准价折算成等值，OpenRouter 显示它报的实际扣费，算不出的写“未知”。

![Skills 页面。中间是技能列表和启用开关，右栏是选中技能的说明、内容和来源。](docs/assets/corvix-alpha-skills.png)

## 快速上手

### 准备

- macOS（Apple 芯片），Node.js 22.14 以上，npm 11 以上，系统自带的 Git
- 用 Codex 时：已安装并登录。ChatGPT 桌面应用自带的 Codex 也会被找到
- 用模型服务时：服务地址、API Key 和模型名，模型需要支持工具调用

### 安装并启动

首次安装要联网下载依赖和 Electron 运行时。

```sh
npm ci --ignore-scripts
npm run runtime
mkdir -p installs
npm start
```

首次启动会在 `.cache/` 里生成一个本机签名的 `Corvix.app`，之后直接复用。官方 Electron 原件不会被改动。

### 第一次使用

1. **选执行者和复核者。** 打开左下角的“设置”。用模型服务时先新增服务，再点“远程检测”，确认它支持工具调用。复核建议选和执行者不同的模型。
2. **开始对话。** 点“项目对话”，选一个 Git 仓库，看清内容会发给谁再同意。默认是“只读讨论”，要改代码时切到“允许改代码”。
3. **批准改动。** 用模型服务时，每个补丁、每条命令都要你批准。用 Codex 时，它在沙箱里直接改任务工作树，要联网或写到外面时才来问你。
4. **复核和验收。** 在右栏的“变更”里选文件申请复核，在“验收”里逐条填写依据。

### 使用 Skills

一个技能是一个文件夹，里面的 `SKILL.md` 写着什么时候用、怎么做，格式遵循开放的 [Agent Skills 规范](https://agentskills.io/specification)，Codex 等工具也能读。

- **选用：** 在输入框里打 `/`，一次最多 3 个，随这条消息发出。
- **安装：** 在 Skills 页面点“导入”选文件夹或 ZIP，或点“从 GitHub 安装”填 `用户名/仓库名`。安装前可以逐个查看文件，装上的就是你看过的那一份。
- **更新：** 从 GitHub 装的可以检查更新，先看差异再换，旧的一份另外留着。
- **分享：** 导出 ZIP。里面有已保存的密钥或凭据类文件就不能导出，有个人路径会先提醒。

## 它会动你的什么

| | 规则 |
| --- | --- |
| 你的仓库 | 只登记一个工作树和一个 `corvix/` 开头的本地分支。你工作区里的文件和其他分支不动 |
| 提交 | 分步对话里，每步验收后自动提交到那个 `corvix/` 分支。其他情况不提交。从不合并，从不推送 |
| 外发 | 复核前显示完整请求正文，取消就不发。对话前说明接收方，换服务、地址、Key 或执行者要重新同意。换模型时会把前面的对话整理后交过去，不含命令输出，并去掉认得出的本机路径 |
| 技能 | 只在你新建、编辑、安装、更新或移走时改动 `~/.agents/skills`，这个文件夹和其他工具共用。移走的放进任务数据目录，不删除 |
| GitHub | 只有你点安装或检查更新时才访问 `api.github.com` 和 `codeload.github.com`，不带账号信息 |
| API Key | 只存 macOS 钥匙串。写进任务库、日志和界面之前会遮蔽已保存的 Key |
| 任务数据 | 都在本机的 `installs/CorvixData/development/` |

需要知道的边界：

- 你批准的命令不在文件系统沙箱里运行，它能做的事和你在终端里运行一样多。
- 技能是别人写的指令，选用后模型会照着做，请只装信得过的。技能不会放宽任何权限，附带的脚本也不会自动运行。项目自带的技能默认停用，看过内容才能启用，内容变了会自动停用。
- 停用技能只影响 Corvix：不再发给新的模型，已经用过它的对话里，原来的模型仍记得。Codex 自己也会读取 `~/.agents/skills` 和项目里的 `.agents/skills`。
- Codex 的沙箱限制写入和联网，不限制读取，它可能读到项目以外的文件。它还会在 `~/.codex` 里另存一份会话。

## 已知限制

- 只在 macOS 27.3（Apple 芯片）上验证过，没有签名、公证和安装包。
- 模型服务只支持 OpenAI Chat Completions 兼容接口，不走系统代理。
- 设置里可以选 Claude Code，但还没有用真实的 Claude Code 验证过。
- Codex 的多轮对话用的是它标为实验性的接口，在 codex-cli 0.179.0 上验证过，升级后可能要调整。
- Skills 只用本机替身测过，还没有用真实的 Codex 和 GitHub 验证。只支持公开仓库。
- 标准价写在源码里，2026-12-22 核对过，可能落后于官方价格。

## 验证

```sh
npm run typecheck
npm run build
npm test
```

2026-12-22 在 macOS 27.3（arm64）、Node.js 22.14.0、npm 11.8.0、Git 2.54.0、Electron 45.8.1 上，三条命令都通过，455 项测试全部通过。

- **自动化测试**用本机替身代替 Codex、模型服务和 GitHub，不调用真实模型，也不碰钥匙串。
- **真实工具**只做过小规模验证：真实 Codex 和 OpenRouter 上的 DeepSeek 各完成过小任务和短对话，并在同一个对话里互相切换过。
- **还没覆盖：** 大型仓库、长时间运行、其他平台，真实 Codex 从计划到自动提交的完整过程，以及 Skills 的真实使用。

## 产品与架构

- [需求与 Alpha 实现情况](docs/product/requirements.md)
- [模块划分与代码位置](docs/architecture/modules.md)
- [验收场景与覆盖情况](docs/product/acceptance.md)

## 反馈

请通过 [GitHub Issues](https://github.com/iquhe/corvix/issues) 反馈，写明版本、环境、复现步骤、预期和实际结果。请使用虚构或脱敏的示例，不要提交密钥、私有代码、个人路径和客户资料。
