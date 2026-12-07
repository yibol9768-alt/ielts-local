# 雅思训练 README 与用户手册交付

公开仓库本地提交为 `4854bac381fb0a00920634d89e3d5c289d444872`（`main`）。提交包含 4 份 Markdown 和 14 张截图，工作树干净，提交留在本地。

## 改动

- 将 [README](../../../README.md) 改为面向下载用户的首页，加入安装入口、首次使用三步、8 张功能截图、常见问题、隐私和许可。下载区把 Windows 用户从 Releases 引导到题库站的 Windows x64 入口。
- 新增 [用户手册](../../../docs/USER-GUIDE.md)，包括首次使用，以及学习计划、强弱项、题库与组卷、听力、阅读、写作与 AI 改卷、口语与 AI 陪练资料包、背单词、设置九个模块。每节有 1–2 张截图。
- 将原首页的源码构建和开发说明移到 [macOS 构建说明](../../../docs/BUILD-mac.md)，更新 [Mac 安装说明](../../../docs/INSTALL-mac.md) 的入口与文件名，兼容两个下载渠道的版本。
- 根据 [网关报告](../server/ai-gateway.md)、[0.2.2 验收记录](release-022.md)、[词书报告](../content/vocab.md)、[口语题包报告](../content/speaking-bank.md) 和 [词书配图报告](../content/writing-vocab-images.md) 核对隐私及许可。首页区分设备内保存的学习记录、在线处理所需的内容和服务端用量日志，列出 Electron、Kokoro、ECDICT、NAWL、NGSL 及生成插画所用模型的许可。

## 截图

14 张 WebP 共 897,490 字节，最大单张 173,746 字节。读、听、写题面与公开入门模考包 `bankserver/packs/starter-mock-1/2.ieltspack` 中的内容逐项核对。写作批改使用演示分数并在图注标明。欢迎页使用空白访问码输入框，设置图裁到 AI 状态卡片，去掉题库源地址、访问码栏和本地路径。

| 用途 | 原截图（`frontend/screens/`） | 发布路径 |
| --- | --- | --- |
| 首次使用 | `release-01-welcome.png` | welcome.webp（`docs/images/welcome.webp`） |
| 今日任务 | `coach-10-today-light.png` | study-today.webp（`docs/images/study-today.webp`） |
| 计划全貌 | `coach-61-mock-plan-light.png` | study-plan.webp（`docs/images/study-plan.webp`） |
| 强弱项 | `coach-diag-03-types-light.png` | diagnosis.webp（`docs/images/diagnosis.webp`） |
| 题库 | `final-tour-01-library-light.png` | library.webp（`docs/images/library.webp`） |
| 组卷 | `final-tour-23-compose-light.png` | compose.webp（`docs/images/compose.webp`） |
| 听力 | `final-tour-22-listening-exam-light.png` | listening.webp（`docs/images/listening.webp`） |
| 阅读 | `final-tour-17-reading-exam-light.png` | reading.webp（`docs/images/reading.webp`） |
| 阅读解析 | `final-tour-20-review-light.png` | reading-review.webp（`docs/images/reading-review.webp`） |
| 写作批改 | `64-write-graded-sample-light.png` | writing-feedback.webp（`docs/images/writing-feedback.webp`） |
| 口语话题 | `release-10-speaking-topics.png` | speaking-topics.webp（`docs/images/speaking-topics.webp`） |
| 陪练资料包 | `coach-speakpack-01-topic-light.png` | speaking-ai-pack.webp（`docs/images/speaking-ai-pack.webp`） |
| 单词 | `40-vocab-home-light.png` | vocabulary.webp（`docs/images/vocabulary.webp`） |
| AI 设置 | `coach-51-settings-ai-ready-light.png` | settings-ai.webp（`docs/images/settings-ai.webp`） |

## 验证

命令从项目目录运行。

| 验证 | 命令或方法 | 结果 |
| --- | --- | --- |
| 提交与范围 | `git -C repo-public show --check --oneline HEAD`、`git -C repo-public status --short --branch` | 无空白错误，18 个改动文件均为 Markdown 或 WebP，工作树干净。 |
| 泄密扫描 | `bash reports/leakcheck/secrets.sh "$PWD/repo-public"` | 工作树和提交历史中，实际凭据及脚本检查的敏感模式均未命中。报告输出过滤了邮箱枚举。 |
| 内容与凭据 | `systemd-run --user --scope -p MemoryMax=6G python3 reports/leakcheck/content-gate.py repo-public data` | 179 个候选文件，0 项发现。扫描覆盖工作树、可达历史、配置中保存的实际凭据及导出的题库语料。 |
| 版权重叠 | `systemd-run --user --scope -p MemoryMax=6G node reports/leakcheck/overlap.mjs asar win/app/resources/app.asar.unpacked repo-public` | 323 个历史 blob 和 179 个工作树文件与原版安装文件的 SHA-256 重叠均为 0。四份本次文档的最长公共子串均为 0。唯一超过 200 字符阈值的是既有 `LICENSE` 中的 MIT 标准条文，1,026 字符。 |
| 链接与图片 | `python3 -` 使用 MarkdownIt 解析链接和图片引用，用 GitHub 标题锚点规则核对片段，并用 Pillow 解码图片。另逐张目视检查截图内容。 | 46 处本地引用通过。首页 8 张图，手册 10 节共 14 张图，每节 1–2 张。全部图片宽度不超过 1,280 像素，无 EXIF、ICC 或 XMP 元数据。 |
| 下载入口 | `curl -fsSL https://api.github.com/repos/yibol9768-alt/ielts-local/releases`、`curl -fsSL https://ielts.deepresearcharena.com/`、`curl -fsSL https://ielts.deepresearcharena.com/v1/catalog` | Releases 当前公开 v0.2.0 的 Mac DMG 和 SHA-256 文件。复核时题库站首页已展示 macOS 和 Windows x64 选项，两平台的安装清单均按预期对匿名访问返回 401。公开题包目录返回 24 个包。 |

## 剩余问题

公开 GitHub Releases 目前只有 macOS 附件，Windows 安装程序通过题库站的访问码入口提供。本次核验覆盖公开入口及匿名鉴权，安装包验收见 [0.2.2 验收记录](release-022.md)。
