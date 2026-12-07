# 0.2.4 热修版验收记录

**发布状态：暂停。** 按任务简报，备份主进程与 0.2.3 安装包内主进程的逐文件 SHA-256 必须一致。原始比对返回差异，已在组装前停止。

## 核验

从 `.` 前台执行：

```bash
mkdir -p .qa/release-024
linux-run/tools/node_modules/.bin/asar extract localapp/dist-mac/0.2.3-release/payload/app.asar .qa/release-024/baseline
(cd .qa/release-024/baseline/dist-electron/main && find . -type f -print0 | sort -z | xargs -0 sha256sum) > .qa/release-024/main-023.sha256
(cd jfxz-backup/ds-client-lowrisk‐20261207-041454 && find . -type f -print0 | sort -z | xargs -0 sha256sum) > .qa/release-024/main-backup.sha256
diff -u .qa/release-024/main-023.sha256 .qa/release-024/main-backup.sha256
```

解包成功。哈希比对退出码为 1。安装包侧有 27 个文件，备份侧有 36 个文件。26 个同路径文件的哈希一致。`trainerBridge.js` 的内容有一行差异，发布包将 `NEW_UI` 固定为 `true`，备份按环境变量判断。备份还多出 9 个文件，分别为旧入口 `index.js`、两份 API 文档、六个测试文件。

检查 `localapp/scripts/prepare-mac-release.mjs` 后确认，现有打包脚本会固定 `NEW_UI`，并移除上述旧入口、文档和测试目录。这些变换解释了本次观察到的差异。若发布验收允许以打包处理后的主进程为基准，需先明确这一比较口径。

证据：0.2.3 主进程哈希清单（`../.qa/release-024/main-023.sha256`）、备份主进程哈希清单（`../.qa/release-024/main-backup.sha256`）。

## 剩余工作

阶段目录组装、两平台构建和发布自检、虚拟机覆盖安装与冒烟、下载入口切换及本地和公网验证、源码和发布说明本地提交均未执行。本轮未修改应用源目录、虚拟机、下载入口或两份仓库。

截图及两包 SHA-256 尚无。发布结论：暂停发布。
