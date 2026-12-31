# Corvix 首版验收场景

[English](acceptance.en.md) / [简体中文](acceptance.md)

[返回项目首页](../../README.zh-CN.md)　/　[需求清单](requirements.md)　/　[模块划分](../architecture/modules.md)

<a id="a26-parallel"></a>

## 两个项目并行开发与定位

[#266](https://github.com/iquhe/corvix/issues/266) · [aa99cb7](https://github.com/iquhe/corvix/commit/aa99cb7135bd49767e0af4fa93936ed18f12633b) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52918656894)

**实际自用**　同一个 Corvix 调度器分别管理两份隔离的公开客户端源码。通过本机验收入口选择项目、检查预览和确认派发。一个项目调整异常排序，另一个项目改进独立空间搜索，交付文件没有重叠。两个开发岗同时执行，随后四个只读岗位也有重叠。每个项目的测试岗和架构岗核对同一份交付。两次取消预览均未启动岗位。

两个项目共切换 6 次，没有选错目标。4 次派发确认，6 次真实订阅岗位运行，均收到答复并正常退出。工作流内没有返工，人工确认后重开仍已完成，没有重发。维护者在集成时另补了同名目录的编号处理。上述记录按两个真实自用需求计入 [#44](https://github.com/iquhe/corvix/issues/44)，不计作外部访谈。

**离线复现**　以下窗口使用合成数据。可给末两条命令分别加上 `--manual`，在桌面操作。

1. 在收件箱切到「项目」，展开[商城的两条异常](../assets/desk-project-verify.png)。较早的待核实任务排在普通失败之前。点击「核对退款回执」应定位商城的原任务。展开和查看均不触发重试。
2. 在全局搜索输入 [`独立空间 架构 检查`](../assets/desk-project-independent.png)，按回车核对「发布前检查」。在资料库换序输入，应显示同一项。隐藏目录编号不能命中。
3. 输入 [`独立空间 统计`](../assets/desk-project-disambiguate.png)。两个同名任务的编号前六位相同，界面自动显示到第七位。追加 `#a321dfa` 核对「个人回执」，在资料库追加 `#a321dfe` 核对「项目回执」。

Mac 通过 Computer Use 核对排序、定位和同名任务。全量 1,305 项通过，8 项 Windows 专用跳过。Windows x64 CI 通过 164 项 Node 测试和 7 项打包检查，另有 8 项 Node 测试跳过。此前跨项目窗口测试两次超过 60 秒，改为直接等待输入值后，两组搜索共用 22 秒，超时设置和结果断言保持不变。两个独立复核岗位通过最终代码。Windows 使用离线样例，未在 Windows 上调用真实模型。

```sh
npm run build
node --test test/project-overview.test.mjs test/palette-search.test.mjs test/task-inbox.test.mjs test/inbox-progress.test.mjs
node scripts/start.cjs test/project-overview.electron.cjs
node scripts/start.cjs test/palette-search.electron.cjs --projects
```

<a id="a25-scope"></a>

## 分开确认复验答复与重试

[#257](https://github.com/iquhe/corvix/issues/257) · [004dad2](https://github.com/iquhe/corvix/commit/004dad2f301bc2a678cff8c5a7f1c679015b26ba) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52914610100) · [普通协作](../assets/desk-review-scope-standard.png) · [工作流](../assets/desk-review-scope-flow.png)

1. 确认执行中断的岗位仍为待核实。未核实退出前不能发起下一批。核实退出不会自动派发，也不能推断服务端是否计费。
2. 同一轮出现提问和缺少结论时，分别切换「答复」与「重试」。输入一条答复，再切回重试。两组独立保留当前窗口草稿，答复需要填写文字。复验中另有第一次派发的岗位时也分开确认。
3. 填写不同内容并逐组打开预览，检查收件人、正文和可能再次计费的提示。仅本组列出的岗位接收同一份补充文字，已通过的岗位不重发。先处理任意一组后，重新核对当前余下岗位。重试本身也可能产生新问题。独立 @ 咨询仍不会替代正式复验。
4. 本地回环回归覆盖先答复、先重试、切换后取消、过期批准、重启与旧节点。按实际请求核对正文与接收方。Computer Use 在 Mac 隔离工作流中核对需求分析通过、测试提问、架构失败的组合。只预览并取消，额外请求为 0。分别批准两组的行为在调度器自动测试中验证。

Mac 全量通过 1,301 项，8 项仅适用于 Windows。Windows x64 CI 通过 160 项 Node 检查与 7 项打包测试。测试和架构两岗独立复核通过。使用合成项目，未调用真实模型或核验真实费用。构建后可执行以下命令。给第二条追加 `--manual --flow` 以查看三岗演示。

```sh
node --test test/review-scope.test.mjs
node scripts/start.cjs test/review-scope.electron.cjs
node scripts/start.cjs test/inbox-progress.electron.cjs
```

<a id="pr253"></a>

## 协作验收与 Git 提交一致性

[PR #253](https://github.com/iquhe/corvix/pull/253) · [00746ff](https://github.com/iquhe/corvix/commit/00746ff75c112dc54fc21823f5cc756d860ea8d6) · [b8bbe00](https://github.com/iquhe/corvix/commit/b8bbe009325e6feb09df33d8fa39228d668ce89e) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52911730607) · [返工次数用完后的操作](../assets/desk-rework-limit.png)

- 普通协作和工作流先验收再提交相同内容，仍显示已验收。仅从索引删除基线里的文件，保留本地副本。暂存删除和提交删除后都提示“验收后版本变化”。重新提交原内容后恢复已验收。
- 上述结论只覆盖任务基线中已跟踪的文件。若文件在任务开始后新增且在验收前已提交，之后仅从 Git 删除而磁盘仍保留副本，任务可能仍显示已验收。交付前请另外核对提交文件清单。
- 单独覆盖忽略文件、大小写改名和 201 个文件分批处理。启动时读不到已保存凭据，解绑、换绑或删除时须保留清理依据。模拟凭据仍不可读时，CLI 与回环检测不能发送。
- Mac 通过 Computer Use 重开临时工作流，核对任务中心显示已完成 0、失败 1，项目收件箱显示异常 1。待删条目仍锁定时，重新读取和跨服务检测都被拒绝，回环端新增请求 0。
- 作者提交定向测试 114 项通过。集成候选 Mac 全量 1,294 项通过，8 项 Windows 专属跳过。Windows x64 CI 的 7 个作业通过，含 153 项 Node 测试与 7 项打包检查。使用合成样例，没有访问真实模型或系统钥匙串。
- 复测可执行 `node --test test/acceptance-index-removal.test.mjs test/acceptance-batch.test.mjs test/team-ending.test.mjs`。

<a id="a26-isolation"></a>

## 同名项目的上下文隔离

[#265](https://github.com/iquhe/corvix/issues/265) · [d241a94](https://github.com/iquhe/corvix/commit/d241a94dfd420f7ae1728189bce4134918c4211a) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52909910271) · [草稿与技能切换演示](../assets/desk-project-isolation.png)

两个不同的临时 Git 仓库都叫 orders，使用同一客户端测试档、同一模型名和同一本机回环服务。测试按实际接收的请求、操作记录和工作树文件分别判断，正常显示的侧栏索引和岗位目录仍然共用。

| 检查 | 已验证的行为 |
| --- | --- |
| 对话 | 重启后逆序继续两条对话。各自保留原问答。甲的回复在乙打开时到达，只更新甲。 |
| 草稿与待发 | 同一窗口内切换，消息草稿和所选技能分别恢复。已切换对话的旧发送请求被拒绝。加入「下一轮」的文字重启后仍在原队列，过期和取消的预览不能发送。普通输入框不承诺跨重启保存。 |
| 技能附件 | 两份项目技能名和附件相对路径完全相同。分别启用后通过 read_skill_file 读取各自的内容。把另一项目的选择编号带到当前项目不会发起请求。 |
| 交接和咨询 | 交接预览与回环收到的正文一致。勾选的文件仅带相对路径和状态，未附文件正文、草稿或历史。取消和部分交回不另发请求。并行咨询拒绝混入其他项目绑定的岗位，迟到的答复只进原对话的咨询记录。 |
| 审批 | 同名补丁同时等待，拒绝错用另一项目的操作或审批编号。只批准一边，核对两个工作树、两个源仓库和重启后的决定记录。 |
| 异常恢复 | 交接在途或等待补丁审批时关闭测试调度器，重启后旧批准失效。核实和归档不重发，不消费另一项目的待发消息。 |

Mac 使用 Computer Use 在两条对话中分别输入草稿，选择项目技能、查看完整交接请求、取消并切换。演示数据就绪后新增回环请求为 0。桌面自动化另行延迟发送并核实旧请求被拒。Mac 全量通过 1,224 项，跳过 8 项 Windows 专属测试。Windows x64 CI 通过 138 项 Node 检查和 7 项打包测试。两岗独立复核通过。

[首轮 Windows 运行](https://github.com/iquhe/corvix/actions/runs/52907697370)的窗口行为通过，但清理临时 Git 仓库时出现 EPERM。改由外层运行器在窗口退出后清理并检查目录已移除。[第二轮](https://github.com/iquhe/corvix/actions/runs/52908485759)停留在 MSI 安装步骤，原因未确认。相同提交完整复跑通过后取消该次挂起的运行。

以上只覆盖列出的本机路径。未检验外部供应商如何存储数据、真实模型、物理 Windows 设备或任意文件上传。复测使用隔离数据，构建后执行以下命令。给第二条命令追加 `--manual` 可切换草稿和取消交接预览。

```sh
node --test test/project-isolation.test.mjs
node scripts/start.cjs test/project-isolation.electron.cjs
```

<a id="a26-overview"></a>

## 在收件箱按项目定位协作任务

[#264](https://github.com/iquhe/corvix/issues/264) · [f760f18](https://github.com/iquhe/corvix/commit/f760f18d5adc8bf416c108a0f2b4ca2cff35d516) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52905205083) · [展开项目待办](../assets/desk-project-overview.png)

- 打开右侧「收件箱 → 项目」。同一任务有多个岗位时只计一次。优先处理等待批准的操作，待核实单列在异常中，其他待办归入待处理。待核实也属于「待我处理」，因此该页签的总数可能与“待处理”列的总和不同。
- 已完成、已关闭和主动终止的任务不计入。已验收后版本发生变化且调度器报告失败的任务仍显示在异常列。按来源区分同名项目，列表中的序号只用于本次区分。没有项目名的记录统一列为独立空间。
- 点击非零数字，单项直接进入原有收件箱定位流程，多项先原地展开，再选任务。切换期间仍核对任务和版本。工作台断连时入口禁用，查看或展开不会审批、重试或派发。编辑新协作计划时，先完成或取消当前表单。
- 在 Mac 隔离窗口用 Computer Use 从商城的两项待办选中订单导出，再点击门店的唯一待办。核对这两项同名任务、异常任务和执行中任务，检查新建草稿仍保留。独立调度器回环测试重开后将四个待核实岗位归入三项任务，逐岗核实并取消补验预览，未重复派发。
- Mac 全量通过 1,216 项，跳过 8 项 Windows 专属测试。Windows x64 CI 通过 130 项 Node 测试和 7 项打包检查。测试开发工程师和技术架构师分别独立复核通过。窗口样例使用合成数据，未使用真实用户项目、付费模型或实体 Windows 设备。异常按任务创建时间排列。缺少源目录身份的旧记录使用路径归组，可能与同项目的新记录分列。

构建后运行以下命令。给最后一条追加 `--manual` 可以手动操作演示窗口。

```sh
node --test test/project-overview.test.mjs test/inbox-progress.test.mjs test/task-inbox.test.mjs
node scripts/start.cjs test/inbox-progress.electron.cjs
node scripts/start.cjs test/project-overview.electron.cjs
```

<a id="a26-projects"></a>

## 同名协作任务与跨项目搜索

[#262](https://github.com/iquhe/corvix/issues/262) · [#263](https://github.com/iquhe/corvix/issues/263) · [c684e60](https://github.com/iquhe/corvix/commit/c684e60ee9abb424edc690750f197f6b09313513) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52902162171)

- [全局搜索](../assets/desk-project-search.png)中输入 `导出 架构`，区分商城和门店的两个“订单导出”。加入 `门店` 后仅保留对应任务，回车打开后核对需求。项目、标题和岗位的词序不限，关键词必须来自同一任务。直接匹配优先，共用 80 条上限。
- 在[收件箱](../assets/desk-project-inbox.png)选择商城的同名任务，核对显示内容和待办总数。标题不重复时保留原来的行高和信息。项目也同名时，显示足以区分的任务编号前缀。它用于查找和识别，实际跳转和批准仍绑定原任务。
- 在[资料库](../assets/desk-project-library.png)输入 `门店` 查看该项目的记录。输入 `商城 发票` 无结果，不能用另一个项目的发票记录拼接匹配。输入 `架构 #15c209b` 定位同名目录下的任务。项目短名取自已加载的源目录末段。此功能不索引父目录、完整路径、对话或任务正文。
- 本次只调整全局搜索、协作收件箱和资料库。任务中心内部搜索仍按标题和岗位查找。未更改工作流、权限、确认步骤、派发或计费。
- Mac Computer Use 在隔离的 Electron 客户端操作上述流程。任务、项目和选择回执均为合成样例。另用自动化脚本核对窄窗口、输入法组合态、跳转、草稿保留及无意外命令。没有实测 Windows 物理设备或真实模型。
- Mac 全量 1,209 项通过，8 项 Windows 专属跳过。Windows x64 运行器通过 123 项 Node 测试和 7 项打包检查。测试开发工程师和技术架构师独立复核通过。[首轮 Windows 运行](https://github.com/iquhe/corvix/actions/runs/52900894636)在 MSI 安装步骤未返回，已于相同提交完整复跑通过后取消。
- “独立空间”是没有可显示项目名时的提示，查找时使用标题、岗位或显示的短编号。任务列表重新排序或筛选不改变标记。新增、移除同名任务时请以当前显示为准。

复测时在构建后运行以下命令。加入 `--manual` 可手动操作同一份隔离演示数据。

```sh
node --test test/palette-search.test.mjs
node scripts/start.cjs test/palette-search.electron.cjs
node scripts/start.cjs test/palette-search.electron.cjs --projects
```

<a id="a25-search"></a>

## 按标题与岗位组合搜索协作任务

[#259](https://github.com/iquhe/corvix/issues/259) · [844351c](https://github.com/iquhe/corvix/commit/844351cd356e5b61ec7fc1af0ebfa219d57c6094) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52890519827) · [搜索截图](../assets/desk-search-roles.png)

Mac 全量 1,198 项通过，8 项 Windows 专用用例跳过。Windows 通过 107 项 Node 检查和 7 项打包测试。测试与架构独立复核均通过。

- 在全局搜索输入“导出 架构”，或按相反顺序输入。各词需在同一任务标题或其分配的岗位名称上命中。保留原有直接匹配顺序，按任务去重，共用 80 条上限。组合匹配只用已加载的任务队列，不查正文、路径或独立咨询。
- Mac Computer Use 在隔离工作台核对正反顺序、键盘和点击定位、成员入口、未分配岗位和空结果。原任务中心筛选隐藏目标时，显式跳转会解除筛选。编辑中的计划不会被该跳转丢弃。Electron 脚本另测窄窗口、长名称、输入法组合态回车和无额外命令。
- 任务中心的状态筛选挡住目标时，关键词也会重置。在同仓并行页选择任务后，需先退出该页面才会定位。搜索不会替你关闭正在查看的并行报告。
- 真实自研使用无远端的客户端副本，通过 Corvix 调度器走开发、并行只读复验和人工确认。开发 1 次、测试与架构各 1 次，均收到完整回复和退出回执。两岗核对同一版 v1.4。验收后重启仍为已完成，没有重复派发。维护者另补导航修复、界面提示和窗口回归。桌面样例与真实岗位运行分开记录。
- 构建后运行 `node --test test/palette-search.test.mjs` 和 `node scripts/start.cjs test/palette-search.electron.cjs`。桌面回归使用合成数据，不需要账号或模型。Windows x64 使用 GitHub 运行器，未覆盖实体机输入法候选选择。

<a id="a25-recovery"></a>

## 连续中断后如何补验

[#258](https://github.com/iquhe/corvix/issues/258) · [5792d20](https://github.com/iquhe/corvix/commit/5792d206ebcd1668e8ee4233cba2a14369e797a2) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52886855786) · [收件箱截图](../assets/desk-inbox-recovery.png)

最终回归包含长等待专项。Mac 通过 1,194 项 Node 测试，跳过 8 项 Windows 专项。Windows 通过 103 项 Node 测试和 7 项打包测试。测试与架构两岗均复核通过。

1. 在收件箱打开待核实的岗位。检查进程和子进程确实退出后，点「核实进程与磁盘」。结果未知时，先看原对话、文件和服务账单。
2. 回到同一任务，查看补验预览。核对岗位、版本和只读权限。原来通过的岗位在版本没变时无需重跑。取消不发请求，重新确认可能产生费用。

普通协作和工作流各连续中断两次。测试使用临时仓库和本机回环服务，对照操作编号、占用代次、已通过的结论和版本。两端每组都是 3 次初始任务请求加 2 次确认后的单岗补验。重开和过期批准没有增加请求。回环服务放行旧回复后，后续请求和看板均未混入旧结论。原连接可能已经关闭，无法据此判断服务端是否处理或计费。计数不含配置服务的固定检测样例。

另一次工作流在两次中断后继续等待第 5 次任务请求。每 30 秒查一次占用，直到 150 秒仍持有。macOS 约 180.13 秒、Windows x64 约 180.25 秒观察到超时退出。第 6 次请求在重新确认后才发出，最终人工验收并重开。双端测试中的重启指调度器重开。Mac 另用 Computer Use 核对单岗只读预览和取消，Windows 使用标准云运行器。未测试真实服务的迟到结算或整机断电。

**离线复现**　Windows 先执行 `node scripts/windows/build-host.cjs`。常规检查运行 `node --test test/inbox-progress-recovery.test.mjs`。要实等默认 180 秒超时，在本次命令的环境中设置 `CORVIX_TEST_LONG_RECOVERY=1`。按下节方法运行桌面测试。跨版本样本复用[既有升级检查](install-checklist.md)。

<a id="a25-inbox"></a>

## 收件箱中的并行复验

[#255](https://github.com/iquhe/corvix/issues/255) · [#256](https://github.com/iquhe/corvix/issues/256) · [桌面截图](../assets/desk-inbox-progress.png) · [9c80270](https://github.com/iquhe/corvix/commit/9c80270e66d08f1d98fe6a2eeca392167b769631) · [Windows 验证](https://github.com/iquhe/corvix/actions/runs/52881465825)

- 收件箱角标按任务计数。卡片上的数字只统计仍需核实进程的岗位，箭头沿用原有的审批或核实目标。不把历史轮次、其他节点和独立咨询当作本轮复验通过。
- 多个独立工作流节点的结果无法可靠归为同一批时，卡片保留原来的简要显示和跳转目标。
- Mac 使用 Computer Use 查看调度器重开后的三个离线任务。双岗中断时先定位测试岗，核实后箭头移到架构岗。两岗均确认退出后，原结果仍未知。其他两张卡片保留提问和通过结论，已通过的岗位不在补验预览名单中。四次人工核实前后，回环服务的任务请求均为九次。
- 构建并准备好 Electron 后，Windows 先运行 `node scripts/windows/build-host.cjs`。运行 `node --test test/inbox-progress.test.mjs` 和 `node scripts/start.cjs test/inbox-progress.electron.cjs`。Windows 工作流使用独立临时目录，在 Electron 退出后清理。
- macOS 的 1,191 项 Node 测试和 34 个 Electron 窗口脚本通过，跳过 8 项 Windows 专用用例。Windows x64 运行器的 100 项 Node 测试、7 项打包测试通过，另验证收件箱重开和 MSI 回滚。测试与架构两岗独立复核通过。客户端使用合成数据，未联调真实模型、生产凭据或计费。

<a id="claude-agent-teams"></a>

## Claude Agent Teams 可行性评估

[#252](https://github.com/iquhe/corvix/issues/252) · [技术方案](claude-agent-teams.md) · [设置截图](../assets/desk-claude-boundary.png) · [7d6549f](https://github.com/iquhe/corvix/commit/7d6549fee6d83459f860d94ef75420efea3bde3e) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52492531052)

- **决定**　暂缓开放。现有单次执行、复核和文字对话都用 `-p`，交互终端只管理本机程序。Corvix 无法从终端逐一确认队员的权限、支出、停止和版本归属。任务中心保留自己的审批与独立复核。
- **Mac**　Computer Use 操作隔离的实际客户端。工具列表仍只有四项，验证登录与取消预览均未启动终端。明确启动后，离线程序只收到一次启动，进程环境和会话设置均为 `0`。打印模拟完成、交付、通过、零金额和拒绝停止信号，终端仍在运行。手动结束后原进程消失，聊天仍待同意，任务中心和用量均为空。重开没有重派或自动恢复授权。
- **真实工具的限制**　Claude Code 2.1.351 使用临时目录、禁止网络和空输入，启动后出现欢迎及连接信息，因离线退出。没有发送问题或真实创建队友。没有核验组织策略、真实团队用量、分屏或远端停止。
- **离线复现**　安装依赖并准备 Electron 后，Windows 先运行 `node scripts/windows/build-host.cjs`。运行 `node --test --test-name-pattern="Agent Teams" test/terminal-chat.test.mjs test/usage.test.mjs`。Windows CI 的终端专项使用原生 EXE 替身。
- **结果**　Mac 全量 1,180 项通过、8 项 Windows 专项跳过，21 个 Electron 脚本通过。Windows x64 通过 79 项常规 Node 测试、10 项 ConPTY 测试和 7 项打包测试，另验证桌面重开、MSI 安装升级与回滚。测试与架构两岗独立复核通过。

<a id="interactive-terminal"></a>

## Git 项目内嵌交互终端

[#251](https://github.com/iquhe/corvix/issues/251) · [46a8207](https://github.com/iquhe/corvix/commit/46a820707b0e34377a903206134f63ec8f0685eb) · [Windows x64 CI](https://github.com/iquhe/corvix/actions/runs/52489088544)

- **入口**　在终端智能体中设置首选方式。新建普通 Git 对话，默认 CLI 只提供启动预览。取消后回到聊天，无新进程。手动打开需再次确认程序与工作树。验证旧批准、已作废的预览、错误会话号和变更的程序均不能启动原请求。
- **Mac 实际操作**　Computer Use 在 Apple 芯片 Mac 上打开隔离工作台和临时签名应用，使用中文项目名及带空格的可执行路径。确认真实 PTY 的中文输入和回显，多行粘贴取消、返回前取消退出、明确结束、应用关闭回收进程。聊天仍单独要求同意。使用本机离线程序验证，不把示例回复作为真实模型生成证据。
- **Windows**　标准 x64 运行器通过独立 ConPTY 进程和 Electron 工作台回归。早期子进程继承宿主管道，首次诊断显示输入、输出、错误三个流均非 TTY。调整启动信息后，三者均为 TTY，已收到首屏与键盘回执。确认中文回显、终端行列变化、停止、异常退出与调度连接断开后回收。
- **边界**　普通文件夹、历史、成员和团队任务没有本入口。程序使用自己的本机配置和权限，工作树不能限制其全部文件或网络访问。客户端未向真实模型发送消息，未验证真实订阅会话或 Windows 实体机上的输入法选词。Windows 测试包未做发行签名，Mac 测试包未提交 Apple 公证。Mac 上的 DeepSeek Harness 桌面版拒绝加载 `tui` 配置，继续保留其 ACP 文字入口。
- **修复复验**　Mac 上长粘贴时可继续回显。验证 4 KB 至接近 64 KB 输入、程序退出时排空尾部输出、终止同终端会话内的后台进程组。停用后恢复、换路径后改回和刷新均作废旧预览。Claude 改路径时清除默认开启 CLI 的偏好。手动破坏本地配置导致程序指纹缺失时，可能仍看到不可用提示，无法自动启动。
- **结果**　Mac 全量 1,177 项通过、8 项 Windows 专项跳过。21 个 Electron 脚本共运行 22 次，包含工作台重开。临时签名 DMG 构建、应用校验和随包终端回显通过。Windows 运行器通过 10 项 ConPTY 测试、77 项其他 Node 测试、7 项打包测试及 MSI 安装、覆盖升级、回滚与卸载保留数据。首次安装步骤停滞，采用相同提交的完整重跑结果。测试与架构独立复验均通过。
- **复现**　安装依赖与锁定的 Electron 后运行 `npm run build`。Windows 先运行 `node scripts/windows/build-host.cjs`。两端使用 `node --test test/interactive.test.mjs` 和 `node scripts/start.cjs test/interactive.electron.cjs --cx-test=desktop-localpty`，重复桌面测试时换一个空测试档名。
- [终端智能体设置](../assets/desk-pty-settings.png) · [终端实测](../assets/desk-pty-session.png)

<a id="terminal-chat"></a>

## DeepSeek Harness 与 Claude Code 多轮文字对话

[#249](https://github.com/iquhe/corvix/issues/249) · [#250](https://github.com/iquhe/corvix/issues/250) · [b417c9e](https://github.com/iquhe/corvix/commit/b417c9ece5b28c9800b5da0e3ff03732a4c6297a) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52478599186)

- **真实工具**　2026-12-29 在 macOS arm64 用 Computer Use 打开隔离的 Corvix。DeepSeek Harness 0.3.0-rc.2 桌面版自动发现后完成 ACP 协商，返回 `deepseek-official / deepseek-v4-flash`。仅在设置点连接时读取目录。Claude Code 2.1.351 未登录，点击验证后提示 `claude auth login`。禁网空目录中以空输入检查启动参数，进程正常退出。没有向这两款真实模型发送问题，没有验证上游生成和计费。
- **离线多轮**　用 Computer Use 选择同名模型中的 lab 服务，确认接收方后发送两轮。切换 Claude Code 的 sonnet 重新确认，首轮完成后重启，再问第二轮。检查替身实际收到的文字，第二轮只携带各自的首轮记录，四个空工作目录已清理。之前的回复保留原署名。另测慢响应时停止、提示结果未知、预览重试后取消。被中断的问题只发送了一次。
- **恢复与边界**　每轮启动独立进程，从本机历史恢复最近最多六轮已完成文字。不复用 CLI 原生会话，不自动重发。拒绝工具权限请求，未授权项目文件和命令能力。工具自身的本机权限依然适用。Windows 使用标准 x64 运行器和原生 EXE 替身，未在 Windows 物理设备上登录第三方账号。
- **回归**　Mac Node 1164 项通过、7 项跳过，20 个 Electron 脚本通过，含桌面重开。Windows Node 77 项、打包清单 7 项、安装升级回滚、停止与重开通过。Windows 跳过 1 项 macOS 进程组测试。首轮独立复核提出流式工具块漏拦、旧写权限对话跟随全局 Claude 后卡住及 Windows 入口不一致。修复后测试与架构两岗均复验通过。Mac 另用 Computer Use 复验拒绝流式工具、错误模型 ID、旧对话切换全局工具后正常发送。Windows 的路径别名测试模拟系统解析结果。两次早期运行在安装步骤停滞，原因未确认。上述结果来自同一修复提交使用原工作流的完整重跑。
- **复现**　Windows 先运行 `node scripts/windows/build-host.cjs`。两端可运行 `node --test test/terminal-chat.test.mjs test/acp.test.mjs`。Mac 另跑 `node --test test/ui-view.test.mjs`。运行 `npm run build` 后用 `node scripts/start.cjs test/desktop.smoke.cjs --cx-test=desktop-dialog` 验证桌面包资源识别，再用同一命令加 `--reopen` 重开。
- [真实目录](../assets/desk-terminal-discovery.png) · [离线设置](../assets/desk-terminal-multi.png) · [离线续聊](../assets/desk-terminal-chat.png)

<a id="acp"></a>

## Antigravity 项目文字对话与 ACP v1

[#247](https://github.com/iquhe/corvix/issues/247) · [#248](https://github.com/iquhe/corvix/issues/248) · [21c766d](https://github.com/iquhe/corvix/commit/21c766d2c378a69a73c204ef8c06462d577c7dd3) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52471221743)

- **真实联调**　2026-12-29 在 macOS arm64 首轮候选中使用已登录的 Antigravity CLI 1.6.5。Computer Use 打开隔离档与空项目，显式连接读取 8 个模型，确认接收方后仅发送一条合成问题给 `gemini-4-neon`。4.9 秒返回“山谷回声 248”。独立测试库仅一轮，收到结束回执，进程退出码为 0。没有测量到准确的 Token 用量和金额。修复后未重复消耗真实模型额度。[实机对话](../assets/desk-acp-chat.png)
- **离线验证**　两端使用固定替身验证握手、模型切换、单独授权、上下文范围、权限拒绝、取消、无回执退出和异常帧。用 `node --test test/acp.test.mjs` 复现。Windows 需先运行 `node scripts/windows/build-host.cjs`。Mac 另测首次入口、取消、重连后重新确认，取消重试后没有新增请求。
- **范围**　Windows 标准运行器采用原生 EXE 替身，没有在 Windows 11 物理设备或 Windows 的真实 Google 账号上验证。仅支持普通项目文字交流，不授予文件或终端能力，不能保证本机 CLI 和既有插件不具有其他权限。
- **异常恢复**　修复版在本机替身中验证接收方变更、首次或后续未派发消息重试、握手中关闭、取消超时及管道被孙进程占用。派发前失败时不将其误记为已发送。取消后若没有明确终态，保留结果未知，不自动重发。原生窗口另验了连接中退出和停止后的临时目录、测试进程及占用清理。

- **最终回归**　21c766d 通过 Mac 全量 1,154 项，跳过 6 项 Windows 专用测试。20 个 Electron 脚本通过，含同一档重开。标准 Windows Server 2025 x64 运行器通过 69 项 Node 测试（含 11 项 ACP）、7 项打包测试、安装升级回滚和两次桌面启动。测试开发与架构两岗在独立副本复验通过。真实问答发生在首轮 9420c41，最终修复只使用替身复验。

<a id="a24"></a>

## 终端智能体 · 统一配置和启停

[#245](https://github.com/iquhe/corvix/issues/245) · [#246](https://github.com/iquhe/corvix/issues/246) · [候选提交](https://github.com/iquhe/corvix/commit/f4cf81af658387baf72f6d054fee1a600feecdb9) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52465425120)

- **macOS arm64**　Computer Use 操作隔离的 Electron 窗口。通过首次使用入口检测两个本机替身。新增模型 ID 后刷新仍保留草稿，保存后可在执行者和成员表单中直接选择。取消文件浏览保留原路径。停用 Codex 后选择器隐藏该入口，重启再启用恢复之前的模型。同步核对首页、对话、任务和设置的字号及窄窗口布局。
- **Windows x64**　GitHub 标准 Windows Server 2025 运行器通过桌面新建和重开、原生安装器、手选中文路径、占用保护、停用跨重启、旧预览和主备路径测试。使用合成数据与替身，不代表 Windows 11 用户实机或真实工具账号验收。
- **回归反例**　变更或停用工具后，原协作及工作流派发预览立即撤销。无编号的历史对话不能运行已移出目录的旧程序。保存停用项保留其他工具检测状态。迟到的浏览结果不能覆盖新的模型草稿。
- **结果**　Mac 全量回归通过 1,142 项，跳过 6 项 Windows 专项。20 个 Electron 脚本通过，其中桌面入口另验一次重开。[Windows 初次运行](https://github.com/iquhe/corvix/actions/runs/52464042862)在安装阶段停滞，结果只采用同提交的完整重跑。58 项 Node 测试、7 项打包测试、MSI 安装升级及两次启动均通过。两位独立复核者对修复版均给出可合入结论。
- **复现**　构建后运行 `node --test test/terminal-agents.test.mjs`。Windows 先执行 `node scripts/windows/build-host.cjs`。用全新测试档先运行 `node scripts/start.cjs test/desktop.smoke.cjs --cx-test=desktop-a24`，再带 `--reopen` 重开同一档。
- **范围**　仅管理已支持的工具，未新增 ACP、交互式终端、自动安装、团队会话或真实模型调用。#46、#72 保留各自的兼容性与接入评估要求。旧版客户端无法识别停用标记，不要用旧版继续操作这份配置。

<a id="a23-msi"></a>

## Windows x64 安装器 · 开发预览

[#243](https://github.com/iquhe/corvix/issues/243) · [安装和构建说明](../../scripts/windows/README.md) · [签名预算](../../scripts/windows/signing.md) · [Windows CI](https://github.com/iquhe/corvix/actions/runs/52445107195)

本轮在 GitHub 托管的 Windows Server 2025 x64 上验收提交 `dca148c`。使用标准 Windows Installer，不要求在本机安装 Node.js 或 WiX 才能打开 MSI。

1. 从 `c5bfde4` 的真实应用重建测试基线，补入旧构建号和仅用于验收的旧版资源。分别放置同名程序和同名快捷方式，核对拒绝覆盖。首装核实当前用户产品号、唯一卸载项、桌面和开始菜单快捷方式。
2. 应用运行时拒绝升级和卸载，不强制退出。故障包在移除旧版后触发回滚，核对程序摘要、登记和原数据。正常升级移除过期资源，拒绝降级。
3. 从桌面入口启动，正常退出后卸载。核对安装器管理的程序和快捷方式已移除。保留测试库、数据位置登记、真实画布文档及用户自行放入的文件。通过 Shell 文件关联打开完整 MSI，确认安装并完成重装，再核对画布可读。
4. 未在 Windows 11 普通用户实体机上验证下载拦截、缩放、输入法与组织策略。本轮没有购买证书、签名、发布安装包或启用远程更新。截图来自 Windows 运行器上的隔离版「关于 Corvix」面板。

<a id="a23"></a>

## A23 · Windows 开发预览与 Mac 兼容性 · 2026-12-29

[#237](https://github.com/iquhe/corvix/issues/237) · [Windows 构建说明](../../scripts/windows/README.md) · [验收运行](https://github.com/iquhe/corvix/actions/runs/52431965551)

- Windows x64 使用 GitHub 标准运行器完成 50 项 Node 测试，固定提交 `9181c71`。离线用例涵盖工作树和目录权限边界、系统凭据、进程树、账号授权和项目对话。用测试档打开实际 Electron 工作台，保存两张卡片，重启核对内容和窄窗口。另从完整提交构建预览 ZIP、校验摘要、解压到含中文和空格的路径。两次启动 Corvix.exe 后检查窗口、调度器和数据登记。
- Apple 芯片 Mac 在独立测试档用 Computer Use 核对模型服务、版本入口和快捷键，创建带中文名称的画布并重开。通过本机 Node 回归 1132 项，另有 6 项 Windows 专用用例在 Mac 跳过。历史升级 11 项、打包回归 30 项、Electron 33 组窗口及 10 组扩展场景通过。本文与 README 图片来自 Mac 演示数据。
- Mac 的本机临时签名 DMG 与 Windows ZIP 均为 `200.5.16`，前者用 Computer Use 核对了构建号并接续测试库。账号与对话使用离线替身。Windows 测试只写入本轮随机凭据。未验证真实 Windows 11 用户电脑、生产账号或计费模型，未对外发包。Windows 签名、安装器、自动升级及卸载留给 [#243](https://github.com/iquhe/corvix/issues/243)。

<a id="a22-update"></a>

## 客户端更新 · 2026-12-29

[#230](https://github.com/iquhe/corvix/issues/230) · [接口约定](releases.md) · [标准窗口](../assets/desk-updates.png) · [小窗口](../assets/desk-updates-small.png)

固定代码 `3cb9682`，源码版本 `0.2.0-beta.1`。两个 Apple 芯片 Mac 隔离测试构建 `200.4.98` 和 `200.4.99` 均通过 Developer ID 签名、Apple 公证、凭证装订和 Gatekeeper 评估。只用于本机验证，截图使用模拟版本。

1. 用 Computer Use 在旧构建创建两个卡片并保存。稳定通道没有候选，内测通道能查到同版本的新构建。验证时关闭设置，重开后可继续安装。选择「稍后」没有换包。
2. 再次确认后通过真实调度器空闲检查、同卷交换和 Electron 重启。确认新进程自行启动后，在「关于 Corvix」核对构建号、内测通道及关闭的定期检查。重开画布看到原名称、两张卡片和已保存状态。画布摘要、数据库文件身份均一致，安装目录没有残留旧应用。
3. 在另一份隔离副本上交换后模拟重启请求同步抛错，原构建和原目录身份恢复。独立回归覆盖断网、异常跳转、摘要不符、取消、迟到回执、暂停、历史未知记录和运行中拒绝重启。

使用与签名包一致的运行代码和界面，在开发宿主将传输接到本机版本服务并指定隔离安装及重启路径。GitHub 发行元数据和下载源用本机样本，下载内容为实际公证包。未更新系统应用目录，未验证生产分发、跨机安装或操作系统提交重启后异步启动失败。未执行公开发布。

回归通过 1,125 项 Node 测试、11 项历史升级、29 项打包测试和 43 组 Electron 场景（含双尺寸更新面板）。发布脚本只做预览。

<a id="a22-notary"></a>

## macOS 正式签名与 Apple 公证 · 2026-12-28

[#226](https://github.com/iquhe/corvix/issues/226) · [#227](https://github.com/iquhe/corvix/issues/227) · [访达安装窗口](../assets/mac-install-notarized.png)

本轮使用 `f5771b4` 的 Apple 芯片内测构建 `104.5.11`。应用版本仍为 `0.1.4-rc.5`。请用完整文件名和装订后的 SHA-256 核对。

```text
fe4ae8e096238fe4042d9a359c0657de99a9011975bc76d134f20f421de40aaa  Corvix-104.5.11-f5771b4-arm64-notarized.dmg
```

- 主应用、辅助进程、嵌套代码和 DMG 均采用同一团队的 Developer ID Application 签名并带有安全时间戳。8 个可执行程序开启 Hardened Runtime，4 个 V8 进程只申请 JIT 权限。
- 只提交了一次签名 DMG。Apple 返回 Accepted，报告问题数为 0。核对提交编号和原始摘要后，在副本上装订并验证凭证。Gatekeeper 对最终映像和应用均返回 `accepted`、`Notarized Developer ID`。
- macOS 27.3 本机通过 Computer Use 核验访达、`/Applications/Corvix.app` 首次启动、模型设置入口、保存与重开。另从 `104.5.10` 备份在隔离目录建立画布，新版读取的两张卡片和一条连线未变，文件摘要及数据库标识一致。
- 维护者运行了 1,111 项 Node 回归、11 项历史升级检查、32 组 Electron 窗口及 10 项附加场景。两岗基于 `f5771b4` 独立离线复核通过，真实签名、公证和桌面操作由维护者核实。随后加固了回执重复执行、磁盘写满、验签与超时处理。维护者复跑 25 项打包测试并复查同一公证包，没有重复上传。
- 公开仓库只提供代码和验证记录。浏览器下载、带下载隔离标记的第二台 Mac、真实业务账号与回退由 [#229](https://github.com/iquhe/corvix/issues/229)、[#43](https://github.com/iquhe/corvix/issues/43) 和 [#48](https://github.com/iquhe/corvix/issues/48) 单独跟踪。

<a id="a22-install"></a>

## macOS 安装与旧版数据接续 · 2026-12-28

[#225](https://github.com/iquhe/corvix/issues/225) 和 [#228](https://github.com/iquhe/corvix/issues/228) 的安装候选为 `09248ea`，构建号 `104.5.10`。本机临时签名，Apple 芯片，macOS 27.3。应用版本仍为 `0.1.4-rc.5`。[访达安装窗口](../assets/mac-install.png) · [本地构建方法](../../scripts/macos/README.md)

- Computer Use 在访达将 Corvix 拖入「应用程序」，核对实际落盘的 349 个文件及链接与映像一致，严格签名校验通过。推出磁盘映像后，从 `/Applications/Corvix.app` 用隔离的用户目录启动。标准库、日志分别写入 Application Support 和 Logs，应用旁没有创建库。
- 用 `5302df8` 实际安装版建立两张卡片和一条连线。分别验证首次原位升级、换位置后的菜单接续和切回标准库。每次退出重开后核对画布。原文件校验值、目录及数据库标识不变。未提交工作树保留另由本机 Git 自动化覆盖。
- 订正首次初始化中断与并发竞态、旧库损坏检查、在途任务切换和映像内容校验。两岗独立复验通过。Node 测试 1,111 项、跨版本回归 11 项、Electron 窗口 32 组及附加场景 10 项、打包脚本测试 9 项通过。
- 未使用真实计费服务。Developer ID、Apple 公证、带下载隔离属性的第二台 Mac、真实钥匙串和回退均未验证。请保留 [#43](https://github.com/iquhe/corvix/issues/43) 和 [#48](https://github.com/iquhe/corvix/issues/48) 的独立验收。

<a id="a21-inbox-focus"></a>

## 收件箱待答复首屏与用量信息 · 2026-12-28

[#223](https://github.com/iquhe/corvix/issues/223) 的最终客户端验收版本为 `50ec9aa`。在 Corvix 隔离源码副本中实现当前提问定位。开发、测试、架构各运行一次，交付和两岗复验对应同一版本，人工验收后重开状态正常。

- 经收件箱分别打开普通协作和工作流。两类任务均包含三条验收条件、真实临时文件差异和双岗多行提问，分别用空稿和 840 字长稿在 720×520、1024×720、1280×810、1359×810、1360×810、1366×768、1440×900、1536×960 共测量 32 次。页面均未滚动，首屏可见提问、输入框和预览按钮，没有横向溢出。长文预览可取消，查看提问人对话后返回仍可继续编辑。普通打开任务没有强制滚动。
- 用本机模拟服务连续返回两次 HTTP 429，默认只展示次数和处理办法，展开仍有时间和脱敏明细。用量面板标明范围，金额未知时不推断为免费。助手梳理中断后，同窗口按请求编号找回原计划，重启后无匹配草稿时只打开核实入口。只查看不重发，也不会直接确认账单。
- Computer Use 操作真实 Mac 上的隔离窗口。八档尺寸、Tab 导航和组合输入事件另用 Electron 回放。测试和架构独立复验通过。Node 22.14 自动化 1,092 项、升级 11 项、桌面脚本 32 组及附加模式 10 项通过。未连接真实计费服务。

<a id="a21-first-use"></a>

## 首次配置和计划补岗 · 2026-12-28

[#222](https://github.com/iquhe/corvix/issues/222) 的模型服务、画布和成员都使用已有目录。客户端验收版本 `f2857f7`。

- 用 Corvix 在隔离源码副本开发共用模型表单的字段顺序。开发、测试和架构各执行一次。测试和架构在同一版本只读通过，人工确认后重启仍已验收。岗位运行使用已有 Codex 订阅。
- 用空档验证首页的两个设置入口和缺 CLI 的路径。回环服务保存时零请求，确认检测后收到三条样例。选择「用于当前对话」并确认接收方后输入框可用。全局执行者仍为 CLI，未发送真实项目内容。另核对重检、服务变更后旧快捷操作被拒绝。
- 从项目对话发起快速研发，补开发岗时复用项目和已选模型，默认只读。返回后需求保留，缺写入权限时提示原因。改选只读复核后不要求开发岗。画布入口优先显示媒体模型，窄屏首个对话模型输入框未被底栏遮挡。
- Computer Use 实机验收、Orca 测试与架构独立复验完成。Node 22.14 自动化 1,088 项、升级 11 项、桌面脚本 31 组及额外 10 个模式通过。模型接入使用本机替身，未验证真实账单、系统钥匙串和外部厂商。

<a id="a21-drafts"></a>

## 2026-12-28 · 切页后继续答复和编辑模板

[#221](https://github.com/iquhe/corvix/issues/221) 的最终客户端改动和回归基线为 `de5d8d1`。普通协作和模板任务各自保留输入。工作流的本批补充按节点与接收方隔离，提问和中断混合时仍可找回文字。窗口关闭后不会恢复这些临时草稿。

- 在真实客户端源码副本上，经项目对话发起研发计划。两轮开发和四次同版只读复验共六次 Codex 岗位运行。首次发现批准后过早清稿，返工后仍发现缺少有效结论和中断恢复的问题。工作流保留“已到返工上限”，重启没有新增派发。该次任务未通过人工验收。
- 维护者另行修复，按任务、轮次、交付版本、提问和接收方隔离。通过 Mac 上的 Computer Use 查看原对话、岗位对话和其他任务，取消预览并重新进入同一待答复项。原文仍可编辑，其他任务未带入这段文字，未新增请求。回环实验中无有效结论时仍可编辑，取得正式结论后正常结束。
- 将常规研发由五个节点改为六个，填写标题、需求和两条条件，先去成员页再返回计划，随后返回编辑再进入。表单和节点仍在，忽略未提交修改的授权没有恢复。截图采用隔离演示项目和示例目录。
- 维护者修订后的独立测试及架构复核通过。Node 22.14 下 1,086 项自动化、11 项升级、30 组桌面脚本与 10 个额外模式通过。真实自研运行与离线回归分开计数，未使用按量模型、积分或 Corvix 生产账号。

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
