# macOS 构建、签名与 Apple 公证

使用 Apple 芯片 Mac、Xcode（含 Swift、notarytool 和 stapler）、Git、Node.js 22.14 或更高、npm 11 或更高和 Python 3.9 或更高。从干净的已提交工作树构建，在仓库根目录执行。构建不会自动上传，公证成功也不会自动对外发布。

## 环境准备

```sh
python3 -m venv .cache/dmg-tools
PYTHON=.cache/dmg-tools/bin/python
"$PYTHON" -m pip install --only-binary=:all: --require-hashes -r scripts/macos/requirements.txt
npm ci --ignore-scripts
npm run runtime
find "$HOME/Library/Caches/electron" -name 'electron-v*-darwin-arm64.zip'
```

首次安装工具、预热 npm 缓存和下载 Electron 需要联网。已有对应缓存可以复用。将 `ELECTRON_ZIP` 设置为与仓库锁定版本对应的 macOS arm64 原始归档绝对路径。脚本会核对摘要，并对从 HEAD 导出的干净源码执行离线安装和构建。

```sh
python3 -B -m unittest discover -s scripts/macos
node --test test/install-data.test.mjs test/runtime-isolation.test.mjs test/interactive.test.mjs
npm run build
node scripts/start.cjs test/interactive.electron.cjs --cx-test=desktop-terminal
```

终端用例使用独立测试档和离线交互程序。重复运行时请更换档名。开发启动时会编译 `.cache/CorvixTerminal`，打包时将同一来源的程序作为独立工具签入 `Contents/Helpers/CorvixTerminal`。核对长粘贴、缩放、退出后尾部输出和后台进程组回收。

## 选择构建模式

默认省略 `--build` 时，按完整历史的 `git rev-list --count HEAD` 生成三段构建号，首段从 200 起，后两段逢 100 进位。浅克隆不能自动编号。同一提交复用原编号。仅在兼容旧构建或隔离验收时显式指定 `--build "$BUILD"`。源码版本取自 package.json，须与锁文件一致，允许三段正式版、beta.N 或 rc.N。正式发包先核对上次发布的版本及构建号。默认输出目录 `release/` 可用 `--output` 指定。两个命令二选一。

**本机测试**仅使用临时签名。文件名以 `-local.dmg` 结尾，无法通过正式公证入口。不要把本机启动成功当成下载分发已通过。

```sh
"$PYTHON" -B scripts/macos/dmg.py --electron-zip "$ELECTRON_ZIP"
```

**正式签名**需有团队自己的 [Developer ID Application 证书和配对私钥](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)。Xcode 的 Apple Distribution 或 Apple Development 不能用于此流程。若由账户持有人在网页签发，在构建 Mac 的登录钥匙串生成 CSR，只上传 CSR，下载后在同一台 Mac 安装证书。不要将私钥、密码、证书、签名身份或钥匙串内容提交到仓库。

```sh
security find-identity -v -p codesigning
COMMIT=$(git rev-parse HEAD)
"$PYTHON" -B scripts/macos/dmg.py --signing developer-id --team "$TEAM_ID" \
  --electron-zip "$ELECTRON_ZIP"
```

`TEAM_ID` 为所选开发者团队的 10 位编号。若同一团队有多张证书，使用 `--identity` 指定其有效身份的 40 位十六进制指纹。找不到准确身份时会停止。私钥操作由 macOS 授权，签名时需要连接 Apple 时间戳服务。

仅装入运行代码、前端资源、最小清单、必要运行库、图标和第三方许可证。按从内到外的顺序签名。可执行程序启用 Hardened Runtime，只有运行 V8 的应用进程获得 JIT 权限。严格核验签名、团队、时间戳、运行权限、映像根目录、构建标记和拖放目标，挂载后逐项比对。生成的 `-signed.dmg` 是待公证的候选文件，尚不可直接作为发布包。

## 公证与装订

先按 [Apple 公证指南](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) 在本机为该团队建立专用钥匙串配置。`PROFILE` 只放配置名称。只在系统交互提示里输入 App 专用密码，不在命令行参数、聊天、脚本或日志里填写密码。

```sh
xcrun notarytool store-credentials "$PROFILE" --apple-id "$APPLE_ID" --team-id "$TEAM_ID"
```

确认文件名及 `shasum -a 256 "$DMG"` 结果，将候选文件路径赋给 `DMG`、核准的 64 位文件摘要赋给 `SHA256`。确保 `COMMIT` 仍是构建时的完整提交。得到上传授权后只执行一次 `submit`，它会将签名 DMG 交给 Apple，返回公证编号。该操作不向官网或 GitHub 发布文件。

```sh
"$PYTHON" -B scripts/macos/notarize.py submit "$DMG" --profile "$PROFILE" \
  --team "$TEAM_ID" --commit "$COMMIT" --sha256 "$SHA256"
```

保留原文件和同一目录下的 `.notary-<摘要>.json`。后续只用 `finish` 查询原编号。单次等待最多五分钟，超时后仍可执行同一条 `finish`。

```sh
"$PYTHON" -B scripts/macos/notarize.py finish "$DMG" --profile "$PROFILE" \
  --team "$TEAM_ID" --commit "$COMMIT" --sha256 "$SHA256"
```

- 请求回执丢失时不要改名、移动或重传。通过 `xcrun notarytool history --keychain-profile "$PROFILE"` 核实原编号，在 `finish` 命令末尾添加 `--recover-id "$JOB_ID"`。核对失败或送达情况不明时停止。
- 若 Apple 拒绝，可在本机用 `xcrun notarytool log "$JOB_ID" --keychain-profile "$PROFILE"` 查看问题。不要公开原始日志。修改构建后另行确认上传新候选包。
- 仅在 Apple 接受且日志编号、状态和原始文件摘要一致后，才会在副本上装订公证凭证、执行 `stapler validate`、Gatekeeper 映像和应用评估、签名与载荷核验。只有通过后才生成 `-notarized.dmg` 及其新摘要。装订会改变文件内容，请分发最终摘要。
- 重复收尾只核对最终文件与摘要，保留成功回执。同一候选文件的并发收尾会被拒绝。不同目录之间不会共享上传回执。候选包、回执和最终包都在私有构建目录保管；不要混入个人配置或认证信息。

## 真机复查

打开最终映像，检查图标、目标、箭头和底部提示。先确认没有未经授权替换的同名应用。安装并推出映像后，核对真实程序路径、签名与构建号。测试首次启动、保存、退出重开和旧库接续。保持系统保护。使用非计费的本机示例，不触发真实模型。

[另一台 Mac 的核查表](../../docs/product/install-checklist.md) 另列实际浏览器下载、首次系统确认、升级、兼容性和回退边界。

## 发布预览

仅使用最终装订后的 DMG 和相邻的 `.dmg.sha256`。将 `NOTES` 指向包含两种语言的 JSON 文件。说明使用简短纯文本，每种语言 1 至 10 条，每条最长 200 字。

```json
{"releaseNotes":["安装前核对运行中的任务。"],"releaseNotesEn":["Check for active tasks before installing."]}
```

```sh
"$PYTHON" -B scripts/macos/github_release.py "$FINAL_DMG" \
  --team "$TEAM_ID" --commit "$COMMIT" --notes "$NOTES"
```

默认在本机核对签名、公证、文件名、摘要和包内版本，打印完整标签、双语说明及登记用的元数据。此命令不会发布。标签形如 `v0.2.0-beta.1-build.200.5.10`，示例仅供说明。

收到针对本次对外发布的明确授权后，确认目标提交已合入并推送。在上述命令末尾增加 `--publish "$APPROVED_TAG"`，使用有权限的 GitHub CLI 身份操作。脚本检查同名标签及草稿，创建草稿并核对两份资产的名称、字节数、摘要和版本后才转为公开。内测标为预发布。若中途失败先查 GitHub 状态，禁止盲目重传、覆盖或直接公开残缺草稿。

另行确认后再在服务端登记版本。客户端与官网只消费[已批准的版本信息](../../docs/product/releases.md)。暂停分发不会撤回 GitHub 上已经公开的资产。
