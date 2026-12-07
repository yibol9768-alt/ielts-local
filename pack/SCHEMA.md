# 题包格式 `.ieltspack` · schemaVersion 1

状态：v1，2026-12-06。生成/检查工具：`localapp/pack/cli.mjs`；实现：`localapp/app/dist-electron/main/pack/{zip,format,store}.js`。

## 1. 容器

- 单个 zip 文件，扩展名 `.ieltspack`。条目名 UTF-8；JSON 条目用 deflate 压缩，媒体（mp3/图片等）不压缩（store）。体积超过 4 GB 时自动使用 ZIP64。
- 包内只允许以下几类路径（不允许 `..`、绝对路径、清单外的文件）：

```
manifest.json            包清单（唯一必须先读的文件）
content/…                规范化内容 JSON（第 3 节）
answers/<unitId>.json    阅读/听力标准答案（第 4 节）
media/<host>/<path>      音频、图片等原文件
```

- 安装（本地后端 `POST /local/packs/import`）：读 `manifest.json` → 检查格式与版本 → 逐个解出 `files` 里的文件并核对 `size` 和 `sha256` → 全部通过才换入 `userData/packs/<packId>/`；任何一项不符就整体放弃、不留残余，并返回具体是哪个文件出错。

## 2. manifest.json

```jsonc
{
  "format": "ieltspack",            // 固定
  "schemaVersion": 1,               // 本文档版本；读取方遇到不认识的版本应拒绝
  "packId": "jfxz-all",             // [A-Za-z0-9._-]{1,100}；同 packId 再次导入 = 覆盖升级
  "name": "本地题库（全量）",
  "version": "1",                   // 包自身版本，字符串
  "author": "",
  "createdAt": "2026-12-06T14:54:33.743Z",
  "source": { "kind": "jfxz-export", "exportedAt": "…", "sourceBase": "https://api.example.invalid/api", "albums": null },  // albums=null 表示整包；按专辑拆时为专辑 id 列表
  "counts": { "albums": 8, "units": 620, "questions": 7127, "translations": 618, "writingAlbums": 2, "writingUnits": 376,
              "spellingUnits": 73, "vocabularyWords": 1812, "answers": 4, "mediaFiles": 284, "mediaMissing": 3628, "mediaRefs": 3912 },
  "mediaBytes": 1350331573,         // 包内媒体总字节
  "fileCount": 1990,
  "files": {                        // 除 manifest.json 外的每个文件
    "content/catalog/albums.json": { "size": 5012, "sha256": "…64 位十六进制…" },
    "media/media.example.invalid/practice/part/…/x.mp3": { "size": 8540210, "sha256": "90b75f…" }
  }
}
```

`counts.mediaMissing`：内容里引用了、但打包时导出目录里还没有的媒体数（这些引用保留在内容里，应用里表现为缺图/缺音频）。

## 3. content/（规范化内容）

### 3.0 通用约定

- 不含原版接口的信封（`{code,msg,data}`），不含导出工具的请求 key 哈希；文件名就是对象的 id。
- **媒体引用**：所有指向媒体的地址写成 `media:<host>/<path>`，对应包内 `media/<host>/<path>`（例：`media:media.example.invalid/practice/part/1101/part-exam-audio/example.mp3`）。出现在字段值或 HTML 字符串里都用这个形式；读取方把 `media:` 换成自己的媒体地址前缀即可。URL 上原有的 query 已去掉。
- **不含用户状态**：专辑/单元行上的个人进度（`completedUnitCount`、`progressPercent`、`lastStudiedAt`、`myAccuracy`、`resultId`、`lastAttemptAt`、`progressStatus`）、题目上的作答字段（`rightAnswer`、`userAnswer`、`state`、`bookmarked`）、写作卡片的草稿/提交状态都已去掉；应用自己从本地作答记录补上。
- 字段名沿用原版数据（camelCase），id 一律是字符串。下面只列结构和关键字段；未列出的字段原样保留、含义同原版。

### 3.1 目录

单专辑题包的专辑标题使用清单的 `name`，移除末尾的分卷号。例如清单名「听力 · 全年高频 1/9」对应专辑「听力 · 全年高频」。多专辑包分别保留各专辑的展示标题。目录分组名为「题库」，阅读增补单元的目录及热榜标签为「增补」。打包与发布时写入这些展示字段。应用读取旧包时使用同样的规则，已安装包继续使用原有文件和校验信息。

| 文件 | 内容 |
|---|---|
| `content/catalog/albums.json` | `{ albums: Album[] }`，阅读/听力“题目集合”。Album 关键字段：`id`、`title`、`channel`（`reading`/`listening`）、`unitCount`、`groupCode`（`catalog_collection` 为普通专辑）、`hidden`、`sectionTabMode`、`catalogFilterOptions`、`mixedPracticeVisible`、`displayOrder` |
| `content/catalog/album-units/<albumId>.json` | `{ albumId, view, units: UnitRow[] }`。`view`：专辑页的展示设置（`sectionTabMode`、`sectionTabs[{key,label,count}]`、`catalogFilterOptions`…）。UnitRow：`id`、`title`、`titleZh`、`channel`、`partId`、`partNo`（`"Part 1"`）、`partCode`、`parts[{partId,partNo,questionTypes[{type,subtype}]}]`、`averageAccuracy`（全站平均，百分数）、`sevenDayReportTotal`、`entryMode`（`exam`/`memory_link`）、`mixedSlot`（`P1`…）、`mixedSelectable`、`lockedForOrdinaryUsers`、`sectionTabKeys` |
| `content/catalog/high-frequency.json` | `{ boards: Board[] }`，“7 天热榜”。Board：`albumId`、`title`、`channel`、`slots[{key,label,list: UnitRow[], hasMore, totalCount}]` |
| `content/catalog/title-directory.json` | `{ items[{unitId,title,titleZh,channel,parts}], directoryHash, schemaVersion }`，搜索用的标题目录 |
| `content/catalog/required-parts.json` | `{ units: { <unitId>: Part引用[] } }`，只收没有卷面的单元（如“只有机经”）；有卷面的单元见 `units/<id>.json` 的 `requiredParts` |

### 3.2 卷面 `content/units/<unitId>.json`

一个 unit = 一篇阅读或一段听力（原版里组卷才把多篇拼成整套）。

```jsonc
{
  "id": "1001", "title": "Joining a Community Garden", "channel": "listening",
  "icon": "T-2-(1-7)", "color": "{…}", "isCharge": 0, "sortNo": 10, "subtitle": null, "description": null,
  "requiredParts": [],                       // 原版“资源包模式”用的 Part 引用，一般为空
  "parts": [{
    "id": "1101", "partNum": "Part 1", "label": "Part 1", "title": "", "description": "Questions 1-10",
    "audioUrl": "media:media.example.invalid/…mp3",   // 听力音频；阅读为 null
    "exAudioUrl": "media:…", "assets": [{ "assetType": "audio", "url": "media:…", "relKey": "…", "mimeType": "audio/mpeg" }],
    "article": "<p>…</p>",                  // 原文/听力原文 HTML
    "articleJson": "{…}",                   // 字符串化 JSON，见下
    "total": 10, "entryMode": "exam", "partEndCheckAudioEnabled": false,
    "groups": [{
      "id": "…", "type": "fill-in-the-blank", // fill-in-the-blank | single-choice | multiple-choice | matching | map | contain
      "questionSubtype": null,               // 如 reading_heading（段落标题题）
      "qRange": "Questions 1-10", "title1": "", "description": "Complete the notes below.<br>…",
      "contentHtml": "<table>…<input placeholder=\"1\">…</table>", // 填空/表格题：placeholder=题号
      "image": null, "imageUrl": null,       // 地图题的图（media: 引用）
      "options": [{ "id": "…", "optionNum": "A", "option": "…" }],
      "questions": [{
        "id": "1201", "qNumber": "1", "type": "fill-in-the-blank", "question": null,
        "options": [], "headingParagraphIndex": null,
        "sentenceIndex": "18",               // 答案所在句（articleJson 的 sentence_index），可为区间 "5-7"
        "analyses": [{ "labelsOne": "解析", "labelsTwo": null, "level": 1, "content": "…", "displayOrder": 0 }],
        "analysisText": ""
      }]
    }]
  }]
}
```

`articleJson`（字符串，解析后）：
- 阅读：`{ language_code, title, segments: [{ sentences: [{ sentence_index, text }] }] }`
- 听力：`{ language_code, segments: [{ text, start_time, end_time, speaker, words: [{ text, start_time, end_time, sentence_index }], sentences }] }`，时间单位为秒，`words` 即逐词时间轴。

### 3.3 其他内容

| 文件 | 内容 |
|---|---|
| `content/translations/<partId>.json` | 逐句中文：`{ partId, locale:"zh-CN", hasTranslations, sourceArticleHash, translations[{ sentenceIndex, sentenceKey:"sentence:0", blockKey, paragraphIndex, zhText, reviewState }] }` |
| `content/listening/guidance-audios.json` | 听力引导音频：`{ schemaVersion, clips[{ slotType:"unit_intro"|"unit_outro", audioUrl(media:), sizeBytes, sha256, enabled, displayOrder }] }` |
| `content/writing/albums.json` | `{ albums[{ id, title, unitCount, displayOrder, description }] }`（小作文 / 大作文） |
| `content/writing/album-units/<albumId>.json` | `{ albumId, view{ taskTypeTabs… }, units[{ id, title, titleZh, cardBodyText, cardVariant, writingTaskType, writingTopicType(Label), materialThumbnail, parts… }] }` |
| `content/writing/units/<unitId>.json` | `{ unit{ id, albumId, title, titleZh }, parts[{ id, partNum, description, articleJson, assets[{url(media:),mimeType}], writingTaskType, groups[{ questions[{ id, qNumber, prompt }] }] }] }` |
| `content/spelling/catalog.json` | 机经词拼写目录：`{ unitTotal, groups[{ label, partNo, items[{ unitId, title, companion{unitId,entryMode} }] }] }` |
| `content/spelling/units/<unitId>.json` | `{ unitId, unit{ partId, partNo, unitTitle, unitTitleZh, total, items[{ questionId, number, promptPrefix, promptSuffix, sentenceAudioUrl }] }, studyView{ items[…, acceptedAnswers[], answerWord, answerGlossZh, translationZh, answerAudioUrl] }, examView{ … } }`。拼写的可接受写法放在 `studyView.items[].acceptedAnswers`（学习模式本来就展示，属于内容） |
| `content/vocabulary/words.json` | 听力填空词表：`{ snapshotVersion, generatedAt, counts, words[{ keyDigest, key, word, acceptedAnswers[], glossZh, category("regular"/"identifier_string"/"name_spelling"/"numeric_value"), letter, parts[], examinedPartCount, answerAudioUrl(media:) }] }` |
| `content/vocabulary/dictation-groups.json` | 听写分组：`{ activeVersionId, available, groups[{ groupKey:"regular:A"|<category>, itemCount, section }] }` |
| `content/search/keyword-manifest.json` | 关键词搜索索引清单（`packageUrl` 为 media: 引用，索引本体在 media 里） |

### 3.4 口语话题 `content/speaking/topics.json`

公开原创口语包的目录类别为“口语”，清单使用 `contentType: "speaking"`、`access: "public"` 和 `source.kind: "speaking"`。容器的 `schemaVersion` 沿用 1。纯口语包的 `counts.units` 和 `counts.speakingTopics` 都是话题数，`counts.questions` 包含 Part 1 题目、Part 2 题卡和 Part 3 讨论题。

```ts
type Sample = {
  band: string             // 例如 "7.0"，示范目标分段
  text: string             // 英文示范
  audio?: string           // media:…，文字版省略
  vocab: { en: string; zh: string; note?: string }[]
  tipsZh: string
}
type Question = {
  id: string
  text: string
  textZh: string
  audio?: string           // 考官朗读，文字版省略
  sample: Sample
}
type Topic = {
  id: string
  title: string           // 英文 sentence case，专有名词维持原拼法
  titleZh: string
  tags: string[]
} & (
  | { part: 1; questions: Question[] }
  | {
      part: 2
      cueCard: {
        prompt: string
        promptZh?: string
        bullets: string[]    // 首项为 "You should say:"，其后为独立要点
        bulletsZh?: string[] // 逐条对应实际要点，引导语不占翻译序号
        followUp?: string
        audio?: string        // 含英文提示与要点，文字版省略
        sample: Sample
      }
      part3: Question[]
    }
)
type SpeakingContent = { topics: Topic[] }
```

Part 1 的 `questions` 和每张 Part 2 题卡的 `part3` 各有 4–6 题。每条示范附 4–8 个表达。有音频的包将 MP3 存放在 `media/speaking.ielts-trainer.local/<packId>/`，URL 使用 §3.0 的媒体引用格式。

新版原创口语包的每个话题用 1–2 个不同的中文标签。固定集合为「人物、地点、物品、经历、事件、媒体、爱好、科技、环境、教育、工作、文化、社会、旅行、饮食、交通」。例如 `tags: ["物品"]`。旧包中的已知别名在读取时归一，如 `objects` 与 `object` 都归到「物品」，`education` 与 `study` 都归到「教育」。

题卡的 `bullets` 示例为 `["You should say:", "Where the place is", "How you found it", "What you do there", "And explain why you go there"]`，对应 `bulletsZh` 有四项。读取方同时支持旧包直接用实际要点作为首项的结构。考官音频只播一次引导语。

Electron 的 `window.trainer.speaking.topics()` 返回所有当前启用题包的话题数组。每条带 `packId`，音频地址已解析为本地 HTTP URL。不同包中的同名 ID 以 `(packId, id)` 区分。旧的 `content/speaking/set*.json` 文件继续由 `GET /api/local/speaking/sets` 按套题格式读取。

### 3.5 写作参考

写作卷面 `content/writing/units/<unitId>.json` 的 `parts[i]` 可带 `reference`。已有的写作单元接口 `GET /api/practice/v1/units/writing/{id}` 原样返回该对象。旧包缺少 `reference` 时仍可做题。

```jsonc
{
  "chartSummary": "图表、地图或流程的文字转写",  // 仅 Academic Task 1
  "outlineZh": ["中文写作提纲"],
  "modelEssays": [{"band": "7.5", "text": "…", "wordCount": 185}],
  "analysisZh": "中文讲解",
  "expressions": [{"en": "…", "zh": "…"}]
}
```

Academic Task 1 的可选 `chartSummary` 记录图表、地图或流程的文字信息。Task 2 省略该字段。`modelEssays` 支持多篇范文，其中 `band` 是提示用字符串、`text` 是正文、`wordCount` 是正文的英文词数。

### 3.6 词书插画

配图词书在 `entries[].imageRef` 保存 `{senseIndex, sourceId, assetId, url}`。`senseIndex` 从零开始，`sourceId` 对应包内 `content/vocab/sources.json`，`url` 沿用 `media:` 引用。详见 [词书内容扩展](../../vocab/SCHEMA-vocab.md)。

## 4. answers/<unitId>.json

```jsonc
{
  "unitId": "1001",
  "source": "review",                       // 答案来源：review = 线上解析页
  "questions": {
    "1206": {                // questionId
      "qNumber": "6", "partId": "…", "groupId": "…", "type": "fill-in-the-blank",
      "rightAnswer": "17 May|May 17|17th May|May 17th", // 原始写法，| 分隔
      "acceptedAnswers": ["17 May", "May 17", "17th May", "May 17th"]
    }
  }
}
```

判分规则（本地后端的实现，供新前端参考）：任一 `acceptedAnswers` 匹配即对；不分大小写、合并空格、去首尾标点、全角转半角；`T/F/NG/Y/N` 等同全称；单复数、冠词不放宽；同组多选题（如 Choose TWO）不分顺序、同一选项只算一次。没有答案文件的 unit 视为“未判分”。

## 5. 多个题包

应用可以同时安装多个包，按安装顺序合并：专辑、单元、卷面、答案按 id 去重（先装的优先）；同一专辑在多个包里出现时，其单元行合并；高频榜、标题目录、拼写目录、词表元信息、听写分组、搜索清单等“全局”内容取第一个提供它的包。媒体按包顺序查找。

## 6. 工具

```
node localapp/pack/cli.mjs build <导出数据目录> --out x.ieltspack [--album <专辑id> …] [--id packId] [--name 名称] [--version 1]
node localapp/pack/cli.mjs inspect x.ieltspack     # 打印清单摘要（不读媒体）
node localapp/pack/cli.mjs verify  x.ieltspack     # 逐个文件核对 sha256/大小/CRC，退出码 0=通过
```

按专辑拆包时（`--album`），只包含这些专辑（阅读/听力或写作专辑 id 都可以）的目录、卷面、译文、答案、写作题和它们引用的媒体；拼写、词表、听写、搜索、引导音频这些全局内容只在整包里。

## 7. 版本演进

- 增加字段：不升 schemaVersion，读取方忽略不认识的字段。
- 改变已有字段含义、改目录结构、改媒体引用方式：schemaVersion +1，旧应用拒绝导入并提示升级。
