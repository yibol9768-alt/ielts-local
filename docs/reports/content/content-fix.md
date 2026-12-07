# 雅思训练内容勘误与词书配图 v6

**2026-12-07 已完成。** 31 个题包均已串行发布，每包只升一版。CLI 校验覆盖 52,038 个包内文件，断网覆盖安装、学习进度对照及发布后的源站和公网复验均通过。

核对了内容 QA 的 C01–C41，并纳入追加的 EXAM-11、QA-SP-11、W-06、W-07 和词书交接里的 VOC-05～07。C06 的播放逻辑由阅读听力修复块实现，本次用相同题包验证答案跨度和播放起点。

## 逐条勘误

| 编号 | 勘误前 | 勘误后 | 验证 |
| --- | --- | --- | --- |
| C01 | 游客趋势范文写山脉全程游客最少，末项提纲也写“始终最低”。 | 山脉全期增幅最小，2007 年游客最少。提纲、讲解和示例表达同步。 | 逐点复核原图。1987 年湖泊最低，1992 年湖泊和山脉均约 2.5 万。 |
| C02 | 菠萝转写把切丁、罐装写成两条去向，正文写 “diced or canned”。 | 中等菠萝切片、切丁，随后罐装。改了转写、正文、提纲及讲解。 | 沿 B 图中间分支逐箭头核对，检查新包参考正文。 |
| C03 | “Medium-sized fruits are also crowned and peeled”。 | “The crowns are also removed from medium-sized pineapples. The fruit is then peeled …”。 | 对照 B 图 “crown removed” 和新版正文。 |
| C04 | 上图伦敦 2013 年约 £420,000，下图重复列为约 £400,000，图面无口径说明。 | 重绘练习图，上图保留英格兰和伦敦的时间比较，下图只列另外五个地区。新题干、目录卡、转写、提纲、范文和讲解使用同一范围。 | 对照 v2 包内原图和新版图，核对两幅图各柱及范文数据。 |
| C05 | 原稿及录音是 “by infants”，逐词稿为 “by inference”，译为“基于推断的面部识别”。 | 逐词、句级和段级统一为 “by infants”。词级 108.58–109.28 秒，译作“我打算研究婴儿如何识别面孔”。 | 离线 Whisper 转写、原音波形和新包时间轴互查。第 25 句及答案 `scientific journals` 保持一致。 |
| C06 | 启用复读时只播定位范围首句。 | 阅读听力块接入整段复读和逐句定位。本块检查已有区间及实际答案句。 | Renting Q2 24–26，号码在 25–26。Getaway Q6 38–40，六晚在 40。RDA Q16 24–25，筹款在 25。Local Walks Q10 63–64，下车地点在 64。 |
| C07 | `barely enough funds` 译成“几乎没有足够的资金”。 | “政府的资金勉强够维持现有的公共交通网络。” | 对照现有英文和四册同 ID 条目，原音仍对应原英文。 |
| C08 | `flock` 名词仅列“鸟群；人群”。 | “（鸟、羊等的）群；（比喻）一群人”。 | 核对两册同 ID 词条首义与 “A flock of sheep” 同义项。 |
| C09 | 解析泛称猫头鹰，未指明 “This bird” 属于哪一种。 | 指明是前句的笑枭，题干问的是 morepork，全文没有详研该鸟的说法。 | 对照 A 段及新版解析，答案仍是 `NOT GIVEN`。 |
| C10 | 解析让考生“填单位词”。 | 写清填 `29 centimetres`，一个数字和一个词，并说明美式拼法。 | 对照第 6 句和答案表，两种拼写逐字节保留。 |
| C11 | “Australasian division” 译作“澳大利亚分部”。 | “澳大拉西亚分部”，保留悉尼总部和 `headquarters` 提示。 | 对照第 24 句、原译文和新版解析。 |
| C12 | 洞熊头骨被放在“一处石板上”。 | “一个洞熊头骨被摆在一间洞室中央的石板上”。 | 与第 18 句及 Q8 的 `prominent position` 互查。 |
| C13 | “根据多瑙河附近发现的牙齿 DNA 分析”修饰关系含混。 | “对在多瑙河附近发现的洞熊牙齿进行 DNA 分析后，研究者发现洞熊开始迁离原有领地。” | 核对第 36 句及 Q12 答案 `teeth`。 |
| C14 | “照片得到的回答比语音更准确”。 | “与听录音相比，受试者看照片时判断得更准确。” | 比对第 3 句和对应译文键。 |
| C15 | 41–42 的中文“我们依赖……只有 7% 取决于所说的词”断裂。 | 第 41 句说明“我们不确定对方的感受或不确定自己有多喜欢对方的情形”，第 42 句接“在这种情况下，我们作判断时只有 7% 依赖对方说出的词语”。 | 按两行读取，核对上下文条件、比例和原有定位键。 |
| C16 | `habit-forming drugs` 译作“会形成习惯的药物”。 | “越看就越想看，这与使用成瘾性药物的体验相似。” | 对照第 18 句。 |
| C17 | 第 42–43 句在 “Tannis M.” 中断。 | 合并完整姓名所在句，重编后续句号、译文键和题目范围。Q22 解析列出完整姓名，定位为 42–43。 | 检查新索引连续，逐条核对题目定位和译文英文哈希。 |
| C18 | `typed` 译为“用打字机打出来”，解析说“必须打印”。 | “必须打字提交”。同步第 56、58 句和 Q27 主解析。 | 对照录音讲稿和 B 选项的 `typed`。 |
| C19 | “People' noses can not detect …”。 | “People's noses are not good at detecting the [32] of an odour.” | 比对表格第 32 空和原音 `aren't well equipped`，空格和答案 `source` 保留。 |
| C20 | 解析称录音明说“那里”举办艺术展。 | 标出 A 是根据图书馆和艺术展两段连续信息推断。干扰项也按该推断解释。 | 离线 Whisper 复听 29–31 句，录音与原讲稿一致，答案 A 无变化。 |
| C21 | 选项 C “a number of single bedroom”。 | “a number of single bedrooms”。 | 核对卷面两个选项文本字段和其解析，A 保持。 |
| C22 | 首组标题 “McGrady Falls Trai”。 | “McGrady Falls Trail”。 | 对照同卷 Q7–10 标题及首组表格。 |
| C23 | 广告范文讲解保留 326 词旧稿的删改笔记。 | 用当前范文里的化妆品／健身广告、超市折扣和品牌辨识讲解让步与主论证。 | 逐例对照现有 292 词正文。 |
| C24 | 全球语言范文讲解保留 339 词旧稿的删改笔记。 | 讲解学习便利、技术语言的表达、推行成本和辅助语的论证边界。 | 对照现有 302 词正文，指出文化论据成立的具体条件。 |
| C25 | 提纲把电力分配放到第 4 段，讲解把气化主要归入第 3 段。 | 第 2 段写开采至气化，第 3 段写冷却、发电和分配，第 4 段回顾主线与副产物。 | 逐段对照范文和原流程图。 |
| C26 | 菠萝讲解称约 185 词，旧范文计为 171 词。 | 移除讲解中的手写字数，由打包校验的同一分词规则产生新版 177 词。 | 用 `validate_essay` 验证随包字数并复核新正文。 |
| C27 | 口语正文与词汇卡使用 “listened them out”。 | 更新为 “heard them out”，附 `hear someone out` 搭配用法，重做长答 MP3。 | 检查正文、词汇命中及离线转写。 |
| C28 | 用工坊会员费低来反驳周边房价会上涨。 | 用改造后同街租金两年持平作例子，提示比较邻街租金、房价相关条件，重做示范 MP3。 | 核对问题与示范的新证据，检查词汇卡并离线转写。 |
| C29 | `narrow and transactional` 译成“范围有限且带有交易性质”。 | “依赖范围有限，往来只针对眼前的事”。 | 核对车站问路及新版口语词汇释义。 |
| C30 | `beard` 动词义列常考，例句用生硬的委员会用法。 | 保留名词常考。动词标罕用，用解释性例句示范 `confront`，撤去该义的常考干扰组和生僻搭配。 | 核对两册义项、词汇卡和例句。 |
| C31 | 用 “the catching virus” 和 “her catching enthusiasm” 示范。 | “The illness is catching.” 和 “Her enthusiasm was catching.”，同改搭配卡。 | 核对三册例句和表语用法，保留 `contagious` 和 `infectious` 辨析。 |
| C32 | `verbal` 首义三个干扰项都是垂直方向。 | “垂直的／草药的／短暂的”。 | 核对四册同 ID 干扰组的差异。 |
| C33 | `difficulty` 干扰含 “in difficulty”，直接露出答案。 | 改用 `diffident`。 | 查本机词典，检查三个独立词形，验证全词泄漏和归一去重条件。 |
| C34 | `indemnity` 干扰词拼成 `idemnify`。 | 改用 `enmity`。 | 查本机词典，复核三册及形近选项独立性。 |
| C35 | 把 “transfuse curiosity into students” 当作常考搭配。 | “输血”继续常考，比喻义标罕用，教学表达改示范 `instil curiosity in students`。 | 核对两个词书的词义、例句、搭配及干扰项。 |
| C36 | `question time` 和 `question-time` 重复，另有 `question file`。 | `questioner`、`questionable`、`questioning`。 | 查本机词典，按大小写、空格和连字符归一后检查三个词形。 |
| C37 | `mathematic` 被作常考词，正文与搭配均沿用。 | 改为 `mathematical`，同步音标、两条英式例句音频、英美词面音频、搭配和联想。两册保留原 ID。 | 核对正文、匹配词形和音频。按原 ID 验证升级前后学习状态。 |
| C38 | 词头、词元和例句匹配字段为小写 `forbes`。 | 三册都统一为 `Forbes`。 | 核对词卡和拼写答案取用的词头字段。答题输入的大小写兼容规则沿用。 |
| C39 | Getaway Tours 两组说明是 “ONE WORD AND/ ORA NUMBER”。 | 两组都是 “ONE WORD AND/OR A NUMBER”。 | 分别检查 Q1–5、Q6–10 组。 |
| C40 | 第 27–30 题的共享选项 E 和重复选项写 “words meanings”。 | 都改成 “the meanings of words”。 | 核对共享组和四道题的两个选项文本字段。 |
| C41 | 仅有动词义的 `insert` 英美音均重读首音节。 | 按动词第二音节重读重合成两段，同步词卡英式音标。 | Kokoro 同音色对照。新版与两地动词控制样本的波形归一相关系数均超过 0.97，旧版则更接近名词控制样本。另检查五个其他变重音同形词。 |
| EXAM-11 | Australia Holiday Q2 让考生用 18 日 Outback 行程的口误纠正确定到达月份。 | 根据 “we arrive in Sydney on the fifteenth of April” 填 `April`。指出 18 日属于另一段行程，定位落到第 22 句。 | 对照讲稿、答案表和复盘解析，旧作答仍判对。 |
| QA-SP-11 | 歌曲回忆 Q2 示范与词汇卡写 “that rack becomes ours”。 | 两处改为 “that track becomes ours”，更新草稿、审核稿和示范朗读。 | 新 MP3 离线转写完整读出 “that track becomes ours”。 |
| W-06 | Household Spending 题干和目录卡写 “The charts below shows”。 | 统一改为 “The charts below show”。 | 核对卷面及目录卡的两处副本。 |
| W-07 | Global Building Trends 题干和目录卡写 “but today, world are becoming …”。 | 统一改为 “but today, buildings around the world are becoming …”。 | 核对卷面及目录卡的两处副本。 |
| VOC-05 | `detail` 名词例句用 `detailed`，`stereo` 形容词例句用 `in stereo`，`Indian` 名词例句用 `Indian professionals`。 | 分别改用 `every detail`、`stereo sound`、`an Indian`，配上新译文和 Kokoro 例句朗读。完整对照见下表。 | 核对义项、`matchedForm` 和全部收录副本，解码随包新音频。 |
| VOC-06 | `refreshment` 译文把“学习数小时后”译为“为几小时的学习”，`Cambridge` 译文语序生硬。 | “学习数小时后，到户外散一会儿步让人恢复了精神”和“在申请英国的大学之前，她曾在剑桥学习了一个夏天”。 | 中英逐项对照，英文及其原有媒体引用一致。 |
| VOC-07 | `scarcely`、`drawback`、`outstrip` 配图无法提示词义。 | 改为无图，并从题包移除三张素材。 | 对照旧图、新版词卡和撤图宫格。 |

### VOC-05 例句原文对照

| 词条 | 勘误前 | 勘误后 |
| --- | --- | --- |
| `detail` 名词 | The report provides a detailed analysis of the main causes of traffic congestion. 该报告详细分析了交通拥堵的主要原因。 | Please check every detail of the contract before you sign it. 签合同之前，请仔细核对合同的每一个细节。 |
| `stereo` 形容词 | The concert was recorded in stereo to create a more immersive sound. 音乐会以立体声录制，以营造更沉浸的声音效果。 | Most modern headphones are designed to deliver clear stereo sound. 大多数现代耳机都能提供清晰的立体声效果。 |
| `Indian` 名词 | Many Indian professionals work in the technology sector abroad. 许多印度专业人士在国外的科技行业工作。 | As an Indian living in London, he often cooks curry for his British friends. 作为一个住在伦敦的印度人，他经常给英国朋友做咖喱。 |

## 编辑取舍

- C04 的两幅原图没有说明伦敦数据为何不同。练习图保留上图唯一伦敦柱，并依据原图可读取的约数重绘其余柱。新版下图只比较另外五个地区。未访问原平台。
- C20 保留原录音和讲稿，解析说明 A 依据语境推断。C15 保留既有两行英文编号，重写各行译文。
- C37 保留原 `mathematic` 条目的学习 ID。学术核心册原本已有一个独立的 `mathematical` 条目，两套既有学习记录继续按各自 ID 保留。
- QA-SP-11 按原 QA 和旧包实文将 `rack` 改为 `track`。续做简报里的箭头方向与原 QA 相反。
- 形近干扰词的词典、全词泄漏和归一去重检查用于这批修正数据。C06 之外的勘误均为题包数据，应用源码未改动。

## 构建与数据验收

- 从源站当前版重建全部 31 包。阅读 5 包、听力 6 包均由 v1 升 v2，写作 2 包及口语 Part 2&3 由 v2 升 v3，三册雅思词书由 v5 升 v6，其余 14 册词书由 v4 升 v5。逐包执行 `node localapp/pack/cli.mjs verify`，共 52,038 个文件通过。数据对照还核对了最终候选 SHA-256、阅读与听力的原答案键、内容 ID、听力时间轴和翻译哈希。见 重建日志（`.qa/content-fix/rebuild-resume.log`）、版本和校验清单（`.qa/content-fix/build-records.json`）、数据验收日志（`.qa/content-fix/verify-data-resume.log`）。
- 17 册词书共更新 50 个词条副本。VOC-05 核对 8 个副本及新英式朗读，VOC-06 核对 6 个副本的译文和原音引用，VOC-07 核对 3 个图片引用及文件均已移除。交接列明 10 个副本，其余 7 个相同 ID 的跨册副本一并更新。见 Kokoro 音频日志（`.qa/content-fix/vocab-cpu-final.log`）。
- 核对 4,600 张原图的 SHA-256 和 OCR 记录。连续至少 4 个英文字母、置信度至少 0.5 的图共 14 张。加上三条指定撤图、8 条词义筛查、11 条画面复核和 VOC-07 的 3 条，按词条去重共撤 38 张，余 4,562 张。核心册撤 14 张，进阶册和拔高册各撤 12 张。见 撤图宫格（`vocab/review/images-v6-removed.png`）、撤图清单（`vocab/review/images-v6-removed.json`）、OCR 日志（`vocab/work/writing-vocab/v6/ocr-content-fix.log`）。
- 本机离线 Whisper 分别从三段新版口语示范转写出 `heard them out`、`rents on the same street` 和 `that track becomes ours`。见 转写日志（`.qa/content-fix/speaking-asr.log`）。

## 断网升级验收

- 无头 Electron 运行于仅有 `lo` 的网络命名空间。先导入旧版并写入练习状态，再用正常题包导入接口覆盖安装 31 个最终候选。升级前后的 FSRS 学习卡、17 册词书的复习日志、生词本、打卡、学习设置、口语练习标记、14 次读听作答、8 篇写作交卷和一道复盘笔记逐字段一致。验收脚本以状态码 0 退出。原 450 秒外层看门狗在导入耗时超出预计时暂停，验收进程成功退出后恢复，因此外层命令返回 124。见 完整运行和退出状态（`.qa/content-fix/verify-electron-resume.log`）。
- 在页面核对 C05 的 `infants` 和译文、C06 的四个多句复读范围与答案起点、EXAM-11 的悉尼到达月份解析，以及八题写作勘误。见 C05 听力稿（`.qa/content-fix/shots/C05-infants.png`）、C06 整段复读（`.qa/content-fix/shots/C06-listening-range.png`）、EXAM-11 解析（`.qa/content-fix/shots/EXAM-11-sydney.png`）、W-06 题干（`.qa/content-fix/shots/writing-2072964794630602753.png`）、W-07 题干（`.qa/content-fix/shots/writing-2072958321338941442.png`）。
- 逐条打开 `rendezvous`、`jumble`、`naked`、`scarcely`、`drawback`、`outstrip` 词卡，页面均无配图。打开五条补充例句、译文和相关词卡，核对页面文案。见 detail 例句（`.qa/content-fix/shots/vocab-detail.png`）、Cambridge 译文（`.qa/content-fix/shots/vocab-Cambridge.png`）、scarcely 无图（`.qa/content-fix/shots/vocab-scarcely-no-image.png`）。
- 在页面打开 C27、C28、C29 和 QA-SP-11 的对应口语题项，校验文字及本地音频 `Range 206`。QA-SP-11 的示范正文、好用表达和导出预览都显示 `that track becomes ours`。见 口语示范（`.qa/content-fix/shots/p2-song-memory.png`）、导出预览（`.qa/content-fix/shots/QA-SP-11-export-preview.png`）。

## 发布校验

首包发布为 v2 后，发布器将专辑名规范为“听力 · 全年高频”、分组名规范为“题库”，原先的清单全等检查因此中止。随后使用发布器现有的显示字段规则算出预期值，逐字节核对变化文件，同时核对清单中其余文件的 SHA-256。首包复验通过后沿用 v2。接续发布时遇到阅读包的旧描述为空，改为省略可选的 `--description` 参数，保留目录中的空描述，再从停点续发。见 发布日志（`.qa/content-fix/release-resume.log`）。

发布进程曾收到终止信号。核对目录和已发布包的 SHA-256 后，从下一包继续。31 包均以原目录版本为基线加一，名称、分类、简介和访问级别与旧目录一致。源站留存这 31 个包的上一版供回退。发布器轮换前另以硬链接归档 20 个更旧的包。见 旧包归档目录（`.qa/content-fix/prior-releases`）。

- 18 个公开包的发布文件与断网验收候选逐字节一致。13 个访问码包按发布器规则统一显示字段，应用读包时使用同一套规则。核对了所有变动文件的预期显示内容与其余文件哈希，确保发布包中的题干、答案、定位和媒体与验收数据一致。
- 源站 31 个新包均通过完整下载 `200`、目录 SHA-256 校验和 `Range 206`，共下载 3,231,135,657 字节。31 个上一版均通过 `HEAD 200` 和大小核对，13 个访问码包的匿名下载均返回 `401`。见 源站验收日志（`.qa/content-fix/verify-origin-resume.log`）。
- 公网入口对 Python HTTP 客户端返回 Cloudflare `403/1010`。改用部署手册中的 curl 后，健康检查和公开目录通过，18 个公开包的目录版本、哈希及 `Range 206` 与源站一致，13 个访问码包未出现在匿名目录，匿名 `HEAD` 均返回 `401`。见 公网验收日志（`.qa/content-fix/verify-edge-resume.log`）。

| 包 ID | 发布版本 | 访问 |
| --- | --- | --- |
| `listening-yearly-high-01` | v1 → v2 | 访问码 |
| `listening-yearly-high-04` | v1 → v2 | 访问码 |
| `listening-yearly-high-06` | v1 → v2 | 访问码 |
| `listening-yearly-high-07` | v1 → v2 | 访问码 |
| `listening-yearly-high-08` | v1 → v2 | 访问码 |
| `listening-yearly-high-09` | v1 → v2 | 访问码 |
| `reading-dec-high` | v1 → v2 | 访问码 |
| `reading-dec-mid` | v1 → v2 | 访问码 |
| `reading-extra` | v1 → v2 | 访问码 |
| `reading-nov-high` | v1 → v2 | 访问码 |
| `reading-nov-mid` | v1 → v2 | 访问码 |
| `vocab-ielts-advanced` | v5 → v6 | 公开 |
| `vocab-ielts-core` | v5 → v6 | 公开 |
| `vocab-ielts-intermediate` | v5 → v6 | 公开 |
| `vocab-nawl` | v4 → v5 | 公开 |
| `vocab-ngsl` | v4 → v5 | 公开 |
| `vocab-topic-culture` | v4 → v5 | 公开 |
| `vocab-topic-daily` | v4 → v5 | 公开 |
| `vocab-topic-education` | v4 → v5 | 公开 |
| `vocab-topic-food` | v4 → v5 | 公开 |
| `vocab-topic-health` | v4 → v5 | 公开 |
| `vocab-topic-media` | v4 → v5 | 公开 |
| `vocab-topic-nature` | v4 → v5 | 公开 |
| `vocab-topic-science` | v4 → v5 | 公开 |
| `vocab-topic-society` | v4 → v5 | 公开 |
| `vocab-topic-technology` | v4 → v5 | 公开 |
| `vocab-topic-transport` | v4 → v5 | 公开 |
| `vocab-topic-work` | v4 → v5 | 公开 |
| `writing-task1` | v2 → v3 | 访问码 |
| `writing-task2` | v2 → v3 | 访问码 |
| `speaking-part2-3` | v2 → v3 | 公开 |

勘误、配图、重建、验证和发布均已验收。本轮未调用 DeepSeek 或题库 AI 接口。

## 复验命令

本轮在 `.` 执行以下命令。候选构建使用发布前的目录与包版本，断网验收和数据比对使用留存的旧包。发布入口持有 `bankserver/.publish.lock`，先检查全部候选的基础版本和 SHA-256，再逐包调用 `bankserver/publish.mjs`。

```bash
systemd-run --user --scope -p MemoryMax=6G python3 -u speaking/release.py 3 --part 2
systemd-run --user --scope -p MemoryMax=6G python3 -u .qa/content-fix/build.py
systemd-run --user --scope -p MemoryMax=6G python3 -u .qa/content-fix/verify-data.py
systemd-run --user --scope -p MemoryMax=6G unshare -Urn bash -c 'ip link set lo up && node .qa/content-fix/verify-electron.mjs'
systemd-run --user --scope -p MemoryMax=6G python3 -u .qa/content-fix/publish.py release
systemd-run --user --scope -p MemoryMax=6G python3 -u .qa/content-fix/publish.py verify
systemd-run --user --scope -p MemoryMax=6G python3 -u .qa/content-fix/publish.py verify-edge
```
