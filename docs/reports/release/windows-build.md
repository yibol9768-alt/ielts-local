# 雅思训练 0.2.2 Windows x64 验收

测试机为 Windows 11 Enterprise LTSC Evaluation x64（内部版本 26100.1742）。最终候选从 0.2.2 前端修复后的源码构建。

## 安装包与来源

- NSIS 安装包为 151,075,147 字节，SHA-256 为 `7e503008f4c04f1296939dcd3f47929cde11dc2992364580a5e4ff803c7becb6`。Windows 虚拟机对下载的文件运行 `certutil -hashfile ... SHA256`，与 Linux 构建结果一致。最终安装器正常完成覆盖安装。 安装包（`localapp/dist-win/IELTS-Trainer-0.2.2-win-x64-setup.exe`） · 校验文件（`localapp/dist-win/IELTS-Trainer-0.2.2-win-x64-setup.exe.sha256`） · Windows 校验（`.qa/windows/shots/final-installer-hash.png`） · 安装完成（`.qa/windows/shots/final-installer-finish.png`）
- Electron 41.3.0 ZIP 通过固定 SHA-256 校验。71 个复用的运行时文件与官方 ZIP 对应条目逐字节一致。SQLite 原生模块与维护者发布的 `better-sqlite3-multiple-ciphers` v12.9.0 Electron ABI 145 Windows x64 模块逐字节一致。重新生成了应用启动器的图标和版本资源。安装器以当前用户权限安装。 构建脚本（`localapp/scripts/build-win.sh`） · 安装脚本（`localapp/scripts/windows-installer.nsi`） · [SQLite 模块发布](https://github.com/m4heshd/better-sqlite3-multiple-ciphers/releases/tag/v12.9.0)
- 类型检查、构建、NSIS 解包和包内逐文件比对均通过。扫描覆盖 125 个文件、395,182,713 字节，题库访问码、模型凭据、上游连接信息和原平台标识均零命中。Windows Defender 对最终安装包及安装后的应用目录作自定义扫描，两者均未发现威胁。上一轮 Defender 历史记录的路径是当时的 PowerShell 调试命令行。 Windows Defender 扫描（`.qa/windows/shots/final-defender-app.png`）
- 安装器没有 Authenticode 代码签名。测试安装包通过本机回环转发下载，普通浏览器下载的 SmartScreen 行为尚未验收。

## 已完成的功能验收

上一候选通过以下功能流程。最终候选使用同一个档案复验覆盖安装和本轮回归。

| 项目 | 结果 |
| --- | --- |
| 首次使用与题包 | 全新档案验码后安装六包，含受访问码保护的阅读、写作和听力包及核心词书 v6。另用标准开始菜单入口验证无码档案可读取公网公开题包目录。 首次引导（`.qa/windows/shots/03-welcome.png`） · 安装完成（`.qa/windows/shots/06-packs-installed.png`） · 公开目录（`.qa/windows/shots/18-default-public-catalog.png`） |
| 阅读与听力 | 各作答并交卷进入解析。听力的 MP3 解码、播放进度和复盘均通过。音频需有可用输出设备，虚拟机首轮没有音频端点。 阅读复盘（`.qa/windows/shots/08-reading-review.png`） · 听力播放（`.qa/windows/shots/09-listening-playing.png`） · 听力复盘（`.qa/windows/shots/10-listening-review.png`） |
| 背单词 | 完成一个学习组，新增词卡持久化。 词卡（`.qa/windows/shots/11-vocabulary-card.png`） · 结算（`.qa/windows/shots/12-vocabulary-complete.png`） |
| 口语 | 文字作答后跳到下一题，新题的作答框为空。 文字作答（`.qa/windows/shots/13-speaking-text.png`） |
| 学习计划与写作 | 生成并读取 56 天规则计划。提交 286 词 Task 2 作文，进入本地复盘。 学习计划（`.qa/windows/shots/14-study-plan.png`） · 写作复盘（`.qa/windows/shots/15-writing-submitted.png`） |

### 最终安装包复验

- Windows 安装后的 `resources/app.asar` 与最终安装器解包结果的 SHA-256 一致。覆盖安装前后，以应用接口读取的六个题包及启停状态、一个词卡、三条阅读听力作答记录、56 天计划任务的内容摘要逐项相同。 应用哈希（`.qa/windows/shots/final-asar-hash.png`） · 安装前（`.qa/windows/profile-before.log`） · 安装后（`.qa/windows/profile-after.log`）
- 写作暂停复验通过。连续 12 次 Tab 和 Shift+Tab 仍聚焦「点击继续」，暂停期间输入无效且交卷按钮禁用。用 Windows Enter 恢复后正常提交 286 词作文，进入本地复盘。 暂停页面（`.qa/windows/shots/final-new01-writing-pause.png`） · 复验日志（`.qa/windows/final-writing.log`）
- 只启用一个不齐 Part 的听力包，正常组卷返回缺题提示。失败后，按 Esc、点击关闭按钮和点遮罩三种路径均能退出；切换科目或组卷模式会清除旧错误。复验结束后恢复六个题包。 失败状态（`.qa/windows/shots/final-new05-compose-error.png`） · 切换模式（`.qa/windows/shots/final-new02-compose-error-cleared.png`） · 复验日志（`.qa/windows/final-compose.log`）

## 下载入口

Windows 下载路由及首页选择器补丁通过当前源站文件的试应用。应用到单独的测试站后，最终候选全量下载 SHA-256 一致，首尾 Range 数据与文件相同。无码返回 401、错码 403、预检 204、HEAD 200、缓存 304、未知文件 404、越界 416。原有 macOS 入口仍通过 HEAD 校验。 下载补丁（`reports/windows-build/download-entry.patch`） · Windows 清单（`reports/windows-build/latest-win-x64.json`） · 下载测试日志（`.qa/windows/final-download-test.log`）

## 复验命令

以下命令从项目目录运行。Windows 应用测试使用独立 QA 档案和本机回环调试转发。

```sh
systemd-run --user --scope -p MemoryMax=6G localapp/scripts/build-win.sh --version 0.2.2
node reports/windows-build/qa-win.mjs profile-snapshot
node reports/windows-build/qa-win.mjs writing
node reports/windows-build/qa-win.mjs compose-regression
node reports/windows-build/verify-download.mjs http://127.0.0.1:28494 "$PWD/localapp/dist-win/IELTS-Trainer-0.2.2-win-x64-setup.exe"
```
