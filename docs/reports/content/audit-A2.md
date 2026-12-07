# A2 阅读题包译文与解析抽检报告

- 检查时间：2026-12-07
- 检查人：DS A2 子代理（只读检查，未修改任何代码、题包、数据、配置）
- 范围：题库目录里 `category = 阅读` 的全部 6 个包的最新版本
  | 包 id | 版本 | 阅读单元 | 阅读题数 |
  |---|---|---|---|
  | starter-mock-1（入门模考 1） | 2 | 3 | 40 |
  | reading-dec-high | 2 | 81 | 1087 |
  | reading-dec-mid | 2 | 60 | 798 |
  | reading-nov-high | 2 | 76 | 1017 |
  | reading-nov-mid | 2 | 66 | 877 |
  | reading-extra | 2 | 119 | 1587 |
  | 合计 | | 405 | 5406 |

  每个包随机抽 15 题（共 90 题，固定随机种子 20261207），逐题读题干/选项、`answers/` 答案、`analyses` 解析、`articleJson` 定位句与上下文、`content/translations/` 中文译文；另外对 6 个包做了全量结构扫描（5406 题、16385 句原文）。

## 一、结论

**抽检的 90 道题里，没有发现答案错误，也没有发现“解析说 A、答案给 B”这类自相矛盾。** 结构上也干净：5406 题 100% 有答案条目、题号对齐、解析非空；16385 个原文句子 100% 有中文译文，无缺句。真正的毛病集中在**答案键写法**、**指令里的题号范围**、**逐句切分的断句**和**元数据计数**上。

发现 7 类问题，共 25 条可定位到具体单元/题号（另含 269 处字段级瑕疵、12 个单元受“指令题号”影响），最严重的 5 条：

1. **4 个单元的填空答案键只收阿拉伯数字，原文写的是英文数词**，学生照原文填 `four` / `three` / `one hundred` / `four hundred` 会被判错（涉及 4 个包共 8 处答案条目）。
   - `Sydney Opera House` Q11（答案 `4`，原文 “the four resident companies”）
   - `Muscle Loss` Q23（答案 `3`，指令还是 “ONE WORD ONLY”，原文 “three kilograms”）
   - `Animal Minds: Parrot Alex V2` Q9（答案 `100`，原文 “almost one hundred English words”）
   - `The Unsung Sense` Q2（答案 `400`，原文 “four hundred or so”）
   - 对照：`The Slow Food Organization` Q11 已经写成 `["4","four"]`，是正确做法。
2. **12 个单元、18 处题型指令里的 “boxes X–Y” 没有跟着单元重新编号**，与单元内实际题号对不上，例如 `reading-extra` 的 `Keeping the water away` 题号是 14–19，指令却写 “in boxes 1–6”；`The Exploration Of Mars` 题号 27–32 / 33–36，指令写 26–31 / 32–35。
3. **逐句切分把首字母缩写和括号里的句点当成了句子结束**，切出 “K. / Mansfield”.”、“J. / Worzel”、“B. / Skinner”、“E. / coli.”、“e.g. / terrible).” 这类碎片，导致定位句只覆盖半句、逐句译文出现 “coli。”“terrible）。” 这种无意义片段；另有 26 处段落字母单独成句（“F.”“L.”“H.”）。
4. **manifest 和目录的单元数/题数比实际多 1 个单元 13 题**：reading-dec-high 显示 82 单元 / 1100 题，实际 81 / 1087；reading-nov-high 显示 77 / 1030，实际 76 / 1017（`albums.json` 与 `title-directory.json` 都是 81 / 76，只有 manifest 与目录接口偏大）。
5. **段落标题题的 `question` 字段丢了段落字母**：269 题只写 “Paragraph” / “Section”（dec-high 73、dec-mid 43、nov-high 41、nov-mid 73、extra 39），还有大量为 `null`。应用是用 `contentHtml` 里的表格渲染题目的，所以作答界面不受影响，但复盘列表、搜索、导出等任何按 `question` 取文本的地方都会缺 “G” 这类关键信息。

另外两条较轻：一处指令多印了一个字母（`Choose ONE WORD AND/OR A NUMBER R from the passage`）、一处译文量词错误（“一只……颈圈”）。还有一条存疑题（`Look Who Was Talking` Q31 答案为 “neither”，但该观点在 C 段是承接 Condillac 的理论，建议对照原始答案源复核）。

## 二、问题表

| # | 严重度 | 包 id | 文件内路径 | 问题 | 建议改法 |
|---|---|---|---|---|---|
| 1 | 高 | reading-dec-high、reading-nov-mid | `content/units/2017137445822894083.json` + `answers/2017137445822894083.json` | `Sydney Opera House` Q11 答案 `4`、`acceptedAnswers:["4"]`，原文是 “the four resident companies”；该组指令本身也印错成 “ONE WORD AND/OR A NUMBER **R**” | `acceptedAnswers` 改成 `["4","four"]`；同时把指令里的多余 “R” 删掉 |
| 2 | 高 | reading-dec-high、reading-nov-mid | `content/units/2017137445944528897.json` + `answers/…json` | `Muscle Loss` Q23 答案 `3`，组指令是 “Choose ONE WORD ONLY”，原文 “lifting as much as three kilograms”，填 `three` 会被判错 | 答案键改成 `["three","3"]`（或把指令改成 “ONE WORD AND/OR A NUMBER”） |
| 3 | 中高 | reading-extra | `content/units/2123322346904264706.json` + `answers/…json` | `Animal Minds: Parrot Alex V2` Q9 答案 `100`，原文 “almost one hundred English words”，指令允许 “NO MORE THAN TWO WORDS AND/OR A NUMBER” | `acceptedAnswers` 改成 `["100","one hundred"]` |
| 4 | 中高 | reading-extra | `content/units/2017137445881614337.json` + `answers/…json` | `The Unsung Sense` Q2 答案 `400`，原文 “four hundred or so”，指令允许 “ONE WORD AND/OR A NUMBER” | `acceptedAnswers` 改成 `["400","four hundred"]` |
| 5 | 中 | reading-extra | `content/units/2017137445923557378.json` | `Keeping the water away` 题号 14–19，指令写 “Write the correct letter … in boxes 1–6” | 按单元内题号重写指令（14–19） |
| 6 | 中 | reading-extra | `content/units/2026536248367742978.json` | `Ideal Homes` 题号 23–26，指令写 “in boxes 24–26” | 改成 23–26 或核对是否漏掉 Q23 |
| 7 | 中 | reading-extra | `content/units/2029905333637971969.json` | `The Exploration Of Mars` 两组：题号 27–32 / 33–36，指令分别写 26–31 / 32–35 | 两处指令改为 27–32、33–36 |
| 8 | 中 | reading-extra | `content/units/2112112486712463362.json` | `The History Of Cakes At Weddings` 题号 7–9，指令写 “in boxes 5–8” | 改为 7–9 |
| 9 | 中 | reading-extra | `content/units/2083874979888824321.json` | `The Impact Of Invasive Species` 题号 14–19，指令写 “in boxes 14–18” | 改为 14–19 |
| 10 | 中 | reading-extra | `content/units/2083551950118371329.json` | `The Role Of Mothers In The Origins Of Music` 题号 20–22，指令写 “in boxes 21–24” | 改为 20–22 |
| 11 | 中 | reading-dec-high、reading-nov-mid | `content/units/2017137445835476996.json` | `Tunnelling under the Thames` 题号 1–8，指令写 “in boxes 1–7” | 改为 1–8 |
| 12 | 中 | reading-dec-high、reading-nov-high | `content/units/2017137445994860546.json` | `Research into the effects of different teaching styles` 题号 27–33，指令写 “in boxes 27–31” | 改为 27–33 |
| 13 | 中 | reading-dec-high、reading-nov-high | `content/units/2017137446011637762.json` | `When people are 'deaf' to music` 题号 32–35，指令写 “in boxes 32-36”（多一个空） | 改为 32–35 |
| 14 | 中 | reading-dec-high、reading-nov-high | `content/units/2017137445961306115.json` | `Life on Mars` 题号 32–35，指令写 “in boxes 32-36” | 改为 32–35 |
| 15 | 中 | reading-dec-mid、reading-nov-mid | `content/units/2017137445999054851.json` | `Sea Change for Salinity` 题号 37–40，指令写 “in boxes 36–40” | 改为 37–40 |
| 16 | 中 | reading-nov-mid | `content/units/2017137445999054853.json` | `Looking at daily life in ancient Rome` 题号 31–36，指令写 “in boxes 31–35” | 改为 31–36 |
| 17 | 中低 | reading-dec-high、reading-nov-high | `content/translations/2019752574360059905.json`（Katherine Mansfield）、`…/2020407972519837698.json`（Listening to the Ocean）、`…/2018353302951530497.json`（Jean Piaget）、`…/2018616442746408961.json`（Robert Louis Stevenson）、`…/2039255493849485313.json`（Risk taking）、`…/2020029956761419778.json`（Margaret Mahy） | 原文按每个句点切句，把 “K.”“J.”“B.”“L.”“M.”“C.”“Reid J.” 等缩写切开，切出 `Mansfield”.`（Katherine Mansfield s21）、`L.`（Listening to the Ocean s12）、`F.`（Jean Piaget s9）、`L.`（Robert Louis Stevenson s2）、`C.`（Risk taking s17）、`Reid J.`（Risk taking s31）等碎片，译文对应只有 “Mansfield”。”“L.”“F.” 之类 | 打包时合并“首字母+后续片段”的句子（规则：`^[A-Z]\.$` 且下一句首字母大写/为姓名的，合并）；合并后同步重排 `sentenceIndex` 与译文 |
| 18 | 中低 | reading-dec-high、reading-nov-high | `content/translations/2027189025385316354.json`（New filter promises clean water for millions）、`…/2016878160215904258.json`（A closer examination…）、`…/2021819680975060994.json`（Muscle Loss） | 括号/缩写处断句：s3 是 `coli.`（前一句以 “…such as E.” 结尾）、s8 是 `terrible).`（前一句 “negative (e.g.”）、s11 是 `36).`（前一句 “…(Reference”）；译文出现 “coli。”“terrible）。” | 同上，按括号闭合与 “e.g.”“i.e.”“E. coli” 白名单合并 |
| 19 | 中低 | reading-dec-high、reading-nov-high | `manifest.json`（`counts.units`、`counts.questions`） | 计数 82 单元 / 1100 题，包内实际 81 / 1087（差 1 单元 13 题）；目录接口沿用该数字，界面会显示 82 | 重新统计 manifest 计数，并让 `/v1/catalog` 的 `unitCount` 取 `albums.json` 或实际单元行数 |
| 20 | 中低 | reading-nov-high | `manifest.json` | 同上：77 单元 / 1030 题，实际 76 / 1017 | 同上 |
| 21 | 低 | reading-dec-high、reading-dec-mid、reading-nov-high、reading-nov-mid、reading-extra | 各包 `content/units/*.json` 的 `questions[].question`（段落标题题） | 269 题 `question` 只有 “Paragraph”/“Section”，段落字母只在 `contentHtml` 表格里；另有大量 `null`。作答界面靠 `contentHtml` 渲染不受影响，但复盘/搜索/导出取 `question` 时缺 “Paragraph G” 的关键信息 | 生成时把表格里的 “Paragraph X / Section X” 回填到 `question`，或在前端展示层统一从 `contentHtml` 解析题目标签 |
| 22 | 低 | reading-dec-mid、reading-nov-mid | `content/translations/2020835058749374465.json`（The importance of being playful） | Q24 定位句译文：“让它们接触**一只**之前被猫戴过的**颈圈**”——量词错（应为“一条”），且“之前被猫戴过”略生硬 | 改为“让它们接触一条猫戴过的颈圈” |
| 23 | 低 | reading-dec-high、reading-nov-high | `content/units/2094695313828294658.json`（Elephant Communication V2） | Q37 题干 “when elephant herds are finding a **mate**”：原文是 “an elephant … to find a mate”，主语是单只象，题干写成“象群在找配偶”语义别扭 | 改成 “when an elephant is finding a mate” |
| 24 | 待复核 | reading-extra | `content/units/2083912679597604866.json` + `answers/…json` | `Look Who Was Talking` Q31 答案 `C`（neither Chomsky nor Condillac），但该观点出现在 C 段、紧接着承接 Condillac 的“语言是文化发明”理论（sentence 4–6 → 10–11），按部分雅思答案习惯可能归 `B` | 对照原始答案源复核；若要保留 C，建议在解析里明确说明“该段只是作者引申，未归到 Condillac” |
| 25 | 低 | reading-extra | `content/units/2067134329310515202.json`（Library）、`content/units/2087068130341916673.json`（Coral Reefs） | `Library` Q25（“哪项是现代图书馆提供的服务”，答案 C `Job application support`）`sentenceIndex` 为 `null`，是可定位的细节题却没有答案句，复盘页跳不过去；`Coral Reefs` Q26 主旨题同为空（主旨题可接受） | Library Q25 补上对应句子（讲 library 服务那几句）的 `sentenceIndex`；主旨题可显式指向全文首段或保持 `null` 并在 UI 上区分 |

> 备注（不算缺陷，仅记录）：`map` 类型被用来承载“Which paragraph contains”，应用侧已按“阅读 + map → 段落信息配对”渲染（`ui/assets/format--s1IbeFM.js` 的 `m()` 与 `index-*.js` 的 `Sc()`），作答正常；43 处 `sentenceIndex` 无法解析的题里，36 处写的是 `"-"`、7 处为 `null`；其中 41 题的答案是 NOT GIVEN / “neither”，本来就没有定位句，属设计而非缺数据。真正缺定位句的只有 2 题，见问题 25（`Library` Q25 是需要定位的细节题，`Coral Reefs` Q26 是主旨题）。

## 三、抽检明细（90 题逐题结论）

每题都核对了四件事：①答案能否在原文找到依据；②解析是否与答案一致；③`sentenceIndex` 指向的句子是否就是依据句；④该句译文是否通顺准确。

| 包 | 抽样题 | 结论 |
|---|---|---|
| starter-mock-1 | Salt Q4/Q9/Q12、Living Light Q15/Q16/Q17/Q23、Boredom Q27/Q29/Q30/Q31/Q32/Q33/Q36/Q37 | 15/15 通过。三个段落标题答案 vii/iv/i 与选项文本逐条对得上；Boredom 的 YES/NO/NG 与解析一致 |
| reading-dec-high | Ferret Q24、Voynich Q28、Food Q12、Tasmanian Tiger Q14、CSR Q22、Children's lit Q27、Footprints Q3、Headphones Q30、Tuatara Q32、Deaf to music Q36、Class size Q38、Teaching styles Q38、Rubber Q5、Fishbourne Q7、Tea Q7 | 15/15 通过。人名匹配 B=William Friedman 已核对选项表；Rubber “硫化是否偶然” 判 NG 与原文一致 |
| reading-dec-mid | Nanotech Q16、Bar Code Q3/Q6、Who Looks After Q33、Ambergris Q11、Jellyfish Q16、Biophilic Q20、Fashion Q20、Playful Q24、Stress Less Q24、Fan Q29、Whale Culture Q30、Star Performers Q31、Darwin Q32、Cuneiform Q7 | 15/15 答案/解析通过。记录 3 条非答案问题：Fashion Q20 `question` 只有 “Section”；Bar Code Q3/Q6 `question` 为空；Playful Q24 译文量词错（见问题 22） |
| reading-nov-high | Weather Q10、Seeing in the Sea Q26、Elephant Q37、Maori Hooks Q4、Giraffes Q1、Gilbert Q11、Pencil V2 Q13、Silk Q13、Water filter Q16、Tomato Q19、Headphones Q31、Musical expert Q32/Q39、Class size Q40、Lucy Q9 | 15/15 答案/解析通过。Gilbert Q11–13 是“Choose THREE”拆成三个单字母答案槽（C/D/E），应用按 3 个空判分，结构成立；Elephant Q37 题干措辞问题见问题 23 |
| reading-nov-mid | Carbon Q14/Q20、Origin of Paper Q12、Importance of Law Q14、Stress Less Q19/Q21、Attine ants Q21/Q23、Decision Fatigue Q22、Mercator Q34、Megafauna Q38、Business Cards Q5、Sydney Opera Q7、Tunnelling Q8、Dust Q8 | 15/15 通过。Carbon Q20/21 是“Choose TWO”拆成两个答案槽（A/C），成立；Law Q14 `question` 只有 “Paragraph” |
| reading-extra | Songs of Stones Q13、Library Q18、Born to Trade Q21、Meteorite Q21、Healthy at Work Q3、Look Who Was Talking Q31、Shipwreck Q5、Spider Silk Q9、Tuatara Q1、Unsung Sense Q13、Antarctic Q14、Intelligent birds Q17、Musicophilia Q28/Q40、Drama project Q8 | 15/15 答案/解析通过；Spider Silk Q9 答案 `chemical|chemical solvents` 用了合法的 `|` 多写法；Look Who Was Talking Q31 存疑（问题 24） |

抽样题型分布：填空 23、判断（TFNG/YNNG）23、句尾/分类匹配 12、单选 11、段落标题 9、段落信息 9、多选（Choose N）2、人名匹配 1。

## 四、检查方法和命令

1. **确认“阅读题包”集合**：以题库目录接口的 `category` 为准（不是按包名前缀），`starter-mock-1` 虽为模考包但 category 是“阅读”，故纳入；`reading-background-only` 不在目录里且 0 单元，不纳入。
   ```bash
   CODE=$(cat ~/.config/jfxz/bank-access-code)
   curl -s -H "X-Access-Code: $CODE" http://127.0.0.1:18780/v1/catalog \
     | python3 -c 'import json,sys;[print(p["category"],p["id"],p["version"]) for p in json.load(sys.stdin)["packs"]]'
   ```
   （访问码只在脚本内读取，未打印。）

2. **只读取包**：`unzip -l` / `unzip -p` 读 `manifest.json`、`content/units/*.json`、`answers/*.json`、`content/translations/*.json`、`content/catalog/*.json`，未解压到题包目录，临时文件只落在 `./.qa/ds-A2/`。

3. **抽样**：`python3 .qa/ds-A2/extract.py` —— 用 `random.Random(20261207)` 打散每个包的阅读题后取 15 题，按 `sortNo` 排序输出；一题一条记录，含题干（含 `contentHtml` 里 `placeholder=<题号>` 前后 300 字）、选项、`rightAnswer`/`acceptedAnswers`、`analyses`、`sentenceIndex` 解析出的定位句与上下文、对应 `zhText`。结果在 `.qa/ds-A2/samples.json`、`checked.json`。

4. **机械一致性**：`python3 .qa/ds-A2/check.py` —— 检查答案缺失、解析空、`sentenceIndex` 无效、定位句无译文、译文无中文、答案词是否落在定位句（字母型答案先映射成选项文本再查）。

5. **人工逐题**：`python3 .qa/ds-A2/dump2.py <pack>` 生成可读文本（`.qa/ds-A2/s-starter.txt`、`s-dec-high.txt`、`s-dec-mid.txt`、`t-nov-high.txt`、`t-nov-mid.txt`、`t-extra.txt`），逐题读原文/译文/解析判定。

6. **全量结构扫描**：`python3 .qa/ds-A2/scan.py`（答案覆盖、解析覆盖、译文覆盖率、heading 题干、填空答案与定位句一致性）、`python3 .qa/ds-A2/scan2.py`（数字写法、段落字母碎片句）。补充脚本内联跑了：`answers[].qNumber` 与题干题号对齐（5406/5406 一致，无多余答案）、题号连续性（无不连续）、指令 `boxes X–Y` 与题号比对（18 处不符）、`question` 与 `contentHtml` 同时为空的题（0 处）、跨包单元 ID 去重统计（dec-high 与 nov-high 共用 64 个单元、dec-mid 与 nov-mid 共用 39 个）。

7. **译文断句佐证**：按 `articleJson.segments[].sentences[].sentence_index` 取碎片句（长度 ≤ 24 且形如字母缩写/括号片段），并对 `content/translations/<partId>.json` 取同 `sentenceIndex` 的 `zhText`，得到 “coli。”“terrible）。”“H.” 等无意义译文，据此定位到具体 part。

8. **图示题核对**：把 `media/.../2112111987539955714.png`（Cakes at Weddings 第 10 题示意图）抽出查看，确认 “wedding cakes with several ___” 答案为 `tiers` 合理，未列为问题。

9. **渲染侧确认**：只读 `localapp/app/ui/assets/format--s1IbeFM.js`、`index-*.js`、`audio-*.js`，确认 `map`+阅读被映射为“段落信息配对”、题型组优先用 `contentHtml` 渲染，据此判断问题 21 属字段瑕疵而非作答缺陷。

所有命令均前台执行；未 push，未改动任何被检查的文件；脚本与中间产物只写在 `./.qa/ds-A2/`。
