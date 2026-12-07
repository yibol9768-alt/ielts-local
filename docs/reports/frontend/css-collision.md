# 全局样式冲突：检查脚本与当前冲突清单

日期：2026-12-07 20:40（新加坡时间）
任务说明：`briefs/css-collision.md`。做到一半范围有调整：PM-SPEC 第 5 节要派 4 个包改几乎所有页面，撞名的类由它们在各自文件里改。本任务只交检查脚本和当前冲突清单。

## 结论

- 交付了检查脚本 `frontend/tools/css-collisions.mjs`，并加了 `npm run check:css`。有冲突时退出码为 1。
- 当前（20:39）扫描 64 个文件，有 **29 个类名冲突**，其中 4 个涉及口语改版冻结文件。完整清单见下文第 3 节，原始输出在 `.qa/css-collision/` 里。
- **我没有改任何页面或样式文件**，改名对照表是空的。主会话之前已把 VocabHome 的 `.ring` 改成了 `.vh-ring`，这是目前唯一一处已修的改名。
- 原定第 4 步的回归（逐页截图，以及 fix3-test、exam-fix-test）**没有跑**：源码没改，后续 4 个包改完后再跑更有意义。vue-tsc 也没跑，理由相同（本任务只新增了 `tools/` 下的脚本，加了一行 package.json 脚本）。

## 1. 检查脚本

用法：
```bash
cd frontend
npm run check:css                        # 有冲突时退出码为 1
node tools/css-collisions.mjs --all      # 另外列出被判为"有意复用"的同名类，供人工复核
node tools/css-collisions.mjs --json     # 机器可读
CSS_SRC=<目录> node tools/css-collisions.mjs   # 扫描别的目录（自测用）
```

扫描范围：`src` 下所有 `.css`，以及 `.vue` 里的全部 `<style>`。只用 Node 内置模块，没有新增依赖。

判定规则（以文件为单位）：
- `U(F)`：文件 F 所有选择器里出现过的类，用来近似"F 的元素会带哪些类"。
- 文件 A 里一条非 scoped 规则 R，如果它要求的类全都在 `U(B)` 里（B≠A），R 就可能命中 B 的元素，记一次冲突。
  - 例：VocabHome 里裸写 `.ring` 只要求 `{ring}`，coach.css 里也有 `.ring`，所以算冲突。
  - 改成 `.vh-ring`，或写成 `.vh .ring`，coach.css 里没有 `.vh`，就不算冲突。
- 以下情况视为有意复用，不算冲突：
  1. **共享文件**：A 是 `styles/base.css` 或 `styles/tokens.css`。它们就是全局组件库，本来就该命中所有页面。反过来，别的文件写了能命中 base.css 元素的同名规则（等于改了全局通用类），仍算冲突。
  2. **只在 A 自己模板里渲染的类**：规则里带了这种类（例如 `.aichat .composer`），它只会命中 A 的元素，或嵌在 A 里的子组件。
  3. **B 在定制 A 的元素**，要同时满足：
     - B 里含这个类的规则都不会反过来命中 A；
     - 并且，要么 A 是常驻样式（main.ts 引入的全局 CSS、App 外壳组件，加载顺序固定，不会随访问顺序变化），要么除 A 以外没有别的模板渲染这个类（例如 MiniAudio 的 `.mini-audio` 被口语页加了父级来定制）。
  4. **不改外观的规则**：规则只有 `-webkit-app-region`（base.css 的全局 no-drag 列表），解析时自动跳过。
- scoped 的 `<style>` 只可能被命中。它的规则带 data-v 属性，漏不到别的组件。
- 模板里的类从 `class="…"` 和 `:class` 里的字符串、对象键提取。`v-html` 注入的内容和 JS 拼出来的类拿不到。拿不到只会让第 2、3 条的豁免变少，结果偏向多报，不会漏报。

白名单写在脚本的 `ALLOW` 里，键是"类名@被命中的文件"，每条都写了理由。目前只有一条：
- `ic@styles/base.css`：exam.css 的 `.timer > .ic` 只作用于考试计时胶囊。base.css 里的 `.timer` 只出现在 `.drag :is(…)` 的 no-drag 列表中，并不渲染计时器。

冻结文件清单（口语改版任务负责）也写在脚本里。涉及这些文件的冲突会标"※涉及冻结文件"，但照样计入冲突。

自测：复制一份 `src`，把 VocabHome 的 `.vh-ring` 改回 `.ring`，脚本能报出原来那个缺陷：
```
.ring
    styles/coach.css  →  会命中 views/VocabHome.vue
        L47  .ring
    views/VocabHome.vue  →  会命中 styles/coach.css
        L199  .ring
```
在现在的 `src` 上不会报 `.ring`。

已知局限：
- 只按类名判断，不看元素标签和 DOM 嵌套。"规则要求的类都出现在 B 的选择器里"不等于真的会命中，所以清单里个别条目可能只是潜在风险。
- 只查"两个文件都写了同名类"。如果 A 懒加载的样式命中了 B 模板里一个 B 自己没写样式的类，这种情况不在本脚本范围内。例如 SettingsView 裸写的 `.mono` `.pack` `.status`，别的模板如果也用了这些类名，进过设置页后就会带上这些样式。
- 文件扫描结果会随其他任务同时改代码而变化。本次运行期间，口语改版任务就已经把 `.band-chip` 改成 `.spk-band-chip`、`.end-ic` 改成了带前缀的名字。

## 2. 改过的文件与改名对照

| 文件 | 改动 |
|---|---|
| `frontend/tools/css-collisions.mjs` | 新增，检查脚本 |
| `frontend/package.json` | `scripts` 里加了 `"check:css": "node tools/css-collisions.mjs"` |

页面和样式文件都没改，改名对照表为空。主会话此前已改的一处：`views/VocabHome.vue` 的 `.ring` 改为 `.vh-ring`。

## 3. 当前冲突清单（20:39 的运行结果）与处理建议

原始输出：
- `.qa/css-collision/check-css.txt`：冲突清单
- `.qa/css-collision/check-css-all.txt`：加上有意复用的 36 个类名
- `.qa/css-collision/check-css.json`

建议的原则：
- 懒加载页面里的私有类加页面前缀，例如 VocabHome 用 `vh-`、SettingsView 用 `sv-`、StatsView 用 `stx-`、AiChat 用 `ac-`。
- 优先改名，不要靠加父级来区分。加父级会提高选择器优先级，可能改变原有的覆盖关系，导致视觉变化。
- 改完跑 `npm run check:css`。

下表"建议"一栏是我读代码后的判断，**都没有截图核实**。

| # | 类名 | 谁的规则命中了谁 | 影响判断 | 建议 |
|---|---|---|---|---|
| 1 | `.chip` | coach.css 与 exam.css 都裸写了 `.chip`，两者都是全局样式，coach.css 引入在后 | **疑似已有缺陷**：做题页选项库的拖放卡片（OptionBank）会吃到 coach.css 的圆角 16px、内边距 5px 12px、字号 `--fs-12`。字号覆盖掉了 exam.css 里的 `calc(var(--fs-14) * var(--text-scale))`，做题字号三档对这些卡片可能失效 | coach.css 改成 `.co-chip`（AdjustDialog、SetupWizard 的模板一起改）。改完选项卡片会回到 exam.css 原设计，需要对照截图确认 |
| 2 | `.today` | VocabHome 裸写的 `.today`（今日卡片）命中 coach.css 的 `.wk-col.today`、`.cal-d.today`、`.week-dots div.today` | 进过「单词」页后，计划页日历和周视图里的"今天"格可能带上卡片样式，和 `.ring` 是同一类问题 | VocabHome 改成 `.vh-today` |
| 3 | `.chat-msgs` `.msg` `.me` `.ai` `.err` | AiChat（随解析页、单词卡、口语加载）裸写的这几个类命中 CoachChat 的消息（coach.css 用的是 `.cc .msg…`） | 进过解析页或单词卡后，教练聊天的消息会叠上 AiChat 的样式 | AiChat 里改成 `ac-msgs`、`ac-msg`。review.css 里的 `.ai-panel .chat-msgs` 要同步改 |
| 4 | `.typing` | AiChat 与 ai.css 各写一套（`display:flex` 和 `inline-flex` 不同），`@keyframes typing` 也重名 | 进过 AiChat 后，写作批改等处的"正在输入"动画布局会变 | AiChat 改成 `.ac-typing`，动画名也改掉 |
| 5 | `.set-row` `.set-note` `.label`（`.set-row .label`） | SettingsView 裸写，命中教练页（CoachToday、CoachPlan、DiagnosticRun、SetupWizard 都用了 `.set-note` 和 `.set-row`） | 教练页的 `.set-note` 大多在 `.coach`、`.wz` 里面，由 coach.css 定样式。**DiagnosticRun 的根是 `.dg`**：它在「今天」和「强弱项」页里，外面包着 `.coach`，所以也被覆盖到 | SettingsView 改成 `sv-row`、`sv-note`。如果教练页想保留通用的"小号说明文字"，在 coach.css 或 base.css 里另立一个公共类 |
| 6 | `.adv-toggle` | SettingsView 裸写，命中 VocabHome、WordCard（它们写的是 `.vh-card .adv-toggle`、`.wc-ai .adv-toggle`） | 进过设置页后，单词页的"学习设置"和单词卡的"问 AI"展开按钮会叠上设置页的样式 | 改成 `.sv-adv-toggle`，或者升格成 base.css 的公共类 |
| 7 | `.f` | SettingsView 裸写 `.f`（表单行，网格布局），命中 StatsView 和 VocabHome 热力图里的 `i.f`（未来日期格） | 进过设置页后，热力图里的未来日期格会变成 grid、带上边框和内边距 | SettingsView 改成 `.sv-f` |
| 8 | `.sel` | SettingsView 裸写 `.sel {user-select:text}`，命中题库列表的 `.unit.sel` 和计划日历的 `sel` | 影响小，只是可以选中文本，但属于撞名 | 改成 `.sv-sel` |
| 9 | `.heat` `.t` `.f` `.c1` | VocabHome 与 StatsView 都写了热力图（`.heat i.l1…l4/.t/.f`），StatsView 还裸写了 `.c1` | 两页的热力图样式互相覆盖，结果看先进哪一页 | 分别改成 `vh-heat` 和 `stx-heat`。`.c1` 加前缀 |
| 10 | `.search` `.clear` | LibraryView 的 `.toolbar .search`、`.toolbar .search .clear` 命中 VocabHome、VocabWords 和口语页的工具栏搜索框 | 进过题库后，其他页的搜索框尺寸可能会变 | LibraryView 改成 `.lib-toolbar` 或 `.lib-search` |
| 11 | `.no-rows` | LibraryView 与 DownloadsView 各写一套 | 互相覆盖 | 各加前缀 |
| 12 | `.show-code`（以及 `.code-in`） | Onboarding（App 外壳，常驻）和 DownloadsView 写了同一段访问码输入框样式 | 两份定义重复，内容基本相同 | 抽到 base.css 当公共类，或其中一方加前缀 |
| 13 | `.nav-item` `.sub` | coach.css 第 407 行 `.nav-item.sub + .nav-item:not(.sub)` 是在改侧栏 | 两个文件都常驻，加载顺序固定，但样式写错了地方 | 把这条移进 `Sidebar.vue` |
| 14 | `.memo` `.textarea` | review.css 与 exam.css 都写了复盘笔记框（exam.css 第 227 行 `.memo .textarea:focus-visible`） | 都常驻，加载顺序固定，同一个组件的样式分散在两个文件 | 把 exam.css 这条移到 review.css |
| 15 | `.transcript` ※冻结 | Transcript.vue（解析页听力原文）裸写的 `.transcript` 命中 SpeakRun 里的同名元素 | 进过听力解析页后，口语练习的转写区可能变样 | 由口语改版任务决定：要么 SpeakRun 改名，要么 Transcript.vue 改成 `.rt-transcript`（review.css 里的引用要同步改） |
| 16 | `.search` 的受害方之一 speaking.css ※冻结 | 见第 10 行 | | 改 LibraryView 一侧即可 |
| 17 | `.spk-cue-say` `.spk-cue-zh` ※冻结 | SpeakRun 和 SpeakingTopic 都在写（口语改版刚加前缀，但两个文件仍各写一套） | 口语内部重复 | 由口语改版任务决定：抽到 speaking.css，或者两边改成不同的名字 |

有意复用（不算冲突）的 36 个类名列在 `check-css-all.txt` 里，例如 review.css 在定制 exam.css 的 `.qb`，WriteExam 在定制 exam.css 的 `.bar-btn`。我粗看过一遍，没发现像 `.ring` 那种懒加载样式随访问顺序互相覆盖的情况。

## 4. 剩余问题

1. 第 3 节的 29 个冲突一个都没修，交给后续 4 个包在各自文件里处理。改完后建议：
   - 跑 `npm run check:css`，退出码应为 0；
   - 按原计划写"依次访问所有页面，再回到今天、强弱项、题库、做题、解析截图"的脚本做回归（CDP 端口 39283，配置 `.qa/css-collision/cfg`），并跑 fix3-test 和 exam-fix-test。
2. 第 1 条（coach.css 的 `.chip` 覆盖做题选项卡片和字号三档）是从代码推出来的，没有截图验证。因为影响做题页，建议优先确认。
3. `check:css` 目前会失败（退出码 1），所以先别加进 `npm run build`，等冲突清零后再接入。
4. 主会话通知过 ExamView.vue 头部的「退出」按钮改动。本任务没有碰 ExamView.vue。
