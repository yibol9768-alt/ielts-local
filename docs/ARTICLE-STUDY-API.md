# 精读与解析的本地学习接口

以下路径可直接传给前端的 `api.get/post/put/del`。请求走现有本地 HTTP 服务，成功信封为 `{ code: "200", msg: "OK", data }`，客户端返回解包后的 `data`。下表给出 `data` 的形状。参数错误返回业务码 `400`，找不到卡片或标注返回 `40404`，复习版本冲突返回 `409`。

## 文章来源

写请求用 `source: { packId?, unitId, partId? }`，查询用同名的平铺 query 参数。句子另在 `source` 下传入整数 `sentenceIndex`，直接使用题包的 `sentence_index`。合卷解析用原单元 `originalUnitId` 与当前 `part.id`。

省略 `packId` 时，后端从启用的题包索引查找该单元，回放数据用 `@replay`。已知单元只有一个 Part 时可省略 `partId`。一个单元有多篇时需传入当前 `partId`。保存、查询和取消标记时，可直接复用后端返回的规范化来源。题包之间即使有相同的卷面 ID，卡片和标注也各自归属原题包。

## 路由

| 方法与路径 | 参数 | 返回 |
|---|---|---|
| `GET /local/vocab/article` | Query `packId?, unitId, partId?` | `{ source, words: ArticleWord[], sentences: SentenceCard[], annotations: Annotation[], stats: { wordCount, sentenceCount } }`。句子按句序排列。统计为本篇标记的单词卡数和难句数。 |
| `PUT /local/vocab/article-words` | Body `{ source, text, wordId?, translation?, book? }`。词库存有该词时传入词条 ID。省略后使用 `w:<规范化词形>`。 | `{ word: ArticleWord, review: ReviewState }`。更新文章标记并保存到原有的生词本。已有词卡保留复习进度。 |
| `DELETE /local/vocab/article-words/{id}` | 路径参数为 `wordId`，query 同文章查询。 | `{ removed: boolean }`，取消该篇的标记。全局单词卡可通过现有 `DELETE /local/vocab/cards/{id}` 删除。 |
| `POST /local/vocab/sentences` | Body `{ source: { packId?, unitId, partId?, sentenceIndex }, text?, translation?, words?, note?, audio? }`。 | `{ card: SentenceCard, created: boolean }`。相同文章中的同一句重复提交返回已有卡和 `created: false`。 |
| `GET /local/vocab/sentences` | Query `limit?`（默认 100，上限 500）、`offset?`（默认 0）。 | `{ cards: SentenceCard[], total, limit, offset }`，最近加入的卡在前。 |
| `DELETE /local/vocab/sentences/{id}` | 路径参数为句子卡 `id`。 | `{ removed: boolean }`。 |
| `GET /local/vocab/review-queue` | Query `type?: "word" \| "sentence"`、`limit?`（默认 100，上限 500）、`asOf?`（ISO 日期时间，默认当前时间）。 | `{ items: ReviewItem[], total, asOf }`，按到期时间升序，包含刚加入的卡，跳过已斩单词。 `total` 为筛选后、截取前的到期数量。 |
| `POST /local/vocab/review` | Body `{ type: "word" \| "sentence", id, rating, expectedReps? }`。评分 `1` 不认识，`2` 模糊，`3` 认识。 | `{ item: ReviewItem }`，包含 FSRS 回写后的状态。从队列提交时可将 `review.reps` 作为 `expectedReps`。过期提交返回 `409` 和 `data: { review }`。 |
| `POST /local/vocab/annotations` | Body `{ source, type, color?, note?, sentenceIndex?, range }`。 | `{ annotation: Annotation }`。 |
| `PUT /local/vocab/annotations/{id}` | Body 可传需要更新的 `type`、`color`、`note`、`sentenceIndex`、`range`。传 `range` 时提交完整范围。 | `{ annotation: Annotation }`。 |
| `DELETE /local/vocab/annotations/{id}` | 路径参数为标注 `id`。 | `{ removed: boolean }`。 |

`ArticleWord` 为 `{ wordId, text, translation: string | null, source }`。文章统计以文章标记为准。句子卡的 `words` 是保存时的题目数据，删除全局单词卡会一并清除该词的文章标记，句子及其挖空题仍可复习。

## 句子卡与题目数据

`SentenceCard` 为 `{ id, source, text, translation, words, note, createdAt, prompts, review }`。后端优先使用请求提供的原句和翻译，其余从题包补齐。题包缺少原句时须提供 `text`。无译文时 `translation` 和 `prompts.translation` 都是 `null`。非结构化文章可传入该篇内稳定且非负的句序与原句。

- 创建时 `words` 可传字符串，或传 `{ text, translation?, wordId?, start?, end? }`。后端查找句中所有匹配词面，传偏移时只保留指定位置。已标为本篇生词且出现在本句的词也会自动纳入。每个保存后的词项为 `{ text, translation, wordId, start, end }`。
- `prompts.cloze` 是 `{ start, end, prompt, answer }[]`，每项对应一次独立挖空。完全没有生词时由后端选取一个句中词。
- `prompts.dictation` 为 `{ answer, audio }`。听力题包有句子时间时 `audio` 为 `{ type: "clip", url, startSeconds, endSeconds }`。 `url` 使用 `media:` 引用，可交给现有 `mediaUrl()`。没有录音片段时为 `{ type: "tts", text, lang: "en-GB" }`。创建时也可传 `audio: { url, startSeconds, endSeconds }` 指定本地片段，或传 `null` 使用 TTS。
- `prompts.translation` 提供 `enToZh`、`zhToEn`，每项都是 `{ prompt, answer }`。

队列中的句子项为 `{ type: "sentence", id, sentence, review }`，其中 `sentence` 是去掉 `review` 字段的 `SentenceCard`。单词项为 `{ type: "word", id, word, review }`，其中 `word` 为 `{ text, translation }` 或 `null`。已有词书卡的 `word` 可能为空，可按 `id` 继续读取词书词条。调用复习接口时传入队列项的 `type` 和 `id`。

`ReviewState` 沿用现有 FSRS 卡片字段 `id`、`book`、`s`、`d`、`reps`、`lapses`、`state`、`due`、`last`，以及适用的 `addedAt`、`learnedAt`、`wrong`、`unsure`、`mastered`。句子首次复习后另有 `lastRating`。 `state` 为 `0` 新卡、`1` 学习中、`2` 复习、`3` 重学。日期为 ISO 字符串， `last` 初始为 `null`。

## 标注

`Annotation` 为 `{ id, source, type, color, note, sentenceIndex, range, createdAt, updatedAt }`。同一范围可有多条不同样式的标注。

- `type` 接受 `highlight`、`underline`、`wavy`、`note`。高亮的 `color` 接受 `yellow`、`green`、`blue`、`pink`，默认 `yellow`。其他类型返回 `color: null`。 `note` 类型需有批注文字，其他类型也可携带文字。
- `range` 为 `{ start, end, text?, area?, rootScope? }`。偏移为 UTF-16 代码单元，左闭右开。给出 `sentenceIndex` 时相对句首，否则相对文章或 `rootScope` 标记的文本区域。 `area` 接受 `text`（默认）或 `question`。 `text` 可用于保存选中文本。挖空及生词的偏移同样是 UTF-16，均相对卡片原句。
- 精读和解析共用文章标注。历史考试高亮、批注与交卷快照继续走原有接口。
