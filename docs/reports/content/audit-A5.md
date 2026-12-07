# A5 词书完整性检查报告

检查时间：2026-12-07　范围：`./bankserver/packs/vocab-*` 共 21 本词书的**最新发行号**（17 本 v6、4 本 v5），合计 16,842 个词条、62,985 个媒体文件。只读检查，未改动任何题包或数据。

## 一、结论

- **A5 要求的五项检查全部通过，0 处不合格**：配图存在且为 512×512 有效 webp（15,478/15,478）、词条 en-GB/en-US 发音存在且可解码（16,842/16,842）、例句均含词面或屈折（38,041/38,041）、中文释义非空（28,336/28,336）、干扰项与正确释义不重复（27,347/27,347 组）。每本书各项通过率均为 100%，见第三节。
- 另外做的一致性核对里发现 **2 项实质问题**（1 条词条的 ID 与词面不符；325 个共享词条的插画引用跨册不一致）和 **2 项观察**。均不阻断发布，但建议在下一版修掉。
- 为避免"零问题"是脚本漏检，已用注入故障的变异包做自检：9 类人为故障全部被检出（见第四节）。

### 最严重的 5 条

1. **`mathematical` 词条的 ID 与词面不符**（`vocab-ielts-advanced` v6、`vocab-topic-science` v6）。词条 id 为 `en-e1f42b10fccf8c3ee1d8b8c7`，该 ID 实际是 `mathematic` 的规范 ID；按词面 `mathematical` 应为 `en-d84cbe8b573d0b43acc327b4`。音标、义项、例句、配图内容全部是 mathematical，说明词条改名后没有重算 ID。影响词条 ID 的"跨册、升级稳定"约定，日后若有另一册按规范 ID 收录 mathematical，会出现同词两 ID、学习状态不合并。
2. **325 个共享词条的 `imageRef` 跨册不一致**（同一 `entry.id` 在一册有插画、在另一册为 `null`）。例如 `expectancy`（health、society 有图，advanced 无图）、`millennium`（culture 有图，advanced 无图）、`drawback`（daily、transport 有图，advanced 无图）。与 SCHEMA-vocab "相同 entry.id 在同一版本的多个分册中共用词条内容"不符，同一词在不同书里一处有图一处空白。
3. 观察：**1,364 条词条没有配图（`imageRef: null`，占 8.1%）**，集中在三级册（advanced 149、core 186、intermediate 143）与 ngsl（429）。schema 允许 null，不算不合格，但若产品要求全配图需补齐。
4. 观察：**4 本话题册最新发行号仍是 5**（architecture、environment、general、tourism），其余 17 本已到 6；这 4 本的包内检查同样全部通过，只是版本落后一档，需确认是否为有意保留。
5. 观察（质量正向）：干扰项形近词共 82,041 处引用，全部能在 ECDICT（770,611 词）中查到实体词，没有生造词。

## 二、问题表

| 包 id | 文件内路径 | 问题 | 建议改法 |
| --- | --- | --- | --- |
| vocab-ielts-advanced（v6）、vocab-topic-science（v6） | `content/vocab/entries.json`，entry id `en-e1f42b10fccf8c3ee1d8b8c7` | headword `mathematical`，但 id 是 `mathematic` 的规范 ID（`sha256("mathematic")[:24]`）；应为 `en-d84cbe8b573d0b43acc327b4`。例句 id、音频目录、配图路径都沿用了旧 ID | 按 ECDICT 源词重新生成该词条：修正 entry id 与两条例句 id（`…-v2-ex1/2`）、对应 `media/…/kokoro-v1/<id>/…` 与 `sana-sprint-0.6b/<id>.webp`，两册同时重新出包；若确定要保留旧 ID，则把 headword/音标/例句改回 `mathematic` 并让义项与 ECDICT 一致 |
| 15 本（见下） | `content/vocab/entries.json`（325 个 entry id） | 同一 entry.id 的 `imageRef` 在一册非空、另一册为 null，共 325 个 id 出现不一致。无图侧集中在：advanced 103、core 101、intermediate 97、ngsl 17、topic-general 7、topic-transport 6、topic-daily 5，其余 culture 2、nawl 2、tourism 3、education/society/work/nature/science 各 1 | 由于同一 ID 的插画 URL 在各册一致，按"有图优先"回填：对无图册把这些词条的 `imageRef` 指向已有媒体（或在生成流水线中统一按 entry 生成一次插画、各册共用），并让 `manifest.counts.vocabImages` 同步 |
| 21 本 | `content/vocab/entries.json` | 1,364 条 `imageRef: null`（8.1%）：advanced 149、core 186、intermediate 143、ngsl 429、nawl 147、各话题册 2–49 | 非缺陷（schema 允许 null）。若要全配图，按缺图清单补生成 512×512 webp 再改 imageRef |
| vocab-topic-architecture、vocab-topic-environment、vocab-topic-general、vocab-topic-tourism | `manifest.json`（`version`） | 最新发行号仍为 5，落后其余册一档 | 确认是否需要与 v6 对齐（例如核心册例句音频、插画字段的补齐）；若不需升级，在目录里明确标注 |

各项通过率（全部 100%）：

| 包 id | 版本 | 词条 | 配图 (有效/引用) | 词条双音 (通过/应有) | 核心册词例句英音 (通过/应有) | 例句含词 (通过/总数) | 中文释义 (非空/总数) | 干扰项 (合规/总数) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| vocab-ielts-advanced | 6 | 1680 | 1531/1531 | 1680/1680 | 0/0 | 3599/3599 | 2441/2441 | 2387/2387 |
| vocab-ielts-core | 6 | 1680 | 1494/1494 | 1680/1680 | 3975/3975 | 3975/3975 | 3134/3134 | 2985/2985 |
| vocab-ielts-intermediate | 6 | 1680 | 1537/1537 | 1680/1680 | 0/0 | 3783/3783 | 2851/2851 | 2759/2759 |
| vocab-nawl | 6 | 957 | 810/810 | 957/957 | 181/181 | 2103/2103 | 1461/1461 | 1418/1418 |
| vocab-ngsl | 6 | 2809 | 2380/2380 | 2809/2809 | 3302/3302 | 6475/6475 | 5018/5018 | 4836/4836 |
| vocab-topic-architecture | 5 | 311 | 303/303 | 311/311 | 229/229 | 712/712 | 545/545 | 521/521 |
| vocab-topic-culture | 6 | 548 | 534/534 | 548/548 | 361/361 | 1218/1218 | 889/889 | 849/849 |
| vocab-topic-daily | 6 | 916 | 888/888 | 916/916 | 673/673 | 2101/2101 | 1628/1628 | 1570/1570 |
| vocab-topic-education | 6 | 659 | 618/618 | 659/659 | 612/612 | 1469/1469 | 1101/1101 | 1062/1062 |
| vocab-topic-environment | 5 | 550 | 530/530 | 550/550 | 509/509 | 1250/1250 | 941/941 | 908/908 |
| vocab-topic-food | 6 | 271 | 269/269 | 271/271 | 180/180 | 604/604 | 453/453 | 438/438 |
| vocab-topic-general | 5 | 86 | 72/72 | 86/86 | 75/75 | 192/192 | 136/136 | 127/127 |
| vocab-topic-health | 6 | 531 | 525/525 | 531/531 | 434/434 | 1191/1191 | 873/873 | 845/845 |
| vocab-topic-media | 6 | 247 | 229/229 | 247/247 | 209/209 | 555/555 | 408/408 | 396/396 |
| vocab-topic-nature | 6 | 515 | 508/508 | 515/515 | 295/295 | 1158/1158 | 863/863 | 829/829 |
| vocab-topic-science | 6 | 417 | 390/390 | 417/417 | 283/283 | 928/928 | 658/658 | 642/642 |
| vocab-topic-society | 6 | 952 | 903/903 | 952/952 | 755/755 | 2136/2136 | 1553/1553 | 1509/1509 |
| vocab-topic-technology | 6 | 226 | 214/214 | 226/226 | 164/164 | 518/518 | 377/377 | 366/366 |
| vocab-topic-tourism | 5 | 328 | 321/321 | 328/328 | 266/266 | 731/731 | 533/533 | 506/506 |
| vocab-topic-transport | 6 | 561 | 541/541 | 561/561 | 513/513 | 1284/1284 | 963/963 | 929/929 |
| vocab-topic-work | 6 | 918 | 881/881 | 918/918 | 798/798 | 2059/2059 | 1510/1510 | 1465/1465 |
| **合计** | — | **16842** | **15478/15478** | **16842/16842** | **13814/13814** | **38041/38041** | **28336/28336** | **27347/27347** |

口径说明：例句英音只对"属于核心册（vocab-ielts-core）的词"要求齐全，依据 SCHEMA-vocab 第 68 行"发行号 3 中，属于核心册的词在任何分册都携带全部新版例句的英式音频"；其余词条例句不带音频符合规范，因此不计失败。15,478 张配图全部为 512×512 webp。

## 三、额外核对（均通过）

- 清单与内容自洽：`book.id == manifest.packId`、`entryCount`、`counts.vocabEntries/vocabExamples/vocabImages/mediaFiles/mediaRefs/mediaBytes` 与实际一一相等；`vocabVersion` 在 manifest.source、book、entries、sources 四处一致为 2。
- 词条 ID：除上表那条 mathematical 外，其余 16,841 个 id 均等于 `en-` + `sha256(NFKC+casefold(headword))[:24]`；同册无重复 id、无重复词面。
- 媒体闭环：包内 62,985 个媒体文件（47,507 个 mp3、15,478 个 webp）与内容引用完全对应，**没有孤立文件、没有缺失引用**；`counts.mediaMissing` 全为 0。
- 音频：47,507 个 mp3 全部能被 ffprobe 解码且时长 > 0；`durationMs` 与实测时长偏差超过 800ms 的为 0 条。
- 结构：`senses` 1–3 项、`examples` 2–3 句、每条 ieltsCommon 义项恰好一组 `distractors`（3 个中文干扰释义 + 3 个形近词）、干扰项组内三项互不重复；`senseIndex` 不越界；词性码均在允许集合内；`sources.json` 覆盖 book.sourceIds、senses/examples/mnemonic 的 sourceId（含 imageRef.sourceId）；`imageRef.assetId` 与 `url` 文件名都等于 entry id。
- 目录关系：话题册所有 `topicIds` 都能在 `book.topics` 里解析，且都包含本册 topicId；三级册 `ielts.level` 与 book.level 一致（core/intermediate/advanced 各 1680 条）。

## 四、检查方法和命令

脚本目录 `./.qa/ds-A5/`（只写这里和报告）：

- `audit-vocab.py`：逐本取最新发行号（文件名取最大整数），用 `zipfile` 读 `manifest.json`、`content/vocab/{book,entries,sources}.json`；收集所有 `imageRef.url`/`audio.url` 引用，核对 `media/<host>/<path>` 是否在包内；把 `media/` 解到 `tmp/opencode` 临时目录，用 `PIL.Image` 逐张 `verify()` + 读格式与尺寸校验 webp，用 `ffprobe -v error -show_entries format=duration`（xargs -P16 并行）逐个 mp3 解码并读时长；然后逐词条做五项判定：
  - 例句含词：在 `en` 里按词边界（`(?<![a-z])…(?![a-z])`）匹配 `headword`/`lemma`/`matchedForm`/`forms` 的 p、d、i、3、r、t、s，并单独校验 `matchedForm` 本身在句中；
  - 中文释义：去空白后必须含 CJK 字符；
  - 干扰项：按 `；;，,、/|` 拆正确释义，规范化（去空白）后与每条 `meaningsZh` 比较，相等即判失败；形近词等于词面也判失败；组内重复、数量不是 3/3、`senseIndex` 与 ieltsCommon 不对应都判结构错误。
- `selftest.py`：把 `vocab-topic-food` v6 复制成 9 个变异包（截断 mp3、删 en-US、删 webp、用垃圾字节覆盖 webp、把 matchedForm 改成 `xyzzy` 并从例句删掉词面、清空 zh、把干扰项改成正确释义、改坏 entry id、删例句音频），逐个跑同一套检查。结果 `SELFTEST PASS`：9/9 全部被检出（含 `AUDIO_INVALID`、`AUDIO_MISSING`、`IMG_MISSING`、`IMG_INVALID`、`EX_NO_WORD`、`ZH_EMPTY`、`DISTRACTOR_SAME`、`ENTRY`），证明五项检查不是空跑。
- 辅助核对脚本（一次性，同样只读）：跨册内容一致性比对（同 id 逐字段 diff）、ECDICT 形近词核对（`./vocab/sources/ecdict.csv`，770,611 词）、孤立媒体与 counts 交叉核对、词条 ID 反算。

实际执行（全部前台）：

```
python3 ./.qa/ds-A5/audit-vocab.py ./.qa/ds-A5/result.json   # 全程约 2m22s
python3 ./.qa/ds-A5/selftest.py                                                  # 变异自检，约 18s
# 抽查单包：python3 -c 直接调用 check_pack('<pack>', Path('.../6.ieltspack'))
```

原始结果在 `./.qa/ds-A5/result.json`（每本的 stats、errors、warn 明细）。本批包最近一次重建时间为 03:49，早于本次检查（04:03–04:05），所以结论对应的是各目录当前的最新文件。

局限：本检查是机器可判定的完整性/一致性，不判断语义质量——干扰释义是否真的与正确义不同义、例句语法是否自然、插画与词义是否匹配，仍需人工抽读；`imageRef: null` 按 schema 视为合规，只在观察项里统计。
