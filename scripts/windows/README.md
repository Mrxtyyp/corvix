# Windows x64 开发预览

目标为 Windows 11 x64。验证入口见 [A23](https://github.com/iquhe/corvix/issues/237)、[Windows CI](../../.github/workflows/windows.yml) 和[双端验收记录](../../docs/product/acceptance.md#a23)。可构建当前用户 MSI 和便携 ZIP。两者都是未签名的本地开发预览，尚未公开分发。[签名方案与费用](signing.md)

## 从源码运行

准备 Git for Windows、Node.js 22.14 或更高版本、npm 11 和系统 .NET Framework 4.x。默认在 `%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319` 下调用 `csc.exe`。用普通用户身份打开 PowerShell，进入克隆的仓库根目录。首次安装及下载 Electron 需要网络。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run runtime
npm.cmd start
```

在「模型与工具」配置一次。选择原生 `.exe`，例如 `codex.exe`，放在绝对 PATH 目录或手选完整路径。不运行 `.cmd`、`.bat` 或 PowerShell 包装脚本。项目对话请先安装 Git。全局搜索为 Ctrl+K，收放列表为 Ctrl+B，画布撤销为 Ctrl+Z。菜单栏可按 Alt 显示。

## 验证

```powershell
node scripts/windows/build-host.cjs
node --test test/desktop-platform.test.mjs test/windows-host.test.mjs test/interactive.test.mjs
npm.cmd run build
$case = 'desktop-' + [guid]::NewGuid().ToString('N').Substring(0,12)
node scripts/start.cjs test/desktop.smoke.cjs "--cx-test=$case"
node scripts/start.cjs test/desktop.smoke.cjs "--cx-test=$case" --reopen
node scripts/start.cjs test/interactive.electron.cjs "--cx-test=$case-cli"
```

使用本机样本、临时工作树、合成凭据与离线 CLI 替身。`CorvixHost.exe` 包括 ConPTY 入口。核对三个标准流都连接到控制台、中文和窗口尺寸往返，并验证程序退出后 Job 中不再有测试进程。Windows 凭据用例会生成随机测试条目，先核对条目不存在，再写入、更新和删除，不需要用户密钥。窄窗口和重启测试使用独立测试档。`scripts/windows/check-package.ps1`、`check-dialog.ps1` 和 `check-installer.ps1` 只在一次性 Windows CI 中运行。测试会检查桌面入口、按当前用户安装、新旧构建替换、运行保护、回滚、同名文件保护和重装读取画布。仅短期保留没有个人资料的 Windows 版本页截图，不上传程序、测试库或 MSI。

## 双击安装和升级

1. 只用来源和摘要已核对的开发测试包。退出正在运行的 Corvix，双击 `Corvix-…-win32-x64-setup.msi`，确认安装。默认只为当前用户安装，桌面和开始菜单各有一个 Corvix 快捷方式。
2. 覆盖升级时先结束所有任务并退出 Corvix，再打开构建号更高的 MSI。无需先卸载。安装器不会主动强制关闭程序。请勿将 ZIP 版直接解压到 MSI 管理的目录。
3. 打开 Windows「设置 → 应用 → 已安装的应用」，选择 Corvix 并卸载。卸载会移除 MSI 登记的程序和快捷方式，保留本机用户数据、日志和凭据。若要在共享电脑上移交账号，请先在应用内退出登录并解除模型密钥绑定。
4. 双击受阻、无法核对发布者或系统拦截时停止操作并保留提示。请勿关闭系统保护。已经打开新版本数据库后不要强制回退旧版。

## 构建本地开发包

另需 Python 3.9 以上。MSI 在 Windows x64 上使用 WiX Toolset 3.14.1，设置 `WIX` 指向工具安装目录，包含 `bin\candle.exe` 和 `bin\light.exe`。当前 GitHub `windows-2025` 标准运行器已预装。WiX 3 已停止社区维护，正式分发前需重新评估工具链。使用完整历史的干净工作树。先完成依赖安装，让 npm 缓存具备离线重建所需内容。以下命令将官方 Electron 归档保存到忽略的缓存目录。如果首次下载已由 CI 指定缓存，可以直接使用该归档。

```powershell
$version = (Get-Content package.json -Raw | ConvertFrom-Json).devDependencies.electron
$file = "electron-v$version-win32-x64.zip"
New-Item -ItemType Directory -Force -Path .cache | Out-Null
Invoke-WebRequest "https://github.com/electron/electron/releases/download/v$version/$file" -OutFile ".cache\$file"
python -B -m unittest discover -s scripts/windows -v
python -B scripts/windows/package.py --electron-zip ".cache\$file" --msi
```

脚本从 HEAD 导出源码，离线重建，核对锁定运行时的 SHA-256 和应用清单，移除默认示例并检查压缩包。`--msi` 额外输出单文件安装器。省略该选项只构建 ZIP。两份产物及相邻的 `.msi.sha256` 和 `.zip.sha256` 写入 `release`，不覆盖同名文件。解压完整目录后打开 `Corvix\Corvix.exe`。遇到系统安全拦截请停止并记录提示。不要关闭保护或以管理员身份绕过。

## 数据和恢复

| 场景 | 位置和行为 |
| --- | --- |
| MSI 安装 | `%LOCALAPPDATA%\Programs\Corvix`，与数据目录分开。在客户端「关于 Corvix」查看应用版本和构建号，与 Windows 程序列表的三段构建号核对 |
| MSI 和 ZIP | 数据位于 `%LOCALAPPDATA%\Corvix\local`，日志位于 `%LOCALAPPDATA%\Corvix Logs` |
| 源码版 | 仓库下 `installs\CorvixData\development`，与预览版分开 |
| 账号及模型 | 只写当前 Windows 用户的凭据管理器。凭据库不可用时停止相关操作 |
| 切换预览版 | 先结束任务并退出，备份数据目录，保留原应用，解压到另一目录，重开核对画布和任务。不要在不同平台间复制含绝对路径的任务库 |
| 程序异常 | 保留应用版本、脱敏日志、现场和备份。无法核对数据库兼容性时不要用旧程序打开新库 |
| 清理 | 移走解压目录不会删除项目数据或凭据。账户与模型解绑请先在应用内完成 |

## 运行平台评估

承接 [#72](https://github.com/iquhe/corvix/issues/72)。两个系统共用任务库结构、消息协议、React 页面和输出解析，只分离操作系统相关部分。

| 能力 | macOS | Windows x64 |
| --- | --- | --- |
| 界面与存储 | 原生窗口按钮、Command、用户资源库 | 系统标题栏、Ctrl、本机应用数据 |
| Git 与工具 | 系统 Git、本机 CLI | Git for Windows、绝对目录内的原生 EXE |
| 任务退出 | 进程组与任务身份核对 | 先建立 Job Object，再启动执行进程。只停止本次持有句柄的任务，恢复时保留未知状态 |
| 凭据 | 登录钥匙串 | 通用凭据，限定当前用户与本机 |
| 分发 | Developer ID、Apple 公证和 DMG | 未签名 MSI 与 ZIP。实体机、签名、正式分发与在线升级见 [#243](https://github.com/iquhe/corvix/issues/243) |

正式分发前仍需在 Windows 11 实体机测试首次使用、缩放、输入法、停止与恢复、系统拦截、更新与卸载。Windows 预览版不会查询 Mac 的更新源。

## 维护者参考

工作流使用公开仓库的标准 Windows x64 运行器，不上传应用产物。参见 [GitHub 计费范围](https://docs.github.com/en/billing/concepts/product-billing/github-actions) 和 [GitHub 托管运行器规格](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)。

系统接入参考 [Windows Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects)、[Windows 通用凭据](https://learn.microsoft.com/en-us/windows/win32/api/wincred/ns-wincred-credentialw) 及 [Electron 应用分发](https://www.electronjs.org/docs/latest/tutorial/application-distribution)。原生进程仅支持可直接执行的 EXE。脱离应用管理的外部服务不属于任务进程树。
