# 回归巡检 1 · 阅读、听力、组卷、口语、写作

**结论：30 项已修条目全部通过复验。首次使用流程新发现 5 项问题，其中 2 项 P1、3 项 P2。写作和口语各完成 1 次真实内置 AI 评分。**

## 测试环境

- 2026-12-07 在 Linux 无头 Electron 上巡检，使用当前 `localapp/app` 的开工快照。前端构建时间为 **00:18:56 PST（16:18:56 新加坡时间）**，入口为 `index-C78A2M6Q.js`，SHA-256 为 `b32fe4676f14f13f23c82f8be5b5c71b94d2b439ce3801d329d22e4e8b421a06`。应用包元数据为 `0.2.0`。共享前端于 01:02:25 PST 重新构建，本报告的结果均来自开工快照。
- 私有副本仅换入 Linux SQLite 原生模块。独占配置为 `.qa/regress-1/cfg`，CDP 为 `39221`，应用本地后端为备用端口 `39224`，Electron scope 上限 3 GiB。下载及内置 AI 接入真实本机题库 `127.0.0.1:18780`。测试数据、客户端配置和导出文件均留在巡检目录。
- 阅读／听力复验先使用原 QA 的作答和已装题包副本。首次使用流程另用空白配置，从引导填写访问码并下载 9 包。安装版本为阅读 12 月高频 v1、听力全年高频 01／02／07／09 v1、口语 Part 1 v3 和 Part 2&3 v2、写作 Task 1／2 v2。核查了 1440×900、1280×720，覆盖浅色和深色关键页。
- 复验依据为[考试修复](../frontend/exam.md)、[口语写作修复](../frontend/speakwrite.md)及原 [阅读听力](qa-exam.md)、[口语](qa-speaking.md)、[写作](qa-writing.md) QA。EXAM-11、QA-SP-11、W-06、W-07 是这两份修复报告排除的题包内容项。

## 已修项逐条复验

### 阅读、听力、组卷

| 编号 | 结果 | 实测 |
| --- | --- | --- |
| EXAM-01 | 通过 | 原 QA 的 8 次作答中，检查了 72 道答错或留空题，覆盖 10 种题型。Whale Culture Q28 选 YES 时标出 NO，Hollies Supermarket Q16 选 A 时标出 D。新配置重新交卷，听力地图同时标出错选 A 和正确 D。鲸鱼题（`.qa/regress-1/shots/01-whale-q28-paper.png`） · 新作答地图题（`.qa/regress-1/shots/fresh-listening-review-dark-1280.png`） |
| EXAM-02 | 通过 | 依次打开第一次、重做、第一次结果地址，显示 0/40（00:04）、1/40（00:01）、0/40（00:04）。两次结果的三个子卷 ID 分别对应各自作答。新配置实际点击「再做一次」交卷，第一次为 1/40，重做为 0/40，重开第一次仍显示 1/40。历史结果（`.qa/regress-1/shots/02-first-attempt-reopened.png`） · 新配置重做（`.qa/regress-1/shots/fresh-reading-after-retake-original-dark-1440.png`） |
| EXAM-03 | 通过 | 阅读整套切 Part 2 后，从第 14 题开始，下一题为 15，上一题回到 14。下一题（`.qa/regress-1/shots/03-after-next.png`） |
| EXAM-04 | 通过 | 「原题」切 Part 后，阅读的题号条、原题和解析同步到 Part 2 第 14 题，听力同步到 Part 3 第 21 题。阅读（`.qa/regress-1/shots/04-reading-part2.png`） · 听力（`.qa/regress-1/shots/04-listening-part3.png`） |
| EXAM-05 | 通过 | Part 3 记录菜单显示 Sea Change for Salinity 的两次单篇记录，当前整套所对应的旧记录标为「本次」，点最近记录进入该篇单篇解析。记录菜单（`.qa/regress-1/shots/05-part3-history.png`） |
| EXAM-06 | 通过 | 阅读整套暂停后连续 12 次 Tab，焦点留在「点击继续」。交卷控件的程序化点击也未弹框。空格恢复计时后，交卷可打开确认框。锁屏（`.qa/regress-1/shots/06-paused.png`） |
| EXAM-07 | 通过 | Whale Culture 6/14 的逐题卡片从 14 张减为 8 张，原题栏隐藏「只看错题」开关，返回逐题时仍保留 8 张。原题栏（`.qa/regress-1/shots/07-paper-no-wrong-only.png`） |
| EXAM-08 | 通过 | 开启五个阅读包时，1280×720 下三个下拉箭头完整可见，内容宽度与可视宽度同为 618 px。新配置选用三篇长标题，成功完成自主组卷与交卷。五包弹窗（`.qa/regress-1/shots/08-manual-compose-1280.png`） · 长标题（`.qa/regress-1/shots/fresh-reading-manual-long-title-dark-1280.png`） |
| EXAM-09 | 通过 | 五个阅读包的自主组卷候选分别有 92、92、93 篇，ID 和标题均无重复。候选（`.qa/regress-1/shots/08-manual-compose-1280.png`） |
| EXAM-10 | 通过 | 仅启用听力 01、02 时，随机组卷准确指出缺 Part 3、Part 4。自主组卷分别显示 64、12、0、0 篇可选。切换科目后仍显示旧错误，见 NEW-02。缺失提示（`.qa/regress-1/shots/10-listening-missing-parts.png`） |
| C06 | 通过 | RDA Horse Riding Q16 的 24→25 句完整播完，并循环两遍后回到 24。Booking Request Q2 的 19→22 句完整播完，单点标为「答案」的第 22 句可独播，连续模式接着播放第 23 句及以后。原 QA 的其余三个样本也完整播完：Renting an Apartment Q2 的 24→26、Getaway Tours Q6 的 38→40、Local Walks Q10 的 63→64。RDA（`.qa/regress-1/shots/c06-rda-range-repeat1-end.png`） · Booking（`.qa/regress-1/shots/c06-booking-answers.png`） · 原 QA 样本时序（`.qa/regress-1/fresh-listening-extra.log`） |

### 口语

| 编号 | 结果 | 实测 |
| --- | --- | --- |
| QA-SP-01 | 通过 | 家乡、Part 2 题卡、模考与记录三个资料包入口分别用关闭按钮、Esc、点击遮罩退出，9 次均关闭并留在原页面。家乡（`.qa/regress-1/shots/sp01-pack-has-close-p1.png`） · 模考（`.qa/regress-1/shots/sp01-pack-mock-1280.png`） |
| QA-SP-02 | 通过 | 用未练过的「住所」话题复验相同切题顺序，第 1、3 题草稿逐字恢复，重答清空，结束时当前已答题计入进度。另以「家乡」真实评分确认切题返回后评分卡仍在。草稿（`.qa/regress-1/shots/sp02-draft-restored.png`） · 评分（`.qa/regress-1/shots/sp09-real-grade-pron-not-scored.png`） |
| QA-SP-03 | 通过 | 「住所」已练第 1、3 题，点「继续练习」进入第 2/4 题，路由为 `start=1`。续练（`.qa/regress-1/shots/sp03-resume-q2.png`） |
| QA-SP-04 | 通过 | 第 2 题进文字作答后留空跳过，详情只有第 1、3 题打勾。题目进度（`.qa/regress-1/shots/sp03-04-topic-detail.png`） |
| QA-SP-05 | 通过 | 「处事冷静的同事」读题时显示 1:00。深色复跑记录到播报结束与进入准备态在同一采样点，此时仍是 1:00，约 2.9 秒后为 0:57。点「不等了，现在开始准备」可立即开始计时。播报中（`.qa/regress-1/shots/sp05-timer-during-examiner.png`） · 播报后（`.qa/regress-1/shots/sp05-prep-after-dark-1280.png`） |
| QA-SP-06 | 通过 | 备用端口 39224 下刷新下载中心，页面显示已安装题包，未捕获 CSP 拦截。下载中心（`.qa/regress-1/shots/sp06-downloads-port39224.png`） |
| QA-SP-07 | 通过 | Part 2 准备页有独立「文字作答」，点击后进入作答页并聚焦输入框。准备页（`.qa/regress-1/shots/sp07-prep-text-entry.png`） |
| QA-SP-08 | 通过 | 无输入设备时显示「没有检测到麦克风」，仍可直接输入英文作答。无麦克风（`.qa/regress-1/shots/sp08-no-mic.png`） |
| QA-SP-09 | 通过 | 评分说明明确三项和发音处理。真实评分显示三个分项及「发音 不评」。文案（`.qa/regress-1/shots/sp09-grade-copy.png`） · 评分卡（`.qa/regress-1/shots/sp09-real-grade-pron-not-scored.png`） |
| QA-SP-10 | 通过 | Linux 原生口语练习中仿 Mac 圆点的 `display` 为 `none`，Speaking 标题完整。原生练习（`.qa/regress-1/shots/sp10-linux-practice-1280.png`） |
| QA-SP-12 | 通过 | Linux 口语题库显示 Ctrl+K，按后焦点进入「搜索话题或题目」。搜索（`.qa/regress-1/shots/sp12-ctrlk-linux.png`） |
| QA-SP-13 | 通过 | 1280×720 连点复制、下载，两个提示的顶部为 24、72 px，与弹窗底部按钮均无相交，Markdown 文件实际生成。提示位置（`.qa/regress-1/shots/sp13-toasts-1280.png`） |
| QA-SP-14 | 通过 | 实际预览文本明确考官全程英文、开启语音即问第一题、结束后按所选语言反馈。验证到资料包预览和本机导出。提示词（`.qa/regress-1/shots/sp14-export-prompt.png`） |

### 写作

| 编号 | 结果 | 实测 |
| --- | --- | --- |
| W-01 | 通过 | 「家庭花销」真实改卷请求带完整图表转写。讲评指出德国食品 2008 年约为 30%，纠正测试作文中故意写的 35%。真实评分（`.qa/regress-1/shots/w01-w02-real-grade-task1.png`） |
| W-02 | 通过 | 真实结果显示「估分 7.5，大致 6–9」。另用固定响应复验：估分 6.5、`confidence` 上下界为空时显示 `estimatedBandRange` 5.5–7.5。真实区间（`.qa/regress-1/shots/w01-w02-real-grade-task1.png`） · 固定区间（<code>.qa/regress-1/shots/w03-tas&#107;-annotation-1280.png</code>） |
| W-03 | 通过 | 1280×720 下切题标签宽 38 px，批注正文右缘 x=1229，批注行右缘 x=1237，左侧高亮为行内元素。切题批注（<code>.qa/regress-1/shots/w03-tas&#107;-annotation-1280.png</code>） |
| W-04 | 通过 | 固定响应的 3 条批注均在原文有定位目标。选右侧用词后仅高亮 `public institutions`，再点左侧重叠处在整句、用词、整句间切换。定位（`.qa/regress-1/shots/w04-overlap-select-vocab-1440.png`） |
| W-05 | 通过 | 从「我的作文」先后打开两篇，返回均保留 `#/writing?view=history` 及选中状态。切回「题目」去掉查询参数。返回历史（`.qa/regress-1/shots/w05-back-to-history.png`） |
| W-08 | 通过 | `---` 显示 0 词，`well-known don't ' -- 1990s co-operate` 显示 4 词。字数（`.qa/regress-1/shots/w08-wordcount-dashes.png`） |

## 新发现

在本轮开工快照中复现 5 项，P1 两项、P2 三项。

| 编号 | 严重度 | 页面 | 复现步骤 | 实际与期望 | 证据 | 怀疑原因 |
| --- | --- | --- | --- | --- | --- | --- |
| NEW-01 | P1 | 写作 · 暂停锁屏 | 开始作文，输入文字后点击暂停。连续按 Tab 到作文框输入文字，再按 Tab 到「交卷」并按空格，确认提交。 | 实际：暂停层仍在，底层作文框接受输入，「提交作文？」出现在暂停层上方，确认后直接进入复盘。暂停期间输入的标记随作文保存。期望：暂停时只有恢复控件可用，恢复后才能编辑与交卷。 | 1280×720（`.qa/regress-1/shots/NEW-01-write-pause-submit-dark-1280.png`） · 1440×900（`.qa/regress-1/shots/NEW-01-write-pause-submit-dark-1440.png`） · 焦点及交卷记录（`.qa/regress-1/fresh-writing-fixture.log`） | WriteExam.vue（`frontend/src/views/WriteExam.vue`） 的暂停层未隔离底层键盘焦点，交卷入口和提交函数未检查暂停状态。与 EXAM-06 相同的交互在写作中仍存在。 |
| NEW-05 | P1 | 题库 · 组卷弹窗 | 只启用听力 01、02，打开「组卷做题 → 听力 P1–P4 → 开始组卷」。收到缺 Part 提示后，按 Esc、点遮罩，尝试关闭弹窗。 | 实际：右上角无关闭按钮，Esc 和遮罩点击均不起作用，常规交互里无法退出弹窗去安装缺少的题包。复测通过重载巡检窗口恢复。期望：可从错误状态关闭弹窗并返回题库。 | 弹窗（`.qa/regress-1/shots/NEW-05-compose-no-dismiss-dark-1280.png`） · 三种方式记录（`.qa/regress-1/fresh-compose.log`） | ComposeDialog.vue（`frontend/src/components/ComposeDialog.vue`） 依赖共享 Modal 的默认值。开工后的 Modal.vue（`frontend/src/components/ui/Modal.vue`） 已更改此默认值，更新构建仍需复验该入口。 |
| NEW-02 | P2 | 题库 · 随机组卷 | 只启用听力 01、02，随机组卷听力出现缺 Part 提示后，点击「阅读 P1–P3」。 | 实际：阅读已选中，弹窗仍显示「本地题库里没有听力 Part 3、Part 4 的篇目」。期望：切科时清除上一科的错误。 | 旧提示（`.qa/regress-1/shots/NEW-02-compose-stale-error-dark-1280.png`） | ComposeDialog.vue（`frontend/src/components/ComposeDialog.vue`） 的频道切换清除 `s.comp`，错误状态 `s.err` 留到下次提交才清除。 |
| NEW-03 | P2 | Linux · 阅读／听力题库搜索 | 打开题库，搜索框保持空白，观察快捷键，再按 Ctrl+K。 | 实际：右侧提示 ⌘K，实测 Ctrl+K 聚焦「搜索标题或中文名」。期望：按平台显示 Ctrl+K，与同一构建的口语题库一致。 | 题库提示（`.qa/regress-1/shots/NEW-03-library-shortcut-dark-1440.png`） · 键盘结果（`.qa/regress-1/fresh-compose.log`） | LibraryView.vue（`frontend/src/views/LibraryView.vue`） 的快捷键提示写死为 ⌘K。 |
| NEW-04 | P2 | 口语 · 随机模考完成页 | 从「模考与记录」开始随机一套模考，做到最后点「完成」，再点上方「上一题」。 | 实际：完成卡片继续显示「这一轮练完了」，题号却从第 10/10 变为第 9/10，上一题内容没有出现。期望：完成状态隐藏或禁用「上一题」，或者退出完成态并显示上一题。 | 完成前的题号（`.qa/regress-1/shots/fresh-speaking-mock-done-light-1280.png`） · 点击上一题后（`.qa/regress-1/shots/NEW-04-speaking-done-prev-light-1280.png`） | SpeakRun.vue（`frontend/src/components/speaking/SpeakRun.vue`） 的 `prev()` 改题号，但未清除 `s.done`。 |

## 确认正常

- **首次使用**：访问码验证、选择与下载、校验安装、进入题库全部走通。下载中心在备用本地端口显示题包状态，亦可停用和重新启用指定听力包。首次引导（`.qa/regress-1/shots/fresh-first-launch-light-1440.png`） · 安装完成（`.qa/regress-1/shots/fresh-installed-light-1440.png`）
- **阅读单篇**：从题库搜索打开 The Sunlight Soap Story，计时作答并标记复查，保存退出后两个状态均恢复。交卷显示 0/13，能切换原题解析。做题（`.qa/regress-1/shots/fresh-reading-single-dark-1440.png`） · 解析（`.qa/regress-1/shots/fresh-reading-review-dark-1440.png`）
- **听力单篇**：Hollies Supermarket 实际播放，进度推进，手动暂停与选倍速可用。地图 Q16 错选 A 后交卷，原题内标出了 D。做题（`.qa/regress-1/shots/fresh-listening-single-dark-1280.png`） · 解析（`.qa/regress-1/shots/fresh-listening-review-dark-1280.png`）
- **四种组卷**：阅读和听力的随机、自主组卷都在每个 Part 完成至少一题作答，交卷均得到 40 题整套解析。阅读可重新组合。听力自动模式从 Part 1 至 Part 4 顺序接续，能暂停、恢复、弹出播完提示。自动模式验证用应用自带调试钩子将已起播的每段移到末尾触发自然结束。阅读随机（`.qa/regress-1/shots/fresh-reading-random-review-dark-1440.png`） · 阅读自主（`.qa/regress-1/shots/fresh-reading-manual-review-dark-1280.png`） · 听力随机（`.qa/regress-1/shots/fresh-listening-random-review-dark-1440.png`） · 听力自主（`.qa/regress-1/shots/fresh-listening-manual-review-dark-1280.png`）
- **口语全流程**：从题库搜索话题、文字作答、查看示范、查看评分记录，再走完一套随机模考，覆盖 Part 1、2、3 共 10 题。资料包可本机复制与下载。Part 1（`.qa/regress-1/shots/fresh-speaking-mock-part1-light-1280.png`） · Part 2（`.qa/regress-1/shots/fresh-speaking-mock-part2-light-1280.png`） · 完成（`.qa/regress-1/shots/fresh-speaking-mock-done-light-1280.png`）
- **写作全流程**：从题目列表打开 Task 1，查看图表和参考，输入 173 词，退出重进后逐字恢复，交卷并在「我的作文」看到估分。Task 2 计时器默认 40 分钟，作答、交卷、查看复盘和历史返回通过。批注排版和重叠定位使用写入隔离配置的固定评分响应。小作文（`.qa/regress-1/shots/fresh-writing-task1-light-1440.png`） · 大作文（`.qa/regress-1/shots/fresh-writing-task2-dark-1280.png`） · 作文历史（`.qa/regress-1/shots/fresh-writing-history-light-1440.png`）

## 真实内置 AI

两次串行调用，本任务最高并发为 1，两个评分请求均返回 HTTP 200。

| 调用 | 输入与结果 | 证据 |
| --- | --- | --- |
| 写作改卷 ×1 | Task 1「家庭花销」，173 词，约 18 秒返回。估分 7.5，大致 6–9，任务完成约 6.5，返回 8 条批注，正确指出德国食品支出读数应为约 30%。作答 `lwmxd1sdlsfd936985`。 | 评分卡（`.qa/regress-1/shots/w01-w02-real-grade-task1.png`） · 请求与结果（`.qa/regress-1/fresh-writing.log`） |
| 口语评分 ×1 | Part 1 家乡第 2 题，文字回答，约 5 秒返回。估分 7.0，流利与连贯、词汇、语法均约 7.0，发音不评。结果出现在「模考与记录」。 | 评分卡（`.qa/regress-1/shots/sp09-real-grade-pron-not-scored.png`） · 请求结果（`.qa/regress-1/fresh-speaking.log`） |

## 建议修复清单

1. **P1 · NEW-01** 为写作暂停复用阅读／听力的焦点隔离与交卷状态检查，同时覆盖作文框、交卷按钮和确认提交。
2. **P1 · NEW-05** 在更新构建上复验组卷失败后的关闭按钮、Esc 与遮罩点击，确认错误状态能返回下载中心。
3. **P2 · NEW-02** 切换组卷科目或模式时清除上一页的错误提示。
4. **P2 · NEW-03** 让阅读／听力题库与口语题库复用平台快捷键提示。
5. **P2 · NEW-04** 统一口语完成页和题号导航的状态。

## 验证边界

- 口语真评分走文字作答。无头环境实测到无麦克风分支，未验证物理麦克风录音、真实语音转写、手写稿 OCR 或外部语音陪练。听力和口语播报依据真实播放器时序、句号与 UI 状态核对，未人工逐段听校音质。
- 部分原有脚本使用直接路由和固定等待，跑到旧页面或读错状态时改用实际导航、等待可用控件，并重测了受影响的条目。样本、截图和原始记录位于 巡检目录（`.qa/regress-1`）。
- 巡检结束后按 PID 关闭了两个专用 Electron 实例，项目代码和源题包维持只读。
