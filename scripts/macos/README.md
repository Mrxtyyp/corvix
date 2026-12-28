# 构建 Apple 芯片 Mac 本地内测包

本工具仅构建 **ad hoc 临时签名、未经公证** 的 DMG，不执行上传、发布、证书申请或公证。签名完整性通过不代表 Gatekeeper 会接受下载的副本。遇到阻止时保留系统保护并记录提示。

## 准备

需要 Apple 芯片 Mac、Xcode（含 Swift 与命令行工具）、Git、Node.js 22.14 或更高、npm 11 或更高、Python 3.9 或更高。使用独立虚拟环境安装打包依赖，普通开发不需要它们。

在已提交且干净的仓库根目录执行。首次安装依赖、预热 npm 缓存及下载 Electron 需要联网。如果已经有缓存，跳过对应步骤。

```sh
python3 -m venv .cache/dmg-tools
.cache/dmg-tools/bin/python -m pip install --only-binary=:all: --require-hashes -r scripts/macos/requirements.txt
npm ci --ignore-scripts
npm run runtime
find "$HOME/Library/Caches/electron" -name 'electron-v*-darwin-arm64.zip'
```

## 打包及校验

为 `ELECTRON_ZIP` 指定与 `package.json` 锁定版本一致的原始压缩包绝对路径。每次交付使用新的三段数字构建号。示例中的 `104.5.10` 请按实际版本更换。

```sh
python3 -B scripts/macos/test_dmg.py
node --test test/install-data.test.mjs test/runtime-isolation.test.mjs
.cache/dmg-tools/bin/python -B scripts/macos/dmg.py --build 104.5.10 --electron-zip "$ELECTRON_ZIP"
(cd release && shasum -a 256 -c ./*.dmg.sha256)
```

脚本从 HEAD 归档提取源码，使用锁文件离线安装依赖并重新构建界面。Electron 原始归档按其 npm 包内的 SHA-256 清单核对。应用只收录运行模块、前端资源、最小应用清单，以及所需运行库、图标、许可证。打包前检查入口与资源，打包后只读挂载，检查拖放目标、布局、应用签名及全部普通文件和链接。构建失败不应将任何中间 DMG 当作交付包。

默认产物位于 `release/`，可用 `--output` 指定空目录。文件名包含构建号和短提交。`Contents/Info.plist` 内的 `CorvixCommit` 保留完整提交号。已存在的同名文件不会覆盖。仅向获准的测试人员分发已验证构建，不要提交产物、用户数据或凭据。

## 手工复查

1. 使用隔离的 macOS 用户或专用测试机。验收前确认目标位置没有未经授权替换的应用。打开 DMG，检查底部提示、左右图标、箭头及目标。拖动后推出磁盘映像，核对真实安装路径与提交号。
2. 检查 `~/Library/Application Support/Corvix/local` 和 `~/Library/Logs/Corvix/desktop.ndjson`。保存一张示例画布，完全退出再重开。不要发送请求或运行生成。
3. 用旧版的独立测试数据，分开检查原位更新和换位置后从菜单接续。先核对目录，切换只在正常退出时应用。不要移动旧工作树，不要编辑 `location.json` 或目录标记。
4. [另一台 Mac 的安装核查表](../../docs/product/install-checklist.md) 单列实际下载后的系统评估、升级、回退与未覆盖项。正式签名、公证和发布各自需要独立验收。
