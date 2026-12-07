# 口语模块改版：以“复制给 ChatGPT 语音练习的资料包”为核心（12-07）

用户要求：口语部分改成“资料包或可直接复制的 md，复制给 ChatGPT 语音版练习”。原实现只在话题详情里有一个次要按钮，主流程仍是应用内录音/转写/评分。

## 结论

- 口语首页的主角改成资料包。首页依次是三步说明、选项、三种练法大卡片和题库列表。题库每行直接有「复制」和「.md」，可以多选组合。应用内录音练习折叠到页面底部和详情页。
- 资料内容按 ChatGPT 语音模式重写。整套模考约 1,250–1,390 词，上限 1,800。单个话题约 600 词，单张题卡约 880 词。3 份样例已存档供审阅。
- 按两条追加要求处理了全局样式冲突：口语文件中所有非 scoped 的选择器都带 `spk-` 前缀，模板里也不再依赖 `card`、`row`、`tag`、`check`。B6 体检里口语相关的条目已改完，axe 复扫口语 3 个页面状态，浅色、深色均为 0 违规。
- 验证：vue-tsc 在口语文件上 0 错误；vitest 7 个文件 168 项全部通过（含新增 5 项）。无头 Electron 交互验收全部通过。全程只用了自己的配置目录 `.qa/speak2/cfg` 和 CDP 端口 39281，没有写 `localapp/app/ui`。

## 做了什么

### 1. 资料内容（`lib/speakpack.ts` 重写）
生成纯 Markdown。给 ChatGPT 的部分全部用英文；中文只出现在下载文件开头给用户看的两行用法说明里，复制的内容不含这两行。结构如下：

1. **Rules（放在最前，8 条）**
   - 全程英文；开语音后先用一句话打招呼，随即提第一个问题。
   - 一次只问一个问题，等我说完，不打断我。
   - 按真实考试顺序和节奏进行。
   - Part 2：读题卡，说 “You have one minute to prepare.”，安静 1 分钟（我说 ready 可以提前开始），最多让我说 2 分钟，到时礼貌打断。
   - 以下面的题目为主干，根据我的回答自然追问。
   - 考试中不点评；教练模式改为每题后用所选语言给一句建议。
   - 不要朗读 Examiner notes。
   - 题目问完后说结束语，然后等我。
2. **Questions**：Part 1（按话题分组）→ Part 2 题卡（**提示句** + You should say 要点 + and explain，有 rounding-off question 时一并列出）→ Part 3。
3. **Examiner notes — DO NOT read aloud**
   - 示范回答要点：Part 1 每题前一两句，不超过约 32 词；Part 2 取每段首句，不超过约 75 词，能覆盖题卡的各个要点；Part 3 不超过约 40 词。
   - 好用表达：只列英文。
4. **Feedback**：在我说 “That's the end of the test. Please give me feedback.” 时才给，用所选语言（英文例句保持英文）。内容包括：
   - 四项估分加总分，各附一句理由；
   - 3 个优点、3 个改进，都引用我的原话；
   - 把最弱的 2–3 个回答改写到目标分（先列我的版本，再给改写）；
   - 5–8 条可替换表达；
   - 不许虚高。
- **长度控制**：超出 1,800 词时依次删减：先去掉 Part 1 示范，再缩短表达表，再去掉 Part 3 示范，最后只留 Part 2 要点。
- **组合**：多选时 Part 1 话题在前，题卡（各自带 Part 3）在后。正好是 1 张题卡加若干 Part 1 话题时就是一整套，这时每个 Part 1 话题只取 3–4 题，让 Part 1 控制在 4–5 分钟。
- **整套模考**：随机抽 Part 1 两到三个话题，加一张题卡及其 Part 3。也兼容旧的“入门模考”整套格式。
- **选项**：练习模式、反馈语言、目标分。目标分默认取学习计划里的口语目标（没有就取总分目标，再没有就 6.5）。手动选过的会记在 localStorage，读写都有 try/catch。

审阅样例都在 `reports/speaking-redesign/`：`full-test.md`（整套，考试模拟，中文反馈，6.5）、`part1-topic.md`（Hometown）、`part2-3-card.md`（可靠的朋友，教练模式）。

### 2. 口语首页（`views/SpeakingView.vue` 重写）
- **顶部**：标题“复制一份资料，交给 ChatGPT 当考官”。下面是三步说明：①复制 ②打开 ChatGPT App 粘贴发送 ③点语音按钮。第 4 格是结束语，点一下可复制。再下面是三个选项。
- **三种练法大卡片**：
  - 整套模考：列出这套包含的话题，按钮有复制整套、下载 .md、换一套，并显示约多少词；“自己挑话题组合”会把当前这套放进已选，再到列表里增减。
  - 单个 Part 1 话题、单张 Part 2&3 题卡：各有“挑一个”（滚到列表并切到对应页签）和“随机复制一个”。
- **题库列表**：Part 1 / Part 2&3 两个页签，保留标签筛选和搜索。
  - 搜索时页签上显示各自的命中数；当前页签没有结果而另一个有时，会提示并给出跳转按钮。
  - 每行依次是：勾选框、标题链接（进入详情）、首题预览、「.md」、「复制」（主按钮，复制后变成“已复制”）、「详情」。
- **复制后的反馈**：顶部出现绿色条“已复制，约 N 词，去 ChatGPT 粘贴吧”，可展开“预览全文”；同时弹出提示框。写剪贴板失败时自动展开全文，方便手动全选复制。
- **多选组合条**：固定在底部，显示“已选 Part 1 话题 2 个 + 题卡 1 张 · 正好是一整套模考 · 约 N 词”，按钮有清空、下载 .md、复制组合。组合条出现时，全局提示框上移到它上方。
- **没装口语包时**：引导页带“去下载中心安装口语题包”按钮（`/downloads?cat=口语`）。
- **页面底部折叠区“在应用里自己录音练”**：保留随机整套和入门模考整套的入口，以及评分记录。从练习页退出回到 `/speaking?inapp=1`，会自动展开这一区。

### 3. 话题详情（`views/SpeakingTopic.vue`）
- 顶部是资料包面板：复制资料（主按钮）、下载 .md、约多少词、三步说明（紧凑版）和选项，复制后同样出现反馈条和全文预览。
- 题目清单保留考官朗读、中文对照、示范回答（含示范朗读、表达高亮、收进生词本、答题思路）。
- 每题的“练”按钮和顶部的“开始练习”去掉了，统一收进底部折叠的“在应用里自己录音练”（开始 / 从第 N 题继续）。

### 4. 其他组件
新增 `components/speaking/` 下三个组件：`SpkSteps.vue`（三步说明）、`SpkPackOpts.vue`（选项）、`SpkCopied.vue`（已复制反馈和全文预览）。旧的 `SpeakPackDialog.vue` 已删除，删前确认没有别处引用。应用内练习（`SpeakRun.vue`、`SpeakingPractice.vue`）功能不变。

### 5. 样式冲突处理（按 12-07 追加要求）
- `styles/speaking.css` 和所有口语 `.vue` 的非 scoped 样式都改成 `spk-` 前缀，keyframes 也加了前缀（如 `spk-pulse-rec`）。
- 模板里不再用全局的 `card`、`row`、`tag`、`check`，改成口语自己的 `spk-panel`、`spk-hrow`、`spk-tag`、`spk-check`。仍在用的全局类只有设计系统基础件：`btn`、`seg`、`label`、`muted`、`serif`、`grow`、`input`、`kbd`、`textarea`、`skel`、`link`。
- 改名中顺带清掉了几处已有冲突：
  - 旧话题页的 `.st-inner` 与 `StatsView.vue` 同名；
  - `SampleAnswer` 的全局 `.band-chip` 与 `WritingReference.vue` 的 `.band-chip.sm` 同名；
  - `SpeakRun` 定义了全局的 `.btn.playing`、`.cue`、`.prep`、`.answer`、`.rec`、`.wave`、`.transcript` 容器等，现已全部加前缀。
- `ai.css` 里原来给 `.fb-card ol.check` 的两条规则不再作用于口语，已在 `SpeakRun.vue` 里用 `.spk-fb-card ol.spk-check` 补上等价规则，`ai.css` 未改动。
- 检查结果：脚本逐条列出口语文件的选择器，除 `.btn.spk-playing`、`.g-band.spk-sg` 两条外都以 `.spk` 开头；这两条本身带 `spk-` 类，只会作用于口语元素。

### 6. 可访问性（B6 体检里口语相关的条目）
- **P1-5 嵌套交互**：列表行改为 `<article>`，不再是 `role="button"`。行内的交互件是勾选框、标题链接（RouterLink）、下载、复制、详情，彼此不嵌套。鼠标点行内其他文字仍会进详情，键盘和读屏走链接和按钮。
- **P1-2 搜索框名称**：输入框加了 `aria-label="搜索口语话题或题目"`，快捷键提示 `.kbd` 加了 `aria-hidden`。
- **按钮名称**：
  - 每行的按钮都带上话题名：“下载「家乡」的 .md 资料”“复制「家乡」的练习资料”“查看「家乡」详情”；勾选框是“选中 Hometown”。
  - 详情页的返回、示范（带 `aria-expanded`）、收进生词本（带 `aria-pressed`）、录音键（开始/停止/取消录音）都有名称。
  - 预览全文的文本框和展开按钮也有名称和状态。
- **P2-6**：英文题干、题卡、示范回答、表达加了 `lang="en"`。
- **对比度**：页签计数、标签计数、行内小标签从 `--c-text-3` 改用 `--c-text-2`。

## 怎么验证的

| 项 | 命令 / 方法 | 结果 |
|---|---|---|
| 类型检查 | `npx vue-tsc --noEmit` | 口语文件 0 错误。整体退出码 2，3 个错误都在别的任务正在改的文件里：`components/welcome/PackStep.vue`、`views/CoachDiagnosis.vue`、`views/CoachPlan.vue` |
| 单元测试 | `SPEAK_PACKS=.qa/speak2/cfg/ielts-trainer/packs SPEAK2_OUT=reports/speaking-redesign npx vitest run src` | 7 个文件 168 项通过。新增 `lib/speakpack.test.ts` 用真实题包（60 个 Part 1 话题、80 张题卡），检查内容：区块顺序 Rules→Questions→Examiner notes→Feedback；Part 2 计时和打断规则；给 AI 的部分不含中文；教练模式 / 英文反馈 / 目标分；单话题不含 Part 2；**全部 80 张题卡和 20 组 3 话题 + 1 卡组合都不超过 1,800 词** |
| 构建 | `npx vite build --outDir .qa/speak2/ui --emptyOutDir` | 通过 |
| 交互验收 | `.qa/speak2/flow.mjs`、`flow2.mjs`（无头 Electron，配置 `.qa/speak2/cfg`，CDP 39281，题库地址指向空端口，不联网） | 见下方列表 |
| 真实下载 | `.qa/speak2/dl.mjs`（CDP 指定下载目录） | `IELTS-speaking-full-test.md`、`IELTS-speaking-Hometown.md` 均落盘，内容正确 |
| 可访问性 | `.qa/speak2/axe.mjs`（用 `.qa/ds-B6` 里的 axe-core 4.10.2） | 首页、多选状态、题卡详情在浅色和深色下都是 0 违规（原先口语有 nested-interactive 60、color-contrast 等）；行内嵌套交互 0；在标题链接上按 Enter 进入详情 |

交互验收结果：
- 复制整套：剪贴板里有 Part 1/2/3 和 Feedback，反馈条显示“已复制，约 1,355 词，去 ChatGPT 粘贴吧”，预览全文与剪贴板内容一致。
- 选“教练模式 / 英文 / 7.5”后复制一行：内容正确，选择已记住；按钮变成“已复制”。
- 多选 2 个 Part 1 + 1 张题卡：组合条显示“正好是一整套模考”，复制出 Part 1×2、Part 2×1、Part 3×1。
- 搜索跨页签提示、标签筛选正常。
- 多选条与提示框不重叠（提示框底边 808 < 组合条顶边 830）。
- 详情页复制资料正常。
- 应用内练习：进入、文字作答、示范、Part 2 准备计时都能用，样式完好；退出能返回。

截图在 `frontend/screens/` 下：
- 改前：`speak2-before-home-light-1440.png`、`-dark-1440`、`-light-1280`、`speak2-before-mock-light-1440.png`、`speak2-before-topic-light-1440.png`。
- 改后首页：`speak2-after-home-light-1440.png`、`-dark-1440`、`-light-1280`、`-dark-1280`。
- 改后状态：`speak2-after-home-copied-light-1440.png`（已复制）、`speak2-after-home-preview-light-1440.png`（预览全文）、`speak2-after-home-multiselect-light-1440.png`、`speak2-after-home-selbar-toast-light-1440.png`、`speak2-after-home-search-hint-light-1440.png`、`speak2-after-home-inapp-light-1440.png`、`speak2-after-empty-light-1440.png` / `-dark-1440`（未装口语包）。
- 改后详情：`speak2-after-topic-p1-light-1440.png`、`speak2-after-topic-p2-light-1440.png` / `-dark-1440` / `-light-1280`、`speak2-after-topic-p2-inapp-light-1440.png`。
- 改后练习页：`speak2-after-practice-light-1440.png`、`speak2-after-practice-answer-light-1440.png`、`speak2-after-practice-p2-prep-light-1440.png`。

## 改动文件
- 改：`frontend/src/views/SpeakingView.vue`、`SpeakingTopic.vue`、`SpeakingPractice.vue`（仅退出后返回的地址）、`frontend/src/lib/speakpack.ts`、`frontend/src/styles/speaking.css`、`components/speaking/SampleAnswer.vue`（类名前缀和可访问名称）、`components/speaking/SpeakRun.vue`（类名前缀、录音键名称、`lang`）。
- 新增：`components/speaking/SpkSteps.vue`、`SpkPackOpts.vue`、`SpkCopied.vue`、`lib/speakpack.test.ts`。
- 删除：`components/speaking/SpeakPackDialog.vue`。
- 未改任何共享组件和全局样式。

## 剩余问题（交给主会话或别的任务）
1. **MiniAudio 播放键名称**：共享组件 `components/MiniAudio.vue` 的播放键只靠 title 念“播放 / 暂停”。口语详情页有一排播放键，读屏无法区分。建议由负责共享组件的任务加 `aria-label`，可以用已有的 `label`/`text` 属性拼出题目。我没改它。
2. **全局对比度 token**：口语页的页签计数和 `.kbd` 我已绕开，但根源 `--c-text-3`（B6 的 P1-4）仍需全局修改。
3. **Electron 下载方式**：主进程没有 `will-download` 处理，点“下载 .md”时由 Electron 默认弹系统另存为窗口。Mac 实机还没看过，无头环境下是用 CDP 指定目录验证的。
4. **口语扩充包**：`speaking-extra-1` 还没上线，没有实测。代码按“读取所有已启用口语包的 topics.json，id 去重”合并，结构相同就会出现在列表里。
5. **“复制给 ChatGPT”是否真的好用**：资料有没有效果要在 ChatGPT 语音模式里实际跑一次，看它是否真的不读 Examiner notes、是否在 2 分钟时打断。我这里没有 ChatGPT App，无法验证，建议用户试一次后反馈。
6. **验收实例**：`.qa/speak2` 的无头 Electron 已按自己记录的 PID 停掉。重跑用 `.qa/speak2/run.sh`，再执行 `node .qa/speak2/flow.mjs .qa/speak2/out`。
