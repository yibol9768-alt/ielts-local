# coach 后端：配合产品改版的学习计划改动

- 任务：`briefs/ds-coach-pm.md`（依据 `reports/pm/PM-SPEC.md` §6、§3.4、§3.5、§4.3、§4.4）
- 范围：只改 `localapp/app/dist-electron/main/coach/`；`preload/index.cjs` 只加三个方法的注册。未改 frontend，未 push，未打印访问码。
- 备份：`jfxz-backup/ds-coach-pm-20261207-044236/`（coach/、trainerBridge.js、test/ 原样副本）

## 改了什么

### 1. 题包装好后补题 `refillMaterials()`（item 1）

- 新增 `CoachService.refillMaterials()`（`service.js`）。只处理「今天及以后、预算 > 0、且缺内容」的日子：`needsMaterials`、`unallocatedMinutes > 0`，或当天没有任何任务。其余日子连同未完成任务原样保留。
- 保留：`strategy`（摘要、阶段、里程碑、`strategySource`）、计划 `id` / `createdAt` / `startDate` / `endDate`；已完成和部分完成的任务及其状态都不动。新任务 `plannedAt` 记为本次补题时间；补题后重新按练习记录核对状态。
- `schedule.js` 的 `expandSchedule` 增加 `refill: { dates }`：指定日期保留全部已有任务、只补剩余分钟，其他日期整日原样穿过（并沿用 `lastMock` 等状态）。
- 返回计划本身，另带 `refilled: { days, tasks }`；同时带 `weeks`，前端可直接刷新。无内容可补返回 `{days:0,tasks:0}`，可重复调用。补上新题时更新 `revision`，让旧督学点评和调整预览失效。
- 优先级沿用计划的 `priorityTypes`（转成排程用的 `{skill, questionType, labelZh}`），不重新跑诊断，避免补题变慢或依赖 AI。

### 2. 手动打勾 `setTaskStatus({ id, status })`（item 2）

- `done` / `partial` / `todo` 三种状态；写 `task.manual:{status,at}`，`done` 写 `doneAt`，`todo` 清 `progress`。
- `progress.js` 的 `refreshProgress` 对 `task.manual` 的任务直接跳过，自动核对（练习记录匹配）不再覆盖用户的选择——包括「手动取消打勾后又因为历史记录被自动打回 done」这种情况。
- 口语「复制资料包」记 `partial`：口语在外部 App 练，应用拿不到录音/练习记录（API.md 已写明）。
- 返回 `{ task, plan }`（plan 带 `weeks`）。错误码：`COACH_PLAN_REQUIRED`、`COACH_INVALID_TASK`、`COACH_INVALID_TASK_STATUS`、`COACH_TASK_NOT_FOUND`。

### 3. 计划第 1 天的督学消息不提「昨天」（item 3）

- `service.js`：`dailyData` 增加 `dayNumber`、`firstDay`；`dailyFacts` 在 `firstDay` 时只说「今天是计划第 1 天，安排了 N 项任务，共约 M 分钟」+ 快慢结论，不再出现昨日完成数、昨日正确率、前天对比。`dailyAdvice` 的「落后劝调整」也在第 1 天关掉。
- `dailyKey` 加入 `plan.startDate`，第 1 天的文案单独成一条缓存，不会和之后的日报串。
- `model.js`：`DAILY_PROMPT` 明确「第几天为 1 时不提昨天、不写昨天缺少正确率」，上下文带 `第几天`/`初日`；`service.js` 对 AI 返回的正文再按句去掉含「昨天/昨日」的句子（`dropSentences`），模型偶尔越界也不漏。

### 4. 策略文案不暴露内部约束（item 4）

- `strategy.js` 新增 `cleanCopy` / `dropSentences` / `sanitizeStrategyCopy`。`PLAN_PROMPT` 增加要求：只写学员看得懂的目标和侧重，不提材料来源、系统规则或内部限制（「虚构题包」「官方真题」「真题」「题包」「题库」）。
- 输出后处理：`buildPlan` 拿到 AI 策略后统一过 `sanitizeStrategyCopy`，按分句删掉含这些说法的片段（保留同一句里正常的半句），清残留标点；摘要被删空用规则策略摘要兜底，阶段目标/周重点/里程碑为空时有默认值。阶段日期、占比、里程碑日期不受影响。
- 督学建议也过 `cleanCopy`；规则模板本身已核对不含这些字样（有单测覆盖）。

### 5. 连续打卡统一口径（item 5）

- 口径：**打卡日 = 当天完成计划任务 ≥1 项，或当天背单词 ≥10 个**（新学/复习/斩词按词条去重，`CHECKIN_WORDS = 10`）。
- `progress.js` 新增 `checkinDays(backend, plan, today)`、`streakOf(days, today, rest)`、`restDays(plan)`、`mergeCheckins(backend, days)`；`paceAndStreak` 支持外部传入打卡日与休息日。
- `today().streak` 与新增的 `checkin()` 用同一函数，返回同一个数。今天还没打卡时从昨天往前数；计划里 `budgetMinutes === 0` 且没有任务的休息日不计数、也不打断连续。
- 单词页的打卡日历读 `vocab:checkins`。coach 每次计算后把统一口径的打卡日**并入**这个键（只增不减），所以单词页/报告页的「连续打卡」和 coach 的 `streak` 是同一份数据。API 见下。

### 6. 接口/IPC 与文档

- `bridge.js` 注册 `trainer:coach-checkin`、<code>trainer:coach-set-tas&#107;-status</code>、`trainer:coach-refill-materials`。
- `preload/index.cjs` 最小注册：`coach.checkin()`、`coach.setTaskStatus({id,status})`、`coach.refillMaterials()`。
- `coach/API.md` 更新：调用表新增三行，`today()` 增加 `checkin`；新增「手动打勾」「补题」「连续打卡（全应用唯一口径）」「督学消息与策略文案」小节；错误码补充；写明题包从 GitHub Release 下载、安装不需要访问码，访问码只影响 AI。

### API 摘要（供前端包 B/C 使用）

```
window.trainer.coach.checkin()
  -> { streak, days: ["YYYY-MM-DD", ...], today: { date, checked, planTasksDone } }
window.trainer.coach.setTaskStatus({ id, status })   // done | partial | todo
  -> { task, plan }                                   // plan 已含 weeks
window.trainer.coach.refillMaterials()
  -> plan + { refilled: { days, tasks } }
window.trainer.coach.today()
  -> { ...原有字段, streak, checkin: { streak, days, today } }
```

## 验证结果（均为前台运行，退出码 0）

| 命令 | 结果 |
|---|---|
| `node --check` 全部 `coach/*.js`、`coach/test/*.mjs`、`preload/index.cjs` | 全部通过 |
| `node --test localapp/app/dist-electron/main/coach/test/coach-pm.test.mjs` | 10/10 通过（新增单测） |
| `ELECTRON_RUN_AS_NODE=1 electron --test coach/test/quickfix.mjs` | 3/3 通过 |
| `ELECTRON_RUN_AS_NODE=1 COACH_SQLITE_MODULE=… electron coach/test/fix-vocabcoach.mjs` | PASS（C-03 / C-04 / C-10） |
| `COACH_SQLITE_BINDING=… electron --no-sandbox --ozone-platform=headless --disable-gpu coach/test/integration.mjs` | PASS coach backend（30 天模拟、策略校验与重试、诊断、IPC/提醒、麦克风）；30 天打卡序列 `1,2,2,1,7,26`，与统一口径一致 |
| `COACH_TEST_QUICKFIX=1 node coach/test/real-ui.mjs` | **未通过：环境问题**。脚本在进入 coach 功能前先断言本机 `/ai/status` 为 `ready`，实际 `data.status` 为 `undefined`（AI 网关当前未就绪），断言失败；失败点早于任何 coach 代码，且应用窗口已正常加载（说明新 preload 可用）。没有为此重启/改动任何服务 |

新增单测 `coach/test/coach-pm.test.mjs` 覆盖：

1. 补题：只补缺内容的日子、保留已做/待办任务和计划标识、策略不变、二次调用为空操作；
2. 手动打勾：自动已完成的任务改回 todo 后不被自动核对改回、口语 partial 保留、done 写入 `doneAt`、非法状态/任务/无计划的错误码；
3. 第 1 天督学不提「昨天」且含任务数与分钟数；非第 1 天仍保留昨日回顾；
4. 文案过滤：内部说法被删除、整段被删空时兜底、周重点/里程碑处理、规则模板本身干净；
5. 打卡口径：计划任务 ≥1 或背词 ≥10、9 个词不算、无计划时按背词算、休息日不打断、`vocab:checkins` 合并只增不减。

## 还剩什么

1. **前端未接（按任务范围不改 frontend）**：B 包需要接 `setTaskStatus` / `refillMaterials`（题包装好后自动调用并提示「已补上具体题目」），任务行加手动打勾；C/B 包的单词页和报告页改用 `coach.checkin()` 或 `window.trainer.coach.today().streak`。当前单词页仍在前端用自己的缓存计算连续天数：数据源已统一到 `vocab:checkins`，但页面打开期间 coach 新写入的打卡日要等 `loadVocab(true)` 才看得到。
2. **real-ui 验收**：需要 AI 网关 `/ai/status` 为 `ready` 才能跑；本次未通过是网关未就绪，不是 coach 改动导致。待网关可用后建议按原命令重跑一次（含真实 AI 策略、督学、聊天）。
3. **真实 AI 文案**：提示词约束 + 后处理过滤已实现并单测，但没有跑真实模型验证「模型是否还会在 JSON 字段里塞内部说法」；建议 real-ui 重跑时顺便看一眼策略卡文案。
4. **旧计划兼容**：补题的「休息日」按 `budgetMinutes === 0` 判断；更早的计划若没有 `budgetMinutes`，空任务日会被当成休息日（不影响已有任务，只影响补题选择）。
5. 手动 `todo` 的任务不再认领当天的练习记录，理论上同一天若还有同材料的重复任务，记录可能归到另一项；现有排程不会产生同日同材料重复任务，暂不处理。
