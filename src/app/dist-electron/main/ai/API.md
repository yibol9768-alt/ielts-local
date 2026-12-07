<!-- localapp: 给 Vue 前端和本地验证脚本使用的接口约定。 -->
# AI 接口

基址是 `http://127.0.0.1:28080`，现有前端的 `/api` 前缀也可直接使用。Electron 主进程自动授权随应用加载的页面。JSON 成功响应沿用 `{"code":"200","data":...,"msg":"OK"}`。错误为 `{"code":"AI_…","msg":"中文说明"}`，必要时包含 `data` 或 `usage`。没有配置时，除创建配置和 CORS 预检外，AI 接口返回 HTTP 409 和 `AI_NOT_CONFIGURED`。从设置页收到该错误时可显示空配置列表和添加按钮。

## 配置与调用日志

| 方法和路径 | 请求与 `data` |
|---|---|
| `GET /ai/configs` | `{configs: Config[]}`，第一条为默认配置 |
| `GET /ai/configs/{id}` | 单条 `Config` |
| `POST /ai/configs` | `{id?,name,baseUrl,model,apiKey?,...}`，HTTP 201，返回脱敏后的 `Config` |
| `PUT /ai/configs/{id}` | 按字段更新，返回脱敏后的 `Config`。省略密钥或传回掩码时保留。空字符串或 null 清除 |
| `DELETE /ai/configs/{id}` | `{deleted:true}`，已保存的对话继续保留 |
| `POST /ai/configs/{id}/test` | 发送一条短请求，返回 `{ok:true,model,usage,finishReason}` |
| `GET /ai/logs` | `{logs:[{at,operation,status,inputLength,elapsedMs,usage}]}`，最近 200 条模型调用 |
| `DELETE /ai/logs` | 清空 AI 调用记录，返回 `{deleted:true}` |

`baseUrl` 填 OpenAI 兼容基址，例如 `https://provider.example/v1`。支持 HTTPS 与回环地址的 HTTP，主进程添加 `/chat/completions`。配置支持以下附加字段。

| 字段 | 含义 |
|---|---|
| `visionModel` | OCR 模型，默认使用 `model` |
| `transcriptionModel` | 转写模型，默认 `whisper-1` |
| `transcriptionUrl` | 完整的转写端点。省略时使用 `{baseUrl}/audio/transcriptions` |
| `transcriptionApiKey` | 可选单独转写密钥。省略时仅对同源转写端点复用 `apiKey` |
| `inputPricePerMillion` / `outputPricePerMillion` | 每百万输入和输出 token 费率，均由用户填写 |
| `currency` | 费率币种，默认 `USD` |

密钥字段响应为 `••••••••` 或空字符串。设置页应在提交后清空临时明文。跨源修改端点时须重新填写或清空对应密钥。Linux 的 `basic_text` 模式和不可用的系统密钥存储会返回 HTTP 503 `AI_KEY_STORAGE_UNAVAILABLE`。空密钥适用于无需认证的本机模型。日志只保留调用指标，输入长度按字符数或上传字节数计。

## 流式接口

| 方法和路径 | JSON 请求 |
|---|---|
| `POST /ai/chat` | `{messages:[{role,content}],system?,scope?,conversationId?,configId?,temperature?,max_tokens?}` |
| `POST /ai/explain` | `{resultId,questionId,conversationId?,configId?,temperature?,max_tokens?}` |
| `POST /ai/result-summary` | `{resultId,conversationId?,configId?,temperature?,max_tokens?}` |
| `POST /ai/vocab/assist` | `{word,type,words?,conversationId?,configId?,temperature?,max_tokens?}`，其中 `type` 为 `mnemonic`、`synonym`、`collocation` 或 `story`。故事可附一组复习词 |

使用 `fetch` 发送 POST，读取 `response.body`，跨数据块缓冲至空行后解析每个事件。事件的 `data:` 是 JSON。取消时对 `fetch` 使用的 `AbortController` 调用 `abort()`。

| 事件 | 数据 |
|---|---|
| `meta` | `{conversationId,scope,model,context?}` |
| `delta` | `{text}`，按顺序追加到界面 |
| `done` | `{conversationId,finishReason,usage,fallback?}`，收到此事件后即可读取 SQLite 中已保存的本轮 |
| `error` | `{code,msg,data?,usage?}`。已开始流式响应时 HTTP 仍为 200，以事件判断结果 |

`messages` 填本轮新增内容。允许 `user` 和 `assistant`，最后一条必须为 `user`。首条也可为 `system`，单独传入的 `system` 优先。续聊仅发送新的消息，例如用讲题给出的 `conversationId` 加一条追问调用 `/ai/chat`。后端追加 SQLite 中先前的消息，默认沿用该对话的系统提示与模型配置。同一对话并发生成时返回 HTTP 409 `AI_CONVERSATION_BUSY`。未完成或已取消的轮次会丢弃。随新请求显式传 `configId` 可切换模型；上一轮配置已删除时也可用它续聊。

`GET /ai/conversations?scope=question:<id>` 返回 `{conversations:[{id,scope,configId,createdAt,updatedAt}]}`，省略 scope 时返回最近 200 条。对话范围默认 `general`，讲题、整卷报告和词汇分别生成 `question:<id>`、`result:<id>`、`vocab:<word>`。用 `GET /ai/conversations/{id}` 取完整历史，响应包含 `system` 和 `messages:[{role,content}]`。

讲题的 `meta.context` 提供题干、共享题组材料、选项、双答案、原解析和 `sentences:[{sentenceIndex,text,isAnswerLocation,startSeconds?,endSeconds?}]`。听力秒数优先使用题包句子时间轴，缺少句子时间时用逐词时间。模型使用 Markdown，并可输出 `[句 N](#sentence-N)`。前端用 `sentences` 查句号和时间来定位播放。未找到定位时会传短原文作为参考。整卷总结的 `context` 包含 `byQuestionType,wrong,ungraded`，支持单次阅读/听力作答、组卷作答 ID，或代表最近一次组卷作答的组卷 ID。

<!-- localapp: 总结正文兼容及写作容错契约。 -->
整卷总结默认使用 8192 token。上游返回 `length` 时补生成一次，从已有正文接续。上游只有标题或响应格式无法识别时重取完整纯文本正文，`done.fallback` 为 `"text"`。仍无可用输出时，以本地交卷统计补齐，`fallback` 为 `"evidence"`。累计用量覆盖成功读取的多段回复。

每次上游请求最多 120 秒。遇到连接错误、HTTP 408、429 或 5xx 会重试一次，流式响应仅在尚未输出增量时重试。服务支持时使用提供方 token 计数，否则为估算。
`usage` 形如 `{promptTokens,completionTokens,totalTokens,estimated,costEstimate}`。费用估算形如 `{amount,currency}`，未填写费率或媒体 token 不可用时为 null。

## 写作和口语评分

- `POST /ai/grade/writing` 接受 `{task:"task1"|"task2",question,answerText,chartDescription?,configId?,temperature?,max_tokens?}`。
- `POST /ai/grade/speaking` 接受 `{question,transcript,configId?,temperature?,max_tokens?}`。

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
  limitations: string[]
  disclaimer: "AI 评分仅供参考"
  usage: Usage
}
```

每项是 0–9 分，步进 0.5。写作包括 `taskAchievement`（Task 1）或 `taskResponse`（Task 2），以及 `coherenceAndCohesion`、`lexicalResource` 和 `grammaticalRangeAndAccuracy`。口语包括 `fluencyAndCoherence`、`lexicalResource`、`grammaticalRangeAndAccuracy` 和 `pronunciation`。只有转写时发音为 null，口语总分按其余三项暂估。前端应显示 `disclaimer` 和 `limitations`。

写作接受带围栏或说明的 JSON，将可识别的数字限制在 0–9 并四舍五入到最近半分，缺失或无效项返回 null。总分按可用分项暂估。批注范围为原始作答的 UTF-16 下标，准确的原始下标优先，否则按引文第一次出现定位。无法定位或结构有误的条目从批注中剔除，写作结果与调用日志均记录 `droppedAnnotations`。写作整体不可用时至多重试两次，口语格式失败时重试一次，仍失败返回 HTTP 502 `AI_INVALID_GRADE`。

## 音频和图片

`POST /ai/transcribe` 接受 multipart `file`、可选 `configId`、`language`（例如 `en`），上限 20 MiB。向 Whisper 兼容端点发送 `file`、`model`、`response_format=json` 和可选语言。返回 `{text,usage}`。未提供可用 token 数据时 `usage` 为 null。

`POST /ai/vision-ocr` 接受 multipart `file` 和可选 `configId`，上限 10 MiB，支持 PNG、JPEG、WebP、GIF。返回 `{text,requiresConfirmation:true,usage}`。供用户检查与编辑，确认后可将其作为 `answerText` 交给写作评分。

两个接口都支持以实际媒体 MIME 发送原始字节（元数据放查询参数），也支持 `{audioBase64|imageBase64,mimeType,filename?,configId?,language?}`。Base64 字段填写纯编码字符串。文件由主进程转发到用户配置的模型端点。

## 第一阶段兼容字段

`PUT /api/practice/v1/question-notes` 和 `PUT /api/practice/v1/results/{id}/question-notes` 接受 `{questionId,content,baseRevision}`。全新笔记用 `0`，修改和删除用最后一次读取或保存取得的 revision。冲突返回 HTTP 409 和 `{code:"QUESTION_NOTE_REVISION_CONFLICT",data:{latest:{questionId,content,revision,state,updatedAt,hasNote}},msg}`。指定 `questionIds` 的 GET 同时会返回已删除笔记的版本，便于重新创建。

交卷提交 `timer.startedAt` 原始起点与顶层 `pauseCount,pausedSeconds`。也可放在 `timer` 内，若起点未调整可明确传 `timer.startedAtAdjusted:false`。现有 Vue 版的嵌套字段默认配合已后移的起点使用。传 `timer.startedAtAdjusted:true` 可显式声明起点已调整。未提交暂停时长时沿用旧算法。`pauseCount` 保存在原始提交中，用时以 `pausedSeconds` 扣减。

## 自动化测试

在可运行的 Electron 41 应用副本上执行 `electron <app>/dist-electron/main/ai/test/integration.mjs <真实题包.ieltspack>`，Linux 副本需要适配 Electron ABI 的 SQLite 原生模块及可用的系统密钥存储。题包应含阅读单元 `2016734588640526338` 和听力单元 `2016474115835789313`。默认上游为本机假服务。设置 `AI_TEST_DEEPSEEK=1` 可额外验证指定 DeepSeek 隧道，`AI_TEST_DEEPSEEK=summary` 只跑真实总结。真实总结多使用一份听力题面 `2017124496773320706`。脚本在进程内读取 OpenCode 指向的密钥文件。
