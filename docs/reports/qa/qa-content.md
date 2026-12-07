# 雅思训练内容质量抽检

本次核对了阅读 30 题、听力 30 题、写作范文 15 篇、口语示范 20 条和词书 100 词，并检查了 80 张 Part 2 题卡与 320 道 Part 3 追问的主题关联。共记录 41 项问题，其中 P1 9 项、P2 32 项。P1 影响答案、题意、原文证据或示范的准确性，P2 为用语、讲解或学习材料质量问题。

## 范围与复现

- 阅读从 5 个 v1 正式题包各抽 2 篇，每篇分题号区间各取 1 题。听力覆盖全年高频 9 个 v1 分卷，共 10 篇，每篇抽 3 题。逐题核对题干、答案键、主解析、定位句和相邻译文。听力另外用当前包内 MP3 按词级时间戳截取对应片段，再用本机离线 Whisper 转写对照。
- 写作按单元 ID 排序分散取样。Task 1 v2 抽 8 篇，对照包内原图核对趋势、数值和流程。Task 2 v2 抽 7 篇，核对题意、立场、论证和讲解。分数标签仅记录包内标注。
- 口语抽 Part 1 v3 的 6 条，以及 Part 2&3 v2 的 7 条长答和 7 条追问示范。对照题目、示范、提示和词汇，另逐张核对 80 组题卡与 4 条追问的主题关联。抽样所用`bankserver/packs` 下的两份口语包，与 `speaking/out/v3`、`speaking/out/v2` 对应本地成品的 manifest 和话题 JSON 一致。
- 词书在 10 册中各抽 10 个互不重复的词。检查 159 个义项、216 条双语例句、153 组干扰项，并对照 `vocab/out/v4` 同 ID 条目。实际抽检包来自 `bankserver/packs`，三册雅思分级词书为 v5，其余七册为 v4。100 词的释义、例句正文和干扰项与 `vocab/out/v4` 对应条目一致。
- 本次按专项简报直接核验内容文件，CDP 为 0。没有进行 Electron 分辨率或主题走查，没有调用题库 AI，也没有访问原平台。题包、源码、用户数据均保持原样。图证来自包内原图，JSON 类问题可按下表定位复现。

题包相对路径为 `bankserver/packs/<包名>/<版本>.ieltspack`。R/L 行沿附录的包名和单元 ID 打开 `content/units/<单元>.json` 与 `answers/<单元>.json`，译文位于 `content/translations/<partId>.json`。句子索引按包内零基 `sentence_index`。W 行定位到 `content/writing/units/<单元>.json` 的 `parts[0]`。S 行定位到 `content/speaking/topics.json` 中对应话题及题目 ID。V 行定位到对应词书的 `content/vocab/entries.json`，使用附录的词面或表内词条 ID。

## 问题明细

| 编号 | 严重度 | 页面 | 复现步骤和原文位置 | 实际与期望 / 建议改法 | 截图路径 | 涉及字段或文件 |
| --- | --- | --- | --- | --- | --- | --- |
| C01 | P1 | 写作 · 游客数量趋势 | W02，查看 1987 和 1992 点位，再读范文概述末句和中文提纲末项。 | 范文称山脉游客 “the fewest visitors throughout”，提纲也称“山脉始终最低”。1987 年湖泊约 10,000，山脉约 20,000，1992 年两线约在 25,000 附近。可改为 “The mountains showed the smallest overall rise and had the fewest visitors at the end.” 同步修订提纲和讲解。 | `.qa/content/shots/W02-2075220290469167105.png` | `reference.modelEssays[0].text`、`outlineZh` |
| C02 | P1 | 写作 · 菠萝种植与加工 | W07，查看 B 图中间分支，从切片沿箭头到切丁与罐头，再读范文第 4 段。 | 转录把切丁与罐装解释为并列去向，范文写 “the slices can be diced or canned”。图中箭头从切丁指向罐头。改成 “The fruit is sliced, cut into pieces and then canned.”，并同步校正图表转录和讲解。 | `.qa/content/shots/W07-2105208952842174466.png` | `reference.chartSummary`、`modelEssays[0].text`、`analysisZh` |
| C03 | P1 | 写作 · 菠萝种植与加工 | W07，查看第 4 段 “Medium-sized fruits are also crowned and peeled” 和 B 图 “crown removed”。 | “are crowned” 字面表示加冠，图示明确去冠。改为 “The crowns are also removed from medium-sized fruit, which is then peeled.” | `.qa/content/shots/W07-2105208952842174466.png` | `reference.modelEssays[0].text` |
| C04 | P1 | 写作 · 房价比较 | W05，对照两张图里 2013 年的 London 柱及范文第 4 段。 | 两个图面分别给出约 £420,000 和 £400,000，标题、图例都没有交代不同统计口径。范文忠实报告了差值，原图仍无法给出同一口径下的唯一值。核对图源后统一两柱，或在确有不同统计口径时补充口径，再更新范文。 | `.qa/content/shots/W05-2084874475233935361.png` | `assets[0]`、`reference.chartSummary` |
| C05 | P1 | 听力 · New Psychology Essay Q23 | L05，`partId=2019951230098964481`，索引 24，约 1:46.06–1:50.29。对照 `article`、`articleJson`、中文译文和包内音频。 | 原始讲稿与音频均为 “facial recognition by infants”，逐词稿成了 “by inference”，译成“基于推断的面部识别”。应修订为 “by infants” 和“婴儿的面孔识别”，重对齐该词及译文。Q23 的答案 `scientific journals` 仍有第 25 句支持。 | — | `parts[].articleJson.segments[].words`、对应 `translations[].zhText` |
| C06 | P1 | 听力 · 多题答案句播放 | 以 L01 Q2、L02 Q6、L03 Q16、L10 Q10 复现。读取 `sentenceIndex`，对照各区间的首句和实际答句，再查复盘播放入口与单句复读行为。 | 按钮传入首索引，开启单句复读时只播首句。Q2 只播询问电话，号码分布于 25–26；Q6 首句为 Florida 行程，正确行程在 40；Q16 首句谈通信，筹款在 25；Q10 首句问何时下车，答案在 64。应按完整索引范围复读，并提供可单独定位的答句起点。 | — | `frontend/src/views/ReviewView.vue:420`、`frontend/src/review/Transcript.vue:35`、题包 `sentenceIndex` |
| C07 | P1 | 词书 · barely | V01，`en-cd288d089e5ae48fc845d06e`，`examples[0]`。原句是 “barely enough funds to maintain”。 | 译文“几乎没有足够的资金”容易让学生理解为资金不够。这里 `barely enough` 表示刚好够。改为“政府的资金勉强够维持现有的公共交通网络”。 | — | `examples[0].zh` |
| C08 | P1 | 词书 · flock | V02，`en-8a1eb3d0b3d5c74a5ef77a09`，名词首义与例句 “A flock of sheep”。 | 释义只有“鸟群；人群”，同义项例句用羊群。应把“（鸟、羊等的）群”放入名词主释义，另列“人群”用法。 | — | `senses[0].zh`、`examples[0]` |
| C09 | P2 | 阅读 · A Survivor's Story Q1 | R02，索引 0–5，与 `q=2017061021522956289` 的原文引句和解释对照。 | 引句中的 “This bird” 指前一句的 laughing owl（新西兰笑枭）。现有解析只泛称“猫头鹰数量”，容易把这段分布说明误归到 morepork。应明确两种鸟不同，并说明全文没有说早期欧洲定居者详细研究了 morepork。NOT GIVEN 保持。 | — | `analyses` |
| C10 | P2 | 阅读 · A Survivor's Story Q8 | R02，`q=2017064669204287489`，空格为 “approximately [8] in length”，索引 6。 | 解析末尾说“填单位词”，只写 `centimetres` 会缺数值。改成“填数字 29 加单位 `centimetres`，合计一个数字和一个词”。保留包内已有的两种拼写。 | — | `analyses`、`answers` |
| C11 | P2 | 阅读 · The Sunlight Soap Story Q10 | R01，`q=2127729777025527817`，索引 24。 | 解析把 “Australasian division” 缩为“澳大利亚分部”，译文正确保留“澳大拉西亚分部”，后一索引也提及澳、新两国。解析应统一为“澳大拉西亚分部”。 | — | `analyses` |
| C12 | P2 | 阅读 · The extinction of the cave bear Q8 | R04，`part=2019762125155172353`，索引 18。 | 译文“一处石板上”遗漏 “in the center of one chamber”，恰是对应题干 `prominent position` 的证据。改为“一个洞熊头骨被摆在一间洞室中央的石板上”。 | — | 译文 `sentenceIndex=18` |
| C13 | P2 | 阅读 · The extinction of the cave bear Q12 | R04，`part=2019762125155172353`，索引 36。 | “根据多瑙河附近发现的牙齿 DNA 分析”缺少明确的修饰关系。改为“对在多瑙河附近发现的洞熊牙齿进行 DNA 分析后，研究者发现洞熊开始迁离原有领地”。 | — | 译文 `sentenceIndex=36` |
| C14 | P2 | 阅读 · Mehrabian 研究 Q29 | R06，`part=2016878160215904258`，索引 3。 | “照片得到的回答比语音更准确”容易理解成照片在作答。改为“与听录音相比，受试者看照片时判断得更准确”。 | — | 译文 `sentenceIndex=3` |
| C15 | P2 | 阅读 · Mehrabian 研究 Q40 | R06，同一 part，索引 41–42。 | 译文读成“我们依赖……只有 7% 取决于所说的词”，语法和 7% 的归属都断裂。应合并切开的引句或重配翻译，写成“我们作判断时，只有 7% 依赖对方说出的词语”。 | — | `articleJson.segments[].sentences`、译文 41–42 |
| C16 | P2 | 阅读 · TV Addiction Q16 | R10，`part=2087090260844580866`，索引 18。 | “会形成习惯的药物”不够准确。语境是成瘾性物质。可译成“越看就越想看，这与使用成瘾性药物的体验相似”。 | — | 译文 `sentenceIndex=18` |
| C17 | P2 | 阅读 · TV Addiction Q22 | R10，同一 part，索引 42–43。 | 包内分句切在姓名 “Tannis M.” 中间，中文拆成“心理学家坦尼斯·M·”与另一行“麦克白·威廉姆斯研究了……”。合并姓名所在句，重算索引与译文，并用完整姓名对应题干。 | — | `articleJson.segments[].sentences`、译文 42–43 |
| C18 | P2 | 听力 · New Psychology Essay Q27 | L05，`part=2019951230098964481`，索引 56–58 及 `q=2019946939086897153` 的解析。 | `typed` 被译成“用打字机打出来”，解析又写“必须打印”。录音只要求打字而非手写。统一改为“这篇报告必须打字提交吗”。 | — | `analyses`、译文 `sentenceIndex=56` |
| C19 | P2 | 听力 · Course On The Sense Of Smell Q32 | L07，`q=2029436491094654977` 上方表格，检索 “People' noses”。 | 所有格缺 `s`，并把原话的 `aren't well-equipped to detect` 改成绝对不能。改为 “People's noses are not good at detecting the [32] of an odour.” | — | `groups[].contentHtml` |
| C20 | P2 | 听力 · Fitchton Railway Station Q16 | L08，索引 29–31，2:58.61–3:07.23，`q=2068960232638840834`。 | 音频只说图书馆在不远处，紧接着说现在有艺术展。解析把展览地点转述为“那里”，音频中未说出展览地点。A 是就近语境最合理答案，解析应说明它是根据上下文推断。若要消除歧义，可调整录制稿，将 “at the town library” 写入并同步音频。 | — | `analyses` 与原稿 29–31 |
| C21 | P2 | 听力 · Walking Holiday Q13 | L09，`q=2069980272830496770`，选项 C。 | “a number of single bedroom” 的名词数错误。改为 “a number of single bedrooms” 或 “several single rooms”。 | — | `options[C]` |
| C22 | P2 | 听力 · Local Walks Q1–6 | L10，`group=2100819724691574786`，与同题 Q7–10 表头对照。 | 首表标题为 “McGrady Falls Trai”，下一组写作 “McGrady Falls Trail”。补齐词尾 `l`。 | — | `groups[].contentHtml` |
| C23 | P2 | 写作 · 广告引发物质主义范文讲解 | W12，查看范文下方“范文讲解”字段。 | 内容以“原文326词，需减至约295词”开头，只叙述编辑删句，引用的旧稿句子不在当前 292 词范文中。换成面向读者的讲解，说明作者如何先让步再论证广告主要传达价值，引用当前文中的论证例子。 | — | `reference.analysisZh`、`vocab/scripts/writing_vocab_content.py:387` |
| C24 | P2 | 写作 · 新型全球语言范文讲解 | W13，同一讲解字段。 | 内容以“原文339词，需减至约295词”开头，复述删稿过程。当前 302 词范文应配套讲解，解释如何权衡便利和推行成本，并指出“创造辅助语言”与“取代自然语言”的论证边界。 | — | `reference.analysisZh`、`vocab/scripts/writing_vocab_content.py:387` |
| C25 | P2 | 写作 · 煤炭发电范文讲解 | W03，逐段核对中文提纲、讲解和正文。 | 提纲称第 4 段总结电力分配。电力分发给住宅和工业写在第 3 段尾，第 4 段重述主流程和副产物。将提纲调整为正文现有分工。 | `.qa/content/shots/W03-2082760027572600833.png` | `reference.outlineZh` |
| C26 | P2 | 写作 · 菠萝种植与加工范文讲解 | W07，比较讲解末段与 `modelEssays[0].wordCount`。 | 讲解称约 185 词。当前正文及随包字数均为 171 词。建议从同一字数来源生成标签，并移除讲解里的手写字数。 | — | `reference.analysisZh`、`modelEssays[0].wordCount` |
| C27 | P2 | 口语 · 处事冷静的同事 | S07，`p2-calm-colleague`，长答第 4 段与词汇项。 | 示范 “she listened them out”，词汇卡还将其当作可模仿的表达。常规搭配是 “she heard them out” 或 “she listened until they had finished”。示范、词条与音频应一起更新。 | — | `cueCard.sample.text`、`sample.vocab`、`sample.audio` |
| C28 | P2 | 口语 · 老建筑改造追问 | S10，`p2-old-building-q2` 的问题、示范第 4–7 句及提示。 | 题问周边房价，示范用工坊会员费低来反驳房价必然上涨。会员费例子能说明工坊仍可负担，无法说明周边房价。换成租金或房价的可观察例子，或把会员费另列为社区可及性的补充。 | — | `part3[].sample.text`、`sample.tipsZh` |
| C29 | P2 | 口语 · 城市中向陌生人求助 | S14，`p2-help-with-directions-q4`，词汇 “narrow and transactional”。 | “范围有限且带有交易性质”容易让人联想到付费。车站陌生人指路的语境强调短暂、就事论事。改为“依赖范围有限，往来只针对眼前的事”。 | — | `part3[].sample.vocab[].zh` |
| C30 | P2 | 词书 · beard | V02，`en-941192abb086502a3dfe15af`，动词义与例句 `beard the committee in its own office`。 | 罕用的 `beard someone` 被列为常考义，办公室例句生硬。保留名词“胡须”为常考义。动词保留时标记罕用并改成说明性用例，常用表达可示范 `confront`。 | — | `senses[1].ieltsCommon`、`examples[1]` |
| C31 | P2 | 词书 · catching | V03，`en-a673476adbc620e357e153c9`，前两条例句。 | “the catching virus” 和 “her catching enthusiasm” 都不适合作为标准常用搭配。建议用 “The illness is catching.” 与 “Her enthusiasm was catching.” 示范表语用法。涉及名词前定语时用 `contagious` 或 `infectious`。 | — | `examples[0–1]` |
| C32 | P2 | 词书 · verbal | V06，`en-713e270f9aebe83fe5c95998`，选择题首义干扰项。 | “垂直的／竖直的／纵向的”把三个位置都给了高度重合的空间方向释义。保留一个形近词 `vertical` 的译义，另外两项换成彼此有区分、与“口头的／言语的”均不同义的形容词。 | — | `distractors[0].meaningsZh`、`frontend/src/lib/vocab/quiz.ts:22` |
| C33 | P2 | 词书 · difficulty | V06，`en-b129ae4200d2244c056bd555`，读首义 `lookalikes`。 | `in difficulty` 是包含完整答案的短语，露出词面。将其换成独立、经词典校验的近形词，例如 `diffident`，并加校验拒绝包含完整词面的短语干扰项。 | — | `distractors[0].lookalikes` |
| C34 | P2 | 词书 · indemnity | V08，`en-85886700465e40d568440649`，`lookalikes` 第 3 项。 | `idemnify` 缺 `n`，且本地词库虽收录该串，也有标准 `indemnify`。建议替换为有区分度的正常词形，如 `enmity`，并过滤这种拼写噪声。 | — | `distractors[0].lookalikes` |
| C35 | P2 | 词书 · transfuse | V08，`en-c11886c8788556b7956ea6ba`，`senses[1]` 与第 3 例句。 | “transfuse curiosity into students” 被当成常考搭配。教学语境应举 “instil curiosity in students”。可将比喻义标为罕用，仅让“输血”进入常考练习。 | — | `senses[1].ieltsCommon`、`examples[2]` |
| C36 | P2 | 词书 · questionnaire | V09，`en-ba8850dcf4bd973fa65e46f3`，首义全部形近选项。 | `question time` 与 `question-time` 是同一表达的两种写法，`question file` 则是组合短语。统一空格和连字符后做去重，再用独立词形如 `questioner`、`questionable`、`questioning`。 | — | `distractors[0].lookalikes` |
| C37 | P2 | 词书 · mathematic | V09，`en-e1f42b10fccf8c3ee1d8b8c7`，两条例句。 | “Mathematic skills” 和 “basic mathematic concepts” 将少用词形当成常用。常规写法是 `mathematical skills/concepts`。用 `mathematical` 作常考词条并同步例句与音频。 | — | `headword`、`senses`、`examples` |
| C38 | P2 | 词书 · forbes | V10，`en-5430bc4acbcff0e0e2475299`，对照词头、词性和两条例句。 | 题库词头为小写 `forbes`，两条例句都把杂志名写为 `Forbes`。标题及拼写答案应保留专有名词的大写。 | — | `headword`、`lemma`、`examples` |

| C39 | P2 | 听力 · Getaway Tours 填空说明 | L02，Q1–5 和 Q6–10 两组说明。 | 两处写作 “Write ONE WORD AND/ ORA NUMBER for each answer.”，错误拼接会干扰对字数规则的理解。改为 “Write ONE WORD AND/OR A NUMBER for each answer.” | — | `groups[].description` |
| C40 | P2 | 阅读 · Mehrabian 研究 Q27–30 选项 | R06，查看包含抽检题 Q29 的共用词表，选项 E。 | “words meanings” 缺少所有格或介词。改为 “the meanings of words”，与原文第二项实验中的用词含义相对应。 | — | `groups[].options[E]`、相关题目的重复选项 |

| C41 | P1 | 词书 · insert 英式与美式词面音频 | V02，`en-1e22560cee2c4b727c6a1177` 只有动词义 “插入；嵌入”。解码该 ID 下的 `en-GB.mp3`、`en-US.mp3`，用同一嗓音按名词和动词的音素独立合成对照。 | 两段原音均为名词首音节重读（英式 /ˈɪnsəːt/，美式 /ˈɪnsˌɜɹt/）。与重合成名词波形的归一相关系数为英式 0.9736、美式 0.9851，与动词波形则为 0.4106、0.2047。动词应重读第二音节（英式 /ɪnˈsɜːt/，美式 /ɪnˈsɝt/）。按义项指定音素重生两段音频，并回归有词性变重音的词条。 | — | `entries[].audio`、`vocab/scripts/audio.py`、`media/vocab.ielts-trainer.local/kokoro-v1/en-1e22560cee2c4b727c6a1177/` |

## 建议修复清单

1. 修复三道 Task 1 样本的趋势、流程及图表矛盾（C01–C04），归并生成范文、提纲、讲解前的人工对图核验。
2. 修正听力正文与音频的错词及答案播放范围（C05–C06）。至少回归“答案在范围末句”“答案跨两句”“首句为干扰项”三类。
3. 对照示例修复词义、词性发音、例句、常考标注及干扰项（C07–C08、C30–C38、C41）。形近词检查加入归一去重、完整词面泄漏和词库拼写噪声。
4. 校订阅读和听力的译文、证据标注及题干（C09–C22、C39–C40），复查文字讲解是否对应最终范文，并同步口语示范和音频（C23–C29）。

## 确认正常

- 阅读 30 道和听力 30 道的答案键均可回到样本材料找到直接证据或合理语境。听力 Q16 的地点依靠上下句推断，详见 C20。阅读 Q8 的答案库同时收录 `29 centimetres` 与 `29 centimeters`。听力 Getaway Tours Q6 收录 `6` 与 `six`。
- 听力地图题 Fitchton Railway Station Q12，音频给出进站左手边，包内图上为 B；试题、答案和图例一致。 `.qa/content/shots/L-2068963407081046018-Q12.png`
- 写作太阳能板结构和两种加热方式、学习时长的 10 个柱值、大学选择的两组百分比和图书馆座位变化均与原图吻合。Task 2 抽样全部回应了对应题型，讲解问题见上表。
- 口语 80 张 Part 2 题卡均有 4 个不同 ID 的 Part 3 追问，320 个追问均能关联本卡主题。20 条抽样示范的包内音频可解码，转写能对应原示范，个别短词和同音词有转写差异。
- 词书 100 词均有英式和美式词面音频，另有 73 条随包提供的例句音频。273 段均可离线解码，其字节与本地合成产物一致，且合成记录中的文本和文件大小与对应词或例句一致。用原合成器复核转写不稳定的短词后，确认 `insert` 两段存在词性重音错误，详见 C41。200 段词面音频也与 `vocab/out/v4` 对应媒体逐字节一致。无随包音频的 143 条例句仅做文本核对。

## 抽样索引

### 阅读与听力

| 编号 | 题包（v1） | 单元 ID | 篇目 | 题号 |
| --- | --- | --- | --- | --- |
| R01 | `reading-dec-high` | `2127747582147997698` | The Sunlight Soap Story | 1, 7, 10 |
| R02 | `reading-dec-high` | `2017067274563325954` | A Survivor's Story | 1, 8, 10 |
| R03 | `reading-dec-mid` | `2017137445831282690` | The Impact of the Potato | 4, 8, 12 |
| R04 | `reading-dec-mid` | `2017137445848059905` | The extinction of the cave bear | 3, 8, 12 |
| R05 | `reading-nov-high` | `2061672455014027265` | The return of the black-footed ferret | 16, 20, 25 |
| R06 | `reading-nov-high` | `2016878334334046209` | A closer examination of a study on verbal and non-verbal messages | 29, 32, 40 |
| R07 | `reading-nov-mid` | `2017137445864837122` | The history of the British wool industry | 4, 5, 9 |
| R08 | `reading-nov-mid` | `2105526924538363905` | Mystery Drawing | 4, 5, 9 |
| R09 | `reading-extra` | `2027204839308099585` | A mechanical friend for children | 17, 21, 26 |
| R10 | `reading-extra` | `2087096361312948225` | TV Addiction | 16, 20, 22 |
| L01 | `listening-yearly-high-01` | `2016474115835789313` | Renting an Apartment | 2, 4, 7 |
| L02 | `listening-yearly-high-01` | `2017124496702017537` | Getaway Tours | 3, 6, 10 |
| L03 | `listening-yearly-high-02` | `2017124496769126402` | RDA Horse Riding | 11, 16, 20 |
| L04 | `listening-yearly-high-03` | `2032409935532883969` | International Week Celebration | 11, 15, 19 |
| L05 | `listening-yearly-high-04` | `2017124496890761217` | New Psychology Essay | 23, 25, 27 |
| L06 | `listening-yearly-high-05` | `2017124496974647298` | Technology in Education | 33, 35, 40 |
| L07 | `listening-yearly-high-06` | `2029440022090448897` | Course On The Sense Of Smell | 32, 36, 40 |
| L08 | `listening-yearly-high-07` | `2068963407081046018` | Fitchton Railway Station | 12, 16, 18 |
| L09 | `listening-yearly-high-08` | `2069984344509825026` | Walking Holiday | 13, 14, 17 |
| L10 | `listening-yearly-high-09` | `2100822173942812673` | Local Walks | 3, 6, 10 |

### 写作

| 编号 | 题包（v2） | 单元 ID | 主题 | 图证 |
| --- | --- | --- | --- | --- |
| W01 | `writing-task1` | `2072964036627595265` | 太阳能板 | 原图（`.qa/content/shots/W01-2072964036627595265.png`） |
| W02 | `writing-task1` | `2075220290469167105` | 游客数量趋势 | 原图（`.qa/content/shots/W02-2075220290469167105.png`） |
| W03 | `writing-task1` | `2082760027572600833` | 煤炭发电 | 原图（`.qa/content/shots/W03-2082760027572600833.png`） |
| W04 | `writing-task1` | `2084647941780865026` | 学习时长比较 | 原图（`.qa/content/shots/W04-2084647941780865026.png`） |
| W05 | `writing-task1` | `2084874475233935361` | 房价比较 | 原图（`.qa/content/shots/W05-2084874475233935361.png`） |
| W06 | `writing-task1` | `2084887688054898690` | 大学选择原因 | 原图（`.qa/content/shots/W06-2084887688054898690.png`） |
| W07 | `writing-task1` | `2105208952842174466` | 菠萝种植与加工 | 原图（`.qa/content/shots/W07-2105208952842174466.png`） |
| W08 | `writing-task1` | `2105270037590917122` | 图书馆改造 | 原图（`.qa/content/shots/W08-2105270037590917122.png`） |
| W09 | `writing-task2` | `2072956240561504258` | 收入平等影响 | — |
| W10 | `writing-task2` | `2075434595152101378` | 公共卫生法律 | — |
| W11 | `writing-task2` | `2079817772406734849` | 减少化石燃料 | — |
| W12 | `writing-task2` | `2082001041999069185` | 广告引发物质主义 | — |
| W13 | `writing-task2` | `2082272393674948609` | 新型全球语言 | — |
| W14 | `writing-task2` | `2082718917030641665` | 社会竞争趋势 | — |
| W15 | `writing-task2` | `2083015754401234945` | 国际合作的益处 | — |

### 口语

| 编号 | 题包及版本 | 话题或题目 ID |
| --- | --- | --- |
| S01 | `speaking-part1` v3 | `p1-hometown-q1` |
| S02 | `speaking-part1` v3 | `p1-bags-q2` |
| S03 | `speaking-part1` v3 | `p1-messaging-q3` |
| S04 | `speaking-part1` v3 | `p1-traffic-q4` |
| S05 | `speaking-part1` v3 | `p1-markets-q1` |
| S06 | `speaking-part1` v3 | `p1-sports-q2` |
| S07 | `speaking-part2-3` v2 | `p2-calm-colleague`（题卡） |
| S08 | `speaking-part2-3` v2 | `p2-calm-colleague-q1` |
| S09 | `speaking-part2-3` v2 | `p2-old-building`（题卡） |
| S10 | `speaking-part2-3` v2 | `p2-old-building-q2` |
| S11 | `speaking-part2-3` v2 | `p2-secondhand-coat`（题卡） |
| S12 | `speaking-part2-3` v2 | `p2-secondhand-coat-q3` |
| S13 | `speaking-part2-3` v2 | `p2-help-with-directions`（题卡） |
| S14 | `speaking-part2-3` v2 | `p2-help-with-directions-q4` |
| S15 | `speaking-part2-3` v2 | `p2-local-sports-day`（题卡） |
| S16 | `speaking-part2-3` v2 | `p2-local-sports-day-q1` |
| S17 | `speaking-part2-3` v2 | `p2-subtitled-film`（题卡） |
| S18 | `speaking-part2-3` v2 | `p2-subtitled-film-q2` |
| S19 | `speaking-part2-3` v2 | `p2-learning-an-instrument`（题卡） |
| S20 | `speaking-part2-3` v2 | `p2-learning-an-instrument-q3` |

### 词书

| 编号 | 题包及版本 | 词面 |
| --- | --- | --- |
| V01 | `vocab-ielts-core` v5 | side, practice, executive, studio, coffee, participate, barely, clothing, upset, infant |
| V02 | `vocab-ielts-intermediate` v5 | embassy, insert, anonymous, beard, misery, flock, shrub, tentative, booth, sewage |
| V03 | `vocab-ielts-advanced` v5 | transcend, redeem, subcommittee, repel, protrude, outlying, oppress, catching, archives, options |
| V04 | `vocab-ngsl` v4 | new, language, recent, previous, introduction, proper, dozen, zone, specify, civilian |
| V05 | `vocab-nawl` v4 | stimulus, comparative, continuity, assembly, allocation, accurately, atomic, friction, sensible, sometime |
| V06 | `vocab-topic-education` v4 | class, difficulty, discipline, distinction, verbal, sociology, uprising, reciprocal, reproach, examples |
| V07 | `vocab-topic-environment` v4 | development, association, commitment, grave, persist, dispose, usage, invaluable, forestry, navigable |
| V08 | `vocab-topic-health` v4 | better, alternative, therapy, physician, acute, fatigue, altitude, germ, indemnity, transfuse |
| V09 | `vocab-topic-science` v4 | data, explore, leap, fragment, questionnaire, seemingly, inference, dissertation, layman, mathematic |
| V10 | `vocab-topic-work` v4 | available, file, eliminate, gross, audit, flourish, flaw, flux, interviewee, forbes |
