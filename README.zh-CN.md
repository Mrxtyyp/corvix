[English](README.md) / [简体中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/corvix-logo-origami-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/corvix-logo-origami-light.svg">
  <img alt="Corvix" src="docs/assets/corvix-logo-origami-light.svg" width="72" height="72">
</picture>

# Corvix 鸦序

**查看 Git 变更、运行检查，逐项核实当前版本是否满足需求。**

Corvix 是面向编码智能体的本地优先工作台。此候选仅提供内置订单样例和模拟执行器，界面为中文。

**0.1.4 RC5** 为本机源码候选，拟用标签名 `v0.1.4-rc.5`，尚未发布。

![订单样例的 orders.cjs 已有变更，两项验收条件仍待验证。](docs/assets/corvix-rc5-workbench-diff.png)

*本机 RC5 样例的中文界面显示，`orders.cjs` 已有变更，两项验收条件仍待验证。截图来自此前的试装包，不代表本次源码候选的复验结果。*

## 快速上手（RC5）

### 从源码启动（完整候选待验证）

当前检出可以构建界面，桌面运行时尚待集成。以下启动步骤适用于完整的 RC5 源码。

此前的 RC5 源码已在 macOS 27.3（Apple 芯片，arm64）上验证启动，使用 Node.js 24.1.0、npm 11.3.0、Apple Git 2.54.0（`/usr/bin/git`）和 Electron 45.8.1。其他环境尚未验证。

在全新、可写的源码根目录依次执行以下命令。前两步需联网下载锁定的 npm 依赖和 Electron。首次启动前，先创建可写的 `installs` 目录。

```sh
npm ci --ignore-scripts
npm run runtime
mkdir -p installs
npm start
```

`npm start` 会构建并启动 Corvix。在同一目录再次运行该命令，即可重开保存在 `installs/CorvixData/development/` 中的任务。

### 试用订单导出

本地模拟执行器会实际修改隔离 Git 仓库中的文件。RC5 仅支持内置样例，真实编程 CLI 和模型接入仍在规划中。试用无需账号或 API 密钥。

1. 新建「订单导出新增可选备注列」任务。在「执行」中预览并批准变更，到「变更与复核」查看 `orders.cjs` 的差异。此时仍显示「待验证」。
2. 回到「执行」，分别申请并批准两项检查。**C1** 检查省略开关或传入 `false` 时，原有两列和三笔虚构订单保持不变。**C2** 检查传入 `true` 时仅在末尾追加一列，空备注、英文逗号、双引号和单元格内换行均能还原。
3. 在「验收」中对照实际 CSV 和预期值。当前版本两项都通过后，点击「确认验收」，再点击「确认记录」。退出并重开应用可查看保存的决定。验收不会自动提交代码。

要查看验收受阻的情形，可另建一个全新样例，先运行 C2。此时尚未应用变更，缺少备注列。

**中断恢复**　重开原任务核对差异。在此前独立进行的本机 RC5 试装包测试中，文件写入后、结果记录前中断，重开后改动仍在，原操作结果仍为未知，未观察到重复写入。无法确认写入进程身份时，任务保持只读。依赖锁文件或验收条件变化后，旧检查结果失效。

**离线范围**　测试仅使用 Chromium 离线仿真。整机断网和系统网络流量仍待验证。

## 产品与架构

以下文档介绍产品规划，部分功能仍在开发中。

- [首版需求与 16 项功能](docs/product/requirements.md)
- [8 个模块及职责边界](docs/architecture/modules.md)
- [9 个验收场景](docs/product/acceptance.md)

反馈时请使用虚构或已脱敏的示例，避免提交访问密钥、私有代码和客户资料。
