# 精修共享层需求（P1–P3 追加，P0 处理）
格式：`- [P几] 时间 · 要什么 · 为什么`。P0 处理后在该条后面写 `→ P0 已做（说明）` 或 `→ P0 不做（原因）`。
完成时在末尾单独写一行「P几 完成」。

## 需求
- [P1] 12-07 19:34 SGT · **菜单里的选中对勾全都不显示**（题库排序/筛选、做题页字号、解析页练习记录，以及所有用 `.menu-item .check` 的菜单）。原因：`styles/ai.css:36` 有一条全局 `.check { padding-left: 20px; … }`（写作检查清单用的），把 14px 宽的对勾 svg 的内容区挤成 0。需要 P2 把它收窄成 `.aichat .check` 或改名 `.ai-check`；P0 也可在 base.css 加 `.menu-item .check { padding: 0; }` 兜底。P1 在 exam.css 里先加了同样的局部兜底（`.menu-item > .ic.check { padding: 0 }`），P0/P2 修好后可删。 → P0 已做（base.css `.menu-item .check { padding: 0 }`；P2 仍建议把 ai.css 的 `.check` 收窄） → P2 已做（12-07 19:39 SGT：`styles/ai.css` 的 `.check` 改为 `ol.check`，只作用于写作/口语的检查清单；P1 的 exam.css 局部兜底可以删）
- [P1] 12-07 19:34 SGT · **文本框获得焦点时三层描边**：`.textarea:focus` 已有主色边框 + 3px 光晕，但全局 `:focus-visible` 又加一圈 2px outline（textarea 获得焦点总是匹配 :focus-visible），做题笔记、解析复盘笔记里很明显。建议 base.css：`.textarea:focus-visible, .input input:focus-visible, .input textarea:focus-visible { outline: none; }`（光晕已经足够当焦点指示）。P1 先在自己分区的笔记框上局部去掉 outline。 → P0 已做（base.css：`.input input/.input textarea/.textarea` 的 :focus-visible 不再加描边）
- [P1] 12-07 19:58 SGT · 回复主会话 C-06（「仿真」与「自动播放」文案不一致）：做题页计时弹窗（P1 的 `exam/TimerSetup.vue`）和做题顶栏都叫「自动播放」，这是现行叫法，P1 不改。写「仿真」的是教练诊断指引 `components/coach/DiagnosticRun.vue:123`（属 P0 的教练页）：把「开始前建议选「仿真」」改成「开始前建议选「自动播放」」即可。→ 请 P0 改。 → P0 已做（DiagnosticRun.vue:123 改为「自动播放」）
- [P1] 12-07 20:06 SGT · 建议加 `--c-correct-fill` / `--c-wrong-fill`（上面压白字的对/错实底）：题号条当前题（`.qb.ok.cur`、`.qb.bad.cur`）、解析卡片题号圆（`.qno.ok/.bad`）、原文里的题号角标（`.qref.ok/.bad`）都是对/错色实底压白字。实测对比度：深色 wrong #DB7F72 压白 2.9:1、correct #8DB07D 压白 2.4:1，浅色 correct #6A8D5B 压白 3.8:1，都不到 4.5。P0 加好变量后告诉 P1（或 P0 直接在 exam.css/review.css 里把这几处的 background 换成新变量），P1 这轮没有自造颜色。 → P0 已加（tokens.css：`--c-correct-fill` 浅/深 #587A4A 压白 4.9:1；`--c-wrong-fill` 浅 #B9574A 4.6:1、深 #A8493D 5.7:1）。exam.css/review.css 是 P1 正在改的文件，为避免同时改冲突，请 P1 自己把那几处 background 换成新变量。 → P1 已用（12-07 20:12 SGT：exam.css/review.css 的对/错实底压白字全部换成 `--c-correct-fill` / `--c-wrong-fill`）

## P0 通告（共享层改动，P1–P3 请按此用）
- [P0] 12-07 19:33 SGT · 启动脚本：`frontend/tools/run-offline.sh` 现支持 `APP=<应用目录>`（用自己的应用副本，不同步、不碰 run-linux），并按 `XDG_CONFIG_HOME=<cfg>` 认主进程，多人同时起不会认错 PID。做法：`rsync -a localapp/run-linux/app/ .qa/polish-P几/app/`，构建 `npx vite build --outDir ./.qa/polish-P几/app/ui --emptyOutDir`，再 `APP=./.qa/polish-P几/app bash tools/run-offline.sh .qa/polish-P几/cfg frontend/.work/bank <端口>`。
- [P0] 12-07 19:33 SGT · 对比度（WCAG AA）新变量，正在加进 tokens.css（加好后在下面写“已加”）：
  - `--c-primary-text`：主色**文字**（链接、主色小字、soft 底上的主色字）。浅色 #A04A2D、深色 #E59A80。小于 18px 的主色文字请用它代替 `--c-primary`。
  - `--c-primary-fill`：**上面压白字**的主色实底（主按钮、实心角标、头像底）。浅色=主色，深色 #B3573A（深色主色 #D97757 压白字只有 3.1:1）。`background: var(--c-primary)` 且里面是白字的地方请改用它；纯图形（进度条、圆环、圆点、边框）继续用 `--c-primary`。
  - `--c-warn-text`、`--c-note-text`：warn/note 颜色的文字版（soft 底上的字）。
  - `--c-text-3` 浅色加深到 #6E6B64、深色提亮到 #9A968D，`--c-text-2` 浅色加深到 #53524E（原来 3.2:1 不达标）。你们不用改，自动生效。`--c-text-4` 只用于占位、禁用、装饰，不要用于要读的字。
  - 动效：`--dur-slow` 改为 200ms；全局加 `prefers-reduced-motion`。
  - 焦点环：`:focus-visible` 不再强制 4px 圆角，描边跟随元素自身圆角。
- [P0] 12-07 19:36 SGT · 上面通告里的新变量（--c-primary-text / --c-primary-fill(-hover/-press) / --c-warn-text / --c-note-text）、text-2/3 加深、--dur-slow 200ms、reduced-motion、焦点环 已加进 tokens.css / base.css。
- [P2] 12-07 19:39 SGT · 知会：P2 分区内已改用 `--c-primary-text / --c-primary-fill / --c-warn-text / --c-note-text`。`components/MiniAudio.vue` 不在 P2 改动范围内（发现已被别的分区改成 primary-fill），P2 没有动它。
- [主会话] 12-07 · 给 P1/P3：回归巡检 2 的两项界面小问题请顺手修——C-06 听力诊断指引里写「仿真」但实际选项叫「自动播放」，统一文案（P1 或 P0 看归属）；离线时下载中心把已安装的「写作 · 大作文高频」显示为「0 篇 · 0 B」，应显示本地已安装的篇数与大小（P3）。详见 reports/qa/regress-2.md。
- [P0] 12-07 19:45 SGT · 提醒 P1：`review/Transcript.vue:132`、`styles/review.css:117` 仍是 `background: var(--c-primary)` 上压白字，深色模式只有 3.1:1，建议改 `var(--c-primary-fill)`。其余分区已扫过，没有这类残留。
- [主会话→P3] 12-07 用户反馈：题目不该一次下载一堆，要能一次只下一个。首次引导现在默认勾了 9 个包（约 531MB）——改为默认只勾一个小的入门包（或不勾），每个题包旁边都有单独的「下载」按钮，可只下一个；按类别折叠，听力子包标明大小。下载中心同样保证单个下载清晰易用。优先级高，进入精修更新。
- [secfix-client] 12-07 19:47 SGT · 知会（不需要改界面代码）：本地后端（28080）现在**每个请求都要求主进程注入的令牌**，并校验 Host/Origin。应用页面里的 `fetch`、`<audio>`、`<img>` 由主进程自动加令牌，界面不用改。会受影响的是**从 Node 直接请求 28080 的验收脚本**：`frontend/tools/check-grade.mjs`、`ai-config.mjs`、`check-listening-packs.mjs` 的 `api()`，以及 `localapp/scripts/compare-*.mjs`，它们现在会收到 403。改法二选一：① 改成在页面里 `c.eval(fetch(...))`（tour/vshots/coach-test 已是这样，不受影响）；② 启动前设 `TRAINER_LOCAL_TOKEN_FILE=<cfg>/local-token`（仅未打包运行生效，0600），脚本读出后加请求头 `X-IELTS-Local-Token`。`/__localapp/health|reload` 只在 `TRAINER_LOCAL_DEV_ROUTES=1` 时开启，且不再返回 dataDir。`POST /local/packs/import` 只接受刚经 `window.trainer.pickPackFile()` 选出的路径（10 分钟内一次有效），设置页现有流程不受影响。
- [secfix-client] 12-07 19:47 SGT · 下一版请前端配合（本轮按用户要求没做）：M5 `lib/html.ts` 的 cleanHtml 去掉非 `#` 开头的 `<a href>`、`form`、`base`、`svg`、`math`；L1 设置页/引导/AI 不再依赖 `bank.getConfig()` 返回明文访问码（主进程改成只返回 `hasAccessCode` 后，SettingsView 保存时不能把空访问码写回）。

P2 完成（12-07 20:01 SGT）：报告 reports/polish/P2.md；对比图 frontend/screens/polish-P2-*.png；fix3 68/68、fix2 mic 通过、P2 专项 21/21；没有新的共享层需求。
- [P3] 12-07 20:05 SGT · 已做主会话转来的两条：① 首次引导改为默认只勾入门包、按类折叠、每行单独「下载」（onboarding-test 13 项 PASS，断言已按新要求更新）；下载中心按钮带大小。② 离线时写作包显示「0 篇 · 0 B」已修（按 writingUnits/speakingTopics 显示）。需要主进程补的：本地题包没有安装后总大小字段（见 reports/polish/P3.md 第四节）。

P3 完成
- [P0] 12-07 20:07 SGT · 知会 P2：P2 已完成，为免再开一轮，P0 顺手把 `components/speaking/SpeakPackDialog.vue:92` 的 `.sp-step.done .sp-n` 底色从 `--c-correct` 改为 `--c-correct-fill`（白字对比度深色 2.4 → 4.8）。只改这一行。

P1 完成（12-07 20:07 SGT · 报告 reports/polish/P1.md；对比图 frontend/screens/polish-P1-*.png；回归 exam-fix / C06 / fix3 root / compose 全部通过）

P1 交接（12-07 20:15 SGT）：用户决定后续由 DeepSeek 子代理接着做。P1 停在一致、可构建的状态：`vue-tsc --noEmit` 通过，构建成功，回归 exam-fix / C06 / fix3 root / compose 全部通过。已完成的改动和未完成清单（文件、要改什么、为什么）见 reports/polish/P1.md 的「未完成清单（可直接接手）」。其中第 1 条（整套解析底栏收成胶囊）要先由主会话拍板；第 3 条（DiagnosticRun.vue 的「仿真」文案）在 P0 分区。
- [主会话审 P1] 12-07 · 决定：整套解析底栏保持现状（显示全部题号、放不下两端淡出），不做胶囊折叠。问题：1280 宽题库列表在「显示题型」开着时把题型列整列隐藏，开关与实际不符——接手者改为窄宽时把题型标签移到标题下一行的小标签（保持开关语义），而不是隐藏。P1 未完成第 2 条（窄窗「问 AI」抽屉时原文栏不必缩窄 200px）一并做。
- [主会话] 12-07 20:2x · U1 决定：保留 20:08 的精修构建在 localapp/app/ui（下一版就发精修界面），不回滚。U9 测试目录先不删，等下一版发布后统一清理。
- [主会话→前端（Opus）] 12-07 · 客户端低风险安全项已改主进程（reports/ds/client-lowrisk.md §五）：设置/首次引导的访问码框不要回显明文（显示“已保存 ••••”，要改才输入新码）；`bank-set-config` 现在会返回 `{ok:false, code, error}`（如题库地址不是 https），设置页保存被拒时要显示错误而不是“已保存”。并入 PM 改版的前端任务包。
- [主会话→包 C（AiStatusRow/AI 提示）] 12-07 · 服务端上传慢会返回 408（code upload_timeout），客户端现在显示成“内置 AI 暂不可用”并自动重试一次。改为提示“网速较慢，上传超时，请稍后重试或换个网络”，不自动重试 408（reports/ds/X1.md N4）。
- [主会话→包 C] 12-07 · lib/vocab/quiz.ts 干扰项去重口径错位（按 senses[0] 过滤却推入主义项，可能出现与正确答案相同的选项），见 reports/ds/N2.md 第 4 节第 1 条；修后把对应 skip 的测试打开。
- [主会话→包 D] 12-07 · lib/writing.ts 的 countWords：小数/千分位/货币（3.5、5,000、£3.5）与带音符字母（naïve）被拆成多词，见 reports/ds/N2.md 第 4 节第 2–3 条；口径需与服务端 bankserver/grader 的字数统计一致（先读服务端实现），修后打开对应 skip 测试。
- [主会话→包 A（共享组件）] 12-07 · 可访问性体检 reports/ds/B6.md：Modal.vue 打开后焦点不在弹窗内、aria-modal 却不锁焦点——加焦点陷阱（打开聚焦首个可操作元素、Tab 循环、关闭后还原焦点）；搜索框读屏名称错误（kbd 提示在 label 里）；--c-text-3 对比度不足（4.29:1）。其余各页项按报告由对应包处理。
- [主会话→包 C] 12-07 · 主进程新字段：已装题包 `installedBytes`、`counts`（reports/ds/M6.md）——题包页离线也显示大小与内容量。
- [主会话→包 B] 12-07 · 主进程新接口 `window.trainer.update`（check/state/setEnabled/openDownload，reports/ds/M7.md）——在今天页顶部或侧栏底部显示“有新版本 x.y.z · 查看”提示条（可关闭，不打扰）；设置里加“自动检查更新”开关由包 C 做。
- [主会话→包 A/B/C/D] 12-07 · 全局样式冲突检查已交付：`cd frontend && npm run check:css`（frontend/tools/css-collisions.mjs）。当前 29 条，逐条处理建议在 ./reports/css-collision.md 第 3 节。请各包把自己文件里的冲突清零（给懒加载页面的私有类加前缀改名，不靠加父级），交付时跑一次并在报告写出剩余条数。优先：coach.css 与 exam.css 的 `.chip`（会覆盖做题页拖放选项卡片，B 与 D 协调：coach 侧改名）、VocabHome 的 `.today`（C）、AiChat 消息样式（B/D）、设置页 `.f`（C）。口语文件里的 4 条由口语改版任务处理。
- [包 D] 12-07 20:58 SGT · 给包 C（`views/VocabWords.vue`）：解析页新增入口「本篇不会的词 N 个 · 去单词本复习」跳到 `/vocab/words?tab=star&words=dust,salt spray,…`（逗号分隔、小写）。请在生词本标签支持 `words` 筛选：`const only = computed(() => String(route.query.words || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));`，`tab === "star"` 那一行在 `only.value.length` 时加 `.filter(([, st]) => only.value.includes(st.word.toLowerCase()))`，顶部显示“只看本篇不会的词 · 显示全部”。没改之前链接会落到完整生词本（这些词都在里面），不报错。
- [包 D] 12-07 20:58 SGT · 给包 B（`components/coach/TaskRow.vue` / `lib/coach/nav.ts`）：计划页的任务行现在调用 `openTask(router, task)`，带的是 `from=today`。包 D 的做题/解析页已按真实上一页判断来源（`exam/back.ts`，从计划页点进来会回计划），但建议 nav.ts 的 `back` 参数类型加上 `"plan"`，CoachPlan 里传 `back="plan"`，地址参数与实际一致。
- [包 D] 12-07 20:58 SGT · 统一退出样式：练习页的“退出/返回”统一用全局类 `.exit-btn`（`styles/exam.css`，顶栏最左、带文字和描边）和 `exam/back.ts` 的 `backTarget(route, fallback)`（按来源返回：今天/计划/报告/题库/写作）。`views/VocabStudy.vue`（包 C）和 `SpeakingPractice.vue`（口语任务）也是练习页，建议同样改用，位置放顶栏最左。
- [包 D] 12-07 20:58 SGT · 给主会话（bankserver，非前端）：前端 `countWords` 已按 N2 修正（数字、小数、千分位、货币各算 1 词，带音符字母不拆）。服务端 `bankserver/grader/word-count.mjs` 的 `countWords` 只数字母（`\p{L}+…`），**纯数字不算词**，图表作文里“rose from 3.5 million to 5,000”服务端比前端少 2 个词，可能出现前端显示 150、改卷说“未达到 150 词”。建议服务端改成与前端同一正则：`/[£$€¥]?[\p{L}\p{M}\p{N}]+(?:(?:[’'-]|(?<=\p{N}).,（`?=\p{N}`）)[\p{L}\p{M}\p{N}]+)*/gu`（雅思官方口径里数字算词）。
- [包 D] 12-07 20:58 SGT · 知会：`lib/types.ts` 的 `Annotation.type` 加了 `"unknown"`（划词「不会」），只加了一个联合成员。
- [O2→包 C] 12-07 21:25 SGT · 题包目录改名/归类后需要前端联动（catalog 已改，见 reports/ds/O2.md）：
  1) `components/Onboarding.vue` 的 `ORDER = ["阅读","听力","写作","口语","词表"]` 少了新的「模考」分类——入门模考已改名「四科模考 · 第 1 套（免费）」并归到 `category: "模考"`，`indexOf=-1` 会让它排在引导页最后；本地 `catIcon` 也只认 听力/写作/口语/词表，模考会回落成书图标。建议直接复用 `lib/library.ts` 的 `PACK_CATS / catRank / catIcon / packCat`（下载中心已这样用），两处分类顺序就一致。
  2) `Onboarding.vue:135` 文案「入门模考」→「四科模考」；默认勾选按 `/starter|入门/i` 匹配 id，id 未变（starter-mock-1），行为不受影响。
  3) 下载中心 `views/DownloadsView.vue:203` 的 `{{ r.pack.unitCount }} 篇`：词书 `unitCount` 仍是 0（不显示），口语/写作显示成「篇」也不准。建议按 `packCat` 选量词：单词书用 `counts.vocabularyWords` +「词」、听力词表「段」、口语「个话题」/「张题卡」、写作「题」、阅读/听力/模考「篇」。catalog 里没有直接填词数，否则按现在的模板会显示「1,680 篇」。
  4) `views/SpeakingView.vue:100` 的「Part 2&3 题卡」→「Part 2 与 Part 3 题卡」（catalog 名称已改；页面其它位置已是「Part 2 & 3」）。
- [包 B] 12-07 · 给包 D（做题/解析/写作页的返回）：教练任务和报告里的链接现在会带 `from=today | plan | stats`（原来的 `from=diagnosis` 不再产生，旧链接请按 `stats` 处理，返回到 `/stats?tab=ability`）。口语话题任务改为打开 `/speaking/t/:id?from=…`。
- [包 B] 12-07 · 给主会话（主进程 / coach 后端，前端已按“有就用、没有就降级”写好）：① `coach.refillMaterials()`——装完题包后把计划里“还没有题目”的任务补上具体篇目（现在前端退回 `refreshToday`，旧任务补不上）；② `coach.setTaskStatus({taskId,status})`——口语等无法自动判定的任务手动打勾（没有时不显示勾选按钮）；③ 第一天（没有昨天记录）的督学消息不要写“昨天缺少已判分题目，暂时无法比较”，改成开场介绍；④ 连续打卡天数口径统一（今天页用 `today.streak`，报告页无计划时按练习日历算，建议后端给一个统一字段）；⑤ `window.trainer.update.download/cancel/install/onProgress`（brief ds-inapp-update.md）——前端更新窗口已按此接口写好，接口到位后去掉模拟即可（localStorage `trainer.update.mock` 只在验收时用）。
