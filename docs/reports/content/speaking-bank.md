# 原创口语题库交付报告

## 已发布题包

两份音频题包已公开发布，合计 140 个话题、640 条题目和示范回答，以及 1,280 段 MP3。

| 题包 | 版本 | 内容 | 大小 |
| --- | --- | --- | ---: |
| [口语 · Part 1 话题](https://ielts.deepresearcharena.com/v1/packs/speaking-part1/3.ieltspack) | 3 | 60 个话题，240 道双语题，480 段 MP3 | 39,856,384 B |
| [口语 · Part 2&3 题卡](https://ielts.deepresearcharena.com/v1/packs/speaking-part2-3/2.ieltspack) | 2 | 80 张双语题卡，320 道双语讨论题，800 段 MP3 | 165,320,438 B |

## 选题和复审

- Part 1 覆盖 15 类生活、学习和工作话题，每个话题 4 题。Part 2 的人物、地点、物品、经历、事件、媒体和爱好各 10 张，另有 10 张分布在环境、科技、交通、饮食、教育、工作、文化、社区和旅行。每张题卡配 4 道 Part 3 讨论题。
- 每条示范标为 Band 7.0 的教学目标，随附 4–8 个原文表达与用法，以及一句中文答题思路。题卡提示和各要点均有中文。校验结果为 Part 1 每条 3–5 句、40–72 词，Part 2 每条 250–300 词，Part 3 每条 80–126 词。
- 生成与复审使用独立 DeepSeek 请求。复审按 IELTS 量表评价流利度与连贯性、词汇和语法，并单独评价文稿的可朗读性。低于 6.5 或出现明显模板、语言和事实问题的条目改写再审。最终四项最低分依次为 6.5、6.5、6.5、7.0。模型收到的是文稿，实测发音分留空。 [IELTS 口语评分量表](https://ielts.org/cdn/ielts-guides/ielts-speaking-band-descriptors.pdf)
- 全库英文题目和示范逐条归一化比对，完全重复为 0。近似匹配的题目按主题和作答角度复查。另人工修订地方新闻、工作职责及字幕电影中的真实平台或作品引用，以及故事中的叙述和模板问题。修改后重新独立复审。
- 复审过程有 17 个话题留有模型返工记录。本任务开始时按任务上限配置 10 路并发，发现与其他项目的模型连接重叠后加入本机连接数限流。共享连接达到昼夜对应上限时，本任务等待空位。

## 加载接口

`await window.trainer.speaking.topics()` 返回所有启用题包的话题数组，每条带 `packId`。题目、题卡与示范的音频引用经现有媒体服务转成本机 HTTP 地址。导入、启停和卸载后可重新调用获取当前内容。文字版省略音频字段。 题包规范（`localapp/pack/SCHEMA.md`） · 接口文档（`localapp/app/dist-electron/main/ai/API.md`）

旧模考继续走 `GET /api/local/speaking/sets`。两份话题包均不会出现在其 `SSet` 返回中。口语浏览、播放器与练习流程由前端任务使用新接口接入。

## 补充项与前端交接

- 题包和读取接口使用固定中文标签「人物、地点、物品、经历、事件、媒体、爱好、科技、环境、教育、工作、文化、社会、旅行、饮食、交通」。每个话题使用 1–2 个不同标签。读取旧包时会将 `object` 与 `objects` 合并成「物品」，`education` 与 `study` 合并成「教育」。前端可把 `tags` 直接用于统计、筛选和显示。
- 英文标题使用 sentence case。题卡 `cueCard.bullets[0]` 是独立的 `"You should say:"`，随后四个实际要点与 `bulletsZh` 的四项同序。`promptZh` 单独提供题卡题干译文。考官音频沿用原文，只播一次引导语。
- 下载中心 `bank.catalog()` 与立即失败的 `bank.download(pack)` 读顶层 `code`、`status`、`error` 和可选的 `retryAfterSeconds`。异步下载从 `bank.jobs()` 或 `bank.onProgress(callback)` 的 job 对象读取同名字段。`error` 保留中文文案，`status` 无 HTTP 状态时为 `null`。访问码按 `ACCESS_CODE_REQUIRED` 或 `ACCESS_CODE_INVALID` 处理，限流按 `RATE_LIMITED` 处理，连接失败按 `NETWORK` 处理。
- 未配置模型时，`GET /api/ai/logs` 返回 HTTP 200，`data` 为 `{logs:[]}`。访问限制沿用原有规则，模型调用相关接口仍以 `AI_NOT_CONFIGURED` 提示缺少配置。写作 `parts[i].reference` 及 Task 1 图表摘要的约定已补到题包规范。 接口文档（`localapp/app/dist-electron/main/ai/API.md`） · 题包规范（`localapp/pack/SCHEMA.md`）
- Part 1 v2 在收到补充项之前已经公开。修订后的题面采用 v3，两版的 480 段音频逐文件 SHA-256 相同。Part 2&3 音频版以 v2 首发并包含上述修订。

## 验证记录

以下命令在 `.` 执行。

| 命令 | 实测结果 |
| --- | --- |
| `python3 speaking/bank.py check` | 140 个话题、640 条题目和示范通过结构、长度、复审和完全重复检查 |
| `python3 speaking/release.py 1 --part 1` 与 `python3 speaking/release.py 1 --part 2` | 分别生成 v1 两包，均小于 400 MB |
| `node localapp/pack/cli.mjs verify` 分别检查两包 | 各 1 个内容文件通过 SHA-256、大小与 CRC 校验，各 0 项问题 |
| `speaking/test.sh 140 0 speaking/work/v1-both-acceptance speaking/out/v1/speaking-part1.ieltspack speaking/out/v1/speaking-part2-3.ieltspack` | 断网 Electron 返回 140 个话题、640 条题目。停用、启用和卸载正确，入门模考仍返回原套题 |
| 用 `SPEAKING_TEST_UI=1` 重跑两包验收 | 在现有 Vue 构建的口语页面加载家乡等真实话题，顶部显示 Part 1 共 60 个话题、Part 2&3 共 80 张题卡 |
| `python3 speaking/release.py 2 --fixture 1` 后运行 `speaking/test.sh 1 1 speaking/work/smoke speaking/work/fixture/speaking-part1-test.ieltspack` | 试装 1 个话题与 8 条音频 URL。题目和示范音频均返回 HTTP 200，Electron 读到时长 3.55 秒和 17.175 秒。卸载后媒体 URL 返回 404 |
| `systemd-run --user --scope -p MemoryMax=6G speaking/publish.sh 1 1` 与 `systemd-run --user --scope -p MemoryMax=6G speaking/publish.sh 1 2` | 串行发布两份 v1，类别“口语”，访问级别 `public` |
| `node speaking/verify-public.mjs 1` | 本机源站与公网均可匿名查看目录，整包 GET 200、Range 206。两包的下载大小和 SHA-256 均与目录一致 |
| `python3 speaking/release.py 2 --part 1`、`node localapp/pack/cli.mjs verify speaking/out/v2/speaking-part1.ieltspack` | Part 1 音频版 481 个文件通过校验，480 个音频引用均有对应文件 |
| `SPEAKING_TEST_UI=1 speaking/test.sh 60 1 speaking/work/v2-part1-acceptance speaking/out/v2/speaking-part1.ieltspack` | 已安装 60 个话题和 480 个音频 URL。抽查的英音考官、美音示范返回 HTTP 200，时长 3.55 秒和 17.175 秒 |
| `systemd-run --user --scope -p MemoryMax=6G speaking/publish.sh 2 1`、`node speaking/verify-public.mjs 2 1 --public-probe` | Part 1 v2 已完成串行发布。源站整包下载 SHA-256 一致。公网 HEAD 200、首尾 Range 206，长度、ETag 和首尾字节与源文件一致 |
| `python3 speaking/release.py 2 --fixture 2`、`speaking/test.sh 61 1 speaking/work/v2-part2-smoke speaking/out/v2/speaking-part1.ieltspack speaking/work/fixture/speaking-part2-3-test.ieltspack` | 与 Part 1 正式包一同装入 1 张带音频的测试题卡。Part 2 考官与示范分别 21.10 和 98.83 秒，Part 3 分别 5.00 和 37.37 秒，均 HTTP 200 |
| `SPEAKING_TEST_METADATA=1 SPEAKING_TEST_ERRORS=1 SPEAKING_TEST_UI=1 speaking/test.sh 61 1 speaking/work/combined-corrections-speaking speaking/out/v3/speaking-part1.ieltspack speaking/work/fixture/speaking-part2-3-test.ieltspack` | 校验标签、标题、题卡引导语与中文要点，下发 490 个音频 URL，抽查六段可解码。模拟 401、403、429、404、502 和断网均收到预期错误字段。从字节 128 续传并成功安装。无 AI 配置时日志为空，未授权跨源读取仍为 403 |
| `speaking/publish.sh 3 1`、`node speaking/verify-public.mjs 3 1 --public-probe` | Part 1 v3 的 481 个文件通过验包。源站整包校验一致，公网 HEAD 200、首尾 Range 206 |
| `python3 speaking/release.py 2 --part 2`、`node localapp/pack/cli.mjs verify speaking/out/v2/speaking-part2-3.ieltspack` | Part 2&3 的 801 个文件通过校验，800 个音频引用均有对应文件，0 项问题 |
| `SPEAKING_TEST_METADATA=1 SPEAKING_TEST_ERRORS=1 SPEAKING_TEST_UI=1 speaking/test.sh 140 1 speaking/work/final-speaking-acceptance speaking/out/v3/speaking-part1.ieltspack speaking/out/v2/speaking-part2-3.ieltspack` | 两份正式音频包断网装入后合并得到 140 个话题、640 条题目、1,280 个唯一音频 URL。抽查六段均为 HTTP 200 并可读取正时长，停用、启用、卸载和旧模考接口均通过。下载错误、续传、校验失败与空 AI 日志一并复验 |
| `systemd-run --user --scope -p MemoryMax=6G speaking/publish.sh 2 2`、`node speaking/verify-public.mjs 2 2 --public-probe` | Part 2&3 v2 已串行发布。源站整包下载 SHA-256 一致，公网 HEAD 200、首尾 Range 206，长度、ETag 和首尾字节与源文件一致 |

正式两包的口语页面（`speaking/work/final-speaking-acceptance/built-speaking-view.png`） · 最终离线验收截图（`speaking/work/final-speaking-acceptance/speaking-test.png`） · 最终验收结果（`speaking/work/final-speaking-acceptance/results.json`） · 全文审计输出（`speaking/work/full-text-audit.log`） · Part 1 v3 公网验证（`speaking/work/public-v3-part1.json`） · Part 2&3 v2 公网验证（`speaking/work/public-v2-part2.json`）

## 音频与验证范围

每题、每张题卡和每条示范各一段音频，共 1,280 段，总时长约 7 小时 4 分钟。考官使用两种英音，示范使用两种英音和两种美音轮换。合成以本机 Kokoro-82M v1.0 检查点为来源，保留本机声线。合成使用最多四个单线程 CPU 工作进程，MP3 为单声道、24 kHz、64 kbps，响度目标为 −19 LUFS。

从同一检查点导出的 FP32 ONNX 在两段试跑中与 PyTorch 的音素帧完全一致，长段试跑由 35.93 秒缩至 26.41 秒。全量合成保留已完成的本机 PyTorch 片段，后续使用该 FP32 导出。Part 1 的 480 段总计约 81.9 分钟，响度 −20.88 至 −17.52 LUFS。Part 2&3 的 800 段总计约 342.2 分钟，响度 −20.67 至 −17.73 LUFS。短片中少量响度偏差通过原始 PCM 增益和峰值限制修正。 音频统计（`speaking/work/final-audio-stats.json`） · 本机对比日志（`speaking/work/onnx-benchmark.log`）

长答在触及 6 GB 内存上限后曾中断，释放逐段推理缓冲区后从第 184 段断点续跑，现已完成。音频版的完整下载校验经本机源站执行，公网检查含匿名目录、HEAD 与首尾 Range。公网整包传输受链路吞吐限制。 合成日志（`speaking/work/audio.log`）

## 30 条抽查样本

每个 Part 抽取 10 条，按主题标签轮选并避免重复话题。四个复审数值依次是流利度与连贯性、词汇、语法、文稿可朗读性。发音实测分为空。

### Part 1

#### `p1-birthdays-q3` · 生日

**题目**　Is there a birthday tradition in your family?  
**中文**　你家有生日传统吗？

**示范**　51 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

We have a silly one: the birthday person gets to choose the dinner menu, no questions asked. My dad always picks spicy food, which the rest of us dread. Also, we sing the same off-key song every year. It's not fancy, but it's our thing. I'd miss it if we stopped.

**表达**

- **no questions asked** · 无条件，不追问。表示允许自由选择，不加干涉
- **dread** · 害怕，担忧。指对即将发生的事感到不安或恐惧
- **off-key** · 走调的。形容唱歌音不准
- **our thing** · 我们的特色。指某个群体特有的习惯或活动

**答题思路**　介绍一个家庭生日传统，描述具体做法和家人的反应，并表达自己的感受。

#### `p1-packing-q4` · 旅行打包

**题目**　How do you decide what clothes to take on a trip?  
**中文**　你如何决定旅行带什么衣服？

**示范**　54 词 · 复审 7.0 / 7.0 / 7.0 / 7.0

I check the forecast first, then plan outfits around a couple of base colours so everything mixes. I used to overpack, but now I lay everything out and cut it by half. It's a bit of a ritual, but it means I don't end up with a suitcase full of things I never wear.

**表达**

- **plan outfits around** · 围绕……搭配衣服。表示以某主题或颜色为基础选择衣物
- **base colours** · 基础色。指容易搭配的中性颜色
- **overpack** · 打包过多。带太多不必要的东西
- **end up with** · 最终得到。表示结果，常带意外或负面含义

**答题思路**　描述你选衣服的步骤或原则，再提一个以前的做法和现在的改变，让回答有对比。

#### `p1-photos-q1` · 照片

**题目**　What kind of photos do you usually take?  
**中文**　你通常拍什么样的照片？

**示范**　42 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Mostly photos of everyday things—street signs, odd shop windows, my cat sleeping in weird positions. I’m not into posed shots. I like catching small details that I’d otherwise walk past. My phone camera is always full because I rarely delete anything.

**表达**

- **posed shots** · 摆拍的照片。指刻意摆姿势拍的照片
- **catching small details** · 捕捉小细节。摄影语境中常用 catch
- **walk past** · 路过。常与 otherwise 连用，表示本来会错过
- **rarely delete** · 很少删除。频率副词，说明习惯

**答题思路**　先概括照片主题，再对比摆拍和抓拍，最后用手机存储满的细节收尾，让回答更生活化。

#### `p1-rain-q3` · 雨天

**题目**　Have you ever been caught in heavy rain without an umbrella?  
**中文**　你有没有没带伞被大雨淋过？

**示范**　53 词 · 复审 7.0 / 7.5 / 7.0 / 7.0

Oh, once—I was walking back from the station and it suddenly started bucketing down. I had no umbrella, so I just ran for it and got completely soaked. I remember squelching into the house and having to change everything. Now I always keep a foldable umbrella in my bag, just in case.

**表达**

- **bucketing down** · 倾盆大雨。英式口语，形容雨下得非常大
- **ran for it** · 赶紧跑。口语中表示快速跑开以躲避某事
- **squelching** · 发出咯吱咯吱声。形容湿鞋子走路时的声音，生动描述淋湿后果
- **just in case** · 以防万一。表示为了应对可能发生的情况而做准备

**答题思路**　讲一个简短的个人经历：时间、地点、雨突然变大、你的反应和结果，最后说现在的习惯。

#### `p1-gifts-q1` · 礼物

**题目**　When was the last time you picked out a gift for someone?  
**中文**　你上一次为别人挑选礼物是什么时候？

**示范**　48 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

It was for my cousin's birthday last month. I spent ages looking for something that felt personal but not too expensive. In the end, I got her a small notebook with a nice cover, since she's always jotting things down. She seemed genuinely pleased, which was a relief.

**表达**

- **spent ages** · 花了很长时间。口语中表示“花了很久”，比spent a long time更自然
- **jotting things down** · 随手记东西。描述习惯性记笔记的动作，常用于日常对话
- **genuinely pleased** · 真心高兴。强调真实感受，比very happy更具体
- **a relief** · 松了一口气。表示担心的事情解决了，口语常用

**答题思路**　先点明收礼人和场合，再简单描述挑选过程，最后说对方的反应，这样自然又有细节。

#### `p1-shopping-q2` · 购物

**题目**　How often do you buy something just because it's on sale?  
**中文**　你多久会因为打折而买东西？

**示范**　47 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Not that often, to be honest. I used to grab things just because they were discounted, but I ended up with stuff I never used. Now I keep a list and stick to it. If something's on sale and I need it, great; otherwise I walk away.

**表达**

- **to be honest** · 说实话。用于表达真实想法，常置于句首或句尾
- **grab things** · 随手拿东西。指冲动购买或快速拿取
- **ended up with** · 最终得到。表示意外或不如意的结果
- **stick to it** · 坚持（清单）。表示不偏离计划

**答题思路**　坦诚说明频率，对比过去和现在的做法，强调理性消费。

#### `p1-friends-q1` · 朋友

**题目**　How did you meet your closest friend?  
**中文**　你和你最亲密的朋友是怎么认识的？

**示范**　54 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

We actually met at a bus stop in the rain, both waiting for the same delayed bus. She had an extra umbrella and offered to share it, which was really kind. We got chatting and realised we lived on the same street. That was about six years ago, and we've been close ever since.

**表达**

- **got chatting** · 聊起天来。口语中表示开始随意交谈，常与 with 搭配
- **offered to share** · 主动分享。用于描述友善的举动，后接名词或动名词
- **realised** · 意识到。英式拼写，口语中常用来引出意外发现
- **close ever since** · 从那以后一直很亲密。固定搭配，强调关系持续的状态

**答题思路**　先交代认识的时间地点和契机，再简单描述当时的一个小细节，最后点明关系持续至今。

#### `p1-cooking-q3` · 烹饪

**题目**　Do you follow recipes or just improvise?  
**中文**　你会照着菜谱做还是随手发挥？

**示范**　51 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Bit of both, depending on what it is. For baking I follow the recipe properly, because guessing with flour has gone badly for me before. Savoury stuff I tend to improvise and taste as I go. My flatmate finds that annoying when we cook together, since she likes everything measured out.

**表达**

- **Bit of both** · 两者都有。回答二选一问题时很地道的开场
- **has gone badly for me** · 让我吃过亏。讲过去失败经历，语气轻松
- **taste as I go** · 边做边尝。描述做菜过程中不断调味
- **measured out** · 量好份量。指严格按分量来，可形容人或做法

**答题思路**　别只说一种，按菜的类型分开讲，再给一个失败例子和身边人的不同习惯，答案就有层次。

#### `p1-puzzles-q3` · 益智游戏

**题目**　Have you ever done a jigsaw puzzle with other people?  
**中文**　你有没有和别人一起拼过拼图？

**示范**　56 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Yeah, my family does a big one every Christmas. It's become a bit of a tradition—we clear the dining table and work on it over a few days. It's surprisingly good for conversation, actually. We catch up properly while hunting for that one missing piece. I think it brings us together in a low-key way.

**表达**

- **become a bit of a tradition** · 成了一种传统。指逐渐形成的习惯性活动
- **good for conversation** · 有利于交谈。形容活动能促进聊天
- **catch up properly** · 好好叙旧。指深入交流近况
- **in a low-key way** · 以低调的方式。形容不张扬、轻松自然的氛围

**答题思路**　描述一次具体的共同拼图经历，重点说它如何促进交流，避免只说“好玩”。

#### `p1-home-q4` · 住所

**题目**　How do you make your home feel cosy?  
**中文**　你如何让家感觉温馨？

**示范**　48 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

I'm big on lighting—I've got a few lamps instead of just the ceiling light. That makes a huge difference. I also have a throw blanket on the sofa and some photos on the wall. It's nothing special, but it feels warm. I think small touches matter most.

**表达**

- **I'm big on** · 我非常喜欢/重视。口语中表示对某事物很热衷
- **makes a huge difference** · 有很大影响。强调某事物效果显著
- **throw blanket** · 沙发毯。指搭在沙发上的小毯子，增加舒适感
- **small touches** · 小点缀。指细节上的装饰或布置

**答题思路**　列举一两个具体做法，比如灯光或装饰，并解释为什么它们能营造温馨感，避免笼统。

### Part 2

#### `p2-journey-transfer-cue` · 一次需要换乘的出行

**题目**　Describe a trip where you had to change transport  
**中文**　描述一次你需要换乘交通工具的出行

- where you were going · 你要去哪里
- what transport you originally planned to take · 你原本计划乘坐什么交通工具
- what change you had to make · 你不得不做出什么改变
- and explain how you felt about the experience · 并解释你对这次经历的感受

**示范**　275 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Last summer, I had to visit my cousin in a nearby city for a family gathering. I'd planned to take the early train, which is usually reliable and gets me there in about an hour. I'd even booked a seat online the night before, so I thought everything was sorted. But when I got to the station, the departure board showed my train was cancelled due to a signal failure. That was a real blow because I had promised to help set up the party.

I had to think on my feet. The next train was two hours later, which would make me miss the lunch completely. So I decided to take a bus to a different town and then catch a local train from there. It sounded straightforward, but the bus was packed and crawled through traffic. I kept checking the time and felt my stress levels rising.

When I finally reached the second station, I realised I'd left my phone charger on the bus. That was annoying, but not a disaster. The bigger problem was that the local train was also delayed by twenty minutes. I grabbed a coffee and tried to stay calm. I texted my cousin to let her know I'd be late, and she said not to worry.

In the end, I arrived about ninety minutes late, just as the main course was being served. Everyone cheered when I walked in, and my cousin saved me a plate. The journey was frustrating, but it taught me to always have a backup plan. Now I check for alternative routes before I travel, and I pack a power bank just in case.

**表达**

- **sorted** · 安排妥当的。常用于口语，表示一切就绪，如 'Everything's sorted.'
- **think on my feet** · 快速反应，随机应变。描述需要立即做决定的情况，如 'I had to think on my feet when the plan changed.'
- **packed** · 拥挤的。形容交通工具或场所挤满人，如 'The bus was packed.'
- **crawled through traffic** · 在车流中缓慢移动。用 'crawl' 形象描述交通拥堵，如 'We crawled through traffic for an hour.'
- **just in case** · 以防万一。表示为可能发生的情况做准备，如 'I'll bring an umbrella just in case.'

**答题思路**　描述一次换乘经历时，按时间顺序讲述，突出遇到的问题和解决方式，最后总结感受或教训。

#### `p2-team-game-cue` · 喜欢和几个人一起玩的游戏

**题目**　Describe a game you enjoy playing with a small group of people.  
**中文**　描述一个你喜欢和一小群人一起玩的游戏。

- what the game is · 这个游戏是什么
- who you usually play it with · 你通常和谁一起玩
- how often you play it · 你多久玩一次
- and explain why you enjoy it · 并解释你为什么喜欢它

**示范**　267 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

I'd like to talk about a card game called Sushi Go Party. It's a light strategy game where you pick cards to build a sushi meal, and it's perfect for four to six players. I first played it at a friend's birthday dinner last year, and now it's our go-to game for casual hangouts.

I usually play it with my close friends from university. There are about five of us, and we try to meet up once a month at someone's flat. We'll order pizza, put the game on the coffee table, and just spend a couple of hours laughing and chatting. It's become a nice little tradition.

One time, though, we had a bit of a hiccup. We were playing at my friend's place, and her cat jumped onto the table and scattered the cards everywhere. We spent ten minutes crawling under the sofa to find the missing pieces. It was chaotic, but we still laugh about it now.

In the end, we managed to finish the game, and surprisingly, the cat's interruption didn't ruin the mood. We actually took a break, made tea, and then started a new round. That night, I won for the first time, which felt great, but honestly, the fun was in the shared experience.

What I really enjoy about this game is how easy it is to learn, so anyone can join in without feeling left out. It's not too competitive, and it always sparks conversation. Plus, it's a great way to unwind after a busy week. For me, it's less about winning and more about the time spent together.

**表达**

- **go-to game** · 首选游戏。用于描述你经常选择或最信赖的事物。
- **a bit of a hiccup** · 小问题。口语中表示计划中的小插曲或小故障。
- **scattered the cards everywhere** · 把卡片弄得到处都是。描述东西被弄乱、散落一地的生动表达。
- **sparks conversation** · 引发交谈。用于说明某事能促进人们交流。
- **less about winning and more about the time spent together** · 不在于赢，而在于共度的时光。用于强调活动重在参与和社交，而非竞争。

**答题思路**　描述游戏时，加入一个具体的小意外（如宠物捣乱）和结果，能自然增加细节和真实感。

#### `p2-surprise-celebration-cue` · 参与保密的一次庆祝活动

**题目**　Describe a celebration you helped keep secret.  
**中文**　描述一次你参与保密的庆祝活动。

- what the celebration was for · 庆祝活动是为了什么
- who was involved · 涉及了哪些人
- how you helped keep it a secret · 你是如何帮助保密的
- and explain how you felt about it · 并解释你对此的感受

**示范**　286 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Last year, my cousin and I decided to throw a surprise anniversary party for our parents, who were hitting thirty years together. We knew they'd never expect it, so we planned a small dinner at a local restaurant and invited just close family. The tricky part was keeping it under wraps because our parents are pretty sharp and notice everything.

We set up a group chat without them and told everyone to act normal. I was in charge of the cake and decorations, so I had to sneak around. One time, my mom almost caught me texting the baker when she walked into the kitchen. I quickly switched to a grocery list and pretended I was planning dinner.

The biggest challenge was the day of the party. My dad called and asked if we could meet for lunch, and I had to make up an excuse about a work meeting. Then, my aunt accidentally posted a photo of the cake on social media before the event. I had to call her and ask her to delete it before my parents saw it. Luckily, they were busy and didn't check their phones.

When the day arrived, we managed to get them to the restaurant without suspicion. They were completely shocked when they walked in and saw everyone. My mom teared up, and my dad just kept smiling. The look on their faces made all the sneaking around worth it.

Looking back, I realize how much effort it took to keep everything hidden, but it was totally worth it. It taught me that sometimes a little white lie can lead to a lot of happiness. I'd do it again in a heartbeat, though maybe with less last-minute panic.

**表达**

- **under wraps** · 保密。常用于keep something under wraps，表示对某事保密。
- **sneak around** · 偷偷摸摸地行动。描述暗中做事，避免被发现。
- **make up an excuse** · 编造借口。用于为某事找理由，常指不真实的借口。
- **teared up** · 流泪。形容因情绪激动而眼泪汪汪。
- **in a heartbeat** · 立刻，毫不犹豫。表示非常愿意或迅速地做某事。

**答题思路**　描述保密庆祝活动时，重点讲述保密过程中的小插曲和最终揭晓时的感动，这样能让故事更生动。

#### `p2-cooler-street-cue` · 夏天仍凉快的一条街

**题目**　Describe a street you know that stays cool even in summer.  
**中文**　描述一条你知道的在夏天依然凉爽的街道。

- where the street is · 这条街在哪里
- what makes it cool · 它为什么凉爽
- what people do there · 人们在那里做什么
- and explain why you think it stays cool · 并解释你认为它保持凉爽的原因

**示范**　291 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

I want to talk about a street near my grandparents' place in a small town. It's called Elm Street, and it's lined with these huge old elm trees that basically form a tunnel of shade. Even on the hottest day, the temperature there feels at least five degrees lower. My grandparents live just around the corner, so I've walked it countless times.

Last summer, my cousin and I decided to set up a lemonade stand there because we knew it would be busy with people escaping the heat. We dragged a small table and chairs under the thickest tree and made a big jug of lemonade. Within an hour, we had a steady stream of customers—joggers, dog walkers, and even the mailman stopped for a cup. It was a fun way to spend a scorching afternoon.

But then, around 3 p.m., the sun shifted, and our shady spot suddenly turned into direct sunlight. We hadn't thought about that. We had to quickly move everything to the other side of the street where the trees were still casting shadows. It was a bit of a scramble, but we managed to relocate without spilling too much lemonade.

In the end, we sold out by 5 p.m. and made enough money to buy ice cream for the whole family. More importantly, we learned to check the sun's path next time. The street's coolness comes from those ancient trees, and it's a lesson in how nature can make urban spaces comfortable.

Personally, I think Elm Street stays cool because the trees are so old and their canopy is so dense. It's a simple, natural solution that works better than any air conditioning. I just wish more streets had that kind of shade.

**表达**

- **a tunnel of shade** · 一片阴凉的隧道。形容树木茂密形成连续阴凉，可用于描述街道或公园。
- **set up a lemonade stand** · 摆柠檬水摊。指临时摆摊卖饮料，常用于讲述童年或社区活动。
- **a steady stream of customers** · 络绎不绝的顾客。描述顾客连续不断，适合商业或活动场景。
- **a bit of a scramble** · 有点手忙脚乱。形容匆忙混乱的局面，口语中常用。
- **casting shadows** · 投下阴影。描述物体遮挡阳光形成阴影，常用于环境描写。

**答题思路**　用个人经历讲述街道的凉爽，加入具体细节和意外转折，使回答生动自然。

#### `p2-friend-taste-cue` · 与你喜好不同的朋友

**题目**　Describe a friend whose tastes differ from yours.  
**中文**　描述一位喜好与你不同的朋友。

- Who this friend is and how you know each other · 这位朋友是谁，你们怎么认识的
- What kinds of things you two disagree on in taste · 你们在哪些方面的喜好上不一致
- How you usually handle those differences · 你通常怎么处理这些分歧
- What you've learned from keeping this friendship · 维持这段友谊让你有什么收获

**示范**　262 词 · 复审 7.0 / 7.0 / 7.0 / 7.0

I've got a mate called Wen, and we ended up sitting next to each other in a first-aid course about four years ago. She's the sort of person who'll try anything once, whereas I need a bit of persuading before I commit to something new. It's funny, because on paper we've got almost nothing in common.

Where it really shows is food and music. She'll queue an hour for some tiny noodle place with plastic stools, and I'd honestly rather pay more for a quiet table where I can hear myself think. Music's the same story — she's into loud, messy stuff, and my playlist is mostly slow piano things I put on while cooking.

We don't try to convert each other, which I think is the secret. When she drags me somewhere, I go with an open mind, and she's learned not to take it personally if I say a place isn't for me. We just agree to split up for an evening and meet afterwards.

There was one trip that summed it up. She booked us into a hostel with a shared kitchen, and I was quietly dreading it. Turns out I had the best time — we cooked together at midnight and got talking to people from everywhere. I'd have never chosen it myself.

So the main thing I've taken from it is that difference doesn't have to be a problem. I've become a bit more willing to give things a go, and she says I've made her slow down and actually enjoy a meal. We balance each other out, really.

**表达**

- **try anything once** · 什么都愿意试一次。口语中形容人爱尝鲜，常与whereas对比自己的谨慎搭配
- **on paper** · 从表面上看。用于引出与实际感受相反的表面判断，如on paper we've got nothing in common
- **take it personally** · 往心里去。否定式更常用：don't take it personally，适合谈分歧时安抚对方
- **give things a go** · 试一试。英式口语，比try更随意，适合描述自己变得愿意尝试

**答题思路**　用一个具体朋友和几处真实的小分歧撑起整段，重点放在你们怎么相处而不是罗列不同；结尾说出一两点自己的变化，避免空喊'友谊很珍贵'。

#### `p2-help-with-directions-cue` · 帮人找路的一次经历

**题目**　Describe a time when you helped someone find their way.  
**中文**　描述一次你帮助别人找到路的经历。

- When and where it happened · 事情发生的时间和地点
- Who you helped · 你帮助了谁
- What you did to help · 你做了什么来帮忙
- And explain how you felt about it · 并解释你对此的感受

**示范**　273 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Last summer, I was waiting for a bus at a busy downtown stop when an older couple approached me. They looked a bit lost and asked if I knew how to get to the city museum. They had a paper map, but it was outdated and didn't show the new construction. I could tell they were frustrated.

I pulled out my phone and checked the route. The museum was actually a 15-minute walk, but the direct street was closed for roadwork. I explained that they'd need to take a detour through the park. They seemed confused, so I decided to walk them part of the way. We chatted as we went, and they told me they were visiting from out of town.

As we walked, I pointed out a few landmarks so they could find their way back. When we reached the park exit, I gave them clear directions for the final stretch. They thanked me warmly and offered to buy me a coffee, but I politely declined. I just felt good helping them out.

A few days later, I ran into them again at a café near my office. They recognized me and said they'd made it to the museum without any trouble. We laughed about the roundabout route, and they insisted on treating me to a drink. It was a nice surprise.

That experience reminded me how small acts of kindness can brighten someone's day. It also made me realize that getting lost in a new place can be stressful, and a little guidance goes a long way. I'm glad I could help, and it felt great to see them again.

**表达**

- **a bit lost** · 有点迷路。用于描述某人看起来困惑或迷失方向。
- **outdated** · 过时的。形容信息、地图等不再准确或最新。
- **take a detour** · 绕道。表示因障碍而选择另一条路线。
- **clear directions** · 清晰的指引。指明确、易懂的路线说明。
- **goes a long way** · 有很大帮助。用于表示某事物虽小但效果显著。

**答题思路**　描述帮助迷路者的经历时，重点放在具体行动和对方的反应上，让故事更生动。

#### `p2-quiet-device-cue` · 使用时更安静的设备

**题目**　Describe a device you use that makes less noise than you expected.  
**中文**　描述一个你使用的、比预期噪音更小的设备。

- what the device is · 这个设备是什么
- when and where you got it · 你何时何地得到的
- how noisy you thought it would be · 你原以为它会有多吵
- and explain why it turned out to be quieter · 并解释为什么它实际上更安静

**示范**　283 词 · 复审 7.0 / 7.0 / 7.0 / 7.0

I'd like to talk about my robot vacuum cleaner, which I bought last year during a big online sale. I'd been thinking about getting one for ages because I hate sweeping floors, but I was worried it would be really loud, like a small jet engine. The reviews often mentioned noise, so I expected to have to leave the room whenever it ran.

When it arrived, I set it up in my living room and pressed start, expecting a racket. But honestly, it was surprisingly quiet—more like a soft hum than a roar. I could easily watch TV or even take a phone call while it was working. That was a huge relief because I live in a small flat and didn't want to annoy my neighbours.

The real test came when I accidentally scheduled it to clean at 6 a.m. one Saturday. I woke up to a faint whirring sound from the hallway, not the usual clatter. It turned out the vacuum had a special 'quiet mode' that I hadn't noticed in the settings. It moved around more slowly and bumped into things less, which made the whole thing much more peaceful.

As a result, I now run it every morning while I'm getting ready, and it doesn't disturb anyone. My neighbours even asked if I'd stopped using it because they never hear it. That made me realise how much difference a bit of thoughtful design can make.

Personally, I'm really impressed. I thought I'd have to put up with noise for convenience, but this device proved me wrong. It's a small thing, but it's made my daily routine a lot more pleasant, and I don't dread cleaning days anymore.

**表达**

- **for ages** · 很长时间。用于口语中表示‘很久’，比‘for a long time’更随意。
- **a racket** · 吵闹声。非正式用语，指很大的噪音，常与‘make’连用。
- **a huge relief** · 如释重负。表达宽慰的常用短语，前面可加‘a big/huge’。
- **turned out** · 结果是。用于讲述意外发现，后接从句或不定式。
- **put up with** · 忍受。动词短语，表示容忍不愉快的事，后接名词或动名词。

**答题思路**　用‘预期噪音大—实际安静—意外发现静音模式—结果邻居没察觉’的故事线，自然融入设备描述和个人感受。

#### `p2-story-ending-cue` · 结尾令人难忘的故事

**题目**　Describe a story you heard or read that had a memorable ending.  
**中文**　描述一个你听到或读到的、结尾令人难忘的故事。

- what the story was about · 故事是关于什么的
- where you heard or read it · 你在哪里听到或读到的
- why the ending was memorable · 为什么结尾令人难忘
- and explain how you felt about the ending. · 并解释你对结尾的感受。

**示范**　285 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

I want to talk about a short story I read online last year. It was about a retired postman who lived alone in a small village. Every morning, he walked to the old mailbox and put a letter inside, even though he had no one to send it to. The story described his quiet routine in simple, warm detail, and I found myself wondering why he did it.

Then one day, a young girl moved in next door. She noticed the postman's daily habit and started leaving small notes in the mailbox too. At first, they were just drawings, but soon they became short messages about the weather or a funny bird she saw. The postman began to write back, and they developed a silent friendship without ever speaking face to face.

The complication came when the girl's family decided to move away. On her last day, she left a final note saying she would miss their mailbox conversations. The postman was heartbroken, but he kept writing letters anyway, hoping she might return. Months passed, and the mailbox stayed empty.

Then, on the first anniversary of her departure, a letter arrived. It was from the girl, now living in another town. She wrote that she had started a mailbox club at her new school, inspired by him. The ending revealed that the postman didn't just receive a reply—he had passed on the tradition. I was genuinely moved.

What struck me was how a small, lonely act turned into something meaningful. It reminded me that connection can happen in unexpected ways. I still think about that story sometimes, especially when I see an old mailbox. It's a simple tale, but the ending stayed with me.

**表达**

- **I found myself wondering** · 我发现自己不禁想知道。用于描述被某事引发自然好奇，后接why/what等从句。
- **developed a silent friendship** · 建立了一种无声的友谊。形容不通过言语交流而建立的默契关系，可替换silent为unlikely等。
- **The complication came when** · 麻烦出现在……的时候。讲故事时引出转折或冲突的实用短语，后接完整从句。
- **passed on the tradition** · 把传统传递下去。表示将某种做法或习惯传给他人，可用于文化、家庭等话题。
- **What struck me was** · 让我印象深刻的是。用于强调感受或发现，后接名词或从句，适合故事结尾的评论。

**答题思路**　用五段式讲故事：背景、发展、波折、结局、感想，每段控制字数，多用口语连接词。

#### `p2-better-instructions-cue` · 你帮忙改过的一份说明

**题目**　Describe a time when you helped someone improve a set of instructions.  
**中文**　描述一次你帮助别人改进说明书的经历。

- what the instructions were for · 说明书是关于什么的
- who needed help with them · 谁需要帮助
- what you changed or suggested · 你改了什么或建议了什么
- and explain how you felt about helping. · 并解释你帮助后的感受。

**示范**　257 词 · 复审 7.0 / 7.0 / 7.0 / 7.0

Last semester, my cousin Lena asked me to look over the instructions for a community bike-repair workshop she was organizing. She’d typed them up in a rush, and honestly, they were a mess—steps out of order, missing tools, and some vague phrases like “adjust as needed.” I could see why she was worried; people might show up and have no clue where to start.

We sat down at her kitchen table, and I went through each step with her. I suggested we group tasks by tool, so people wouldn’t keep switching between wrenches and screwdrivers. I also added a short list of parts at the top, like “check brake pads first,” and replaced “adjust as needed” with “tighten the bolt until the wheel spins freely.” Lena nodded and jotted notes, but then she frowned—she realized the new grouping meant some steps had to be repeated for different bikes.

That was a real snag. We solved it by adding a quick reference table at the end, showing which steps applied to which bike type. It took an extra hour, but it made the whole thing clearer. Lena printed a test copy and had a friend follow it; the friend finished in half the time without asking questions.

In the end, the workshop went smoothly, and Lena said the instructions were a lifesaver. I felt genuinely useful—like I’d turned a confusing puzzle into a simple map. It also taught me that good instructions aren’t just about listing steps; they’re about anticipating where people might get stuck.

**表达**

- **look over** · 检查，查看。常用于请别人快速检查文件或计划，如 'Can you look over my essay?'
- **in a rush** · 匆忙地。描述因时间紧迫而做得不仔细，如 'She wrote it in a rush.'
- **have no clue** · 毫无头绪。口语中表示完全不知道，如 'I have no clue how to fix this.'
- **real snag** · 实际问题，障碍。snag 指小问题，real 强调其严重性，如 'We hit a real snag with the booking.'
- **a lifesaver** · 救命稻草，帮大忙的人或物。形容某物非常有用，如 'That app was a lifesaver during the trip.'

**答题思路**　描述帮助改进说明书时，重点放在具体修改和遇到的障碍上，用日常语言让故事自然流畅。

#### `p2-accessibility-detail-cue` · 让人更容易使用的一项设计细节

**题目**　Describe a design detail that made access easier for you or someone you know.  
**中文**　描述一个让你或你认识的人更容易使用的设计细节。

- what the design detail is · 这个设计细节是什么
- where you or the person encountered it · 你或那个人在哪里遇到的
- how it made access easier · 它如何让使用更方便
- and explain how you or the person felt about it · 并解释你或那个人的感受

**示范**　288 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Last summer, my aunt, who uses a wheelchair, visited me for a week. We decided to go to a local history museum. She was a bit worried about getting around, but the museum had recently added a ramp at the side entrance. That simple ramp, with a gentle slope and handrails, made all the difference. She could roll up easily without needing help, and it set the tone for a stress-free visit.

Inside, we found another thoughtful detail: the exhibit labels were placed at a lower height, around 90 centimeters, so she could read them comfortably from her chair. Normally, she has to strain or ask someone to read for her. Here, she could browse independently. That small adjustment meant she didn't feel like a burden and could take her time.

But there was a catch. The elevator to the second floor was out of order, and the only other way up was a narrow staircase. She couldn't go up, so we missed half the exhibits. She was disappointed, but the staff apologized and offered a virtual tour on a tablet. That helped a bit, but it wasn't the same.

Still, the ramp and the lowered labels made the ground floor fully accessible. She said it was one of the few places where she felt truly welcome. We spent nearly two hours there, and she didn't need to ask for assistance once. That sense of independence was priceless for her.

Personally, I realized how much small design choices matter. A ramp isn't just a concrete slope; it's a sign of respect. Now, whenever I enter a building, I notice these details. It's made me more aware of how the world can be inclusive with just a little thought.

**表达**

- **made all the difference** · 起了关键作用。用于强调某个小改变带来了巨大影响，如：The extra hour of sleep made all the difference.
- **set the tone** · 定下基调。描述某事物为后续事件奠定氛围，如：Her warm welcome set the tone for the meeting.
- **out of order** · 出故障。指设备不能正常使用，如：The printer is out of order again.
- **inclusive with just a little thought** · 只需稍加考虑就能包容。强调设计或行为只需少量思考就能更具包容性，如：Public spaces can be inclusive with just a little thought.

**答题思路**　用个人故事串联设计细节，突出前后对比和情感变化。

### Part 3

#### `p2-local-sports-day-q3` · 社区运动日

**题目**　What benefits do community sports days bring to a neighbourhood beyond physical health?  
**中文**　除了身体健康，社区运动日还能给邻里带来什么好处？

**示范**　90 词 · 复审 7.0 / 7.0 / 7.0 / 7.0

They can really strengthen social ties. At a sports day I attended, I saw neighbours who had lived on the same street for years but never spoken properly, chatting and laughing together during a three-legged race. That kind of shared experience builds a sense of belonging. It also gives young and old a chance to interact, which doesn't happen often otherwise. Plus, it can foster local pride and encourage people to support each other in other ways, like setting up a neighbourhood watch. So the benefits go well beyond fitness.

**表达**

- **strengthen social ties** · 加强社会联系。动词短语，指增进人与人之间的关系。
- **shared experience** · 共同经历。名词短语，指大家共同参与的活动。
- **sense of belonging** · 归属感。名词短语，指对社区的认同感。
- **foster local pride** · 培养地方自豪感。动词短语，指增强对社区的荣誉感。
- **go well beyond** · 远远超出。短语，表示范围更广。

**答题思路**　用邻里从不熟到熟的例子，说明运动日能增强社区凝聚力。

#### `p2-town-library-q4` · 值得久待的图书馆

**题目**　Would you support charging a small fee for library membership if it improved services?  
**中文**　如果收费能改善服务，你会支持图书馆收取少量会员费吗？

**示范**　85 词 · 复审 7.0 / 7.0 / 7.0 / 7.0

I'd be cautious, and my reason is fairly specific. A friend who tutors refugee children told me that even a tiny annual fee stops some families signing up, because it signals that the place isn't really for them. So a flat charge risks excluding exactly the people libraries are meant to reach. If money is needed, I'd rather see it come from renting out meeting rooms or a café than from the front door. Fees can work, but only where the service is genuinely optional.

**表达**

- **I'd be cautious** · 我会持谨慎态度。委婉表达不完全赞同，比 I disagree 更柔和。
- **signals that** · 表明／暗示。说明某做法传递出的隐含信息，适合议论。
- **a flat charge** · 统一收费。指不分情况的一律收费，常用于政策讨论。
- **risks excluding** · 有排斥……的风险。评价政策副作用时的实用搭配。
- **genuinely optional** · 真正可选的。强调非必需，用于区分必要服务与附加服务。

**答题思路**　用一个难民家庭因小额年费却步的例子，说明统一收费的排斥效应。

#### `p2-reducing-waste-q2` · 减少垃圾的一项习惯

**题目**　Why do some people find it difficult to keep up waste-reducing habits over time?  
**中文**　为什么有些人难以长期坚持减少垃圾的习惯？

**示范**　92 词 · 复审 7.0 / 7.0 / 7.0 / 7.0

Convenience usually wins once the novelty fades. A colleague of mine sorted her rubbish diligently for about a month, then gave up when her building removed the recycling bins from the courtyard. It wasn't laziness so much as friction: if the easy option is the wasteful one, good intentions collapse. Time pressure plays a part too, especially for people juggling work and children. The exception, oddly, is people who grew up with such habits, because for them it's automatic rather than a decision. So I'd blame systems and routines more than character.

**表达**

- **once the novelty fades** · 一旦新鲜感消退。解释热情下降的时间点
- **diligently** · 认真地、勤勉地。副词，修饰持续做某事的努力程度
- **friction** · 阻力、麻烦。此处指让人放弃的日常不便
- **good intentions collapse** · 良好意愿瓦解。形象说明决心在困难前失败
- **juggling work and children** · 兼顾工作和孩子。juggle 表示同时应付多件事

**答题思路**　把原因归于便利和阻力，用同事因回收箱被撤而放弃的例子，并指出从小养成习惯的人是例外。

#### <code>p2-new-tas&#107;-at-work-q3</code> · 接手过的一项新职责

**题目**　How has the way people gain new responsibilities at work changed in recent years?  
**中文**　近年来，人们在工作上获得新职责的方式发生了怎样的变化？

**示范**　83 词 · 复审 7.0 / 7.5 / 7.0 / 7.5

The clearest change is that responsibilities now arrive through tools rather than titles. A few years ago you'd wait for a formal promotion to run a project; now a shared document quietly makes you the person who coordinates everything. That's efficient, but it blurs the line between learning and being taken advantage of. The exception I'd point to is smaller organisations, where people still sit down and agree on a new role face to face, which I think works better for everyone involved.

**表达**

- **arrive through tools rather than titles** · 通过工具而非头衔到来。对比两种获得职责的途径，句式简洁有力。
- **a formal promotion** · 正式的晋升。与随意的职责增加形成对照。
- **blurs the line between** · 模糊了……之间的界限。常用于讨论两种概念难以区分的情况。
- **being taken advantage of** · 被占便宜、被利用。被动结构，指付出得不到应有回报。
- **face to face** · 面对面地。副词短语，强调直接沟通。

**答题思路**　抓住“职责通过工具而非头衔到来”这一变化，再用小公司面对面商定的例外作对比。

#### `p2-local-custom-q2` · 让你好奇的一项习俗

**题目**　Do you think young people today are less curious about traditional customs than older generations?  
**中文**　你觉得现在的年轻人比老一辈对传统习俗更好奇吗？

**示范**　99 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

I'm not sure it's about being less curious, more about what catches their attention. My cousin is in her early twenties and she's fascinated by a mid-autumn lantern custom in our town, but only because she can photograph it and post it online. She wouldn't sit through a long ceremony, though. So curiosity is still there, it's just channelled differently. Older people tend to value the meaning behind a ritual, while younger ones are drawn to the visual or social side. That said, I've met plenty of teenagers who ask really sharp questions about why we do certain things.

**表达**

- **catches their attention** · 吸引他们的注意。比 attract 更口语化
- **fascinated by** · 对……着迷。后接名词或动名词
- **sit through** · 耐着性子看完/听完。暗示过程漫长无聊
- **channelled differently** · 以不同方式表达。channel 指引导兴趣、精力
- **That said** · 话虽如此。转折连接语，口语常用

**答题思路**　用表妹拍照发网上的例子说明好奇心仍在，只是表达方式变了。

#### `p2-poster-that-worked-q4` · 吸引你注意的一张海报

**题目**　Should there be rules about where advertisements and posters can be displayed?  
**中文**　是否应该对广告和海报的张贴地点制定规定？

**示范**　82 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

I lean towards yes, but with a light touch rather than a blanket ban. In my neighbourhood, a few companies covered the bus shelters with posters that blocked the timetables, which was genuinely annoying. Simple rules about keeping certain surfaces clear seem reasonable to me. That said, I would hate to see a rule that silences small local events, like a church choir or a lost-cat notice. The test should be whether a poster serves the public or just crowds it out.

**表达**

- **lean towards** · 倾向于。比 agree 委婉，表示尚未完全确定。
- **a light touch** · 温和的处理方式。常与 regulation 搭配，指不过度干预。
- **a blanket ban** · 全面禁令。blanket 作定语，表示一概适用的。
- **crowds it out** · 把它挤掉。crowd out 指因占据空间而使其他事物消失。
- **the test should be whether** · 判断标准应是是否。用于提出衡量规则的标准。

**答题思路**　先表态支持但强调适度，再用公交站和社区通知作对比。

#### `p2-last-minute-change-q3` · 临时改动的计划

**题目**　Should schools teach students how to adapt when plans go wrong?  
**中文**　学校应该教学生如何在计划出错时随机应变吗？

**示范**　90 词 · 复审 7.0 / 7.0 / 7.0 / 7.0

Yes, though I would not make it a separate subject. The useful version is built into real tasks, like a group project where the teacher deliberately removes a resource halfway through and asks students to replan. I saw this in a cooking class once: the oven broke, and the students had to finish the dishes on a hob. They complained, but they learned more in that hour than in a term of lectures. The key is that the setback has to be small and safe, otherwise it just teaches panic.

**表达**

- **built into real tasks** · 融入真实任务之中。be built into 表示“被纳入、融入”，常用于课程或制度设计。
- **deliberately removes a resource** · 故意撤走一项资源。deliberately 表示“故意地”，强调教学设计的有意为之。
- **had to finish the dishes on a hob** · 不得不在炉灶上把菜做完。hob 指炉灶台面，此处为具体场景词汇。
- **the setback has to be small and safe** · 挫折必须小而安全。setback 指挫折、阻碍；此句用于提出条件。
- **otherwise it just teaches panic** · 否则只会教人恐慌。otherwise 引出反效果，teaches panic 为形象说法。

**答题思路**　赞成但反对单设科目，用烹饪课烤箱坏掉的例子说明小挫折更有效。

#### `p2-hand-me-down-q2` · 长辈传下来的物件

**题目**　Do handed-down objects cause any problems within families, for instance when several people want the same item?  
**中文**　传下来的物件会在家庭内部引发问题吗，比如几个人都想要同一件东西时？

**示范**　98 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Yes, and the awkward cases are usually the small, valuable ones rather than the big furniture nobody argues about. In one family I know, two sisters both expected to inherit their grandmother's sewing machine, and the disagreement dragged on for months. What made it worse was that no one had ever discussed it openly, so each side assumed the outcome was obvious. A sensible exception is to let the person who actually uses the object keep it, since a machine sitting unused in a cupboard honours nobody. Written wishes, even a short note, prevent most of this bitterness.

**表达**

- **the awkward cases** · 棘手的情况。awkward 指令人尴尬、难处理的
- **dragged on** · 拖延了很久。drag on 强调事情久拖不决
- **assumed the outcome was obvious** · 以为结果显而易见。assume 后接从句，语气自然
- **A sensible exception is to** · 一个合理的例外是。引出反常规处理方式，适合讨论题
- **prevent most of this bitterness** · 避免大部分这类怨气。bitterness 指因不公平产生的怨恨

**答题思路**　用缝纫机的具体纠纷说明问题，再提出“谁用归谁”的例外和书面意愿的解决办法。

#### `p2-collecting-small-items-q2` · 偶然开始的一项收藏

**题目**　Do you think a hobby like collecting can teach children anything useful?  
**中文**　你认为像收藏这样的爱好能教给孩子什么有用的东西吗？

**示范**　89 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

Yes, though I would not overstate it. My cousin's daughter collects pressed leaves, and she has learned to label them with the date and place, which is basic record-keeping. She also has to decide what to throw away when her folder is full, and that is a kind of budgeting. The exception is when adults take over and turn it into a competition, because then the child just follows orders. On the whole, I think the value comes from the child running the project, not from the objects themselves.

**表达**

- **I would not overstate it** · 我不会夸大这一点。用于表达谨慎肯定，语气成熟。
- **basic record-keeping** · 基本的记录整理。描述可迁移的实用技能。
- **a kind of budgeting** · 一种预算管理。把取舍比作预算，形象具体。
- **The exception is when** · 例外情况是当……。引出反例，避免一边倒。
- **the child running the project** · 由孩子自己主导这件事。run 表示“掌管、主导”。

**答题思路**　用孩子整理树叶标签和取舍的例子说明收藏的可迁移技能。

#### `p2-saving-leftovers-q4` · 利用剩菜的一个办法

**题目**　Do you think schools should teach children how to use leftovers, or is this something families should handle?  
**中文**　你认为学校应该教孩子如何利用剩菜，还是这应该由家庭来负责？

**示范**　87 词 · 复审 7.0 / 7.0 / 7.0 / 7.5

I would say both, but they teach different lessons. Families pass on habits, like my mother showing me how to turn Sunday roast into Monday soup. Schools, on the other hand, can reach children whose parents never cook at home, and they can explain the science behind food safety in a way a parent might not. A school near us runs a small kitchen club where pupils plan meals around what is left in the fridge. That kind of hands-on lesson sticks far better than a lecture.

**表达**

- **pass on habits** · 把习惯传下去。pass on 表示传递、传承。
- **on the other hand** · 另一方面。用于对比两个观点，衔接自然。
- **the science behind food safety** · 食品安全背后的科学。behind 表示某现象背后的原理。
- **hands-on lesson** · 实践性课程。hands-on 强调动手操作，与理论相对。
- **sticks far better than a lecture** · 比讲课记得牢得多。stick 在此指知识被记住，口语常用。

**答题思路**　区分家庭传习惯和学校教科学，用厨房社团说明实践效果。
