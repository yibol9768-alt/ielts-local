# 雅思训练 0.2.2 Mac 发布验收

## 安装包

Mac 通用镜像 **IELTS-Trainer-0.2.2-mac-universal.dmg**，248,494,415 字节。SHA-256 为 `d1e036bbde49a731d7b0a7912b3426fca632743fdc18b8e2867b728d5e0ac7eb`。镜像、挂载后的应用和安装副本均通过完整性校验。安装副本的 ASAR 与 Linux 构建产物逐字节一致，包标识为 `com.local.jfxz.ielts`。 镜像（`localapp/dist-mac/0.2.2-release/signed/IELTS-Trainer-0.2.2-mac-universal.dmg`） · 校验文件（`localapp/dist-mac/0.2.2-release/signed/IELTS-Trainer-0.2.2-mac-universal.dmg.sha256`） · 镜像日志（`reports/release-022-mac/sign-image.log`） · 安装日志（`reports/release-022-mac/install.log`）

运行时来自官方 Electron 41.3.0 Intel 与 Apple 芯片 ZIP，两份 SQLite 模块来自官方 `better-sqlite3-multiple-ciphers` 12.9.0、Electron ABI 145 预构建。四份输入均按发布方 SHA-256 校验。Electron 和 Chromium 许可证随安装包附带，应用入口、框架和 SQLite 模块均有 `x86_64`、`arm64` 两个切片。安装副本通过 `codesign --verify --all-architectures --deep --strict`。Intel 虚拟机成功加载原生 SQLite 并读写学习档案。 [Electron 发布](https://github.com/electron/electron/releases/tag/v41.3.0) · [SQLite 模块发布](https://github.com/m4heshd/better-sqlite3-multiple-ciphers/releases/tag/v12.9.0) · 架构校验（`reports/release-022-mac/architectures.log`） · 签名脚本（`reports/release-022-mac/sign-image.sh`）

镜像没有内置题包。扫描安装后的 317 个文件共 548,832,769 字节，未发现密钥、访问码、模型连接信息或原平台标识。对 ASAR 内 93 个项目文件与原版两端包做哈希比对，文件完全相同的数量为 0。 构建日志（`reports/release-022-mac/build.log`） · 安装后扫描（`reports/release-022-mac/scan.log`）

## Intel Mac 虚拟机

环境为 macOS 13.7.8 Intel。用安装后的应用启动独立测试档案，复用另一份旧档案副本测升级。测试同时核对了应用关于窗口显示 0.2.2。 原生关于窗口（`reports/release-022-mac/macos-library-native.png`）

| 项目 | 结果 |
| --- | --- |
| 升级 | 0.2.1 到 0.2.2，56 天计划的任务标识、9 条做题记录、1 张词卡、2 条词书日志和 9 个已装包的校验摘要一致。 升级前（`reports/release-022-mac/baseline.log`） · 升级后（`reports/release-022-mac/upgrade.log`） |
| 首次使用 | 新档案从无访问码和计划开始，验证访问码后选装阅读 · 12 月高频 v2、入门模考 v2、口语 Part 1 v3、口语 Part 2&3 v3、核心词书 v6，规则模板生成 56 天计划。口语 Part 1 首次传输报网络错误，重试使用完整缓存并完成安装。 欢迎页（`reports/release-022-mac/welcome.png`） · 已装题包（`reports/release-022-mac/fresh-packs.png`） · 新计划（`reports/release-022-mac/fresh-plan.png`） · 结果（`reports/release-022-mac/first-run.log`） |
| 键盘 | 实际向虚拟机发送 Command+K，焦点进入题库搜索框，提示为 ⌘K。 |
| 组卷 | 只启用无听力卷的题包，听力组卷显示缺篇提示。切到阅读后提示消失。重新进入失败状态，分别用 Esc、关闭按钮、点遮罩三种方式返回题库。 复测日志（`reports/release-022-mac/compose.log`） |
| 断网 | 虚拟网卡关闭后宿主 SSH 不可达，应用开始和结束均报告离线。阅读正常交卷并查看解析。听力本地音频计时推进，并可交卷解析。 断网日志（`reports/release-022-mac/offline.log`） · 阅读解析（`reports/release-022-mac/reading-review.png`） · 听力解析（`reports/release-022-mac/listening-review.png`） |
| 口语 | 断网完成 10 题文字模考，完成后点击「上一题」，原题和对应文字回答都恢复。 回到上一题（`reports/release-022-mac/speaking-previous.png`） |
| 写作暂停 | 在断网作文卷面暂停，连续 12 次 Tab 和 Shift-Tab 都留在恢复键。无法把焦点移入作文框或交卷。恢复后，Esc 可取消提交确认，再提交测试作文可进复盘。 暂停（`reports/release-022-mac/paused-writing.png`） · 复盘（`reports/release-022-mac/writing-review.png`） |
| 真实 AI 写作改卷 | 当前已提交测试作文。等待新加坡时间 19:30 的可执行时段。 |

镜像使用 ad-hoc 签名。Apple 芯片实体 Mac 的运行与从网络下载后的 Gatekeeper 行为仍未实测。
