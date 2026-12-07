# 前端小修 fix2：接入学习计划后端修复 — 2026-12-06

任务说明：`briefs/frontend-fix2.md`，另加主会话追加的“专辑名原样显示”。只改了 `frontend/`，主进程一行没动。构建产物已经放进 `localapp/app/ui/`，同时同步到 `localapp/run-linux/app/ui/`。

## 做了什么

| # | 要求 | 改动 |
|---|---|---|
| 1 | 督学消息接入 `stale` | `today()` 一旦返回 `stale:true`（旧点评已失效、`message:null`），「今天」页会先撤下旧文字，标题行显示“进度有变化，正在按最新进度重写…”，然后自动调用 `dailyMessage()`。触发时机：回到窗口（focus）、点「刷新」、首次进入页面。如果后端在生成途中又检测到变化（返回 `stale:true`），或者 `stale` 状态下生成失败，就显示「进度已变化，点此更新点评」按钮。同时删掉了前端按旧 `expectedPct` 口径做的二次判断（`viewPace`/“今天待完成”），快慢改为直接显示后端的 `status/deltaDays`，「教练」页的状态行也一并改了。<br>文件：`src/views/CoachToday.vue`、`src/lib/coach/index.ts`、`src/lib/coach/types.ts`、`src/views/CoachChat.vue`、`src/styles/coach.css` |
| 2 | 诊断入口改用只读接口 | `DiagnosticRun` 打开时先调用 `startDiagnostic({readOnly:true})`：进行中的会话接着做，已完成但还没看过结果的会话直接显示「出诊断结果」；只有没有会话，或上一轮已经看过结果，才调用 `startDiagnostic({})` 新开一轮。回到窗口刷新进度时也只走只读接口。原先“先查 `profileAnalysis().diagnostic`，避免再调 `startDiagnostic` 时被另起一轮”的绕开代码已删除。本地模拟版同样支持 `readOnly`。<br>文件：`src/components/coach/DiagnosticRun.vue`、`src/lib/coach/diagnosis.ts`、`src/lib/coach/index.ts` |
| 3 | 典型错题直接用后端标题 | 显示 `title`（缺失时用同值的 `titleZh`）。删除了原来“标题是数字 ID 时去题库查标题、截 18 字”的兜底逻辑。标题过长时用 CSS 省略号，悬停显示全文，并修正了标题和“第 N 题”之间的间距。<br>文件：`src/views/CoachDiagnosis.vue`、`src/styles/coach.css` |
| 4 | Mac 麦克风授权 | 录音前先调用 `window.trainer.speaking.requestMicrophoneAccess()`。等待期间，Mac 上提示“如出现系统弹窗请点「允许」”（是否弹窗由主进程决定）。返回 `denied` 时显示引导卡：系统设置 → 隐私与安全性 → 麦克风 → 打开「雅思训练」，卡上有「打开系统设置」「再试一次」「先用文字作答」三个按钮。返回 `restricted` 时说明麦克风被管理策略限制，不显示“打开系统设置”。返回 `not-applicable`、`unknown`，或者没有这个接口时，照旧走 `getUserMedia`。在 Mac 上，`getUserMedia` 报“拒绝”时也改为显示引导卡。<br>文件：`src/lib/mic.ts`（新增）、`src/components/speaking/SpeakRun.vue`、`src/styles/speaking.css` |
| 5 | AI 文本渲染 | **根因**：`coach.css` 里有一条 `.dx-md p > b:only-child { display:block }`。`:only-child` 不把文字节点算进去，所以“`**强项**：正文`”里的加粗也被当成独占一行，冒号和正文就掉到了下一行。这条规则已删除，改为由渲染函数识别“整行只有加粗”的情况，按小标题处理。<br>**另做了轻量规整**（`src/lib/mdtext.ts` 中的 `tidyAiText`，`md()` 渲染前会先调用它）：单独一行的冒号或标点接回上一行；行首冒号接回加粗小标题；`**强项：**` 改成 `**强项**：`；加粗后的英文冒号改成中文冒号；中文冒号后不留空格；去掉 `---` 分隔线；合并多余空行；去掉标题结尾的冒号；有序列表中间隔了空行时不再重新从 1 编号，也支持 `1、`；`6.5 分…` 这类行不会被误当成列表；没配对的 `**` 不显示；列表项的续行会并入该项。今日督学原本按纯文本显示，现在用 `plainAi()` 去掉 Markdown 记号后再显示。<br>`md()` 被诊断解读、教练聊天、AI 陪练三处共用，这次改动三处一起生效。 |
| 6 | 第三方来源标签自查 | 搜索了 `src/` 下所有页面，没有写死的「Z家」「D家」「各家题库」「九分」等用户可见文案。唯一剩下的是 `albumName()` 里兼容旧格式的正则，它只用于去掉来源前缀，不会显示出来。 |
| 追加 | 专辑名原样显示 | `albumName()` 遇到已含“·”的成品名（如「听力 · 全年高频」「原创模考 01 · 阅读」）原样返回；只有没有“·”的旧格式才去掉来源前缀并加间隔点。题库页、搜索结果、写作页都用这个函数。<br>文件：`src/lib/format.ts` |

## 怎么验证的（都在前台跑完）

```bash
cd ./frontend
bash tools/build-ui.sh                      # vue-tsc --noEmit 0 错误 + vite build → localapp/app/ui，✓ built
node tools/md-test.mjs                      # AI 文本渲染 20 个用例：全部通过
node tools/album-test.mjs                   # 专辑名 9 个用例（新格式原样、旧格式中性化）：全部通过
cp -a .work/cfg-coach .work/cfg-fix2        # 复用前端验收的真实用户目录（真实主进程 + 计划/诊断/练习记录），不动原目录
bash tools/run-offline.sh .work/cfg-fix2 .work/bank 29241   # 断网命名空间 + MemoryMax=6G
CDP_PORT=29241 bash tools/ns.sh .work/cfg-fix2 node tools/fix2-test.mjs library today diag mdsample mic
#   → 25 项 PASS，「全部通过」，运行期间控制台无报错
bash tools/stop-offline.sh .work/cfg-fix2
```

`tools/fix2-test.mjs` 关键检查（真实 IPC，不是模拟数据）：
- **专辑名**：主进程返回的是「阅读 · 12 月高频」「原创模考 01 · 阅读」等成品名，页面原样显示，全页没有出现“· ·”。写作页的「写作 · 大作文高频」「原创模考 01 · Task 2」等同样核对过。
- **stale**：先通过主进程 `adjustPlan` 真实调整计划，确认后端 `today()` 返回 `{stale:true, message:null}`；触发 focus 后，页面自动调用 `dailyMessage`，后端变为 `stale:false` 并有了当天点评，页面文字与后端点评逐字一致。点「刷新」走的是同一条路径。进度没变时回到窗口，不会重新生成点评。页面上的快慢（「超前 3 天」）与后端 `pace` 一致。
- **诊断只读**：进入「更新诊断」前后，以及回到窗口刷新后，会话 ID 都是同一个 `02efff16…`，没有新开会话。
- **典型错题**：页面标题与后端 `weaknesses[].refs[].title` 一致，例如 “Moss in the City 第 31 题”。
- **麦克风**：真实调用 `requestMicrophoneAccess()`，Linux 上返回 `{granted:true,status:"not-applicable"}`。拒绝和受限两种状态用 `localStorage["trainer.mic.mock"]` 模拟，分别核对引导卡的文案和按钮。

## 截图（`frontend/screens/`）

| 文件 | 内容 |
|---|---|
| fix2-01-library.png（`frontend/screens/fix2-01-library.png`） | 题库：专辑名原样显示，没有重复的间隔点 |
| fix2-02-writing.png（`frontend/screens/fix2-02-writing.png`） | 写作专辑名 |
| fix2-03-today-before.png（`frontend/screens/fix2-03-today-before.png`） | 今天：快慢直接取后端（超前 3 天） |
| fix2-05-today-updated.png（`frontend/screens/fix2-05-today-updated.png`） | 调整计划后自动换上的新点评。快慢和首项任务没变，所以文字恰好和旧的一样，生成时间是新的 |
| fix2-06-diagnosis-report.png（`frontend/screens/fix2-06-diagnosis-report.png`） | 强弱项页诊断解读（规则版，离线没有 AI） |
| fix2-07-diagnosis-refs.png（`frontend/screens/fix2-07-diagnosis-refs.png`） | 典型错题用后端标题 |
| fix2-08-diagnostic-run.png（`frontend/screens/fix2-08-diagnostic-run.png`） | 更新诊断：沿用已完成的会话，直接显示「出诊断结果」 |
| fix2-09-mic-denied.png（`frontend/screens/fix2-09-mic-denied.png`） / fix2-09-mic-restricted.png（`frontend/screens/fix2-09-mic-restricted.png`） | 麦克风被拒绝 / 被限制时的引导卡 |
| fix2-10-ai-markdown-sample.png（`frontend/screens/fix2-10-ai-markdown-sample.png`） | **注入的样例**：把典型的问题输出（`**强项**` 下一行单独一个“：”、`**弱项：**`、`---`、列表项之间隔空行、`3、`、`**…**:`）用新渲染函数排好，放进真实诊断页的解读卡里截图，只改了页面 DOM。卡片标题仍显示“规则版”，因为卡片本身来自离线规则解读 |

## 剩余问题

1. **“正在重写”的中间态没有截到图**：离线时点评由规则生成，耗时不到 50 毫秒。逻辑已由检查覆盖（后端的 `stale` 被页面消费、旧文字被替换）。「进度已变化，点此更新点评」按钮只在“生成途中进度又变”或“`stale` 状态下生成失败”时出现，这次没能用真实数据构造出来，未实测。
2. **「打开系统设置」按钮未在 Mac 实机验证**：主进程没有提供专门打开系统设置的接口，前端用的是 `x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone` 链接，交给 Electron 处理外部协议。主进程在 macOS 上的权限处理器对非 media 权限直接放行，理论上可以打开，但需要 Mac 实机复验。更稳的做法是由主进程提供 `trainer.speaking.openMicrophoneSettings()`（内部调用 `shell.openExternal`），前端已经预留：有这个接口就优先用它。**这一项请主会话协调 Mac 或主进程任务。** 系统授权弹窗、授权后是否需要重启应用，也要随新版应用在 Mac 上复验。
3. **AI 正文里的「Z家」「D家」来自数据**：例如旧截图 `coach-realai-diagnosis-1.png` 中的“D家听力全年高频”，是模型引用了主进程给的专辑或题包名。前端没有写死这些文案，要等主进程统一改名后才会消失。前端没有去改写 AI 正文。
4. 真实 AI 诊断解读这次没有联网重跑，测试命名空间不转发 AI 网关。渲染规整已由 20 个单元用例和注入样例截图覆盖。
5. 测试用户目录 `frontend/.work/cfg-fix2`（约 636MB，复制自 `cfg-coach`）保留着，计划已被测试调整过两次。不需要可以删除，删除前请确认。
