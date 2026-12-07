# 雅思训练 · 回归巡检 2

**28 项复验，27 项通过，C-06 未通过。另发现 3 项新问题，其中 P1 两项、P2 一项。** 两项 P1 均出现在真实教练建议应用到日程时。

## 环境与范围

- 2026-12-07 03:23 PST 封存开工构建。前端入口文件修改时间为 01:02:25 PST，发布入口为 01:18:29 PST。前端、主进程与预加载文件的 SHA-256 清单摘要为 `e7fb2307c76eedaadb5722c1cef019ebd6a66949ec1d1e832c8ce23bf239ca2b`。巡检期间未重新构建。 逐文件校验清单（`.qa/regress-2/build.sha256`）
- Linux Electron 41.3.0。独立配置 `.qa/regress-2/cfg`，独占 CDP 39222、本地 API 39322，应用进程在 3 GiB 用户 scope 内运行。从宿主网络连接真实题库 `127.0.0.1:18780`，访问码从本机文件读取。为使用独占 API 端口，只在测试渲染器会话中放行固定端口的 CSP。业务巡检使用开工构建的开发入口，原生菜单另从同一份构建的发布入口在独立 X11 与回环网络命名空间内打开。
- 检查了 1440×900 浅色和 1280×720 深色。全新配置完成验码，下载并安装入门模考 v2、12 月高频阅读 v2、大作文 v3、核心／进阶／拔高词书 v6、食物话题词书 v5。断网检查仅将测试配置的题库源指向无监听的回环端口，再重载应用。ONB-05 用测试渲染器的模拟状态验证。 浅色安装过程（`.qa/regress-2/shots/downloads-installing-light-1440.png`） · 已安装词书（`.qa/regress-2/shots/downloads-vocab-installed-light-1440.png`） · 深色设置（`.qa/regress-2/shots/settings-ai-real-dark-1280.png`）
- 开工副本的开发入口预加载含 `require("../../package.json")`。直接用同一副本启动沙箱发布入口时，Linux Ozone 无头方式退出码为 139，改用虚拟 X11 后菜单可验证，但预加载报 `module not found: ../../package.json`。0.2.2 安装包的留存解包记录使用另一份预加载文件，未在本轮运行该安装包。 开工副本发布入口现场（`.qa/regress-2/shots/new-release-preload-downloads.png`）
- 通过正常做题界面交卷，空卷和部分作答分别验收。用已安装题包的答案生成可重复样本。提醒、历史计划撤回和跨日期等情形另跑既有集成或单元测试。

## 逐项复验

| 编号 | 结论 | 复验结果 |
|---|---|---|
| VOC-01 | 通过 | `keep` 客观答错一次，单独标为「答错 1 次」；`market` 全对但自评不认识，结算和错词本均分别展示。 结算（`.qa/regress-2/shots/voc01-group-end.png`） · 错词本（`.qa/regress-2/shots/voc01-wrong-list.png`） |
| VOC-02 | 通过 | `price` 输错后按提示改对，结算为「拼错 1 次，提示后答对」，加入错词本，组内首答正确率为 90%。 拼写（`.qa/regress-2/shots/voc02-spell-hint.png`） · 结算（`.qa/regress-2/shots/voc01-group-end.png`） |
| VOC-03 | 通过 | 斩掉 `food` 后首页显示掌握 1 词，入口打开「已掌握」且只列该词。 列表（`.qa/regress-2/shots/voc03-mastered-list.png`） |
| VOC-04 | 通过 | 从首页查 `on` 得 120 个结果，清除后回到当前「词书」，显示食物册 271 词。 清除后（`.qa/regress-2/shots/voc04-search-cleared.png`） |
| VOC-05 | 通过 | 三个名词或形容词义项均匹配新例句。 detail（`.qa/regress-2/shots/vocab-content-detail-dark-1280.png`） · stereo（`.qa/regress-2/shots/vocab-content-stereo-dark-1280.png`） · Indian（`.qa/regress-2/shots/vocab-content-Indian-dark-1280.png`） |
| VOC-06 | 通过 | `refreshment` 译文表达学习之后恢复精神，`Cambridge` 译为「她曾在剑桥学习了一个夏天」。 refreshment（`.qa/regress-2/shots/vocab-content-refreshment-dark-1280.png`） · Cambridge（`.qa/regress-2/shots/vocab-content-Cambridge-dark-1280.png`） |
| VOC-07 | 通过 | 三张旧配图均已从可见词卡撤下。 scarcely（`.qa/regress-2/shots/vocab-content-scarcely-dark-1280.png`） · drawback（`.qa/regress-2/shots/vocab-content-drawback-dark-1280.png`） · outstrip（`.qa/regress-2/shots/vocab-content-outstrip-dark-1280.png`） |
| VOC-08 | 通过 | 打卡后恢复已斩词，首页变为「已打卡，又有 1 个词要复习」，打卡标记保留。 首页（`.qa/regress-2/shots/voc08-home-after-due.png`） |
| VOC-09 | 通过 | 学习页切成美音，重载保持选中，设置存为 `en-US`。 重载后（`.qa/regress-2/shots/voc09-accent-after-reload.png`） |
| VOC-10 | 通过 | 浅色新学与深色错词练习的 Linux 模拟圆点均隐藏，退出键和标题分别从 16 px、58 px 起。 浅色（`.qa/regress-2/shots/voc10-study-light-1440.png`） · 深色（`.qa/regress-2/shots/voc10-study-dark-1280.png`） |
| VOC-11 | 通过 | 完成首组后显示 30/30，进度条为 100%。 结算（`.qa/regress-2/shots/voc01-group-end.png`） |
| ONB-01 | 通过 | 错码未保存，公开入口保持可点。重载和旧配置残留错码两种情况都能跳过，后者会清掉错码。正确码验证后保存。 错码（`.qa/regress-2/shots/onb01-wrong-code.png`） · 跳过（`.qa/regress-2/shots/onb01-skip-public.png`） · 正确码（`.qa/regress-2/shots/onboarding-catalog-authorized.png`） |
| ONB-02 | 通过 | 更换成错码后保留旧码，目录仍全解锁，设置页真实 AI 仍已启用。 下载中心（`.qa/regress-2/shots/onb02-replace-wrong-kept.png`） · AI 设置（`.qa/regress-2/shots/settings-ai-real-dark-1280.png`） |
| ONB-03 | 通过 | 未保存的 39219 被实际探测并显示「无法连接」，已保存的 18780 不变。改回原地址测试返回 41 个题包。 测试结果（`.qa/regress-2/shots/onb03-test-unsaved-address.png`） |
| ONB-04 | 通过 | 已下载的 7 个包归入「已安装的题包」，提示无法检查更新，来源显示「从题库下载，已安装」，不露出 `.part`。离线包大小与数量的显示另见新问题。 断开题库源（`.qa/regress-2/shots/onb04-installed-offline-dark-1280.png`） |
| ONB-05 | 通过 | 模拟仅转写可用，设置显示「部分可用」，转写标签标绿，其余两项标明暂不可用。 部分可用（`.qa/regress-2/shots/onb05-ai-partial-dark-1280.png`） |
| ONB-06 | 通过 | 实际启动发布入口，Linux 应用菜单「关于」「退出」、编辑菜单、显示菜单和窗口菜单均用中文。 应用菜单（`.qa/regress-2/shots/onb06-native-app-menu.png`） · 编辑（`.qa/regress-2/shots/onb06-native-edit-menu.png`） · 显示（`.qa/regress-2/shots/onb06-native-display-menu.png`） · 窗口（`.qa/regress-2/shots/onb06-native-window-menu.png`） |
| C-01 | 通过 | 出结果后前往「看完整分析」，计划全貌保留「回到诊断结果」，回到今天仍可按诊断排计划。计划成功后清掉待生成状态。 计划入口（`.qa/regress-2/shots/c01-plan-return-to-result.png`） · 回今天（`.qa/regress-2/shots/c01-return-today.png`） |
| C-02 | 通过 | 将今天的时长增加到 120 分钟并优先排口语，从今天任务与「口语 → 模考与记录」分别打开，均进入同一套 `starter-mock-1:set-1` 的第 1/10 题。 今天任务（<code>.qa/regress-2/shots/c02-today-speaking-tas&#107;-dark-1280.png</code>） · 计划入口（`.qa/regress-2/shots/c02-plan-speaking-set-dark-1280.png`） · 题库入口（`.qa/regress-2/shots/c02-speaking-bank-dark-1280.png`） |
| C-03 | 通过 | 交 0/40 听力空卷后，诊断提示重做且出结果不可用，后端听力无估分、无弱项样本。重做并作答后可出诊断，统计分开显示判分和作答题数，「不清楚」向导使用历史分析。 空卷提示（`.qa/regress-2/shots/c03-blank-listening-checklist.png`） · 统计（`.qa/regress-2/shots/stats-answer-count-dark-1280.png`） · 向导（`.qa/regress-2/shots/c03-wizard-history-estimate-dark-1280.png`） |
| C-04 | 通过 | 计划排入真实复盘和重做任务后立即显示 0/5，进度正常，全部未来任务也未勾选。点复盘重做并交卷后才勾选。旧计划误判撤回、计划生成前后的记录边界通过既有单测。 初始（`.qa/regress-2/shots/c04-new-plan-today-light-1440.png`） · 复盘后（`.qa/regress-2/shots/c04-after-real-redo-light-1440.png`） |
| C-05 | 通过 | 选择「先做诊断」，仅出现一段诊断说明。 向导（`.qa/regress-2/shots/c05-diagnostic-wizard.png`） |
| C-06 | **未通过** | 阅读明确建议 60 分钟计时。听力清单已补说明，但叫用户选「仿真」，实际弹窗仅有「手动播放」和「自动播放」，且默认手动。 清单（`.qa/regress-2/shots/c06-diagnostic-steps.png`） · 听力计时（`.qa/regress-2/shots/c06-listening-mode.png`） |
| C-07 | 通过 | 无考试日期且备考周期为 6 周时，今天副标题、侧栏、计划和教练均显示「距计划结束」，天数为 41。 今天（`.qa/regress-2/shots/c04-new-plan-today-light-1440.png`） · 教练（`.qa/regress-2/shots/coach-dark-1280.png`） |
| C-08 | 通过 | 用 CDP 将测试渲染器设为 UTC−12 后重载。时间戳为 12 月 7 日 11:31 UTC，策略显示「12 月 6 日生成」。 策略卡（`.qa/regress-2/shots/c08-local-strategy-date-dark-1280.png`） |
| C-09 | 通过 | 趋势标题为「近 7 天 vs 前 7 天的正确率」，无上一周期记录时听力和阅读均解释无法对比。 趋势（`.qa/regress-2/shots/c09-diagnosis-trend.png`） |
| C-10 | 通过 | 本周减量预览说明已完成 44 分钟，超过调整后的 36 分钟，并保留已完成项。直接输入「下周每天 30 分钟」，只列 12/14–12/20，七天均为 30 分钟，预览未写入正式计划。教练建议的日期错位另见 R2-01。 本周超额（`.qa/regress-2/shots/c10-busy-week-preview-dark-1280.png`） · 下周直接调整（`.qa/regress-2/shots/c10-next-week-preview-dark-1280.png`） |
| 统计错因 | 通过 | 14 条听读记录共 153 个判分项，正答 5、答错 20、留空 128。界面错因合计 148，与 20＋128 一致。 错因（`.qa/regress-2/shots/stats-causes-dark-1280.png`） |

`release-022.md` 中相关的空卷、旧计划复盘撤回、限定日期调整均重跑通过。使用留存的旧题包重跑 30 天模拟、策略校验、诊断、Electron IPC 和麦克风权限分支，整组通过。 单元测试（`.qa/regress-2/cfg/unit-evidence.log`） · 集成测试（`.qa/regress-2/cfg/integration-evidence.log`）

## 真实 AI

- 19:31 SGT，从诊断结果打开强弱项，约 3.5 秒出现完整的 AI 解读。返回 688 字，列出各科估分及样本、错因、对应练法和复测方式。写作和口语缺少证据时留空。 真实诊断（`.qa/regress-2/shots/real-ai-diagnosis-light-1440.png`）
- 19:34 SGT，在教练输入「下周出差，只有每天 30 分钟可备考。请给我一条可以应用到日程的调整建议：只把下周每天改成 30 分钟，其他日期及已完成练习保留。」约 4.7 秒收到建议。点击应用、查看预览、确认并重载会话，显示「已应用」。计划修订已写入，范围外日任务和原先完成的 3 项保持原样。实际应用的日期与科目存在偏差，见 R2-01、R2-02。推理走本机题库内置 AI，依次完成诊断、聊天和调整预览。 聊天（`.qa/regress-2/shots/real-ai-chat-reply-dark-1280.png`） · 预览（`.qa/regress-2/shots/real-ai-chat-preview-dark-1280.png`） · 应用结果（`.qa/regress-2/shots/real-ai-chat-applied-dark-1280.png`） · 重载后（`.qa/regress-2/shots/real-ai-chat-reloaded-applied.png`）

## 问题

| 编号 | 严重度 | 页面 | 复现步骤 | 实际与期望 | 截图 | 怀疑原因与涉及文件 |
|---|---|---|---|---|---|---|
| R2-01 | P1 | AI 教练 → 应用调整 | 本地 12/7 周一，按上述原话发出「只把下周每天改成 30 分钟」，点击应用调整并确认。 | 建议和最终计划均改 12/8 周二至 12/14 周一。期望只改 12/14 周一至 12/20 周日。同一存档直接在计划全貌输入「下周每天 30 分钟」，日期正确。 | 教练调整（`.qa/regress-2/shots/real-ai-chat-preview-dark-1280.png`） · 直接调整对照（`.qa/regress-2/shots/c10-next-week-preview-dark-1280.png`） | `coach/model.js` 提示模型把相对时间转为绝对日期，`coach/service.js` 使用建议中的 `reasonZh`，`coach/strategy.js` 直接采用其中的绝对日期范围。 |
| R2-02 | P1 | AI 教练 → 建议和排程 | 使用同一次真实回复，查看应用前预览与计划排程。建议承诺暂停写作、口语，词汇只复习。 | 12/9 实际排了写作和 10 个新词，12/13 仍排整套口语。期望建议只承诺排程能执行的限制，或按建议落实并在预览中准确体现。 | 预览中的提议和写作任务（`.qa/regress-2/shots/real-ai-chat-preview-dark-1280.png`） · 已应用（`.qa/regress-2/shots/real-ai-chat-applied-dark-1280.png`） | `coach/strategy.js` 的调整参数只有日期、分钟和加强项；`coach/schedule.js` 继续按阶段分配科目和新学词。 |
| C-06 | P2 | 入门诊断 → 听力计时 | 开始听力诊断，对照清单与计时弹窗。 | 清单指向不存在的「仿真」按钮。期望清单直接使用「自动播放」这个可见标签，或统一两处选项名称。 | 清单（`.qa/regress-2/shots/c06-diagnostic-steps.png`） · 计时弹窗（`.qa/regress-2/shots/c06-listening-mode.png`） | `components/coach/DiagnosticRun.vue` 写死「仿真」，`exam/TimerSetup.vue` 使用「自动播放」。 |
| R2-03 | P2 | 下载中心 · 题库源离线 | 安装大作文与词书，断开题库源并重载，查看已安装列表。 | 大作文 v3 显示「0 篇 · 0 B」，四本词书均显示「0 篇」。实际包可练习，核心册有 1,680 词、食物册有 271 词。期望显示对此类题包有意义的条目数和体积，缺少元数据时可省略该值。 | 离线安装列表（`.qa/regress-2/shots/onb04-installed-offline-dark-1280.png`） · 在线词书（`.qa/regress-2/shots/downloads-vocab-installed-light-1440.png`） | `views/DownloadsView.vue` 离线行对所有类型共用 `counts.units` 和 `mediaBytes`，写作题与词条未计入通用篇目数。 |

## 建议修复清单

1. **P1 · R2-01**　以本地周历解析用户的相对日期，提交前核对教练建议的绝对日期与用户原意。
2. **P1 · R2-02**　让教练建议、预览和排程支持同一组可执行限制，覆盖暂停科目和只复习旧词的场景。
3. **P2 · C-06**　统一听力诊断指引和计时选项名称。
4. **P2 · R2-03**　按题包类型显示已安装内容的数量，或省去不适用的统计。

## 确认正常

- 全新无码配置从欢迎页选公开题包，安装中重载仍可查看进度，完成后能开始练习。核心册 v6 显示 0/1,680，新学入口默认 20 词。切到每日 5 词后，按原报告复跑 `on` 答错、`in` 自评不认识、`as` 拼错后改对和斩掉 `say`，核心册与食物册的结算均通过。 选公开包（`.qa/regress-2/shots/onboarding-public-selected-light-1440.png`） · 下载进度（`.qa/regress-2/shots/onboarding-public-progress-light-1440.png`） · 完成（`.qa/regress-2/shots/onboarding-public-installed-light-1440.png`） · 核心册首页（`.qa/regress-2/shots/vocab-core-first-use-light-1440.png`） · 核心册结算（`.qa/regress-2/shots/core-voc01-group-end.png`） · 核心册错词本（`.qa/regress-2/shots/core-voc01-wrong-list.png`）
- 词汇首次学习走过选义、详情卡、自评、听音、例句填空、拼写与结算。离线能打开词汇首页，已斩词能恢复到复习队列，深色统计可打开。 离线单词页（`.qa/regress-2/shots/vocab-offline-home-dark-1280.png`） · 学习统计（`.qa/regress-2/shots/vocab-stats-dark-1280.png`）
- 新用户可设目标 7.0、6 周、每周七天，完成听读诊断后排出规则计划。计划全貌可查日期、阶段和任务，实际交卷会刷新每日进度。 诊断结果（`.qa/regress-2/shots/c01-diagnosis-result.png`） · 计划全貌（`.qa/regress-2/shots/plan-dark-1280.png`） · 今日进度（`.qa/regress-2/shots/coach-today-dark-1280.png`）
- 真 AI 诊断正常生成，教练回复流转、预览和应用持久化均可完成。小窗深色下仍能操作确认按钮。错因统计与原始判分记录逐条对上。 调整应用（`.qa/regress-2/shots/real-ai-chat-applied-dark-1280.png`） · 错因（`.qa/regress-2/shots/stats-causes-dark-1280.png`）
