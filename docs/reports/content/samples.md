# E. 导出工具试点：真实样本报告（2026-12-06，未登录）

试点命令：`node exporter/export.mjs --pilot`（基址 `https://www.9fnnn.com/api`、`/api/listen`）。
**实际请求：API 19 个（17 个 200、2 个 401，没有重试）+ 媒体下载 3 个，共 22 个，全是 GET**；没有登录、没有 POST/PUT/DELETE、没有交卷。用时约 17 秒。
产物：`data/manifest.json`、`data/responses/`（17 个信封 + `index.jsonl`）、`data/media/static.9fnnn.com/…`（3 个 mp3，12.6 MB，sha256 都和 OSS 头 `x-oss-meta-sha256` 一致）。逐请求日志：`exporter/logs/pilot-2026-12-06T13-51-41-746Z.requests.jsonl`，汇总：`exporter/logs/pilot-summary.json`。

试点选的卷：阅读 `Z家阅读12月高频` → unit `2016734588640526338`《The History of Tea V2》；听力 `D家听力全年高频` → unit `2016474115835789313`（AA Property Rentals，Part 1）。

---

## 1. `/exam` 里有没有标准答案

**没有可用的标准答案字段。** 每道题都有 `rightAnswer`、`userAnswer`、`state` 三个键，但两套卷 23 道题的值**全是 `null`**。阅读、听力都一样。

**但解析已经在卷面里**：每题有 `analyses[]`（解析、原文句子、易错点），还有 `sentenceIndex`（答案定位，指向 `articleJson` 的句号）。所以解析页的“解析/定位”不登录就能本地出，缺的只有“正确答案”这一项。

```jsonc
// GET /api/practice/v1/units/2016734588640526338/exam → data.parts[0].groups[0].questions[0]（截短）
{ "id": "2016686360947687426", "qNumber": "1", "type": "matching", "question": "Paragraph A",
  "headingParagraphIndex": 1, "sentenceIndex": "5-7",
  "rightAnswer": null, "userAnswer": null, "state": null, "bookmarked": null, "analysisText": "",
  "analyses": [
    { "labelsOne": "解析", "content": "皇帝在烧水时，干树叶偶然飘落进水里让他发现了茶，完全符合“偶然发现”的描述。", "level": 1 },
    { "labelsOne": "句子", "content": "(Paragraph A) \"Dried leaves from a nearby bush fell into the boiling water...\"" } ],
  "options": [ { "optionNum": "i", "option": "Not enough tea to meet demand", "id": "2016690876493430786" }, "…共 10 项" ] }
```

答案的其他可能来源（都还没验证）：
- 解析里的文字常常直接说出答案（如听力第 1 题“354 Forest Road”），但不是结构化字段，不能直接拿来判分。
- `GET /practice/v1/listening/vocabulary`（**匿名可调**）每个词带 `acceptedAnswers` 和出现的 `parts`，看起来就是听力填空题的标准词表（共 1812 个词）。能否和具体题号对上，要看 `entries/{id}` 的返回，试点没调。
- 结构化的 `rightAnswer` 大概率只在交卷后的 `results/{id}/review` 里——**要登录并交卷**，按 DESIGN.md“未决 1”，先问用户。

## 2. 实际结构和 renderer.md §2.2 推断的差别

| 项目 | 推断 | 实际 |
|---|---|---|
| 一个 unit 的粒度 | 整套卷，多个 Part | **一个 unit 就是一个 Part**（一篇阅读或一段听力）。两个专辑的 422 个 unit 全是 `partCount: 1`，`/exam` 返回 `parts` 长度 1。整套卷是前端“组卷”拼出来的。 |
| 外层 | 可能包在 `data`/`result` | 统一 `{"code":"200","data":{…},"msg":"OK"}`，**`code` 是字符串 "200"**。401 时信封不同（见 §5）。 |
| 解析 | 不在卷面 | 在：`questions[].analyses[]`、`sentenceIndex`（字符串，可能是 `"5-7"` 区间） |
| `articleJson` | `{segments, questions}` | 字符串化 JSON。阅读：`{language_code,title,segments:[{sentences:[{sentence_index,text}]}]}`；听力：`{language_code,segments:[{text,start_time,end_time,speaker,words:[{text,start_time,end_time,sentence_index…}]}]}`——**带逐词时间轴**。没有 `questions`。 |
| 原文 HTML | `content` 旧字段 | `article`（飞书导出的 HTML，`data-lark-html-role`）；`content` 不存在 |
| 音频 | `parts[].audioUrl` | 有，另有 `exAudioUrl`（试点里两者相同）、`relKey`（OSS 相对路径）；阅读为 `null` |
| 图片 | `group.image` | `group.image` 和 `group.imageUrl` 两个字段；试点两套都是 `null`，`<img>` 也没有。**图片 URL 形态还没见到**。 |
| group 字段 | type/qRange/title1/2/options/questions/contentHtml | 另有 `questionSubtype`（如 `reading_heading`）、`displayOrder`、`reuse`、`subtitle`、`partId`；`options` 在 group 和 question 上**各一份**（相同） |
| part 其他字段 | — | `label:"Part 1"`、`partNum:"Part 1"`（字符串不是数字）、`total`（题数）、`entryMode:"exam"`、`memoryLinkOnly`、`memoryLinkUrl`、`partEndCheckAudioEnabled`、`assets:[]`、`sentences:[]` |
| unit 顶层 | `{id, channel, parts}` | 另有 `title`、`icon`（如 `"A-5-(2-4)"`）、`color`（字符串 JSON）、`isCharge`、`sortNo` |
| `required-parts` | Part 列表 + 版本/hash | 线上没有资源包：`{"parts":[],"unitId":"…"}`；`runtime-mode` 返回 `effectiveMode:"online"`、`reason:"NO_ACTIVE_PACK_RELEASE"` |
| `guidance-audios` | `{unitIntro, unitOutro, partEndCheck…}` | `{schemaVersion:"listening-guidance-audio-v1", clips:[{slotType:"unit_intro"|"unit_outro", audioUrl, relKey, sha256, sizeBytes, mimeType, enabled, displayOrder}]}`，目前 2 段 |
| `albums/{id}/units` 行 | `{id,title,titleZh,channel,partId,…}` | 另有 `partCode`、`partNo`、`parts[{partId,partCode,questionTypes[]}]`、`sectionTabKeys`、`lockedForOrdinaryUsers`、`available`、`averageAccuracy`、`sevenDayReportTotal`、`entryMode`、`progressStatus` |

```jsonc
// guidance-audios（截短）
{"code":"200","data":{"clips":[{"audioUrl":"https://static.9fnnn.com/practice/listening-guidance-audio/unit_intro/listening-guidance-audio/2082714801344675842.mp3",
  "relKey":"practice/listening-guidance-audio/unit_intro/…/2082714801344675842.mp3","sha256":"02519bdc…","sizeBytes":902841,
  "slotType":"unit_intro","enabled":true,"displayOrder":1}, {"slotType":"unit_outro", "sizeBytes":3109666, "…": "…"}],
  "schemaVersion":"listening-guidance-audio-v1"},"msg":"OK"}
```

其他接口实际形态（都匿名 200）：
- `high-frequency/albums`：2 个榜（阅读 / 听力“7 天热榜”），每个 `slots[]` 内嵌前 `publicRowLimit=20` 行，`totalCount` 99 等，`hasMore:true` 时要调 `slots/{key}/rows`（slot key 形如 `part:Part 1`）。还有 `entryModeCounts:{exam:269, memory_link:35}`。
- `units/writing/albums`：2 个专辑（小作文 124 题、大作文 252 题）。
- `spelling-recall/catalog`：`unitTotal:73`，`groups[].items[]` 每项有 `unitId`（拼写单元）和 `companion`（同一 Part 的 `memory_link` 单元）。
- `parts/{id}/sentence-translations?locale=zh-CN`：`{hasTranslations, sourceArticleHash, translations:[{sentenceIndex, sentenceKey:"sentence:0", blockKey, paragraphIndex, zhText, reviewState}]}`，阅读一篇 44 句。
- `part-keyword-search/manifest`：`packageUrl` 指向 `https://static.9fnnn.com/catalog-part-search/v3/<hash>.json`（约 2 MB，710 条），导出工具已把它列进媒体。

## 3. 音频 URL

- 域名：`https://static.9fnnn.com/`（阿里云 OSS + CDN，响应头 `server: Tengine`、`x-oss-*`、`via: ens-cache…`）。路径：卷面音频 `practice/part/<partId>/part-exam-audio/<id>.mp3`，引导音频 `practice/listening-guidance-audio/<slot>/listening-guidance-audio/<id>.mp3`。
- **不带签名、不带过期参数**（URL 没有 query），响应 `x-oss-cdn-auth: success`、`access-control-allow-origin: *`、`cache-control: public, max-age=31536000, immutable`——是公开静态文件，可以长期缓存。
- **支持 Range**：请求带 `Range: bytes=0-` 返回 `206`、`accept-ranges: bytes`、`content-range: bytes 0-8540209/8540210`。导出工具靠这个做断点续传。
- 每个文件有 `x-oss-meta-sha256`，导出工具下载后校验（3 个都对上）。
- 大小：听力 Part 1 卷面音频 **8.54 MB**（MP3 192 kbps 44.1 kHz，约 6 分钟）；引导音频 0.90 MB 和 3.11 MB。下载速度 ~3 MB/s（单连接，CDN 命中）。

## 4. 目录规模和全量估算

专辑（`albums`）8 个，`unitCount` 合计 **864**：

| 专辑 | 频道 | unit 数 |
|---|---|---|
| D家听力全年高频 | 听力 | 341 |
| D家听力只有机经 | 听力 | 79 |
| Z家阅读12月高频 / 12月中频 | 阅读 | 81 / 60 |
| Z家阅读11月高频 / 11月中频 | 阅读 | 76 / 66 |
| 阅读增补（Z家未收录） | 阅读 | 119 |
| 阅读只有背景 | 阅读 | 42 |

另有：高频榜 2 个（行大多应和上面重复）、拼写单元 73 个（各带一个 `memory_link` 伴随单元）、写作 376 题、听力词表 1812 词。

不同专辑之间可能有重复（如 11 月和 12 月高频），去重后的数还不知道。试点已拿到的 2 个专辑 + 高频榜内嵌行 + 拼写伴随单元，去重后是 526 个 unit；**全量估计 850–1000 个 unit（= Part）**，其中听力约 420–500 个。

- **请求数**：每个 unit 3 个（exam、required-parts、sentence-translations）≈ 2,600–3,000；拼写 73×3 = 219；写作 2 + 376；目录、榜单、词表约 30。**合计约 3,300–3,600 个 GET**。按 2 并发、间隔 ≥300 ms、实测单请求 0.4–0.8 s，约 3 个/秒，**约 20–25 分钟**。
- **音频**：听力卷面每个约 8.5 MB（只有 1 个样本，Part 4 可能更长）× 420–500 ≈ **3.6–4.3 GB**；引导音频 4 MB；拼写/听写单词音频数量和大小未知（拼写 `view` 里每词有 `answerAudioUrl`、`sentenceAudioUrl`，估计 1–2 千个小文件、几十到上百 MB）。2 路并发约 5–6 MB/s 时大文件约 12–15 分钟，小文件受 300 ms 间隔限制约 5–10 分钟。
- **合计：磁盘约 4–5 GB，全量导出约 1 小时**（网络正常时）。阅读题目前没见到图片，图片量待全量时统计。

## 5. 不登录能拿到什么

**匿名 200（拿到完整数据）**：`albums`、`albums/{id}/units`、`units/{id}/exam`（阅读和听力都是全文+题目+解析）、`units/{id}/required-parts`、`listening/guidance-audios`、`runtime-mode`、`high-frequency/albums`、`units/writing/albums`、`spelling-recall/catalog`、`part-keyword-search/manifest`、`parts/{id}/sentence-translations`、`unit-status`（匿名返回平均正确率，`myAccuracy:null`）、`listening/vocabulary`（返回里 `viewer:"anonymous"`）、`listening/vocabulary-dictation/groups`。媒体文件完全公开。

**401**：`practice/v1/me/feature-entitlements`、`/api/listen/user/v1/user/info`。401 的信封**不是** `{code,msg,data}`，而是：
```json
{"code":401,"message":"请先登录！","result":null,"success":true,"timestamp":1796565111524}
```
（HTTP 状态也是 401，`code` 是数字。本地后端模拟“未登录”时要照这个格式。）

**试点没调、全量时匿名先试一次、遇 401 就跳过同类并列入报告**：`units/writing/albums/{id}/units`、`units/writing/{id}`、`spelling-recall/units/{id}`、`…/view`、`high-frequency/…/rows`。
**一定要登录的**（试点和全量都不调）：`results/{id}/review`（结构化答案）、`me/*`、做题记录、笔记、标签、生词本等用户数据——这些在本地版里由本地后端自己实现。
注意：`albums/{id}/units` 里有 `lockedForOrdinaryUsers`（D家听力全年高频里有 1 个 `true`），这类 unit 匿名调 `/exam` 是否能拿到，全量时会看到。

## 6. 限流和反爬迹象

- 22 个请求**没有一个 429、5xx 或业务错误码**；API 响应头只有 `server: nginx/1.30.7`、`content-type`、`vary`、`content-encoding: gzip`，**没有 `x-ratelimit-*`、`retry-after`、`set-cookie`、WAF/验证码页面**。
- 没有签名、时间戳校验或设备头要求：只带 `token`（空串）、`Content-Type`、Electron UA 就能拿全部匿名数据。
- 音频走 CDN，公开可读，无防盗链（没有 Referer 要求）。
- 静态看不到的：服务器可能按 IP 统计频率。全量时仍按 2 并发、≥300 ms 间隔；导出工具遇 429/5xx 会退避重试（429 额外等 5 秒），连续失败会记在汇总的 `failures` 里。

## 7. 给本地后端（L）的对接说明

- `data/responses/<key>.json` 是原始响应体，一字不改。`key = sha1("GET " + URL.pathname + "?" + 排序后的 query)`；pathname 带 `/api` 前缀，query 按参数名排序，空值丢弃，用 `URLSearchParams` 编码（逗号会编成 `%2C`）。**后端要先把收到的 query 解析成对象，再用同一个函数（`exporter/lib/core.mjs` 的 `responseKey`）算 key**，不要直接拿原始 query 字符串。`index.jsonl` 每行记 `key/path/query/status/bytes/headers`。
- 媒体放在 `data/media/<host>/<path>`，`data/media/index.jsonl` 记 `url → localPath`、大小和 sha256。改写响应里的 URL 时，用 `https://static.9fnnn.com/` 前缀替换成 `http://localhost:28080/media/static.9fnnn.com/` 即可（试点里所有媒体都在这个域名下）。
- 卷面 `code` 是字符串 `"200"`；前端两种都接受。

## 8. 导出工具用法（`exporter/`）

```
node export.mjs --pilot [--dry-run]     # 试点（API ≤30、媒体 ≤6）
node export.mjs [--dry-run]             # 全量；已存的 key 和已下完的媒体自动跳过
  --out <dir> --base <url> --max-requests N --max-media N --concurrency N(≤2) --gap-ms N(≥300)
XXGG_TOKEN_FILE=/path/to/token node export.mjs   # 有 token 时调需要登录的接口（token 不进日志）
```
`--dry-run` 不发请求，会利用已存的响应往下展开（现在对全量做一次 dry-run 列出 1290 个待发请求，因为 6 个专辑的 units 还没抓，无法再往下展开）。日志在 `exporter/logs/`：`*.log`（人读）、`*.requests.jsonl`（逐请求，含状态、耗时、响应头）、`*-summary.json`（计数、失败、跳过的需登录接口）。

---

# 第二轮：登录后答案试点 + 全量导出 + 逐套交空卷（2026-12-06 14:11–16:11 UTC）

用户决定用账号逐套交空卷取标准答案（主会话转达）。token 只经 `XXGG_TOKEN_FILE` 读取；已检查，`data/` 和 `exporter/logs/` 里都没有 token。听写试点返回里的 `promptToken`（服务器签发、绑定这个账号、24 小时有效）也已换成 `<removed>`。

## 9. 答案试点结论（通过）

- 先用 token 再调一次 `/exam`：`rightAnswer` 仍然全是 null。登录与否，卷面都不含答案。
- 交卷格式按前端 `examDataService.buildSubmitData` 核对过：`{unitId, channel, parts:[{id, groups:[{id, type, questions:[{id, qNumber, userAnswer:"", bookmarked:false}]}]}], annotationSnapshot:{version:1, annotations:[]}, clientSubmissionId:<uuid>}`。`clientSubmissionId` 是 `TextSelection.kn()` 加进去的，前端也会发；不带 `timer`，因为没开计时器时前端也不带。没有题目对象的 group 按 `contentHtml` 里的 `placeholder="题号"` 补题，和前端一致。
- `POST /practice/v1/attempts` 返回 `{resultId, attemptId, annotationSnapshot:{status:"recorded",…}}`。
- `GET /results/{id}/review` 的结构是 `{unit, result, attempt:{details[], parts[], accuracy, correctCount…}, details[], parts[], annotationSnapshot, …}`。**每道题都有 `rightAnswer`**，在 `parts[].groups[].questions[]` 和 `details[]` 里各一份，另有 `state`（"0" 表示没答）和 `score`。没有单独的 `acceptedAnswers` 字段：**填空题的多个可接受答案写在同一个字符串里，用 `|` 分隔**，例如 `"1 November|November 1|1st November|November 1st"`、`"10,000|10000"`。
- 试点 2 套（阅读 13 题、听力 10 题）全部拿到答案，然后才继续全量。

`data/answers/<unitId>.json` 的格式：
```jsonc
{ "unitId": "2016734588640526338", "source": "review", "resultId": "2129579376577155074",
  "questions": { "2016686360947687426": { "qNumber": "1", "partId": "…", "groupId": "…", "groupType": "matching",
                 "type": "matching", "rightAnswer": "viii", "state": "0", "score": 0 } },
  "questionCount": 13, "withRightAnswer": 13 }
```
本地判分注意：
1. 填空题按 `|` 拆成多个可接受答案。
2. 单选题有些答案带尾随空格（如 `"B "`），要先 trim。
3. 多选题（`multiple-choice`）每个题号各存一个字母，同一 group 内大概率不计顺序，要按集合比。
4. 匹配题、地图题是单个选项号（`viii`、`E`）。

## 10. 全量统计

| 项目 | 数量 |
|---|---|
| 目录里的阅读/听力 unit（专辑 + 高频榜内嵌行 + 拼写伴随单元，去重） | **739** |
| 其中能做题的（`/exam` 有题）| **618**（阅读 277、听力 341），每个 1 个 Part |
| 其中 memory-link-only（`/exam` 返回 `PRACTICE_MEMORY_LINK_ONLY`，不能做题、不能交卷）| 121 |
| 已交空卷、拿到答案的 unit | **618 / 618**，共 7104 题，全部有 `rightAnswer` |
| 缺答案的 unit | **无** |
| 交卷记录（`data/answers/_submissions.jsonl`）| 618 个 unit，每个正好交一次（pending 618 行、submitted 618 行，没有重复、uncertain 或 failed）|
| 逐句译文 `sentence-translations` | 618 个 Part 全部 `hasTranslations:true` |
| 写作题详情 | 376 题（小作文 124、大作文 252），图在 `assets[]`。**没有范文/参考答案字段，前端也没有范文接口**（写作解析页只显示自己的作答），所以没抓 |
| 拼写（机经词）单元 | 73 个，`spelling-recall/units/{id}` + `view?mode=study|exam`。**study 视图直接带答案**（`acceptedAnswers`、`answerWord`、`answerGlossZh`、`answerAudioUrl`、`sentenceAudioUrl`），不用走作答流程 |
| 听力词表 `listening/vocabulary` | 1811 词（翻页），登录后每词带 `acceptedAnswers` 和 `answerAudioUrl` |
| 科普视频 | 2 个专辑、2 个视频，都是 `videoUrl:null`、`availabilityStatus:"unavailable_no_resource"`，**没有可下载的视频**（0 字节）|
| 权益 `me/feature-entitlements` | 这个账号 `mixed_practice:false`、`high_frequency_more_rows:false` |
| 保存的响应 | 3218 个（`data/responses/`，352 MB）|
| 媒体 | **3791 个文件，3.52 GB**（明细见下）|
| `data/` 总大小 | 3.7 GB（导出前磁盘剩余 400 GB）|

媒体明细：

| 类别 | 个数 | 大小 | 平均 |
|---|---|---|---|
| 听力卷面音频 `part-exam-audio` | 341 | 3273 MB | 9.6 MB |
| 引导音频 | 2 | 4 MB | — |
| 题目图片 `group-question-image`（地图题、写作图表）| 176 | 70 MB | 399 KB |
| 拼写例句音频 `question-sentence-audio` | 730 | 73 MB | 100 KB |
| 拼写答案词音频 `question-answer-audio` | 730 | 27 MB | 37 KB |
| 听力词表单词音频 `listening-vocabulary-word-audio` | 1811 | 73 MB | 40 KB |
| 关键词搜索包 JSON | 1 | 2 MB | — |

全部来自 `static.9fnnn.com`；带 `x-oss-meta-sha256` 的都校验过，没有残留 `.part`。

**听写**：只做了 1 组试点（`regular:Q`，5 个词）。流程是 `POST vocabulary-dictation/rounds {groupKey, intent:"new", requestId, promptProtocol:1}`，返回 5 个 item，每个只有 `audioUrl`、位置和前后缀提示，**没有答案**。逐个 `POST …/answers` 时，**空答案被拒**（`DICTATION_ANSWER_REQUIRED`，之后几题是 `DICTATION_POSITION`），服务器没有写记录。这一轮在账号里还是 `in_progress`，0 条记录。答案只在提交一个非空答案后的 `records[].acceptedAnswers` 里出现。不过听写用的单词音频 URL 和听力词表的 `answerAudioUrl` 完全相同（例如 `listening-vocabulary-word-audio/2119338305469808642/…mp3`），词表又带 `acceptedAnswers`，**所以本地听写可以只用词表 + 已下载的音频来做，不用再走作答流程**。没有全量做听写。

## 11. 耗时和限速

- 导出：14:12:45 开始。目录、卷面、写作、拼写、译文共约 2600 个 GET，到 14:44:53 完成（单线程顺序发，平均约 0.7 s 一个）。
- 媒体：开始按 2 并发、300 ms 间隔，大量 30–150 KB 小音频卡在往返时延上，约 42 个/分钟。主会话要求后，15:35 按 PID 停掉进程，给 `static.9fnnn.com` 单独换成 6 并发、无间隔（连续 5 次 429/403/5xx 自动降回 2 并发 / 300 ms，全程没触发），断点续传重启：已下的 1742 个跳过，剩下 2049 个在 4.5 分钟内下完（约 490–550 个/分钟，是原来的 12 倍），15:40 结束。API 和交卷限速没改。
- 交卷取答案：15:40:05–16:09:51，616 套（另 2 套是试点），每套约 2.9 s（POST 间隔 ≥1 s + 拉 review）。
- 合计约 2 小时（媒体一开始就用 6 并发的话约 1 小时 15 分）。

## 12. 4xx/5xx 和异常汇总（所有日志合计：API GET 3480、POST 626、媒体 3791）

| 请求 | HTTP / 业务码 | 次数 | 说明 |
|---|---|---|---|
| `GET units/{id}/exam` | 200 / `PRACTICE_MEMORY_LINK_ONLY` | 242（121 个 unit × 2 次运行）| 只有机经回忆的单元，没有卷面，正常 |
| `GET high-frequency/albums/{a}/slots/{s}/rows` | 200 / 401 `HIGH_FREQUENCY_MORE_ROWS_ENTITLEMENT_REQUIRED` | 16 | 账号没有“高频更多行”权益；榜单前 20 行已内嵌在 `high-frequency/albums` 里，大概率也都在专辑里 |
| `GET me/feature-entitlements`、`/api/listen/user/v1/user/info` | 401 | 各 1 | 第一轮匿名探测 |
| `POST vocabulary-dictation/rounds/{id}/answers` | 200 / `DICTATION_ANSWER_REQUIRED`、`DICTATION_POSITION` | 1 + 4 | 听写试点，见上 |
| 任何 429 / 5xx / 媒体 4xx | — | **0** | 没有限流或反爬迹象 |

`session/renew` 共调了 2 次，都成功，新 token 写回原文件（权限 600）。触发原因是高频分页返回业务码 401，被当成 token 过期；实际是缺权益，不是 token 过期。续期有 60 秒冷却，所以只多调了 2 次，不影响结果。

## 13. 工具改动（`exporter/`）

- `lib/core.mjs`：新增 POST（不重试，和上一个 POST 间隔 ≥1 s）、401/403 时自动续期（续期失败就停）、连续 5 次 429/5xx 暂停 10 分钟（再来 5 次就停）、媒体单独的限速器（6 并发，出错时降回 2 并发）、视频只量大小不下载。
- `answers.mjs`：逐套交空卷取答案。每次 POST **之前**先在 `_submissions.jsonl` 记一行，有记录的 unit 永不再交；如果有 resultId 但没有 answers 文件，只重拉 review。`--all` 只取 `entryMode=exam` 的阅读/听力 unit。
- `dictation-pilot.mjs`：听写 1 组试点，产出 `data/dictation-pilot.json`；这个文件存在时脚本拒绝再跑。
- `run-full.sh`：先查磁盘（<15 GB 就停）→ 全量导出 → 导出完整才进入交卷取答案。
