# 学习计划与督学接口

新版 Electron 页面通过 `window.trainer.coach` 调用主进程。学习设定、计划、当日点评、聊天和提醒日期存于本地用户 SQLite。模型调用通过现有 AI 模块使用题库源和访问码，沿用内置 AI 网关、SSE 和指标日志。[AI 接口](../ai/API.md)

## 调用与事件

| 方法 | 成功返回 |
|---|---|
| `getProfile()` / `saveProfile(profile)` | 用户设定或 `null` |
| `generatePlan({useAi})` / `getPlan()` | 计划。未生成时 `getPlan()` 返回 `null` |
| `today()` | `{date,tasks,pace,streak,message,stale}`。当天点评有效时返回 `message`。旧点评已失效时返回 `message:null, stale:true` |
| `dailyMessage({force?})` | `{text,generatedAt,source,stale}`。当地日期、计划版本、快慢状态及天数、当日及昨日任务状态一致时复用缓存。`force:true` 可刷新 |
| `previewAdjust({reasonZh})` | 调整预览。应用时尽可能复用预览策略，并重新读取已完成任务 |
| `adjustPlan({reasonZh})` | 应用后的计划。保留原计划 ID、历史日期和今天及以后已完成的任务 |
| `chat.history()` / `chat.send(text)` | 历史数组 / 助手消息。每条消息为 `{id,role,text,createdAt,proposal?,applied?}`。建议为 `{reasonZh,summaryZh}` |
| `chat.clear()` | 空历史数组。清空时尚在生成的回复不会写回历史 |

`onPlanProgress(cb)`、`onMessageChunk(cb)`、`chat.onChunk(cb)` 的载荷均为字符串，注册后返回取消订阅函数。增量用于临时渲染，调用结束后以返回正文为准。聊天的调整建议随最终消息返回。应用相同原因的建议后，历史中的对应助手消息会带上 `applied:true`。

`today().stale` 为 `true` 时，可调用 `dailyMessage()` 重新获取点评。点评中的完成情况、正确率和快慢由程序按当前数据写出，AI 提供今日练习建议。生成过程中快慢或任务状态又变动时，本次调用返回按最新状态生成的规则点评及 `stale:true`。下次调用可重新生成 AI 点评。

IPC 失败返回 `{ok:false,code,error,status,data?}`。常见代码为 `COACH_INVALID_PROFILE`、`COACH_PROFILE_REQUIRED`、`COACH_PLAN_REQUIRED`、`COACH_PLAN_ENDED`、`COACH_PLAN_BUSY` 和 `AI_CONVERSATION_BUSY`。未配置访问码时，计划和点评使用规则，聊天返回 `AI_NOT_CONFIGURED`，并带有 `data.required:"bankAccessCode"`。已配置时，聊天沿用网关的访问码、限流与服务不可用错误。策略调用先严格校验并兼容围栏或前后说明，校验失败或请求失败时再尝试一次，之后使用规则策略。计划的 `strategySource`、`strategyAttempts` 和可选 `strategyFallbackCode` 可用来区分生成结果。

## 日历、任务和目标

- 日期使用设备当地时区。周计划从生成日开始，按自然日覆盖 N 周。给定考试日期时，最后一个练习日是考前一天。星期日对应 `0`。日期运算以日历日期为单位，跨夏令时的日期连续。
- `strategy.phases[].focus` 为 0–1 的时间占比，五项之和为 1。阶段首尾日期均含当天。阶段可包含 `weeklyGoalsZh`。计划的 `weeks` 按周一至周日汇总重点、完成项、部分完成项和计划分钟。
- `days[]` 可含 `budgetMinutes`、`unallocatedMinutes` 和 `needsMaterials`。排程优先选未练的真实单元，平衡 Part，并考虑高频数据。练过的单元可重做，优先回顾低正确率的练习。在短学习时段内，单项分钟是计划预算。题库不足时，剩余分钟记为未分配。整卷由足够的真实 Part 组成，阅读需 60 分钟、听力需 40 分钟。
- 组卷任务的 `target.compose` 含 `channel`、按槽位排序的 Part ID 数组 `parts`，以及可直接传给现有 `POST /practice/v1/mixed-practice/manual-compositions` 的 `selections:[{unitId,albumId,partId,slot}]`。组卷提交后按真实子卷 ID 核对完成。阅读或听力复盘任务的 `target.channel` 和 `target.unitId` 可用于重新做题。
- 口语目标使用 `target.speakingTopicId`。旧版整套口语题同时带 `target.speakingSetId`，可走现有整套练习入口。词汇目标用 `target.vocabBook` 指向词书包 ID，`newWords` 和 `reviewWords` 分别为新学及复习目标数。
- 用户未自评时，计划可返回 `estimatedCurrentBand`。读听依据最近有判分的单元估算，写说使用已保存的评分。只有实际四科信息都存在时才估算总分。
- 规则调整识别常见中文表达，例如「这周忙，每天 35 分钟，加强写作」。新预算低于今天已完成任务的分钟数时，已完成项保留，剩余分钟减到零。

## 打勾、快慢和连续天数

完成状态来自 SQLite 的读听及写作交卷记录、保存的口语问题练习记录，以及按词书与词条去重的背词日志。草稿和词汇回测事件不计入。口语话题要完成任务指定的问题，模考要提交匹配的整卷。部分完成时任务包含 `progress:{done,total}`。先匹配计划当天的目标，再用当天尚未归属的同目标练习打勾未来的非词汇任务。每条有效记录至多计入一项任务。已确认完成保留，避免口语记录只保存最近一次时间时把历史任务撤销。

`expectedPct` 是截至昨天应完成的计划分钟占比。`actualPct` 按已完成任务的分钟和部分任务的完成比例加权，包含今天做完的练习和提前完成的任务。计算快慢时，将实际累计分钟按日期从头填入每日计划，填满的学习日和最后一天填入的比例相加，得到等效学习天数。它与截至昨天的计划学习日数之差小于半天时为 `on_track`，否则按方向返回 `ahead` 或 `behind`。`deltaDays` 以学习日四舍五入，超前为正，落后为负。前一天完成了应做任务时，今天尚未开始也可保持正常。休息日不占学习日，也不打断连续打卡。今天尚未完成时沿用截至昨天的连续天数。

应用运行时在当地提醒时间之后检查当日计划。当日还有待办时最多通知一次，通知点击打开「今天」。如果应用在预定提醒时间后启动，会在当日补发。提醒仍取决于系统通知权限和 Electron 平台支持。

## 验证入口

用与应用匹配的 Electron 和 SQLite 原生模块运行 `test/integration.mjs`。脚本使用临时本地用户目录，导入实际题包，并写入模拟的练习记录。设置 `COACH_TEST_DEEPSEEK=1` 时通过本机题库网关串行验证真实模型。可加 `COACH_TEST_CASE=2` 单跑写作时长的模型用例。设置 `COACH_TEST_SCREENSHOT` 可保存实际 Electron IPC 验证页截图。Linux 的 SQLite ABI 可以通过 `COACH_SQLITE_BINDING` 指定。[复现命令与结果](../../../../../reports/coach-backend.md)

## 强弱项诊断

| 方法 | 返回 |
|---|---|
| `profileAnalysis()` | `{bands,overall,types,parts,causes,timing,trends,criteria,strengths,weaknesses,update,diagnostic,revision}`。同时提供题型和错因百分比明细，以及最近整套的提交记录 |
| `startDiagnostic({writing?,speaking?,restart?,readOnly?})` | `{id,startedAt,completedAt,status,steps,tasks,missing}`。每一步包含 `target`、预计分钟、是否选做和完成状态。`readOnly:true` 时按最新记录读取当前会话，未开过诊断则返回 `null` |
| `diagnosisReport({force?})` | `{text,generatedAt,source,revision,practice}`。网关可用时生成 AI 解读，离线时按数据生成规则解读 |
| `practiceByType({questionType,channel?,count?})` | `{questionType,labelZh,items,questions,total}`。`items` 按篇目归组，`questions` 是所选实际题目及定位字段，最多 40 题 |

- 听读诊断各要求提交一整套。题包凑不齐时在 `missing` 返回缺少的 Part。写作 Task 2 和 Part 1–3 口语是选做。已经在做的诊断可继续。进入新诊断时可用 `restart:true` 重选题。两套必做题交卷之后，应用会生成诊断报告。新增三套整卷时，`update.due` 提示更新。
- `readOnly:true` 优先于 `restart`，不会创建、替换或写回会话，也不会重置已完成步骤。
- 可使用 `reading:judgment_true_false_not_given` 这样的带科目题型键，也可单独给题型及 `channel`。回复中的 `items[*].questionIds`、`questions[*].questionId`、`partId` 与 `qNumber` 可用于前端定位，错题引用另外带 `resultId` 与解析链接。选题优先未做，再考虑已错题、正确率及高频信息。
- 典型错题的 `title` 是面向用户的篇目标题，优先英文，缺失时用中文。两种标题都缺失时显示对应科目和 Part。`titleZh` 保留给老界面，值与 `title` 相同。`unitId` 继续用于定位。
- 听力与学术阅读使用折合 40 题后的典型分档。按样本量计算正确率区间，再映射到分数区间。低于参考表最小原始分时只粗估。题型答对率用最近最多 120 个不同单元的最后一次交卷计算，少于 8 道可判题会显示「样本少」。趋势使用当地日期下最近与前一段各 7 天的作答。同日同单元只计最后一次。混合组卷的用时只计整套一次。写作和口语的分数与评分维度取自已保存的 AI 评分，缺失维度不计入。[IELTS 官方计分说明](https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail) · [IDP 学术阅读换算](https://ielts.idp.com/uae/results/scores/reading) · [IDP 听力换算](https://ielts.idp.com/egypt/results/scores/listening)
- 找到原文附近的词、编辑距离近、单复数差异等都属于规则线索。发音分缺失时不推断。强弱项提供题量、正确率和可用的错题引用。模型得到同样的结构化画像和题库中实际可练的材料。
- `onDiagnosisChunk(cb)` 订阅诊断正文的流式分片。诊断按练习数据版本缓存，新增交卷或评分后重新计算。计划会采用有足够样本的诊断估分，并把可练弱项写入 `weakAreas`、`priorityTypes` 与任务的 `target.questionType`。当日的 `weeklyFocus`、`weeklyFocusZh` 提供本周攻克项，教练聊天使用同一份画像摘要。

## 口语录音授权

录音前可调用 `window.trainer.speaking.requestMicrophoneAccess()`。返回 `{granted,status,openSettings}`。macOS 尚未授权时，主进程通过 `systemPreferences.askForMediaAccess('microphone')` 等待系统授权。直接调用 `getUserMedia` 的现有页面也会走此检查。

`status` 可为 `granted`、`denied`、`restricted`、`unknown`、`not-applicable` 或 `invalid-origin`。`denied` 返回 `openSettings:true`，前端可提示用户前往「系统设置 → 隐私与安全性 → 麦克风」授权，再重启应用。其他平台返回 `{granted:true,status:"not-applicable",openSettings:false}`，录音仍由浏览器和操作系统处理。
