#!/bin/sh
# 负责人自用 Alpha 的启动脚本：从源码启动本机工作台。
# 必须从终端启动：复核服务的三个环境变量要从当前终端继承，Finder 双击拿不到。
# 脚本不会打印任何环境变量的值。
set -eu
cd "$(dirname "$0")/.."

node -e '
  const [major, minor] = process.versions.node.split(".").map(Number)
  if (major < 22 || (major === 22 && minor < 14)) {
    console.error("需要 Node.js 22.14 或更高版本，当前是 " + process.versions.node)
    process.exit(1)
  }
'
if [ ! -d node_modules ]; then
  echo "首次使用请先运行：npm ci --ignore-scripts && npm run runtime"
  exit 1
fi
if [ ! -d node_modules/electron/dist/Electron.app ]; then
  echo "缺少 Electron 运行时，请先运行：npm run runtime"
  exit 1
fi

# 开发态把数据放在项目下的 installs/（不进 Git）。主进程启动时要求它已存在。
mkdir -p installs

missing=""
[ -n "${CORVIX_REVIEW_BASE_URL:-}" ] || missing="$missing CORVIX_REVIEW_BASE_URL"
[ -n "${CORVIX_REVIEW_API_KEY:-}" ] || missing="$missing CORVIX_REVIEW_API_KEY"
[ -n "${CORVIX_REVIEW_MODEL:-}" ] || missing="$missing CORVIX_REVIEW_MODEL"
if [ -n "$missing" ]; then
  echo "提示：没有设置$missing。独立复核暂时不可用，其余功能正常。"
fi

exec npm start
