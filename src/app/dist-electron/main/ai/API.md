<!-- localapp: 给 Vue 前端和本地验证脚本使用的接口约定。 -->
# AI 接口

基址是 `http://127.0.0.1:28080`，现有前端的 `/api` 前缀也可直接使用。Electron 主进程自动授权随应用加载的页面。主进程通过当前题库源的 `/v1/ai/*` 使用内置 AI，优先使用账号凭据，其次使用过渡期内的旧访问码。账号桥见 [登录桥接口](../../../../../docs/LOGIN-BRIDGE-CHANGES.md)。

## 状态和调用日志

| 方法和路径 | 成功响应的 `data` |
|---|---|
| `GET /ai/status` | `{provider:"builtin",status:"ready"\|"unavailable",capabilities:{chat:boolean,transcribe:boolean,vision:boolean},account?,user?,quota?,legacy?}`。服务端提供的账号信息、额度和旧码截止时间原样透传 |
| `GET /ai/logs` | `{logs:[{at,operation,status,inputLength,elapsedMs,usage,droppedAnnotations}]}`，最近 200 条调用指标 |
| `DELETE /ai/logs` | `{deleted:true}` |
| `trainer.ai.probe(accessCode)`（preload，IPC `trainer:ai-probe`） | 保存前验证访问码：用给定的码请求题库 `/v1/ai/status`，题库地址用已保存的，**不读写已保存的访问码**，15 秒超时。返回 `{ok:true,status:"ready"\|"unavailable",capabilities}`（码有效；`unavailable` 表示码对但 AI 暂时不能用）或 `{ok:false,code,message}`（另带同文的 `error`，兼容旧调用方），`code` 为 `ACCESS_CODE_INVALID`（码不对或格式不对）、`AI_NEEDS_ACCESS_CODE`（空）、`AI_TIMEOUT`、`AI_UNAVAILABLE` 等。结果和错误里不带访问码 |

JSON 成功响应为 `{"code":"200","data":...,"msg":"OK"}`。错误响应为 `{code,msg,data?,retryAfter?,usage?}`，也用于流式 `error` 事件。

| `code` | HTTP | 含义 |
|---|---|---|
| `AI_LOGIN_REQUIRED` | 401 | 缺少账号凭据或账号会话失效，请引导登录 |
| `AI_LEGACY_RETIRED` | 401 | 旧访问码过渡期已结束，请引导登录 |
| `ACCOUNT_DISABLED` | 403 | 服务端返回账号停用 |
| `ACCESS_CODE_INVALID` | 403 | 旧访问码验证未通过 |
| `AI_QUOTA_EXCEEDED` | 429 | 每日额度用完。详情在 `data.{feature,used,limit,resetAt,retryAfterSeconds}`，同时保留 `data.retryAfter` |
| `AI_RATE_LIMITED` | 429 | 并发拥塞、上游繁忙或访问码冷却。秒数位于 `retryAfter`、`data.retryAfter`，JSON 响应也带 `Retry-After` 头 |
| `AI_UNAVAILABLE` | 503 | 题库 AI 或上游模型暂时不可用 |
| `NETWORK` | 503 | 连接失败或超时，账号仍可保留离线状态 |
| `AI_CAPABILITY_UNAVAILABLE` | 503 | `data.capability` 为 `vision` 或 `transcribe`，可提示切换手输 |
| `AI_MEDIA_UNREADABLE` | 422 | 文件为空、无法解码、超出录音时长，或图片没有可识别文字 |
| `AI_BODY_TOO_LARGE` | 413 | 上传超过媒体大小限制 |
| `AI_UPLOAD_TIMEOUT` | 408 | 题库服务读取上传超时（网速慢、文件大），不自动重试；提示“网速较慢，上传超时，请稍后重试或换个网络” |

更新题库设置后重新请求状态即可。状态成功但个别能力为 `false` 时只关闭对应入口。本地历史与调用日志可离线查看和清除。旧版 SQLite 自定义配置在启动时清理，聊天记录保留。读取旧配置列表的兼容接口只返回固定的内置 AI 展示信息。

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
| `done` | `{conversationId,finishReason,usage,fallback?,quota?}`，收到此事件后即可读取 SQLite 中已保存的本轮 |
| `error` | `{code,msg,data?,retryAfter?,usage?}`。已开始流式响应时 HTTP 仍为 200，以事件判断结果 |

`messages` 填本轮新增内容。允许 `user` 和 `assistant`，最后一条必须为 `user`。首条也可为 `system`，单独传入的 `system` 优先。续聊仅发送新的消息，例如用讲题给出的 `conversationId` 加一条追问调用 `/ai/chat`。后端追加 SQLite 中先前的消息，默认沿用该对话的系统提示。同一对话并发生成时返回 HTTP 409 `AI_CONVERSATION_BUSY`。未完成或已取消的轮次会丢弃。旧请求中携带的 `configId` 会被忽略。

`GET /ai/conversations?scope=question:<id>` 返回 `{conversations:[{id,scope,configId,createdAt,updatedAt}]}`，省略 scope 时返回最近 200 条。对话范围默认 `general`，讲题、整卷报告和词汇分别生成 `question:<id>`、`result:<id>`、`vocab:<word>`。用 `GET /ai/conversations/{id}` 取完整历史，响应包含 `system` 和 `messages:[{role,content}]`。

讲题的 `meta.context` 提供题干、共享题组材料、选项、双答案、原解析和 `sentences:[{sentenceIndex,text,isAnswerLocation,startSeconds?,endSeconds?}]`。听力秒数优先使用题包句子时间轴，缺少句子时间时用逐词时间。模型使用 Markdown，并可输出 `[句 N](#sentence-N)`。前端用 `sentences` 查句号和时间来定位播放。未找到定位时会传短原文作为参考。整卷总结的 `context` 包含 `byQuestionType,wrong,ungraded`，支持单次阅读/听力作答、组卷作答 ID，或代表最近一次组卷作答的组卷 ID。

<!-- localapp: 总结正文兼容及写作容错契约。 -->
整卷总结默认使用 4000 token。其他功能每次生成同样最多 4000 token。上游返回 `length` 时补生成一次，从已有正文接续。上游只有标题或响应格式无法识别时重取完整纯文本正文，`done.fallback` 为 `"text"`。仍无可用输出时，以本地交卷统计补齐，`fallback` 为 `"evidence"`。累计用量覆盖成功读取的多段回复。

每日额度由题库服务按北京时间 0 点重置。生成功能成功时可透传服务端返回的 `quota`，需要权威剩余次数时可查询 `GET /ai/status` 或账号桥的 `me()`。聊天请求带 `X-AI-Feature`，普通聊天、讲题、督学和词汇用 `chat`，写作评分回退用 `writing`，口语点评用 `speaking`。原生写作、转写和拍照按各自路由计量。

主进程到 AI 网关的等待上限为 120 秒。访问令牌过期时单飞刷新并重放一次。流式请求只能在输出首个增量前重放，额度已用完时直接返回。一次操作的自动重试共用 `X-AI-Request-Id`。新版网关在结果通过校验后结算额度，失败释放预留名额。服务支持时使用提供方 token 计数，否则为估算。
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

## 检查新版本与应用内更新

`window.trainer.update`：检查版本 → 应用内下载（进度/续传/取消/sha256 校验）→ 应用内安装并重启。
下载与安装的详细规则见 [updater/API.md](../updater/API.md)。

| 方法 | 返回 |
| --- | --- |
| `check({force?})` | **返回 `state()`（与下一行同形），不是扁平的结果对象**：本次检查结果在 `.last` 里（字段见下方“结果对象”）。每天最多联网一次，命中缓存直接返回；`force:true` 跳过缓存。注意：检查失败时 `.last` 不会被覆盖，仍是上一次成功的结果（`last.hasUpdate` 按当前版本重算）；关闭自动检查后也照常返回上次的 `.last`，渲染层应先看 `enabled`，为 `false` 时不提示 |
| `state()` | `{enabled,current,lastCheckAt,last, phase, version, progress, error, file, sha256}`，不联网。`enabled/current/lastCheckAt/last` 是检查结果（同上），`phase/version/progress/error/file/sha256` 是下载状态（见下表） |
| `setEnabled(enabled)` | 关闭后 `check()` 不再联网（返回的 `state().enabled` 为 `false`）。返回同 `state()` |
| `openDownload(url?)` | 用系统浏览器打开下载页，返回 `true/false`。省略 `url` 时打开上次结果里的 `downloadUrl`；只放行 GitHub 域名与当前题库源，其他地址返回 `false` |
| `download()` | 下载当前平台安装包（macOS `*-mac-universal.dmg`、Windows `*-win-x64-setup.exe`）到 `userData/updates/`。返回最新 `state()`。进度走 `onProgress`；支持断点续传；取消后再调用 `download()` 会从断点继续 |
| `cancel()` | 取消进行中的下载，保留已下载部分与进度（`phase` 回 `available`，下次续传）。返回 `state()` |
| `install()` | 校验通过后安装并退出重启。Windows 用 `/S` 静默运行 NSIS 安装包；macOS 挂载 dmg → `codesign` 校验 → `ditto` 复制 → 原子替换 `.app` → 去 quarantine → `open -n`。Linux 返回 `UPDATE_UNSUPPORTED`。返回 `{ok, code?, message?, platform?, state}` |
| `onProgress(callback)` | 订阅状态变化事件（Phase 变化、下载进度都会推）。返回取消订阅函数 |

结果对象（`check()`/`state()` 返回值里的 `last`；主进程内部 `UpdateChecker.check()` 直接返回它，但 IPC `trainer:update-check` 包成 `state()` 再返回）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `ok` | boolean | 是否成功拿到版本信息。网络失败为 `false`，静默，不弹窗 |
| `current` / `latest` | string | 当前版本（`app.getVersion()`）与远端版本。`latest` 拿不到时为 `null` |
| `hasUpdate` | boolean | `latest` 比 `current` 新（正式版高于同号预发布版）。远端更旧时为 `false` |
| `notes` | string\|null | 发布说明（Markdown 原文，最长约 4000 字，超出截断）。题库站备份源没有说明时为 `null` |
| `downloadUrl` | string\|null | 当前平台的安装包直链：macOS 取 `.dmg`，Windows 取 `.exe`；没有对应安装包时给 GitHub Releases 页面 |
| `publishedAt` | string\|null | 发布时间（ISO 8601）。备份源没有该字段时为 `null` |
| `source` | `"github"`\|`"bank"`\|null | 版本信息来自 GitHub Releases，还是题库站 `/v1/app/latest*.json` 备份 |
| `assetName` | string\|null | 选中的安装包文件名（备份源为清单里的 `file`） |
| `assetUrl` | string\|null | 安装包直链（GitHub Release 资产）；题库站备份源为 `null`，下载时按题库源拼 `/v1/app/<file>` |
| `sha256Url` | string\|null | 同名 `.sha256` 资产的直链（GitHub 才有），下载前先取它 |
| `sha256` | string\|null | 已知的 SHA-256（题库清单自带；GitHub 为 `null`，下载时从 `.sha256` 取） |
| `sizeBytes` | number\|null | 安装包大小（下载上限与完整性判断依据） |
| `releaseUrl` | string\|null | GitHub Releases 页面链接 |
| `checkedAt` | number\|null | 本次成功检查的时间戳（毫秒）。失败为 `null` |
| `cached` | boolean | 是否来自本地缓存（24 小时内已查过，或失败后 10 分钟退避期内） |
| `disabled` | boolean | 仅在用户关闭检查更新时出现，且只出现在主进程内部 `UpdateChecker.check()` 的返回值里；经 IPC 拿到的 `state().last` 不含它，渲染层看 `state().enabled` |
| `error` | string\|null | 失败时的中文提示（`暂时无法检查更新（网络不通）`），界面按 `ok` 判断，不按 `error` 分支 |

检查顺序：GitHub 发布列表 `releases?per_page=20`（超时 5 秒，挑出版本号最新且有当前平台安装包的一份；仓库里的题包发布 `packs-*` 会被跳过）→ 题库站 `latest.json`（macOS）/ `latest-win-x64.json`（Windows，带访问码）→ 都失败时返回 `ok:false`。结果缓存在 `userData/update-check.json`（0600），只保存版本号、说明、链接和时间，不保存访问码。成功检查后 24 小时内不再请求；失败后 10 分钟内不重复请求；并发调用共用同一次请求。

下载状态（`state()` 与 `onProgress` 回调里同名字段）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `phase` | `idle`\|`checking`\|`available`\|`downloading`\|`ready`\|`installing`\|`error` | `available` 表示有新版可下载；`ready` 表示已下载并校验通过、可安装；`installing` 后应用会退出重启 |
| `version` | string\|null | 当前下载/待安装的版本 |
| `progress` | `{received,total,percent,speed}`\|null | 下载进度。字节数；`percent` 为 0–100（总大小未知时 `null`）；`speed` 字节/秒 |
| `error` | `{code,message}`\|null | 最近一次失败。`code` 见 [updater/API.md](../updater/API.md) 的错误表 |
| `file` | string\|null | 已下载的安装包文件名（在 `userData/updates/` 下） |
| `sha256` | string\|null | 已校验通过文件的 SHA-256 |

`check()` 会把 `phase` 从 `idle/error` 切到 `checking`，完成后切到 `available`（有更新）或回到 `idle`；已下载好的 `ready` 不会被一次检查冲掉。`download()`/`cancel()`/`install()` 都返回同一个 `state()` 结构。


### 界面热更新（`window.trainer.update.ui`）

界面（前端）的小改动不用重装：`state()` / `check({force})` / `apply()`（立即生效，重载窗口）/ `ready()` / `onChange(cb)`。`state().active.version` 是当前界面版本，`staged` 非空时显示「立即生效」。字段、流程、能/不能热更新的改动清单见 [../updater/API.md](../updater/API.md)「界面热更新」。`update.check({force:true})` 会顺带强制检查界面更新，结果通过 `onChange` 推送。
## 写作和口语评分

### 口语题库读取

默认 Electron 前端可调用 `await window.trainer.speaking.topics()`。返回扁平的 `(Topic & { packId: string })[]`，题卡和讨论题结构见 [题包规范 §3.4](../../../../pack/SCHEMA.md#34-口语话题-contentspeakingtopicsjson)。导入、启停、卸载后可重新调用获取当前内容。空题库返回 `[]`。文字版的 `audio` 字段省略，有音频的地址已转换为本地可播放 URL。

旧的 `GET /api/local/speaking/sets` 继续返回 `{ sets: SSet[] }`，供已有整套模考和 AI 陪练流程使用。

### 评分请求

- `POST /ai/grade/writing` 接受 `{task:"task1"|"task2",question,answerText,chartDescription?,temperature?,max_tokens?}`。
- `POST /ai/grade/speaking` 接受 `{question,transcript,temperature?,max_tokens?}`。
  - 可选 `mode:"transcript"`（0.3.1 起）：transcript 是一次完整练习的多题记录（用户从 ChatGPT 语音练习复制回来，每段以 `[Qn]` 开头，或整段原始对话）。提示词改为只评考生自己的回答、忽略夹在里面的点评和分数；`scores.pronunciation` 按文本推断（合法才收，否则为 null），返回里多出 `mode:"transcript"`、`pronunciationInferred`、`strengths`（1–3 条中文优点）；`rewrite` 是 2–3 句改写示范（「[Qn] 原句 → 改写」每行一句），不是整篇改写。其他 mode 值返回 400。旧客户端不传 mode，行为不变。额度同样按口语（X-AI-Feature: speaking）计 1 次。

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

在项目根目录运行 `node localapp/app/dist-electron/main/ai/test/integration.mjs --accounts`，用真实本地 bankserver、假模型和临时用户目录验收账号、刷新、额度和旧码过渡。

## 题包目录（非 AI，题包页用）

preload 暴露在 `window.trainer.disk`，主进程实现在 `main/packFolder.js`，IPC 注册在 `trainerBridge.js`。只针对应用自己的题包目录 `userData/packs`，渲染层不能传任意路径。旧主进程没有这两个接口时 `window.trainer.disk` 为 `undefined`。

| 接口 | 返回 |
| --- | --- |
| `trainer.disk.free()`（IPC `trainer:disk-free`） | `{ok:true,path,freeBytes,totalBytes}`：题包目录所在磁盘的可用字节数（`statfs` 的 `bavail×bsize`，即当前用户可用的空间）和总容量。目录还没建时量最近的已存在上级目录。失败时 `{ok:false,code:"DISK_INFO_FAILED",error}` |
| `trainer.disk.showPacksFolder(packId?)`（IPC `trainer:show-packs-folder`） | 用 `shell.showItemInFolder` 在系统文件管理器（访达 / 资源管理器）里显示题包文件夹：不传 `packId` 显示题包根目录（没有就先建），传了显示该题包自己的文件夹。成功 `{ok:true,path}`；失败 `{ok:false,code,error}`，`code` 为 `INVALID_PACK_ID`（编号不合法，含路径穿越）、`PACK_NOT_FOUND`（没安装在本机）、`SHOW_FAILED` |

