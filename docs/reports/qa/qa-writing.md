# 写作巡检报告

## 结论与范围

确认 **8 项问题**，其中 P1 4 项、P2 4 项。本轮未观察到 P0。两个写作题包已安装，四篇正式样本均已交卷并从历史回读。真实 AI 改卷和 OCR 的成功路径尚未完成验收。

- 环境为 2026-12-06 晚间的 Linux 当前工作区构建，应用包标识 `0.2.0`，Electron `41.3.0`，真实本机题库 `127.0.0.1:18780`。实测 1440×900、1280×720，覆盖浅色和深色。Electron 使用独占的 `.qa/writing/cfg`、CDP `39203` 和 3 GiB 内存上限，结束时已按 PID 关闭，题库服务仍在运行。
- 为避免与并行巡检发生端口冲突，本轮使用独占应用后端端口 `39213`，通过 CDP 临时绕过只允许 `28080` 的页面 CSP，并屏蔽外部网络请求。应用、题包和服务端文件均未改动。下载通过真实题库完成。应用产生的草稿、交卷与历史仅保存在隔离配置中。
- 实测时段为新加坡时间 15:28–15:48，早于 DeepSeek 允许调用的 19:30–08:00。本轮真实模型调用为 **0**。改卷和 OCR 的未填码分支由真实本机后端返回 401。另以 CDP 注入固定响应，检查前端接口契约、重改状态和 OCR 确认回填。固定响应对应单独的 24 词测试记录，四篇正式样本仍显示「未改」。

## 已确认问题

| 编号 | 严重度 | 页面 | 复现步骤 | 实际与期望 | 截图路径 | 涉及文件与定位 |
| --- | --- | --- | --- | --- | --- | --- |
| W-01 | P1 | 小作文复盘 · AI 改卷 | 下载小作文包 → 写「家庭花销」并交卷 → 点击 AI 改卷 → 检查本机 POST `/ai/grade/writing` 请求体 | 实际：题面显示原图，参考面板已有两组图表数据，改卷请求只带题干、正文及 `chartDescription` 占位文案「题目附图，图表数据见题干；如有需要请按考生描述判断」。题干没有读数。将该请求送入评分入参解析后得到 `task1:chartMissing`。期望：将可核验的图表数据或原图传入评分流程，使任务完成度能核对考生所报数据。 | 题面与图（`.qa/writing/shots/04-task1-chart-light-1440.png`） · 已有图表数据（`.qa/writing/shots/06-task1-reference-light-1440.png`） | WriteReview.vue（`frontend/src/views/WriteReview.vue#L39`） 固定传入占位文案，scorer.mjs（`bankserver/grader/scorer.mjs#L65`） 将其识别为缺图。请求内容已在本机后端认证前捕获。 |
| W-02 | P1 | 写作复盘 · 估分范围 | 用评分接口格式回放 `overallBand: 6.5`、`estimatedBandRange: {lower: 5.5, upper: 7.5}`，`confidence` 的上下界为空 → 查看估分卡 | 实际：页面只显示「估分 6.5」。用现有校准文件离线计算，服务端确实可以为 Task 2 的 6.5 算出 5.5–7.5，前端解析同一对象返回空。期望：显示「估分 6.5」和「大致 5.5–7.5」。 | 估分卡（`.qa/writing/shots/23-fixture-missing-score-range-light-1440.png`） | http.mjs（`bankserver/grader/http.mjs#L45`） 返回 `estimatedBandRange`，band.ts（`frontend/src/lib/band.ts#L10`） 未读取该字段。 |
| W-03 | P1 | 写作复盘 · 「切题」批注 | 回放含 `type: "task"` 的批注 → 滚到逐句批注 → 在 1280×720 或 1440×900 查看 | 实际：1280×720 下，「切题」标签宽 484 px，几乎占满 500 px 的批注行。正文从窗口 x=1239 开始并溢出右缘，左侧同类高亮也被撑成整行。1440×900 同样能看到正文溢出。期望：标签按文字宽度展示，批注正文在卡片内换行，原文在句内高亮。 | 1280×720（<code>.qa/writing/shots/28-fixture-tas&#107;-annotation-layout-light-1280.png</code>） · 1440×900（`.qa/writing/shots/24-fixture-overlapping-annotation-light-1440.png`） | WriteReview.vue（`frontend/src/views/WriteReview.vue#L118`） 将类型直接作为类名，与 coach.css（`frontend/src/styles/coach.css#L54`） 的全局 `.task` 规则冲突。 |
| W-04 | P1 | 写作复盘 · 逐句批注定位 | 回放同一句的整句批注和其中 `public institutions` 的用词批注 → 点击右侧用词批注 | 实际：右侧显示 3 条且能选中用词批注，左侧只有 2 个高亮，找不到该用词批注的定位目标。期望：每条可点击批注都能定位到原文对应范围，支持重叠时选中具体批注。 | 选中用词批注（`.qa/writing/shots/24-fixture-overlapping-annotation-light-1440.png`） | WriteReview.vue（`frontend/src/views/WriteReview.vue#L55`） 跳过重叠区间但仍渲染右侧条目，scorer.mjs（`bankserver/grader/scorer.mjs#L273`） 可以返回重叠批注。 |
| W-05 | P2 | 写作 · 我的作文 | 进入「我的作文」→ 打开一条 → 点复盘左上角返回 → 继续找下一篇 | 实际：返回写作目录时切到「题目」，逐篇复盘需反复点「我的作文」。四篇均可复现。期望：返回进入时的历史列表。 | 进入前的历史（`.qa/writing/shots/14-history-dark-1440.png`） · 返回后的题目页（`.qa/writing/shots/26-back-from-history-resets-tab-light-1440.png`） | WritingView.vue（`frontend/src/views/WritingView.vue#L11`） 将默认视图设为 `cards`，WriteReview.vue（`frontend/src/views/WriteReview.vue#L69`） 的返回路由未携带历史入口状态。 |
| W-06 | P2 | 小作文 · 家庭花销 | 打开「家庭花销」→ 阅读英文题干 | 实际：`The charts below shows` 主谓不一致。期望：`The charts below show`。 | 题干（`.qa/writing/shots/04-task1-chart-light-1440.png`） | `writing-task1` v2，题目 `2072964794630602753`。 |
| W-07 | P2 | 大作文 · 全球建筑趋势 | 搜索「全球建筑趋势」→ 开始写作 → 阅读英文题干 | 实际：`but today, world are becoming more and more similar` 有语法错误，且主语从建筑变成了 world。期望：经题库文本复核后，明确现在趋同的是各地建筑，例如 `but today, buildings around the world are becoming more and more similar`。 | 题干（`.qa/writing/shots/21-task2-architecture-prompt-light-1280.png`） | `writing-task2` v2，对应 `Global Building Trends` 题干。 |
| W-08 | P2 | 写作做题 · 字数 | 开始写作 → 作文框只输入 `---` | 实际：显示 `Word count: 1`。期望：无字母或数字的独立标点按 0 词计数，词内连字符和撇号仍按词处理。 | 字数显示（`.qa/writing/shots/18-wordcount-punctuation-light-1280.png`） | writing.ts（`frontend/src/lib/writing.ts#L22`） 的计数正则将一串连字符或撇号匹配为一个词。 |

## 四篇交卷记录

同一题型用同一题目写两篇，以便后续比较。目标档位是选材和写作难度，尚无 AI 实际估分。四篇均逐字核对过复盘原文与输入，刷新后仍有四条正式样本可回读。

| 题目 | 写作目标 | 字数 | 复盘记录 ID | 真实 AI 状态 |
| --- | --- | ---: | --- | --- |
| Task 1 · 家庭花销 | 约 7 分。给出清晰概述，按类别与国家比较数据 | 191 | `lwmxcys5ap12b76d5e` | 未改 |
| Task 1 · 家庭花销 | 约 5 分。概述含糊，漏写一个关键数值，故意保留主谓错误 | 152 | `lwmxcys6w95ea9d22d` | 未改 |
| Task 2 · 收入平等影响 | 约 7 分。明确部分同意，展开收入差距和公共服务两个论点 | 271 | `lwmxcys7x7301d7587` | 未改 |
| Task 2 · 收入平等影响 | 约 5 分。论证重复，句法较简单，故意保留搭配和语法错误 | 260 | `lwmxcys9er1efb6700` | 未改 |

## 确认正常

- 真实题库下载并安装「小作文高频」v2 的 124 题和「大作文高频」v2 的 252 题。写作目录能切换专辑并搜索题目。小作文图表可打开、放大查看并滚动到第二张图。安装结果（`.qa/writing/shots/01-packs-installed-light-1440.png`） · 第二张图（`.qa/writing/shots/20-other-goods-chart-light-1280.png`）
- Task 1 和 Task 2 默认计时分别为 20、40 分钟。暂停期间读数保持不变，继续后可作答。退出后重开原题恢复草稿与计时，复盘里的「再写一次」打开空白作答。24 词的大作文交卷前显示低于 250 词的提醒，确认后可以提交。草稿恢复（`.qa/writing/shots/15-task1-draft-restored-dark-1280.png`） · 字数不足提醒（`.qa/writing/shots/22-short-essay-confirm-light-1440.png`）
- 小作文参考的图表数据、写作提纲、范文、中文讲解和好用表达均可查看。抽查「家庭花销」两张图的读数与参考摘要相符。表达可收藏并取消。大作文参考按题型展示提纲、范文、讲解和表达。打开「做题时隐藏写作参考」后，两种题型在作答页均隐藏参考入口，交卷后仍可展开参考。小作文参考（`.qa/writing/shots/06-task1-reference-light-1440.png`） · 大作文参考（`.qa/writing/shots/08-task2-reference-light-1280.png`） · 隐藏后复盘参考（`.qa/writing/shots/13-review-reference-available-dark-1280.png`）
- 「我的作文」按交卷顺序展示记录，四条都能回到对应复盘并读到原文。页面刷新后四条保留。正式样本历史（`.qa/writing/shots/14-history-dark-1440.png`） · 刷新后历史（`.qa/writing/shots/29-history-after-reload-light-1280.png`）
- 未填访问码时，改卷提示能打开填码窗口。上传手写稿能打开文件选择器并接收生成的英文手写体 PNG，随后显示填码提示。取消识别时已有草稿保持原样。改卷填码（`.qa/writing/shots/17-grade-access-dialog-dark-1280.png`） · OCR 填码提示（`.qa/writing/shots/19-ocr-access-gate-light-1280.png`） · 手写体测试图（`.qa/writing/shots/ocr-english-handwritten-fixture.png`）
- 固定响应验证了四项讲评渲染、非重叠批注双向定位、重新改卷期间保留旧分、失败后可重试、重试结果更新同题历史并可回读。OCR 固定响应可编辑，确认后追加到已有作文。重改中（`.qa/writing/shots/25-fixture-regrade-pending-light-1440.png`） · OCR 回填（`.qa/writing/shots/27-fixture-ocr-appended-light-1440.png`）

## 待真实 AI 验收

四篇的实际估分及区间、四项讲评之间的一致性、分数与讲评是否自洽、模型生成批注的定位和准确性、真实重新改卷结果，以及手写图识别准确率，均需在允许时段通过真实题库 `/v1/ai/*` 验证。四篇未改记录和手写体 PNG 已保留。本轮固定响应样本的记录 ID 为 `lwmxcyv5e312f030c0`。

## 建议修复清单

1. **P1 W-01** 为有图 Task 1 传入可核对的图表摘要或原图，并用「家庭花销」的正确和错误读数复测任务完成度。
2. **P1 W-02** 对齐 `estimatedBandRange` 前后端字段，在个体置信区间为空时也验证后端估分范围能渲染。
3. **P1 W-03、W-04** 限定教练任务样式作用范围，修复切题批注的正文溢出，并保证每条重叠批注都有可用定位。
4. **P2 W-06、W-07** 复核两道英文题干，更新写作题包。
5. **P2 W-05、W-08** 从复盘返回时恢复历史页，修正独立标点的词数。
