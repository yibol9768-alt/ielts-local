# A3 听力题包抽检报告

- 检查日期：2026-12-07
- 范围：`./bankserver/packs/` 下全部听力子包的最新版本（`listening-yearly-high` 整包 v1，`listening-yearly-high-01`…`-09` 分卷的最新版；`listening-recall-only` v1 只有目录没有单元，见下）
- 方式：只读。全量自动核对 341 个单元 / 3410 道题，另对每个包随机抽 10 题（共 90 题）人工读题核对；对包内全部 341 个音频做 ffprobe + ffmpeg 全解码；对全部 `media:` 引用做存在性核对。
- 结论：**没有发现答案错误**。抽样的 90 道题答案都能由讲稿支撑（58 道逐字/等价、32 道同义替换，逐题读过对应句子）；音频与媒体引用全部合格。共 13 条内容/元数据问题，全部为中等或低严重度，集中在「证据句（句子）不是讲稿逐字原文」「讲稿与答案拼写不一致」「数据清洗残留」三类。

## 最严重的 5 条

| # | 包 | 位置 | 问题 |
|---|---|---|---|
| 1 | listening-yearly-high-04 | `content/units/2017124496903344130.json`（Children's Humour Research Q40） | 「句子」字段里残留编者备注 `(Wait, looking at the previous sentence for the answer)`，会原样显示给用户 |
| 2 | listening-yearly-high-04 | `content/units/2033420799996166145.json`（Buildings Made Of Plastic Q27） | 该题没有「解析」条目，且「句子」字段重复两条；用户点开解析看到的是重复证据句与空白解析 |
| 3 | listening-yearly-high-01 | `content/units/2017124496731377666.json`（Upper Provence Folk Festival Q3） | 讲稿写 `Donaldson Farm`，答案与拼写是 `D-O-N-A-L-S-O-N`（Donalson）——学生按「原文」找不到答案写法 |
| 4 | listening-yearly-high-01 | `content/units/2017124496710406146.json`（Library Services Q1） | 讲稿 S15 写 `Skellan Street`，答案/拼写是 `S-K-E-L-L-A-R-N`（Skellarn），讲稿错一个字母 |
| 5 | listening-yearly-high-04 | `content/units/2020700164782129153.json`（Nursing Course Q25） | 证据句与解析写 `managing your time`，讲稿 S44 是 `rationalizing your time`；答案 E（manage time properly）正依赖这句 |

其余同类问题（用词不一致、改写、残留标记）见下表。

## 问题表

> “包 id”列写了 `listening-yearly-high` 表示整包里同样存在（分卷与整包内容一致，见后文）。

| 包 id | 文件内路径 | 问题 | 建议改法 |
|---|---|---|---|
| listening-yearly-high-04（整包同） | `content/units/2017124496903344130.json` | Q40「句子」含编者备注 `(Wait, looking at the previous sentence for the answer)`，且把 3 句用 `...` 拼接 | 删掉括号备注，只保留逐字证据句（或拆成两条「句子」） |
| listening-yearly-high-04（整包同） | `content/units/2033420799996166145.json` | Q27 无「解析」（analyses 只有两条相同的「句子」）；证据句重复 | 补一条「解析」；「句子」去重 |
| listening-yearly-high-01（整包同） | `content/units/2017124496731377666.json` | Q3 讲稿 `Donaldson Farm` vs 答案 `Donalson` / 拼写 `D-O-N-A-L-S-O-N` | 核对音频后统一拼写（转写疑似多了一个 `d`） |
| listening-yearly-high-01（整包同） | `content/units/2017124496710406146.json` | Q1 讲稿 `Skellan Street` vs 答案 `Skellarn` | 讲稿改为 `Skellarn Street`（或按音频复核） |
| listening-yearly-high-04（整包同） | `content/units/2020700164782129153.json` | Q25 证据句/解析 `managing your time` vs 讲稿 `rationalizing your time` | 核对音频；二者统一（答案选项为 manage time properly，讲稿更像 ASR 误识） |
| listening-yearly-high-04（整包同） | `content/units/2020662021747998721.json` | Q26 证据句/解析 `customer relationship management` vs 讲稿 S62 `customer interaction management` | 核对音频后统一；解析里“文中拼写为 S-A-G”一句也需核对（讲稿里没有该拼写） |
| listening-yearly-high-02（整包同） | `content/units/2021767613266886657.json` | Q9 证据句 `Stephen Honeywell` vs 讲稿/卷面 `Steven`；证据句结尾带中文句号「。」 | 改为 `Steven`，去掉中文标点 |
| listening-yearly-high-02（整包同） | `content/units/2017124496785903618.json` | Q12 证据句 `"kee-wee, kee-wee."` vs 讲稿 `"Kiwi, kiwi."` | 按音频统一拟声写法 |
| listening-yearly-high-02（整包同） | `content/units/2017124496785903619.json` | Q15 证据句是改写句 `This benefit is available to everyone`，讲稿原句为 `It's for anyone, from cleaners to directors, with a minimum of three months' service.` | 换成逐字引用（答案 C 三个月在原文里有依据） |
| listening-yearly-high-02（整包同） | `content/units/2017124496794292226.json` | Q14 证据句末尾混入选项文字 `Work adversely affected private life.` | 删除选项文字，只留讲稿原句 |
| listening-yearly-high-02（整包同） | `content/units/2021731941856411650.json` | Q9「句子」字段重复两条（内容完全相同） | 去重 |
| listening-yearly-high-03 / -04 / -06（整包同） | `content/units/2017124496853012481.json`（Debate Planning Q23）、`2019626461361176578.json`（Study Syndicate Q24）、`2019625014762504194.json`（Stone Point Q21、Q24） | 证据句里残留题号标记 `(23)`、`(24)`、`(21)`（讲稿本身干净，只有 analyses 里有） | 批量清洗「句子」字段中的 `(数字)` 标记 |
| listening-yearly-high（整包 v1） | `manifest.json` | `counts` 写 `units: 342 / questions: 3420 / answers: 342`，实包为 341 / 3410 / 341（无缺答案、无孤儿答案文件） | 重新生成清单（计数随实际内容） |

另有 2 处不是缺陷、但值得知道：

| 包 id | 位置 | 说明 |
|---|---|---|
| listening-yearly-high-02（整包同） | Kiwi Fact Sheet Q14，答案 `fly` | 讲稿只有 `flightless bird`，需要词形转换；现有解析已明确说明“填动词原形 fly” |
| listening-yearly-high-07（整包同） | Western Train Incidence Report Q8，答案 `445` | 需把 100 + 345 相加；现有解析已给出算式 |

## 全量自动核对结果

对 3410 题逐题检查：答案是否在 `sentenceIndex` 指向的句子（区间）里出现、`sentenceIndex` 是否落在讲稿句子范围内、答案字母是否在该题选项里、解析是否与答案矛盾、证据句是否出自讲稿。

| 包 id | 版本 | 单元 | 题数 | 填空答案命中 | 字母题（可自动/无选项文本/同义替换） | 未命中（需推理） | 内容警告 | 提示 |
|---|---|---|---|---|---|---|---|---|
| listening-yearly-high-01 | v2 | 38 | 380 | 355/355 | 13/0/12 | 0 | 2 | 30 |
| listening-yearly-high-02 | v1 | 38 | 380 | 274/275 | 31/19/55 | 1 | 4 | 169 |
| listening-yearly-high-03 | v1 | 38 | 380 | 22/22 | 83/82/193 | 0 | 0 | 591 |
| listening-yearly-high-04 | v2 | 38 | 380 | 119/119 | 57/21/183 | 0 | 5 | 408 |
| listening-yearly-high-05 | v1 | 38 | 380 | 373/373 | 0/2/5 | 0 | 0 | 58 |
| listening-yearly-high-06 | v2 | 38 | 380 | 332/332 | 21/5/22 | 0 | 0 | 103 |
| listening-yearly-high-07 | v2 | 38 | 380 | 215/216 | 39/38/87 | 1 | 0 | 240 |
| listening-yearly-high-08 | v2 | 38 | 380 | 198/198 | 37/38/107 | 0 | 0 | 238 |
| listening-yearly-high-09 | v2 | 37 | 370 | 245/245 | 33/21/71 | 0 | 0 | 148 |
| listening-yearly-high（整包） | v1 | 341 | 3410 | 2133/2135 | 314/226/735 | 2 | 11 | 1985 |

说明：

- “未命中”两处就是 `fly`、`445` 两道需推理/加法的题，不是答案错；其余 2133/2135 道填空题的答案都能在指定句子中逐字或等价命中（英文数字拼写、`$1700`、`7:30`/`seven thirty`、`K-E-double R-I-D-G-E` 等写法差异由脚本做等价处理）。
- `sentenceIndex` 全部合法（0 条越界/格式错），区间跨度中位数 2 句、p90 4 句、最长 10 句（区间表示说话人整段，属正常）。
- 题干字母题共 1275 道：314 道选项文本在讲稿逐字出现；735 道靠同义替换（已人工抽查，答案正确）；226 道没有选项文本（地图题只有字母，或“Choose TWO”第二小题的选项挂在组内第一题上），无法自动核对。
- 解析：整包 3410 题只有 1 条缺解析（就是上面 Q27）；数字/字母与答案矛盾的解析 0 条；782 条解析是中文转述、没有直接引用英文答案，属风格问题（抽样人工核对与答案一致）。
- 分卷与整包一致：整包 3410 题的问题条目与 9 个分卷合并后完全相同（同一批 13 条问题），说明分包打包没有引入额外错误。

## 音频与媒体检查

对每个包 `media/` 下全部 mp3 做 `ffprobe`（编码、时长）+ `ffmpeg -f null -` 全解码，并检查每个 `media:` 引用都能在包内找到。

| 包 id | 音频文件 | 总时长 | 最短/最长 | 解码失败 | 悬空媒体引用 |
|---|---|---|---|---|---|
| listening-yearly-high-01 | 38 | 3.9 h | 291 / 467 s | 0 | 0 / 38 |
| listening-yearly-high-02 | 38 | 4.1 h | 318 / 503 s | 0 | 0 / 42 |
| listening-yearly-high-03 | 38 | 4.2 h | 323 / 506 s | 0 | 0 / 53 |
| listening-yearly-high-04 | 38 | 4.4 h | 326 / 585 s | 0 | 0 / 41 |
| listening-yearly-high-05 | 38 | 4.4 h | 331 / 546 s | 0 | 0 / 39 |
| listening-yearly-high-06 | 38 | 4.3 h | 291 / 493 s | 0 | 0 / 39 |
| listening-yearly-high-07 | 38 | 4.2 h | 293 / 506 s | 0 | 0 / 46 |
| listening-yearly-high-08 | 38 | 4.3 h | 347 / 497 s | 0 | 0 / 44 |
| listening-yearly-high-09 | 37 | 4.2 h | 291 / 531 s | 0 | 0 / 42 |
| listening-yearly-high（整包） | 341 | 37.9 h | 291 / 585 s | 0 | 0 / 384 |

- 341 个 mp3 全部为 44.1 kHz 立体声（抽查文件均为 192 kbps），`ffmpeg` 全解码 0 条错误输出，时长均 > 0（4 分 51 秒 ~ 9 分 45 秒）。
- 音频时长比讲稿最后一句 `end_time` 长 30–61 秒，全部是文件末尾静音（`silencedetect` 抽查：末尾 59.5 秒静音，即“检查答案”的停顿），不是缺转写。
- 媒体引用（9 个分卷合计 384 条 / 整包 384 条）全部能在包内找到，无悬空；包内也没有未被引用的媒体。

### listening-recall-only（v1）

该包 `counts.units = 0`，只有 6 个文件（`content/catalog/*` 目录与热榜、`manifest.json`），没有卷面、答案和音频，`counts.mediaMissing = 79`。按 A3 的口径没有可检的题与音频；79 条缺失媒体是目录/热榜里引用的图表（包内无单元，应用里表现为缺图），不属于本次「听力题包抽检」的判定范围，仅记录在此。

## 附录：每包随机抽 10 题（seed=7）人工核对

**listening-yearly-high-01（v2）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | Birthday Party Booking | 1 | matching | B（Star Hotel） | 20-22 | 同义替换* | They're all fairly suitable, and they're in really nice locations. The |
| 2 | Winshon Farm | 1 | single-choice | C（38 people.） | 11-12 | 逐字/等价 | Well, firstly, what kind of accommodation have you got? We've got eigh |
| 3 | London Relocation Service | 6 | fill-in-the-blank | station | 51-53 | 逐字/等价 | Now, my husband doesn't want to spend too long commuting to work every |
| 4 | Upper Provence Folk Festival | 10 | fill-in-the-blank | nurse | 46-49 | 逐字/等价 | Yes, there will be a nurse available at all times. You can consult her |
| 5 | Renting an Apartment | 6 | fill-in-the-blank | 1 November / November 1 / 1st November / November 1st | 55-57 | 逐字/等价 | Well, it's October the seventeenth today, so we're probably looking at |
| 6 | Volunteer Application | 7 | fill-in-the-blank | guitar | 63-64 | 逐字/等价 | Actually, I can play the guitar, but I haven't done much for a while,  |
| 7 | Northside Childcare | 8 | fill-in-the-blank | books | 43-44 | 逐字/等价 | Laura and Andrea like swimming and playing outsides, while my son is q |
| 8 | Australia Holiday | 7 | fill-in-the-blank | cultural centre / cultural center | 68-70 | 逐字/等价 | We'd definitely like to visit the cultural center. Yes, that's very po |
| 9 | Activity Holidays | 9 | fill-in-the-blank | wetsuit | 65-67 | 逐字/等价 | We provide all safety equipment, riding hats, life jackets, etc., free |
| 10 | Getaway Tours | 9 | fill-in-the-blank | coastal | 52 | 逐字/等价 | The ride begins on a mountain trail and finally brings you down to the |

**listening-yearly-high-02（v1）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | Connections Program | 15 | matching | H（vetting） | 27-28 | 逐字/等价 | To begin with, we ask you to make a phone call to our vetting people.  |
| 2 | Ocean Edge Hotel Plan | 15 | single-choice | C（people working locally who go ） | 26 | 同义替换* | What we've noticed recently, though, is that we're getting more and mo |
| 3 | RDA Horse Riding | 20 | multiple-choice | E（recognising difficulties of di） | 34 | 同义替换* | And it also saddens me how unaware some of the stables can be about th |
| 4 | Ned Kelly Avenue | 12 | map | A | 26-29 | 逐字/等价 | The student health center is located about half a kilometer straight n |
| 5 | Weekend Travel Break in Valleya | 1 | fill-in-the-blank | garden | 13 | 逐字/等价 | Additionally, you'll enjoy a delightful view of the garden from your r |
| 6 | Fruit-Picking Job | 7 | fill-in-the-blank | back | 53-55 | 逐字/等价 | Do you have any medical problems like high blood pressure, heart disea |
| 7 | Foxton Bay Resort | 6 | fill-in-the-blank | milk | 32-35 | 逐字/等价 | Will there be any provisions when we arrive? Certainly. When you arriv |
| 8 | Hampton Hostel Application | 7 | fill-in-the-blank | dancing | 43-46 | 逐字/等价 | Do you have any hobbies or activities you do in your free time? Sarah, |
| 9 | Opening A Bank Account | 10 | fill-in-the-blank | interview | 64-65 | 逐字/等价 | If I want to apply for a credit card, can I also do that today? Yes, b |
| 10 | International Club | 2 | fill-in-the-blank | main | 36-40 | 逐字/等价 | Do you know the University Center? Yes, I think so. We meet there in t |

**listening-yearly-high-03（v1）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | Climate Allergies | 28 | matching | A（greatest change recorded for o） | 63-69 | 逐字/等价 | In the Netherlands, we've got complete data for all three plants. So w |
| 2 | Hospitality Training Courses | 13 | single-choice | A（porter） | 23 | 逐字/等价 | A porter's role is more important than many people realize because gue |
| 3 | Community Centre Plan | 11 | multiple-choice | A（a class list  ） | 10-14 | 逐字/等价 | Now, when participants check in for their first dancing session, they  |
| 4 | Barton House | 18 | map | C | 35-36 | 同义替换* | Now, let's take a look at other interesting places this site has to of |
| 5 | Waste Sorting | 11 | fill-in-the-blank | waterproof | 8-11 | 逐字/等价 | First, there’s the sorted collection bins themselves. They’re made of  |
| 6 | Biogas Plant V1 | 30 | map | C | 63-65 | 同义替换* | Finally, the discharge pipe. This pipe is located on the side near the |
| 7 | Debate Planning | 27 | matching | B（give a handout of key points） | 55-59 | 同义替换* | We could talk about that and write the main information on the board.  |
| 8 | International Week Celebration | 15 | single-choice | C（parking lot） | 26-27 | 逐字/等价 | Unfortunately, for large outdoor activities, we aren't allowed to use  |
| 9 | Eyesaver Charity | 14 | single-choice | A（glasses for the patients  ） | 18-21 | 逐字/等价 | Many people are passionate about charity cause and have been inquiring |
| 10 | Burnside Fitness Centre | 14 | map | F | 16 | 同义替换* | At the top right corner of the map, we have the men's fitting room whe |

**listening-yearly-high-04（v2）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | Dissertation On Water Pumps | 28 | matching | C（effective way of keeping up-to） | 66-68 | 同义替换* | Go to a lot of different workplaces just to see how things are done. I |
| 2 | Mosquito Nets | 24 | single-choice | C（may have difficulty obtaining ） | 38-42 | 同义替换* | The chemicals used nowadays are safe, even if people sleep under them  |
| 3 | Foot Injuries | 29 | multiple-choice | B（weight-training） | 65-70 | 同义替换* | I looked at the aftercare program of a male sprinter who was allowed t |
| 4 | Biogas Plant V2 | 22 | map | G | 24-25 | 同义替换* | That's right. And that's slurry on the base of the larger tank. |
| 5 | Red King Crab | 31 | fill-in-the-blank | South | 8 | 逐字/等价 | Tracking devices placed on several individuals revealed they originall |
| 6 | Economic Lecture Discussion | 27 | matching | C（Both Alice and Tim） | 56-58 | 同义替换* | I will say that this course is giving us many opportunities to expand  |
| 7 | Dolphins Presentation | 26 | matching | B（swim in unusually large groups） | 34-35 | 同义替换* | The dusky dolphin is especially interesting because you know how all t |
| 8 | Water hyacinth | 27 | matching | D（can produce materials for plan） | 51-52 | 同义替换* | First, the cut-down water hyacinth is left to dry under the sun for a  |
| 9 | Chumbe Nature Reserve | 30 | multiple-choice | D | 75-81 | 同义替换* | We'll give you some contact details. But if you've got time, wouldn't  |
| 10 | Experiment Topics | 22 | matching | G（cheap to do  ） | 21-22 | 同义替换* | Yes, and it wasn't expensive. We brought four different brands of cere |

**listening-yearly-high-05（v1）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | Supermarket Layout | 38 | matching | F（Slow-moving products） | 26-27 | 同义替换* | Consumers tend to assume that items on display at the end of an aisle  |
| 2 | History of Bicycles | 38 | multiple-choice | C（Rate of speed） | 76 | 同义替换* | Changing gears is what makes those fast speeds possible. |
| 3 | Gastropods | 38 | fill-in-the-blank | forests | 41-43 | 逐字/等价 | Habitats with a long, stable history tend to support the biggest range |
| 4 | Insects and Pest Control | 31 | fill-in-the-blank | fruit trees | 9 | 逐字/等价 | Bees help plants in the process of pollination, and thus are necessary |
| 5 | Jatropha | 37 | fill-in-the-blank | digestion | 28 | 逐字/等价 | For example, the boiled leaves can do much to relieve the suffering of |
| 6 | Vegetable Cultivation | 36 | fill-in-the-blank | spring | 28-29 | 逐字/等价 | Many crops, including spinach, peas, and radishes, are ideally sown at |
| 7 | Heat Pump Field Trial | 37 | fill-in-the-blank | radiators | 20 | 逐字/等价 | This field trial monitored two central heating systems, radiators, and |
| 8 | Solar Water Purifier | 40 | fill-in-the-blank | collection tank | 38 | 逐字/等价 | The droplets of water slowly run down the glass to a collection tank r |
| 9 | Fish Farming | 32 | fill-in-the-blank | tuna | 16-17 | 逐字/等价 | Most of them prefer fish with special features, such as tuna. It is a  |
| 10 | Cloud Science | 32 | fill-in-the-blank | sheet | 10 | 逐字/等价 | Another type, in contrast, was more spread out and flat, resembling a  |

**listening-yearly-high-06（v2）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | Stone Point Historical Site | 25 | matching | D（check author's details） | 45 | 同义替换* | For the early Māori inhabitation section, we have to look at the mater |
| 2 | Outdoor Education Center | 15 | single-choice | A（The first ten parents to sign ） | 24-27 | 同义替换* | Turning to the question of parent attendance, in the past, we've had t |
| 3 | Chimpanzee Behaviours | 39 | multiple-choice | B（They learn things by copying h） | 32 | 同义替换* | In addition, next week's episode will focus more closely on how chimpa |
| 4 | Lecture on airport design | 31 | fill-in-the-blank | bus station | 7-8 | 逐字/等价 | So if we start by going back to, um, the nineteen sixties and seventie |
| 5 | Company Outsourcing | 35 | fill-in-the-blank | employee first | 28 | 逐字/等价 | I suggest that the motto by which your management operates will be emp |
| 6 | The archaeological site of Trimera | 33 | fill-in-the-blank | survey | 16 | 逐字/等价 | However, it was not until nineteen eighty-two that a Swedish archaeolo |
| 7 | St Ninian's Isle | 32 | fill-in-the-blank | birds / seabirds | 12-15 | 逐字/等价 | Another interesting point about the island today is that it does not h |
| 8 | Human Migration To The Americas | 36 | fill-in-the-blank | boats | 23 | 逐字/等价 | Although no boats have been discovered yet to support this theory, we  |
| 9 | Employment Survey On Graduates | 37 | fill-in-the-blank | problem-solving | 22 | 逐字/等价 | And finally, a lot of them said that what they learned about approache |
| 10 | Oxytocin and Trust | 38 | fill-in-the-blank | expectations | 38 | 逐字/等价 | The Nash equilibrium's game theory, the first participant will make th |

**listening-yearly-high-07（v2）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | Education House | 21 | matching | F（old air is removed） | 13-16 | 同义替换* | Firstly, on the left-hand side of the roof, there's a cooling tower. Y |
| 2 | Willows Studies | 25 | single-choice | B（there will be less disturbance） | 37-40 | 同义替换* | Can we do it as a group? I'm afraid not, Bella. I want to give each of |
| 3 | Human Geography Course | 27 | multiple-choice | B（They will limit the scale of t） | 48-56 | 同义替换* | We know roughly what we're doing, but have you got any more definite t |
| 4 | Bridge To Brisbane Fun Run | 17 | map | B | 34-35 | 同义替换* | After they finish, the runners will also want their belongings, and al |
| 5 | Holiday On Jackson Island | 9 | fill-in-the-blank | car | 95-101 | 逐字/等价 | Well, how did you get around when you were there? We wanted to get a m |
| 6 | Elephants And Farms | 28 | single-choice | A（some elephants reacted to it i） | 52-53 | 同义替换* | Exactly. But what surprised the researchers was from the seventeen her |
| 7 | Summer Camp Work | 5 | fill-in-the-blank | training | 44-46 | 逐字/等价 | Well, that all sounds great. But about the job, do I just pick it up a |
| 8 | Three Job Positions | 5 | fill-in-the-blank | driver | 43-44 | 逐字/等价 | Are there any other roles beginning later in the day? Yes, there’s an  |
| 9 | Canadian Maple Syrup | 39 | fill-in-the-blank | competition | 45-46 | 逐字/等价 | Producing maple syrup is a very labor-intensive process, making it an  |
| 10 | Western Train Incidence Report | 1 | fill-in-the-blank | Smithers | 10-15 | 逐字/等价 | First, let me take some details. What's your name, please? My name is  |

**listening-yearly-high-08（v2）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | Driving License | 18 | matching | G（additional lanes） | 36-37 | 同义替换* | The city of Cardiff has tackled traffic flow in a different way. It re |
| 2 | Research On Work Absence | 24 | single-choice | B（details of employment） | 28-30 | 同义替换* | Yes. Obviously, you'll need overall absence figures, though it's unlik |
| 3 | Home Features And Buying Advice | 12 | multiple-choice | E | 15-16 | 同义替换* | I looked through your profile, and it said that you have a large famil |
| 4 | Rivermead School | 15 | map | C | 31-32 | 同义替换* | First of all, the theater. That's opposite car park P two on the south |
| 5 | School Building Design | 31 | fill-in-the-blank | factory | 9-11 | 逐字/等价 | The architects here fundamentally challenged the nineteenth century in |
| 6 | Maori Arts And Design | 40 | fill-in-the-blank | ancestors | 39-40 | 逐字/等价 | Within the village, the practice developed of carving vertical posts s |
| 7 | Horseback-trip | 7 | fill-in-the-blank | back | 46-49 | 逐字/等价 | Okay, so what are your tips for a horseback riding weekend? Well, I'd  |
| 8 | The New Zealand Artist Will Burton | 35 | fill-in-the-blank | photographs | 21-22 | 逐字/等价 | Now, it's perhaps not surprising that most of the artwork he produced  |
| 9 | Australian Overseas Relocation Agency | 4 | fill-in-the-blank | apartment | 32-34 | 逐字/等价 | Let's start with the accommodation you need. Would you prefer a house  |
| 10 | Treadle Pump | 34 | fill-in-the-blank | coastal regions | 16-17 | 逐字/等价 | Initially designed for use in the rural areas of Eastern India, the tr |

**listening-yearly-high-09（v2）随机抽 10 题（seed=7）**

| # | 单元 | 题 | 题型 | 答案 | si | 答案句命中 | 人工核对 |
|---|---|---|---|---|---|---|---|
| 1 | The Just In Time Supply | 27 | matching | D（Too sudden） | 49-52 | 同义替换* | And what about my transitions from one section to the next? Well, you  |
| 2 | Bike Renting Centre V2 | 13 | single-choice | B（about 10 seconds to take it fr） | 13-14 | 逐字/等价 | Once you've chosen your bike, you can then go to where the bikes are s |
| 3 | Biblio Stack | 11 | map | C | 6-9 | 同义替换* | The building is on seven floors and is circular, as you can see, and w |
| 4 | Transhumance | 36 | fill-in-the-blank | grain | 29-29 | 逐字/等价 | They build up contacts with other communities, and in some cases, they |
| 5 | Furniture Store Enquiry | 10 | fill-in-the-blank | garage | 104-106 | 逐字/等价 | And the nearest neighbors are in the village, but just leave it in the |
| 6 | Tourism Survey | 6 | fill-in-the-blank | older than 40 | 43-46 | 逐字/等价 | And would you mind telling me whether you are under 20, between the ag |
| 7 | Comparison Of Teaching Methods | 37 | fill-in-the-blank | translation | 19 | 逐字/等价 | Additionally, it was found that translation played a more significant  |
| 8 | Countryside Holiday | 8 | fill-in-the-blank | Cheffins | 64-69 | 逐字/等价 | I'll need your personal details. What's your surname? Cheffins. That's |
| 9 | Arizona-travel Advice | 7 | fill-in-the-blank | fireworks | 68-70 | 逐字/等价 | So lots of fireworks? As soon as the sun goes down. People come from m |
| 10 | Graphical Symbol | 39 | fill-in-the-blank | packaging | 31-31 | 逐字/等价 | As a result, much time and money has been pumped into the development  |

\* 同义替换：答案选项的英文未逐字出现在讲稿，靠改写表达，已人工读句核对答案正确。

## 检查方法与命令

所有检查只读，脚本放在 `./.qa/ds-A3/`，中间产物在 `tmp/opencode/ds-A3/`。

| 脚本 | 作用 |
|---|---|
| `analyze.mjs` + `lib.mjs` | 逐题核对：`sentenceIndex` 合法性、答案是否落在指定句（含数字词/拼写/日期/`o'clock` 等价化）、答案字母是否在选项里、解析与答案是否矛盾、证据句是否出自讲稿；输出 JSON 与每包 10 题抽样 |
| `refs-check.mjs` | 扫描所有 `content/**/*.json` 里的 `media:` 引用，对照 `manifest.json` 的 `files` 检查缺件/未引用 |
| `audio-one.sh` / `audio-summary.mjs` | 单个 mp3 的 `ffprobe` 时长与编码、`ffmpeg` 全解码错误数；汇总并与讲稿 `end_time` 比较 |
| `inspect-q.mjs` | 按单元 + 题号打印题干、选项、答案、解析、讲稿上下文（人工复核用） |
| `scan-analyses.mjs` / `scan-letter-conflict.mjs` | 扫描解析缺失、证据句重复、`(数字)`/编者备注残留、解析提到与答案不同的选项字母 |
| `run-all.sh` | 对单个包串起解包 → 文本核对 → 媒体引用 → 音频解码 |

主要命令（以 `listening-yearly-high-01/2.ieltspack` 为例，其余包同理）：

```bash
cd ./.qa/ds-A3
# 1) 只解出文本内容（不碰原包）
unzip -o -q ./bankserver/packs/listening-yearly-high-01/2.ieltspack \
  'content/*' 'answers/*' 'manifest.json' -d tmp/opencode/ds-A3/listening-yearly-high-01-v2
# 2) 逐题核对 + 抽 10 题（固定 seed，可复现）
node analyze.mjs tmp/opencode/ds-A3/listening-yearly-high-01-v2 \
  --json tmp/opencode/ds-A3/analysis-listening-yearly-high-01-v2.json --sample 10 --seed 7
# 3) 媒体引用存在性
node refs-check.mjs tmp/opencode/ds-A3/listening-yearly-high-01-v2
# 4) 音频：解出 media 后对每个 mp3 跑 ffprobe + ffmpeg 全解码（8 路并行）
unzip -o -q ./bankserver/packs/listening-yearly-high-01/2.ieltspack 'media/*' -d tmp/opencode/ds-A3/audio/listening-yearly-high-01-v2
cd tmp/opencode/ds-A3/audio/listening-yearly-high-01-v2 && \
  find media -type f -name '*.mp3' | sort | xargs -P 8 -d '\n' -I{} \
  ./.qa/ds-A3/audio-one.sh {} > tmp/opencode/ds-A3/audio-listening-yearly-high-01-v2.tsv
node ./.qa/ds-A3/audio-summary.mjs \
  tmp/opencode/ds-A3/audio-listening-yearly-high-01-v2.tsv \
  tmp/opencode/ds-A3/listening-yearly-high-01-v2
# 5) 一次性跑全套
./run-all.sh listening-yearly-high-01/2 listening-yearly-high/1
```

人工复核用：

```bash
node inspect-q.mjs tmp/opencode/ds-A3/listening-yearly-high-04-v2 2017124496903344130 40
node scan-analyses.mjs          # 解析缺失 / 证据句重复 / (数字) 残留
node scan-letter-conflict.mjs   # 解析提到的选项字母与答案不一致
```

判定口径：

- 填空题：答案（或 `acceptedAnswers` 任一项）出现在 `sentenceIndex` 指向的句子区间内即算命中；比较时把英文数字串（`seventy-six`）、序号（`8th`）、金额（`$1700`）、时间（`7:30`/`seven thirty`/`seven o'clock`）、逐字母拼写（`K-E-double R-I-D-G-E`）都归一化，避免误报。
- 选择题/配对/地图：答案是选项字母，需要把选项文本拿到讲稿里比；只有字面出现才算「可自动命中」，靠改写的记为「同义替换」，人工读句核对；地图题没有选项文本（依赖图片）单独标注。
- 音频：`ffprobe` 拿到时长且 > 0，并且 `ffmpeg -v error -i x -f null -` 没有任何错误输出，才算通过。

## 局限

1. 图片类题目（地图、平面图，共 185 道）的选项是图上字母，脚本只能核对答案字母在 A–J 范围内、解析与讲稿是否自洽，无法替代看图核对坐标。
2. 同义替换类选择题（735 道）的“答案是否成立”靠人工抽样（每包 10 题里有 1–7 道），没有逐题人工过一遍。
3. 讲稿与音频是否逐字一致无法自动验证；本次发现的“讲稿拼写与答案不一致”（Donaldson/Skellan 等 6 处）只能提示，最终以音频为准。
4. 抽样用固定 seed（7），结论可复现但不覆盖全部题目；全量自动核对覆盖所有题，但只验证上述可判定项。
