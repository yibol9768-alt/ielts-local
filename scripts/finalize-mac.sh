#!/bin/bash
# 在 Mac 上执行：把原版 .app 拷一份，换上本地版 app.asar，改名、改 Info.plist、ad-hoc 签名、去隔离属性。
# 原版 .app 不会被改动；生成的本地版可以与原版并存（不同 bundle id、不同用户数据目录、不认领 xxgg:// 深链）。
# 用法: bash finalize-mac.sh <原版 .dmg 或 原版 .app> [--data <题库数据目录>] [--out <输出目录，默认 ~/Applications>]
# 本脚本所在目录（build/payload）里需要有：app.asar、app.asar.unpacked/、asar-integrity.txt。
# 只用 macOS 自带工具：hdiutil ditto PlistBuddy plutil codesign xattr。不联网。
set -euo pipefail
SRC="${1:?用法: finalize-mac.sh <原版.dmg|原版.app> [--data <数据目录>] [--out <输出目录>]}"; shift
DATA=""; OUTDIR="$HOME/Applications"
while [ $# -gt 0 ]; do
  case "$1" in
    --data) DATA="$2"; shift 2;;
    --out) OUTDIR="$2"; shift 2;;
    *) echo "未知参数 $1"; exit 2;;
  esac
done
HERE="$(cd "$(dirname "$0")" && pwd)"
# localapp: Finder 与系统权限提示使用独立的产品名称和版本。
NEW_NAME="雅思训练"
BUNDLE_ID="com.local.jfxz.ielts"
VERSION="0.1.0"
APP="$OUTDIR/$NEW_NAME.app"
[ "$(uname)" = Darwin ] || { echo "finalize-mac.sh 只能在 macOS 上运行"; exit 1; }
[ -f "$HERE/app.asar" ] && [ -d "$HERE/app.asar.unpacked" ] && [ -f "$HERE/asar-integrity.txt" ] || { echo "payload 不完整（先运行 node scripts/build.mjs）"; exit 1; }
if [ -n "$DATA" ]; then [ -f "$DATA/responses/index.jsonl" ] || { echo "$DATA 不是题库数据目录（缺 responses/index.jsonl）"; exit 1; }; fi
mkdir -p "$OUTDIR"
rm -rf "$APP"

# 1. 拷出原版 .app（ditto 保留符号链接和权限）
MNT=""
cleanup() { [ -n "$MNT" ] && hdiutil detach "$MNT" >/dev/null 2>&1 || true; }
trap cleanup EXIT
case "$SRC" in
  *.dmg)
    MNT=$(mktemp -d)
    hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$SRC" >/dev/null
    APPS=("$MNT"/*.app)
    [ "${#APPS[@]}" -eq 1 ] && [ -d "${APPS[0]}" ] || { echo "原版磁盘映像中需要有一个 .app"; exit 1; }
    ditto "${APPS[0]}" "$APP" ;;
  *.app|*.app/) ditto "$SRC" "$APP" ;;
  *) echo "只支持 .dmg 或 .app"; exit 1 ;;
esac
R="$APP/Contents/Resources"
PL="$APP/Contents/Info.plist"

# 2. 换 asar（better-sqlite3 在 unpacked 里，就是原版的 universal .node）
rm -rf "$R/app.asar" "$R/app.asar.unpacked"
ditto "$HERE/app.asar" "$R/app.asar"
ditto "$HERE/app.asar.unpacked" "$R/app.asar.unpacked"
file "$R/app.asar.unpacked/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node"
rm -f "$R/app-update.yml"   # 自动更新已在主进程关闭，配置文件一并删掉

# 3. 题库数据：放进 Resources/local-data（app 优先读这里）
if [ -n "$DATA" ]; then
  echo "拷贝题库数据（可能要几分钟）…"
  rm -rf "$R/local-data"
  mkdir -p "$R/local-data"
  rsync -a --exclude 'answers/_submissions.jsonl' --exclude '*.part' --exclude '*.tmp' "$DATA/" "$R/local-data/"
  echo "local-data: $(du -sh "$R/local-data" | cut -f1)"
else
  echo "未随包提供题库。可在应用中下载或导入题包。"
fi

# 4. Info.plist：独立名称和 bundle id
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleName $NEW_NAME" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleName string $NEW_NAME" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $NEW_NAME" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $NEW_NAME" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $VERSION" "$PL"
/usr/libexec/PlistBuddy -c "Set :NSMicrophoneUsageDescription 用于口语练习录音" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :NSMicrophoneUsageDescription string 用于口语练习录音" "$PL"
/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$PL" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Set :ElectronAsarIntegrity:Resources/app.asar:hash $(cat "$HERE/asar-integrity.txt")" "$PL"
for f in "$R"/*.lproj/InfoPlist.strings; do
  [ -f "$f" ] || continue
  for name_key in CFBundleDisplayName CFBundleName; do
    plutil -replace "$name_key" -string "$NEW_NAME" "$f" 2>/dev/null || true
  done
  plutil -replace NSMicrophoneUsageDescription -string "用于口语练习录音" "$f" 2>/dev/null || true
done

# 5. 去掉原签名与公证票据，去隔离属性，ad-hoc 重签（不开 hardened runtime，不需要 entitlements）
rm -rf "$APP/Contents/_CodeSignature" "$APP/Contents/CodeResources"
xattr -cr "$APP"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true

echo "完成: $APP"
echo "首次打开如被拦截：右键 → 打开，或 系统设置 → 隐私与安全性 → 仍要打开。"
