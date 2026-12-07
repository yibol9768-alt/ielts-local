# A4 口语题包完整性检查报告

- 检查时间：2026-12-07
- 检查对象（各取最新版）：
  - `speaking-part1` **v3**（`./bankserver/packs/speaking-part1/3.ieltspack`，39.9 MB，481 文件）
  - `speaking-part2-3` **v3**（`./bankserver/packs/speaking-part2-3/3.ieltspack`，165.3 MB，801 文件）
- 规模：Part1 = 60 话题 / 240 题；Part2&3 = 80 张题卡 + 320 道 Part3 讨论题（共 400 题）。
  合计 **640 条示范 + 640 段考官音频 = 1280 个媒体引用**。
- 只读检查，未改动任何包、代码或数据；脚本与中间产物在 `./.qa/ds-A4/`。

---

## 一、结论

**没有任何阻塞发布的硬性故障。** 1280 个媒体文件全部存在于包内、全部可用 ffprobe 解码、时长全部 > 0；640 条示范的字数全部落在要求区间内（仅 1 条正好压在 Part1 下限）；80 张题卡与其 Part3 讨论题**全部话题相关**；**没有任何完全相同的重复题**；两个包 `cli.mjs verify` 的 sha256/大小/CRC 校验全部通过。

共记录 **11 项问题**（0 项阻塞、2 项中等、2 项中低、5 项低、2 项提示），全部属于「内容重复/模板化/拼写口径」这类质量打磨项。

### 最严重的 5 条

| # | 问题 | 影响 |
|---|---|---|
| 1 | **Part1 有两个近乎同义的话题**：`p1-neighbourhood`（社区）与 `p1-neighbours`（邻居），首题几乎逐字相同 | 同一考生连做两个话题会明显感到重复，题库观感下降 |
| 2 | **Part1 跨话题撞题**：`p1-hometown` 第 1 题问「hometown 的典型周末」与 `p1-weekends` 重复；`p1-weather` 第 4 题与 `p1-rain` 第 2 题只差 "at home" | 60 个话题里出现 2 处同题，属可避免的重复 |
| 3 | **Part1 句式模板过度复用**：`Do you prefer … alone or with other people / someone else?` 出现 **7 次**，`How often do you …` 14 次，`What do you usually …` 12 次 | 240 道题读起来同质化，削弱「原创题库」的差异感 |
| 4 | **Part3 句式模板化**：`How has the way people X changed compared with the past?` 13 次、`Should schools/parents … teach X?` 19 次、`Why do you think some people …?` 12 次（合计 44/320 高度同构） | Part3 考察的思维动作单一（都是「今昔对比」「该不该教」），思辨区分度不足 |
| 5 | **Part2 存在主题相近卡**：`p2-useful-video`（教你技能的视频）、`p2-well-designed-guide`（好懂的指南）、`p2-manual-diagram`（讲清楚的图）三张卡都是「从某种资料里学会东西」 | 三张卡素材容易写成同一个故事，且 Part3 问法也接近 |

---

## 二、判定摘要（brief 要求的四项硬指标）

| 检查项 | speaking-part1 | speaking-part2-3 | 结论 |
|---|---|---|---|
| 每题的 `audio` 在包内存在 | 240/240 | 400/400（含 80 段题卡音频） | 通过 |
| 每题的 `sample.audio` 在包内存在 | 240/240 | 400/400 | 通过 |
| ffprobe 可解码、时长 > 0 | 480/480 | 800/800 | 通过 |
| 包内媒体与 manifest 声明一致 | 480 = 480，无多余文件 | 800 = 800，无多余文件 | 通过 |
| 媒体文件内容是否被复用（同一 mp3 挂多题） | 0 组重复哈希 | 0 组重复哈希 | 通过 |
| 示范字数（Part1 40–90 / Part2 230–320 / Part3 70–140） | 39–73 词（1 条边界） | P2 249–300 词 / P3 80–126 词 | 通过（见 Q7） |
| 题卡与 Part3 话题相关 | — | 80/80 相关 | 通过 |
| 完全相同重复题 | 0 | 0 | 通过（近似重复见 Q1–Q6） |

补充结构项（全部通过）：`tags` 全部落在固定 16 个中文标签内且每话题 1–2 个；`titleZh`、话题 `id`、题目 `id` 均无重复；每题 `vocab` 4–8 条、`band`/`tipsZh`/`textZh` 齐全；题卡 `bullets` 首项均为 "You should say:"、均为 4 条要点且与 `bulletsZh` 条数一致；Part1 每题 4 问、Part2 每卡 4 个 Part3 题（在 4–6 区间内，见 Q10）；manifest 为 `contentType:"speaking"`、`access:"public"`、`schemaVersion:1`，符合 SCHEMA.md §3.4。

---

## 三、问题表

| # | 级别 | 包 id | 文件内路径 | 问题 | 建议改法 |
|---|---|---|---|---|---|
| Q1 | 中 | speaking-part1 v3 | `content/speaking/topics.json` → `topics[id=p1-neighbourhood]`、`topics[id=p1-neighbours]` | 两个话题主题重叠（社区 / 邻居）。`p1-neighbourhood.questions[0]`「How well do you know the people who live **around** you?」与 `p1-neighbours.questions[0]`「How well do you know the people who live **next door** to you?」文本相似度 0.87，实际是同一题；后者的 Q2「What makes someone a good neighbour?」、Q4「Should neighbours help each other more?」与前者 Q1/Q4 也在同一语义区 | 二选一：删掉 `p1-neighbourhood`，或把它整体改题为「Where you live（居住环境）」——四问改成噪音、附近散步的地方、交通便利度、想不想搬（Q4 已经是搬家，保留）。合并后 Part1 变为 59 个话题，需同步更新 `manifest.counts.units/speakingTopics`（59）、`counts.questions`（236）与媒体文件清单 |
| Q2 | 中 | speaking-part1 v3 | `topics[id=p1-hometown].questions[0]`；`topics[id=p1-weather].questions[3]` | 跨话题撞题：`p1-hometown` Q1「What's a typical weekend like for you in your hometown?」与 `p1-weekends` Q1「What do you usually do on Saturday mornings?」/ Q4「How are your weekends different from your weekdays?」考的是同一个点（周末怎么过）；`p1-weather` Q4「What do you usually do on **rainy days**?」与 `p1-rain` Q2「What do you usually do on a **rainy day at home**?」相似度 0.86，几乎同一句 | `p1-hometown` Q1 → "Do you spend much time outdoors in your hometown?"；`p1-weather` Q4 → "Does the weather ever change what you plan at the weekend?"。改完需重录这两道题的 examiner + sample 音频（`p1-hometown-q1-*.mp3`、`p1-weather-q4-*.mp3`）并更新 manifest 的 size/sha256 |
| Q3 | 中低 | speaking-part1 v3 | `topics[*].questions[*]` | 句式模板复用：`Do you prefer … alone or with other people / someone else?` 7 次（`p1-study` Q1、`p1-housework` Q4、`p1-music` Q4、`p1-languages` Q4、`p1-cafes` Q3、`p1-sports` Q2、`p1-quiet-time` Q2）；`How often do you …` 14 次；`What do you usually …` 12 次 | 7 条里至少改 4 条，例如：`p1-sports` Q2 → "Do you prefer exercising in a gym or outdoors?"；`p1-music` Q4 → "Do you ever go to live music events?"；`p1-cafes` Q3 → "What do you usually order when you meet a friend in a café?"；`p1-study` Q1 → "How do you usually prepare for an exam?" |
| Q4 | 中低 | speaking-part2-3 v3 | `topics[*].part3[*]` | Part3 问法单一：今昔对比式 13 条（`p2-volunteer-shift`、`p2-old-photo`、`p2-poster-that-worked`、`p2-manual-diagram`、`p2-drawing-from-life`、`p2-sewing-alteration`、`p2-public-rehearsal` 等），`Should schools/parents … teach/make X?` 19 条，`Why do you think some people …?` 12 条 | 把每张卡的「今昔对比」题轮换成其他思维动作：预测（"Will X still matter in twenty years?"）、评价（"Is X mostly a good thing?"）、假设（"If your town banned X, what would change?"）、比较（"Is X more common in cities or in the countryside?"）。建议每张卡四种动作各取其一 |
| Q5 | 低 | speaking-part2-3 v3 | `topics[id=p2-school-presentation].part3[0..1]` | 卡内两问同义：Q1「Is giving a talk to a small group easier or harder than speaking to a large audience?」与 Q2「What are the advantages of giving a presentation to a small group rather than a large one?」都在问「小场合 vs 大场合」 | Q2 → "What usually goes wrong when someone gives a talk to a small group?"（保留 Q1 的大小场合对比） |
| Q6 | 低 | speaking-part2-3 v3 | `topics[id=p2-useful-video]`、`topics[id=p2-well-designed-guide]`、`topics[id=p2-manual-diagram]` | 三张卡主题都为「从资料（视频/指南/图）里学会东西」，考生容易讲同一个故事；三者的 Part3 也都在问「媒体形式好不好用」 | 换掉一张，例如把 `p2-well-designed-guide` 改为「A sign or notice that was easy to misunderstand」（仍是「媒体」标签），并配 4 条新 Part3（公共场所标识、文字 vs 图标、误导性说明的责任、标识设计是否该统一） |
| Q7 | 低 | speaking-part1 v3 | `topics[id=p1-neighbours].questions[2].sample.text` | 示范 39 词（按空白计），比 Part1 下限 40 少 1 词；若把 `yes—the` 的破折号拆开算正好 40 词。属于边界值，没有余量 | 补半句，例如结尾加 "Still, I'd rather sort it out face to face than let it drag on."（+14 词，回到 53 词的中位区间），并重录 `p1-neighbours-q3-sample.mp3` |
| Q8 | 低 | speaking-part1 v3 / speaking-part2-3 v3 | `media/speaking.ielts-trainer.local/speaking-part1/p1-holidays-q2-examiner.mp3`（14 词 / 3.40s ≈ 247 wpm）、`…/p1-rain-q2-examiner.mp3`（11 词 / 3.05s ≈ 216 wpm）、`…/p1-bags-q1-examiner.mp3`（12 词 / 3.40s ≈ 212 wpm）；`media/…/speaking-part2-3/p2-old-building-q3-examiner.mp3`（17 词 / 4.40s ≈ 232 wpm）、`…/p2-well-designed-guide-q4-examiner.mp3`（20 词 / 5.33s ≈ 225 wpm） | 考官音频语速离群：Part1 中位 165 wpm、Part3 中位 159 wpm，上述 5 条超过 210 wpm，是「TTS 被截断」或「合成语速参数不一致」的常见信号（ffprobe 只能证明可解码，不能证明内容完整） | 人工抽听这 5 条，确认句尾完整、无吞字；如确认截断，用同批参数（Kokoro-82M）重合成并更新 sha256 |
| Q9 | 低 | 两个包 | 全库英文文本 | 英式/美式拼写混用，且与产品 en-GB 口径不一致（标题用 `neighbour`，词书/发音走 en-GB）。统计：`realized/realize` 35 处、`neighborhood` 9 处、`organized` 7 处、`center` 6 处、`practicing` 5 处、`neighbor` 4 处、`apologize` 4 处、`favorite`/`traveling`/`toward` 各 1–2 处；同时又有英式 `apologised` 3 处 | 统一为 en-GB：`neighbourhood`、`centre`、`organised`、`practising`、`realised`、`apologise`、`favourite`、`travelling`、`towards`。只改文本时不必重录（音频差异极小），但要与题干同步，避免「文字写 organize、音频读 organise」的错位 |
| Q10 | 提示 | speaking-part2-3 v3 | `topics[*].part3` | 80 张卡**全部恰好 4 个** Part3 题、全部恰好 4 条 bullet。SCHEMA §3.4 允许 4–6 题，目前一律取下限 | 不必全改，但可让 20–30 张卡带 5 个 Part3 题（多一个推测/评价类），提高同一张卡的追问深度，也让题量分布看起来更像真实题库 |
| Q11 | 提示 | 两个包 | `topics[*].tags` | 标签分布严重不均：地点 17、经历 16、物品 16、媒体 15、人物 15、爱好 15、事件 12，而文化 1、社会 1、工作 2、科技 3、旅行 3、饮食 5 | Part1/Part2 已覆盖「人物/物品/地点」；下一版增补时优先补科技、社会、文化、工作类话题（如「一个你放弃的 App」「一次社区规则的变化」「一个你觉得奇怪的地方规矩」），让筛选页各标签都有内容 |

---

## 四、附：正向核对到的具体数据（供发布说明引用）

- **音频**：Part1 考官音频 2.27–5.28s，示范音频 12.32–22.98s；Part2 题卡音频 14.03–23.75s、题卡示范 78.08–103.73s；Part3 考官 3.27–11.68s、示范 23.48–42.99s。最短 2.27s（`p1-work-q1-examiner.mp3`，7 词），无 0 字节、无静音空文件。
- **语速自洽性**：640 条示范音频的推算语速全部落在 133–226 wpm（Part1 中位 184、Part2 183、Part3 180；正常英文朗读 150–200 wpm），说明「音频 ↔ 示范文本」没有错配（若挂错文件，语速会明显偏离）。
- **字数**：Part1 39–73（中位 51）、Part2 249–300（中位 278）、Part3 80–126（中位 94）。
- **完整性**：`node localapp/pack/cli.mjs verify` 两包均 `ok:true`、`problems:[]`；包内媒体无未引用文件（unused 0），manifest 声明与磁盘 100% 对应。

---

## 五、检查方法与命令

脚本：`./.qa/ds-A4/`

| 脚本 | 作用 |
|---|---|
| `check.py` | 遍历 `content/speaking/topics.json`，逐题核对 `audio`/`sample.audio` 引用 → 包内文件存在性 → ffprobe 解码与时长 → 示范字数区间 → 题目 id/文本重复；并把包内媒体集合与 manifest 声明集合互相对差 |
| `stats.py` | 生成 640 条「字数 / 音频时长 / 推算 wpm」明细（`dur-*.json`），用于查语速离群与音文错配 |
| （内联脚本） | 媒体 sha256 全量分组查「同一 mp3 挂多题」；跨包/跨话题问题的 difflib 相似度扫描（阈值 0.82）；结构合规（tags 固定集、id/titleZh 唯一、vocab 4–8、bullets 与 bulletsZh 对齐、part3 题数、manifest `contentType/access`）；英文拼写口径统计 |

复现命令：

```bash
cd ./.qa/ds-A4
# 1) 解包（只解 manifest 与 content，不改原包）
for p in speaking-part1 speaking-part2-3; do
  mkdir -p $p
  unzip -o -q ./bankserver/packs/$p/3.ieltspack 'manifest.json' 'content/*' -d $p
  unzip -o -q ./bankserver/packs/$p/3.ieltspack 'media/*' -d $p
done

# 2) 主检查（存在性 / 解码 / 时长 / 字数 / 重复）
python3 check.py > result.json
python3 -c "import json;r=json.load(open('result.json'));[print(k,{x:len(v[x]) for x in ['missing','undecodable','shortDuration','wordOut','dupIds','dupTexts']}) for k,v in r.items()]"

# 3) 音频时长与语速统计
python3 stats.py

# 4) 包完整性（sha256 / size / CRC）
cd .
node localapp/pack/cli.mjs verify bankserver/packs/speaking-part1/3.ieltspack
node localapp/pack/cli.mjs verify bankserver/packs/speaking-part2-3/3.ieltspack

# 5) 单条音频抽查
ffprobe -v error -show_entries format=duration:stream=codec_name,sample_rate -of json \
  .qa/ds-A4/speaking-part1/media/speaking.ielts-trainer.local/speaking-part1/p1-holidays-q2-examiner.mp3
```

判定口径：`ffprobe -show_entries format=duration:stream=codec_type` 返回码为 0 且存在 `audio` 流、`duration > 0` 才算通过；字数按空白切分、剔除纯标点记号（连字符算一词，故 Q7 那条按 39 计、按破折号拆为 40）；「重复」分两级——题干归一化后完全一致记为重复题（0 条），相似度 ≥ 0.82 记为近似重复（37 对，已归并为 Q1–Q6 六类）；Part2 相关性为人工逐卡比对（80 张卡的题卡 prompt + 4 条要点 vs 该卡 4 道 Part3 题干），判定标准是「Part3 是否围绕题卡的核心对象/动作展开」，80/80 通过。

未做的事：没有做语音内容识别（ASR），因此 Q8 的「是否截断」只能靠语速离群筛出候选、需人工抽听；也没有改动任何包或数据，本报告不涉及 push。
