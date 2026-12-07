<!-- localapp: 给 Vue 前端和本地验证脚本使用的接口约定。 -->
# AI 接口

基址是 `http://127.0.0.1:28080`，现有前端的 `/api` 前缀也可直接使用。Electron 主进程自动授权随应用加载的页面。主进程从题库设置读取当前题库源地址和访问码，通过题库服务的 `/v1/ai/*` 使用内置 AI。

## 状态和调用日志

| 方法和路径 | 成功响应的 `data` |
|---|---|
| `GET /ai/status` | `{provider:"builtin",status:"ready"\|"unavailable",capabilities:{chat:boolean,transcribe:boolean,vision:boolean}}` |
| `GET /ai/logs` | `{logs:[{at,operation,status,inputLength,elapsedMs,usage,droppedAnnotations}]}`，最近 200 条调用指标 |
| `DELETE /ai/logs` | `{deleted:true}` |

JSON 成功响应为 `{"code":"200","data":...,"msg":"OK"}`。错误响应为 `{code,msg,data?,retryAfter?,usage?}`，也用于流式 `error` 事件。

| `code` | HTTP | 含义 |
|---|---|---|
| `AI_NEEDS_ACCESS_CODE` | 401 | 请在题库设置填写访问码 |
| `ACCESS_CODE_INVALID` | 403 | 请更新题库访问码 |
| `AI_RATE_LIMITED` | 429 | 秒数位于 `retryAfter`、`data.retryAfter`，JSON 响应也带 `Retry-After` 头 |
| `AI_UNAVAILABLE` | 503 | 暂时无法连接题库 AI |
| `AI_CAPABILITY_UNAVAILABLE` | 503 | `data.capability` 为 `vision` 或 `transcribe`，可提示切换手输 |
| `AI_MEDIA_UNREADABLE` | 422 | 文件为空、无法解码、超出录音时长，或图片没有可识别文字 |
| `AI_BODY_TOO_LARGE` | 413 | 上传超过媒体大小限制 |

更新题库设置后重新请求状态即可。状态成功但个别能力为 `false` 时只关闭对应入口。无需访问码即可查看和清除本地历史与调用日志。旧版 SQLite 自定义配置在启动时清理，聊天记录保留。读取旧配置列表的兼容接口只返回固定的内置 AI 展示信息。

## 流式接口

| 方法和路径 | JSON 请求 |
|---|---|
| `POST /ai/chat` | `{messages:[{role,content}],system?,scope?,conversationId?,temperature?,max_tokens?}` |
| `POST /ai/explain` | `{resultId,questionId,conversationId?,temperature?,max_tokens?}` |
| `POST /ai/result-summary` | `{resultId,conversationId?,temperature?,max_tokens?}` |
| `POST /ai/vocab/assist` | `{word,type,words?,conversationId?,temperature?,max_tokens?}`，其中 `type` 为 `mnemonic`、`synonym`、`collocation` 或 `story`。故事可附一组复习词 |

使用 `fetch` 发送 POST，读取 `response.body`，跨数据块缓冲至空行后解析每个事件。事件的 `data:` 是 JSON。取消时对 `fetch` 使用的 `AbortController` 调用 `abort()`。

| 事件 | 数据 |
|---|---|
| `meta` | `{conversationId,scope,model,context?}` |
| `delta` | `{text}`，按顺序追加到界面 |
| `done` | `{conversationId,finishReason,usage,fallback?}`，收到此事件后即可读取 SQLite 中已保存的本轮 |
| `error` | `{code,msg,data?,usage?}`。已开始流式响应时 HTTP 仍为 200，以事件判断结果 |

`messages` 填本轮新增内容。允许 `user` 和 `assistant`，最后一条必须为 `user`。首条也可为 `system`，单独传入的 `system` 优先。续聊仅发送新的消息，例如用讲题给出的 `conversationId` 加一条追问调用 `/ai/chat`。后端追加 SQLite 中先前的消息，默认沿用该对话的系统提示。同一对话并发生成时返回 HTTP 409 `AI_CONVERSATION_BUSY`。未完成或已取消的轮次会丢弃。旧请求中携带的 `configId` 会被忽略。

`GET /ai/conversations?scope=question:<id>` 返回 `{conversations:[{id,scope,configId,createdAt,updatedAt}]}`，省略 scope 时返回最近 200 条。对话范围默认 `general`，讲题、整卷报告和词汇分别生成 `question:<id>`、`result:<id>`、`vocab:<word>`。用 `GET /ai/conversations/{id}` 取完整历史，响应包含 `system` 和 `messages:[{role,content}]`。

讲题的 `meta.context` 提供题干、共享题组材料、选项、双答案、原解析和 `sentences:[{sentenceIndex,text,isAnswerLocation,startSeconds?,endSeconds?}]`。听力秒数优先使用题包句子时间轴，缺少句子时间时用逐词时间。模型使用 Markdown，并可输出 `[句 N](#sentence-N)`。前端用 `sentences` 查句号和时间来定位播放。未找到定位时会传短原文作为参考。整卷总结的 `context` 包含 `byQuestionType,wrong,ungraded`，支持单次阅读/听力作答、组卷作答 ID，或代表最近一次组卷作答的组卷 ID。

<!-- localapp: 总结正文兼容及写作容错契约。 -->
整卷总结默认使用 4000 token。其他功能每次生成同样最多 4000 token。上游返回 `length` 时补生成一次，从已有正文接续。上游只有标题或响应格式无法识别时重取完整纯文本正文，`done.fallback` 为 `"text"`。仍无可用输出时，以本地交卷统计补齐，`fallback` 为 `"evidence"`。累计用量覆盖成功读取的多段回复。

主进程到题库服务的等待上限为 120 秒。聊天仅在连接中断且尚未输出增量时自动重试一次。访码和配额错误直接返回。服务支持时使用提供方 token 计数，否则为估算。
`usage` 形如 `{promptTokens,completionTokens,totalTokens,estimated,costEstimate}`。`costEstimate` 为 null。

## 下载中心错误字段

`window.trainer.bank.catalog()` 和立即失败的 `window.trainer.bank.download(pack)` 返回 `{ok:false,error:string,code:string,status:number|null,retryAfterSeconds?:number}`。异步下载在 `window.trainer.bank.jobs()` 和 `window.trainer.bank.onProgress(callback)` 的 job 对象上使用相同的顶层字段 `error`、`code`、`status` 和可选 `retryAfterSeconds`。正常任务的三个错误字段为 `null`。目录失败仍返回当前 jobs，网络失败时 `offline:true`。`error` 是兼容的中文显示文案，界面按 `code` 判断操作。

| `code` | `status` | 含义 |
| --- | --- | --- |
| `ACCESS_CODE_REQUIRED`、`ACCESS_CODE_INVALID` | 401、403 | 需要访问码或服务明确返回码错误 |
| `RATE_LIMITED` | 429 | 限流。服务给出整数秒 `Retry-After` 时附 `retryAfterSeconds` |
| `FORBIDDEN`、`NOT_FOUND`、`HTTP_ERROR` | 403、404、原 HTTP 状态 | 访问被拒绝、资源不存在、其他 HTTP 错误 |
| `INVALID_CATALOG` | 响应状态 | 目录响应格式错误 |
| `NETWORK` | `null` | 无 HTTP 错误状态的连接失败、超时或传输中断 |
| `SOURCE_NOT_CONFIGURED`、`INVALID_SOURCE_URL`、`INVALID_PACK` | `null` | 源地址未填、源地址无效、题包标识无效 |
| `CHECKSUM_MISMATCH`、`INSTALL_FAILED`、`DOWNLOAD_FAILED`、`CATALOG_FAILED` | `null` | 校验、安装或本地操作失败 |

## 写作和口语评分

### 口语题库读取

默认 Electron 前端可调用 `await window.trainer.speaking.topics()`。返回扁平的 `(Topic & { packId: string })[]`，题卡和讨论题结构见 [题包规范 §3.4](../../../../pack/SCHEMA.md#34-口语话题-contentspeakingtopicsjson)。导入、启停、卸载后可重新调用获取当前内容。空题库返回 `[]`。文字版的 `audio` 字段省略，有音频的地址已转换为本地可播放 URL。

旧的 `GET /api/local/speaking/sets` 继续返回 `{ sets: SSet[] }`，供已有整套模考和 AI 陪练流程使用。

### 评分请求

- `POST /ai/grade/writing` 接受 `{task:"task1"|"task2",question,answerText,chartDescription?,temperature?,max_tokens?}`。
- `POST /ai/grade/speaking` 接受 `{question,transcript,temperature?,max_tokens?}`。

两者均返回 JSON `data`。

```ts
type Grade = {
  scores: Record<string, number | null>
  overallBand: number
  annotations: { start: number; end: number; type: string; comment: string; suggestion: string }[]
  droppedAnnotations?: number
  scoreIssues?: Record<string, "adjusted" | "missing" | "invalid">
  rewrite: string
  improvementChecklist: string[]
  criterionFeedback?: Record<string, { band: number; comment: string; nextBandAction: string; evidence: string }>
  confidence?: { level: 0.8; lower: number | null; upper: number | null; calibrationSize: number; method: "split-conformal" | "unavailable" }
  anchorsCompared?: { band: number; comparison: string }[]
  limitations: string[]
  disclaimer: "AI 评分仅供参考"
  usage: Usage
}
```

每项是 0–9 分，步进 0.5。写作包括 `taskAchievement`（Task 1）或 `taskResponse`（Task 2），以及 `coherenceAndCohesion`、`lexicalResource` 和 `grammaticalRangeAndAccuracy`。口语包括 `fluencyAndCoherence`、`lexicalResource`、`grammaticalRangeAndAccuracy` 和 `pronunciation`。只有转写时发音为 null，口语总分按其余三项暂估。前端应显示 `disclaimer` 和 `limitations`。

主进程先请求题库服务 `POST /v1/ai/grade/writing`。校准响应包含四项中文讲评、依照同条件开发残差估计的区间及分数段对比。区间不可用时上下界均为 null。图表题应将题包 `reference.chartSummary` 作为 `chartDescription` 传入，缺少数据时响应列明限制。已有提分清单包含四项讲评和各自的下一步。校准服务采用固定推理参数。

旧服务返回 `not_found` 时沿用既有写作评分，其结果可能有 null 分项，总分按可用分项暂估。批注范围为原始作答的 UTF-16 下标，准确的原始下标优先，否则按引文第一次出现定位。无法定位或结构有误的条目从批注中剔除，写作结果与调用日志均记录 `droppedAnnotations`。口语接受带围栏的 JSON，要求有转写可评的三项有效分数，发音字段固定为 null。评分输出不可用时返回 HTTP 502 `AI_INVALID_GRADE`。

## 音频和图片

`POST /ai/transcribe` 接受 multipart `file` 和可选 `language`。题库服务使用本机英语转写，语言默认为 `en`，最大 15 MiB、180 秒。主进程返回 `{text,usage}`，转写的 `usage` 为 null。

`POST /ai/vision-ocr` 接受 multipart `file`，上限 8 MiB，支持 PNG、JPEG、WebP、GIF。返回 `{text,requiresConfirmation:true,usage}`。供用户检查与编辑，确认后可将其作为 `answerText` 交给写作评分。

两个接口都支持以实际媒体 MIME 发送原始字节（元数据放查询参数），也支持 `{audioBase64|imageBase64,mimeType,filename?,language?}`。Base64 字段填写纯编码字符串。文件由主进程作为原始字节转发到题库服务。

## 第一阶段兼容字段

`PUT /api/practice/v1/question-notes` 和 `PUT /api/practice/v1/results/{id}/question-notes` 接受 `{questionId,content,baseRevision}`。全新笔记用 `0`，修改和删除用最后一次读取或保存取得的 revision。冲突返回 HTTP 409 和 `{code:"QUESTION_NOTE_REVISION_CONFLICT",data:{latest:{questionId,content,revision,state,updatedAt,hasNote}},msg}`。指定 `questionIds` 的 GET 同时会返回已删除笔记的版本，便于重新创建。

交卷提交 `timer.startedAt` 原始起点与顶层 `pauseCount,pausedSeconds`。也可放在 `timer` 内，若起点未调整可明确传 `timer.startedAtAdjusted:false`。现有 Vue 版的嵌套字段默认配合已后移的起点使用。传 `timer.startedAtAdjusted:true` 可显式声明起点已调整。未提交暂停时长时沿用旧算法。`pauseCount` 保存在原始提交中，用时以 `pausedSeconds` 扣减。

## 自动化测试

在可运行的 Electron 41 应用副本上使用 `electron --no-sandbox --ozone-platform=headless <app>/dist-electron/main/ai/test/integration.mjs <阅读.ieltspack> <听力.ieltspack>`。Linux 副本需要适配 Electron ABI 的 SQLite 原生模块。题包应分别含单元 `2016734588640526338` 和 `2016474115835789313`。默认使用本机模拟题库网关，设置 `AI_TEST_BANK_CODE_FILE` 为访问码文件路径启用真实公网验收，`AI_TEST_BANK_URL` 可指定其他题库源。单独运行时可用 `XXGG_LOCAL_PORT` 避免与桌面应用冲突。
