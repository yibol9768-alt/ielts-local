# 前端小修 fix3：窗口整体上移、改卷按钮状态不复位 — 2026-12-06

任务说明见 `briefs/frontend-fix3.md`。这次只改了 `frontend/`，主进程没有改动。构建产物已经放进 `localapp/app/ui/`，并同步到 `localapp/run-linux/app/ui/`。

## 1. 窗口内容整体上移（release-21）

### 根因（已复现）
截图里的窗口高 709px。侧栏「已启用题包」有 8 个，侧栏是不带滚动的竖向 flex，题包一多就把「设置」挤到窗口外面，整个文档因此变成 750px 高。`body{overflow:hidden}` 只能挡住滚轮，挡不住程序滚动。焦点一旦落到侧栏底部的「设置」链接（或者任何 `scrollIntoView` / 不带 `preventScroll` 的 `focus()` 沿祖先链往上滚），浏览器就会把整个文档滚上去 41px。

用旧版构建在 1280×709 下复现：对「设置」链接调一次 `focus()`，`document.scrollingElement.scrollTop` 就从 0 变成 41。复现出的画面和 Mac 截图一模一样：顶栏被截掉一半，logo 跑到红绿灯底下，「设置」浮在内容上，见 fix3-00-before-repro.png（`frontend/screens/fix3-00-before-repro.png`）。

### 改动
- **根层锁死**（`src/styles/base.css`、`src/App.vue`）：`html, body` 设 `overflow:hidden; overscroll-behavior:none`；`#app`、`.app`、`.app-main` 设 `overflow:clip`，高度锁在 `100%`/`100dvh`，`.app-main` 加 `min-height:0`。`clip` 和 `hidden` 不同，元素不再接受任何程序滚动，里面的内容溢出也撑不高文档。
- **侧栏**（`src/components/Sidebar.vue`）：题包列表放进 `.side-list`，由它自己滚动（`overflow-y:auto`）。侧栏本身 `overflow:clip`，「设置」始终贴底。
- **定位只滚内容容器**（新文件 `src/lib/scroll.ts`）：
  - `reveal(el, {block, behavior, margin})` 找到最近一个可滚动的内容容器，只改这个容器的 `scrollTop`。
  - `focusIn(el)` 一律用 `focus({preventScroll:true})`，需要时再调 `reveal`。
  - 换掉了全部 `scrollIntoView` 和裸 `focus()`，`src/` 里现在已经没有这两种调用，涉及：做题页题号定位、笔记聚焦，解析页答案卡、原文句定位，写作复盘的批注联动，写作开始时聚焦作文框，设置页分区跳转，题库和口语的 ⌘K 搜索，背单词拼写框，查词“真题原文”弹窗，填空题回车跳到下一空。
- **兜底**（`installRootScrollGuard`，在 `main.ts` 里安装）：根文档、`#app`、外层布局（侧栏、主区、各页根节点）只要被滚动，立刻归零；每次换页后也归零一次。

### 回归测试 `frontend/tools/fix3-test.mjs root`
覆盖今天、强弱项、题库、组卷做题、解析、写作目录、写作做题、写作复盘、口语、口语话题、单词、单词本、背单词、设置、统计、教练。每页先记录初始布局，再做这一页特有的跳转或定位：
- 今天：焦点落到「设置」（原 bug 的路径）、点「刷新」
- 组卷：点首、中、末题号，切 Part，在填空里连续回车
- 解析：点 3 道题
- 写作：开始后自动聚焦，长作文把光标放到末尾
- 口语：⌘K
- 背单词：答一题
- 设置：4 个分区跳转，带 `section` 参数打开

另外每页都做一轮**压力测试**：对页面上所有可聚焦元素调原生 `focus()`，再对最后一个元素和侧栏底部调原生 `scrollIntoView()`。

每一步断言：`document.scrollingElement.scrollTop===0`，`body`、`#app`、页面根节点都没有被滚，文档高度不超过窗口，顶栏 top、侧栏 logo top、主区 top 和初始值一致，「设置」在窗口内。组卷页还另外检查了定位滚动的是题目区。

## 2. 结果已出但按钮仍是「AI 改卷中…」（release-28）

原代码（`src/views/WriteReview.vue`）先把结果写进页面，再依次 `await` 保存改卷结果、回写分数、读历史记录，三步都做完才复位 `grading`。所以只要保存慢一点或者卡住，就会出现截图里“结果显示了、按钮还在改卷中”的状态。另外，已经有旧结果时再「重新改卷」，如果失败了，错误只写进空状态卡片，而这张卡片此时不显示，用户看不到任何反馈。

改成：
- AI 接口一返回（无论成功还是失败），就在 `finally` 里结束改卷状态。保存放到后面做，保存失败时单独提示“结果没能保存到本机”。用序号丢弃过期的请求。
- 重新改卷期间，旧结果上方显示提示条“正在重新改卷，完成前先显示上一次的结果”。失败时提示条给出原因和「重试」按钮，按钮恢复为「重新改卷」。
- 首次改卷失败时，卡片显示原因和「重试」按钮，顶栏按钮显示「重试改卷」。

测试 `fix3-test.mjs grade` 在页面里拦截 fetch：`/ai/grade/writing` 返回注入的示例批改数据或 503，保存接口人为延迟 6 秒。测试只拦截了 fetch，页面代码没有为测试做任何改动。逐项断言：
- 改卷中，按钮不可点
- 结果出来、保存还没返回时，按钮已经是「重新改卷」
- 重新改卷进行中，提示条和旧结果同时显示
- 重新改卷失败后，按钮复位，提示条有原因和「重试」
- 点「重试」后成功
- 首次改卷失败后能重试，重试成功

截图 10–13 里的分数和批注都是注入的示例数据，只用来核对界面状态。

## 3. 全页面排查“状态没复位”

| 位置 | 问题 | 处理 |
|---|---|---|
| 今日督学（`CoachToday.vue`） | 点评生成到一半进度又变了（`today()` 返回新的 `stale:true`），旧逻辑直接忽略这次变化，生成完还会把新 today 的 `stale` 改成 false，点评停在旧进度上 | 记下“途中又变了”，这一段写完后按最新进度自动再写一次。只清掉开始生成时那份 today 的 `stale`。复位放进 `finally` |
| 诊断解读（`CoachDiagnosis.vue`） | 更新诊断后要求强制重写，如果此时上一段解读还在生成，重写请求会被直接丢掉，页面一直显示更新前的解读 | 排队，上一段结束后接着重写。复位放进 `finally` |
| 口语转写和评分（`SpeakRun.vue`） | 转写或评分进行中切到下一题，结果会落到新题上，新题的「评分中」「转写中」状态也会残留 | 每进一题递增令牌，过期结果直接丢弃，换题时复位转写、评分、朗读三个状态。评分时用开始时的题目和转写写记录 |
| 朗读（`lib/vocab/speech.ts`） | 播放中被 `stopSpeech()` 或下一段打断时，旧的 Promise 永远不会结束，依赖它的「正在朗读」状态无法复位 | 打断时也结束上一段的 Promise。系统语音的兜底超时按字数放宽（原来固定 6 秒，Part 2 长题卡会提前判定结束）。口语页的 `say()` 加令牌，旧的那段结束时不会把新一段的状态清掉 |
| 访问码弹窗「保存」（`AccessCodeModal.vue`） | 主进程接口抛错时，按钮一直转圈 | `try/finally`，出错显示原因 |
| 设置「测试连接」、下载中心刷新、首次引导查目录和校验访问码 | 同上（`catalog()` 或 `getConfig()` 抛错时卡住） | `try/finally` |
| 写作手写稿识别（`WriteExam.vue`） | 关掉弹窗后换一张图，上一次的识别结果会写进新弹窗 | 结果只写回本次弹窗自己的状态，复位放进 `finally` |

检查后没有问题的：教练发送和 AI 讲题聊天（已经在 `finally` 里复位）、生成计划和重新生成（`finally`；向导成功后组件随即卸载）、调整计划、组卷、交卷、任务「打开中…」（`finally`）。

## 验证命令与结果（都在前台跑完）

```bash
cd ./frontend
bash tools/build-ui.sh            # vue-tsc 0 错误 + vite ✓ built → localapp/app/ui，已同步 run-linux
node tools/md-test.mjs            # 全部通过（确认没有影响原有渲染）
node tools/album-test.mjs         # 全部通过
cp -a .work/cfg-fix2 .work/cfg-fix3
bash tools/run-offline.sh .work/cfg-fix3 .work/bank 29243        # 断网命名空间 + MemoryMax=6G
CDP_PORT=29243 bash tools/ns.sh .work/cfg-fix3 node tools/fix3-test.mjs root grade          # 1280×709：68 项通过，0 失败
W=1440 H=900 CDP_PORT=29243 bash tools/ns.sh .work/cfg-fix3 node tools/fix3-test.mjs root  # 1440×900：58 项通过，0 失败
bash tools/stop-offline.sh .work/cfg-fix3
```
完整日志：test-1280x709.log（`reports/frontend-fix3/test-1280x709.log`）、test-1440x900.log（`reports/frontend-fix3/test-1440x900.log`）。两次运行期间都没有未捕获异常。

## 截图（`frontend/screens/`）

| 文件 | 内容 |
|---|---|
| fix3-00-before-repro.png（`frontend/screens/fix3-00-before-repro.png`） | **修改前**，旧版构建：「设置」获得焦点后整页上移 41px，和 Mac 截图一致 |
| fix3-01-today.png（`frontend/screens/fix3-01-today.png`） … fix3-08-settings.png（`frontend/screens/fix3-08-settings.png`） | 修改后各页在压力测试结束时的画面：顶栏、红绿灯区和 logo 都在原位，题包列表在侧栏里自己滚，「设置」贴底。这些图是最后一次 1440×900 运行留下的 |
| fix3-10-writing-graded.png（`frontend/screens/fix3-10-writing-graded.png`） | 结果已出、保存还在进行时，按钮已经是「重新改卷」（1280×709） |
| fix3-11-writing-regrading.png（`frontend/screens/fix3-11-writing-regrading.png`） | 重新改卷中：提示条和旧结果同时显示 |
| fix3-12-writing-regrade-failed.png（`frontend/screens/fix3-12-writing-regrade-failed.png`） | 重新改卷失败：提示原因并给「重试」，按钮已复位 |
| fix3-13-writing-first-failed.png（`frontend/screens/fix3-13-writing-first-failed.png`） | 首次改卷失败：卡片里显示「重试」，顶栏按钮显示「重试改卷」 |

## 剩余问题
1. **Mac 实机没有复验**。根因已在 Linux 上按截图尺寸复现并修好，但 Mac 上究竟是哪个动作把焦点送到了「设置」（键盘 Tab、窗口激活时恢复焦点，或是别的情况）没有办法确认。不管是哪种触发方式，现在根层都不会再被滚动。建议随下一版 Mac 包在小窗口、题包较多的情况下看一眼「今天」页。
2. 写作改卷的成功、失败、慢保存三种情况都是在页面里拦截 fetch 模拟的。断网命名空间里没有 AI 网关，所以没有用真实 AI 再走一遍。
3. 口语转写和评分的过期结果丢弃、朗读打断后复位、督学途中进度变化后自动重写、诊断解读重写排队：这几项代码已经改好，类型检查也通过了，但没有专门的端到端用例。前两项需要麦克风或真实 AI，后两项在离线规则生成时耗时不到 50ms，很难构造出“途中”状态。
4. 测试用户目录 `frontend/.work/cfg-fix3`（约 637MB，复制自 cfg-fix2）保留着。3 篇作文的改卷结果已被测试改写成注入的示例数据，计划也沿用 fix2 调整过的版本。不需要可以删除，删除前请确认。
