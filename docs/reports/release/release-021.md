# 雅思训练 0.2.1 Mac 发布验收

当前验收仍在进行，真实写作批改尚未开始。

## 安装包与下载入口

- Mac 通用镜像为 `IELTS-Trainer-0.2.1-mac-universal.dmg`，224,559,494 字节，SHA-256 为 `be6b50fed126ec5bf844d42e06028f2e8c64ce9d4c917a645beb516b3c0024a4`。应用可执行文件和 SQLite 原生模块均有 `x86_64` 与 `arm64` 两个切片。复用了 0.2.0 的 ad-hoc 签名步骤，镜像、镜像内应用和安装后的应用分别通过 `hdiutil verify` 或 `codesign --verify --deep --strict`。 镜像（`localapp/dist-mac/0.2.1-release/signed/IELTS-Trainer-0.2.1-mac-universal.dmg`） · 校验文件（`localapp/dist-mac/0.2.1-release/signed/IELTS-Trainer-0.2.1-mac-universal.dmg.sha256`） · 应用目录（`localapp/dist-mac/0.2.1-release/signed/雅思训练.app`） · 镜像日志（`reports/release-021/mac-image.log`）
- 从当前 `localapp/app` 和 fix3 前端源码构建。由于工作区的两个版本清单仍为 0.2.0，构建时用 `--version 0.2.1` 更新暂存清单，让应用、界面和镜像版本一致。最终从安装镜像取出的应用扫描覆盖 315 个文件、529,952,752 字节，密钥、访问码、模型端口与连接信息、旧平台品牌和第三方来源标签均零命中。 构建日志（`reports/release-021/build.log`） · 安装与扫描日志（`reports/release-021/install-scan.log`）
- 题库站 `/v1/app/latest.json` 已切到 0.2.1。首页下载表单从该接口读取文件。0.2.0 和 0.1.0 均返回 200。源站全量下载 SHA-256 一致，公网首尾 Range 与本地镜像对应字节一致。公网整镜像下载在 20 分钟测试时限内传输了超过 128 MiB，未完成整文件校验。源站及公网均通过无码 401、错码 403、HEAD 200、Range 206、缓存条件 304、越界 416、未知文件 404。 发布清单（`bankserver/app/latest.json`） · 源站（`reports/release-021/download-origin.log`） · 公网（`reports/release-021/download-public-range.log`） · 公网整镜像测速日志（`reports/release-021/download-public-full.log`） · [版本说明](../../../docs/RELEASE-NOTES.md)

## Mac 虚拟机复测

环境为 macOS 13.7.8 Intel。升级使用 0.2.0 验收时的用户目录，全新目录从无访问码、无计划和零词卡开始，经欢迎页下载 9 个题包并生成规则计划。实验窗口在两份档案分别为 1280×708 与 1280×709。每份档案有 9 个启用题包，其中侧栏显示 8 个。 全新欢迎页（`reports/release-021/release021-fresh-welcome.png`） · 全新安装完成（`reports/release-021/release021-fresh-packs.png`）

| 项目 | 结果与证据 |
| --- | --- |
| 升级保留数据 | 56 天计划、9 条单卷记录、1 张词卡、2 条学习日志及 9 个启用题包的升级前后快照一致。数据库还保留 2 条组卷记录和 1 条写作记录。旧档案原先没有词书进度，升级前在 0.2.0 界面完成了一词用于对照。 升级前（`reports/release-021/upgrade-before.log`） · 升级后（`reports/release-021/upgrade-after.log`） |
| 小窗口布局 | 两份档案各进入页面 14 次，各执行 168 次 Tab / Shift-Tab，覆盖「今天」「强弱项」「学习计划」「教练」「题库」「下载中心」「写作」「口语」「单词」「单词本」「统计」「设置」。根文档滚动量始终为零，顶栏和侧栏位置稳定，「设置」始终在窗口内。升级档案另用 QMP 发送原生按键并复核「今天」和「强弱项」。 旧档案日志（`reports/release-021/layout-upgrade.log`） · 新档案日志（`reports/release-021/layout-fresh.log`） · 旧档案今天（`reports/release-021/release021-layout-upgrade-today-native.png`） · 旧档案强弱项（`reports/release-021/release021-layout-upgrade-diagnosis-native.png`） · 新档案今天（`reports/release-021/release021-layout-fresh-today.png`） · 新档案强弱项（`reports/release-021/release021-layout-fresh-diagnosis.png`） · 阅读卷面（`reports/release-021/release021-layout-fresh-exam.png`） · 阅读解析（`reports/release-021/release021-layout-fresh-review.png`） · 写作卷面（`reports/release-021/release021-layout-fresh-write-exam.png`） · 卷面日志（`reports/release-021/exam-pages-fresh-awake.log`） |
| 口语 | 两份档案均通过虚拟麦克风录音、真实 Whisper 转写和换题清空检查。升级档案另把第二次真实转写响应延迟到换题后再交给页面，新题没有收到旧结果。全新档案的虚拟麦克风起初录到的语音不稳定，持续播放测试语音后复测通过。 升级转写（`reports/release-021/release021-speaking-upgrade-transcript.png`） · 升级换题（`reports/release-021/release021-speaking-upgrade-next.png`） · 新档案转写（`reports/release-021/release021-speaking-fresh-transcript.png`） · 新档案换题（`reports/release-021/release021-speaking-fresh-next.png`） · 新档案日志（`reports/release-021/speaking-fresh-swap.log`） |
| 写作 Task 2 | 待新加坡时间 19:30 开放 DeepSeek 后，分别在升级档案和全新档案进行实测。 |

## 本地仓库提交

- 公开仓库 `repo-public` 本地提交 `20f876f`，30 个文件，新增 239 行、删除 98 行。同步 fix3、0.2.1 版本补丁和安装文档。公开仓库从原底包重建通过，还原文件树校验通过，ASAR 和发布载荷逐字节一致。 公开 diff（`reports/release-021/public-diff-stat.txt`） · 公开重建日志（`reports/release-021/public-rebuild.log`）
- 私有仓库 `repo-data` 本地提交 `0d8d915`，3 个文件，新增 14 行。同步镜像的架构、文件名、大小和独立 SHA-256 校验文件。 私有 diff（`reports/release-021/data-diff-stat.txt`） · 私有清单（`repo-data/manifest/app-0.2.1/summary.json`）
- 两仓库仅本地提交。泄密与内容检查覆盖公开仓库 163 个候选文件、私有仓库 16 个候选文件，均为零发现。公开仓库与原安装包无同哈希文件，超过文本阈值的唯一匹配是 MIT 标准许可证。 公开检查（`reports/release-021/public-content.log`） · 私有检查（`reports/release-021/private-content.log`） · 重叠检查（`reports/release-021/public-overlap.log`）

## 复查命令

```bash
systemd-run --user --scope -p MemoryMax=6G bash localapp/scripts/build-mac.sh --version 0.2.1 --no-data --out <新载荷目录>
systemd-run --user --scope -p MemoryMax=6G node reports/release-021/qa-mac.mjs preserve
systemd-run --user --scope -p MemoryMax=6G node reports/release-021/qa-mac.mjs layout <upgrade|fresh>
systemd-run --user --scope -p MemoryMax=6G node reports/release-021/qa-mac.mjs speaking <upgrade|fresh>
bash reports/release-021/run-writing.sh <upgrade|fresh>
node reports/release-021/verify-download.mjs http://127.0.0.1:18780 <最终镜像> --full
node reports/release-021/verify-download.mjs https://ielts.deepresearcharena.com <最终镜像>
```

## 验收说明

- 全新档案首次启用访问码时，默认使用公网题库地址，触发了一次时段外的模型状态探测。服务日志记录 0 token。随后将测试档案切到带时段限制的本机转发，并修正验收脚本，先设置来源再填码。转写实际由题库服务的本机 Whisper 处理。
- Apple 芯片实体机、首次安装的 Gatekeeper 体验仍待实机验证。
