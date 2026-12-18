[English](README.md) / [简体中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/corvix-logo-origami-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/corvix-logo-origami-light.svg">
  <img alt="Corvix" src="docs/assets/corvix-logo-origami-light.svg" width="72" height="72">
</picture>

# Corvix 鸦序

**查看 Git 变更、运行检查，逐项核实当前版本是否满足需求。**

Corvix 是面向编码智能体的本地优先工作台。此候选仅提供内置订单样例和模拟执行器，界面为中文。

**源码候选 `v0.1.4-rc.5`（0.1.4 RC5），未发布预编译安装包。** [版本说明](CHANGELOG.zh-CN.md)

![订单样例的 orders.cjs 已有变更，两项验收条件仍待验证。](docs/assets/corvix-rc5-workbench-diff.png)

*本机 RC5 样例的中文界面显示，`orders.cjs` 已有变更，两项验收条件仍待验证。截图来自此前的试装包，不代表本次源码候选的复验结果。*

## 快速上手（RC5）

### 从源码启动

本机验证环境为 macOS 27.3（Apple 芯片，arm64）、Node.js 24.1.0、npm 11.3.0、Apple Git 2.54.0（`/usr/bin/git`）和 Electron 45.8.1。macOS 启动器使用 `/usr/bin` 下的 `sips`、`iconutil`、`plutil` 和 `codesign`。其他环境尚未验证。

在全新、可写的源码根目录依次执行以下命令。首次安装需联网下载锁定的 npm 依赖和官方 Electron 运行时。启动前先创建可写的 `installs` 目录，并为一份额外的 Electron 本地副本预留空间。

```sh
npm ci --ignore-scripts
npm run runtime
mkdir -p installs
npm start
```

`npm start` 会构建界面并运行 `scripts/start.cjs`。macOS 首次启动时，启动器会在 `.cache/` 下创建本地临时签名的 `Corvix.app`，使用独立的开发标识和 Corvix 图标，保留官方 Electron 原件。后续启动会先校验缓存副本的内容和签名，再复用该副本。

工作台页脚显示根目录 `package.json` 中的完整版本 `0.1.4-rc.5`。此前的 macOS 本机试装 ZIP 仍为 `0.1.4`。在同一目录再次运行 `npm start`，即可重开保存在 `installs/CorvixData/development/` 中的任务。

### 试用订单导出

本地模拟执行器会实际修改隔离 Git 仓库中的文件。RC5 仅支持内置样例，真实编程 CLI 和模型接入仍在规划中。试用无需账号或 API 密钥。

1. 新建「订单导出新增可选备注列」任务。在「执行」中预览并批准变更，到「变更与复核」查看 `orders.cjs` 的差异。此时仍显示「待验证」。
2. 回到「执行」，分别申请并批准两项检查。**C1** 检查省略开关或传入 `false` 时，原有两列和三笔虚构订单保持不变。**C2** 检查传入 `true` 时仅在末尾追加一列，空备注、英文逗号、双引号和单元格内换行均能还原。
3. 在「验收」中对照实际 CSV 和预期值。当前版本两项都通过后，点击「确认验收」，再点击「确认记录」。退出并重开应用可查看保存的决定。验收不会自动提交代码。

要查看验收受阻的情形，可另建一个全新样例，先运行 C2。此时尚未应用变更，缺少备注列。

**中断恢复**　重开原任务核对差异。在此前独立进行的本机 RC5 试装包测试中，文件写入后、结果记录前中断，重开后改动仍在，原操作结果仍为未知，未观察到重复写入。无法确认写入进程身份时，任务保持只读。依赖锁文件或验收条件变化后，旧检查结果失效。

**离线范围**　页面加载时，Chromium 离线仿真下记录到 `online=false`。绘制时序、整机断网和网络流量均未验证。

## 验证

在上述 Mac 环境完成安装后，退出应用，确保系统 Git 可用且临时目录可写。在仓库根目录执行以下命令。

```sh
npm run typecheck
npm run build
npm test
```

三条命令在本机均通过。构建会再次检查类型，并将界面输出到 `dist/`。上述 Mac 环境中 82 项测试全部通过，跳过 0 项。

- 54 项隔离测试使用 Electron 和 Git 替身。
- 12 项调度器启动测试先用 Electron 替身准备目录，再直接启动真实调度器，不加载 Git 替身。其中 9 项检查预期拒绝，3 项确认意外 I/O 错误、程序异常和开库失败仍保留诊断。
- 8 项调度器 IPC 测试包括 3 项本机流程和 5 项传输边界注入。
- 4 项桌面测试覆盖页脚版本和 macOS 启动。宿主集成测试使用 Electron 的 Node 模式，在非 macOS 环境或未安装运行时时会跳过。
- 3 项测试核对 CSV，1 项使用系统 Git 验证隔离工作树。

内部调度器在开库前按预期拒绝无效参数或目录时，只输出简短原因。其他错误仍可能包含诊断细节，详见[启动诊断的适用范围](CHANGELOG.zh-CN.md)。

这些结果适用于内置样例，尚未验证真实编程 CLI 和模型接入。详见 [IPC 回执与恢复限制](CHANGELOG.zh-CN.md)。

## 产品与架构

以下文档介绍产品规划，部分功能仍在开发中。

- [首版需求与 16 项功能](docs/product/requirements.md)
- [8 个模块及职责边界](docs/architecture/modules.md)
- [9 个验收场景](docs/product/acceptance.md)

后续计划按功能提交变更，在可独立复验的里程碑打带注释的标签。

## 反馈

请通过 [GitHub Issues](https://github.com/iquhe/corvix/issues) 反馈，并附源码版本、环境、复现步骤、预期和实际结果。请使用虚构或已脱敏的示例，避免提交访问密钥、私有代码、个人路径和客户资料。
