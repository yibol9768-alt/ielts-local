# 雅思训练 0.2.2 验收记录

## 修复与离线复测

- 写作暂停时，作文框和交卷控件退出焦点顺序。12 次 Tab／Shift-Tab 后焦点仍在「点击继续」，输入内容和计时均保持。按空格继续后可正常交卷。
- 听力组卷缺 Part 时，切换科目或组卷模式会清除旧提示。Esc、遮罩和右上角关闭按钮均能关闭弹窗。
- Linux 题库显示 Ctrl+K，按键可聚焦搜索框。口语完成后点上一题会回到对应题目。
- 写作估分 7.5、接口范围 4–9 的样本显示「大致 6.5–8.5」。小窗布局及写作提交、改卷按钮和失败重试的回归测试共 68 项通过。
- 学习计划的空卷诊断、旧版复盘进度撤回、限定日期范围的计划调整均通过单元测试。使用留存的旧题包跑完 30 天模拟、策略校验、诊断、Electron IPC 和麦克风权限逻辑。

五项回归脚本（`.qa/release-022/regression.mjs`） · 窗口与写作回归（`.qa/release-022/window-writing-regression.log`） · 计划集成测试（`.qa/release-022/coach-integration.log`）

## 题包

31 个更新题包已上线。断网升级覆盖 FSRS 卡片和复习日志、生词本、打卡、口语记录、读听作答、写作交卷和复盘笔记。 [题包勘误与升级报告](../content/content-fix.md)

## 安装包

| 平台 | 体积 | SHA-256 |
| --- | ---: | --- |
| macOS 通用版 | 248,494,415 字节 | `d1e036bbde49a731d7b0a7912b3426fca632743fdc18b8e2867b728d5e0ac7eb` |
| Windows x64 | 151,075,147 字节 | `7e503008f4c04f1296939dcd3f47929cde11dc2992364580a5e4ff803c7becb6` |

- Mac 镜像内应用的严格签名检查通过，包含 Intel 和 Apple 芯片两个切片。安装包使用 Electron 41.3.0 与 SQLite ABI 145 的官方发行文件，带运行时许可说明。安装后扫描了 317 个文件，凭据、模型地址和旧品牌均零命中。
- Windows 11 x64 虚拟机完成安装。虚拟机内的安装文件 SHA-256 与构建机一致。Microsoft Defender 扫描安装程序及安装目录，未发现威胁。
- 两台虚拟机均完成覆盖安装测试，保留既有题包、练习、词卡和学习计划。Mac 安装版在虚拟网卡断开时走通读听作答与解析、口语文字作答、写作暂停和交卷。Windows 安装版复验写作暂停与组卷失败弹窗。 [Mac 虚拟机验收](release-022-mac.md) · [Windows 虚拟机验收](windows-build.md)
- 两个平台的题库站下载入口已在隔离服务中验收。无码返回 401，正确码可读取清单和文件，首尾分段数据与本地文件一致。Windows 全量下载 SHA-256 一致。

Mac 镜像（`localapp/dist-mac/0.2.2-release/signed/IELTS-Trainer-0.2.2-mac-universal.dmg`） · Windows 安装程序（`localapp/dist-win/IELTS-Trainer-0.2.2-win-x64-setup.exe`） · 安装包清单（`repo-data/manifest/app-0.2.2/summary.json`）

## 源码

公开仓库候选源码从校验过的输入重建，文件树哈希一致。源码重建产物与 Mac、Windows 安装包的 65 个前端文件和 27 个主进程／预加载文件逐文件 SHA-256 一致。公开源码与历史扫描共检查 163 个候选文件，未发现私有凭据、原版题库或品牌泄漏。 源码重建日志（`.qa/release-022/source-build-final.log`） · 内容扫描（`.qa/release-022/source-gate-commit.log`）

## 双端真实 AI 复测

macOS 13.7.8 Intel 和 Windows 11 x64 虚拟机均运行已安装的 0.2.2。验收档案改用生产题库源 `https://ielts.deepresearcharena.com`，使用原有访问码。两篇已交卷的 Task 2 作文各有 286 词，正文 SHA-256 相同。每端从复盘页发起一次改卷，再从「教练」发出一次聊天。生产网关记录两次写作请求和两次聊天请求，四项生成请求依次完成。 网关记录（`reports/release-022-final/gateway-ai.log`）

| 平台 | 估分与范围 | 讲评和批注 | 教练聊天 |
| --- | --- | --- | --- |
| macOS | 7.5，大致 6.5–8.5 | 四项讲评和 15 处批注，点击首条批注高亮原文。任务回应误报篇幅不足。 估分和讲评（`reports/release-022-final/mac-writing-score.png`） · 批注联动（`reports/release-022-final/mac-writing-annotations.png`） | 收到三步复盘建议并确认对话已保存。 截图（`reports/release-022-final/mac-coach-chat.png`） |
| Windows | 7.5，大致 6.5–8.5 | 四项讲评和 15 处批注，点击首条批注高亮原文。 估分和讲评（`reports/release-022-final/windows-writing-score.png`） · 批注联动（`reports/release-022-final/windows-writing-annotations.png`） | 收到三步复盘建议并确认对话已保存。 截图（`reports/release-022-final/windows-coach-chat.png`） |

**待修问题。** Mac 这次「任务回应」讲评称「篇幅明显不足250词」，并建议将全文补到 250 词。界面与按评分端规则重算均为 286 词。这条评语把错误的字数判断列为分数受限的原因，所以讲评内容验收未通过。 字数核对（`reports/release-022-final/mac-feedback-word-count.log`）

前台执行 `node reports/release-022-final/verify-vm-ai.mjs mac` 和 `node reports/release-022-final/verify-vm-ai.mjs windows`。Mac 改卷已成功，脚本首轮把日志状态期望值误写成小写 `ok`，断言停在聊天前。改用实际状态 `OK` 后，以 `node reports/release-022-final/verify-vm-ai.mjs mac --verify-saved` 检查已保存结果并完成聊天，未重复提交改卷。 Mac 首轮（`reports/release-022-final/mac-ai.log`） · Mac 续测（`reports/release-022-final/mac-ai-resume.log`） · Windows 日志（`reports/release-022-final/windows-ai.log`）

## 生产下载入口

已将隔离服务验收过的路由和首页部署到生产，放入 0.2.2 的 `.dmg`、`.exe`、两份 `.sha256` 和对应清单 `latest.json`、`latest-win-x64.json`。`bankserver.service` 已重启并处于 `active`。首页下载选择器提供 macOS 通用版和 Windows x64。旧清单中的 0.2.1、0.2.0、0.1.0 下载均通过 HEAD 200 检查，旧安装包文件全部保留。 [生产首页](https://ielts.deepresearcharena.com/)

| 路径 | 401／403／200 | Range 206 | 文件内容 |
| --- | --- | --- | --- |
| 本机 `http://127.0.0.1:18780` | 两端清单和安装文件的无码、错码、正确码均符合预期 | 两个安装包首尾各 64 字节和 `Content-Range` 一致 | 两包全量下载的字节数与 SHA-256 一致 |
| 公网 | 两端清单和安装文件的无码、错码、正确码均符合预期 | 两个安装包首尾各 64 字节和 `Content-Range` 一致 | 两包 GET 200 的长度和实际读取的前 64 KiB 均与生产文件一致 |

前台执行 `systemd-run --user --scope -p MemoryMax=6G bash reports/release-022-final/deploy-downloads.sh`，最终退出码为 0。前几次尝试先后遇到重启后的瞬时断连、Cloudflare 对 Python 默认 User-Agent 返回 403，以及公网全量传输较慢。每次回滚后重新部署。最终脚本等待服务就绪，使用项目验收 User-Agent，对公网核验 HTTP 200、文件开头及首尾 Range。 部署脚本（`reports/release-022-final/deploy-downloads.sh`） · 验证脚本（`reports/release-022-final/verify-downloads.py`） · 生产验收日志（`reports/release-022-final/production-downloads.log`）

## 虚拟机关机

前台运行 `python3 reports/release-022-final/powerdown.py`，两端均收到 QMP `system_powerdown` 及 `POWERDOWN` 事件。Windows 约 80 秒后发出 `guest-shutdown`。Mac 发出电源事件后仍停在桌面，改从系统菜单关机，退出阻塞关机的 Voice Memos 后再次确认，收到 `guest-shutdown`。两台 QEMU 进程和 QMP 套接字均已退出。 关机日志（`reports/release-022-final/powerdown.log`） · Windows 关机画面（`reports/release-022-final/windows-power-check.png`）

发布验收待修正 Mac 写作讲评中的字数误报。
