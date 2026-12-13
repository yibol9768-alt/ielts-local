# 雅思训练 / IELTS Trainer

雅思训练是一款面向 **macOS、Windows 与 Web 浏览器** 的雅思机考练习软件，**基础刷题、精读导出、FSRS 背词、错题本、全真模考成绩单与跨端云同步全部 ¥0 永久免费**；仅 AI 写作批改、口语点评、教练对话与拍照识题按 **DeepSeek API 成本价直供**（每日免费赠大额额度，新注册赠 7 天 Pro 体验）。

[官网主页](https://ielts.deepresearcharena.com) · [直接打开网页版](https://ielts.deepresearcharena.com/web/) · [AI 算力定价](https://ielts.deepresearcharena.com/pricing) · [下载安装](#下载) · [首次使用](#首次使用) · [升级](#升级) · [图文用户手册](docs/USER-GUIDE.md)

## 下载

前往 [GitHub Releases](https://github.com/yibol9768-alt/ielts-local/releases) 或 [官方网站](https://ielts.deepresearcharena.com)，最新版本 **0.4.0** 同时提供 macOS、Windows 安装包与免安装网页版。在发布条目的 **Assets** 中下载对应平台的安装包和 `.sha256` 校验文件，无需访问码。

| 平台 | 使用与安装方式 |
| --- | --- |
| **Web 网页版（手机 / 电脑免安装）** | 直接访问 [ielts.deepresearcharena.com/web/](https://ielts.deepresearcharena.com/web/) 注册即用，与桌面端共享账号与跨端云同步。 |
| **macOS（Intel 和 Apple 芯片）** | 下载 `*-mac-universal.dmg`，打开后把「雅思训练」拖进「应用程序」，再从 Finder 启动。[Mac 安装说明](docs/INSTALL-mac.md) |
| **Windows 11 x64** | 下载 `*-win-x64-setup.exe`，双击安装程序并按向导操作，装好后从开始菜单启动。安装程序只创建开始菜单快捷方式，需要桌面图标时把「IELTS Trainer」从开始菜单拖到桌面。出现 SmartScreen 提示时，按[Windows 安装说明](docs/INSTALL-win.md)操作。 |

题包发布在 GitHub Release。勾选要安装的题包后，软件的「下载中心」会自动从对应版本下载。[题包发布页](https://github.com/yibol9768-alt/ielts-local/releases/tag/packs-2026-12-07)

**版本更新记录：** [版本说明](docs/RELEASE-NOTES.md) · [全部版本与安装包](https://github.com/yibol9768-alt/ielts-local/releases)

## 首次使用

1. **免费注册 / 离线直接开刷。** 桌面端无需登录即可直接下载公开题包离线练习；使用手机号注册账号可解锁跨端云同步、每日免费 AI 额度（写作 3 / 对话 50 / 口语 10 / 识题 5）及新客 7 天 Pro 体验（每日 20/200/60/30）。老用户的旧访问码在设置中仍可一键绑定。
2. **下载题包。** 勾选想练的题包和词书，点「下载选中的题包」。题包从 GitHub 免费下载，连不上时会自动改用备用下载地址。等状态显示「已安装」，日后可在侧栏「下载中心」补装或更新。
3. **开始练习。** 从「题库」打开一篇阅读或听力，或从「写作」「口语」「单词」开始专项练习。想按备考目标安排每天的任务，可打开「学习计划」；需要更多 AI 算力可在应用内「AI 算力中心」自助选购永不过期加油包（¥9.9/500 点起）或冲刺畅享卡（¥19/30 天起），绝不自动续费。

## 升级

升级不需要先卸载旧版，直接覆盖安装即可，**已有学习数据会保留**。

1. **下载新版安装包。** 到 [GitHub Releases](https://github.com/yibol9768-alt/ielts-local/releases) 下载最新版本对应平台的安装包。
2. **覆盖安装。** macOS 打开 DMG 后把「雅思训练」拖进「应用程序」，提示时选「替换」；Windows 双击新版 `*-win-x64-setup.exe`，按向导装到原来的位置。
3. **打开即用。** 访问码、已下载的题包和词书、做题记录、写作草稿、单词进度、笔记和学习计划都保存在本机，升级后继续可用。

也可以让软件自己更新：联网时会自动检查新版本，在侧栏提示后点「更新」下载安装；界面小改动会在后台自动下好，下次启动生效。更新包先校验签名再安装，新界面启动失败会自动退回上一版。

应用和题包是分开更新的：应用版本见[版本说明](docs/RELEASE-NOTES.md)，题包有新版本时在侧栏「下载中心」更新，不需要重装应用。题包从 GitHub 免费下载，下载失败会自动改用备用下载地址。

## 功能亮点

| 学习计划 | 强弱项诊断 |
| --- | --- |
| ![今天的学习任务、进度和打卡](docs/images/study-today.webp) | ![听力与阅读各题型的正确率](docs/images/diagnosis.webp) |
| 按目标分、备考日期和每天可用时间排任务，练完自动打勾。 | 做完诊断后查看分项估分、题型正确率和专项练习建议。 |

| 阅读机考 | 听力机考 |
| --- | --- |
| ![阅读双栏卷面和底部题号](docs/images/reading.webp) | ![听力播放器与填空题](docs/images/listening.webp) |
| 支持计时、标注与复查标记，交卷后逐题看答案和原文定位，也可进「精读」逐句看译文、标生词和难句。 | 单篇练习或整套组卷，交卷后跟着原文时间轴回听、复读答案句。 |

| 写作与 AI 批改 | 口语话题与模考 |
| --- | --- |
| ![写作 AI 批改界面，使用示例分数及批注](docs/images/writing-feedback.webp) | ![口语 Part 1 话题列表](docs/images/speaking-topics.webp) |
| Task 1 和 Task 2 都能练。AI 可提供分项讲评、批注和估分，估分仅供参考。 | 练 Part 1–3，听考官朗读及示范，录音回放，或将资料包交给语音助手陪练。 |

| 题库与组卷 | 背单词 |
| --- | --- |
| ![题库中的随机组卷弹窗](docs/images/compose.webp) | ![单词首页的学习任务、词书和统计](docs/images/vocabulary.webp) |
| 按专辑找题，也可随机组卷或自行挑选各 Part。 | 按词书学新词，听英美发音、做拼写练习，按间隔安排复习。 |

## 常见问题

### Mac 提示无法验证开发者，怎么打开？

确认安装包来自上面的下载入口。尝试打开一次后，前往「系统设置 → 隐私与安全性」，找到「雅思训练」并点「仍要打开」，按系统提示确认。[Apple 支持](https://support.apple.com/zh-cn/102445)

### Windows 弹出 SmartScreen 提示，怎么办？

确认安装包来自发布入口或邀请方，并核对发布方提供的 SHA-256。若显示「Windows 已保护你的电脑」，可点「更多信息 → 仍要运行」。若设备策略未提供该按钮，请联系管理员。详细步骤和示意图见[Windows 安装说明](docs/INSTALL-win.md)。 [Microsoft SmartScreen 说明](https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation)

### 口语录不了音，在哪里开权限？

macOS 在「系统设置 → 隐私与安全性 → 麦克风」允许「雅思训练」。Windows 11 在「设置 → 隐私和安全性 → 麦克风」开启麦克风访问，并允许桌面应用访问。回到「口语」重试；若麦克风仍不可用，可以选择「文字作答」。[Apple 麦克风权限](https://support.apple.com/zh-cn/102071) · [Microsoft 麦克风权限](https://support.microsoft.com/en-us/windows/privacy/turn-on-app-permissions-for-your-microphone-in-windows)

### AI 怎么用？

联网后在「设置 → 题库源」填写访问码并保存。在「设置 → AI 助手」看到「已启用」后，可从读听解析的「问 AI」、写作复盘的「AI 改卷」、口语转写与评分或「学习计划 → 教练」进入。遇到限流可按界面提示稍后重试。

### 断网还能用什么？

已安装的题包和词书可离线使用。你可以读听作答、交卷、判分和复盘，进入精读看译文、标生词和难句，撰写并提交作文，查看口语题卡、听包内音频、录音回放或文字作答，也可以复习单词和查看本地学习计划。下载和更新题包、应用内 AI 批改和聊天、录音转写和手写稿识别需要联网。

## 隐私

题包、作答、写作草稿、练习记录、笔记、词书进度、学习计划和应用内 AI 对话历史保存在当前电脑上。启用内置 AI 并使用相关功能时，所需的题目、作答文字、录音或手写稿图片会通过 HTTPS 发给我们的题库服务处理。服务端日志不记录请求正文、作文、录音或图片，只记录时间、接口、用量、耗时及用于配额的请求来源摘要。口语资料包复制到外部语音应用后，由该应用按其隐私政策处理。

## 开源许可与第三方许可

公开仓库提供自研源码、构建补丁和文档。安装包与题包单独分发，第三方内容按各自的许可和授权使用。本仓库自主编写的代码采用 MIT 许可。[MIT 许可证](LICENSE)

| 来源 | 用途与许可 |
| --- | --- |
| Electron | 桌面运行时使用 MIT 许可。Chromium 等所带组件的声明随应用分发。[Electron 许可](https://github.com/electron/electron/blob/v41.3.0/LICENSE) |
| Kokoro-82M v1.0 | 用于生成词书及口语题包中的朗读音频。合成模型采用 Apache-2.0。[模型卡](https://huggingface.co/hexgrad/Kokoro-82M/blob/f3ff3571791e39611d31c381e3a41a3af07b4987/README.md) |
| ECDICT | 词书的部分词面、音标及词频等数据采用 MIT 许可。Copyright © 2025 Linwei。[ECDICT 许可](https://github.com/skywind3000/ECDICT/blob/39cfb9672c0906b63569e0453c2e6abfb9ab182a/LICENSE) |
| NAWL 1.2 / NGSL 1.2 | 学术词和基础词词表，作者为 Charles Browne、Brent Culligan、Joseph Phillips。词表摘录及改编保留 CC BY-SA 4.0。[NAWL 项目](https://www.newgeneralservicelist.com/new-academic-word-list) · [NGSL 项目](https://www.newgeneralservicelist.com/new-general-service-list) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| SANA-Sprint 0.6B | 用于生成部分词书插画。模型采用 Apache-2.0，所用 Gemma 文本编码器适用 Gemma 条款。[SANA-Sprint 模型卡](https://huggingface.co/Efficient-Large-Model/Sana_Sprint_0.6B_1024px_diffusers) · [Gemma 条款](https://gemma.ai/resources/terms/) |

词书题包附适用的来源、署名、许可原文及改编说明。

[macOS 源码构建](docs/BUILD-mac.md) · [题包格式](pack/SCHEMA.md) · [题包发布与回滚](docs/PACKS.md)
