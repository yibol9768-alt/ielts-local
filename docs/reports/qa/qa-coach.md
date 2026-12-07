# 雅思训练巡检 · 学习计划、强弱项、教练、提醒与统计

**发现 10 项：P1 4 项，P2 6 项。** 本轮可验证范围内未见 P0。优先修复诊断后续流程中断、整套口语打不开，以及诊断和复盘进度使用了不符合任务要求的练习证据。

## 环境与覆盖

- 2026-12-06 晚（PST），Linux 无头 Electron，应用版本 0.2.0。使用最新的 `localapp/app` 副本和空白独占配置 `.qa/coach/cfg`，在 `MemoryMax=3G` 的用户 scope 中运行。CDP 端口为 39206，使用真实本机题库 `127.0.0.1:18780` 下载公开的入门模考和词书。为避开并行巡检占用的默认 API 端口，本实例使用 39306，并用 CDP 临时放行渲染器对本地 API 的访问。源码、现有用户数据和题包原件保持原样。
- 检查 1440×900 和 1280×720，浅色和深色各巡看今天、计划全貌、强弱项、教练与统计。所有练习记录由独占配置内的真实界面交卷产生。未改系统时钟或构造历史记录，连续多日的打卡和计划履历未验证。
- 本次处于新加坡时间约 15:28–15:49，早于获准的 19:30 DeepSeek 开始时刻。真实推理调用为 **0**。AI 诊断解读、AI 生成计划、教练答疑和聊天建议应用均待实测。本轮核对了无访问码状态、规则诊断、规则计划和计划全貌里的直接调整。
- 提醒的设置、重启后回显和关闭已核对。到达设定时间时，无头实例的 `libnotify` 记录了 `Failed to connect to proxy`，因此实际桌面弹出、点击回到今天、当天去重与做完后免打扰均未确认，也未把宿主通知服务故障列为应用缺陷。

## 问题明细

| 编号 | 严重度 | 页面 | 复现步骤 | 实际与期望 | 截图（.qa/coach/shots/） | 怀疑原因与文件 |
| --- | --- | --- | --- | --- | --- | --- |
| C-01 | P1 | 入门诊断 → 强弱项 → 学习计划 | 新用户选择「先做诊断」，交完听力和阅读，点「出诊断结果」→「看完整分析」→「今天」或侧栏「学习计划」。 | 返回后显示第 1 步向导，刚才的「按诊断结果生成计划」入口消失。期望回到已完成的诊断结果，保留根据诊断排计划的入口。 | 诊断结果（`.qa/coach/shots/15-diag-result-light.png`） · 返回后（`.qa/coach/shots/18-today-plan-light.png`） | `frontend/src/components/coach/DiagnosticRun.vue:46` 在查看结果时清空诊断计划。结果只留在组件状态，`frontend/src/views/CoachToday.vue:19` 重建时根据是否有诊断计划选页。 |
| C-02 | P1 | 今天 → 口语整套练习 | 安装「入门模考 · 第 1 套」，生成包含该套口语的计划，点击今天的「整套练习」。再从「口语 → 模考与记录」打开同一套。 | 计划入口显示「没有可练的题目」，并提示题包可能停用或删除。同一题包从口语题库能正常打开 10 题。期望两处进入同一份整套练习。 | 今天入口（<code>.qa/coach/shots/31-tas&#107;-speaking-light.png</code>） · 题库入口（`.qa/coach/shots/41-bank-speaking-set-1280-dark.png`） | `localapp/app/dist-electron/main/coach/schedule.js:157` 同时填入话题和套题 ID，`frontend/src/lib/coach/nav.ts:21` 在话题 ID 存在时走 `topic` 路由。 |
| C-03 | P1 | 诊断结果、强弱项、统计 | 听力整套不播放、不作答即交卷。按原文答完阅读 40 题后出结果，再看强弱项与统计。 | 听力 0/40 可作为交卷成绩保留，但诊断直接估为 1.0–1.5 分，把三个题型列为薄弱项，规则解读和计划继续使用这些结论。统计同屏显示听力「40 题有答案」和「没作答 40」。同一批记录在「不清楚」向导里又估为 3.5。期望标出零作答、诊断证据不足并引导重测，区分已判分与实际作答，统一估分口径。 | 空卷（`.qa/coach/shots/11-diag-listening-review-light.png`） · 强弱项（`.qa/coach/shots/16-diagnosis-overview-light.png`） · 统计（`.qa/coach/shots/39-stats-1280-dark.png`） · 向导估分（`.qa/coach/shots/44-wizard-unknown-after-practice-1280-dark.png`） | `localapp/app/dist-electron/main/coach/analysis.js:203` 按判分正确率筛弱项，`frontend/src/views/StatsView.vue` 用已判分数渲染「有答案」，`frontend/src/components/coach/SetupWizard.vue:33` 独立换算估分。 |
| C-04 | P1 | 今天 → 复盘进度 | 当天交诊断听力空卷后，首次生成规则计划。计划排入两项「错题复盘并重做」，生成后立即看今天和计划全貌。 | 没打开复盘、没重做，今天已是 2/4，累计 24 分钟，计划提示「超前 2 天」。期望复盘任务至少有原记录之后的重做或对应复盘证据，同一次练习不应完成由它派生的任务。 | 新计划自动勾选（`.qa/coach/shots/25-today-plan-light.png`） · 计划进度（`.qa/coach/shots/26-plan-overview-light.png`） | `localapp/app/dist-electron/main/coach/schedule.js:166` 保存原尝试 ID，但 `localapp/app/dist-electron/main/coach/progress.js:127` 对复盘仍按题目 ID 认领当天记录，未排除导致该复盘任务的原记录。 |
| C-05 | P2 | 向导 → 当前水平 | 全新用户无记录时选择「先做诊断」。 | 同时出现「做完自动出诊断报告」和「计划会按中等水平起步」两段提示，让人误以为诊断结果不会用来排计划。期望只显示诊断分支提示，将历史估计说明限定在「不清楚」分支。 | 两个提示（`.qa/coach/shots/06-wizard-diag-double-copy-light.png`） | `frontend/src/components/coach/SetupWizard.vue` 的 `v-else` 仅配对自评条件，诊断分支也进入历史估分提示。 |
| C-06 | P2 | 入门诊断 → 听力 | 从诊断清单打开听力，保持默认模式点「开始考试」。 | 清单写「按考试时长计时」，实际默认「手动播放」且不限时。期望诊断默认采用与说明相符的模式，或明确提示用户可选手动和仿真模式及其区别。 | 诊断清单（`.qa/coach/shots/08-diag-ready-light.png`） · 默认开始后（`.qa/coach/shots/10-diag-listening-light.png`） | `frontend/src/components/coach/DiagnosticRun.vue` 使用通用计时文案，`frontend/src/exam/TimerSetup.vue:7` 默认听力为 `manual`。 |
| C-07 | P2 | 今天、教练 → 倒计时 | 向导选择「还没定」，按 6 周生成计划。分别看今天、教练、计划全貌。 | 今天写「距考试还有 41 天」「考试倒计时」，教练也写「距考试 41 天」。计划全貌正确显示「距计划结束」。期望没有考试日期时，各页均用「距计划结束」。 | 今天（`.qa/coach/shots/25-today-plan-light.png`） · 教练（`.qa/coach/shots/37-coach-gate-1280-light.png`） · 计划对照（`.qa/coach/shots/26-plan-overview-light.png`） | `frontend/src/views/CoachToday.vue:118` 和 `frontend/src/views/CoachChat.vue` 有固定考试文案，计划页已按日期来源切换。 |
| C-08 | P2 | 计划全貌 → 策略日期 | 本地时间 12 月 6 日 23:42 生成计划，查看今天和计划全貌。 | 今天和日历是 12 月 6 日，策略卡却显示「12 月 7 日生成」。期望时间戳统一按本地日期展示。 | 生成时的今天页（`.qa/coach/shots/25-today-plan-light.png`） · 计划全貌（`.qa/coach/shots/26-plan-overview-light.png`） | `frontend/src/views/CoachPlan.vue:100` 取 `createdAt.slice(0, 10)`，直接显示 UTC 日期。 |
| C-09 | P2 | 强弱项 → 趋势 | 同日交两套后滚动到趋势。阅读已经有 40 道全对。 | 趋势仍显示「题量不足 10 题」，标题写「最近一半的题 vs 之前」。后端实际对比近两段各 7 天的记录，这次缺前一段数据。期望显示真实对比周期和缺少上一周期记录的原因。 | 趋势与阅读题量（`.qa/coach/shots/40-diagnosis-trend-1280-dark.png`） | `frontend/src/views/CoachDiagnosis.vue:153` 的标题及回退文案与 `localapp/app/dist-electron/main/coach/analysis.js:239` 的周期定义不一致。 |
| C-10 | P2 | 计划全貌 → 调整计划 | 每天 60 分钟，周日完成当天写作后，依次测试快捷项「这周比较忙，每天减到一半左右」和输入「下周每天 30 分钟」。 | 快捷项把周日从 60 降到 44 分钟，未解释已有 44 分钟完成、为何无法减半。「下周每天 30 分钟」的预览又把下周一排成 44 分钟，并在已结束任务的本周日将总量从 44 增至 60。期望说明已完成任务或最小任务粒度造成的超额，限定调整日期，预览清楚标出影响范围及无法满足的日期。 | 本周快捷项（`.qa/coach/shots/35-plan-busy-preview-1280-light.png`） · 下周 30 分钟（`.qa/coach/shots/43-plan-next-week-30m-1280-dark.png`） | `localapp/app/dist-electron/main/coach/strategy.js:165`、`schedule.js` 及 `service.js` 负责解释日期和重新排程，`frontend/src/components/coach/AdjustDialog.vue` 只展示结果差异，缺少超额或跨范围解释。 |

## 确认正常

- 全新用户可以在已定日期、按周数准备、自评、不清楚和先做诊断之间切换。实际保存并生成了「无日期＋自评」规则计划，随后从修改目标保存「有日期＋不清楚」，计划显示 1 月 31 日考试、56 天周期。修改前的听读和写作记录继续可查。
- 真实题库的诊断能打开听力四部分和阅读三篇。从解析返回时，两项分别自动完成。阅读三篇均按原文作答，40/40，结果页显示阅读 9.0。写作与口语缺少可估分样本时，完整诊断留空对应分数和总分。
- 规则诊断能列出题型样本、逐 Part 正确率和错因。空卷的 40 题归入「空着没答」。弱项专项能列出题目及目标题号。
- 今天页的写作任务打开指定题目。提交后回今天，写作自动打勾，进度从 2/4 变为 3/4。计划全貌可查看四阶段、日历选中日的任务、每周统计和里程碑。直接调整能预览、应用和保留已完成项。
- 统计页与判分记录的数值一致：阅读 3 篇 40/40，听力 4 篇 0/40，合计 7 篇 80 题，写作交卷后为 1 篇。点最近练习可进入相应解析。
- 两种尺寸和两种主题下，关键页均可打开，未发现页面整体横向溢出。1280×720 下调整弹窗的底部按钮可操作。未填写访问码时，教练页给出明确入口，访问码输入框默认遮盖。

## 建议修复清单

1. **P1 · C-01、C-02**　保留诊断结果后的计划生成入口。整套口语显式使用套题 ID 跳转。
2. **P1 · C-03、C-04**　分离考试得分和诊断样本资格。复盘完成匹配排除原始尝试。
3. **P2 · C-05、C-06、C-07、C-08、C-09**　统一向导、诊断计时、倒计时、日期和趋势文案的展示口径。
4. **P2 · C-10**　调整预览显示适用日期与预算约束，解释保留已完成任务造成的超额，避免无提示重排范围外的任务。
