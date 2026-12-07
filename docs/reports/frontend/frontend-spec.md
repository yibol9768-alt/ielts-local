# 前端重写功能规格（原版功能全量清单）— 2026-12-06

对象：原版前端 `mac/asar/dist/assets`（v0.9.23-rc.2，Vue 3 构建产物，只读）+ 本地版 `localapp/app`（只读）。
方法：① 静态阅读压缩代码（关键常量、模板、事件处理逐一 grep 核对）；② 用本地版断网实跑原版前端（1440×900，headless，模拟 macOS 外观），逐页点按、截图、导出页面文字。
证据标注：**[实测]** 本次运行看到；**[代码]** 只在代码里看到（本地数据/接口没触发）；**[推断]** 由代码用法推出。
截图：`./spec/screens/`（81 张，下文用文件名引用，省略 `.png`）。页面文字导出：`spec/run/txt/*.txt`。复现脚本：`spec/scripts/`（`start.sh <tag>` 启动、`c.sh`/`d.sh` 驱动、`stop.sh` 按 PID 关闭；快照副本 `spec/app-snapshot` 只把 preload 的 platform 改成可模拟 darwin、并换了 Linux 版 sqlite .node）。
接口细节不重复，引用 `reports/renderer.md §1.3`（下文写作 R-A…R-G 表示该节 A–G 小表）；真实数据结构见 `reports/samples.md`。

---

## 0. 结论先说

1. 原版前端 = 1 个目录页（7 个左栏）+ 9 个路由页：阅读做题、听力做题、写作做题、解析（阅读/听力/组卷共用）、写作解析、机经词听写（听音填词）、词表听写、精听、精读（后两个只有 mock 数据、没有入口）。
2. 题型只有 5 种 `group.type`：`fill-in-the-blank`、`single-choice`、`multiple-choice`、`matching`、`map`（另有别名 `contain` 走同一组件）。判断题（TFNG/YNNG）是 `single-choice` + `questionSubtype=judgment_true_false_not_given`，选项放在 question 上（A/B/C = TRUE/FALSE/NOT GIVEN）。段落标题题是 `matching` + `questionSubtype=reading_heading` + `headingParagraphIndex`，拖放区投影到原文段落前。
3. 做题页手感的核心规则：计时（阅读默认 20 分钟/组卷 60，写作 T1 20/T2 40，1–60 可调，到时弹窗可继续超时）、暂停锁屏、右键选区出 Note/Highlight、Review 标记（书签）、题号条（已答绿条/当前框/多选合并号段）、分栏可拖（双击复位）、字号三档、听力手动/自动两种播放（自动模式不可拖动/暂停只能用顶部暂停键）。
4. 解析页功能最多：答案定位到原文句（`sentenceIndex`）、逐句/逐段翻译、做题高亮/笔记回显、复盘笔记（自动保存）、问题标签、查词与生词标注、历次作答切换、听力原文逐词高亮跟读（空格播放、↑↓切句、点哪播哪、单句/连播、复读次数、盲听）。
5. **口语：原版没有任何口语页面、接口或题目数据**（只有科普专辑里一个空的“口语科普/口语题库”分组，0 个视频）。见 §15。
6. 本地版要去掉的：登录/账号/会员权益/上传证明/更新/维护/在线状态/资源包/预加载提示/考号占位/科普与亮点占位/外链详情/BETA/品牌字样。见 §14。

---

## 1. 全局框架

| 项 | 规格 | 证据 |
|---|---|---|
| 窗口 | 首次 980×620、最小 980×620（建议新版按工作区 90%）；macOS `hiddenInset` 标题栏，左侧留 80px 给红绿灯 | ui-audit M1/M3 |
| 标题栏 `.wc-bar`（36px） | 左：后退、前进、重新加载三个图标按钮；中：页面标题。标题文字按路由：目录=应用名；做题页=“做题模式”；解析页=“解析模式”；拼写=“拼写模式”；听写=“听写模式” **[代码]** `JR={…}` | 全部截图 |
| 标题栏颜色 | 目录 = 主题色顶栏（见下）；做题 = `#0D4A6A` 深蓝；解析 = 酒红；颜色同步给主进程 `setOverlayColor` | 20、33 |
| 主题色（目录用） | 6 档：原始灰 stone `#f6f6f7`、暖沙 warm（默认）`#fbf6ed`、青草 sage、雾蓝 mist、暮紫 dusk、樱粉 rose；存 `localStorage xxgg.catalog.themePalette` | 16b |
| 菜单命令 | 主进程菜单发 `nav-back` / `nav-forward` → 前端路由后退/前进 | [代码] index @150019 |
| 字号 | 做题页与解析页共用 `xxgg.exam.textScale` = regular / large / xl（菜单显示 Regular / Large / Extra Large），写到 `body[data-text-scale]` | 27、30 |
| 未交卷进度 | 每卷 localStorage 存 `{answers, bookmarks, notes, highlights, currentPart, owner, lastSaved}`，重进同卷自动恢复；带账号 owner 校验（本地版可简化为单用户） | [代码] useExamTimerLifecycle |
| 数据刷新 | 窗口获得焦点/页面可见时：静默刷新目录、续期 token、维护检查（本地版只保留目录静默刷新） | renderer §3.3 |

### 1.1 路由表

| 路由 name / path | 入口 | query 参数 | 布局分区 |
|---|---|---|---|
| Catalog `/` | 启动默认 | `albumId`、`rail`（library/highlights/writing/spelling/lessons/stats）、`channel`、`vocabularyMode=dictation`、`spellingReturn`、`code/state`（微信回调，去掉） | 左栏 rail（56px）+ 侧栏（专辑/榜单/搜索）+ 主区（Part 页签 + 列表） |
| ReadingExam `/reading-exam` | 目录行菜单“去做题/再做一次”；组卷“开始做题” | `unitId`、`setId`、`setName`、`albumId`、`module=2`、`channel=2`；组卷：`sessionType=mixed`、`compositionId`；本地包：`examSource`/`localContent`（去掉） | 顶部 ExamHeader → Part 说明条 → 左原文 / 可拖分隔 / 右题目 → 底部题号条 + 底栏 |
| ListeningExam `/listening-exam` | 同上 | 同上，`module=1`、`channel=1` 或 `listening` | 无原文，单栏题目（地图题图左表右）；底栏多“播放器”“预加载”按钮 |
| WritingExam `/writing-exam` | 写作栏点题卡 | `unitId`、`setId`、`setName`、`albumId`、`channel=writing`、`attemptMode=fresh` | 左题目材料（文字+图，可调图大小）/ 右作文输入框 + Word count |
| ExamReview `/exam-review` | 交卷后跳转；目录“查看上次结果”；统计历史点记录 | `resultId`、`unitId`、`setId`、`setName`、`albumId`、`module`、`channel`；组卷：`compositionId`、`sessionType=mixed` | Header（标题、字号、耗时、对错条、历史下拉）→ Part 条 → 左原文/听力原文 + 浮动工具条（播放器/答案句/翻译/设置）→ 右上题目 / 可拖横分隔 / 右下解析+笔记面板 → 题号条 → 底栏（显示设置、返回目录页） |
| WritingReview `/writing-review` | 写作交卷后；写作卡“上次结果” | `attemptId`、`unitId`、`setId`、`setName`、`channel=writing` | 左题目材料 / 右提交的作文（只读）+ 耗时 +“暂不评分” |
| SpellingRecall `/spelling-recall` | 机经专辑行菜单“去考核/再次考核/查看上次结果”；词表栏拼写目录 | `unitId`、`partId`、`sourceUnitId`、`sourcePartId`、`returnKey`、`setName`、`setNameZh`、`albumId`、`rail=spelling`、`mode=review`+`attemptId`（看结果） | 顶部标题；中间逐句列表（句子挖空 + 中文翻译）；底部固定控制条 |
| VocabularyDictation `/vocabulary-dictation` | 词表 → 听写分组“开始/继续/再练/考错词” | `groupKey`、`intent`（new/continue）、`requestId`、`mode=wrong` | 顶部标题（组名、第 N 轮）；中间逐词输入列表；底部控制条 |
| IntensiveListening / IntensiveReading `/intensive-listening`、`/intensive-reading` | **无入口**，只有 mock 数据 | — | 精听/精读：连播/单句、倍速、盲听、笔记、Exit（截图 95） |
| `/test-entry`、`/report` | 重定向到目录 | — | — |

---

## 2. 目录页（Catalog）

截图：01 首页、07 听阅、08 阅读专辑、09 显示题型、10 筛选、11 行菜单、19b 做过的行、13 搜索、14 高频榜、15/15b/19 组卷、16/16b 设置、17/18 机经专辑、02 亮点、05 科普、03 写作、04/80–86 词表、06/93/94 统计。

### 2.1 左栏 rail（自上而下）
亮点 → 听阅（默认）→ 写作 → 词表 → 科普（角标“即将”）→ 统计；底部：设置。维护模式时 rail 按钮禁用（本地版去掉维护）。

### 2.2 听阅栏（library）
- **侧栏**
  - “搜索题目”按钮（顶部）→ 搜索面板：输入框、频道切换“全部/阅读/听力”、结果卡片（带完成状态）、“返回题目列表”；索引来自 `part-keyword-search/manifest` + package（localStorage 缓存）。**本地当前“搜索暂不可用”**（package 404，截图 13）。
  - “一周动态”：两张榜单卡「懂的都懂」7 天热榜（阅读 / 听力，“一周最热上报”）。点开后主区显示 Part 1/2/3(/4) 最热页签，每行带“机考超 200/150/100/50 人上报”或“N 人上报”标签，部分带“Z家未收录”角标（截图 14）。行数超过 `publicRowLimit` 时“更多行”受权益 `high_frequency_more_rows` 控制（本地版直接全显）。
  - “题目集合”：专辑卡片（首字母头像、标题、`完成数 / 总数 篇`），选中高亮；专辑来自 `albums`。
  - 底部常驻按钮“组卷做题”（见 2.6）。
- **主区**
  - Part 页签：`Part 1 90`、`Part 2 66`…（`sectionTabs`，数字=篇数）；点页签滚动到对应分组（或切换）。
  - 右上：“显示题型”（切换每行显示题型标签：单选/判断正误/多选/匹配/段落信息匹配/人名匹配/流程图/示意图/地图/填空，另有“题型高亮/清除”）、“筛选”弹层：排序（英文标题 A–Z、从难到简单、从简单到难、按完成时间近→远/远→近）、筛选（全部/只看做过的/只看没做过的）、右侧显示（正确率/完成时间/笔记记录；机经专辑为“上报次数”）、计数 `81 / 81 篇`、“重置”（截图 10）。
  - 列表行：左侧完成状态圆点/对勾；英文标题（粗）+ 中文标题（小字）；右侧“我的/平均”两条正确率进度条与百分比（未做为“—”）；最右展开箭头。
  - 行点击 → 行内菜单（截图 11/19b）：普通行“去做题”（做过则“再做一次”，检查资源时“检查资源中”）+ 有 `resultId` 时“查看上次结果”。键盘：↓ 打开菜单、Esc 关闭。
  - 笔记记录模式：行右侧显示“无笔记 / N 条笔记 / 共 N 题，M 题有笔记，笔记在第 x、y 题”（`question-notes/catalog-summary`）。
  - **机经专辑**（`entryMode=memory_link`，如“D家听力只有机经”“阅读只有背景”）：行带“机经”标签和“上报次数 <50/>150/>200”，行菜单“查看详情”（浏览器打开飞书外链）；若该 Part 有拼写伴随单元，再加“去考核/再次考核”“查看上次结果”→ SpellingRecall（截图 17/18）。
- 进卷流程：点“去做题”→（原版先查 `runtime-mode`，本地版去掉）→ 路由到做题页。

### 2.3 写作栏
侧栏“写作专辑”：A1 小作文高频难题 `0/124 题`、A2 大作文高频难题 `0/252 题`。主区：题型 chip（数据图 88、流程图 15、地图 19、示意图 2）→ 题卡网格（题图缩略图 + 中文主题名，状态“已写过/未写”；空状态“这个专辑暂时没有写作题目”）。点卡片直接进 WritingExam；做过的卡有“再写一次/上次结果”（截图 03、70）。

### 2.4 词表栏（rail=spelling）
- 顶部两张模式卡：“听力填空词表 BETA”（子开关“查看 / 听写”）、“标注生词表 BETA”（截图 80）。
- **查看**：分类页签 常规 1518 / 字符串 47 / 拼写 69 / 数值 79 / 时间 99（另有“待分类”）；字母段 A–G / H–N / O–T / U–Z + 单字母锚点；右上“只看收藏”、“筛选”（考核状态：全部/答错/未考核/已答对/其他/隐藏；“共 N 个词”；重置，截图 82）；排序“按考频由高到低”。表格列：更多操作(…)、Part 来源、朗读按钮、考察篇数、单词、释义、考核状态（未考核/已答对/错 N 次+“查看历次错拼”）、收藏星标。“…”菜单：本词详情（出现在哪些 Part、N 篇听力考过、你写的、来源列表）、隐藏本词/恢复显示（截图 85、86）。数据：`listening/vocabulary`、`entries/{id}`、`…/hidden|favorite`、`…/wrong-history`。
- **听写**：总进度“已听写 0/1518 词，完成 0/25 组”，按字母分组卡（`A 60 词 开始`；进行中“继续”；完成后“再练”；有错词时“考错词 N 个错词/继续上次的考错词”）→ VocabularyDictation（截图 83）。
- **标注生词表**：按字母段列出在解析页“在文章标注”过的词，释义可展开，“移出词表/加回词表”，“刷新”；空状态文案见截图 84。
- 拼写目录（`spelling-recall/catalog`）：卡片标签“做题/机经/考词”，“近七日 N 人上报”，“答对 N 题/未完整做过”，按钮“进入/继续” → SpellingRecall。**[代码]**

### 2.5 统计栏
- 页签“正确率 共做 N 题”：阅读/听力两块，“我的正确率”大数字、本次与上次对比文案（“本次 2026-12-06 23%，还没有上次记录，数据不足”）、PART 统计、题型统计（截图 93）。
- 页签“听阅历史 已练习 N 天”：左日历（按月倒序，有记录的日期高亮）、右当日记录卡（频道标签 听力/阅读 + 单篇/组卷、标题、我的/平均正确率、完成时间，点 → 解析页）；右上“笔记统计”开关、“常规篇目 / 拼写篇目”切换；底部分页 `1/1`（截图 94）。数据：`me/practice-history/calendar|calendar-window|records`、`me/practice-stats`。
- 注：写作记录不在统计里。

### 2.6 组卷（侧栏底部“组卷做题”）
- 面板两种模式（截图 15、15b、19）：
  - **随机组卷**：题型 阅读（P1·P2·P3）/ 听力（P1·P2·P3·P4）；过滤“只拼未做的题”；“优先选择高频题目”开关（说明文案）；难度 简单/中等/难/随机（高频模式下不叠加难度）；“开始组卷”→ 结果：本套配置摘要（听力·随机·仅未做·优先高频、“调整”）、题目清单（P1–P4 各一篇，标题+中文+平均正确率）、“重新组合”“开始做题”。
  - **自主组卷**：已选篇目 `0 / 3 篇`，每槽“在右侧选择一篇 P1”，主区列表进入挑选模式（`toggle-pick`），“开始做题”。
- 随机组卷模式下主区提示“随机组卷模式下，不显示题目列表。”
- 接口：`mixed-practice/compose`、`manual-compositions`、`compositions/{id}/exam|attempts|review`（R-D）。
- 去掉：“已开启组卷权限 / 可直接开始做题…”权限卡、无权限时“组卷做题权限未开启”。

### 2.7 设置（rail 底部齿轮，弹层）
主题色（6 档）、已登录 email + 退出、检查更新、用户条款及免责（代码里还有 计划/联系/通知/反馈 项）。本地版只留主题色 + 新增“AI 接口设置 / 关于本地版 / 深色模式”（截图 16、16b）。

### 2.8 亮点 / 科普
亮点：只有“暂无亮点内容”空页（02）。科普：“「科普」即将上线”占位（05）；数据里有专辑“机经科普”（2 个视频，均不可播）与“口语科普”（0 个视频）。本地版两项都去掉。

---

## 3. 做题页公共框架（阅读/听力/写作共用）

截图：20、21、23–32、50–55、62–68、71–73、64。

### 3.1 顶部 ExamHeader
- 左：`考号: [你的考号]`（写死占位，去掉）；第二行计时状态文字 + 链接按钮：
  - 未开始：“选择计时模式...”
  - 阅读/写作计时：`N minutes remaining`；剩余 30/15/5/1 分钟时文字闪烁（tone=flash）；超时后 `N minutes over time`（红色 danger）；旁边“暂停”。
  - 不计时：“手动模式（不自动计时）”；旁边“计时器”可重新打开设置（仅未作答前，`canReopenSetup`）。
  - 听力：“手动播放（手动提交）”或“自动播放（自动提交）”+“计时器”。
- 右：字号按钮（Aa，菜单 Regular/Large/Extra Large）、Notes 按钮（铅笔，打开笔记侧栏）。

### 3.2 计时设置弹窗 ExamTimerSetupDialog（进卷即弹，截图 20、50、62、71）
- 标题“设定时间”，副标题“{阅读|听力} · {单篇练习|组卷练习} · 进入考试前，先选择本次的计时方式。”（写作页错写成“阅读”，新版改成“写作”）。
- 阅读/写作：两张卡“不计时（不限时间）”/“计时（计时，到时弹出提交提示）”，默认计时；分钟步进器 −/+（每次 1 分钟，范围 1–60）。默认：阅读单篇 20、阅读组卷 60、写作 Task 1 20、Task 2 40。
- 听力：两张卡“手动播放（随时暂停，不限时间）”/“自动播放（播放结束弹出提交提示）”，默认手动；自动模式不可用时不显示或显示原因（“本套题的开场引导音频尚未就绪…”“不是完整的四个 Part…”等 10 条文案）。
- 按钮：“返回目录页”“开始考试 ▸”，右上 ×；Esc 关闭。
- 交卷时附 `timer: {mode: untimed|timed|manual|auto_audio, startedAt(ISO), durationMinutes?}`。

### 3.3 计时规则 **[代码]**
- 每秒刷新；暂停期间不计时（恢复时把起点后移暂停时长，记暂停次数与总时长）。
- 到时：阅读弹窗“本次计时已经结束。你可以现在提交当前答案，或继续超时答题。”→“提交”/“继续超时答题”（继续后进入超时计数）；写作到时直接进入超时计数（不弹窗）。
- 暂停：点“暂停”→ 全页蒙层“已暂停 / 计时已暂停，页面暂时锁定 / 点击此处继续”，状态文字“暂停中...”（截图 31）。听力自动模式暂停蒙层文案为“录音已暂停，页面暂时锁定”。

### 3.4 选区菜单：高亮与笔记（截图 22–26）
- 在原文或题目区选中文字后**右键**（考试模式）弹出浮动按钮“Note / Highlight”。
- Highlight：选区加黄色高亮（`.text-highlight`）；点已有高亮 → 弹“Clear highlight”（考试模式下按点击位置清除该段）。
- Note：选区加蓝色笔记高亮（`.note-highlight`）并打开右侧 NOTE 抽屉：每条“Part N + 选中原文”，输入框占位“Record ideas”，“DELETE”删除；右上 × 关闭。点正文里的笔记高亮 → 打开抽屉定位该条。
- 头部 Notes 按钮 → 同一抽屉列出全部笔记。
- 不能在题号、题组标题、说明文字上建高亮；考试中高亮与笔记存草稿，交卷时随 `annotationSnapshot.annotations[] {type:"highlight"|"note", id, partId, noteContent, rangeInfo{start,end,text,area:"text"|"question",rootScope}}` 提交。

### 3.5 题号条与翻页（底部 `.exam-footer`）
- 左：“Part N” + 题号按钮。已答的题号上方显示绿色短条；当前题有蓝框；多选题按组合并显示 `17-18`；组卷时其他 Part 折叠成“Part 2 11-20”，点击切换 Part（截图 29、63、66）。
- 点题号 → 切到该题（必要时切 Part）并滚动到题目、自动聚焦填空框。
- 右侧浮动上一题/下一题大箭头（55×55，深色）；跨 Part 连续。（新版应放进底栏，避免遮挡，见 ui-audit B1。）
- 底栏左：题库名（原“懂的都懂（DDDD）题库”，换成自己的）+“页面状态正常”（去掉）；右：听力多“预加载成功”（去掉）“播放器”；共有“Finish section”“Exit”。

### 3.6 Review 标记（书签）
- 每题右侧书签图标（段落标题题在原文拖放行右侧），title“标记本题/取消标记”；标记后题号显示标记样式、题干边框变红（`#F92F60`）。
- 存为 `bookmarks[partId][qNumber]=true`，交卷时每题 `bookmarked` 字段；多选题按号段 `17-18` 存。

### 3.7 分栏
- 阅读：左原文 / 右题目，中间竖分隔 `.unified-resizer-v` 可拖（左最小 280px，右最小 400px），**双击复位 50/50**；窗口太窄时禁用拖动（截图 30）。
- 解析页右侧另有横分隔（题目 / 解析面板），可拖，有最小高度。
- 拖放题拖到顶部/底部边缘时右栏自动滚动。

### 3.8 交卷与退出
- “Finish section”→ 确认框“提交本节？/ 提交后将进入结果页，确认提交当前答案吗？”（写作：“提交后将进入复盘页面，确认提交当前作文吗？”）→“取消/提交”（截图 32、55、73）。
- “Exit”→“退出考试？/ 退出将会丢失所有未提交的答案和进度。确定要退出吗？”→“退出/取消”（写作文案“退出写作？”）（截图 64）。
- 提交成功 → `router.replace` 到解析页；失败时保留答案并显示“重新提交/返回查看”、本机副本“复制本机改动”等保护流程（本地版简化为：失败提示 + 重试，不丢答案）。
- 进卷数据缺失：“当前套题暂时无法打开 / 题目数据尚未准备完成，请返回目录后稍后再试。/ 返回目录”。

### 3.9 键盘
- 做题页没有自定义快捷键（Tab 在填空框间移动是浏览器默认）。Esc 关闭弹窗/菜单。

---

## 4. 阅读做题页（ReadingExam）
截图 20–32、67、68。
- Part 说明条：`Part 1` + “You should spend about 20 minutes on Questions 1-13, which are based on Reading Passage 1 below.”（`partDescription`/`subtitle`）。
- 左原文：标题（`title`）、副标题、段落文本（数据：`article` 飞书 HTML 与 `articleJson.segments[].sentences[]{sentence_index,text}`，后者用于句子定位和翻译对齐）；段落标题题时，在对应段落上方插入虚线拖放行（带题号、可拖入标题、右侧书签）。
- 右题目：按 group 顺序渲染（§7）。
- 组卷阅读：P1–P3 三篇，底部 Part 切换，默认 60 分钟。

## 5. 听力做题页（ListeningExam）
截图 50–55、62–66。
- 无原文；题目单栏；地图题图左、选项表右（截图 65）。
- **音频准备**：原版把本卷所有音频整段下载成 Blob，期间显示“音频加载中 x/y”蒙层、锁交卷与切 Part，完成后底栏“预加载成功”；失败显示“重试”。本地版改为直接流式播放（`/media` 支持 Range），去掉预加载 UI。
- **播放器弹层**（底栏“播放器”，截图 52）：模式文字（“手动播放（可随时手动控制）”或“自动播放（暂停请按 [你的考号] 下方‘暂停’键）”）、Play/Pause、当前时间 / 总时长、进度条、倍速下拉 0.7x–1.3x；组卷时显示播放列表（各 Part 行：Part 名、题号段、状态 未加载/播放中/当前浏览）。
- **手动模式**：可播放/暂停、拖动进度、改倍速、点播放列表行切换音频；不限时；手动提交。
- **自动模式**：开始考试后按播放计划自动顺序播放：[组卷时：开场引导音频 unit_intro] → 各 Part 主音频（**若该 Part `partEndCheckAudioEnabled` 则主音频后接“Part 结束检查音”part_end_check**，进度条把两段算成一段）→ [组卷时：结束引导音频 unit_outro]；播到某 Part 自动切到该 Part 的题目；**不能拖动、不能点列表、不能用播放键暂停**（只能用头部“暂停”键，暂停即锁屏）；可改倍速；某段失败时提示“{当前录音}播放失败，自动播放已停止。”并给“重新开始播放”；全部播完弹窗“本次录音已全部播完 / 录音已按顺序播放完毕。你可以现在提交本次作答，或继续检查后再提交。”→“立即提交 / 继续答题”。
- 引导音频来源 `listening/guidance-audios` 的 `clips[] {slotType: unit_intro|unit_outro|part_end_check, slotKey: part_N_end_check, partNumber, audioUrl}`；开场/结束引导只在组卷听力且开启 `guidanceBoundaryAudioEnabled` 时用。
- 自动模式可用条件：组卷必须正好 4 个 Part、编号 1–4 完整、每个 Part 主音频就绪、引导音频就绪；单篇需至少一个可播 Part（截图 62 本地因媒体未就绪只显示手动）。

## 6. 写作做题页（WritingExam）
截图 70–73。
- 左：Part 说明（“You should spend about 20 minutes on this task. Write at least 150 words.”）、题干、题图（`assets[]` 按 `displayOrder`，`url|publicUrl|resourceUrl|ossUrl`）；“调整大小”按钮进入图片缩放（缩小/放大/还原/完成，上限“已达可用宽度”，偏好存 `xxgg.examImageResize`）。无文字材料时“当前 Part 暂无文字材料。”
- 右：作文 textarea（占位“Type your response here...”，关闭拼写检查/自动更正/Grammarly），底部 `Word count: N`。
- 写作计时：T1 默认 20、T2 默认 40（按 partNumber 判断），到时进入超时不弹窗。
- 交卷 `units/writing/attempts/submit {unitId, part, answerText, timer}`（R-E）→ WritingReview。
- 草稿存 localStorage（服务端 draft 接口未用）。

---

## 7. 题型渲染规格

通用：每个 group 先渲染 `qRange`（如“Questions 1–8”）+ `typeDescription`（HTML）；有 `title1/title2` 时作为小标题（如“List of Headings”）；`image` 非空时在题组前显示图（可缩放）。作答状态 `answers` 以**题号 qNumber 为键**。交卷：`parts[].groups[].questions[] {id, qNumber, userAnswer, bookmarked}`（R §2.4）。

| group.type（subtype） | 关键数据字段 | 显示方式 | 作答数据 | 交卷 |
|---|---|---|---|---|
| `fill-in-the-blank`（含 `flowchart_fill`、`diagram_fill`；笔记/表格/句子/摘要填空都走这里） | `contentHtml` 中 `<input placeholder="N">` 标空位；`questions[]` 每空一题（有 id）；diagram 有 `image` | 把 HTML 原样渲染，空位换成内嵌输入框，框内灰色显示题号；聚焦当前题时题号框高亮 | `answers[N] = "文本"`（原样，判分时忽略大小写/首尾标点） | 有 `questions` 时按 questions；否则按 placeholder 顺序，id 取 `questionIds[i]` |
| `single-choice`（`regular_single_choice`、`judgment_true_false_not_given`） | `questions[].question`、`questions[].options[] {optionNum, option}`（TFNG：A/B/C=TRUE/FALSE/NOT GIVEN）；`optionLayoutHorizontal` | 每题：题号框 + 题干 + 单选列表（radio）；整行可点 | `answers[N] = optionNum`（如 "A"） | 同 |
| `multiple-choice`（Choose TWO/THREE） | 同组多题共用题干与选项（`questions[0].question/options`） | 题号显示为号段“17-18”；复选框列表；**最多选 题数 个**，选满后其余禁用；解析模式下号段拆成单个题号 | 按选择顺序依次填入各题：`answers[17]="B", answers[18]="D"`；取消则重排 | 每题一条；书签键用号段 |
| `matching`（普通，如 Q9–13 国家匹配） | `contentHtml` 中 `<input placeholder="N">` → 拖放区；`options[]` 选项列表；`nb`=1 允许重复使用选项 | 题干内嵌虚线拖放框（显示题号）；下方选项卡片（字母粗体+文字）可拖；已用选项置灰不可拖（nb=0 时）；拖入后框内显示“字母 文本”；框内答案可拖到另一框（交换）或拖回选项区（清空）；`optionLayoutHorizontal=true` 时选项横排 | `answers[N] = optionNum` | contentHtml 型按 placeholder，取首个词 |
| `matching` + `reading_heading` | `questions[].headingParagraphIndex`（段落序号）、`question`="Paragraph A"；`title2`="List of Headings" | **heading projection**：右侧只显示标题列表；拖放区投影到左侧原文对应段落上方（`heading-dropzone-row`，带题号、书签）；拖入后显示“viii A chance discovery”；可拖回清除 | `answers[N] = 罗马数字 optionNum` | 同 |
| `matching` + `reading_person_match` | 同普通 matching，常 nb=1 | 同普通 matching | 同 | 同 |
| `map`（及别名 `contain`） | `questions[]`（行）、`questions[].options[]`（列字母 A–J）；听力地图题有 `image`；阅读“段落信息匹配”无图 | 表格：表头为字母列，每行“题号 + 题干”，每格一个单选圆点；有图时图在左、表在右（截图 65）；列多时表格可横向滚动 | `answers[N] = 列字母` | 同 |

真实例子（截短，来自 `data/responses`）：

```jsonc
// fill-in-the-blank  unit 2016474115835789313（Renting an Apartment）
{"type":"fill-in-the-blank","qRange":"Questions 1-10","typeDescription":"Complete the notes below.<br>Write <strong>ONE WORD AND/OR A NUMBER</strong> for each answ…",
 "contentHtml":"<table …><tr><td>Address: <input placeholder=\"1\"> Road, West Bromwich</td></tr>…",
 "questions":[{"id":"2016472009259188225","qNumber":"1","type":"fill-in-the-blank","sentenceIndex":"18","analyses":[{"labelsOne":"解析","content":"男生直接报出了…"}]},"…共10题"]}
// single-choice + TFNG  unit 2017137445822894081（Rubber）
{"type":"single-choice","questionSubtype":"judgment_true_false_not_given","qRange":"Questions 1–6 ",
 "questions":[{"qNumber":"1","question":"Rubber plants grow only in certain regions of the world.","options":[{"optionNum":"A","option":"TRUE"},{"optionNum":"B","option":"FALSE"},{"optionNum":"C","option":"NOT GIVEN"}],"sentenceIndex":"0"},"…共6题"]}
// multiple-choice  unit 2017124496802680834（Karrara）
{"type":"multiple-choice","qRange":"Questions 17-18","typeDescription":"Choose <strong>TWO</strong> letters, <strong>A-E</strong> .",
 "questions":[{"qNumber":"17","question":"Which TWO memberships have a special introductory price?","options":"5项"},{"qNumber":"18","…":"…"}]}
// matching + reading_heading  unit 2016734588640526338（The History of Tea V2）
{"type":"matching","questionSubtype":"reading_heading","title2":"List of Headings","nb":0,
 "options":[{"optionNum":"i","option":"Not enough tea to meet demand"},{"optionNum":"ii","option":"Religious objections"},"…共10项"],
 "questions":[{"qNumber":"1","question":"Paragraph A","headingParagraphIndex":1,"sentenceIndex":"5-7"},"…共8题"]}
// matching + reading_person_match（nb=1 选项可重复）  unit 2017137445936140289
{"type":"matching","questionSubtype":"reading_person_match","nb":1,"reuse":"1",
 "contentHtml":"<div><strong>20</strong> The brain of a good multi-tasker works differently… <input placeholder=\"20\"></div>…",
 "options":[{"optionNum":"A","option":"Edward M Hallowell"},"…共5项"]}
// map（阅读：段落信息匹配，无图） unit 2017135407969964033
{"type":"map","qRange":"Questions 1–8 ","typeDescription":"The reading passage has ten paragraphs labelled <strong>A-J</strong>.<br>Which paragraph contains…",
 "questions":[{"qNumber":"1","question":"Instruction on how to recognise authentic Maori hooks…","options":"10项(A–J)"},"…共8题"]}
// map（听力：地图标注，有图） unit 2017124496802680834
{"type":"map","qRange":"Questions 11-16","image":"https://static.9fnnn.com/practice/group/2020681233732304897/group-question-image/….png",
 "questions":[{"qNumber":"11","question":"Shop","options":"8项(A–H)"},"…共6题"]}
// fill-in-the-blank + diagram_fill（带图） unit 2017137445898391555
{"type":"fill-in-the-blank","questionSubtype":"diagram_fill","image":"https://static.9fnnn.com/…/group-question-image/….png","contentHtml":"<table …><strong>14</strong> … <input placeholder=\"14\">…"}
```

数据中各类型出现次数（620 套卷面，导出进行中）：听力 填空 262（含 flowchart 2、diagram 2）、单选 111、多选 57、matching 89、map 37；阅读 填空 209（含 flowchart 8、diagram 3）、单选 258（其中 TFNG 114、regular 59）、多选 52、matching 174（heading 40、person 44）、map 82。`contain` 未在数据中出现但组件支持。

标准答案格式（`data/answers/<unitId>.json`）：`questions{<questionId>:{qNumber, rightAnswer, groupType}}`；填空可用 `|` 分隔多个可接受写法（`1 November|November 1|1st November|November 1st`）；匹配/标题为 optionNum（`viii`、`D`）。

题型组件里还有“ - 题型组件待开发”的兜底文案（未知 type 时显示）。

---

## 8. 解析页（ExamReview：阅读/听力/组卷共用）
截图：33–42（阅读）、56–61（听力）。

### 8.1 进入
- 首次进入弹“Review 模式”选择框：“不显示答案（隐藏答案及高亮句）/ 显示答案（显示答案及高亮句）”，“进入 Review 页面后，可以随时更改模式。”→“进入 Review 页面 ▸”（截图 33）。
- 数据：`results/{id}/review`（卷面+每题 userAnswer/rightAnswer/state/bookmarked + annotationSnapshot），并行：`review-dictionary/state`、`part-attempts`、`sentence-translations`、`question-tags`、`question-notes`。

### 8.2 Header
- 标题“{setName} - 答题回顾”；右侧：字号、耗时（`2:15`）、`✓N ━━ N✗` 对错进度条（本地版有“（N 题未判分）”与灰色未判分）、下拉箭头 → **练习记录**（“共 N 次”，每次“第 N 次（最近一次）· 耗时 · 正确 N · 错误 N”，组卷“本次组卷 · N 篇 · 总耗时”，“加载更早的记录”，选中切换整页到该次作答；组卷时“成绩查看范围：整套 / 单篇”）（截图 42：本地当前“练习记录加载失败”，`part-attempts` 待补）。
- Header/Footer 可折叠（“展开/收起 Header”“展开/收起 Footer”）。

### 8.3 左栏：原文
- 阅读：原文，当前题的答案句（`sentenceIndex`，可为区间 `5-7`）以浅黄底高亮并在句首加绿色 `Q10` 标签；段落标题拖放行显示用户答案，错题红框，显示答案模式下悬停提示正确答案（截图 36）。
- 听力：原文按句子分行（每句前蓝色竖条），**播放时逐词高亮**（`articleJson.segments[].words[] {text,start_time,end_time,sentence_index}`），答案句绿底 + `Q1` 标签（截图 58）。
- 做题时的高亮与笔记回显（可在显示设置里关）。
- 浮动工具条（左栏底部）：
  - 听力多一行播放器：播放/暂停、当前时间、进度条、总时长、“已缓存”（去掉）。
  - “答案句”开关（显示/隐藏答案句标注；无标注时“当前篇章没有答案句标注，我们会尽快更新。”）。
  - “翻译”开关 + 方式“按段/按句”（`sentence-translations` 的 `zhText`，按 `sentenceIndex`/`paragraphIndex` 对齐；无译文“暂无翻译”）（截图 37、61）。
  - “设置/收起”：听力为 倍速（0.7x–1.3x）、“看听/盲听”（盲听隐藏原文）、“点哪播哪/手动播放”（开启后点词或确认新选区时自动从该处播放）；阅读在本地为空面板（查词相关设置被隐藏）。
- 听力选区工具条（`TextPanel`）：选中词/句后出现：查词、高亮（“功能尚未上线”）、笔记（“功能尚未上线”）、“从此处连播/从此处单句播放”、“连续播放（取消选区）”；单句播放时浮出“继续复读 / 复读次数 Nx”（截图 58）；Cmd/Ctrl+C 复制选中文本；拖选时 Esc 取消。
- “精听指南”横幅（客户端提示，含“查看操作指南 →”，去掉或改为本地帮助）。

### 8.4 键盘（解析页）**[实测+代码]**
- **空格**：播放/暂停（听力：从当前题答案句开始单句播放/复读；焦点在输入框、按钮、弹窗时不生效；带修饰键、长按重复、输入法组字时不生效）。
- **↑ / ↓**：上一句 / 下一句（听力原文；焦点在原生控件时不生效）。
- Esc：关闭弹层/下拉；下拉内 ↑↓ Home End 移动。

### 8.5 右上：题目区（只读）
- 题目按做题时样式渲染，用户答案保留；对题绿框、错题红框、未判分灰框；显示答案模式下错题显示正确答案提示；选择题正确项绿、错选红。
- 点题号（题目区或底部题号条）→ 激活该题：左栏滚到答案句、右下加载解析（`question-analysis` 按需一题一请求）。
- 未选题时右下显示“点击题号查看解析”。

### 8.6 右下：解析面板（与题目区之间横向可拖）
- “答案  X”（本地无答案：“未判分（暂无标准答案）”）；右侧“写笔记”按钮。
- 解析条目：按 `analyses[]` 顺序，标签 `labelsOne`（解析 / 句子 / 干扰 / 易错点等）+ 内容；“该题型暂不支持单独解析”“加载解析中...”。
- **复盘笔记**（“写笔记”展开右侧笔记面板，截图 40）：textarea“我的笔记...”，自动保存（状态 保存中…/已保存/保存失败/存在冲突/无法保存），超长提示“已超出 N 字 · 上限 M”，多窗口冲突对比“其他窗口的版本 / 保存我的版本 / 使用最新版本”；保存后题号条该题出现笔记图标、题目旁出现笔记气泡（截图 40）。数据：`results/{id}/question-notes` 或 `question-notes`（`{questionId, content, baseRevision}`）。
- **问题标签**（在笔记面板里的标签行，**[代码]**，本地无系统标签所以没显示）：快捷标签 chips（已选/未选/已停用）、每题最多 5 个、“全部标签”“管理问题标签”；管理对话框：系统标签/自定义标签，阅读与听力分开设置，“在快捷标签中显示”开关，新建（名称 1–20 字、每模式最多 30 个）、重命名、删除（“已打在 N 道题上的该标签会一并移除”）。数据：`question-tags*`（R-G）。

### 8.7 查词与生词标注 **[代码]**（原版只在线上基址开放，本地版已打开但无词典数据）
- 选词 → 词典弹层（`dictionary/lookup` / `match`，1.6s 超时）：释义、“更多释义”、“查询中…/词典暂不可用/暂无此词”；“在文章标注/已标注/取消标注”→ 汇总到“标注生词表”；文中出现词汇标注下划线与旁注（gloss）。
- 收藏（assessment favorites）。

### 8.8 底栏
- 题号条（对=绿、错=红、未判分=灰、当前=蓝框、有笔记=笔记小图标）。
- 题库名；“回显高亮、笔记在这 →”指向“显示设置”按钮；“显示设置”菜单（截图 41）：隐藏答案、显示做题高亮（附恢复状态诊断文字“高亮显示正常｜…”，“测试功能，可能有显示异常 · 查看详情”——诊断文字去掉）、显示做题笔记（“当前 Part 做题笔记 N 条”）、显示复盘笔记、显示词汇标注。
- “返回目录页”。

### 8.9 组卷解析
- 整套/单篇切换；整套计数；`children[]` 每篇单独 attempt；其他同上。

## 9. 写作解析页（WritingReview）
截图 74。标题 + “耗时 N 秒” + “暂不评分”；左题目材料、右“提交的作文”只读 + Word count；做题高亮/笔记回显开关（“显示/隐藏做题高亮”“显示/隐藏做题笔记”）；返回目录页。数据：`units/writing/attempts/{id}/review`。**新版在此加 AI 批改**（FRONTEND_PLAN）。

---

## 10. 机经词听写（SpellingRecall，“听音填词”）
截图 90、91。
- 一个单元 10 句。列表每句：序号、句子挖空（`promptPrefix` + 空 + `promptSuffix`）、中文翻译（`translationZh`，原版文案“提交后显示翻译”）；开始标记“开始”，结束“结束”。
- 底部控制条：播放/暂停、“重播 ⌘+R”、“下一个 Enter”、语速 0.8×–1.2×、复读 1–4 遍（每句播放次数；重播只播一遍）、进度 `0 / 10`、提示“点击播放，听第 N 句”、“退出听写”。
- 流程：开始（有未完成则“上次已记录 N / 10 句，可以从第 M 句继续。/ 继续听写 / 重新开始”）→ 播放句子音频 `sentenceAudioUrl` → 输入 → Enter 提交本句并播下一句 → 最后一句 Enter“提交答案，结束本次考核”→ 结果（每句 正确 / 订正 / 订正 · 近正 / 未作答，“本次回答”“上次回答”，“历史结果”）。
- 判定：`acceptedAnswers[]` 任一匹配；差一个字母算“近正”。
- 拦截：离开/刷新时“已记录的作答会保存为未完成的听写。确认离开？/ 保存并离开”；主进程转发 ⌘R 为重播（`onSpellingRecallReplayShortcut`），关闭窗口确认（`onSpellingRecallCloseRequest`）。
- 数据：`spelling-recall/units/{id}`、`/view?mode=study|exam`（`items[] {number, promptPrefix, promptSuffix, acceptedAnswers, answerWord, answerGlossZh, translationZh, answerAudioUrl, sentenceAudioUrl}`）、attempts、answers、finish、review、wrong-words（R-F）。

## 11. 词表听写（VocabularyDictation）
截图 87。
- 标题“听力填空词表听写”、“常规 A 组 | 第 N 轮”（考错词：“错词考核（…）”）。
- 每词一行：收藏星标、序号、输入线、提交后显示释义（“提交后显示释义”）；当前行高亮，旁边“先听到这儿吧”（中途结束）。
- 底部：播放、“重播 ⌘+R”、“下一个 Enter”、语速 0.8×–1.2×、复读 1–4 遍、`0 / 60`、“点击播放，听第 N 个词”、“退出听写”。
- 结果：对/错/未填计数，每词 正确/订正/订正·近正/未填，“错词清单”，“移出错词考核/放回错词考核/已移出/已加回”；“本轮已完成，返回目录可「再练」/再次「考错词」”。
- 数据：`listening/vocabulary-dictation/*`（R-F）；每词音频 `audioUrl`，无音频“暂无可用录音”。

## 12. 精听 / 精读（mock）
`/intensive-listening`、`/intensive-reading` 只渲染写死的 mock 文章（城市绿地），有连播/单句、倍速、盲听、笔记（写下你的笔记... 隐藏/显示/删除）、Exit（保存并退出/不保存并退出）。没有任何入口，**新版不实现**（其能力已在听力解析页的 TextPanel 里）。截图 95。注意：在 headless 下离开该页会弹原生确认框把 Electron 主进程卡住（本次运行遇到，已按 PID 关掉重启）。

---

## 13. 每页调用的接口（引用 renderer.md §1.3）

| 页面 | 接口（R-表） | 用到的关键字段 |
|---|---|---|
| 目录·听阅 | `albums`、`albums/{id}/units`、`high-frequency/albums`、`…/slots/{s}/rows`、`unit-status`、`unit-title-directory`、`part-keyword-search/manifest|package`、`question-notes/catalog-summary`（R-C、R-G） | 专辑 `id,title,channel,unitCount,entryMode`；行 `id,title,titleZh,partNo,parts[].questionTypes,averageAccuracy,myAccuracy,progressStatus,resultId,entryMode,sevenDayReportTotal,heatBand,mixedSlot,mixedSelectable`；`sectionTabs` |
| 目录·写作 | `units/writing/albums`、`…/albums/{id}/units`（R-C） | 题 `id,title,titleZh,category,cover image,status` |
| 目录·词表 | `listening/vocabulary*`、`vocabulary-dictation/groups|wrong-groups`、`review-dictionary/wordlist*`、`spelling-recall/catalog`、`entry-availability`（R-F、R-D） | 词 `key,word,glossZh,category,partsText,examinedPartCount,status,favorite,hidden,acceptedAnswers` |
| 目录·统计 | `me/practice-history/calendar|calendar-window|records`、`me/practice-stats`（R-G） | 记录 `channel,sessionType,title,titleZh,accuracy,avgAccuracy,completedAt,redoTarget,reviewTarget` |
| 组卷 | `mixed-practice/compose`、`manual-compositions`、`compositions/{id}/exam|attempts|review`（R-D） | `compositionId,slots[],warningCode,children[]` |
| 阅读/听力做题 | `units/{id}/exam`、`POST attempts`、`listening/guidance-audios`（R-D） | 见 §7；part `id,label,partNum,partDescription,title,subtitle,article,articleJson,audioUrl,partEndCheckAudioEnabled` |
| 写作做题/解析 | `units/writing/{id}`、`…/attempts/submit`、`…/attempts/{id}/review`（R-E） | `parts[].description,assets[],groups[].questions[].prompt` |
| 解析页 | `results/{id}/review`、`me/part-attempts`、`question-analysis`、`parts/{id}/sentence-translations`、`question-notes`/`results/{id}/question-notes`、`question-tags*`、`review-dictionary/*`、`dictionary/lookup|match`（R-D、R-G） | review：`attempt{elapsedSeconds,correctCount,totalCount,details[]}`、每题 `userAnswer,rightAnswer,state,bookmarked`、`annotationSnapshot`、`noteQuestionIds` |
| 机经词听写 | `spelling-recall/*`（R-F） | 见 §10 |
| 词表听写 | `listening/vocabulary-dictation/*`（R-F） | `rounds[].items[] {position,audioUrl,verdict}` |

本地版不再调用：`runtime-mode`、`maintenance/status`、`client-info-banners`、`me/feature-entitlements`、`entitlement-proof*`、`packs/latest`、`required-parts`、`kepu/*`、`user-auth/*`、`user/v1/*`、`highlights`（未用）。

---

## 14. 本地版应去掉的元素

| 元素 | 位置 / 截图 | 处理 |
|---|---|---|
| 登录/注册面板（邮箱验证码、微信扫码、深链 `xxgg://wechat-login`）、“去登录”“登录后可…”各类按钮与提示 | 目录、词表、听写（ui-audit 1280-71） | 删除；默认单一本地用户 |
| 设置弹层“已登录 email/退出登录”、计划/联系/通知/反馈 | 16 | 删除；改成 主题色/深色模式/AI 接口/关于本地版 |
| 检查更新、更新弹窗、强制更新、`xxggUpdater` | 16 | 删除 |
| 用户条款及免责 | 16 | 换“关于本地版”（版本、数据导出时间） |
| 会员/权益：组卷权限卡“已开启组卷权限”、“组卷做题权限未开启”、高频“更多行”权限、上传证明开通 | 15、19 | 删除，功能全开 |
| 维护模式（rail 禁用、维护页） | — | 删除 |
| 运行模式/资源包（.xxpack、本地包覆盖检查、`runtime-mode`、“资源包缺失…”文案） | — | 删除 |
| 考号行 `考号: [你的考号]` | 做题页全部 | 删除（自动模式文案里的“[你的考号] 下方‘暂停’键”改成“顶部‘暂停’键”） |
| “页面状态正常/页面加载不完整，请刷新” | 做题页底栏 | 删除 |
| “预加载成功”、音频预加载蒙层、“已缓存” | 51、58 | 删除（本地流式播放） |
| 亮点栏、科普栏（“即将”角标与占位页） | 02、05 | 删除 |
| 词表“BETA”标签 | 80 | 删除 |
| 机经专辑“查看详情”外链（飞书） | 18 | 删除或隐藏这类专辑；保留“去考核” |
| 客户端提示横幅 / 帮助外链（client-info banners、“精听指南（有更新）”、计时帮助链接） | 解析页、计时弹窗 | 删除，换本地帮助 |
| 高亮恢复诊断文字（“高亮显示正常｜预期 1，精确 1…”“测试功能，可能有显示异常”） | 41 | 删除 |
| 账号身份/多账号/提交身份保护类提示（“登录身份已变化…”“作答会话已变化…”“发现旧版未提交草稿…备份并恢复”） | 做题页 | 简化：单用户，失败只提示重试 |
| 品牌字样：“九分学长考雅机考平台”“懂的都懂（DDDD）题库”“新新高高题库”“Writing 题库” | 标题栏、底栏 | 换成本地版名称 |
| 标题栏“重新加载”按钮 | 全部 | Mac 上去掉（误点丢状态） |
| 帮助菜单“查看项目主页 xxgg.local” | 主进程菜单 | 删除 |
| 精听/精读 mock 页 | 95 | 不实现 |
| 搜索“失败/重试”这类联网口吻文案（“请检查网络后重试”） | 13、拼写 | 改为本地口吻 |

---

## 15. 口语：结论

**原版没有口语功能。** 依据：
1. 前端全部 48 个资源文件（含主进程/preload）grep `speak|speaking|口语|oral|MediaRecorder|getUserMedia|麦克风`：没有任何口语页面、路由、组件或接口；“录音”只出现在听力播放和听写里。路由表 13 条里没有口语。
2. 题目频道只有 `reading`、`listening`、`writing` 三种（数据里 `"channel"` 统计：listening 2393、reading 2045、writing 1128 次）；专辑 8 个全部是听力/阅读，unit 的 `channel/entryMode` 组合只有 reading/listening × exam/memory_link 和 writing。
3. 唯一相关数据：科普专辑 `口语科普`（albumId 2079145234953977859）下分组 `口语题库`，`videoCount:0, videos:[]`；科普栏在原版也是“即将上线”占位，文案“介绍雅思考试听、说、读、写最快的出分方法”。数据里其他“口语”命中只是文章/译文正文。
→ 新版的“AI 口语陪练”是全新模块，题库需另找来源（FRONTEND_PLAN 已注明）。

---

## 16. 本地运行时看到的缺口（给后端/数据，非前端规格）
- 搜索：`catalog-part-search` package 404 → “搜索暂不可用”（截图 13）。
- 解析页“练习记录加载失败”：`me/part-attempts` 待实现（截图 42）。
- 组卷听力自动模式不可选：引导音频/媒体未就绪（截图 62、63 显示“重试”）。
- 写作题图、部分听力音频仍在导出中。
- 听写（F2）与拼写（F4）**已可用**（截图 87、90、91）；问题标签无系统标签，标签行不显示。
- 写作计时弹窗副标题写成“阅读”（原版 bug）。

---

## 17. 功能对照清单（重写验收用）

“处理”：保留 = 新版必须实现且行为一致；改 = 实现但按备注调整；去 = 不实现。“依据”为截图名或代码位置。验收时逐行打勾并附新版截图。

| # | 页面 | 功能点 | 处理 | 依据 | ☐ |
|---|---|---|---|---|---|
| G1 | 全局 | 标题栏：后退/前进按钮、按路由的标题文字（做题模式/解析模式/拼写模式/听写模式） | 保留 | 全部 | ☐ |
| G2 | 全局 | 标题栏颜色随模式（目录主题色/做题深蓝/解析酒红） | 改（统一设计变量） | 20、33 | ☐ |
| G3 | 全局 | 主题色 6 档，持久化 | 保留 + 深色模式 | 16b | ☐ |
| G4 | 全局 | 菜单命令前进/后退 | 保留 | 代码 | ☐ |
| G5 | 全局 | 字号三档 regular/large/xl，做题与解析共用并持久化 | 保留 | 27、30 | ☐ |
| G6 | 全局 | 未交卷进度自动保存与恢复（答案/书签/笔记/高亮/当前 Part） | 保留 | 代码 | ☐ |
| G7 | 全局 | 断网完全可用；只访问 127.0.0.1 | 保留 | localapp | ☐ |
| C1 | 目录 | 左栏：听阅/写作/词表/统计/设置 | 保留 | 01 | ☐ |
| C2 | 目录 | 亮点、科普栏 | 去 | 02、05 | ☐ |
| C3 | 目录 | 专辑列表（头像、标题、完成数/总数） | 保留 | 01 | ☐ |
| C4 | 目录 | 7 天热榜卡（阅读/听力），按 Part 最热，上报人数标签、Z家未收录角标，全部行可见 | 保留 | 14 | ☐ |
| C5 | 目录 | Part 页签（带篇数），点击定位 | 保留 | 01、08 | ☐ |
| C6 | 目录 | 列表行：完成标记、英中标题、我的/平均正确率条 | 保留 | 08 | ☐ |
| C7 | 目录 | 显示题型开关（题型标签、题型高亮/清除） | 保留 | 09 | ☐ |
| C8 | 目录 | 筛选：4 种排序、做过/没做过、右侧显示（正确率/完成时间/笔记记录/上报次数）、计数、重置 | 保留 | 10 | ☐ |
| C9 | 目录 | 行菜单：去做题/再做一次、查看上次结果；↓/Esc | 保留 | 11、19b | ☐ |
| C10 | 目录 | 笔记记录摘要（N 题有笔记，第 x 题） | 保留 | 代码 | ☐ |
| C11 | 目录 | 机经专辑：机经标签、上报次数；去考核/再次考核/查看上次结果 | 保留（去“查看详情”外链） | 17、18 | ☐ |
| C12 | 目录 | 搜索题目：关键词、全部/阅读/听力、结果带状态、返回列表 | 保留（修数据） | 13 | ☐ |
| C13 | 目录 | 返回目录后恢复专辑与滚动位置 | 改（原版不恢复） | ui-audit M7 | ☐ |
| C14 | 组卷 | 随机组卷：阅读/听力、只拼未做、优先高频、难度 4 档、开始组卷 | 保留 | 15 | ☐ |
| C15 | 组卷 | 结果：配置摘要、调整、题目清单（P1–P4）、重新组合、开始做题 | 保留 | 19 | ☐ |
| C16 | 组卷 | 自主组卷：每槽选一篇、已选 n/3(4)、开始做题 | 保留 | 15b | ☐ |
| C17 | 组卷 | 组卷权限卡/无权限提示 | 去 | 15 | ☐ |
| W1 | 写作目录 | 写作专辑 A1/A2，题数与完成数 | 保留 | 03 | ☐ |
| W2 | 写作目录 | 题型 chip（数据图/流程图/地图/示意图）+ 计数 | 保留 | 03 | ☐ |
| W3 | 写作目录 | 题卡（缩略图、中文主题、已写过/未写），去写作/再写一次/上次结果 | 保留 | 70 | ☐ |
| V1 | 词表 | 听力填空词表：分类页签、字母段、只看收藏、筛选（考核状态 6 项）、按考频排序 | 保留 | 80、82 | ☐ |
| V2 | 词表 | 行：朗读、考察篇数、单词、释义、考核状态、收藏星标 | 保留 | 80 | ☐ |
| V3 | 词表 | 行菜单：本词详情（出现 Part、考过篇数、你写的、来源）、隐藏/恢复 | 保留 | 85、86 | ☐ |
| V4 | 词表 | 错 N 次 → 查看历次错拼 | 保留 | 代码 | ☐ |
| V5 | 词表 | 听写分组：总进度、按字母组、开始/继续/再练/考错词 | 保留 | 83 | ☐ |
| V6 | 词表 | 标注生词表：字母段、释义展开、移出/加回、刷新、空状态 | 保留 | 84 | ☐ |
| V7 | 词表 | BETA 标签 | 去 | 80 | ☐ |
| S1 | 统计 | 正确率：阅读/听力我的正确率、本次 vs 上次、PART 统计、题型统计 | 保留 | 93 | ☐ |
| S2 | 统计 | 听阅历史：月历、当日记录卡、点进解析、分页 | 保留 | 94 | ☐ |
| S3 | 统计 | 笔记统计开关、常规/拼写篇目切换 | 保留 | 94 | ☐ |
| S4 | 统计 | 写作记录纳入统计 | 改（原版没有，建议加） | 94 | ☐ |
| E1 | 做题公共 | 计时设置弹窗：阅读/写作 不计时/计时 + 1–60 分钟步进；默认 20/60(组卷)/写作 20、40 | 保留 | 20、71 | ☐ |
| E2 | 做题公共 | 听力 手动播放/自动播放 选择；自动不可用时给原因 | 保留 | 50、62 | ☐ |
| E3 | 做题公共 | 计时文字 N minutes remaining；30/15/5/1 分钟闪烁；超时 N minutes over time 红色 | 保留 | 21、代码 | ☐ |
| E4 | 做题公共 | 到时弹窗：提交 / 继续超时答题（阅读）；写作到时直接超时计数 | 保留 | 代码 | ☐ |
| E5 | 做题公共 | 暂停：全页锁定蒙层，点继续恢复，暂停时长不计 | 保留 | 31 | ☐ |
| E6 | 做题公共 | 不计时模式下可重开计时设置（未开始作答前） | 保留 | 代码 | ☐ |
| E7 | 做题公共 | 右键选区 → Note / Highlight（原文与题目区均可） | 保留 | 23 | ☐ |
| E8 | 做题公共 | 点高亮 → Clear highlight（按点击位置清除） | 保留 | 代码 | ☐ |
| E9 | 做题公共 | NOTE 抽屉：每条 Part+原文、Record ideas 输入、DELETE、关闭；点笔记高亮定位 | 保留 | 24–26 | ☐ |
| E10 | 做题公共 | Notes 头部按钮打开全部笔记 | 保留 | 26 | ☐ |
| E11 | 做题公共 | Review 书签（标记本题/取消标记），题号与题干样式变化 | 保留 | 28、代码 | ☐ |
| E12 | 做题公共 | 题号条：已答绿条、当前蓝框、多选号段、组卷折叠其他 Part、点击跳题并聚焦 | 保留 | 29、63、66 | ☐ |
| E13 | 做题公共 | 上一题/下一题（跨 Part） | 改（放底栏，不遮挡） | 21 | ☐ |
| E14 | 做题公共 | 分栏拖动（左≥280、右≥400）、双击复位、窄窗禁用 | 保留 | 30 | ☐ |
| E15 | 做题公共 | Finish section 确认 → 提交 → 解析页 | 保留 | 32、55、73 | ☐ |
| E16 | 做题公共 | Exit 确认（丢失未提交进度） | 保留 | 64 | ☐ |
| E17 | 做题公共 | 提交失败不丢答案，可重试 | 改（简化） | 代码 | ☐ |
| E18 | 做题公共 | 交卷载荷：answers by qNumber、bookmarked、timer、annotationSnapshot | 保留 | renderer §2.4 | ☐ |
| E19 | 做题公共 | 考号行、页面状态、预加载按钮、品牌字样 | 去/改 | 21、51 | ☐ |
| R1 | 阅读做题 | Part 说明条、原文标题/副标题/段落 | 保留 | 21 | ☐ |
| R2 | 阅读做题 | 组卷 P1–P3 切换，默认 60 分钟 | 保留 | 代码 | ☐ |
| L1 | 听力做题 | 播放器：播放/暂停、时间、进度条拖动、倍速 0.7–1.3x | 保留 | 52 | ☐ |
| L2 | 听力做题 | 组卷播放列表（Part 行、题号段、状态），手动模式可点选 | 保留 | 63 | ☐ |
| L3 | 听力做题 | 自动模式：按计划顺序播放、自动切 Part、禁拖动/禁列表/禁播放键暂停、只能顶部暂停（锁屏）、可改倍速 | 保留 | 代码 | ☐ |
| L4 | 听力做题 | Part 结束检查音（partEndCheckAudioEnabled）接在主音频后、进度合并 | 保留 | 代码 | ☐ |
| L5 | 听力做题 | 组卷开场/结束引导音频（unit_intro/unit_outro） | 保留 | 代码 | ☐ |
| L6 | 听力做题 | 播放失败提示 + 重新开始播放 | 保留 | 代码 | ☐ |
| L7 | 听力做题 | 全部播完弹窗：立即提交/继续答题 | 保留 | 代码 | ☐ |
| L8 | 听力做题 | 音频直接流式播放，无预加载等待 | 改 | ui-audit P1 | ☐ |
| WR1 | 写作做题 | 题目材料+题图，图片缩放（缩小/放大/还原/完成，记忆） | 保留 | 72 | ☐ |
| WR2 | 写作做题 | 作文框（关拼写检查/Grammarly）、Word count 实时 | 保留 | 72 | ☐ |
| WR3 | 写作做题 | 计时默认 T1 20 / T2 40、到时超时计数 | 保留 | 71 | ☐ |
| WR4 | 写作做题 | 草稿本地自动保存 | 保留 | 代码 | ☐ |
| WR5 | 写作做题 | 计时弹窗副标题写“写作” | 改（修原版 bug） | 71 | ☐ |
| T1 | 题型 | fill-in-the-blank：contentHtml 原样渲染、placeholder→输入框（框内题号）、表格/流程图/示意图（带图） | 保留 | 54、67 | ☐ |
| T2 | 题型 | single-choice（含 TFNG、YNNG）：单选，答案存 optionNum | 保留 | 68 | ☐ |
| T3 | 题型 | multiple-choice：号段显示、上限=题数、按选择顺序填入各题 | 保留 | 66 | ☐ |
| T4 | 题型 | matching：拖入/交换/拖回清除、已用置灰、nb=1 可重复、横排布局 | 保留 | 29 | ☐ |
| T5 | 题型 | reading_heading：拖放区投影到原文段落前（headingParagraphIndex），可拖回 | 保留 | 28 | ☐ |
| T6 | 题型 | map/contain：题×字母单选表格，有图时图左表右，横向滚动 | 保留 | 65 | ☐ |
| T7 | 题型 | group.image 显示与缩放、qRange/typeDescription/title1/title2 | 保留 | 65 | ☐ |
| T8 | 题型 | 拖动到边缘自动滚动 | 保留 | 代码 | ☐ |
| T9 | 题型 | 未知 type 兜底显示 | 保留 | 代码 | ☐ |
| A1 | 解析 | Review 模式选择弹窗（不显示答案/显示答案），可随时切换 | 保留 | 33、41 | ☐ |
| A2 | 解析 | Header：标题、耗时、✓/✗ 进度条、未判分计数 | 保留 | 34 | ☐ |
| A3 | 解析 | 练习记录下拉：历次作答、耗时/对错、加载更早、切换；组卷整套/单篇 | 保留（补接口） | 42 | ☐ |
| A4 | 解析 | 题目区只读，对/错/未判分样式，显示答案时错题提示正确答案 | 保留 | 36 | ☐ |
| A5 | 解析 | 点题号 → 原文滚到答案句（sentenceIndex，可区间）并标 Qn | 保留 | 36、58 | ☐ |
| A6 | 解析 | 解析面板：答案、analyses（解析/句子/干扰…）、加载/不支持文案 | 保留 | 36、60 | ☐ |
| A7 | 解析 | 横向可拖分隔（题目 / 解析） | 保留 | 36 | ☐ |
| A8 | 解析 | 答案句开关 | 保留 | 38 | ☐ |
| A9 | 解析 | 翻译开关，按段/按句 | 保留 | 37、61 | ☐ |
| A10 | 解析 | 复盘笔记：写笔记面板、自动保存与状态、字数上限、冲突处理、题号条笔记图标、题旁气泡 | 保留 | 40 | ☐ |
| A11 | 解析 | 问题标签：快捷标签、每题 ≤5、管理（系统/自定义、阅读听力分开、显示开关、新建 1–20 字 ≤30 个、重命名、删除影响） | 保留 | 代码 | ☐ |
| A12 | 解析 | 显示设置：隐藏答案、做题高亮、做题笔记、复盘笔记、词汇标注 | 保留（去诊断文字） | 41 | ☐ |
| A13 | 解析 | 做题高亮/笔记回显（annotationSnapshot） | 保留 | 34 | ☐ |
| A14 | 解析 | 查词弹层、更多释义、在文章标注/取消标注、词汇下划线旁注 | 保留（需词典数据） | 代码 | ☐ |
| A15 | 解析·听力 | 原文按句分行、播放时逐词高亮 | 保留 | 58 | ☐ |
| A16 | 解析·听力 | 播放器：播放/暂停、进度、时长 | 保留（去“已缓存”） | 58 | ☐ |
| A17 | 解析·听力 | 设置：倍速、看听/盲听、点哪播哪/手动播放 | 保留 | 60 | ☐ |
| A18 | 解析·听力 | 选区：从此处连播/单句播放、连续播放、复读与复读次数、自动复读 | 保留 | 58 | ☐ |
| A19 | 解析·听力 | 空格播放/暂停、↑↓ 切句、⌘/Ctrl+C 复制选区 | 保留 | 59、代码 | ☐ |
| A20 | 解析 | 选区“高亮/笔记”（原版未上线） | 改（新版可实现） | 代码 | ☐ |
| A21 | 解析 | Header/Footer 折叠 | 保留 | 代码 | ☐ |
| A22 | 解析 | 返回目录页 | 保留 | 34 | ☐ |
| A23 | 解析 | 组卷整套解析（children、整套计数） | 保留 | 代码 | ☐ |
| A24 | 解析 | AI 讲题（每题问 AI、整篇总结、听力点句跳音频） | 新增 | FRONTEND_PLAN | ☐ |
| WV1 | 写作解析 | 耗时、作文只读、Word count、高亮/笔记回显开关、返回 | 保留 | 74 | ☐ |
| WV2 | 写作解析 | “暂不评分” → AI 批改（四项评分、逐段批注、范文、多次对比） | 新增 | FRONTEND_PLAN | ☐ |
| SP1 | 机经词听写 | 10 句挖空列表 + 翻译、开始/结束标记 | 保留 | 90、91 | ☐ |
| SP2 | 机经词听写 | 控制条：播放、重播 ⌘R、下一个 Enter、语速 0.8–1.2、复读 1–4 遍、进度、退出 | 保留 | 90 | ☐ |
| SP3 | 机经词听写 | 续做/重新开始；离开/刷新拦截；结果（正确/订正/近正/未作答、上次回答、历史） | 保留 | 代码 | ☐ |
| D1 | 词表听写 | 逐词输入、收藏、提交后显示释义、先听到这儿吧 | 保留 | 87 | ☐ |
| D2 | 词表听写 | 控制条同 SP2，`0 / 60` | 保留 | 87 | ☐ |
| D3 | 词表听写 | 结果、错词清单、移出/放回错词考核、轮次、考错词 | 保留 | 代码 | ☐ |
| X1 | 设置 | 主题色、深色模式、AI 接口（多套 Base URL/Key/模型）、关于本地版、AI 日志清除 | 改/新增 | 16、FRONTEND_PLAN | ☐ |
| X2 | 设置 | 登录/退出/检查更新/用户条款/计划/联系/通知/反馈 | 去 | 16 | ☐ |
| X3 | 去除项 | §14 表中全部元素在新版中不存在 | 去 | §14 | ☐ |
| N1 | 新增 | AI 口语陪练（原版无，需新题库） | 新增 | §15 | ☐ |
| N2 | 不做 | 精听/精读 mock 页 | 去 | 95 | ☐ |
