# 修复报告：口语 + 写作

2026-12-07（新加坡时间约 00:10 完成）。按 `briefs/fix-common.md` 与 `briefs/fix-speakwrite.md` 执行。

**结论**：口语 14 项里修了 13 项，写作 8 项里修了 6 项。剩下 3 项是题包内容错字（QA-SP-11、W-06、W-07），需要改题包数据、重建并发布新版本。为避免和内容勘误任务同时给同一题包升版本，这 3 项没有动，交主会话协调（见文末）。

追加需求「AI 服务时间」随后被撤销。代码里没有加相关界面，也没有需要删除的改动。

## 验证环境

- 前端源码用 `vite build` 构建到独占副本 `.qa/speakwrite-fix/app/ui`，配合 `localapp/app` 主进程和 Linux 原生 sqlite 模块。
- 以 Linux 原生模式启动无头 Electron（`TRAINER_FAKE_MAC=0`）：独占配置 `.qa/speakwrite-fix/cfg`，CDP 39236，`MemoryMax=3G`。
- 应用后端故意用**备用端口 39226**（`XXGG_LOCAL_PORT`），用来顺带验证 QA-SP-06。
- 连接真实本机题库 `127.0.0.1:18780`，通过下载中心安装 `speaking-part1 v3`、`speaking-part2-3 v2`、`writing-task1 v2` 和 `writing-task2 v2`。访问码由脚本从 600 文件读取，没有输出。
- 真实内置 AI 共调用 **2 次**，均为串行：1 次写作改卷，1 次口语评分。批注重叠和「切题」布局用固定响应验证：把改卷结果写入本机 kv，再打开复盘页。
- 测试脚本在 `.qa/speakwrite-fix/t/`（`t1`–`t11`），截图在 `.qa/speakwrite-fix/shots/`。测试结束后已按 PID 18847 关闭 Electron。
- `npx vue-tsc --noEmit` 通过。最终 `bash frontend/tools/build-ui.sh`（内含 `vue-tsc` 与 `vite build`）成功，产物已构建进 `localapp/app/ui`，并同步到 `run-linux/app/ui`。

## 口语（reports/qa/speaking.md）

| 编号 | 改了什么 | 怎么验证 | 结果 |
| --- | --- | --- | --- |
| QA-SP-01 P0 资料包弹窗关不掉 | `SpeakPackDialog.vue` 给 `<Modal>` 传 `closable`。`Modal.vue` 里可选布尔 prop 缺省为 false，所以原来三种关闭方式都失效。没有改共享的 `Modal.vue`。 | `t2-pack-close.mjs`：Part 1 家乡、Part 2 题卡、模考与记录（整套模拟资料包）三个入口，各试关闭按钮、Esc、点遮罩，共 9 次 | 9/9 PASS。关闭后仍停留在原页面。截图 `sp01-pack-has-close-p1.png`、`sp01-pack-mock-1280.png` |
| QA-SP-02 P0 文字作答串题或丢失 | `SpeakRun.vue` 增加本轮内的逐题草稿（`drafts`），切换上一题或下一题时保存回答文字和评分，回来后直接恢复到作答页。只有「重答」和「从头再练」会清空。「结束练习」时，如果当前题已作答，也计入练过。 | `t4-run.mjs`：第 3 题输入两句 → 上一题 → 第 2 题点文字作答 → 下一题；另查第 1 题草稿、「重答」清空和结束练习。`t9`：真实评分后切题再回来 | 全部 PASS。草稿逐字恢复，评分结果也保留。截图 `sp02-before-switch.png`、`sp02-draft-restored.png` |
| QA-SP-03 P1 继续练习总从第 1 题开始 | `SpeakingTopic.vue` 新增 `resumeAt`，定位第一道未练的题。全没练或全练过时从第 1 题开始。 | `t4`：已练第 1、3 题，点「继续练习」 | PASS。跳到 `start=1`，即第 2/4 题。截图 `sp03-resume-q2.png` |
| QA-SP-04 P1 空白跳过也打勾 | 只有满足以下任一条件才算练过：有回答文字、有录音或已评分。不再用 `tab === "sample"` 判断。 | `t4`：第 2 题点文字作答但不输入，直接下一题 | PASS。详情页显示「已练 2」，第 2 题没有打勾。截图 `sp03-04-topic-detail.png` |
| QA-SP-05 P1 考官播报时准备计时已开始 | 先播开场白和题卡音频，播完才开始 60 秒倒计时。播报期间圆环显示「读完题再计时」，另给「不等了，现在开始准备」。播报中点「再听一遍」时，等这次播完再计时。 | `t6-part2.mjs`：处事冷静的同事题卡，不跳过播报 | PASS。第 5 秒仍是 1:00；进入后 21.2 秒（题卡音频 21.10 秒）才开始计时，3 秒后为 0:57；「不等了」立即开始。截图 `sp05-timer-during-examiner.png`、`sp05-timer-after-examiner.png` |
| QA-SP-06 P1 备用端口被 CSP 拦截 | `frontend/index.html` CSP 的 img、media、connect 从 `http://127.0.0.1:28080` 改为 `http://127.0.0.1:*`，仍只允许本机。这是共享文件，只改了这一处。主进程没有改。 | `t1`：在端口 39226 打开下载中心并监听 CSP 报错 | PASS。没有 CSP 报错，4 个题包显示「已安装」。截图 `sp06-downloads-port39226.png` |
| QA-SP-07 P2 Part 2 准备页没有文字作答入口 | 准备页按钮改为「直接看示范 / 文字作答 / 准备好了，开始作答」。点文字作答后进入作答页，并让输入框获得焦点。录音区的「文字作答」也会聚焦输入框。 | `t6` | PASS。截图 `sp07-prep-text-entry.png`、`dark-1280-part2-prep.png` |
| QA-SP-08 P2 无设备提示夹带英文 | 按错误名区分：没有设备（NotFound）、被占用（NotReadable）、权限被拒、其他情况。各给中文提示，不再拼接浏览器原始英文消息。 | `t5`：无头环境没有音频输入设备时点麦克风 | PASS。显示「没有检测到麦克风：请连接麦克风或耳机后点「重答」再录。现在可以直接在下面输入你的回答。」，输入框可用。截图 `sp08-no-mic.png` |
| QA-SP-09 P2 评分文案与实现不符 | `SpeakRun.vue` 的评分说明和 `SpeakingView.vue` 的首页文案改为「只评流利、词汇、语法三项，只凭文字不评发音」。评分卡的发音为 null 时显示「不评」，悬停可见原因。 | `t5` 查文案；`t9` **真实内置 AI** 评分 1 次（3 秒返回） | PASS。评分卡显示「估分 7.0，流利与连贯约 7.0，词汇约 7.0，语法约 7.0，发音不评」。截图 `sp09-grade-copy.png`、`sp09-real-grade-pron-not-scored.png` |
| QA-SP-10 P2 Linux 显示仿 Mac 圆点 | 我没有改动。复验时 `styles/base.css:131` 已被其他修复块改成默认 `display: none`，只在 `data-fake-mac="1"` 时显示（对应 vocab VOC-10）。 | `t5`：Linux 原生模式进入练习页 | PASS。`.fake-lights` 的 display 为 none，标题「Speaking」完整。截图 `sp10-linux-practice-1280.png` |
| QA-SP-11 P2 示范把 track 写成 rack | **没修。** 这是题包内容问题，见文末。 | — | 待内容任务处理 |
| QA-SP-12 P2 搜索框写死 ⌘K | 按平台显示：Mac 上显示 ⌘K，其他平台显示 Ctrl+K。 | `t3-ctrlk.mjs` | PASS。显示 Ctrl+K，按 Ctrl+K 能聚焦搜索框。截图 `sp12-ctrlk-linux.png` |
| QA-SP-13 P2 提示盖住弹窗底部按钮 | 只在资料包弹窗打开时，把提示移到窗口顶部。规则写在 `SpeakPackDialog.vue` 自己的样式里（`body:has(.modal .sp) .toasts`），没有改共享的 `OverlayHost.vue`。 | `t2 mock`：1280×720 下连续点复制和下载，计算两条提示与底部按钮是否相交 | PASS。2 条提示位于 top 24 和 72 px，和按钮不相交。提示会短暂压住弹窗标题，但不挡操作按钮。截图 `sp13-toasts-1280.png` |
| QA-SP-14 P3 考官指令不明确 | `speakpack.ts` 的提示词加入两条要求：全程只用英文，开启语音后先简短问候并直接问第一题；结束时切换到所选语言反馈。弹窗说明同步改为「考官全程用英文提问，开启语音后直接问第一题；结束后用所选语言反馈」。 | `t10-export.mjs`：读取预览全文 | PASS。截图 `sp14-export-prompt.png`。外部 ChatGPT 语音的实际行为没有实测，没有把资料发给外部服务。 |

## 写作（reports/qa/writing.md）

| 编号 | 改了什么 | 怎么验证 | 结果 |
| --- | --- | --- | --- |
| W-01 P1 改卷不带图表数据 | `lib/writing.ts` 新增 `chartText()`。`WriteReview.vue` 改卷时，Task 1 优先把题包 `reference.chartSummary` 作为 `chartDescription` 发送。没有转写时仍沿用旧占位，这样服务端会归入 chartMissing。 | `t7`：用界面写「家庭花销」并交卷，故意把德国食品 2008 年写成 35%（实际 30%），拦截请求体，再**真实内置 AI** 改卷 1 次（8 秒） | PASS。请求体里的 `chartDescription` 是完整图表转写。真实讲评指出：「德国食品从25%到30%而非35%」。截图 `w01-w02-real-grade-task1.png` |
| W-02 P1 估分范围不显示 | `lib/band.ts` 的 `gradeRange` 优先读取后端的 `estimatedBandRange`。 | 真实改卷返回 `estimatedBandRange {6, 9}`，且 confidence 上下界为空。另用固定响应 `{5.5, 7.5}` 验证 | PASS。分别显示「估分 7.5，大致 6–9」和「估分 6.5，大致 5.5–7.5」 |
| W-03 P1「切题」标签撑满、正文溢出 | 批注类型的类名加 `k-` 前缀，例如 `k-task`，避开 `coach.css` 的全局 `.task`。同步修改 `styles/ai.css` 里 4 个类型选择器，并给批注正文加 `min-width: 0; overflow-wrap: anywhere`。 | `t8`：用固定响应写入一条 `type: "task"` 的整句批注，在 1280×720 下测量 | PASS。标签宽 38 px，正文在卡片内，左侧高亮仍是行内元素。截图 <code>w03-tas&#107;-annotation-1280.png</code>、`dark-1280-write-annotations.png` |
| W-04 P1 重叠批注无法定位 | 原文按所有批注的起止点切段，每段记录覆盖它的全部批注。`data-ann` 改为以空格分隔的列表，右侧点任意一条都能定位。左侧点重叠处，先选最短（最具体）的批注，再点一次在重叠批注之间轮换。重叠处用双下划线标出。 | `t8` 与 `t8b`：整句批注内套一条用词批注 | PASS。3 条批注都有定位目标；点右侧用词批注时，左侧只高亮「public institutions」；左侧连点依次为用词 → 整句 → 用词。截图 `w04-overlap-select-vocab-1440.png` |
| W-05 P2 复盘返回丢失「我的作文」 | `WritingView.vue` 把视图写进地址（`?view=history`），从历史进入复盘时带 `from=history`。`WriteReview.vue` 返回时据此回到历史；同题历次之间跳转保留 `from`。 | `t8` | PASS。返回后地址为 `#/writing?view=history`，「我的作文」处于选中状态。连续打开第二篇再返回也正确。切回「题目」后地址不再带 view。截图 `w05-back-to-history.png` |
| W-06 P2 题干 shows | **没修。** 这是题包内容问题。 | — | 待内容任务处理 |
| W-07 P2 题干 world are | **没修。** 这是题包内容问题。在 `w04` 截图里仍能看到原句。 | — | 待内容任务处理 |
| W-08 P2 `---` 计为 1 词 | 计数规则改为 `[A-Za-z0-9]+(?:[’'-][A-Za-z0-9]+)*`：词内的连字符和撇号保留在词里，单独的标点不计。 | `t8`：输入 `---`；再输入 `well-known don't ' -- 1990s co-operate` | PASS。分别为 Word count 0 和 4。截图 `w08-wordcount-dashes.png` |

## 改动的文件

我负责区域内：

- `frontend/src/components/speaking/SpeakRun.vue`
- `frontend/src/components/speaking/SpeakPackDialog.vue`
- `frontend/src/views/SpeakingTopic.vue`
- `frontend/src/views/SpeakingView.vue`
- `frontend/src/lib/speakpack.ts`
- `frontend/src/views/WriteReview.vue`
- `frontend/src/views/WritingView.vue`
- `frontend/src/lib/writing.ts`
- `frontend/src/lib/band.ts`

共享文件（编辑前重读，只做替换式最小改动）：

- `frontend/index.html`：CSP 一处
- `frontend/src/styles/ai.css`：4 个选择器加 `k-` 前缀，新增 2 行

主进程没有改动。

## 没修的条目：交主会话协调

这三处都是题包数据错误。`fix-content` 任务正在给写作包和口语包重建、升版本，我再单独升版本会冲突，所以没有动。建议并入内容勘误的同一个新版本：

1. **QA-SP-11**：`speaking-part2-3` 题 `p2-song-memory-q2` 的 `sample.text` 和 `sample.vocab` 都把 `that track becomes ours` 写成了 `that rack becomes ours`。源数据在 `speaking/work/p2-song-memory.approved.json`（draft 也有）。示范朗读 MP3 很可能也读成了 rack，需要重新合成这条音频。
2. **W-06**：`writing-task1` 题 `2072964794630602753`（家庭花销）的题干 `The charts below shows` 应改为 `show`。`album-units/2073433017335480321.json` 里也有同一句。
3. **W-07**：`writing-task2` 的 Global Building Trends 题（unit `2072958321338941442`，album-unit `2072937087343591426`）题干 `but today, world are becoming more and more similar` 建议改为 `but today, buildings around the world are becoming more and more similar`。

## 其他观察（不在本块范围）

`components/ui/Modal.vue` 的可选布尔 prop `closable` 缺省为 false，所以凡是没传 `closable` 的弹窗，关闭按钮、Esc 和点遮罩都不生效。例如考试页的「退出练习？」「提交整套？」、组卷、确认框等。本块只在资料包弹窗传了 `closable`。如果期望默认可关闭，应在 `Modal.vue` 用 `withDefaults` 把它设为 true，这需要各弹窗的负责人一起确认。
