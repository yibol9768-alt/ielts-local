# A2 阅读题包勘误与 v3 发布

- 完成时间：2026-12-07
- 依据：[A2 抽检报告](audit-A2.md) 与 `.qa/ds-A2/`
- 范围：目录中 `category = 阅读` 的 6 个包。实际修到 5 个包（`starter-mock-1` 未发现本报告所列问题，保持 v2）。
- 结果：5 个阅读包各升一版到 v3，`node localapp/pack/cli.mjs verify` 全部通过，已用 `flock bankserver/.publish.lock` 串行发布；断网升级和已有作答记录保留验证通过。

## 一、数字类答案补全

当前 v2 里 `Sydney Opera House` Q11、`Muscle Loss` Q23、`Animal Minds: Parrot Alex V2` Q9 已经是 `["4","four"]` / `["three","3"]` / `["one hundred","100"]` 的双写法，只有 `The Unsung Sense` Q2 仍是单一 `400`。本次把这一处补齐，并对 5 个阅读包做了全量扫描。

| 单元 | 题号 | 定位句原文 | 答案键（勘误后） | 结果 |
|---|---|---|---|---|
| The Unsung Sense（`reading-extra`） | Q2 | “only possess **four hundred** or so different types” | `rightAnswer: 400\|four hundred`，`acceptedAnswers: ["400","four hundred"]` | 本次修改 |
| Sydney Opera House（`reading-dec-high`、`reading-nov-mid`） | Q11 | “including the **four** resident companies” | `4\|four` / `["4","four"]` | 已正确，复核保留 |
| Muscle Loss（`reading-dec-high`、`reading-nov-mid`） | Q23 | “lifting as much as **three** kilograms” | `three\|3` / `["three","3"]` | 已正确，复核保留 |
| Animal Minds: Parrot Alex V2（`reading-extra`） | Q9 | “almost **one hundred** English words” | `one hundred\|100` / `["one hundred","100"]` | 已正确，复核保留 |

补充一点：应用判分读取的是 `rightAnswer` 按 `|` 拆出的多个写法（`localBackend.js` 的 `answerAlternatives`），`acceptedAnswers` 只是题库侧字段。因此 `The Unsung Sense` Q2 除了补 `acceptedAnswers`，还要把 `rightAnswer` 写成 `400|four hundred`；只补 `acceptedAnswers` 仍会判错。这一点已在新包的评分验证里确认。

全量扫描清单（5 个阅读包、去重后的纯数字类答案；未列出的答案不是纯数字）：

| 单元 | 题号 | 答案键 | 定位句里的数字形式 |
|---|---|---|---|
| Sydney Opera House | 11 | `4\|four` | 英文数词 four |
| Fishbourne Roman Palace | 11 | `93` | 阿拉伯数字 93 |
| Katherine Mansfield | 7 | `1906` | 阿拉伯数字 1906 |
| Muscle Loss | 23 | `three\|3` | 英文数词 three |
| Ahead of its time | 9 | `296` | 阿拉伯数字 296 |
| The Slow Food Organization | 11 | `4\|four` | 英文数词 four |
| Mystery Drawing | 1 | `75` | 阿拉伯数字 75 |
| Star Performers | 33 | `16\|sixteen` | 阿拉伯数字 16 |
| Wood | 9 | `60,000 people\|60,000\|60000\|60000 people` | 阿拉伯数字 60,000 |
| Understanding Climate Change | 18/19/20/21 | `1731` / `1752` / `1805` / `1838` | 阿拉伯数字 |
| Thomas Young The last man who knew everything | 8 | `46` | 阿拉伯数字 46 |
| The Burgess Shale Fossils | 8 | `1979` | 阿拉伯数字 1979 |
| The Unsung Sense | 2 | `400\|four hundred` | 英文数词 four hundred |
| The Tuatara of New Zealand | 7 / 13 | `80` / `2,500\|2500` | 阿拉伯数字 |
| Saving The Bittern | 21 | `1950` | 阿拉伯数字 1950 |
| Socotra Island | 7 | `1999` | 阿拉伯数字 1999 |
| Animal Minds: Parrot Alex V2 | 9 | `one hundred\|100` | 英文数词 one hundred |

反方向（答案是英文数词、定位句写阿拉伯数字）没有发现需要补写的；`Star Performers` Q33 两种形式本来都有。修完后按“答案数字 → 定位句里的对应英文数词”逐条复查，无遗漏。

## 二、指令题号（boxes X–Y）

按单元内实际题号改正 18 处，涉及 12 个单元、13 个指令组。`qRange` 本身都是对的，只改 `groups[].description` 里的 `boxes` 数字。

| 包 | 单元 | 实际题号 | 指令原范围 |
|---|---|---|---|
| reading-dec-high、reading-nov-mid | Tunnelling under the Thames | 1–8 | 1–7 |
| reading-dec-high、reading-nov-high | Life on Mars | 32–35 | 32-36 |
| reading-dec-high、reading-nov-high | Research into the effects of different teaching styles | 27–33 | 27–31 |
| reading-dec-high、reading-nov-high | When people are 'deaf' to music | 32–35 | 32-36 |
| reading-dec-mid、reading-nov-mid | Sea Change for Salinity | 37–40 | 36–40 |
| reading-nov-mid | Looking at daily life in ancient Rome | 31–36 | 31–35 |
| reading-extra | Keeping the water away | 14–19 | 1–6 |
| reading-extra | Ideal Homes | 23–26 | 24–26 |
| reading-extra | The Exploration Of Mars（段落信息组） | 27–32 | 26-31 |
| reading-extra | The Exploration Of Mars（单选组） | 33–36 | 32-35 |
| reading-extra | The Role Of Mothers In The Origins Of Music | 20–22 | 21-24 |
| reading-extra | The Impact Of Invasive Species | 14–19 | 14–18 |
| reading-extra | The History Of Cakes At Weddings | 7–9 | 5–8 |

改完对 5 个包全部 763 处 `boxes X–Y` 与所在组的题号做了机械比对，0 处不符。

## 三、句子切分碎片

按“把碎片并回承载它的那句”处理，规则只覆盖报告指出的几类：单字母缩写（`H.`、`L.`、`M.`、`C.` 等）、`e.g.`/`i.e.`/`p.`/`pp.` 处的断句、括号里的后续片段（`terrible).`、`36).`、`363).`）、以及单独成句的段落字母（`A.`–`H.`）。普通英文句子（如 `he asks.`、`Theory X.`、`a single, capital letter S.`、`labelled A, B and C.`）不并，避免把正常句子粘在一起。

- 去重后涉及 32 个 part、67 处合并；由于单元在包间共享，落到包内是 101 处（dec-high 26、dec-mid 9、nov-high 25、nov-mid 17、extra 24）。
- 合并后的英文句用空格连接，中文译文同步合并；跨中英边界补空格、纯中文边界不留空格，例如：
  - `…such as D.` + `H.` + `Lawrence…` → “...such as D. H. Lawrence, Bertrand Russell and Aldous Huxley.”，译文“例如D. H. 劳伦斯、伯特兰·罗素和奥尔德斯·赫胥黎。”
  - `…including E.` + `coli.` → “...including E. coli.”，译文“这些过滤器已经过测试，证明能去除常见病原体（致病生物），包括E. coli。”
  - `Three words had positive meanings (e.g.` + `honey), … (e.g.` + `oh), … (e.g.` + `terrible).` → 一整句，译文“3 个有正面含义（例如 honey），3 个中性（例如 oh），3 个负面（例如 terrible）。”
  - `…(New Scientist, …, p.` + `36).` → 一整句；`…(p.` + `363).` 同理。
  - `W.` + `H.` + `Perkin…`、`J.` + `I.` + `P.` + `de Vries…`、`A.`–`H.` 段落字母均并回完整句。
- `sentenceIndex` 全部按合并后的顺序重排，`sentenceKey`、`sourceTextHash` 同步更新；`sourceArticleHash` 按新 `articleJson` 重算。
- 32 个 part 内共 434 道题，其中 275 道题的 `sentenceIndex` 因重排改写。逐题校验：原定位范围内的每个句子文本都能在新定位文本中找到；答案键只有 `The Unsung Sense` Q2 按第一节改动，其余逐字节不变。

各包的碎片合并分布：

| 包 | 涉及 part | 合并处数 |
|---|---|---|
| reading-dec-high | 12 | 26 |
| reading-dec-mid | 7 | 9 |
| reading-nov-high | 11 | 25 |
| reading-nov-mid | 10 | 17 |
| reading-extra | 10 | 24 |

代表性单元：Katherine Mansfield、Listening to the Ocean、New filter promises clean water for millions、Muscle Loss、A closer examination…、Jean Piaget、Robert Louis Stevenson、Margaret Mahy、Risk taking、Decision Fatigue、Images and Places、Mammoth Kill、The Rise And Fall Of Detective Stories、Dyes and fabric dyeing、Yawning、The Exploration Of Mars。

## 四、manifest 与目录计数

按包内实际文件重算 `counts.units`、`counts.questions`、`counts.translations`、`counts.answers`：

| 包 | 原 manifest（单元/题/答案） | 实际 | 新 manifest |
|---|---|---|---|
| reading-dec-high | 82 / 1100 / 82 | 81 / 1087 / 81 | 81 / 1087 / 81 |
| reading-nov-high | 77 / 1030 / 77 | 76 / 1017 / 76 | 76 / 1017 / 76 |
| reading-dec-mid | 60 / 798 / 60 | 60 / 798 / 60 | 60 / 798 / 60 |
| reading-nov-mid | 66 / 877 / 66 | 66 / 877 / 66 | 66 / 877 / 66 |
| reading-extra | 119 / 1587 / 119 | 119 / 1587 / 119 | 119 / 1587 / 119 |

发布后 `/v1/catalog` 的 `unitCount` 随 manifest 变为 81 / 76（其余 60 / 66 / 119），包内 `content/catalog/albums.json` 的 81 / 76 保持与实际一致。

## 五、其他小问题

| 问题 | 包 | 修改 |
|---|---|---|
| 指令多印一个 `R`：`ONE WORD AND/OR A NUMBER</strong>R from` | reading-dec-high、reading-nov-mid（Sydney Opera House） | 删掉 `R`，改为 `…A NUMBER</strong> from` |
| 译文量词：大鼠实验“接触**一只**……颈圈” | reading-dec-mid、reading-nov-mid（The importance of being playful） | 改为“让它们接触**一条**猫戴过的颈圈” |

## 六、存疑题 Look Who Was Talking Q31

结论：**答案 C（neither Chomsky nor Condillac）成立，未改。**

题干（表格第 31 行）是“The development of different languages is related more to environment than biological factors.”。原文 B 段只给出 Condillac 的“语言是一系列发明、口语来自手势语”的理论；这句关于“不同语言差异来自文化/环境而非生理”的话出现在 C 段，是作者自己的引申（“seems obvious when you think of the development of different languages”），并没有归到 Condillac 名下。C 选项“neither”正对应这种“作者引申、未归因于两位学者”的情况；解析也已经明确写出这一点。没有足够证据判定答案错误，按“确有错才改”保留原答案。

## 七、未改项

- 段落标题题 `questions[].question` 只写 “Paragraph”/“Section”、部分为 `null` 的结构问题未动（界面用 `contentHtml` 表格渲染，不影响作答），按要求留待以后。
- 没有改动 `frontend/`、`localapp/app/`、`bankserver/*.mjs` 等代码。

## 八、构建与包内校验

从发布中的 v2 包出发，按包改写 unit/answers/translations 和 manifest，生成 v3。逐包 `node localapp/pack/cli.mjs verify`：

| 包 | 版本 | 变更文件 | CLI 校验文件数 |
|---|---|---|---|
| reading-dec-high | 2 → 3 | 29 | 250 |
| reading-dec-mid | 2 → 3 | 16 | 185 |
| reading-nov-high | 2 → 3 | 25 | 234 |
| reading-nov-mid | 2 → 3 | 25 | 203 |
| reading-extra | 2 → 3 | 26 | 366 |

包内另做了结构复检：答案键除了第一节那处外逐字节不变；译文行数与句子数一致、`sourceTextHash` 与英文句子一致；`sourceArticleHash` 与 `articleJson` 一致；763 处 `boxes` 范围与题号一致；合并后无残留 `A.`、`e.g.`、`p.`、`36).` 类碎片；逐题定位句包含原定位句的全部文本。结果为 0 问题。脚本和日志在 `.qa/ds-fix-reading/`（`build.py`、`merge.py`、`check.py`、`build.log`、`scan.json`）。

## 九、断网升级验证（已有阅读作答记录保留）

在只有 `lo` 的网络命名空间里跑无头 Electron（`unshare -Urn`），用应用自己的题库下载/导入路径完成升级：

1. 启动一个本地假题库，先按 v2 目录提供 5 个旧包；应用通过 `trainer:bank-download` 下载并安装 v2。
2. 在 5 个单元各交一次阅读作答：Sydney Opera House Q11=`four`、Katherine Mansfield Q11=`writers`、Muscle Loss Q23=`three`、A closer examination Q30=`E`、The Exploration Of Mars Q29=`A`，并给 Katherine Mansfield 的一道题写一条笔记。
3. 假题库切到 v3，再通过同一下载/导入路径安装 5 个新包。
4. 升级前后逐字段比对 5 条作答记录的结果对象，全部一致；笔记仍在。
5. 升级后内容检查：Sydney Opera 指令不再有 `NUMBER</strong>R`；A closer examination 的 `terrible).` 已并入整句且 Q30 定位为 `5-7`；Katherine Mansfield 出现完整 `D. H. Lawrence` 句；Mars 首句为 `A. In 1877…` 且无单独段落字母；`The Unsung Sense` Q2 填 `four hundred` 判为正确。

日志：`.qa/ds-fix-reading/verify-electron.log`（含 “Preserved 5 reading attempt records …” 和 “Offline upgrade verification passed”）。

## 十、发布与源站校验

`flock bankserver/.publish.lock node bankserver/publish.mjs --from-pack …` 逐包串行发布；发布前把 v2 硬链接归档到 `.qa/ds-fix-reading/prior-releases/`。发布器没有做任何显示字段规范化（5 包均为 0 个成员变化），线上包与候选包 SHA-256 一致。

| 包 | 发布版本 | 大小（字节） | SHA-256 |
|---|---|---|---|
| reading-dec-high | v3 | 2,073,411 | `1fcadaab…d4e2d4` |
| reading-dec-mid | v3 | 1,102,527 | `93d51301…fff6bf` |
| reading-nov-high | v3 | 1,880,969 | `39534936…1a17` |
| reading-nov-mid | v3 | 1,162,601 | `0158f592…60ed0` |
| reading-extra | v3 | 3,967,052 | `289d4609…4cc9` |

源站（`127.0.0.1:18780`）复验：5 个新包带访问码完整下载 `200`、SHA-256 与目录一致，共 10,186,560 字节；`Range: bytes=0-99` 均返回 `206`；匿名下载均 `401`，匿名目录不含这些包；上一版 v2 的 `HEAD/GET` 仍为 `200`。日志：`.qa/ds-fix-reading/release.log`。

## 十一、复验命令

```bash
cd .
python3 -u .qa/ds-fix-reading/build.py
python3 .qa/ds-fix-reading/check.py
unshare -Urn bash -c 'ip link set lo up && node .qa/ds-fix-reading/verify-electron.mjs'
python3 -u .qa/ds-fix-reading/publish.py archive
python3 -u .qa/ds-fix-reading/publish.py release
python3 -u .qa/ds-fix-reading/publish.py verify
```

所有命令前台执行；访问码只在脚本内读取，未打印；未 push，未改代码。

## 十二、产物

- 构建脚本与中间结果：`.qa/ds-fix-reading/{build.py,merge.py,check.py,scan.py,scan.json,build-records.json,frag-dump.txt}`
- 候选包：`.qa/ds-fix-reading/packs/*.ieltspack`
- 日志：`.qa/ds-fix-reading/{build.log,check.log,verify-electron.log,release.log}`
- 旧版归档：`.qa/ds-fix-reading/prior-releases/<包>/2.ieltspack`
