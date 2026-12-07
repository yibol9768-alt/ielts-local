#!/bin/bash
# localapp: 在 macOS 上用用户提供的 dmg 或 .app 构建「雅思训练.app」。
# 用法: bash scripts/make-mac-app.sh <原版.dmg|原版.app> [--data <题库数据目录>] [--out <输出目录，默认 ~/Applications>]
# 需要: Node.js >= 22.12（第一次会在仓库目录执行 npm ci 装 @electron/asar）。
set -euo pipefail
SRC="${1:?用法: make-mac-app.sh <原版.dmg|原版.app> [--data <数据目录>] [--out <输出目录>]}"; shift
REPO="$(cd "$(dirname "$0")/.." && pwd)"
command -v node >/dev/null || { echo "需要先安装 Node.js（>= 22.12）"; exit 1; }
[ -d "$REPO/node_modules/@electron/asar" ] || (cd "$REPO" && npm ci --no-audit --no-fund)

MNT=""
cleanup() { [ -n "$MNT" ] && hdiutil detach "$MNT" >/dev/null 2>&1 || true; }
trap cleanup EXIT
case "$SRC" in
  *.dmg)
    MNT=$(mktemp -d)
    hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$SRC" >/dev/null
    APPS=("$MNT"/*.app)
    [ "${#APPS[@]}" -eq 1 ] && [ -d "${APPS[0]}" ] || { echo "原版磁盘映像中需要有一个 .app"; exit 1; }
    ORIG_APP="${APPS[0]}" ;;
  *.app|*.app/) ORIG_APP="$SRC" ;;
  *) echo "只支持 .dmg 或 .app"; exit 1 ;;
esac
node "$REPO/scripts/build.mjs" --app "$ORIG_APP" --out "$REPO/build"
bash "$REPO/build/payload/finalize-mac.sh" "$ORIG_APP" "$@"
