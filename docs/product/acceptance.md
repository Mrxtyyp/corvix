# Corvix 首版验收场景

[English](acceptance.en.md) / [简体中文](acceptance.md)

[返回项目首页](../../README.zh-CN.md)　/　[需求清单](requirements.md)　/　[模块划分](../architecture/modules.md)

<a id="a21-recovery"></a>

## 2026-12-28 · 中断恢复与重新确认

[#220](https://github.com/iquhe/corvix/issues/220) 的客户端代码固定在 `4ea162f`，已通过测试开发和架构两岗复验。仅使用本机回环服务、模拟凭据和独立测试目录。

- 在设置中断开正在检测的模型，重开后提示结果未知。旧进程未继续工具调用，重新确认后只发出一组样例。不同模型可分别检测。同一模型在途时拒绝重入，变更服务或授权后旧确认无效。
- 在途对话中补充文字后退出，核实进程，再模拟一次已批准但未派发的重试失效。原轮仍需重新确认。取消没有新请求，确认后只发原轮一次。退回文字仍可编辑、单独处理或转入下一轮。
- 真实 Mac 的 Computer Use 验收和离线 Electron 回放分别覆盖上述操作。Node 回归 1,075 项、升级回归 11 项、桌面脚本 30 组和其他模式 10 项通过。没有用线上模型或真实账单验证扣款。二次确认针对已核实退出而原结果未知的对话，普通 HTTP 错误沿用手动重试。

<a id="a20-close"></a>

## 2026-12-28 · 下一轮消息、交付返工与 A20 实际开发

[A20](https://github.com/iquhe/corvix/issues/212) 的 [#217](https://github.com/iquhe/corvix/issues/217) 和 [#218](https://github.com/iquhe/corvix/issues/218) 基于 `28d198f` 开发。交付代码 `6bd2b1e`。Orca 两岗独立复验通过。随后仅修订了咨询双击测试，在 `59b18c5` 固定回执到达顺序后重跑全量回归。产品源码与两岗复验版本一致。

**用 Corvix 开发自己的侧栏**　将 `c07965d` 克隆到无远端的独立目录。在 Apple 芯片 Mac 上用 Computer Use 从原项目对话发起协作，明确三个条件，确认 1 个可写岗位和 2 个只读岗位。首次预览后取消，零运行。再次确认后由客户端开发岗实际修改 `src/sidebar.tsx` 和 `test/ui-view.test.mjs`。两个文件按字节核实后集成到 `495a9b5`。

| 客户端运行 | 用时 | 回执 |
| --- | ---: | --- |
| 开发实施 | 69.898 秒 | 正常退出，交付 v1.3 |
| 测试 | 42.249 秒 | 同一版只读，77 项界面测试通过 |
| 架构 | 40.958 秒 | 同一版只读，核对状态优先级与正文隔离，通过 |

3 次运行均使用同一已登录的 Codex CLI 与订阅模型，分属不同对话。2 次批量派发授权，2 个复验岗位实际重叠约 41 秒。测试和架构输入均匹配开发交付指纹 `2eebbd46457d`。在交付面板对照原文、文件片段和验收条件，取消合并意见预览，没有发起额外运行。补测 [720 × 520 窗口中「待发 10」与审批标识](../assets/desk-next-turn-narrow.png)后，确认验收一次。重启调度器后仍为 3 次运行、已验收，未自动重发，源仓库没有新提交，也未设置远端。

**隔离替身演练**　以下路径采用本机回环服务，单独统计。

- [下一轮待发](../assets/desk-next-turn.png)在首轮等待期间添加两条并调整顺序，首轮结束后编辑队首、撤回冗余项、取消预览，仍只有首轮请求。手动确认后共 2 次请求，最后一条正文与修改后队首一致，待发计数归零。
- [批量返工](../assets/desk-delivery-feedback.png)从临时订单项目的 v1.2 合并两岗反馈和一个文件片段。第二轮单独批准新增的说明文件。v1.3 重新交由测试和架构只读复验，通过后才记录人工验收。源仓库 HEAD 与工作树 HEAD 均未变化，文件只存在于临时交付目录。

**回归与边界**　Node.js 22.14.0 全量 1,068 项通过，零跳过。另有 11 项跨版本恢复、29 组 Electron 45.8.1 窗口测试和 10 个专项。类型检查和构建通过，保留主脚本超过 500 kB 的提示。部分 macOS 测试日志出现 Electron Helper 资源目录警告。未实测线上按量 API、官方积分扣减、异构模型或强杀在途的真实 CLI。截图均使用脱敏演示数据。

复跑可使用 `npm run build`、`node --test test/next-turn.test.mjs test/chat-codex.test.mjs test/ui-view.test.mjs test/task-center.test.mjs`，再用 `node scripts/start.cjs` 分别运行 `test/chat-draft.electron.cjs`、`test/team-decision.electron.cjs` 与 `test/workbench.electron.cjs`。

<a id="a20-roles"></a>

## 2026-12-28 · 多岗咨询与岗位状态

[A20 第二阶段](https://github.com/iquhe/corvix/issues/212) 包含 [#214 项目对话咨询](https://github.com/iquhe/corvix/issues/214) 和 [#216 实时岗位状态](https://github.com/iquhe/corvix/issues/216)。共同基线 `ccc6723`，交付代码 `b786575`。首次独立复核发现收件人标签、误发保护和岗位配置变化后的补问问题。修复后，Orca 测试开发工程师与技术架构师 - 1号分别复验通过。

**Computer Use 真机验收** 使用 Apple 芯片 Mac、独立 Electron 窗口、临时 Git 项目、真实调度器和回环模型替身。两项演练均没有使用线上推理服务或官方积分。

| 场景 | 实际结果 |
| --- | --- |
| [选择收件人](../assets/desk-consult-picker.png) | 分别输入半角和全角 @，回车选中测试、架构两岗。取消[逐岗预览](../assets/desk-consult-preview.png)后问题和两名收件人保留，咨询请求数为 0。 |
| [并行答复](../assets/desk-consult-replies.png) | 确认一次，两岗各收 1 笔。测试岗返回 HTTP 429，架构岗延迟 16 秒回复。收起状态、切换成员页和回跳均不影响在途请求。补问预览仅含测试岗，再确认后两岗均已答复。测试共 2 次、架构 1 次，正式任务 0 个。 |
| [成员详情](../assets/desk-member-progress.png) | 文字咨询不占用工作树。另一场演练的补丁在对话与成员页均显示「等批准」。跳转前后审批编号和工作树相同，拒绝后正常退出，目标文件未生成。 |
| 岗位配置变化 | 停用失败岗位后原会话显示停用原因。重新启用后，补问预览提示配置变化并展开新材料。再次确认后只向原岗位补问，成功岗位未重发。另测粘贴小写 `@qa` 不会误发，手选后显示 `@QA`。 |
| 用量 | 咨询等待时请求上下文未知。单次答复上报 100 个输入 token 时显示 100。补丁演练共 2 次请求，显示合计输入 200、输出 40，单次上下文仍标为未知。 |

**回归** 使用 Node.js 22.14.0。全量 1058 项通过，零跳过。另有 11 项升级检查、29 组 Electron 45.8.1 窗口测试及 10 个附加专项。窗口回归包含键盘替换和移除收件人、窄窗口下派发轮次与结论同时可见、成员跳回原会话。调度器回归包含重复确认、跨项目、旧版本、敏感内容、迟到回复、重启和核实后单岗补问。构建保留主脚本超过 500 kB 的提示。部分 macOS 测试日志有 Electron Helper 资源目录警告。

**定向复跑** 执行 `npm run build`、`node --test test/consult.test.mjs test/ui-view.test.mjs test/agent-center.test.mjs test/handoff-packet.test.mjs` 和 `node scripts/start.cjs test/workbench.electron.cjs`。截图来自隔离演示。未验证真实扣费、充值、远程服务可用性或真实项目长周期试用。

<a id="a20-plan-inbox"></a>

## 2026-12-28 · 协作计划与收件箱回跳

[A20](https://github.com/iquhe/corvix/issues/212) 第一阶段覆盖 [#213](https://github.com/iquhe/corvix/issues/213) 和 [#215](https://github.com/iquhe/corvix/issues/215)。共同基线 `f879f26`，代码版本 `fffcc4e`。首次架构复核发现无关刷新、历史视图核实与在途弹窗恢复问题。修复后测试岗与架构岗分别复验通过。

**Computer Use 真机操作。** Apple 芯片 Mac 上的独立 Electron 窗口使用真实调度器、临时 Git 项目和本机回环服务。输入订单导出需求，检查[步骤、岗位、权限和依赖](../assets/desk-plan-draft.png)。预览后取消，助手请求数为 0。再次[核对发送内容](../assets/desk-advice-preview.png)并确认一次，替身仅接收 1 笔建议请求。手动加入两条验收条件，创建本地任务，核对一个派发包后取消，岗位执行次数为 0。待办显示开发岗、第 1 轮和 v1.1，打开后计数仍为 1。[返回原对话](../assets/desk-inbox-focus.png)后输入框保留全文。另一次复验将回环回复延迟 10.5 秒，期间两次关闭弹窗。重开后分别看到等待状态和已返回的两条建议及费用提示，建议请求仍只有 1 笔。

**自动化与边界。** 窗口测试用 65 条演示消息验证阅读位置恢复，在 720 × 520 窗口验证通知避让、无关回执及轮次变化。独立调度器用例让回环替身提出补丁，切换会话前后审批编号相同、待办仍在，目标文件未落盘。关闭编辑器、重复确认、岗位变化、敏感内容、工具回复和在途重启分别检查。重启后先核实账单，不自动重发。

**回归。** Node.js 22.14.0 全量 1046 项通过，零跳过。升级与恢复 11 项、Electron 45.8.1 窗口 29 组和附加场景 10 组单独计数。类型检查和构建通过，主脚本超过 500 kB 的构建提示仍在。窗口日志的 Electron Helper 资源目录沙箱警告未导致用例失败。

**复跑重点。** 执行 `npm run build`、`node --test test/plan-advice.test.mjs test/task-inbox.test.mjs test/quick-task.test.mjs test/ui-view.test.mjs` 和 `node scripts/start.cjs test/workbench.electron.cjs`。截图来自隔离演示数据。助手梳理只使用文字 API 岗位。未调用线上模型、未核验真实计费或积分，未计入真实项目反馈。

<a id="web-39-42"></a>

## 2026-12-28 · 官网迁移与协作复验

在浅色工作台 `8ce8612` 上集成 [#39](https://github.com/iquhe/corvix/issues/39) 的 `ae28561` 和 [#42](https://github.com/iquhe/corvix/issues/42) 的 `da0b886`。集成版本为 `60d227e`，测试与架构分别复验客户端范围。保留两条分支及工作台的历史回归。

| 检查 | 结果 |
| --- | --- |
| Apple 芯片 Mac、TypeScript 和 Vite | 构建成功，保留主脚本超过 500 kB 的提示 |
| Node.js 22.14.0 | 1,034 项全部通过，零跳过 |
| 升级与恢复 | 11 组通过，使用临时数据目录 |
| Electron 45.8.1 | 29 组窗口测试和 10 组附加专项通过，单独计数 |

**账号与授权。** Computer Use 操作隔离的 macOS 客户端，账号响应、浏览器跳转与钥匙串均使用替身。验证注册和设备入口指向 `https://corvix.cc`，旧授权暂停，取消不换绑。确认后保留服务编号，使用 `https://corvix.cc/v1` 并清除旧检测结果。测试了模拟设备配对、密码登录、退出和再次登录。[迁移检查表](official-domain.md) · [授权更新截图](../assets/desk-account-migration.png)

**协作与模拟对账。** 使用真实调度器和本机回环服务。架构通过、测试超时后，重启和取消预览前后的模拟请求数均为 5。只向测试岗补验一次，收到提问，再明确答复一次，请求总数变为 7。架构岗总共运行一次，超时的一笔保留为待核对。另一个自动化场景验证重复确认不会重复受理。以上计数不代表真实账单或定价。

**对话。** [协作简报](../assets/desk-team-chat.png)默认展示需求、验收条件、轮次和岗位结论。完整派发内容与版本指纹按需展开，普通消息与单独咨询不代替正式结论。检查了 720 × 520 窗口下的首屏、任务回跳，以及通知显示时收件箱仍可点击。[单岗补验截图](../assets/desk-review-retry.png)

**未覆盖项。** 未用线上账号、真实系统钥匙串、付费模型或实际积分。官网真实注册和配对、第三方回调、生产切换与回退、上游请求及实际扣退对账仍需独立验收。本次未变更支付、官网后台或安装包。

```sh
npm run build
node --test --test-concurrency=4 test/*.test.mjs
node --test scripts/upgrade-check.mjs
node --test scripts/window-check.mjs
```

[附加专项命令](#ui-01)

<a id="ui-01"></a>

## 2026-12-28 · UI-01 浅色工作台

[UI-01](https://github.com/iquhe/corvix/issues/211) 将 `98055d0` 合入基线 `ccde961`，得到 `147a7f2`。三方合并没有冲突，合并树与复验版本一致。`7be891d` 仅修改工作台测试退出清理。产品代码、依赖和数据库结构未再变动。

| 检查 | 结果 |
| --- | --- |
| 类型检查与 Vite 生产构建 | 通过。主脚本超过 500 kB，保留构建提示 |
| Node.js 22.14.0 | 1,016 项通过，零失败、零跳过 |
| 旧源码升级和重启 | 11 组通过，使用隔离的临时数据 |
| Electron 45.8.1 | 29 组窗口测试通过，包括独立 Skills、⌘K 焦点、⌘B 收放、草稿保留和延迟切换 |
| 桌面专项 | 10 组通过，包括画布操作、视频重启、万条消息重开和万文件差异 |

**交付与权限。** 测试和架构岗位在合并前分别复验了 `98055d0`。核对过任务切换必须匹配回执和目标版本，资料库可从最新历史版本切回当前，独立咨询不会覆盖正式复验，失败或验收后漂移不计入完成。用量面板保留缺失金额的提示，不展示原始外发正文。

**窗口与截图。** 在合并构建中回放隔离演示数据，核对 1536 × 960、1280 × 810、1024 × 720、720 × 520 四种尺寸。检查[搜索焦点](../assets/desk-search.png)、[收件箱](../assets/desk-inbox.png)、[版本选择](../assets/desk-workspace.png)与[独立 Skills 入口](../assets/desk-skills.png)。此前已在可见的 macOS 窗口验收搜索跳转、计划取消、画布保存和重启恢复。截图只用于演示。

**退出检查。** 首次从进程外检查工作台时，操作断言已通过，但 Chromium 在退出后重新写入了测试档。测试现在核对隔离目录，并在销毁窗口后等待会话存储清理。使用不同临时目录连续复验三次，含截图和普通运行，均未遗留测试档。

**边界。** 本次未调用付费模型、真实第三方登录或系统钥匙串，未验证第二台 Mac 的安装包升级与回滚，也未发布安装包。

完整检出并准备好锁定依赖后可运行以下命令。macOS 使用项目开发宿主。每组窗口测试都使用单独的临时目录。

```sh
npm run build
node --test --test-concurrency=4 test/*.test.mjs
node --test scripts/upgrade-check.mjs
node --test scripts/window-check.mjs
for scenario in pan-release missing-version box-select drag-link selection-keys drop-position drag-keys
do
  node scripts/start.cjs test/canvas-benchmark.electron.cjs "--$scenario" || exit 1
done
node scripts/start.cjs test/canvas-receipt.electron.cjs --view-restart
node scripts/start.cjs test/chat-scale.electron.cjs --reopen
node scripts/start.cjs test/change-details.electron.cjs --files
```

<a id="pr-147-210"></a>

## 2026-12-27 · PR #147–#210 集成验收

以 `9e8af77` 为基线，按编号分四批集成 Mrxtyyp 的 64 个 PR。逐条核对复验版本并重算合并结果。35 个文件有多条 PR 修改，双语更新记录各保留 53 行新增内容。#177、#202 和 #203 共用的命令字段只引入一次。四批结果分别为 `b502148`、`5762867`、`1fb6599` 和 `4e2b658`。

在 Apple 芯片 Mac 上测试源码 `e8c5dc1`，各组单独计数。

| 检查 | 结果 |
| --- | --- |
| 类型检查与 Vite 生产构建 | 通过。主 JS 包超过 500 kB，构建有体积提示 |
| Node.js 22.14.0 全量回归 | 1,011/1,011 通过，零跳过 |
| 旧源码升级到当前源码 | 11/11 通过。临时数据覆盖待批准补丁、请求超时、双会话、协作复验及视频续取 |
| Electron 45.8.1 窗口 | 28/28 通过，检查每组进程退出后的临时目录 |
| 额外窗口专项 | 10/10 通过。包括画布拖线、框选、撤销、视图恢复、万条消息重开和万文件差异 |
| Node.js 24.1.0 链接回归 | 7/7 通过。旧测试在替换悬空链接时出现三次 `EEXIST`。改用 `unlinkSync` 移除测试链接，保留原断言 |

在已搜索 `fast` 的离线窗口中，用 Computer Use 验证跨页选择。204 个候选中有 202 个匹配，完整 ID 排在首位。第二页勾选后，末页显示第 201–202 项并禁用「下一页」。返回第二页仍可见勾选，返回首页后已选数为 3。见[演示截图](../assets/corvix-alpha-model-catalog.png)。

在完整检出中安装依赖和 Electron 后运行以下命令。窗口用例使用隔离目录和模拟钥匙串。本次在 macOS 上用项目启动器生成并验签的开发宿主运行 Electron，以下命令使用同版本的本地 Electron。

```sh
npm run build
node --test --test-concurrency=3 test/*.test.mjs
node --test scripts/upgrade-check.mjs
node --test scripts/window-check.mjs
for scenario in pan-release missing-version box-select drag-link selection-keys drop-position drag-keys
do
  node_modules/.bin/electron test/canvas-benchmark.electron.cjs "--$scenario" || exit 1
done
node_modules/.bin/electron test/canvas-receipt.electron.cjs --view-restart
node_modules/.bin/electron test/chat-scale.electron.cjs --reopen
node_modules/.bin/electron test/change-details.electron.cjs --files
```

本轮未使用付费模型、真实账号或系统钥匙串，未在第二台 Mac 上验证 DMG 首装、升级和回退。

## 首版场景

**Alpha 覆盖情况。** 2026-12-26（UTC）在 macOS 上用 Node.js 22 和 Git 复跑首版九个场景。真实工具一栏保留 2026-12-22 的记录，指在临时小仓库里使用 Codex CLI 或 OpenRouter 模型的结果。

| 场景 | 自动化 | 真实工具 |
| --- | --- | --- |
| T01 仅本机 CLI | 核对差异、检查两项条件、验收后未提交 | Codex 完成过两个小任务，复核用了另一个模型 |
| T02 仅自配模型 | 拒绝首份补丁、批准新补丁并运行订单检查 | 内置智能体完成过一个小任务，没有试过先拒绝补丁 |
| T03 混合复核与返工 | 只交回选中问题，复验后仅采用新版证据 | 复核没有发现问题，还没有走到返工 |
| T04 已有改动和并发编辑 | 保留已暂存内容和预览后的外部编辑 | 未做 |
| T05 中断和重启 | 调度器重启后保留占用，核实退出后才可重新申请 | 未做 |
| T06 模型仅能对话 | 工具回传失败后仍能复核，另测 401、429 和超时 | 未做 |
| T07 拒绝发送和换主机 | 换回环端口、取消、重新授权，逐字节核对单文件请求 | 未做 |
| T08 结果失效 | 三种文件变更，分别在重启前和重启后让服务回复 | 未做 |
| T09 验证失败或被拒绝 | 核对拒绝、失败和单项通过的记录，整体验收仍受阻 | 未做 |

在仓库根目录运行以下命令。首版编号只对应本页，T08 分两种时序，共 10 个测试。

```sh
node --test --test-concurrency=2 test/acceptance*.test.mjs
```

测试使用临时 Git 仓库、项目调度器、CLI 替身和回环服务。T01–T03、T09 使用包内订单检查器，人工核实操作由测试按检查结果填写。T05 在替身写入后中断测试调度器，T06 的超时直接调用检测函数并缩短等待。T08 若在请求途中重启，旧连接断开，原结果应保持未知。这里检查任务记录和验收状态，未操作桌面窗口、系统钥匙串或外部服务。

项目对话是后来增加的，不在这九个场景里。它的分步计划、复核、返工、验收和提交，已经用 Codex 替身和回环模型服务各完整走通过一次。真实模型服务走通了第 1 步到自动提交，真实 Codex 只跑过短对话。

### 技能验收

技能另见 [#35](https://github.com/iquhe/corvix/issues/35)，与本页的 T08 结果失效分开记录。自动化测试用本机替身和回环服务检查恶意压缩包和链接、先看后装、更新差异、按内容启用、运行中停用、失败后重试、换模型和导出。

- 维护者在 macOS 上用公开的 `obra/superpowers/systematic-debugging`（提交 `522986d`）验证了 GitHub 预览、展开 `SKILL.md`、安装、检查更新、移走、内容变化后自动停用和失败恢复。
- Codex CLI `0.180.0-alpha.5.1` 在只读回合中从技能副本读取了附件，工作树保持干净。该回合早于测试档启用 `--cx-user-home`。之后另行验证了用户技能目录的隔离和清理。
- 远端技能实际变化后的差异展示、其他平台及真实系统钥匙串仍待验证。

## 样例与前置条件

准备可丢弃的本地 Git 样例仓库，保留一份旧版订单导出模板。样例任务要求新增可选备注列。

- 不勾选时，列名、顺序和内容保持不变。
- 勾选时，仅在末尾追加备注列。空值、逗号、双引号和换行应能正确还原。

## 场景清单

| 编号 | 覆盖需求 | 操作 | 预期结果 |
| --- | --- | --- | --- |
| T01 仅本机 CLI | F01、F02、F03、F04、F10、F16 | 不配置 API 服务，选择已有 CLI 实施，核对差异和检查记录 | 可独立完成一次修改并由用户验收，默认导出兼容旧模板，未自动提交 |
| T02 仅自配模型 | F05、F06、F07、F08、F09、F10、F14 | 不安装编程 CLI，首次拒绝补丁，再批准新补丁和检查命令 | 首次拒绝后文件不变，之后只更改约定文件，四类边界值均有实际检查记录 |
| T03 混合复核与返工 | F10、F11、F12、F15、F16 | 让第 1 版错误地改变默认模板。复核后只选兼容问题交回执行者，修复并复验 | 执行者只收到选中的问题、必要定位和需求条件，两版记录可追溯。当前验收只采用新版有效证据 |
| T04 已有改动和并发编辑 | F01、F08、F10 | 先用已有改动的仓库开新任务，再在干净样例中预览补丁后从外部编辑目标文件 | 前者不能新建任务，提示先提交或移走改动。后者阻止旧补丁覆盖，用户已有内容保留 |
| T05 中断和重启 | F02、F04、F13 | CLI 写入时模拟断连，重启后尝试再次派发 | 旧进程状态未知时禁止新写入。核实进程结束并检查现场后才可恢复 |
| T06 模型仅能对话 | F06、F07、F09 | 模拟文本正常、工具回传失败，分别模拟鉴权失败、限流和超时 | 仅文本可用时只开放文本分析和复核。错误阶段可识别，不虚报执行或自动换服务 |
| T07 拒绝发送和换主机 | F05、F11、F14 | 更改服务主机，取消一次复核，再授权只发送一个文件 | 旧密钥不随主机变化外发，取消时无请求，发送范围与预览一致，日志不含明文密钥 |
| T08 结果失效 | F10、F15、F16 | 检查后分别修改已审文件、新增相关文件、改动锁文件，再重开任务并接收迟到结果 | 原结果可查，当前版本提示重验。迟到结果或历史人工核实均不能解锁当前验收 |
| T09 验证失败或被拒绝 | F09、F15、F16 | 拒绝一次命令，运行一次失败的检查，最后只补跑一个用例 | 依次显示未执行、失败和局部通过。未测范围和风险保留，不显示完整回归通过 |

## 记录方式

每次执行记录场景编号、应用版本、工具与环境、样例版本、实际步骤、预期和实际结果、未覆盖项。使用脱敏样例记录证据，避免将真实密钥、客户资料或私有仓库内容放进公开问题。
