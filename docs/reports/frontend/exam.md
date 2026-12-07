# 修复报告：阅读/听力做题与解析（含组卷）

**结果：EXAM-01 到 EXAM-10 和 C06 共 11 项已修复，都在 Linux 无头 Electron 里按 QA 步骤复现过，修复后表现符合预期。EXAM-11 是题包里的解析文字问题，不属于代码，这一轮没有改。** 类型检查（`vue-tsc --noEmit`）通过，`npm run build`（`frontend/tools/build-ui.sh`）已构建进 `localapp/app/ui`，并同步到了 `run-linux/app/ui`。

日期：2026-12-07（新加坡时间）。

## 验证环境

- 把巡检留下的配置 `.qa/exam/cfg` 复制到 `.qa/exam-fix/cfg`，里面有 QA 的全部作答、5 个阅读包和听力 02、07。应用本身复制到 `.qa/exam-fix/app`，换入 Linux 版 SQLite 原生模块。这样不会碰到共用的 `run-linux`。
- 启动方式：`XDG_CONFIG_HOME=.qa/exam-fix/cfg XXGG_UI=new TRAINER_BANK_URL=http://127.0.0.1:18780 electron --ozone-platform=headless …`，用 `systemd-run -p MemoryMax=3G` 包住，CDP 端口 39310。验证结束后已按 PID 关闭。
- 验收脚本（已放进仓库）：
  - `frontend/tools/exam-fix-test.mjs`：覆盖 EXAM-01 到 EXAM-10。最后一次完整运行的输出在 `.qa/exam-fix/exam-fix-test.out`。
  - `frontend/tools/exam-fix-c06.mjs <resultId> <题号>`：覆盖 C06。
- 截图都在 `.qa/exam-fix/shots/`。
- 本块不涉及内置 AI，没有调用 DeepSeek。

## 逐条结果

| 编号 | 改了什么 | 怎么验证 | 结果 |
| --- | --- | --- | --- |
| EXAM-01 原题里答错的题不显示正确答案 | `exam/ctx.ts` 新增 `isWrong()`：后端 state 为 `"2"`（答错）或 `"0"`（留空）都算错。`ChoiceList`、`MapGrid`、`HtmlBlanks`、`Passage` 原来只认 `"0"`，现在都改用它。另外两处：答错时自己选的项也加上 `bad` 标记（原来答错时不标红）；配对填空的题内答案带上选项文字。 | 打开 8 次作答（Whale Culture 6/14、Hollies Supermarket、Mystery Drawing、Urban Regeneration、Kiwi、RDA、Mehrabian、Organisational Design）的「原题」视图，逐题检查所有答错和留空的题：在原题位置要能看到 `.should`、`.ra` 或 `.dra` 标出的正确答案。 | 共 72 题，覆盖 10 种题型：判断、单选、多选、填空、流程图填空、地图、段落标题、人物配对、普通配对，全部显示。Whale Q28 选 YES 时 NO 标出了「正确答案」，Hollies Q16 选 A 时 D 也标出了。截图 `01-whale-q28-paper.png`、`01-hollies-q16-paper.png`。 |
| EXAM-02 重做后，第一次的结果地址显示成重做的成绩 | 主进程 `localBackend.js`：`GET …/compositions/{id}/review` 支持传 `?attemptId=`，按那次整套作答当时记下的子卷和用时返回；不传时仍返回最近一次。`ReviewView.vue` 请求时带上路由里的结果 ID。 | 用组合 `lcmxcyqk1d695ccfb9` 的两次作答：第一次 `lmmxcyqo…`，重做 `lmmxcyvd…`。先开第一次，再开重做，再回到第一次。 | 第一次显示「0 / 40，用时 00:04」，重做显示「1 / 40，用时 00:01」，重开第一次仍是「0 / 40，00:04」。接口直接返回的子卷 ID 和用时也分别对应两次作答。截图 `02-first-attempt*.png`。 |
| EXAM-03 整套做题切 Part 后，「下一题」跳回上一个 Part | `ExamView.switchPart`：当前题不在新 Part 时，改成新 Part 的第一题。 | 阅读组卷开始后，点顶部「Part 2」，再点「下一题」和「上一题」。 | 点 Part 2 后当前题是 14（题号条有高亮）；「下一题」到 15，「上一题」回到 14，一直停在 Part 2。截图 `03-after-*.png`。 |
| EXAM-04 解析里切 Part 后，解析和题号还停在上一个 Part | `ReviewView` 新增 `switchPart(i)`：切换时选中该 Part 的第一道错题（没有错题就选第一题），并同步当前题、展开的卡片、原题下方的解析和底栏高亮。 | 阅读整套「原题」中选第 1 题，再点 Part 2；听力整套同样操作，点 Part 3。 | 阅读：标签、底栏和解析都变成 Part 2 第 14 题，原题显示 14–26。听力：都变成 Part 3 第 21 题，原题显示 21–29。截图 `04-*.png`。 |
| EXAM-05 在 Part 3 打开的练习记录其实是 Part 1 的 | 整套解析里，练习记录改为按当前 Part 查询，切换 Part 时重新查询（丢弃过时的返回）。按钮和菜单标题写明范围，例如「Part 3 · Sea Change for Salinity 单篇记录」。本次作答对应的那条标「本次」。 | 切到 Part 3，打开「练习记录」，点第一条。 | 菜单标题为「Part 3 · Sea Change for Salinity 单篇记录 · 共 2 次」，第 1 次标为本次；点进去是 *Sea Change for Salinity* 的单篇解析。截图 `05-part3-history.png`。 |
| EXAM-06 暂停时还能用键盘交卷 | 暂停时，顶栏、Part 条、正文和底栏都加上 `inert`，焦点移到「点击继续」，同时关掉已经打开的菜单和弹窗。新增 `askSubmit()`，并在 `submit()` 里检查是否暂停中，暂停时两处都直接返回。锁屏层加上 `role="dialog"` 和 `aria-modal`。 | 阅读整套计时后点暂停：连按 12 次 Tab 记录焦点位置；直接调用交卷按钮的 `click()`；再按空格。 | 12 次 Tab 后焦点都在「点击继续」上，四块区域的 `inert` 都为 true。调用交卷 `click()` 后没有出现弹窗。按空格只会恢复计时，不会交卷。恢复后点交卷，正常弹出「提交整套？」。截图 `06-paused.png`。 |
| EXAM-07 「原题」视图里「只看错题」开关不起作用 | 开关只放在「逐题解析」里。原题按题组整块排版，填空嵌在正文中，逐题隐藏会把文字打断，所以原题视图不再显示这个开关。 | Whale Culture 6/14：开启开关后切到原题，再切回逐题解析。 | 逐题解析卡片从 14 张变为 8 张；原题视图里没有这个开关，题目完整显示；切回逐题解析后开关仍开着，仍是 8 张。截图 `07-paper-no-wrong-only.png`。 |
| EXAM-08 自主组卷弹窗里的下拉框被裁切 | `ComposeDialog.vue`：下拉框加 `min-width:0; width:0; flex:1 1 0`，标签设为不收缩。另外一处：下拉框原来默认是空白，现在默认显示「选一篇（N 篇可选）」。 | 1280×720，启用五个阅读包，打开「组卷做题 → 自主组卷 → 阅读」；选三篇标题最长的，再点「确定这套」。 | 弹窗内容不再横向滚动：scrollWidth 618，clientWidth 618。三个下拉框的右边缘在 923，弹窗右边缘在 950，下拉箭头可见。长标题在框内截断，确定后能正常组卷。截图 `08-*.png`。 |
| EXAM-09 自主组卷的候选篇目重复列出 | 候选按单元 ID 去重。同一篇出现在多个月份的题包里时，只列一次。 | 同一弹窗，统计每个下拉框的选项数、不重复 ID 数和不重复标题数。 | 三个 Part 分别为 92、92、93 篇，和 QA 去重后的数字一致，ID 和标题都没有重复。 |
| EXAM-10 随机组卷失败时，没说出缺哪个 Part | 按后端返回的 `availableSlots` 算出缺哪几个 Part，提示里直接写出来，并告诉用户要装哪一类题包。 | 通过本地接口 `PUT /local/packs/{id}` 把听力改成只启用 01、02（按 QA 的复现条件），然后随机组卷听力。测完已恢复成 02、07。 | 提示为「本地题库里没有听力 Part 3、Part 4 的篇目，凑不齐一整套。请在题库里安装包含 Part 3、Part 4 的听力题包。」自主组卷里四个 Part 分别显示 64、12、0、0 篇可选。截图 `10-listening-missing-parts.png`。 |
| C06 多句答案只播第一句 | `Transcript.vue` 新增 `playRange(区间, 起始句)`：从区间第一句开始，播到区间最后一句结束。单句复读时整个区间一起复读，复读完停在区间开头；连续播放时播完区间接着往下放；拖动或跳到区间外就退出区间播放。`ReviewView` 的「播放答案句（N 句）」改用它。区间为 2–12 句时，额外列出「从某句开始」的按钮；填空题如果某句含有标准答案原词，那一句标「答案」。 | RDA Horse Riding Q16（区间 24–25，C06 点名的那道）和 Booking Request Q2（区间 19–22，答案 Thursday），以 1.3 倍速逐帧记录当前句和播放状态。 | RDA Q16 单句×1：24→25 播完，停回 24 的起点 4:08。单句×2：24→25 播两遍后停下。Booking Q2：19→20→21→22 整段播完；第 22 句自动标为「答案」，点它只复读这一句；连续播放时播完 22 接着放 23、24…。截图 `c06-*.png`。 |

## 没有修的

- **EXAM-11（悉尼到达日期的解析）**：问题在题包 `listening-yearly-high-01` 的解析文字，不是前端或播放逻辑。本块只负责代码，没有改题包。需要主会话转给负责题包内容的任务。
- **content.md 里其他与播放、定位有关的条目**：C05（逐词稿把 “infants” 写成 “inference”）和 C20（解析把展览地点说成录音里有原话）都是题包内容问题，同样需要转给题包内容的任务。C06 是唯一需要改代码的一条，已修。

## 需要主会话协调的

1. **`StatsView.vue:66` 有同样的状态判断错误。** 错因统计只认 `state === "0"`，所以只算到了留空的题，答错（`"2"`）的题全部漏掉，“拼写差一点”等分类偏少。这个文件不归本块，没有改。改法：把条件换成 `state != null && state !== "1"`，或者直接用 `exam/ctx.ts` 里的 `isWrong`。
2. **主进程 `localBackend.js` 改了一处**（组卷解析接口支持 `attemptId`）。`run-linux` 副本要重新跑一次 `localapp/scripts/prepare-linux-run.sh`，并重启应用才会生效。前端已经同步过去了。
3. **共享文件只改了 `components/ComposeDialog.vue`**：候选去重、缺失 Part 的提示、下拉框宽度和默认显示。改之前比对过，文件和开工时一致。

## 改动文件

- 前端：`src/views/ExamView.vue`、`src/views/ReviewView.vue`、`src/exam/{ctx.ts,ChoiceList.vue,MapGrid.vue,HtmlBlanks.vue,Passage.vue}`、`src/review/Transcript.vue`、`src/styles/review.css`（多句答案按钮的样式）、`src/components/ComposeDialog.vue`
- 主进程：`localapp/app/dist-electron/main/localBackend.js`（`mixedReview` 和对应的路由）
- 验收脚本（新增）：`frontend/tools/exam-fix-test.mjs`、`frontend/tools/exam-fix-c06.mjs`

## 剩余问题

- 验证时实际播放了音频，但时间和句子是从播放器状态和页面文字读出来的，没有逐段人工听。
- 只验证了 Linux 无头 Electron 下的深色主题，分辨率 1440×900 和 1280×720。`inert` 在 Electron 的 Chromium 里可用；macOS 上没有实测。
- 测试过程中在副本配置里多生成了一套手动组卷记录（没有交卷），只在 `.qa/exam-fix/cfg` 里，不影响 QA 原始数据。
