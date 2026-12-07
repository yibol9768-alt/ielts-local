# 雅思训练开发提报索引

这些文档是雅思训练开发过程中的内部记录，反映撰写当时的版本、环境及验证范围。结论可能已经过时。复核时请结合报告日期和对应的工作包。

共归档 125 份文档，其中 109 份来自原提报目录，16 份是散落在项目其他目录的交接、抽检样本、复核方法和阶段验收。
来源列以原项目工作区为基准。历史截图、日志、构建产物及其他未随附证据以文本路径保留。原始安全复现步骤已概述，保留问题编号、验证结论和修复方向。
工作包沿用报告或简报中的编号与任务名，早期没有独立编号的记录使用当时的任务名称。
A1 和 A3 的中间表、分段稿已汇入对应提报。开源评分的汇总表可在写作评分报告中复核。

| 主题 | 归档文件 | 工作包 | 当时的结论 | 原始位置 |
| --- | --- | --- | --- | --- |
| frontend | [coach-frontend.md](frontend/coach-frontend.md) | coach-frontend | 交付学习计划、督学、强弱项诊断和内置 AI 状态界面，并接入主进程。 | `reports/coach-frontend.md` |
| frontend | [css-collision.md](frontend/css-collision.md) | css-collision | 交付全局 CSS 冲突检查脚本，记录已修类名及剩余冲突。 | `reports/css-collision.md` |
| frontend | [exam.md](frontend/exam.md) | fix-exam | 修复 11 项读听做题、解析和组卷问题，另将一项解析文案交给题包勘误。 | `reports/fix/exam.md` |
| frontend | [F5.md](frontend/F5.md) | F5 / M5 | 收紧解析 HTML 的链接、表单和外部资源处理，清洗与回归测试通过。 | `reports/ds/F5.md` |
| frontend | [frontend-final.md](frontend/frontend-final.md) | frontend | 统一界面细节并交付口语题库、写作参考和词书配图入口，修复 AI 侧栏滚动。 | `reports/frontend-final.md` |
| frontend | [frontend-fix2.md](frontend/frontend-fix2.md) | frontend-fix2 | 接入学习计划后端修复，补齐诊断只读恢复和专辑显示，前台回归通过。 | `reports/frontend-fix2.md` |
| frontend | [frontend-fix3.md](frontend/frontend-fix3.md) | frontend-fix3 | 修复窗口内容上移及改卷按钮不复位，补做页面状态排查。 | `reports/frontend-fix3.md` |
| frontend | [frontend-progress.md](frontend/frontend-progress.md) | 前端重写 | 第一阶段完成旧功能迁移，离线做题和题包下载、更新及失败路径通过验收。 | `reports/frontend-progress.md` |
| frontend | [frontend-spec.md](frontend/frontend-spec.md) | 前端重写 | 梳理旧界面的路由、交互、接口和功能覆盖，作为重写的验收清单。 | `reports/frontend-spec.md` |
| frontend | [renderer.md](frontend/renderer.md) | B | 梳理旧 Vue 渲染端的题目模型、音频预载、本地资源包和前端数据流。 | `reports/renderer.md` |
| frontend | [speaking-redesign.md](frontend/speaking-redesign.md) | speaking-redesign | 以可复制和导出的语音练习资料包重做口语入口，保留应用内练习。 | `reports/speaking-redesign.md` |
| frontend | [speakwrite.md](frontend/speakwrite.md) | fix-speakwrite | 修复口语 14 项中的 13 项和写作 8 项中的 6 项，余下 3 项属于题包内容。 | `reports/fix/speakwrite.md` |
| frontend | [vocabcoach.md](frontend/vocabcoach.md) | fix-vocabcoach / resume-vocabcoach | 词书、引导和教练改动已落盘并通过构建，重启打断部分逐项验收。 | `reports/fix/vocabcoach.md` |
| content | [aibank-HANDOFF.md](content/aibank-HANDOFF.md) | 原创入门模考 | 记录原创模考中途进度、质量关和后续工序，保留最终交付前的状态。 | `aibank/HANDOFF.md` |
| content | [aibank-REVIEW.md](content/aibank-REVIEW.md) | 原创入门模考 | 保留原创模考 80 道读听题审阅稿及 v2 文本修订记录。 | `aibank/review/REVIEW.md` |
| content | [aibank.md](content/aibank.md) | 原创入门模考 | 交付并断网验收原创入门模考 v2，80 道读听题及写作、口语材料随包提供。 | `reports/aibank.md` |
| content | [album-names.md](content/album-names.md) | album-names | 按题包清单统一专辑展示名，保留分卷合并和旧包兼容。 | `reports/album-names.md` |
| content | [audit-A2.md](content/audit-A2.md) | A2 | 90 道阅读抽样题答案与解析一致，发现答案写法、指令题号和断句问题。 | `reports/ds/audit-A2.md` |
| content | [audit-A3.md](content/audit-A3.md) | A3 | 听力抽检发现题面、答案和媒体配套问题，并记录全量校验结果。 | `reports/ds/audit-A3.md` |
| content | [audit-A4.md](content/audit-A4.md) | A4 | 两份口语包的 1,280 段媒体可解码，示范字数和话题关联达到发布要求。 | `reports/ds/audit-A4.md` |
| content | [audit-A5.md](content/audit-A5.md) | A5 | 21 本词书的配图、发音、例句、释义和干扰项五项完整性检查全部通过。 | `reports/ds/audit-A5.md` |
| content | [audit-A6.md](content/audit-A6.md) | A6 | 376 个写作单元通过完整性校验，内容抽查记录 387 条问题。 | `reports/ds/audit-A6.md` |
| content | [content-fix.md](content/content-fix.md) | fix-content / resume-content | 31 个勘误题包和词书配图 v6 已串行发布，包内校验与离线升级通过。 | `reports/fix/content.md` |
| content | [D4.md](content/D4.md) | D4 | 交付 12 篇可复用的口语 Part 2 故事及双语表达，映射覆盖 72 张题卡。 | `reports/ds/D4.md` |
| content | [fix-reading.md](content/fix-reading.md) | DS·fix-reading / A2 | 五个阅读包完成答案、指令和断句修订并升至 v3，离线升级保留作答。 | `reports/ds/fix-reading.md` |
| content | [full-test.md](content/full-test.md) | speaking-redesign | 保留完整三部分的语音模拟练习输出样例。 | `reports/speaking-redesign/full-test.md` |
| content | [K2.md](content/K2.md) | K2 | 124 道小作文逐题核对发现 8 处范文或提纲硬错和 5 处图表转写错误。 | `reports/ds/K2.md` |
| content | [K3.md](content/K3.md) | K3 | 180 句阅读译文抽查无漏译，发现一处整段错位和一处人称语义错译。 | `reports/ds/K3.md` |
| content | [K4.md](content/K4.md) | K4 | 核对九个听力分卷的解析结构和抽样中文表达，记录答案对照与措辞问题。 | `reports/ds/K4.md` |
| content | [K5.md](content/K5.md) | K5 | 840 条词书抽样的内容错误率约 3.1%，全量检查发现系统性音标污染。 | `reports/ds/K5.md` |
| content | [K6-sample.md](content/K6-sample.md) | K6 | 保存 K6 口语抽检的随机种子及题卡、示范和译文样本，供复核报告结论。 | `.qa/ds-K6/sample.md` |
| content | [K6.md](content/K6.md) | K6 | 口语抽检发现一处需修的数据错误，以及示范和译文模板化问题。 | `reports/ds/K6.md` |
| content | [K7.md](content/K7.md) | K7 | 大作文范文档位整体可信，个别重复句、错词数和结构同质化影响质量。 | `reports/ds/K7.md` |
| content | [O1.md](content/O1.md) | O1 | 审查 41 个题包，发现描述普遍缺少内容、数量和目标用户信息。 | `reports/ds/O1.md` |
| content | [part1-topic.md](content/part1-topic.md) | speaking-redesign | 保留 Part 1 单话题语音练习输出样例。 | `reports/speaking-redesign/part1-topic.md` |
| content | [part2-3-card.md](content/part2-3-card.md) | speaking-redesign | 保留 Part 2 题卡及 Part 3 追问联练的语音资料包样例。 | `reports/speaking-redesign/part2-3-card.md` |
| content | [review-sample-preview-fixed.md](content/review-sample-preview-fixed.md) | speaking | 保留修订后的 30 条口语审阅样本，三个 Part 各十条并附复审数据。 | `speaking/work/review-sample-preview-fixed.md` |
| content | [SAMPLES-v2.md](content/SAMPLES-v2.md) | 词书数据交付 | 保存 v2 词书跨册去重的 100 条完整结构化样本。 | `vocab/review/SAMPLES-v2.md` |
| content | [samples.md](content/samples.md) | E | 未登录导出试点取得真实卷面及音频结构，但 23 道样本题的答案字段均为空。 | `reports/samples.md` |
| content | [SAMPLES.md](content/SAMPLES.md) | 词书数据交付 | 固定种子跨五册抽取 100 个词，核对例句、译文、义项和命中词形。 | `vocab/review/SAMPLES.md` |
| content | [speaking-bank.md](content/speaking-bank.md) | speaking | 发布两份原创口语题包，覆盖 140 个话题、640 条示范和 1,280 段音频。 | `reports/speaking-bank.md` |
| content | [vocab.md](content/vocab.md) | 词书数据交付 | 记录词书来源、许可、组册、例句复审和音频合成，并交付更新包。 | `reports/vocab.md` |
| content | [writing-vocab-images.md](content/writing-vocab-images.md) | gpu-writing-vocab / vocab-images | 交付写作范文与词书配图，记录逐轮修订、生成失败补画和发布核验。 | `reports/writing-vocab-images.md` |
| backend | [ai-backend.md](backend/ai-backend.md) | AI 后端 | 交付 AI、笔记和作答接口，补齐笔记并发保护并记录第一阶段修复验收。 | `reports/ai-backend.md` |
| backend | [client-lowrisk.md](backend/client-lowrisk.md) | DS·client-lowrisk / L1–L3 | 完成访问码本地加密、题库源限制及下载完整性检查，单测和 Electron 冒烟通过。 | `reports/ds/client-lowrisk.md` |
| backend | [coach-backend-fix.md](backend/coach-backend-fix.md) | coach-backend-fix | 修正进度、复盘和诊断语义，完成真实 AI 与前端联调验证。 | `reports/coach-backend-fix.md` |
| backend | [coach-backend.md](backend/coach-backend.md) | coach-backend | 交付计划排程、督学、强弱项诊断和教练服务，主进程集成测试通过。 | `reports/coach-backend.md` |
| backend | [coach-pm.md](backend/coach-pm.md) | DS·coach-pm | 配合产品改版实现补题、手动打勾、督学文案、策略约束和连续打卡口径。 | `reports/ds/coach-pm.md` |
| backend | [coach-quickfix.md](backend/coach-quickfix.md) | coach-quickfix | 修复教练建议的日期解释及暂停科目排程，R2-01 和 R2-02 复验通过。 | `reports/fix/coach-quickfix.md` |
| backend | [grading-rules.md](backend/grading-rules.md) | 线上判分对照 | 用 36 道线上实测题校正本地判分，并补齐 210 套历史卷的 Part 元数据。 | `reports/grading-rules.md` |
| backend | [localapp.md](backend/localapp.md) | L | 交付本地回放后端和题包管理，2,593 个离线内容接口与回放结果一致。 | `reports/localapp.md` |
| backend | [M6.md](backend/M6.md) | M6 | 主进程补充已安装题包的大小和内容计数，离线端到端验证通过。 | `reports/ds/M6.md` |
| backend | [M7.md](backend/M7.md) | M7 / DS·inapp-update | 实现检查更新 IPC、缓存和下载页限制，并验证 GitHub 与题库站回退。 | `reports/ds/M7.md` |
| backend | [main.md](backend/main.md) | A | 梳理旧 Electron 主进程、preload IPC 和本地资源包通道，为离线改造提供依据。 | `reports/main.md` |
| backend | [secfix-client.md](backend/secfix-client.md) | secfix-client / H2、M1、M2 | 完成本地后端鉴权、题包标识校验和受限解压，相关回归通过。 | `reports/secfix-client.md` |
| server | [ai-gateway.md](server/ai-gateway.md) | ai-gateway | 验收内置 AI 网关、能力状态、流式对话和媒体识别，记录待覆盖路径。 | `reports/ai-gateway.md` |
| server | [audit-report.md](server/audit-report.md) | writing-scorer-oss | 记录评分候选的训练重叠核查及若干候选的审计局限。 | `bankserver/grader/data/oss/audit-report.md` |
| server | [bankserver.md](server/bankserver.md) | 题库服务 v1 | 验收题库目录、下载、续传、首页及多批题包上线，记录本机与公网结果。 | `reports/bankserver.md` |
| server | [HANDOFF_DEV.md](server/HANDOFF_DEV.md) | 题库服务 v1 | 保留题库服务早期实现、接口约定、发布器调研与开发交接。 | `bankserver/HANDOFF_DEV.md` |
| server | [repro-report.md](server/repro-report.md) | writing-scorer-oss | 保存固定线程、锁定集和评分回执的复核方法及当轮运行记录。 | `bankserver/grader/data/oss/repro-report.md` |
| server | [secfix-server.md](server/secfix-server.md) | secfix-server / H1、M3 | 上线访问码和 AI 额度保护，写作字数与门槛按服务端统一口径校验。 | `reports/secfix-server.md` |
| server | [server-m4.md](server/server-m4.md) | M4 / DS·server-m4 | 将上传读取移至生成槽之外，加入上传时限、网段并发和 SSE 停滞保护。 | `reports/ds/server-m4.md` |
| server | [writing-grader-README.md](server/writing-grader-README.md) | writing-scorer / writing-scorer-v2 | 汇总评分服务接口、生产方案和两轮评测的验证方法。 | `bankserver/grader/README.md` |
| server | [writing-scorer-oss.md](server/writing-scorer-oss.md) | writing-scorer-oss | 评估五种开源候选后继续使用方案 C，候选均未同时改善两端偏差。 | `reports/writing-scorer-oss.md` |
| server | [writing-scorer-v2.md](server/writing-scorer-v2.md) | writing-scorer-v2 | 115 篇锁定测试中新版改进未达到切换门槛，生产继续使用方案 C。 | `reports/writing-scorer-v2.md` |
| server | [writing-scorer.md](server/writing-scorer.md) | writing-scorer | 交付锚点评分实现，锁定集未达到切换门槛，当轮维持原评分路径。 | `reports/writing-scorer.md` |
| server | [X2.md](server/X2.md) | X2 | 服务端审查记录读体资源限制、慢网上传、访问保护和额度结算的遗留风险。 | `reports/ds/X2.md` |
| release | [audit-A7.md](release/audit-A7.md) | A7 | 冒烟脚本验证 0.2.3 载荷，并发现目录契约、版本来源和门禁覆盖缺口。 | `reports/ds/audit-A7.md` |
| release | [B3.md](release/B3.md) | B3 | 更新 README 和发布说明，明确 Windows 下载入口和安装文档。 | `reports/ds/B3.md` |
| release | [docs-readme.md](release/docs-readme.md) | docs-readme | 交付面向下载用户的 README、用户手册和安装文档，完成本地核对。 | `reports/docs-readme.md` |
| release | [final-release.md](release/final-release.md) | final-release | 完成 0.2.0 Mac 打包和虚拟机前台验收，记录源码同步与剩余范围。 | `reports/final-release.md` |
| release | [mac-audio.md](release/mac-audio.md) | mac-audio | Mac 虚拟机恢复音频输入输出，实测应用播放、录音及本地转写回填。 | `reports/mac-audio.md` |
| release | [mac-final.md](release/mac-final.md) | mac | 完成 0.1.0 Mac 通用安装镜像构建及原生启动与题包流程验收。 | `reports/mac-final.md` |
| release | [mac.md](release/mac.md) | C | 比较 Mac 与 Windows 原始载荷，明确原生 SQLite 和跨平台重打包路线。 | `reports/mac.md` |
| release | [N4.md](release/N4.md) | N4 | 补齐 Windows 安装、校验、更新、卸载和常见错误说明。 | `reports/ds/N4.md` |
| release | [release-021.md](release/release-021.md) | release-021 | 验证 0.2.1 Mac 通用镜像的覆盖升级、全新引导和题包下载。 | `reports/release-021.md` |
| release | [release-022-mac.md](release/release-022-mac.md) | release-022 | 核对 0.2.2 Mac 通用镜像与 Linux 构建字节一致，并验证 Intel 虚拟机安装。 | `reports/release-022-mac.md` |
| release | [release-022.md](release/release-022.md) | release-022 / release-022-final | 汇总 0.2.2 客户端修复、31 个题包更新、双端真实 AI 及下载入口验收。 | `reports/release-022.md` |
| release | [release-023.md](release/release-023.md) | release-023 | 核对 0.2.3 安全修复载荷和双平台安装附件，记录虚拟机冒烟和发布条件。 | `reports/release-023.md` |
| release | [release-024-initial-report.md](release/release-024-initial-report.md) | hotfix-024 | 记录初次主进程哈希比对的差异及构建暂停原因，供对照后续通过的验收。 | `.qa/release-024/initial-report.md` |
| release | [release-024.md](release/release-024.md) | hotfix-024 | 复核 0.2.4 的主进程载荷、界面快照及公开源码重建，保留当时待完成的验收项。 | `reports/release-024.md` |
| release | [T1.md](release/T1.md) | T1 | 合并发布扫描规则，统一版本来源并将扫描接入构建门禁。 | `reports/ds/T1.md` |
| release | [T2.md](release/T2.md) | T2 | 统一执行类型、测试、样式和内容扫描，首轮报告已有的 34 个样式冲突。 | `reports/ds/T2.md` |
| release | [U1.md](release/U1.md) | U1 | 为双平台更新清单补齐纯文本说明和发布时间，并将生成纳入发版流程。 | `reports/ds/U1.md` |
| release | [windows-build.md](release/windows-build.md) | windows-build | Windows 11 x64 虚拟机核对 0.2.2 安装包 SHA-256，完成覆盖安装与功能验收。 | `reports/windows-build.md` |
| qa | [audit-A1.md](qa/audit-A1.md) | A1 | 全量核对题库文件、校验和及下载表现，记录元数据和边界响应观察项。 | `reports/ds/audit-A1.md` |
| qa | [B5.md](qa/B5.md) | B5 | 性能抽测将主要瓶颈定位到长列表、重复目录加载和口语页主线程任务。 | `reports/ds/B5.md` |
| qa | [B6.md](qa/B6.md) | B6 | 核心流程可用键盘完成，同时发现五组较高优先级的可访问性问题。 | `reports/ds/B6.md` |
| qa | [N2.md](qa/N2.md) | N2 | 为六个前端纯函数模块补 162 个测试，158 通过，4 个已知问题暂跳过。 | `reports/ds/N2.md` |
| qa | [N3.md](qa/N3.md) | N3 | 补充主进程题包校验单测，覆盖清单、格式、校验及异常处理边界。 | `reports/ds/N3.md` |
| qa | [N6.md](qa/N6.md) | N6 | 补齐题库服务访问、下载、应用更新和 AI 接口的 70 项测试，连续两轮通过。 | `reports/ds/N6.md` |
| qa | [Q1.md](qa/Q1.md) | Q1 | 八类 AI 输出的准确性整体较好，七类输出明显偏长，重复是主要问题。 | `reports/ds/Q1.md` |
| qa | [Q2.md](qa/Q2.md) | Q2 | 24 次写作返回的字数均与独立计算相符，讲评过滤和评分稳定性仍有缺陷。 | `reports/ds/Q2.md` |
| qa | [qa-coach.md](qa/qa-coach.md) | qa-coach | 学习计划和教练巡检发现 10 项问题，优先处理诊断流程与进度证据。 | `reports/qa/coach.md` |
| qa | [qa-content.md](qa/qa-content.md) | qa-content | 读听写说和词书内容抽检发现 41 项问题，其中 9 项影响内容准确性。 | `reports/qa/content.md` |
| qa | [qa-exam.md](qa/qa-exam.md) | qa-exam | 阅读、听力及组卷巡检复现 11 项问题，97 道题的判分与包内答案一致。 | `reports/qa/exam.md` |
| qa | [qa-onboarding.md](qa/qa-onboarding.md) | qa-onboarding | 复核首次引导、下载管理和离线导入，并记录网络错误与设置流程缺口。 | `reports/qa/onboarding.md` |
| qa | [qa-speaking.md](qa/qa-speaking.md) | qa-speaking | 复现 14 项口语问题，其中弹窗无法退出和切题清空答案为 P0。 | `reports/qa/speaking.md` |
| qa | [qa-vocab.md](qa/qa-vocab.md) | qa-vocab | 复现 11 项词书问题，优先处理错词记录、拼写结算与词条准确性。 | `reports/qa/vocab.md` |
| qa | [qa-writing.md](qa/qa-writing.md) | qa-writing | 四篇样本完成交卷并回读，记录 8 项写作问题，真实 AI 成功路径待验收。 | `reports/qa/writing.md` |
| qa | [regress-1.md](qa/regress-1.md) | qa-regress-1 | 30 项已修问题全部通过复验，首次引导另发现 5 项问题。 | `reports/qa/regress-1.md` |
| qa | [regress-2.md](qa/regress-2.md) | qa-regress-2 | 28 项复验中 27 项通过，新增 3 项问题，两个较严重问题出在教练日程应用。 | `reports/qa/regress-2.md` |
| qa | [security-review.md](qa/security-review.md) | security-review / H1–H2、M1–M5、L1–L8 | 审查确认题库访问保护和本地后端隔离为高优先级，记录题包校验修复方向。 | `reports/security-review.md` |
| qa | [tests-local-auth.md](qa/tests-local-auth.md) | DS·tests-token | 适配本地后端令牌及动态题包版本，六个验收脚本逐个运行均返回成功。 | `reports/ds/tests-token.md` |
| qa | [X1.md](qa/X1.md) | X1 | 复测确认客户端多项修复有效，访问保护和慢网可用性仍有缺口。 | `reports/ds/X1.md` |
| qa | [X3.md](qa/X3.md) | X3 | 主进程审查发现启动迁移、密文保留、题包安装和下载状态的可靠性缺口。 | `reports/ds/X3.md` |
| design | [design-NOTES.md](design/design-NOTES.md) | 设计定稿 · A2 | 记录象牙纸面与陶土橙定稿、应用命名，以及早期两种方向的对照。 | `design/NOTES.md` |
| design | [F4.md](design/F4.md) | F4 | 教练对话区整体符合 A2 稿，诊断空状态、向导和可读性仍有改进项。 | `reports/ds/F4.md` |
| design | [P0.md](design/P0.md) | P0 | 统一设计变量和共享组件，完成四个教练相关页面的精修及合并构建。 | `reports/polish/P0.md` |
| design | [P1.md](design/P1.md) | P1 | 题库、读听和组卷区域修复 22 处问题，保留被回归拦下的交接项。 | `reports/polish/P1.md` |
| design | [P2.md](design/P2.md) | P2 | 在明暗主题与两种分辨率下精修写作和口语页面，共处理 19 处问题。 | `reports/polish/P2.md` |
| design | [P3.md](design/P3.md) | P3 | 将首次推荐收敛为至多一个入门包，并完成词书和系统页的视觉修补。 | `reports/polish/P3.md` |
| design | [pm-review.md](design/pm-review.md) | pm-review | 完成产品走查与改版方案，复现单词页样式污染今天页进度环的问题。 | `reports/pm-review.md` |
| design | [PM-SPEC.md](design/PM-SPEC.md) | pm-review / pm-impl | 形成首次引导、导航、页面控件与四个实施包的产品改版规格。 | `reports/pm/PM-SPEC.md` |
| design | [requests.md](design/requests.md) | P0–P3 | 记录各精修分区的共享层请求、处理结果以及交叉样式协调事项。 | `reports/polish/requests.md` |
| design | [S1.md](design/S1.md) | S1 | 按 A2 设计重做题库站首页，补充平台下载卡、版本记录和移动端适配。 | `reports/ds/S1.md` |
| design | [ui-audit.md](design/ui-audit.md) | 界面审查 | 离线性能抽测基本达标，走查定位了功能断点、布局、文案和一致性问题。 | `reports/ui-audit.md` |
| ops | [bankserver-BACKUP.md](ops/bankserver-BACKUP.md) | S3 | 记录增量快照、校验、保留周期和隔离恢复演练。 | `bankserver/ops/BACKUP.md` |
| ops | [bankserver-ops-README.md](ops/bankserver-ops-README.md) | S2 | 汇总健康检查、自愈、告警和定时器部署，附监控自测结果。 | `bankserver/ops/README.md` |
| ops | [BANKSERVER_HANDOFF.md](ops/BANKSERVER_HANDOFF.md) | 题库服务 v1 / ai-gateway | 汇总题库站部署、隧道、题包发布、AI 网关验收及回滚记录。 | `BANKSERVER_HANDOFF.md` |
| ops | [S2.md](ops/S2.md) | S2 | 交付题库服务健康监控和自愈 timer，并记录受控自测及一次误操作。 | `reports/ds/S2.md` |
| ops | [S3.md](ops/S3.md) | S3 | 交付保留七天的增量快照，核验首份备份并验证恢复流程。 | `reports/ds/S3.md` |
| other | [B4.md](other/B4.md) | B4 | 交付项目交接文档，汇总阶段状态、关键路径和接手核对记录。 | `reports/ds/B4.md` |
| other | [HANDOFF.md](other/HANDOFF.md) | B4 / 项目交接 | 汇总已交付版本、题库、前后端、QA、发布门禁和后续未结事项。 | `HANDOFF.md` |
| other | [repos.md](other/repos.md) | 仓库交付 | 记录公开及数据仓库的边界、重建验证和发布前泄密检查。 | `reports/repos.md` |
