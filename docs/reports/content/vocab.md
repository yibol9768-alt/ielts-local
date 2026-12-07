# 雅思训练 · 词书数据交付

## 来源与许可

| 数据 | 采用内容、版本及许可 | 来源 |
| --- | --- | --- |
| ECDICT | 固定提交 `39cfb9672c0906b63569e0453c2e6abfb9ab182a` 的标准 `ecdict.csv`。仓库为 MIT，版权声明为 Copyright (c) 2025 Linwei。公开包采用词面、标签、音标、频率排名、词形及星级等元数据 | [项目及字段说明](https://github.com/skywind3000/ECDICT/blob/39cfb9672c0906b63569e0453c2e6abfb9ab182a/README.md) · [下载 CSV](https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv) · [MIT 原文](https://github.com/skywind3000/ECDICT/blob/39cfb9672c0906b63569e0453c2e6abfb9ab182a/LICENSE) |
| NAWL | New Academic Word List 1.2，957 个词面。官方词频统计表，CC BY-SA 4.0，署名 Charles Browne、Brent Culligan、Joseph Phillips | [官方网及许可声明](https://www.newgeneralservicelist.com/new-academic-word-list) · [下载 CSV](https://www.newgeneralservicelist.com/s/NAWL_12_stats.csv) |
| NGSL | New General Service List 1.2，2,809 个词面。官方词频统计表，CC BY-SA 4.0，署名 Charles Browne、Brent Culligan、Joseph Phillips | [官方网及许可声明](https://www.newgeneralservicelist.com/new-general-service-list) · [下载 CSV](https://www.newgeneralservicelist.com/s/NGSL_12_stats.csv) |
| AWL | 本版未引入 Coxhead AWL，也无 AWL 标签。官方页面未列出可公开分发改编数据的许可，学校通用版权条款对免申请转载要求非商业用途及不修改 | [AWL 官方页面](https://www.wgtn.ac.nz/lals/resources/academicwordlist) · [学校版权条款](https://www.wgtn.ac.nz/site-info/copyright) |
| Kokoro | `hexgrad/Kokoro-82M` v1.0，固定模型提交 `f3ff3571791e39611d31c381e3a41a3af07b4987`，模型卡标为 Apache-2.0。用 `bf_emma` 和 `af_heart` 合成 | [固定版本模型卡](https://huggingface.co/hexgrad/Kokoro-82M/blob/f3ff3571791e39611d31c381e3a41a3af07b4987/README.md) · [Apache-2.0 原文](https://www.apache.org/licenses/LICENSE-2.0) |

许可证原文保存在 ECDICT-MIT.txt（`vocab/sources/ECDICT-MIT.txt`）、CC-BY-SA-4.0.txt（`vocab/sources/CC-BY-SA-4.0.txt`） 和 Kokoro-Apache-2.0.txt（`vocab/sources/Kokoro-Apache-2.0.txt`）。包内按实际来源附许可证全文、署名、版本、数据链接、SHA-256 和修改说明。NAWL、NGSL 摘录及词表适配保留 CC BY-SA 4.0。官方项目已迁移，实际下载使用作者指明的 `.com` 域名。 [作者迁移公告](https://www.newgeneralservicelist.com/faqs-4) · [CC BY-SA 4.0 法律文本](https://creativecommons.org/licenses/by-sa/4.0/legalcode)

ECDICT 的 README 记载了多来源积累与爬取音标的历史，中文释义没有逐条上游署名。源 CSV 保留用于本地核查，公开包的中文释义、词性、例句与译文由 DeepSeek 从词面独立生成。没有将商业雅思词书或导出的原题文本用于生成。题库真实用例可由应用在已安装题包里做本地查找。

原始数据 SHA-256

```text
ECDICT  d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc
NAWL    4c99a9512730496fb19b7fbdd69831a1333ac3dd5f10cafb71487dd03c8f41f0
NGSL    2098bab8955a120a9766c6282a51d7d578c6cb0a7d946600d2ffb73ba25a0b44
Kokoro  496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4
```

## ECDICT 样本与覆盖

源 CSV 共 770,611 行，以空白拆分 `tag` 后精确匹配 `ielts`，命中 5,040 行，归一词面也为 5,040 个。保留源标签中的独立词面，包含复数、时态变体及英美拼写变体。

| ECDICT 字段 | IELTS 基数内覆盖 |
| --- | ---: |
| 音标 | 4,794 / 5,040 |
| 中文释义含汉字 | 5,040 / 5,040 |
| 独立 `pos` 列 | 0 / 5,040 |
| 中文释义有可识别词性前缀 | 4,999 / 5,040 |
| 柯林斯星级 | 4,284 / 5,040 |
| 牛津 3000 阳性标记 | 1,568 / 5,040 |
| BNC/当代语料排名 | 4,701 / 4,628 |
| `exchange` 词形记录 | 4,259 / 5,040 |

用种子 `20261206` 在 IELTS 词条中不放回抽取 50 条，逐条查看释义是否覆盖可学习的常见义项。44 条可以直接理解，6 条含义项排序、旧义或漏义问题，仍有可用信息。例如 `levels` 先列色阶义，`elements` 漏列常见的元素、要素义，`pathos` 混入不适合学习的义项。其余标记为 `slot`、`hinder`、`oversee`。样本没有缺失中文。原始抽样清单和字段覆盖统计见 source-stats.json（`vocab/work/source-stats.json`）。

## 格式与组册

词书数据 v1 和 v2 共用现有 `.ieltspack` v1 ZIP、下载校验、原子安装和 `media:` 引用。SCHEMA-vocab.md（`vocab/SCHEMA-vocab.md`）每个分册可独立安装。相同归一词面在各册共享 ID，应用可用该 ID 管理复习记录。清单及目录片段的访问级别均为 `public`。

IELTS 排序由 `0.4 × log10(1+BNC) + 0.6 × log10(1+frq) − 0.16 × 星级` 确定，分数升序，同分按归一词面排序。缺失排名各自按 100,000、未评级计 0 星，均只用于排序。依次三等分为核心、进阶、拔高，每册 1,680 词。NAWL、NGSL 按官方排名排序，分别与 IELTS 重叠 479、1,494 词，两份官方表之间没有相同归一词面。三源合并后共 6,833 个词面。

21 个分册含 3 个 IELTS 档、2 个正式词表和 16 个话题册，合计 16,842 个跨册学习位置。5,040 个 IELTS 词均有话题标记，其中 2,996 个有两个话题。通用表达册收录缺乏强主题归属的词。

## 例句质量与审阅

词书 v1 中，`deepseek-v4.1-flash` 以最多 8 并发，为 6,833 个去重词面各生成一句英文和一句简体中文译文。自动检查非空中文、英文长度、允许的词性和话题，以及按词边界匹配词面或 ECDICT 的具体屈折形式。最终 6,570 句命中词面、263 句命中词形，英文例句去重后仍为 6,833 句。生成器对格式、翻译或词形校验失败的记录分小批重试，最终全部通过。话题归类和中英文语义依赖模型和抽样审阅。

[100 条样本](SAMPLES.md)以固定种子分层随机抽样，IELTS 三档、NAWL、NGSL 各 20 词，跨册去重。本轮逐条核对例句流畅度、双语对齐、例句所用义项和话题，修订了其中 19 条。典型修订包括 `request`、`public` 的例句词性，`arrangement` 的插花义，`mails` 的可数用法问题，以及 `PhD` 的拼写大小写。其余 81 条原样保留。修订见 CORRECTIONS.json（`vocab/review/CORRECTIONS.json`）。

<!-- vocab-version-2-start -->

## 词书数据 v2（包发行号 3）

已通过校验并写入检查点 6,833/6,833 个词面，含 11,281 个义项、10,923 个雅思优先教学义和 15,298 条双语例句。按词性连续分组，保留 v1 的平面义项索引结构、词条 ID、话题和组册。
格式和兼容约定（`vocab/SCHEMA-vocab.md`）

| 字段 | 存在词数 | 非空词数 | 非空占已通过词条 |
| --- | ---: | ---: | ---: |
| 义项（`senses`） | 6,833 | 6,833 | 100.0% |
| 2–3 条双语例句（`examples`） | 6,833 | 6,833 | 100.0% |
| 搭配（`collocations`） | 6,833 | 6,829 | 99.9% |
| 同义（`synonyms`） | 6,833 | 6,628 | 97.0% |
| 近义（`near`） | 6,833 | 6,772 | 99.1% |
| 反义（`antonyms`） | 6,833 | 4,439 | 65.0% |
| 派生词（`derivatives`） | 6,833 | 6,014 | 88.0% |
| 构词（`morphology`） | 6,833 | 4,317 | 63.2% |
| 助记（`mnemonic`） | 6,833 | 6,833 | 100.0% |
| 易混词（`confusables`） | 6,833 | 6,821 | 99.8% |
| 干扰项（`distractors`） | 6,833 | 6,833 | 100.0% |
| 配图引用（`imageRef`） | 6,833 | 0 | 0.0% |

### 自动校验与抽样

首次尝试 6,833 条，未通过 2,440 条（35.7%）。累计 13,630 次词条尝试，未通过 6,797 次（49.9%，含早期 JSON 格式试跑、网络失败和重试）。
失败次数最多的检查为 `lookalike-invalid` 1,222 次、`invalid-sense-index` 936 次、`derivative-ecdict` 730 次、`collocation-headword` 724 次、`confusable-ecdict` 478 次、`morphology-order` 401 次、`semantic` 348 次、`examples` 327 次。
本地检查 JSON 结构、义项和题目索引、例句词形、词形中的标点边界、ECDICT 中派生词和形近词、拼写距离及中文选项重复。通过后由独立 DeepSeek 调用复核选项在词义上是否成立。标记反映当前词书教学优先级，未使用真题词频或商业词书做依据。

采用固定种子在 IELTS 三档、NAWL 和 NGSL 各抽 20 条，跨册去重。主会话可逐条核对例句、译文、语义关系及助记，样本保留词条的完整字段。[100 条样本](SAMPLES-v2.md)

先导抽检后重生成了 `text` 的文本义、例句和干扰项，重写了 `street`、`chat`、`capacity` 三词的助记，并清理了 `capacity` 的不可靠构词拆解。抽检修订记录（`vocab/work/v2/editorial-check.json`）

### 音频

Kokoro v1.0 CPU，`nice -n 10`，systemd 用户 scope `MemoryMax=4G`。核心册新版例句使用英式 `bf_emma`，每段为 24 kHz、单声道、48 kb/s MP3。发音沿用单独任务的英式 `bf_emma` 和美式 `af_heart`。

| 内容 | 现有段数 | 总时长（小时） | 大小（MiB） |
| --- | ---: | ---: | ---: |
| 核心新版例句 | 3,975 | 5.05 | 106.24 |
| 英式单词 | 6,833 | 1.94 | 43.84 |
| 美式单词 | 6,833 | 2.74 | 60.36 |

核心册已有 1,680/1,680 个新词条和 3,975 个生成例句。新例句音频已全部完成，双口音单词音频检查点已齐备。
实测 100 段用时 268.1 秒。按字符长度折算，其余册 11,323 句约需 8.75 小时。跨册重词只合成一次，新增任务待主会话决定。
例句基准（`vocab/work/v2/example-audio-benchmark.json`）

逐册估算按本册尚缺朗读的例句计算。重叠词的例句只需合成一次，跨册总量见上文。

| 分册 | 尚缺的例句音频 | 单独补齐约需（小时） |
| --- | ---: | ---: |
| 雅思核心词 · 第 2 级（进阶） | 3,783 | 2.91 |
| 雅思核心词 · 第 3 级（拔高） | 3,599 | 2.86 |
| 学术核心词 NAWL | 1,922 | 1.52 |
| 基础必备词 NGSL | 3,173 | 2.36 |
| 话题词 · 环境与能源 | 741 | 0.58 |
| 话题词 · 教育 | 857 | 0.69 |
| 话题词 · 科技 | 354 | 0.28 |
| 话题词 · 健康 | 757 | 0.59 |
| 话题词 · 城市与交通 | 771 | 0.60 |
| 话题词 · 文化与艺术 | 857 | 0.67 |
| 话题词 · 经济与工作 | 1,261 | 1.00 |
| 话题词 · 自然与动物 | 863 | 0.66 |
| 话题词 · 建筑 | 483 | 0.37 |
| 话题词 · 社会 | 1,381 | 1.10 |
| 话题词 · 媒体 | 346 | 0.28 |
| 话题词 · 旅游 | 465 | 0.37 |
| 话题词 · 食物 | 424 | 0.32 |
| 话题词 · 科研与学术 | 645 | 0.52 |
| 话题词 · 日常生活 | 1,428 | 1.07 |
| 话题词 · 通用表达 | 117 | 0.09 |

核心新版例句逐段统计（`vocab/work/v2/example-audio-stats.json`）

### 配图调研与 50 词小样

| 候选 | 许可 | 适用范围 |
| --- | --- | --- |
| OpenMoji 17.0.0 | CC BY-SA 4.0 | 开放分类和图稿，每张带有标注和作者字段。再发布时署名、附许可证、注明修改。改编图稿用同一许可发布。[官方 FAQ](https://github.com/hfg-gmuend/openmoji/blob/17.0.0/FAQ.md)．[许可证](https://creativecommons.org/licenses/by-sa/4.0/) |
| Twemoji | 图稿 CC BY 4.0 | 可作另一套视觉风格。再分发图稿需保留署名及许可信息。[官方图稿许可](https://github.com/jdecked/twemoji/blob/main/LICENSE-GRAPHICS) |
| Microsoft Fluent Emoji | MIT | 开源仓库内的图稿，随分发保留版权和许可全文。[官方仓库](https://github.com/microsoft/fluentui-emoji)．[许可证](https://github.com/microsoft/fluentui-emoji/blob/main/LICENSE) |

在 OpenMoji 上游 4,495 个标注中，对 6,833 个 v2 词条按义项做保守匹配。命中 174 个具体名词、23 个动作词，按词面去重后 195 个，占 2.9%。分类白名单、英文标注精确命中、名词／动词词性和人工核对的别名规则共同决定匹配。例如 `seal` 只在「海豹」义使用，`cooking` 只在 `cook` 的做饭动词义使用。覆盖统计是这一规则的保守结果，分母为全词表。`senseIndex` 对应词条 v2 中的具体义项。[固定版本元数据](https://github.com/hfg-gmuend/openmoji/blob/17.0.0/data/openmoji.json) · 逐词匹配（`vocab/work/v2/image-coverage.json`）

OpenMoji（HfG Schwäbisch Gmünd 及贡献者），CC BY-SA 4.0，图稿原样。 小样供配图流程审阅，发行包的 `imageRef` 保留空值。[图稿目录](https://github.com/hfg-gmuend/openmoji/tree/17.0.0/color/72x72)

| 词 | 匹配义项 | OpenMoji 原图 |
| --- | --- | --- |
| `bicycle` | n · 自行车 | bicycle（`vocab/review/images-v2/1F6B2.png`） [bicycle · Ronja Bäurlen](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F6B2.png) |
| `airplane` | n · 飞机（尤指美式英语中的固定翼航空器） | airplane（`vocab/review/images-v2/2708.png`） [airplane · Ronja Bäurlen](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/2708.png) |
| `ambulance` | n · 救护车 | ambulance（`vocab/review/images-v2/1F691.png`） [ambulance · Ronja Bäurlen](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F691.png) |
| `anchor` | n · 锚 | anchor（`vocab/review/images-v2/2693.png`） [anchor · Ronja Bäurlen](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/2693.png) |
| `balloon` | n · 气球 | balloon（`vocab/review/images-v2/1F388.png`） [balloon · Laura Humpfer](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F388.png) |
| `battery` | n · 电池 | battery（`vocab/review/images-v2/1F50B.png`） [battery · Jonas Roßner](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F50B.png) |
| `bear` | n · 熊 | bear（`vocab/review/images-v2/1F43B.png`） [bear · Sofie Ascherl](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F43B.png) |
| `bed` | n · 床 | bed（`vocab/review/images-v2/1F6CF.png`） [bed · Lisa Schulz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F6CF.png) |
| `bell` | n · 铃 | bell（`vocab/review/images-v2/1F514.png`） [bell · Rana Cakir](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F514.png) |
| `bird` | n · 鸟 | bird（`vocab/review/images-v2/1F426.png`） [bird · Selina Bauder](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F426.png) |
| `blossom` | n · 花 | blossom（`vocab/review/images-v2/1F33C.png`） [blossom · Hilda Kalyoncu](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F33C.png) |
| `bread` | n · 面包 | bread（`vocab/review/images-v2/1F35E.png`） [bread · Miriam Vollmeier](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F35E.png) |
| `briefcase` | n · 公文包 | briefcase（`vocab/review/images-v2/1F4BC.png`） [briefcase · Sina Schulz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F4BC.png) |
| `bucket` | n · 桶 | bucket（`vocab/review/images-v2/1FAA3.png`） [bucket · Liz Bravo](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1FAA3.png) |
| `camera` | n · 照相机 | camera（`vocab/review/images-v2/1F4F7.png`） [camera · Sina Schulz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F4F7.png) |
| `candle` | n · 蜡烛 | candle（`vocab/review/images-v2/1F56F.png`） [candle · Sina Schulz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F56F.png) |
| `carrot` | n · 胡萝卜 | carrot（`vocab/review/images-v2/1F955.png`） [carrot · Marius Schnabel](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F955.png) |
| `castle` | n · 城堡 | castle（`vocab/review/images-v2/1F3F0.png`） [castle · Martin Wehl](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F3F0.png) |
| `cat` | n · 猫 | cat（`vocab/review/images-v2/1F408.png`） [cat · Sofie Ascherl](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F408.png) |
| `chair` | n · 椅子 | chair（`vocab/review/images-v2/1FA91.png`） [chair · Sam Eckert](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1FA91.png) |
| `chicken` | n · 鸡 | chicken（`vocab/review/images-v2/1F414.png`） [chicken · Selina Bauder](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F414.png) |
| `cloud` | n · 云 | cloud（`vocab/review/images-v2/2601.png`） [cloud · Vanessa Boutzikoudi](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/2601.png) |
| `coin` | n · 硬币 | coin（`vocab/review/images-v2/1FA99.png`） [coin · Liz Bravo](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1FA99.png) |
| `cow` | n · 奶牛 | cow（`vocab/review/images-v2/1F404.png`） [cow · Sofie Ascherl](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F404.png) |
| `crocodile` | n · 鳄鱼 | crocodile（`vocab/review/images-v2/1F40A.png`） [crocodile · Selina Bauder](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F40A.png) |
| `cucumber` | n · 黄瓜 | cucumber（`vocab/review/images-v2/1F952.png`） [cucumber · Liz Bravo](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F952.png) |
| `dog` | n · 狗 | dog（`vocab/review/images-v2/1F415.png`） [dog · Sofie Ascherl](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F415.png) |
| `door` | n · 门 | door（`vocab/review/images-v2/1F6AA.png`） [door · Lisa Schulz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F6AA.png) |
| `eagle` | n · 鹰 | eagle（`vocab/review/images-v2/1F985.png`） [eagle · Selina Bauder](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F985.png) |
| `egg` | n · 蛋 | egg（`vocab/review/images-v2/1F95A.png`） [egg · Niklas Kuntz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F95A.png) |
| `envelope` | n · 信封 | envelope（`vocab/review/images-v2/2709.png`） [envelope · Marius Schnabel](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/2709.png) |
| `factory` | n · 工厂 | factory（`vocab/review/images-v2/1F3ED.png`） [factory · Martin Wehl](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F3ED.png) |
| `ferry` | n · 渡船 | ferry（`vocab/review/images-v2/26F4.png`） [ferry · Lois Proksch](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/26F4.png) |
| `fire` | n · 火 | fire（`vocab/review/images-v2/1F525.png`） [fire · Guemil Project](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F525.png) |
| `fish` | n · 鱼 | fish（`vocab/review/images-v2/1F41F.png`） [fish · Selina Bauder](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F41F.png) |
| `walk` | v · 步行 | person walking（`vocab/review/images-v2/1F6B6.png`） [person walking · Johanna Wellnitz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F6B6.png) |
| `run` | v · 跑 | person running（`vocab/review/images-v2/1F3C3.png`） [person running · Johanna Wellnitz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F3C3.png) |
| `climb` | v · 攀登 | person climbing（`vocab/review/images-v2/1F9D7.png`） [person climbing · Johanna Wellnitz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F9D7.png) |
| `swim` | v · 游泳 | person swimming（`vocab/review/images-v2/1F3CA.png`） [person swimming · Johanna Wellnitz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F3CA.png) |
| `ski` | v · 滑雪 | skier（`vocab/review/images-v2/26F7.png`） [skier · Johanna Wellnitz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/26F7.png) |
| `row` | v · 划船 | person rowing boat（`vocab/review/images-v2/1F6A3.png`） [person rowing boat · Johanna Wellnitz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F6A3.png) |
| `cycle` | v · 骑自行车 | person biking（`vocab/review/images-v2/1F6B4.png`） [person biking · Johanna Wellnitz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F6B4.png) |
| `write` | v · 写 | writing hand（`vocab/review/images-v2/270D.png`） [writing hand · Daniel Utz](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/270D.png) |
| `wave` | v · 挥手 | waving hand（`vocab/review/images-v2/1F44B.png`） [waving hand · Julian Grüneberg](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F44B.png) |
| `cook` | v · 烹饪 | cooking（`vocab/review/images-v2/1F373.png`） [cooking · Miriam Vollmeier](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F373.png) |
| `sleep` | v · 睡觉 | sleeping face（`vocab/review/images-v2/1F634.png`） [sleeping face · Emily Jäger](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F634.png) |
| `bathe` | v · 洗澡 | person taking bath（`vocab/review/images-v2/1F6C0.png`） [person taking bath · Anne Frauendorf](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F6C0.png) |
| `sneeze` | v · 打喷嚏 | sneezing face（`vocab/review/images-v2/1F927.png`） [sneezing face · Emily Jäger](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F927.png) |
| `smile` | v · 微笑 | smiling face with smiling eyes（`vocab/review/images-v2/1F60A.png`） [smiling face with smiling eyes · Emily Jäger](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F60A.png) |
| `cry` | v · 哭 | crying face（`vocab/review/images-v2/1F622.png`） [crying face · Mariella Steeb](https://raw.githubusercontent.com/hfg-gmuend/openmoji/17.0.0/color/72x72/1F622.png) |

### 打包与发布

21 个分册均完成词书和题包 CLI 校验，已以 `public` 发布为发行号 3。无码目录逐项核对版本、路径、权限、体积与哈希，并通过 HTTP 下载全部 21 包逐包比对 SHA-256。跨册共 16,842 个学习位置、38,041 条例句位置、47,498 份 MP3，下载合计 650.97 MiB。发行目录（`vocab/out/v3/catalog.json`）

<!-- vocab-version-2-end -->

## Kokoro 音频（包版本 2）

使用本地 Kokoro v1.0 CPU 模型，英式为 `bf_emma`，美式为 `af_heart`。进程以 nice 10 运行，systemd scope 的 MemoryMax 为 4 GiB。输出为 24 kHz、单声道、48 kb/s MP3。每段音频原子写入，匹配原文及文件大小的检查点可复用；沿用初版小样中原文匹配的音频。

按英语字符长度对核心册例句分层抽取 48 句，累计单段用时 508.9 秒。按 3 个单线程进程和全词表平均句长外推，预计需要 6.83 小时，结合断点续跑阶段的实测吞吐取保守估计 8.78 小时。按阈值合成核心册的 1,680 句，其余 5,153 句留待后续。 逐段统计（`vocab/work/audio-full-stats.json`）

| 音频 | 去重段数 | 总时长（小时） | 字节 |
| --- | ---: | ---: | ---: |
| 英式词面 | 6,833 | 1.94 | 45,967,245 |
| 美式词面 | 6,833 | 2.74 | 63,291,741 |
| 英式例句 | 1,680 | 2.45 | 53,912,592 |

## 本机发布与验证

21 个词书包均发布为 v2、类别「词表」、`public`。独立分册共含 39,524 份 MP3，包体合计 473,035,153 字节（451.12 MiB）。发布器对新 ID 从 v1 起号，先以访问码保护的旧版建立版本基线，再发布公开 v2。目录的 `unitCount` 由服务按题目单元计算，词条数见下表。

| 包 ID | 目录名称 | 词条 | 音频文件 | 字节 |
| --- | --- | ---: | ---: | ---: |
| `vocab-ielts-core` | 雅思核心词 · 第 1 级（核心） | 1,680 | 5,040 | 82,154,333 |
| `vocab-ielts-intermediate` | 雅思核心词 · 第 2 级（进阶） | 1,680 | 3,360 | 28,228,658 |
| `vocab-ielts-advanced` | 雅思核心词 · 第 3 级（拔高） | 1,680 | 3,360 | 29,076,644 |
| `vocab-nawl` | 学术核心词 NAWL | 957 | 1,992 | 19,595,616 |
| `vocab-ngsl` | 基础必备词 NGSL | 2,809 | 7,006 | 90,512,107 |
| `vocab-topic-environment` | 话题词 · 环境与能源 | 550 | 1,315 | 16,418,121 |
| `vocab-topic-education` | 话题词 · 教育 | 659 | 1,577 | 20,208,330 |
| `vocab-topic-technology` | 话题词 · 科技 | 226 | 520 | 6,098,964 |
| `vocab-topic-health` | 话题词 · 健康 | 531 | 1,247 | 15,229,124 |
| `vocab-topic-transport` | 话题词 · 城市与交通 | 561 | 1,334 | 16,029,980 |
| `vocab-topic-culture` | 话题词 · 文化与艺术 | 548 | 1,254 | 14,581,230 |
| `vocab-topic-work` | 话题词 · 经济与工作 | 918 | 2,178 | 26,974,496 |
| `vocab-topic-nature` | 话题词 · 自然与动物 | 515 | 1,153 | 12,283,886 |
| `vocab-topic-architecture` | 话题词 · 建筑 | 311 | 716 | 8,202,040 |
| `vocab-topic-society` | 话题词 · 社会 | 952 | 2,223 | 27,072,156 |
| `vocab-topic-media` | 话题词 · 媒体 | 247 | 583 | 7,136,425 |
| `vocab-topic-tourism` | 话题词 · 旅游 | 328 | 771 | 9,097,079 |
| `vocab-topic-food` | 话题词 · 食物 | 271 | 622 | 6,939,115 |
| `vocab-topic-science` | 话题词 · 科研与学术 | 417 | 956 | 11,526,136 |
| `vocab-topic-daily` | 话题词 · 日常生活 | 916 | 2,112 | 23,157,740 |
| `vocab-topic-general` | 话题词 · 通用表达 | 86 | 205 | 2,512,973 |

21 包全部通过词书格式校验与题包 CLI verify。使用 curl 无码读取本机 `/v1/catalog`，逐项核对版本、名称、分类、访问级别、大小和 SHA-256。
通过目录路径下载 `vocab-ielts-core` v2，下载内容通过两套 verify，整包 SHA-256 为 `5e875d85b729d4f272b5c337a2664455eadc4d0c6b88f197711e3446d2f8e18d`。
v2 目录及整包摘要（`vocab/out/catalog.json`）

发布后，独立的发行号 3 任务将无码目录更新为 v3。21 个 v2 包仍保留在服务上，复查 v2 核心册下载的整包 SHA-256 与上文一致。

## 词书发行号 4 · 干扰项清洗

复核 6,833 个词条、10,923 组义项。2,616 个词条、3,827 组有改动，替换 4,661 个英文形近选项和 729 个中文干扰义。优先采用编辑距离 ≤2 的 ECDICT 非同义词，缺额使用最近的合格词，其中距离 3 的 373 个、距离 4 的 45 个、距离 5 的 2 个。每组保留三个英文形近词和三个中文干扰义。

21 个包均通过词书校验和题包 CLI verify，已用发布工具以 `public` 更新至 v4。无需访问码逐包下载复验，21 个 SHA-256 均与发行目录一致。见 发行目录（`vocab/out/v4/catalog.json`） 与 统计（`vocab/work/v4/distractor-report.json`）。
