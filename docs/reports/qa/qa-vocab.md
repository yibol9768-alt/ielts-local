# 雅思训练 · 背单词巡检

2026-12-06（测试机本地时间）。共复现 **11 项问题**，其中 **P1 5 项、P2 6 项**。本轮未遇到 P0。优先修复错词记录、拼写结算和词条内容，它们直接影响复习与学习反馈。

## 环境与覆盖

- 用当前前端源码构建独立的 Linux 无头 Electron 副本，连接本机真实题库服务 `127.0.0.1:18780`。使用 `.qa/vocab/cfg`、CDP `39205` 和 3 GiB 限制的独立 scope。共享的应用后端端口已有其他实例占用，最终使用独占的 `39215`，仅在本次 CDP 渲染会话内放行固定端口的 CSP 限制。应用代码与原题包保持原样。
- 在 1440×900 和 1280×720 查看浅色、深色首页，并在两个尺寸查看学习题面或详情、单词本及统计。四本词书均在下载中心安装并启用。雅思核心、进阶、拔高均为 v5，各 1,680 词，食物话题书为 v4，共 271 词。另装阅读 12 月高频作划词用例。三级词书安装（`.qa/vocab/shots/01-install.png`） · 话题书安装（`.qa/vocab/shots/01-topic-install.png`） · 1440 浅色（`.qa/vocab/shots/02-home-light-1440.png`） · 1440 深色（`.qa/vocab/shots/28-home-dark-1440.png`） · 1280 浅色（`.qa/vocab/shots/29-home-light-1280.png`） · 1280 深色（`.qa/vocab/shots/16-home-dark-1280.png`）
- 访问码由脚本从本机读取，仅写入测试配置。词汇巡检未发起 AI 推理。无头环境验证了音频文件、解码和播放请求，听感与音色准确性未做人工听辨。到期测试把本测试渲染器的时钟前移 11 分钟，系统时钟和现有卡片的到期字段均未手工修改。

## 问题

| 编号 | 严重度 | 页面 | 复现步骤 | 实际与期望 | 截图 | 怀疑原因与涉及文件 |
|---|---|---|---|---|---|---|
| VOC-01 | P1 | 新学结算 → 错词本 | 核心册一组中，`on` 的看词选义答错一次，其他题答对并自评「认识」。`in` 全部答对但自评「不认识」。完成后进入错词本。 | 实际结算显示 `on` 错 1 次、`in` 全对。错词本只收录 `in` 且标错 1 次，漏掉 `on`。期望收录实际错答，并区分自评生疏与客观答错。 | 结算（`.qa/vocab/shots/09-group-end.png`） · 错词本（`.qa/vocab/shots/10-wrong-list.png`） | `VocabStudy.vue:151` 将错题数折算成 FSRS 评分。 `fsrs.ts` 在评分 1 时增加 `wrong`，`store.ts` 再按该值筛错词，混用了记忆评分和答题记录。 |
| VOC-02 | P1 | 拼写 → 结算 | 拼写 `as` 时提交 `zz`，看到「错了 1 次」，利用提示改成正确答案并完成。 | 实际该词显示「全对」，错输未参与结算。期望显示「提示后答对」或标明错输次数，正确率注明采用首答或最终答对口径。 | 拼写反馈（`.qa/vocab/shots/07-spelling-hint.png`） · 结算（`.qa/vocab/shots/09-group-end.png`） | `VocabStudy.vue:134` 前两次错误只更新 `spellTries`，改对后 `judge(true)` 只留下正确结果。 |
| VOC-03 | P1 | 单词首页 → 已掌握 | 学完一组并斩掉 `say`，从单词首页点击「已掌握」。 | 实际首页显示 1 个已掌握，入口却打开含 1,680 词的当前词书，第一行 `on` 为「学习中」。期望入口展示与数字一致的已掌握列表。 | 点击后的列表（`.qa/vocab/shots/11-mastered-opens-all.png`） | `VocabHome.vue:124` 把入口直接连到 `tab=book`，`VocabWords.vue` 无对应掌握筛选。 |
| VOC-04 | P1 | 单词首页查词 → 单词本 | 在首页查词输入 `on`，按 Enter 进入结果，再点输入框清除按钮。 | 实际搜索结果清空后显示「0 词／没有词」，四个标签均未选中。期望清除后回到词书的正常列表。 | 搜索有结果（`.qa/vocab/shots/12-search-from-home.png`） · 清除后（`.qa/vocab/shots/13-search-clear.png`） | `VocabWords.vue:15` 将带 `q` 入口初始化为 `search`，清除按钮只清空输入，结果计算仍停在搜索分支。 |
| VOC-05 | P1 | 单词本 · 例句 | 分别搜索 `detail`、`stereo`、`Indian`，对照词性与例句。 | 实际 `detail` 的名词例句用的是形容词 `detailed analysis`，`stereo` 的形容词例句用的是名词短语 `in stereo`，`Indian` 的名词例句用的是形容词 `Indian professionals`。期望各例句的目标词及用法符合所标记的义项。 | detail（`.qa/vocab/shots/31-content-detail.png`） · stereo（`.qa/vocab/shots/31-content-stereo.png`） · Indian（`.qa/vocab/shots/31-content-indian.png`） | 核心、进阶 v5 的 `content/vocab/entries.json` 中，`examples[].senseIndex` 与句中用法不一致。 |
| VOC-06 | P2 | 单词本 · 双语例句 | 搜索 `refreshment`、`Cambridge`，阅读例句译文。 | 实际 `after hours of study` 被译进「为几小时的学习带来了惬意的提神」，弱化了学习后恢复精力的先后关系。`Cambridge` 的「在剑桥度过了一个夏天学习」语序生硬。期望分别译为「学习数小时后，到户外散一会儿步让人恢复了精神」和「她曾在剑桥学习了一个夏天」。 | refreshment（`.qa/vocab/shots/31-content-refreshment.png`） · Cambridge（`.qa/vocab/shots/31-content-cambridge.png`） | 食物 v4、拔高 v5 的 `content/vocab/entries.json` 中 `examples[].zh`。 |
| VOC-07 | P2 | 单词本 · 配图 | 查看 `scarcely`、`drawback`、`outstrip` 详情卡的插图和首义。 | 实际分别为桌椅、站台式场景和店面，缺少「几乎没有」「不利之处」「一方超过另一方」的清晰线索。期望替换成可辨认的场景，或让这些词采用无图题面。 | 三词插图原图，编号 19、27、32（`.qa/vocab/shots/30-sample-images-2.png`） · scarcely（`.qa/vocab/shots/31-content-scarcely.png`） · drawback（`.qa/vocab/shots/31-content-drawback.png`） · outstrip（`.qa/vocab/shots/31-content-outstrip.png`） | 进阶、拔高 v5 的 `imageRef` 指向概念表达较弱的生成图。 |
| VOC-08 | P2 | 单词首页 · 今日计划 | 设每日 5 个新词，学满并打卡，让一张短间隔卡片到期，或恢复已斩词后回首页。 | 实际标题仍为「今天的任务完成了」，同一卡片显示 2 待复习和「复习 2」。期望保留打卡记录，同时让任务标题反映当前队列。 | 到期后的首页（`.qa/vocab/shots/20-due-dark-1280.png`） | `VocabHome.vue:62` 用当日打卡状态覆盖当前计划的完成状态。 |
| VOC-09 | P2 | 学习页 · 英美发音 | 在学习设置保留英音，开始学习并在顶栏选美音，重载同一学习页。 | 实际美音立即选中并请求对应音频，重载后回到英音。期望保存与学习设置同名的发音偏好，或标注本次学习临时生效。 | 选美音（`.qa/vocab/shots/26-accent-before-reload-dark-1280.png`） · 重载（`.qa/vocab/shots/27-accent-after-reload-dark-1280.png`） | `VocabStudy.vue:196` 只修改内存设置，`VocabHome.vue:132` 的设置入口会调用 `saveSettings()`。 |
| VOC-10 | P2 | Linux 学习页顶栏 | 在 1440×900 浅色进入新学，在 1280×720 深色进入错词练习。 | 实际红黄绿圆点盖住左上角退出图标和标题首字。圆点区域横向 20–72 px，退出按钮为 16–44 px，标题从 58 px 开始。期望 Linux 隐藏这组占位圆点，退出和标题完整显示。 | 浅色（`.qa/vocab/shots/05-card-light-1440.png`） · 深色（`.qa/vocab/shots/19-wrong-mode-dark-1280.png`） | `styles/base.css:131` 全局设 `.fake-lights` 为 `display:flex`。本次构建中覆盖了 `App.vue` 的默认隐藏规则。 `VocabStudy.vue` 在 Linux 按零宽度保留位布局。 |
| VOC-11 | P2 | 新学结算 · 组内进度 | 完成当组所有作答，看到「第 1 组完成」。 | 实际顶部进度为 30/31，进度条仍差一格。期望结算时进度满格，题目总数不计结算步骤。 | 已完成但进度 30/31（`.qa/vocab/shots/09-group-end.png`） | `VocabStudy.vue:46` 把 `groupEnd` 加入步骤，`s.total` 用整个步骤数组长度，进度分子仍为当前索引。 |

## 确认正常

- 四本词书下载、校验、安装与选书成功。完成核心册 5 词后，进阶与拔高各显示 0/1,680，食物显示 0/271，切回核心恢复 5/1,680。每日新词由 20 调到 5、复习上限由 200 调到 180，设置重载后仍在。新学额度按当天合计。 设置（`.qa/vocab/shots/17-settings-dark-1280.png`）
- 一组走完看图选义、详情卡自评、听音选义、看义选词、例句填空和拼写。答错选义后可查看详情，拼写试错后会提示字母，改对后能继续。首页出现 5/5 和连续打卡 1 天，近 7 天柱图、正确率与遗忘曲线均有结果。 看图选义（`.qa/vocab/shots/03-meaning-light-1440.png`） · 听音选义（`.qa/vocab/shots/06-type-listen.png`） · 看义选词（`.qa/vocab/shots/06-type-word.png`） · 例句填空（`.qa/vocab/shots/06-type-cloze.png`） · 拼写（`.qa/vocab/shots/06-type-spell.png`） · 统计（`.qa/vocab/shots/18-stats-dark-1280.png`）
- 发音按钮触发了 `on` 的英、美两个不同 MP3，以及第一个例句 MP3 的本机媒体请求，均返回 206。这三个完整文件也以 FFmpeg 解码通过。听音题能点击慢速及重新播放。 详情卡（`.qa/vocab/shots/05-card-light-1440.png`） · 听音题（`.qa/vocab/shots/06-type-listen.png`）
- 已斩词可在「已斩」列表恢复。恢复的 `say` 和按 FSRS 短间隔到期的 `in` 一起进入「复习 2」。答完两题后，`in` 复习次数由 1 到 2、下次日期推至次日，`say` 由 0 到 1、下次日期推至约 7 天后。错词练习入口可打开对应题面。 已斩（`.qa/vocab/shots/15-killed.png`） · 复习题（`.qa/vocab/shots/21-review-dark-1280.png`） · 复习结算（`.qa/vocab/shots/22-review-end-dark-1280.png`） · 错词练习（`.qa/vocab/shots/19-wrong-mode-dark-1280.png`）
- 阅读《The History of Tea V2》中划词查到 `history` 并收藏。未命中词书的 `accordance` 可按原词收藏。两个条目在生词本均保留题目来源。 命中（`.qa/vocab/shots/23-add-from-exam.png`） · 未命中（`.qa/vocab/shots/24-add-unknown-from-exam.png`） · 生词本来源（`.qa/vocab/shots/25-star-source-dark-1280.png`）

## 50 词抽检

按四册内部顺序分层等距抽样，核对 50 个不同词条的词性、中文义项和 108 条双语例句。配图组有 32 张，全部从本机应用的媒体接口成功读取并目视检查。无图组有 18 词。32 张图内未见清晰可读的单词或明显不适宜的内容，弱相关图见 VOC-07。食物话题书无自带 `imageRef`，抽样按无图验收。 图集 1（`.qa/vocab/shots/30-sample-images-1.png`） · 图集 2（`.qa/vocab/shots/30-sample-images-2.png`） · 无图详情示例（`.qa/vocab/shots/32-topic-word-light-1280.png`）

| 词书 | 有图样本 | 无图样本 | 复核结果 |
|---|---|---|---|
| 核心 v5 · 14 词 | level, church, garden, insurance, confidence, literature, signal, numerous, athlete, educational, distant, mobile | detail, killer | `detail` 名词例句词性错配。其余样本未见可确认的义项或例句错误。 |
| 进阶 v5 · 12 词 | lemon, swimming, duration, toll, scarcely, dentist, stereo, Indian, trumpet, maternal | prejudice, activate | `stereo`、`Indian` 例句词性错配。`scarcely` 配图辨识度低。 |
| 拔高 v5 · 12 词 | drawback, barren, grit, purge, inert, outstrip, dropout, Cambridge, brothers, professions | tempo, contacts | `drawback`、`outstrip` 配图辨识度低。`Cambridge` 译文语序生硬。 |
| 食物 v4 · 12 词 | — | variety, ethnic, bitter, salad, exotic, waiter, graze, livestock, grease, refreshment, soluble, farms | `refreshment` 第二例译文没有清楚表达学习之后恢复精力。其余样本未见可确认的义项或例句错误。 |

## 建议修复清单

1. **P1 · VOC-01、02**　让客观错答、自评、提示后答对各自入账，统一结算、错词本和正确率口径。
2. **P1 · VOC-03、04**　让已掌握卡片打开对应筛选，清除查词时恢复有效标签和词书列表。
3. **P1 · VOC-05**　修正三个例句的词性与义项归属，发布前复核同类派生词、名词短语和修饰语。
4. **P2 · VOC-08～11**　修正当日到期提示、发音偏好、Linux 顶栏和完成态进度。
5. **P2 · VOC-06、07**　校译有误或生硬的双语例句，替换或撤下缺乏明确词义线索的配图。
