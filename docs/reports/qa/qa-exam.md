# 阅读与听力巡检报告

**结果：11 项已复现，P1 6 项、P2 5 项，未发现 P0。** 单篇逐题核对 97 道，判分与题包答案一致。阅读、听力的随机和自主组卷共四条流程均完成了交卷和解析。

测试日期为 2026-12-06（本机时间）。版本为发布包 0.2.1，Linux Electron 使用无头虚拟显示，CDP 端口为 39202，进程内存上限为 3 GiB。真实题库服务为 `http://127.0.0.1:18780`。安装了 5 个阅读包。听力先测 01、02，随后停用 01、启用覆盖四个 Part 的 07，保持同时启用两个听力子包。检查了浅色 1440×900 和深色 1280×720 的做题、弹窗及解析界面。

## 已复现问题

截图位于 `.qa/exam/shots/`。问题涉及的文件为当前工作区中的对应源码。

| 编号 | 严重度 | 页面 | 复现步骤 | 实际与期望 | 截图 | 怀疑原因与涉及文件 |
| --- | --- | --- | --- | --- | --- | --- |
| EXAM-01 | P1 | 阅读和听力 · 原题解析 | 《Whale Culture》第 28 题选 YES，或《Hollies Supermarket》第 16 题选 A。交卷，选择显示答案，切到「原题」，点对应题号。 | 题目本身只显示所选答案，正确选项 NO、D 没有标出，下方独立面板有正确答案。填空、配对和段落标题的错答也缺少题内正确答案。期望显示答案时，答错和留空都能在原题对应位置看到正确答案。 | 阅读判断（`.qa/exam/shots/04-reading-original-wrong-light-1440.png`）、听力地图（`.qa/exam/shots/24-listening-original-wrong-dark-1280.png`）、填空（`.qa/exam/shots/36-listening-sydney-explanation-dark-1280.png`） | 后端用 `2` 表示答错、`0` 表示留空，题内答案提示只检查 `state === "0"`。涉及 `localapp/app/dist-electron/main/localBackend.js:405` 和 `frontend/src/exam/{ChoiceList.vue,MapGrid.vue,HtmlBlanks.vue,Passage.vue}`。 |
| EXAM-02 | P1 | 整套解析 · 重做 | 阅读整套交卷后记下第一次结果地址。点「再做一次」，答对第 1 题并交卷。重新打开第一次结果地址。 | 两次作答结果 ID 不同，第一次地址上的分数却从 0/40 变成 1/40，用时也从 00:04 变成 00:01。期望每个结果地址显示对应尝试的成绩和子卷。 | 第一次（`.qa/exam/shots/32-reading-suite-first-attempt-dark-1280.png`）、重开第一次（`.qa/exam/shots/33-reading-suite-old-link-shows-retake-dark-1280.png`） | `ReviewView.vue:94` 用组卷 ID 请求解析，`localBackend.js:884`、`:888` 读取组卷最近一次的子卷。 |
| EXAM-03 | P1 | 整套做题 · 下一题 | 阅读组卷开始后停在 Part 1 第 1 题。点击顶部「Part 2」，直接点击底部「下一题」。 | Part 2 正文已经打开，题号条却没有当前题；「下一题」跳回 Part 1 第 2 题。期望切换 Part 后，继续导航从当前 Part 开始。 | 点完 Part 2（`.qa/exam/shots/37-reading-suite-tab-before-next-dark-1280.png`）、点下一题后（`.qa/exam/shots/35-reading-suite-next-jumps-back-dark-1280.png`） | `frontend/src/views/ExamView.vue:223` 的 `switchPart` 更新正文所用 Part，题号状态仍沿用上一 Part。 |
| EXAM-04 | P1 | 整套解析 · 原题 | 阅读整套进入解析并切到「原题」。在 Part 1 点第 1 题，再点左侧工具栏的「Part 2」。 | 原文和题目已切为 *Born to Trade* 的第 14 题起，下方解析仍显示 Part 1 第 1 题的答案 75，底栏也仍选中第 1 题。期望切 Part 时同步选择当前 Part 的题目和解析。听力整套也复现了切 Part 后仍选着上一 Part 题号。 | Part 2 仍显示第 1 题答案（`.qa/exam/shots/30-reading-suite-paper-stale-question-dark-1280.png`） | `frontend/src/views/ReviewView.vue:360` 的 Part 按钮直接更新 `partIdx`，未同步 `selectQ` 所维护的当前题和展开卡片。 |
| EXAM-05 | P1 | 整套解析 · 练习记录 | 在阅读整套解析中切到 Part 3，打开「练习记录」，点最近一次。 | 在 Part 3 打开的列表实际属于 Part 1，进入的是 Part 1 的 *Mystery Drawing* 单篇。期望记录菜单对应当前 Part，或明确标示列表所对应的 Part。 | Part 3 打开的记录列表（`.qa/exam/shots/31-reading-suite-history-first-part-dark-1280.png`） | `frontend/src/views/ReviewView.vue:132` 固定以 `parts[0].id` 查询历史，切换 Part 时未重取。 |
| EXAM-06 | P1 | 阅读计时 · 暂停锁屏 | 阅读整套开始计时，点击「暂停」。连续按 Tab 将焦点移到遮罩后的「交卷」，按空格，再用 Tab 和空格确认。 | 暂停状态下能唤起「提交整套？」并确认交卷，实际随后进入结果页。期望暂停时只能操作锁屏控件，恢复后才能交卷。 | 暂停遮罩上出现交卷弹窗（`.qa/exam/shots/34-reading-pause-keyboard-submit-dark-1280.png`） | `frontend/src/views/ExamView.vue:519` 的暂停遮罩没有隔离底层键盘焦点，交卷按钮及提交逻辑未检查锁屏状态。 |
| EXAM-07 | P2 | 解析 · 只看错题 | 打开《Whale Culture》的 6/14 那次记录，开启「只看错题」，再切换「原题」。 | 逐题解析从 14 张卡片减为 8 张；「原题」仍展示答对的第 27 题，开关依然显示开启。期望开关过滤当前视图，或只在支持过滤的视图提供。 | 开关已开，仍展示正确题（`.qa/exam/shots/28-reading-wrong-only-original-dark-1280.png`） | `frontend/src/views/ReviewView.vue:80`、`:393`、`:432`，过滤仅接入逐题卡片。 |
| EXAM-08 | P2 | 题库 · 阅读自主组卷 | 启用五个阅读包。在 1280×720 打开「组卷做题 → 自主组卷 → 阅读 P1–P3」。 | 弹窗宽 620 px，内容可横向滚动到 783 px，三行下拉框右侧均超出弹窗，默认看不到下拉箭头。期望下拉框完整显示，长标题在控件内截断。 | 弹窗右侧裁切（`.qa/exam/shots/29-reading-manual-clipped-dark-1280.png`） | `frontend/src/components/ComposeDialog.vue:78` 的原生下拉框受最长选项的固有宽度影响，缺少可收缩的最小宽度。 |
| EXAM-09 | P2 | 题库 · 阅读自主组卷 | 同时启用不同月份阅读包，打开自主组卷下拉框，按篇名查找。 | 相同卷面重复列出。例如 Part 1 的 *Dust and the American West* 有重名且 ID 相同的选项。三个下拉框分别显示 133、129、140 篇，同 ID 去重后分别为 92、92、93 篇。期望每个卷面只计数并展示一次。 | 候选篇数（`.qa/exam/shots/29-reading-manual-clipped-dark-1280.png`） | `frontend/src/components/ComposeDialog.vue:16` 直接拼接各专辑的候选，再用单元 ID 作为选项值。上述去重数据来自该页面真实下拉选项。 |
| EXAM-10 | P2 | 题库 · 听力随机组卷 | 只启用听力子包 01 和 02，选择「听力 P1–P4 → 随机组卷」。 | 只提示「某个 Part 没有可用的篇目」，没有说明缺的是 Part 3、Part 4；切到自主组卷才看见这两项为 0。期望直接提示缺失的 Part，方便选择补装题包。 | 随机组卷提示（`.qa/exam/shots/26-listening-missing-parts-random-dark-1280.png`）、自主组卷显示缺 P3、P4（`.qa/exam/shots/25-listening-missing-parts-manual-dark-1280.png`） | `localapp/app/dist-electron/main/localBackend.js:837` 返回可用槽位，`frontend/src/components/ComposeDialog.vue:17` 用通用文案处理该错误。 |
| EXAM-11 | P2 | 听力 · 内容解析 | 打开《Australia Holiday》第 2 题的原题解析。 | 题目问抵达悉尼的日期，原文直接给出 4 月 15 日。干扰项解析却让学生以随后去 Outback 的 18 日行程改口确定月份，混淆两个事件。标准答案 April 正确。期望把判题依据落在抵达悉尼的句子，并说明 18 日属于另一段行程。 | 题干、录音原文与解析（`.qa/exam/shots/36-listening-sydney-explanation-dark-1280.png`） | `listening-yearly-high-01` 题包，单元 `2020693702563430401`，题目 `2020673874880462849` 的干扰项解析。 |

## 确认正常

- **单篇作答与判分**。交卷并核对 11 篇、97 道题，其中 37 道答对、34 道答错、26 道留空，判分均与题包答案一致。覆盖 TRUE/FALSE/NOT GIVEN、YES/NO/NOT GIVEN、人物与普通配对、单选、多选、填空、地图、段落标题、图表与流程图填空。《Whale Culture》的多选逆序输入仍按正确集合得分。
- **阅读做题工具**。1 分钟倒计时实等到期，暂停期间停在 00:57，点击继续后正常计时，到点可以继续超时答题。原文高亮、笔记、复查标记能随草稿恢复并带入解析。验证了字号切换、分栏拖动与双击复位，以及题号条点击定位。阅读工具（`.qa/exam/shots/01-reading-tools-light-1440.png`）、到时提示（`.qa/exam/shots/10-reading-timer-expired-dark-1280.png`）
- **解析与记录**。逐题解析可显示答案、定位原文并高亮答案句，阅读可按句或按段打开译文。选择隐藏答案后可以再打开；《Whale Culture》的单篇记录可在 0/14 与 6/14 两次作答之间往返。阅读译文（`.qa/exam/shots/02-reading-review-translation-light-1440.png`）、练习记录（`.qa/exam/shots/12-reading-history-dark-1280.png`）
- **听力播放**。手动播放、暂停、拖动进度和 1.3 倍速均生效。地图图片可打开并从 100% 放大到 125%。解析中点「播放答案句」后，播放器跳到答案句时间，原文同步高亮。单篇和整套自动播放均弹出播完提示；整套按 P1 → P2 → P3 → P4 接续，暂停与恢复有效。连播测试中先确认每段正常开始，再将进度移到段尾触发自然结束。答案句（`.qa/exam/shots/23-listening-review-answer-line-dark-1280.png`）、整套播完（`.qa/exam/shots/19-listening-auto-ended-dark-1280.png`）
- **四种组卷流程**。阅读随机组卷支持重新组合，默认 60 分钟。阅读随机、自主均为 P1–P3、40 题；听力随机、自主均为 P1–P4、40 题。四套都在每个 Part 保存了作答，整套提交后可在同一解析中按题号查看各 Part；对应单篇解析也能打开并显示该篇的答案和分数。阅读整套（`.qa/exam/shots/11-reading-composition-review-dark-1280.png`）、听力整套（`.qa/exam/shots/20-listening-composition-review-dark-1280.png`）

## 建议修复清单

1. 按作答 ID 读取整套解析，锁定对应的子卷和用时。让练习记录跟随当前 Part，并显示明确的记录范围。对应 EXAM-02、05。
2. 共用切换 Part 后的选题逻辑，同步做题导航、解析题号和答案面板。对应 EXAM-03、04。
3. 暂停时将焦点移入锁屏并隔离底层交互，同时在交卷和提交入口检查锁屏状态。对应 EXAM-06。
4. 统一正确、答错、留空和未判分状态的前端处理，检查含答案的原题渲染。对应 EXAM-01。
5. 修正原题视图的错题开关、组卷下拉宽度和候选去重，补全缺失 Part 的提示，并更正悉尼到达日期的解析。对应 EXAM-07 至 11。

## 验证范围

应用数据写入隔离配置 `.qa/exam/cfg`，项目源码和源题包保持只读。Linux 使用空显示服务运行发布包，只在临时副本中换入 Linux 的 SQLite 原生模块。本机时段不允许调用 DeepSeek，真实 AI 对话未测试。音频检查依据实际播放器状态、时间和文本同步，未逐段听校音质。未验证 macOS 上的原生窗口表现。
