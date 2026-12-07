# AI 原创题库（starter.ieltspack）交接文档

写于 2026-12-06（新加坡时间约 07:50）。原执行者：Claude 子代理。接手：Codex。所有后台进程已按 PID 停掉，没有在跑的任务。

## 1. 目标

完整要求见 `./AIBANK_PLAN.md`。本次任务做 1 套完整模考：
- 听力 4 Part 共 40 题，阅读 3 篇共 40 题，写作 Task 1（matplotlib 图表）和 Task 2，口语 Part 1/2/3。
- 内容全部原创。不改写真题或机经，不出现真实品牌或机构名。
- 题包格式按 `localapp/pack/SCHEMA.md`，最终产物是 `aibank/out/starter.ieltspack`，并且要通过 `node localapp/pack/cli.mjs verify`。
- 质量关：schema 校验；答案能在原文里定位；填空字数限制；盲做复核（另起调用只给原文和题目，不一致的逐题复查、修正）；导出 `aibank/review/REVIEW.md`，把 80 题的“原文定位句 / 题目 / 答案 / 解析”放在一起，交给主会话人工审。
- 断网导入实测：参照 `reports/localapp.md` 的运行方式，用全新用户目录、不带其他数据导入题包，做完一套阅读和听力，交卷看解析，截图存到 `aibank/screens/`。
- 交付：`reports/aibank.md`（中文。写清流水线、各阶段结果、盲做不一致数及处理、音频方案与许可证、导入实测、已知问题）。

规则：
- 只能写 `aibank/` 和 `reports/aibank.md`，不能改 `localapp/`、`data/`、`exporter/`。
- 不能请求 9fnnn.com 等九分学长域名。
- 重活要用 `systemd-run --user --scope -p MemoryMax=6G` 包住。Electron 进程按 PID 关。
- DeepSeek 本任务的并发上限是 8。

## 2. 当前进度（约 45%）

| 阶段 | 状态 |
|---|---|
| 阅读 3 篇：文章、出题、自动校验、选项打乱、盲做复核 | ✅ 完成 |
| 听力 4 Part：脚本、出题、自动校验、选项打乱、盲做复核 | ✅ 完成，但 **P2 地图段在盲做之后重写过，需要重新盲做**（见 §5） |
| 写作 Task 1 数据与范文、Task 2 题目与范文、口语一套 | ✅ 生成好了（还没画图） |
| 逐句中文译文（7 段） | ✅ 完成，但 **listening-p2 译文已过期**，需要重译 |
| 听力 TTS（Kokoro） | ⏸ 已验证能跑、时间轴可用；正式合成被中途停掉，`work/audio/` 里没有任何产物 |
| 地图图片、写作图表（matplotlib） | ❌ 未做 |
| build：组装卷面 JSON、答案、目录、写作、导出目录、打包 | ❌ 未做（设计见 §6） |
| REVIEW.md、断网导入实测、截图、reports/aibank.md | ❌ 未做 |

## 3. 产物与文件

```
aibank/
  lib/llm.py            DeepSeek 客户端（stdlib urllib；BoundedSemaphore(8)；日志 logs/llm.jsonl 只记 tag/耗时/usage，不记请求头）
  prompts.py            所有提示词（原创规则 ORIGINALITY、阅读选题 READING_TOPICS、各题型计划、修正/盲做/裁决/翻译/写作/口语）
  gen.py                生成 + 质量关主程序（见 §4）
  rewrite_map.py        一次性脚本：重写听力 P2 地图段（已执行）
  tts.py                Kokoro 合成 + 逐词时间轴（在 venv 里跑）
  models/Kokoro-82M/    kokoro-v1_0.pth、config.json、README.md（Apache-2.0）、voices/*.pt（16 个声音）
  .venv/                Python 3.12：torch(cpu)、kokoro、misaki[en]、soundfile、matplotlib、numpy、en_core_web_sm
  work/
    reading/p{1,2,3}.passage.json     {title,titleZh,paragraphs:[[句子...],...]}
    reading/p{1,2,3}.questions.json   {groups:[{kind,title,lines,text,headings,options,items:[...]}], _shuffled}
    listening/p{1..4}.json            {title,titleZh,context,speakers,turns,groups,map(仅P2),_shuffled}
    writing/task1.json, task2.json    题目、数据、中文要点、范文
    speaking/set1.json                part1/part2/part3/tipsZh
    translations/{reading,listening}-p{n}.json   {count, translations:{句号: 中文}}（句号与 gen 里的切句编号一致）
    qa.json                           每段的自动校验记录（autocheck）和盲做记录（blind：两个解题者的答案、不一致题号、裁决前后对照）
    discarded/                        被替换下来的旧版（L4 第一版、R3 题目第一版、L2 旧地图段）
  work.preshuffle/      打乱选项之前的备份（只用于追溯）
  logs/                 gen.log、llm.jsonl、pip.log、tts-*.log、translate.out
```

内容概要：
- 阅读：P1《Salt: Production, Trade and Science through History》797 词，TFNG 1-6、笔记填空 7-13（ONE WORD ONLY）。P2《Living Light in the Deep Ocean》917 词，段落标题 14-19（8 选 6）、段落信息匹配 20-23、句子填空 24-26（≤2 词）。P3《The Case Against and For Boredom》1022 词，单选 27-30、YNNG 31-35、选词摘要 36-40（A-H）。
- 听力：P1 社区中心订场地（2 人英音，表格填空 1-10，ONE WORD AND/OR A NUMBER，含拼读和自我纠正干扰）。P2 公园导览（单选 11-14，地图 15-20，字母 A-H）。P3 两名学生讨论食物浪费课题（单选 21-23，Choose TWO 24-25，配对 26-30）。P4 讲座《Moss in the City》（笔记 31-40，ONE WORD ONLY）。

## 4. 流水线与运行命令

在 `aibank/` 目录下运行：
```
python3 gen.py reading listening writing speaking   # 生成（work/ 里已有的文件会跳过；要重做就删掉对应文件）
python3 gen.py shuffle                               # 打乱标题/选项/选词框，避免答案按顺序排列；同时修正中文解析里的选项字母（只打乱一次，有 _shuffled 标记）
python3 gen.py blind                                 # 盲做复核（qa.json 里 blind_done=true 的段会跳过）
python3 gen.py translate                             # 逐句译文（已有的跳过）
TTS_THREADS=6 systemd-run --user --scope -p MemoryMax=6G -q .venv/bin/python tts.py 1 2 3 4
```
每次都要套 `systemd-run --user --scope -p MemoryMax=6G -q`。

gen.py 各部分：
- 自动校验：`check_reading`、`check_listening`。检查证据句号是否合法、evidence_quote 是否是原文的精确引文（阅读找不到时会自动在全文里定位）、填空答案是否出现在证据句附近（拼读形式 T-R-E-V-I-N 也算）、字数限制 `limit_ok`、题号连续、选项和字母是否合法、heading/摘要/配对/地图字母是否重复、地图字母是否落在地标里。没通过时由 `check_and_repair` 调 REPAIR 提示让模型修，最多 3 轮。
- 盲做：`blind_round` 让两个独立解题者作答（temperature 0.3），只给原文、听力脚本或地图坐标文字，不给答案。任一解题者不一致的题按组交 ADJUDICATE 裁决（`key_correct` 或 `fix`）。`fix` 会替换题目，并用 `sync_gap_lines` 把新的题干同步进 notes 的 lines 或摘要 text，然后重跑自动校验和下一轮盲做，最多 3 轮。
- 听力结构：`listening_structure` 自动加旁白开头（Part X / You will hear… / look at questions a to b）、中段旁白（模型写的）和结尾。之后切句并全局编号，sentenceIndex 用的就是这个编号。tts.py 也用同一个函数，所以编号一致。

tts.py：
- 逐句合成，句间隔 0.22s，轮次间隔 0.55s，旁白后停 8s，开头 1s。
- 用 Kokoro token 的 start_ts/end_ts 对齐到展示词。对不上时按字符数均分，并计入 `alignFallbackSentences`。
- `spoken()` 只改朗读文字，不改原文：5 位以上数字逐位读，10.30 读成 ten thirty，Dr 读成 Doctor。
- 输出 `work/audio/p{n}.mp3`（96k 单声道）和 `p{n}.timeline.json`。segments 的格式已按 SCHEMA 的 articleJson（听力）写好：words 里有空格 token、sentence_index，speaker 写成 {id:"speaker_N", name}，另有 sentences。
- 声音：旁白 bf_isabella。说话人从池子里分：英女 bf_emma/bf_alice/bf_lily，英男 bm_george/bm_fable/bm_lewis，美女 af_heart/af_bella/af_sarah，美男 am_michael/am_adam/am_puck。按 spec.speakers 里的 accent 和 gender 选。
- 速度：两个进程并行时大约 0.5 倍实时（P1 约 6 分钟音频）。全部 4 段估计 40-60 分钟。可以先单进程试跑 P1，确认速度。

## 5. 各阶段结果（盲做数据见 work/qa.json）

- 自动校验修正：L1 第 1 轮有 10 个问题（填空答案超字数，如 'Ash Grove'、'eighteenth of May'），修正 1 轮后通过。L4 第一版有 1 个问题（引文不精确），修正 1 轮后通过。L4 第二版的 q 是字符串，修正 1 轮后通过。阅读 3 篇首轮直接通过。
- 质量返工（人工判断，不是自动校验发现的）：
  - L4 第一版笔记几乎逐字照抄讲稿，太简单，已整段重生成。
  - R3 的选词摘要照抄原文，已重新出题。
  - 提示词加了“必须同义改写”的规则。
  - R2 的段落标题原来按 i-vi 顺序对应 A-F，R3 选词框答案原来是 A-E 顺序。现在 `gen.py shuffle` 统一打乱了 heading、选词框、配对、单选和 Choose TWO 的选项。
- 盲做复核（每段 2 个独立解题者）：
  - R1、R2、R3、L1、L2、L3 第 1 轮都是 0 不一致。
  - L4：第 1 轮 Q32、Q39 不一致，裁决都是 fix。Q32 原题 moisture 和 water 都说得通；Q39 原题 maintenance 和 care 都说得通，key 改成 care。
  - L4 Q32 改了 3 轮：中途裁决只改了 item.prompt，没有同步考生实际看到的 notes lines。这个 bug 已修（`sync_gap_lines`），同步后重跑整段，0 不一致。
  - 合计：80 题里 2 题不一致，2 题改写。
  - 注意：解题者看的是文字稿，听力只检验“题目和脚本是否一致”，测不出音频难度。
- **L2 地图段已重写**（rewrite_map.py）：原段落有自我纠正，还提到地图上没有画的小路（upper path、central path），会让人困惑。新段落每个地点只描述一次，`check_listening` 通过。**但这之后没有重跑盲做**，`listening-p2.json` 的地图题证据和解析已经更新。

## 6. 下一步（按顺序）

1. **L2 重新盲做、重译**：把 qa.json 里 `listening-p2.blind_done` 改成 false（旧记录另存为 blind_prev），然后跑 `python3 gen.py blind`。删掉 `work/translations/listening-p2.json`，再跑 `python3 gen.py translate`。顺带人工看一遍新地图段和地图坐标是否一致（坐标在 p2.json 的 map 里）。
2. **TTS**：跑 `tts.py 1 2 3 4`（可以分两个进程，各自用 MemoryMax=6G）。跑完检查 `alignFallbackSentences` 和时长。可选：用 faster-whisper（MIT）把 mp3 转写一遍，确认答案词都能听清，尤其是 L1 的 Pellow、P-E-L-L-O-W、460238、Grove，以及 L4 的单词。
3. **画图**（venv 里有 matplotlib）：
   - L2 地图：按 `map` 的 grid、landmarks（矩形加名字）、letters（圆圈字母）画，加北向箭头，不画路。
   - 写作 Task 1 折线图：用 `task1.json` 的 categories 和 series。
4. **build.py**：参考真实结构 `data/responses`（例如听力 `bc6e32f494fb91e7844d49427b2a3641fe54274b`、阅读 heading `35fcdf1b…`、地图 `7b45bae8…`、TFNG `9dc1d447…`、写作 unit `6cb0bc07…`）生成一个“伪导出目录”`aibank/build/export/`：
   - `responses/index.jsonl`：每行 {key,path,query,status:200,ok:true}。
   - `responses/<key>.json`：{code:"200",data,msg:"OK"}。
   - `answers/<unitId>.json`、`media/<host>/<path>`，再用 `convertExport`（`localapp/app/dist-electron/main/pack/format.js`）转换。
   - **所有 id 必须全是数字**，因为 convertExport 的路径正则是 `\d+`。可以用 93xxxxxxxxxxxxxxxxx 这样的自增数字。
   - 媒体 URL 写成 `https://media.aibank.local/aibank/t1/...`，toMediaRefs 会自动转成 `media:`。
   - 需要的接口路径：`/api/practice/v1/albums`、`/albums/<id>/units`（行字段照 LROW：mixedSlot P1..、partNo、parts[].questionTypes、sectionTabKeys、averageAccuracy 可以写 null，后端会按 50 处理）、`/units/<id>/exam`、`/units/<id>/required-parts`（{parts:[]}）、`/parts/<id>/sentence-translations`、`/units/writing/albums`、`/units/writing/albums/<id>/units`（view 里放 taskTypeTabs；Task 1 是 task1_data_chart/task1_image，Task 2 是 task2_discussion/task2_text）、`/units/writing/<id>`。
   - 每个 unit 是一个 Part，题号用全卷编号（听力 1-40，阅读 1-40）。
5. **题型到卷面的对应**（前端按 type+subtype 渲染）：

   | 题型 | type | subtype / 关键字段 | 说明 |
   |---|---|---|---|
   | notes | fill-in-the-blank | contentHtml 表格，`[n]`→`<input placeholder="n">` | 去掉 "........."；`## ` 开头的行用 `<strong>` |
   | sentence | fill-in-the-blank | contentHtml 每行 `<strong>n</strong> 句子` | |
   | tfng / ynng | single-choice | judgment_true_false_not_given | 选项 A TRUE / B FALSE / C NOT GIVEN；**rightAnswer 写字母**（前端提交的是 optionNum） |
   | mcq / mcq3 | single-choice | 阅读 regular_single_choice，听力 null | 每题自带 options |
   | choose_two | multiple-choice | | 两题都放同样的 options，答案各一个字母 |
   | heading | matching | reading_heading | group.options 用罗马数字，subtitle/title2="List of Headings"，每题 headingParagraphIndex = 段落序号（从 1 开始，对应 articleJson.segments） |
   | para_info | map | 阅读 | options A-F，option 为 null |
   | summary_box | matching | | contentHtml 放摘要并带 input，group.options 放 A-H |
   | 听力 matching | matching | | contentHtml 每行 `<b>n</b> 名称 <input>`，group.options 放 A-F |
   | 听力 map | map | image/imageUrl 填地图 URL | options A-H，option 为 null |

   - analyses：「解析」(explanation_zh)、「句子」(证据原句)、labelsTwo「干扰」(distractor_zh)。
   - **解析里的“第N句”要删掉**：编号从 0 开始，对读者没有意义。
   - sentenceIndex：阅读用 evidence_sentences 的 min-max；听力用 `gen.locate_quote` 的结果。
   - 阅读 articleJson：{language_code:"eng", title, segments:[每段一个 {sentences:[{sentence_index,text}]}]}。带字母的段落（P2）首句前加 "A " 这样的段落字母。article HTML 仿照 ace-line div。
   - 听力 articleJson 直接用 timeline.json 的 segments；article 每轮一个 `<p>`。
   - answers 文件：rightAnswer 是“答案|其他写法”。数字词和阿拉伯数字要互补，例如 twelve|12、eighteenth|18th|18、one|1、twenty|20。
6. **打包**：新写 `aibank/pack.mjs`。import `convertExport` 和 `ZipWriter`（只读引用 localapp），manifest 额外加 `credits`：模型、声音名、Kokoro-82M Apache-2.0、DeepSeek 生成说明。source.kind 设为 "aibank-generated"。口语可以放在 `content/speaking/set-1.json`（路径合法，应用目前不显示）。输出 `out/starter.ieltspack` 后跑 `node localapp/pack/cli.mjs verify` 和 `inspect`。另外用 `cli.mjs build build/export --out tmp/x` 交叉对比一次。
7. **REVIEW.md**：`aibank/review/REVIEW.md`，80 题逐题列出：原文定位句、题目（含选项）、答案和其他写法、中文解析和干扰；附写作、口语和盲做记录摘要。
8. **断网实测**：照 `reports/localapp.md` 的 §1 和第 3 轮做。脚本在 `localapp/scripts/`（run-offline.sh、start.sh、stop.sh、cdp.mjs，可以调用但不能改；需要改就复制到 aibank/）。用全新 userData，通过 `POST /local/packs/import {path}` 导入，做阅读 3 篇和听力 4 篇（可以用自主组卷），交卷后看解析：确认判分正确（尤其是 TFNG 字母判分、Choose TWO、heading 拖放）、音频播放、逐词高亮和译文。截图存到 `aibank/screens/`，Electron 按 PID 关。
9. **写 reports/aibank.md**，然后回复主会话（≤15 行中文摘要）。

## 7. 已知问题和坑

- DeepSeek v4.1 flash 会产生 reasoning tokens。max_tokens 太小（例如 4000）会返回空内容，导致 JSON 解析失败。长输出至少给 12000-16000。
- 盲做用的是文字稿，太容易：80 题只有 2 题不一致，不能说明难度合适，人工审阅仍然必要。
- L1 和 L2 的地名都用了 “Hartwell”（来自提示词里的示例名），可以接受，也可以改掉。
- Kokoro 读 "460238" 会读成整数，读 "10.30" 会读成 "ten point three"，tts.py 的 `spoken()` 已处理。其他像数字的写法还要留意，可以用 ASR 抽查。
- 英式男声（bm_*）在 Kokoro 官方评级里偏低（C 到 D），可以考虑让 L1 男声改用美式，或者人工听后再定。
- 选项打乱后，中文解析里的字母靠 `_remap_text` 替换：只替换紧挨中文字符的独立字母或罗马数字。REVIEW 时要核对解析里的字母和最终答案一致。
- `work.preshuffle/` 是打乱前的备份，不要拿它打包。
- YNNG 在真实数据里没有专门的 subtype，暂时用 judgment_true_false_not_given（只影响目录里的题型标签）。
- 应用目前没有口语模块，口语只能放在题包的额外内容里和 REVIEW 里。

## 8. 环境

- venv：`./aibank/.venv`（uv 创建，Python 3.12，torch CPU 版）。
- Kokoro 权重：`./aibank/models/Kokoro-82M/`（来自 hf hexgrad/Kokoro-82M，v1.0，Apache-2.0）。只用 CPU，不用 5090，也不用在线 TTS。
- ffmpeg：`~/.local/opt/ffmpeg/ffmpeg`。node：系统 PATH 里的 node v24。
- DeepSeek：OpenAI 兼容接口 `http://127.0.0.1:18003/v1`，模型 `deepseek-v4.1-flash`。key 从 `~/.config/opencode/opencode.json` 读取，`lib/llm.py` 的 `_key()` 只在内存里读，不打印、不落盘。本任务并发 ≤8。

## 9. 验收标准

- `out/starter.ieltspack` 通过 `cli.mjs verify`（退出码 0）。manifest 里有 credits（模型、声音、许可证）。
- 80 题齐全，题号连续，每题都有答案、sentenceIndex、中文解析。自动校验 0 问题，盲做不一致都处理完并记录。
- 听力 4 段 mp3 能播放，articleJson 逐词时间轴单调、覆盖全文。
- `review/REVIEW.md` 和 `reports/aibank.md` 写好。
- 断网、全新用户目录下能导入，做完阅读和听力并交卷，判分和解析正常，截图在 `aibank/screens/`。网络记录只有本机地址。
