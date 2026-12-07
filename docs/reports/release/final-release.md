# 雅思训练 0.2.0 Mac 发布验收

## 交付

- Mac 通用安装镜像为 `IELTS-Trainer-0.2.0-mac-universal.dmg`，245,665,419 字节。SHA-256 为 `2c2c91bb39a280d05599d3747e64074f265f0270913a1431186737be42fd1914`。镜像内的应用和 SQLite 模块都含 `x86_64`、`arm64`。`hdiutil verify` 和 `codesign --verify --deep --strict` 均通过。虚拟机保留从最终镜像安装的应用，路径为 `~/jfxz-mac-final/release-020-clean/installed/雅思训练.app`。 安装镜像（`localapp/dist-mac/0.2.0-release/signed/IELTS-Trainer-0.2.0-mac-universal.dmg`） · 校验文件（`localapp/dist-mac/0.2.0-release/signed/IELTS-Trainer-0.2.0-mac-universal.dmg.sha256`） · 安装日志（`reports/final-release/mac-clean-install.log`）
- 主进程为可信的应用页面提供 `trainer.speaking.openMicrophoneSettings()`。在 Mac 上打开系统的麦克风隐私页，其他平台返回不支持。Mac 发布载荷使用自研前端及主进程入口。应用、前端 About 和安装镜像统一为 0.2.0。
- 打包复测发现新版主进程缺少 Mac 的标题栏颜色兼容接口，现已补上。整包扫描还在部分 Intel 可执行文件的旧签名里发现原标识。构建现在会先移除原签名，再对通用应用及 Helper 重签。最终扫描覆盖 329 个文件、529,950,563 字节。模型连接信息、密钥、访问码、旧品牌及第三方来源标签均为零命中。 打包日志（`reports/final-release/mac-clean-build.log`） · 扫描日志（`reports/final-release/clean-bundle-scan.log`）
- 题库站的 `/v1/app/latest.json` 已指向 0.2.0，0.1.0 文件和旧下载链接保留。测试环境与部署后的源站均通过整镜像 SHA-256。公网验证含缺码 401、错码 403、HEAD 200、首尾 Range 206、越界 416、条件请求 304、旧版 200、未知文件 404。 源站结果（`reports/final-release/download-origin.log`） · 公网结果（`reports/final-release/download-public.log`）
- 更新了面向用户的安装说明和版本说明。GitHub Release 交由主会话发布。 [安装说明](../../../docs/INSTALL-mac.md) · [发布说明](../../../docs/RELEASE-NOTES.md)

## Mac 虚拟机前台验收

环境为 macOS 13.7.8 Intel，使用从空目录起步的单独应用档案。复测沿用同一档案，最终签名修复后从镜像安装并再次启动。题包下载走同一生产源站的 SSH 转发，AI 走生产网关，验收转发至多允许四个并发模型请求。系统音频由 VirtIO 转接，宿主录音的 dBFS 以整段采集计算。

| 项目 | 结果与证据 |
| --- | --- |
| 首次启动与一键下载 | 欢迎页访问码以掩码输入。保留指定的一份听力子包和两份阅读包，一次提交九项下载。安装了口语 Part 1 v3、Part 2&3 v2、写作两包 v2、听力 1/9、两份阅读、核心词书 v4 和公开入门模考。测试转发一度关闭，听力从 196,889,899 字节续传并校验安装成功。 欢迎页（`frontend/screens/release-01-welcome.png`） · 已安装（`frontend/screens/release-04-installed.png`） · 下载日志（`reports/final-release/onboard-resume.log`） |
| AI 和版本 | 内置 AI 显示「已启用」，生产网关的聊天、转写、视觉开关均可用。设置和 macOS 原生 About 均显示 0.2.0，原生 About 显示新图标。 AI 状态（`frontend/screens/release-18-ai-enabled.png`） · 应用内 About（`frontend/screens/release-19-about.png`） · 原生 About（`frontend/screens/release-19-native-about.png`） |
| 向导和入门诊断 | 阅读三 Part 各录入样本作答后提交整套，听力四 Part 以自动连播走一段后提交整套。两项均计入诊断，听力宿主录音 RMS 为 −25.6 dBFS。 向导（`frontend/screens/release-05-wizard.png`） · 阅读整套解析（`frontend/screens/release-07-reading-review.png`） · 听力连播（`frontend/screens/release-08-listening-autoplay.png`） · 诊断结果（`frontend/screens/release-09-diagnostic-results.png`） · 听力 WAV（`reports/final-release/listening.wav`） |
| AI 诊断、计划和自动打勾 | 生产网关返回 AI 解读和 56 天计划。今天页点击听力任务跳出卷面，交卷返回后自动打勾。 强弱项与解读（`frontend/screens/release-20-ai-diagnosis.png`） · 计划（`frontend/screens/release-21-ai-plan.png`） · 自动打勾（`frontend/screens/release-22-today-automatic-check.png`） |
| 教练与组卷 | 教练聊天返回调整建议。预览时版本未变，点击确认后计划更新，首七天各 25 分钟，聊天记录标记为已应用。随机组卷列出阅读 P1–P3，可进入卷面。 聊天（`frontend/screens/release-23-coach-chat.png`） · 调整完成（`frontend/screens/release-25-coach-adjust-applied.png`） · 随机组卷（`frontend/screens/release-26-random-composition-exam.png`） |
| 单词 | 核心词书打开 `hand` 并播放英音，宿主录音 RMS 为 −32.9 dBFS。 词卡（`frontend/screens/release-17-vocabulary-audio.png`） · 单词 WAV（`reports/final-release/vocabulary.wav`） |
| 口语 | 首次系统授权弹窗等待期间未开始计时。允许后录下宿主注入的英语，生产转写返回 *The library is open every day, I like to read books and learn new words.*。应用内回放本人录音和示范音频，宿主分别录到 −18.6 和 −22.9 dBFS。陪练提示词写入 Mac 剪贴板，原生设置接口打开了麦克风面板。 权限弹窗（`frontend/screens/release-11-microphone-native.png`） · 麦克风设置（`frontend/screens/release-16-microphone-settings.png`） · 转写（`frontend/screens/release-13-speaking-transcript.png`） · 本人回放（`frontend/screens/release-14-speaking-replay.png`） · 示范音频（`frontend/screens/release-15-speaking-sample.png`） · 复制（`frontend/screens/release-16-speaking-copy.png`） |
| 写作 | 在原创模考 Task 2 写作并交卷，生产 AI 界面显示估分 7.5、大致 7–8。写作 v2 两包已完成下载与校验，另从写作 Task 2 v2 包打开了参考范文。 作文（`frontend/screens/release-27-writing-task2.png`） · 估分和范围（`frontend/screens/release-28-writing-score-range.png`） · v2 写作参考（`frontend/screens/release-32-writing-v2-reference.png`） |
| 每日系统提醒 | 将提醒时间设为虚拟机当前时间约两分钟后。首次按 macOS 系统提示允许通知，「雅思训练 · 每日提醒」出现在通知中心，显示还有 2 项任务。从题库页点击通知，应用切到「今天」，测试读取到 `#/today`。 通知中心（`frontend/screens/release-29-notification-center.png`） · 点击后的今天页（`frontend/screens/release-29-notification-open-today.png`） · 日志（`reports/final-release/reminder.log`） |
| 断网 | 用 QMP 关闭虚拟网卡，确认宿主 SSH 无法进入虚拟机。原生窗口仍能打开已装阅读、作答、交卷并查看逐题解析，本次成绩为 1/13。点「问 AI」后提示“AI 暂时不可用”，并说明离线练习仍可用。恢复网卡后，回读到同一次作答，生产 AI 恢复可用。 断网解析（`frontend/screens/release-30-offline-review.png`） · 断网 AI 提示（`frontend/screens/release-31-offline-ai.png`） · 恢复日志（`reports/final-release/offline-return.log`） |

## 仓库同步

- `repo-public` 的交付提交为 `3df31d5`、`2182a93`，合计 101 个文件、增加 8,279 行、删除 925 行。同步 Vue 源码、自研主进程及 coach、AI、题包模块与补丁、Mac 构建脚本、图标及文档。清除了公开副本中过时的自定义 AI 配置组件。公开重建经原底包哈希、补丁还原哈希、Vue 类型检查和 ASAR 构建。 公开 diff（`reports/final-release/public-diff-stat.txt`） · 重建日志（`reports/final-release/public-rebuild.log`）
- `repo-data` 本地提交为 `a97be5f`，共 4 个文件、增加 88 行、删除 8 行。同步媒体下载限流、续跑统计与听写导出试跑脚本，并更新 README 中的产品名。导出脚本通过语法检查。 私有 diff（`reports/final-release/private-diff-stat.txt`）
- 两边提交前都通过现有泄密检查。实际密钥、访问码、导出 token 及客户端凭据均未命中。公开仓库内容检查为 162 个候选文件、零发现，和原安装包的文件哈希重叠为零。唯一超过文本重叠阈值的项目是 MIT 标准许可证文本。私有仓库内容检查为 14 个候选文件、零发现；旧 SHA-256 清单里的数字子串触发了手机号形态提示。两个仓库均为本地提交，未推送、未改写历史、未删分支。 泄密检查（`reports/final-release/repo-secrets.log`） · 公开内容检查（`reports/final-release/public-content.log`） · 版权重叠检查（`reports/final-release/public-overlap.log`） · 私有内容检查（`reports/final-release/private-content.log`）

## 复查命令

```bash
systemd-run --user --scope -p MemoryMax=6G bash localapp/scripts/build-mac.sh --no-data --out <载荷目录>
ssh -F ~/macvm/ssh/config macos-vm 'bash -s' < reports/final-release/install-dmg.sh
systemd-run --user --scope -p MemoryMax=6G node reports/final-release/qa-mac.mjs <步骤>
node reports/final-release/verify-download.mjs http://127.0.0.1:18780 <最终镜像> --full
node reports/final-release/verify-download.mjs https://ielts.deepresearcharena.com <最终镜像>
```

## 剩余范围

- 首次推荐实际默认勾选两份听力子包。验收按本任务要求保留了一份，再用单次点击触发下载。 推荐包选择（`frontend/screens/release-02-recommended.png`）
- 下载中的进度按已传字节计算，最后一个题包校验时可显示进度 100%、8/9 已安装。页面仍列出该包处于「校验中」。 原生窗口截图（`frontend/screens/release-00-native-window.png`）
- 虚拟机首次允许麦克风后，设备启动超过了最初设置的 15 秒等待时间。随后录音、转写和回放均成功，本人回放的峰值达到 0 dBFS。音频验收使用了虚拟机的 `--audio-buffer-size=4096` 参数。 录音复测日志（`reports/final-release/speaking-record-retry.log`）
- 当前核心词书为 v4。新配图批次质检未通过发布门槛，词书仍保留无图词卡基线。潦草手写、实体 Intel 和 Apple 芯片 Mac 的 Gatekeeper、音频与通知继续待测。 [词图质检](../content/writing-vocab-images.md#正式词书配图批次与-v5-发布判定)
