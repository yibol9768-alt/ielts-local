# 报告：本地版前端审查（难看 + 卡/慢）— 2026-12-06

范围：只审查，不改 `localapp/app`。审的是 `localapp/app` 当天的快照（复制到 `uiaudit/app-snapshot/`），数据用 `./data`（审查时 index 有 219 行：8 个专辑目录、2 套带音频的卷（阅读 Tea V2、听力 Renting an Apartment）、写作 2 个专辑 + 60 多道写作题，词表/听写分组）。
截图：`./uiaudit/screens/`，共 105 张，`1440-*` 是 1440×900 窗口，`1280-*` 是 1280×800 窗口。脚本：`./uiaudit/scripts/`；原始测量数据：`uiaudit/run/*.results.json`、`*.net.jsonl`。

## 0. 结论先说

1. **卡顿基本已经被本地后端解决。** 断网本地运行时，冷启动到首页列表可见约 1.5 s，进阅读卷约 0.15 s，进听力卷到音频预加载完成约 0.44 s，点播放到出声约 10 ms，交卷到解析页约 0.2–0.5 s，切题 50–90 ms，全程没有超过 50 ms 的长任务。线上版主要慢在网络：导出记录里 `/exam` 单次就要 0.45–1.7 s，再加上整段音频串行下载。剩下的性能问题只有 3 个，都不大：写作目录切换约 0.6 s；音频还在整段读成 Blob，同一个 mp3 读两次；每次切页都会重复请求维护状态和横幅接口（§3）。
2. **最影响体验的是功能断点，不是样式。** 共 4 处，都是数据没导或接口没补，见 §1 的 F 表：
   - 写作题图全部 404，页面上直接露出图片路径；
   - 听写整页显示“去登录”；
   - 搜索不可用；
   - 机经词拼写加载失败，提示“请检查网络”。
3. **难看的地方主要有三类：**
   - 本地版没意义却还显示的元素：科普“即将”、亮点空页、已登录/退出、检查更新、考号占位、“页面状态正常”、“预加载成功”“已缓存”、组卷权限卡、只能跳飞书的专辑；
   - 浮层遮挡：翻页箭头、解析页工具条、播放器、笔记框；
   - 主色不统一：目录用陶土橙，弹窗用天蓝，提交按钮用绿色，登录页用钢蓝。
   清单见 §2。
4. **统一美化：可以注入一个全局 CSS，但只适合做统一字体、滚动条、隐藏无意义元素、修几处遮挡。** 统一圆角、阴影、配色做不到“一个文件搞定”：构建产物里有 362 个写死的颜色、141 种阴影、15 种圆角、36 种字号，没有设计变量。还有一个坑：路由页面的 CSS 是后插进 `<head>` 的，排在我们的样式表之后，所以覆盖规则必须加 `!important` 或提高优先级。演示样式表和注入前后的截图见 §4。

## 1. 运行方式与断网确认

- 启动：`uiaudit/scripts/start.sh <tag> <W> <H>`，用 `systemd-run --user --scope -p MemoryMax=4G` 包住，`unshare -rn` 新建网络命名空间（只有 lo），Electron 41.3.0 跑在 `--ozone-platform=headless --disable-gpu` 下。屏幕尺寸用 `--ozone-override-screen-size` 设定，并在用户数据目录预写 `main-window-bounds.json`，使页面实际大小正好是 1440×900 / 1280×800。CDP 端口 29339，本地后端仍是 28080（在独立的命名空间里，不和 L 冲突）。每次都用新的临时用户数据目录（`uiaudit/run/<tag>/cfg.*`），按 PID 关闭。
- **没有用 Xvfb**：本机没装 Xvfb，也没有 sudo，所以沿用 L 的 headless 方式，没有占 :1/:2。
- **模拟 Mac 外观**：快照里的 preload 改成 `platform: process.env.UIAUDIT_PLATFORM || process.platform`，启动时设成 `darwin`，前端因此按 Mac 布局渲染（标题栏左侧留 80 px、显示 ⌘ 快捷键）。截图里左上角的三个圆点是我按 hiddenInset 的大致位置画上去的，只用来检查遮挡。Linux 上没有 PingFang，截图字体是 Noto Sans CJK，字形和 Mac 上会有差别。
- **断网确认**：6 轮测试共记录 754 个渲染进程请求，只有 `http://127.0.0.1:28080`（691 个）、`file://`（59 个）和 `blob:`（4 个）三类，没有任何外网请求，控制台也没有报错或异常。我本人没有向 9fnnn.com 或其他外网发过请求。

### F. 功能断点（不属于样式，但用户第一眼就会碰到，列在最前）

| # | 截图 | 位置 | 问题 | 建议改法 | 优先级 | 工作量 |
|---|---|---|---|---|---|---|
| F1 | `1440-51-writing-exam`、`1440-54-writing-review`、`1440-04-writing` | 写作做题页、写作解析页、写作目录卡片 | 题图 `static.9fnnn.com/practice/group/*/group-question-image/*` 全部 404（只打开写作目录就有 88 张缺图）。做题页显示破图图标和路径文字 `practice/group/2072…jpg`；目录卡片只剩占位图标 | E：导出写作题和目录时一并下载 `group-question-image`。前端兜底：在 `WritingMaterialPanel-*.js` 渲染的 `<img>` 上加 `onerror` 隐藏，或注入一段 JS，对 `img` 的 error 事件加 `is-broken` 类并隐藏 | **P0** | E 侧 0.5 天；兜底 0.5 h |
| F2 | `1440-60-dictation`、`1280-71-login-panel` | 词表 → 听写 | 所有分组都显示“去登录”，点下去进入邮箱验证码登录页。前端 `h3(e,t)` 在 isAuthenticated 为假时返回 `login_required`；同时未知接口日志里出现了 `GET /practice/v1/listening/vocabulary/availability`，后端没实现，返回 null，大概率是这个原因 | L：实现 `listening/vocabulary/availability`（返回可用和已登录状态），再排查听写组件的 isAuthenticated 来源 | **P0** | 0.5 天 |
| F3 | `1440-11-search-tea` | 目录 → 搜索题目 | 显示“搜索暂不可用，请重试”和“失败 重试”。原因是 manifest 指向的 `media/static.9fnnn.com/catalog-part-search/v3/<hash>.json` 返回 404 | E：导出 manifest 的 `packageUrl`；或者 L 让后端用 `part-keyword-search/package` 回放顶替 | **P0** | 2 h |
| F4 | `1440-64-spelling-direct` | 机经词拼写（目录里没有入口，是我直接打开路由进去的） | “加载机经词失败，请检查网络后重试。”`spelling-recall/units/{id}/view` 没导出。而且本地版提示“检查网络”会误导用户 | E 导出拼写单元；文案改成“本地题库缺少该单元” | P1 | E 侧 |
| F5 | `1280-18-compose-start` | 组卷做题 → 开始组卷 | 提示“组卷失败，请稍后重试”（组卷 L 还没实现） | 实现前先隐藏入口 `.ielts-sb-mix`（见 A7） | P1 | 5 min（隐藏） |

## 2. 难看清单（A 类）

“改法”里的选择器和字符串都可以在 `app/dist/assets/*.css|js` 里 grep 到。选择器后面跟的 `[data-v-xxxx]` 作用域属性会随构建变化，CSS 覆盖时不要写死它，用类名并提高优先级。

### 2.1 本地版里没有意义的元素

| # | 截图 | 位置 / 元素 | 问题 | 建议改法 | 优先级 | 工作量 |
|---|---|---|---|---|---|---|
| A1 | `1440-06-kepu`、所有目录截图左栏 | 左栏“科普”（`.ielts-rail-btn[title^="科普"]`，角标 `.rail-soon-badge`）| 橙色“即将”角标加“即将上线、敬请期待”占位页 | CSS 隐藏这个按钮 | P1 | 5 min |
| A2 | `1440-02-highlight` | 左栏第一项“亮点”（`.ielts-rail-btn[title="亮点"]`）| 本地没有亮点数据，只有“暂无亮点内容”空页，而且它排在第一位 | 隐藏；启动默认页已经是听阅，不受影响 | P1 | 5 min |
| A3 | `1440-08-settings` | 设置弹层：`.ielts-rail-pop-acct`（显示“已登录 local@localhost”和退出图标）、`.upd-check-item`（检查更新）、“用户条款及免责” | 本地没有账号，点退出会清掉 token。检查更新会弹出“当前是本地开发调试窗口……”（`1280-72-check-update`），像没做完 | 隐藏前两项；用户条款换成“关于本地版”（版本号和数据导出时间，可读 `manifest.json`），需要少量 JS 或改 `index-*.js` 里的 label 字符串 | P1 | 隐藏 5 min；关于页 1 h |
| A4 | `1440-21/22/24-reading-*`、`1440-40/42-listening-*` | 考试页头部 `.exam-header__candidate-info` | “考号: [你的考号]”是写死的占位 | CSS 隐藏整行（已验证，见 `1280-91-exam-after-polish`） | P1 | 5 min |
| A5 | 同上，底部左侧 | `.page-status.page-status--ok`（“页面状态正常”绿色角标）| 在线状态指示，本地版没有意义 | 隐藏 | P1 | 5 min |
| A6 | `1440-42-listening-player`、`1280-42`、`1440-28-listening-review-q3` | 听力底部 `.precache-btn--done`（“预加载成功”）、解析页播放器里的“已缓存” | 本地读盘是瞬间完成的，常驻这两个状态只是噪音 | 隐藏 `.precache-btn--done`；“已缓存”在 `ExamReviewPage-*.js` 里 grep `已缓存`，用 CSS 隐藏它所在的按钮 | P2 | 15 min |
| A7 | `1440-12-compose`、`1280-18` | 组卷面板里的“已开启组卷权限 / 可直接开始做题”卡片，以及组卷入口 `.ielts-sb-mix` | 权限卡是会员相关提示，组卷本身也还不能用 | 组卷实现前隐藏 `.ielts-sb-mix`；实现后再隐藏权限卡（grep `已开启组卷权限`） | P1 | 5 min |
| A8 | `1440-62/63-memory-link`、`1440-01-home` 左栏 | 专辑“D家听力只有机经”（79 篇）、“阅读只有背景”（42 篇），行菜单只有“查看详情”（`在浏览器中打开详情` → 飞书文档） | 本地版里这两个专辑一点就要上外网，整个专辑没法用 | 后端从 `albums` 回放结果里过滤掉 `entryMode=memory_link` 为主的专辑，或者前端把它们放到“需联网”分组；`fr(e){return e?.entryMode==="memory_link"}` 可以用来定位 | P1 | 1 h |
| A9 | `1440-26-reading-review`、`1440-26-listening-review` | 解析页右上角 `✓0 ━━ 13✗` | 没有答案的题被算成错题（L 已知）| 等答案；或者在 `ExamReviewPage-*.js` 的计数里排除 `graded:false` | P1 | L 已列 |
| A10 | `1280-07-stats` 对比 `1280-70-history` | 统计 → 正确率 | 交过卷，“共做 0 题、数据不足”，但听阅历史里“已练习 1 天”有 2 条记录，两边对不上 | 后端统计里“做过的题数”改为不依赖是否有答案；“PART 统计、题型统计”两个空标题在没数据时整块隐藏 | P2 | 1 h |
| A11 | `1440-05-wordlist`、`1440-60` | 词表顶部两个“BETA”标签 | 本地版没必要标 BETA | 隐藏（grep `BETA`，在 `index-*.js` 里）| P3 | 5 min |
| A12 | `1280-71-login-panel` | 邮箱验证码登录页（钢蓝色主按钮）| 本地版不应该出现；配色也和整体不一致 | F2 修好后入口消失；保险起见在路由守卫里直接跳回去 | P2 | 随 F2 |

### 2.2 错位、遮挡、空状态

| # | 截图 | 位置 / 元素 | 问题 | 建议改法 | 优先级 | 工作量 |
|---|---|---|---|---|---|---|
| B1 | `1440-21-reading-exam`（右侧“Mat｜ch each statement”被挡住）、`1280-24-reading-answered`（贴着第 13 题）| 考试页右下浮动翻页箭头 `.question-nav__button--prev/--next`（55×55，深色）| 箭头浮在题目区上面，会挡住题干和选项 | 给题目滚动容器加 `padding-bottom: 80px`，保证最后一行能滚到箭头上方；或者把 `.question-nav` 移到底部题号栏右侧，那样更像机考 | P2 | 1 h |
| B2 | `1440-28-reading-review-q9`、`1440-30-reading-review-settings`、`1280-30-listening-review-settings` | 解析页左栏底部浮动工具条（答案句 / 翻译 / 设置；听力还多一行播放器和倍速）| 在 800 高的窗口里占掉左栏约 135 px，盖住原文最后几行；点“设置”展开后是一块**空面板**（查词相关设置在本地被隐藏了）| 原文滚动容器加 `padding-bottom` 等于工具条高度；本地版没有可设置项时隐藏“设置”按钮（grep `设置` 和 `收起` 在 `ExamReviewPage-*.js`） | P2 | 1–2 h |
| B3 | `1440-28-listening-review-q3`、`1280-30-listening-review-settings` | 听力解析原文上的“暂停 / 复读次数 1x”浮层 | 浮层盖在逐词高亮的原文上（“nine eight three s…”被挡）| 浮层改成贴在当前句右侧外缘，或者并入底部工具条 | P2 | 2 h |
| B4 | `1440-32-reading-note-typed`、`1280-32` | 解析页笔记框 | 右下角的收起圆钮（⌃）压在笔记框边框上；没有“保存”按钮也没有“已保存”提示；1280 宽时“句子 / 干扰 / 解析”一栏被挤到很窄，文字被截断 | 圆钮上移到面板外；笔记框底部加“已自动保存”字样；1280 下笔记框改成覆盖解析栏，而不是并排 | P2 | 2 h |
| B5 | `1280-42-listening-player-playing`、`1440-42` | 听力“播放器”弹层 | 1280 宽时弹层压在题号栏和题目区上，翻页箭头紧贴弹层 | 弹层改成锚在“播放器”按钮正上方、不越过题号栏；或者把迷你播放条直接放进底部栏 | P2 | 1–2 h |
| B6 | `1280-01-home`、`1280-17-album-covered-by-compose-btn` | 目录左栏专辑列表和底部常驻的“组卷做题”按钮 `.ielts-sb-mix` | 800 高时按钮盖住列表最后一项，滚到底也露不全；我的自动点击就是点到了“组卷做题” | 列表滚动容器加 `padding-bottom` 等于按钮高度（约 56 px）；A7 隐藏后这条自然消失 | P2 | 15 min |
| B7 | `1440-20-reading-row-click` | 目录行菜单（“去做题”）| 菜单盖住下一行的“我的 / 平均”数据 | 菜单向左展开，或者往下错开一行 | P3 | 30 min |
| B8 | `1440-64-spelling-direct` | 拼写页错误条里的“重新加载”按钮 | 浏览器默认按钮样式（灰色描边），和整页风格不符 | 套用 `.ielts-action-btn` 样式 | P3 | 15 min |
| B9 | `1440-25-reading-finish-dialog` | 考试页底部题号进度条 | 原文滚动时，文字从题号进度条的绿色分段下面露出来 | 题号栏加不透明背景和上边框阴影 | P3 | 15 min |
| B10 | `1440-02-highlight`、`1440-06-kepu`、`1440-61-annot-wordlist`、`1440-07-stats` | 空状态 | 亮点和科普是大面积渐变光晕加一句话；生词本是虚线框加一行灰字；统计只有两个空的小标题。风格各不相同 | 前两项隐藏（A1、A2）；其余统一成“图标 + 一句说明 + 一个引导按钮”（比如生词本加“去做一篇阅读”）| P3 | 2 h |

### 2.3 文案、中英混排、颜色

| # | 截图 | 位置 | 问题 | 建议改法 | 优先级 | 工作量 |
|---|---|---|---|---|---|---|
| C1 | `1440-51-writing-exam` | 写作“设定时间”弹窗副标题 | 写作页里写的是“**阅读** · 单篇练习 · 进入考试前……” | grep `单篇练习`，按 channel 拼成“写作” | P2 | 30 min |
| C2 | `1440-26-reading-review` | 解析模式弹窗 | “Review 模式”“进入 Review 页面”“隐藏答案及高亮句”，中英混在一起 | 统一成“解析模式”“进入解析”；改 `ExamReviewPage-*.js` 里的字符串 | P2 | 15 min |
| C3 | 考试页、解析页全部截图 | 按钮文字 | 考试页的“Finish section / Exit / Play”是英文，弹窗、播放器标题、解析页都是中文 | 建议考试页保持英文（模仿雅思机考，用户熟悉），**所有弹窗统一用中文**，C2 是其中一例 | P3 | — |
| C4 | `1440-21`（蓝 #00A6ED）、`1440-25`（绿）、`1280-71`（钢蓝）、目录（陶土橙）、解析页标题栏（酒红）| 全局主色 | 计时弹窗用天蓝，“提交本节”用绿色，登录页用钢蓝，目录主题用陶土橙，解析标题栏用酒红，彼此没有关系 | 考试和解析的标题栏颜色是在仿机考的“做题 / 解析”两种模式，可以保留；**弹窗和主按钮统一用目录的主题色**，用 CSS 覆盖 `.exam-confirm-dialog` 一类（grep `useExamConfirmDialog-*.css` 里的 `#00a6ed`、`#00d26a`）| P2 | 2 h |
| C5 | `1440-16-hot` | 高频榜 | 每一行都是浅鲑鱼色底，“机考超 200 人上报”是橙字压在浅橙底上，对比度低 | 去掉行底色，只给前三名加左侧色条 | P3 | 30 min |
| C6 | `1280-19-done-row-menu` | 目录里已完成的行 | 标题变成浅灰色（约 #8a8a8a），像是不可点击 | 标题保持正常颜色，只用左侧对勾表示已完成 | P3 | 15 min |
| C7 | `1440-29-reading-review-translate` | 解析页逐句翻译 | 译文是浅灰小字，在白底上对比度偏低 | 字色加深到 #555 左右，字号和原文差 1 px 以内 | P3 | 15 min |

### 2.4 在 Mac 上不像原生应用

| # | 截图 | 问题 | 建议改法 | 优先级 | 工作量 |
|---|---|---|---|---|---|
| M1 | — | 首次打开窗口只有 980×620，最小尺寸也是 980×620（`dist-electron/main/index.js` 的 `Ee`、`K`）。在 1440×900 的 Mac 上像个小弹窗 | `Ee` 改成按 `workArea` 的 90% 取值（上限 1440×900）；`K` 保持 980×620 | P1 | 15 min |
| M2 | 所有截图 | 自定义滚动条（`::-webkit-scrollbar{width:10px}`，在 6 个样式文件里）一直显示，考试页左右两栏各有一根，加上外层一共 3 根 | 改成细的、透明轨道的样式（演示见 `uiaudit/proposal/mac-polish.css` 第 2 段）；更彻底的做法是只在 Windows 上加载这些规则 | P2 | 15 min |
| M3 | 全部 | 标题栏（`.wc-bar`，高 36 px，`.wc-bar--mac .wc-left{padding-left:80px}`）的拖拽区和左侧留白都正确。但窗口用的是 `titleBarStyle:"hiddenInset"`，没设 `trafficLightPosition`，红绿灯默认的垂直位置不一定在 36 px 栏里居中 | BrowserWindow 加 `trafficLightPosition:{x:14,y:12}`，**必须在 Mac 实机上核对** | P2 | 15 min + 实机 |
| M4 | 全部 | 标题栏里有“刷新”按钮（`wc-icon-btn` 重新加载）。Mac 应用标题栏一般不放刷新，误点会丢掉作答状态 | Mac 上隐藏刷新按钮（`aria-label="重新加载"`），只保留前进、后退 | P3 | 5 min |
| M5 | 全部 | 帮助菜单“查看项目主页”指向 `https://xxgg.local`（`index.js` 菜单模板）| 删掉或换成“关于本地版” | P3 | 5 min |
| M6 | — | `dist/index.html` 引用的 `./robot_bt.png` 不存在（favicon，Mac 上看不到影响）| 忽略或删掉这一行 | P3 | 1 min |
| M7 | `1440-33-catalog-after-reading` | “返回目录页”后列表回到顶部，原来的滚动位置丢了；地址里还带着上一套卷的 `unitId/setName` 参数 | 返回时恢复 `albumId` 和滚动位置（目录状态目前没有缓存）| P3 | 1–2 h |

## 3. 卡 / 慢（B 类）——测量数据

测量环境：本机 Linux，Electron 41.3.0，headless 且关掉 GPU（软件光栅化，比 Mac 的 GPU 渲染慢），断网命名空间，数据全在本地盘。计时方法：从 CDP 发出点击开始，轮询 DOM 条件（每 5–25 ms 一次），再等两帧渲染。另外记录了 `Performance.getMetrics` 的增量，以及 `PerformanceObserver(longtask)`。**表里的数字包含 CDP 往返开销（约 10–30 ms）。**

| 场景 | 1440×900 | 1280×800 | 说明 |
|---|---|---|---|
| 冷启动 → 首页专辑列表可见 | — | **1.52 s**（从启动到看见列表）；页面内 DCL 306 ms，首次绘制 428 ms，`albums/{id}/units` 在 467 ms 返回 | 启动时的请求：`session/renew`、`client-info-banners` ×2、`maintenance/status` ×2、`runtime-mode`、`albums`、`high-frequency/albums`、`units`，每个都在 20 ms 以内 |
| 目录切专辑 | — | 107 ms（81 篇）、186 ms（341 篇，任务耗时 163 ms，约 2600 个元素）| 可以接受 |
| 目录 → 写作页 | — | **613 ms**（任务耗时 574 ms）；切大作文专辑 277 ms | 最慢的一处。CPU 分析显示 JS 只占几毫秒，主要花在原生的布局和光栅化上：88 张卡片带斜纹渐变底，加上 88 个 404 图片请求，还有 352 KB 的 `units` JSON。Mac 上会快一些 |
| 进阅读卷（点“去做题”→ 原文出现）| 路由 121 ms，再过 7 ms 原文出现 | 路由 33 ms，再过 8 ms | 请求：`runtime-mode` ×2（重复）、`/exam` 56 KB，加上 13 个懒加载的 js/css 文件 |
| 阅读切题（点题号 → 两帧后）| 52–86 ms，高亮 2–7 ms 就切过去 | 同量级 | 没有长任务；考试页约 6400–9100 个节点 |
| 听力切题 | 50–88 ms | — | 没有长任务 |
| 进听力卷 → “预加载成功” | 预加载早于计时弹窗完成 | **约 0.44 s**（路由 179 ms、弹窗 138 ms、预加载 123 ms，三段依次计时相加）| `/exam` 254 KB 用了 69 ms；**8.5 MB 的 mp3 先被 `fetch` 整段读成 Blob（165 ms），同时 `<audio>` 又用 Range 请求了一次同一个文件，然后被中止**，相当于读了两遍 |
| 点播放 → `playing` 事件 | 6 ms | 12 ms | 播放的是 Blob。headless 下 `currentTime` 大约 2 s 后才开始走，之后按实时前进，应该是无声卡环境的问题，**需要在 Mac 上复测** |
| 交卷 → 解析页内容就绪 | 阅读：跳转 147 ms，再 86 ms；听力：49 ms，再 319 ms | 阅读：41 ms，再 68 ms；听力：116 ms，再 220 ms | 请求：`attempts`、`review`（阅读 61 KB、听力 258 KB）、`review-dictionary/state`、`part-attempts`、`sentence-translations`、`question-tags` ×2、`question-notes`、横幅 ×2–3，都在 80 ms 以内。听力解析页约 1.1–1.5 万个节点，其中逐词高亮的 span 有 824 个 |
| 解析页点题号（答案定位）| `question-analysis` ×1–2，8–47 ms | 同 | 每次点击按需请求一次，不是一次性全拉 |
| 写作交卷 → 写作解析 | 37 ms | 26 ms | — |

线上版做个对照：E 的导出记录里，`/exam` 单次耗时 452–1711 ms，听力还要把 8.5 MB 音频整段串行下载完才能开始。本地版已经去掉了这两段等待。

### 剩下可以改的（按收益排序）

| # | 问题 | 依据 | 建议改法 | 优先级 | 工作量 |
|---|---|---|---|---|---|
| P1 | 听力音频整段读成 Blob 再播放，而且同一文件被读两次。现在每题一段 8.5 MB 还不明显，组卷的 4 个 Part 加引导音频（4–35 MB）会把这些都放进内存，换卷就作废 | `audioPreloadPolicy-PXpRJwh8.js` 的 `function Xt(t)` 只把 `pack:` 当作“本地直接可播”（`LOCAL_DIRECT_READY`）；`fetch` 和 `<audio>` 的 Range 请求都出现在了网络记录里 | 在 `Xt` 开头加一行：`if(e.startsWith("http://127.0.0.1:28080/media/"))return j.LOCAL_DIRECT_READY`。这样不再做预加载，`<audio>` 直接用 Range 流式播放（L 的 `/media` 已经支持 Range）。“预加载成功”按钮也会自然消失 | P2 | 30 min（加播放、拖动、复读回归） |
| P2 | 写作目录 613 ms | 见上表 | 卡片加 `content-visibility:auto; contain-intrinsic-size:160px`（grep 写作卡片类名）；图片缺失时别发请求（F1）| P3 | 30 min |
| P3 | 每次切换左栏都请求 `maintenance/status`，横幅接口每页请求 1–3 次；进卷时 `runtime-mode` 请求两次 | 网络记录 | 本地 2–10 ms，基本无感。如果想清爽一点，可以在 preload 里把维护检查改成直接返回 | P3 | 可选 |
| P4 | `/exam` 用的是自己的 `fetch`，没有超时 | renderer.md §1.2 | 本地不会挂住，不用处理 | — | — |

## 4. “统一美化”：能不能靠一个全局 CSS 搞定

做法：在 `dist/index.html` 原有的 `<link rel="stylesheet" href="./assets/index-*.css">` 后面加一行 `<link rel="stylesheet" href="./localapp-polish.css">`。演示文件在 `./uiaudit/proposal/mac-polish.css`，我用 CDP 注入到运行中的页面验证过，对比图：`1280-90-home-before` 对 `1280-91-home-after-polish`（科普入口消失），`1280-90-exam-before` 对 `1280-91-exam-after-polish`（考号行、“页面状态正常”消失，滚动条变细）。

**适合交给全局 CSS 的：**
1. 界面字体统一用 `-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", sans-serif`。现在大部分组件写的是 `system-ui,-apple-system,…`，在 Mac 上本来就会落到苹方，所以统一的收益主要是那几处写死 `Inter / Noto Sans SC` 的地方。**卷面字体 `--exam-paper-font`（Arial）要保留**，那是仿机考的观感。
2. 滚动条（M2）、焦点环、隐藏本地无意义的元素（A1–A7）、给滚动容器补 `padding-bottom` 来修遮挡（B1、B2、B6）。
3. 少量配色修正：比如把弹窗主按钮的天蓝和绿色改成主题色（C4）。要逐个选择器写，不能一刀切。

**不适合（或者说做不到“一个文件统一”）的：**
- 圆角、阴影、配色**没有设计变量**：CSS 里有 362 个写死的十六进制颜色、141 种 box-shadow、15 种 border-radius、36 种 font-size（11/11.5/12/12.5/13/13.5… px 混着用）。用 `* { border-radius: 8px }` 之类的全局规则会破坏圆形头像、胶囊按钮、题号格子、仿机考的直角输入框。
- 只有标题栏（`--wc-bg/--wc-fg`）和目录主题色有运行时变量，可以利用的变量很少。

**风险：**
1. **加载顺序**：Vite 在进入路由时会把该路由的 CSS（考试页、解析页、写作页）用 `<link>` 追加到 `<head>` 末尾，排在我们的样式表**之后**。同等优先级时它们会赢。所以覆盖规则要么加 `!important`，要么写成 `html body .x` 提高优先级，要么改成在 preload 里用 JS 把我们的 `<style>` 始终挪到 head 最后（用 MutationObserver）。我推荐最后一种，加上少量 `!important`。
2. **作用域属性**：组件样式是 `.x[data-v-4b30a821]` 形式，优先级比单个类名高，覆盖时要多写一层类名，或者加 `!important`。
3. **隐藏 ≠ 删除**：`display:none` 只是看不见，逻辑照样跑。比如退出登录、检查更新的 IPC 还在，快捷键仍然能触发。真正要禁用的（登录、更新、会员上传）应该在源头关掉（L 在主进程里已经关了一部分）。另外，被隐藏的元素如果参与布局计算，可能造成错位，例如底部按钮组少了一个按钮之后，剩下的按钮间距会变。每隐藏一项都要截图回归。
4. **踩坑实例**：我第一版用 `.exam-header__candidate-info > .label:first-child` 只隐藏“考号:”，结果“[你的考号]”还在。最后改成隐藏整个 `.exam-header__candidate-info`。说明选择器要以运行时的 DOM 为准，不能只看 CSS 文件。
5. **只在 Mac 生效的规则**：滚动条之类应该只对 Mac 生效。前端已经根据 `xxggShell.platform` 区分了 `wc-bar--mac`，可以在 preload 里给 `<html>` 加 `data-platform="darwin"`，规则都写在 `[data-platform=darwin]` 下面。
6. **字体回退**：Linux 上验证不了苹方的实际渲染效果（截图用的是 Noto），最终要在 Mac 实机看一遍，尤其是中英混排的基线、粗体字重。

**建议的工作量**：全局 CSS 加一个“保持样式表在最后”的小 JS，覆盖 A1–A7、M2、B1、B2、B6、C4，约 0.5–1 天（含两种窗口尺寸的截图回归）。B3–B5、M1、M3 这类布局和主进程的改动另算 0.5–1 天。

## 5. 没走到 / 没验证的

- **标签**：解析页上没找到“标签”入口。只看到了“写笔记”（rightAnswer 是占位文字时显示）。可能需要有真实答案或者某个设置才会出现，等真实答案到了再看。
- **组卷做题、引导音频**：后端还没实现（F5）。
- **拼写**：没有真实数据，只验证了错误态（F4）。**听写**被登录状态挡住（F2）。
- Mac 实机上的红绿灯位置、苹方字体渲染、真实音频输出的起播延迟，都要等第 7 步实机验收时复核。
- 窗口宽度小于 1280 的情况没测。
