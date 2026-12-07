# 雅思训练 0.2.4 热修版验收

## 载荷来源与构建

- 解出 0.2.3 Mac 安装载荷的 `app.asar`。按确认后的口径，在隔离目录调用 `prepareMacRelease` 处理备份，固定 `NEW_UI` 并移除旧入口、文档和测试文件。用 `find … -print0 | sort -z | xargs -0 sha256sum` 对备份和安装包逐文件生成清单，`diff -u` 退出码为 0，27 个文件全部一致。也核对了发布版 preload。 原版哈希（`.qa/release-024/main-023.sha256`） · 处理后哈希（`.qa/release-024/main-normalized.sha256`）
- 在 `.qa/release-024/stage` 使用经核验的 0.2.3 载荷和指定的 `localapp/app/ui` 快照。前台执行 `systemd-run --user --scope -p MemoryMax=6G bash localapp/scripts/build-mac.sh --no-data --out <Mac 输出目录>` 和对应的 `build-win.sh --out <Windows 输出目录>`，通过 `JFXZ_BUILD_APP_DIR` 和 `JFXZ_BUILD_UI_DIR` 指向阶段目录。解包后，两端主进程和 preload 与 0.2.3 逐字节一致，UI 与阶段快照逐字节一致。安装包版本为 0.2.4。指定快照的设置页另外显示编译时的「界面版本 0.2.0」。 载荷比对（`reports/release-024/payload-compare.log`）
- 两端构建脚本内置的 `localapp/scripts/release-smoke.mjs` 均通过。公开题包目录无需访问码时返回 200，仅列 24 个公开题包，属脚本提醒。Windows 安装器解包额外扫描 125 个文件，零命中。 Mac 自检（`reports/release-024/mac-release-smoke.json`） · Windows 自检（`reports/release-024/windows-release-smoke.json`）

## 公开源码

`repo-public` 本地提交 `2a16e94bba46c383e56713f1cd9e3b888d1ce4c9`，包含 32 个由 P0–P3 报告确认的精修和热修文件、0.2.4 版本及发布说明。口语文件和其他并行改动未纳入。使用公开仓库的 `node scripts/build.mjs --asar <本地原始载荷> --out <隔离输出目录>` 完成了类型检查和重新打包。公开仓库编译结果包含这次提交的源码范围，正式安装包直接使用指定的 UI 快照。 公开仓库重建（`reports/release-024/public-rebuild-summary.log`） · 候选源码构建（`reports/release-024/source-build.log`） · 扫描（`reports/release-024/source-scan.log`）

## 进行中的验收

Windows 初次启动后，客体已校验安装器哈希。覆盖安装期间 QEMU 因锁定内存分配失败退出。已用临时启动脚本去掉 `mem-lock=on` 后重试。Mac 构建客体已登录，通用镜像仍在封装。两平台覆盖安装、进度环和交卷等验证完成后，本记录会追加结果。
