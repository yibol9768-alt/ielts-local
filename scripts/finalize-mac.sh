#!/bin/bash
# localapp: 在 Mac 上生成独立的「雅思训练.app」。
# 用法: bash finalize-mac.sh <底包.dmg|底包.app> [输出目录 | --out <目录>] [--data <目录>]
# 本脚本所在目录（payload）里需要有：app.asar、app.asar.unpacked/、asar-integrity.txt、local-data/（可选）。
# 只用 macOS 自带工具：hdiutil ditto PlistBuddy codesign xattr。不联网。
set -euo pipefail
SRC="${1:?用法: finalize-mac.sh <底包.dmg|底包.app> [输出目录 | --out <目录>] [--data <目录>]}"
shift
HERE="$(cd "$(dirname "$0")" && pwd)"
OUTDIR="$HOME/Applications"
DATA="$HERE/local-data"
if [[ $# -gt 0 && "$1" != -* ]]; then OUTDIR="$1"; shift; fi
while [[ $# -gt 0 ]]; do
  case "$1" in
    --out) OUTDIR="${2:?缺少输出目录}"; shift 2 ;;
    --data) DATA="${2:?缺少数据目录}"; shift 2
      [[ -f "$DATA/responses/index.jsonl" ]] || { echo "数据目录无效"; exit 1; } ;;
    *) echo "未知参数 $1"; exit 2 ;;
  esac
done
NEW_NAME="雅思训练"
BUNDLE_ID="com.local.jfxz.ielts"
VERSION=$(cat "$HERE/release-version.txt")
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "发布版本无效"; exit 1; }
APP="$OUTDIR/$NEW_NAME.app"
mkdir -p "$OUTDIR"
[ -f "$HERE/app.asar" ] && [ -d "$HERE/app.asar.unpacked" ] || { echo "payload 不完整"; exit 1; }
rm -rf "$APP"

# 1. 拷出原版 .app（用 ditto 保留符号链接和权限；不要用 Linux 上 7z 解出的目录）
case "$SRC" in
  *.dmg)
    MNT=$(mktemp -d)
    hdiutil attach -nobrowse -readonly -mountpoint "$MNT" "$SRC" >/dev/null
    trap 'hdiutil detach "$MNT" >/dev/null 2>&1 || true' EXIT
    APPS=("$MNT"/*.app)
    [ "${#APPS[@]}" -eq 1 ] && [ -d "${APPS[0]}" ] || { echo "原版磁盘映像中需要有一个 .app"; exit 1; }
    ditto "${APPS[0]}" "$APP"
    hdiutil detach "$MNT" >/dev/null ;;
  *.app) ditto "$SRC" "$APP" ;;
  *) echo "只支持 .dmg 或 .app"; exit 1 ;;
esac
R="$APP/Contents/Resources"
PL="$APP/Contents/Info.plist"
OLD_EXEC=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$PL")
OLD_ID=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$PL")

# 2. 替换应用载荷。官方 Electron 底包的默认应用用不到。
rm -rf "$R/app.asar" "$R/app.asar.unpacked" "$R/default_app.asar"
ditto "$HERE/app.asar" "$R/app.asar"
ditto "$HERE/app.asar.unpacked" "$R/app.asar.unpacked"
file "$R/app.asar.unpacked/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node"
# 自动更新配置已无用（主进程里已关），删掉避免误触
rm -f "$R/app-update.yml"

# 3. 随包数据 → Resources/local-data（app 优先读这里）
if [ -d "$DATA" ]; then
  rm -rf "$R/local-data"; ditto "$DATA" "$R/local-data"
  echo "local-data: $(du -sh "$R/local-data" | cut -f1)"
else
  rm -rf "$R/local-data"
  echo "未随包提供题库。可在应用中下载或导入题包。"
fi

# macOS 通过主可执行文件名匹配 Electron Helper，统一重命名并更新标识。
if [ "$OLD_EXEC" != "$NEW_NAME" ]; then
  mv "$APP/Contents/MacOS/$OLD_EXEC" "$APP/Contents/MacOS/$NEW_NAME"
fi
plutil -replace CFBundleExecutable -string "$NEW_NAME" "$PL"
for helper in "$APP/Contents/Frameworks/$OLD_EXEC Helper"*.app; do
  [ -d "$helper" ] || continue
  helper_plist="$helper/Contents/Info.plist"
  # 官方 Electron 的 Helper 省略此字段，系统默认使用 .app 的基名。
  helper_exec=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$helper_plist" 2>/dev/null || basename "$helper" .app)
  helper_id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$helper_plist")
  helper_name="$NEW_NAME${helper_exec#"$OLD_EXEC"}"
  if [ "$helper_exec" != "$helper_name" ]; then
    mv "$helper/Contents/MacOS/$helper_exec" "$helper/Contents/MacOS/$helper_name"
  fi
  plutil -replace CFBundleExecutable -string "$helper_name" "$helper_plist"
  plutil -replace CFBundleDisplayName -string "$helper_name" "$helper_plist"
  plutil -replace CFBundleName -string "$helper_name" "$helper_plist"
  plutil -replace CFBundleIdentifier -string "$BUNDLE_ID${helper_id#"$OLD_ID"}" "$helper_plist"
  plutil -replace CFBundleVersion -string "$VERSION" "$helper_plist"
  helper_dest="${helper%/*}/$helper_name.app"
  if [ "$helper" != "$helper_dest" ]; then
    mv "$helper" "$helper_dest"
  fi
done

# 保持独立的 macOS 标识，声明麦克风和相机用途。
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleName $NEW_NAME" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleName string $NEW_NAME" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName $NEW_NAME" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $NEW_NAME" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$PL"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $VERSION" "$PL"
/usr/libexec/PlistBuddy -c "Set :NSMicrophoneUsageDescription 用于口语练习录音" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :NSMicrophoneUsageDescription string 用于口语练习录音" "$PL"
/usr/libexec/PlistBuddy -c "Set :NSCameraUsageDescription 用于拍摄手写作文" "$PL" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :NSCameraUsageDescription string 用于拍摄手写作文" "$PL"
/usr/libexec/PlistBuddy -c "Delete :NSHumanReadableCopyright" "$PL" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$PL" 2>/dev/null || true   # 不再认领 xxgg:// 深链（避免和原版抢）
HASH=$(cat "$HERE/asar-integrity.txt")
[[ "$HASH" =~ ^[a-f0-9]{64}$ ]] || { echo "ASAR 完整性哈希无效"; exit 1; }
/usr/libexec/PlistBuddy -c "Delete :ElectronAsarIntegrity" "$PL" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :ElectronAsarIntegrity dict" "$PL"
/usr/libexec/PlistBuddy -c "Add :ElectronAsarIntegrity:Resources/app.asar dict" "$PL"
/usr/libexec/PlistBuddy -c "Add :ElectronAsarIntegrity:Resources/app.asar:algorithm string SHA256" "$PL"
/usr/libexec/PlistBuddy -c "Add :ElectronAsarIntegrity:Resources/app.asar:hash string $HASH" "$PL"
# 各语言的 InfoPlist.strings 里若有显示名，一并改掉
for f in "$R"/*.lproj/InfoPlist.strings; do
  [ -f "$f" ] || continue
  # 名称和权限文案由主 Info.plist 统一提供。
  rm "$f"
done

if [ -f "$HERE/icon-1024.png" ]; then
  ICON_TMP=$(mktemp -d)
  trap 'rm -rf "$ICON_TMP"' EXIT
  ICONSET="$ICON_TMP/app.iconset"
  mkdir "$ICONSET"
  for size in 16 32 128 256 512; do
    sips -z "$size" "$size" "$HERE/icon-1024.png" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
    double=$((size * 2))
    sips -z "$double" "$double" "$HERE/icon-1024.png" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
  done
  iconutil -c icns "$ICONSET" -o "$R/icon.icns"
else
  cp /System/Library/CoreServices/CoreTypes.bundle/Contents/Resources/GenericApplicationIcon.icns "$R/icon.icns"
  echo "未找到新版图标，暂用 macOS 通用应用图标。"
fi
plutil -replace CFBundleIconFile -string icon.icns "$PL"
rm -f "$R/electron.icns"

# 5. 去掉原签名与公证票据，ad-hoc 重签（不加 --options runtime，就不需要 JIT entitlements）
rm -rf "$APP/Contents/_CodeSignature" "$APP/Contents/CodeResources"
xattr -cr "$APP"
# 同时去掉 Mach-O 两个架构切片里的旧签名数据，再由 codesign 写入当前标识。
codesign --remove-signature "$APP/Contents/MacOS/$NEW_NAME"
for helper in "$APP/Contents/Frameworks/$NEW_NAME Helper"*.app; do
  [ -d "$helper" ] || continue
  helper_exec=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$helper/Contents/Info.plist")
  codesign --remove-signature "$helper/Contents/MacOS/$helper_exec"
done
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"

echo "完成: $APP"
echo "首次打开如被拦截：右键 → 打开，或 系统设置 → 隐私与安全性 → 仍要打开。"
