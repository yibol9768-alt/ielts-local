# B. 渲染进程（Vue 3 前端）静态分析报告

对象：`./asar/dist`（九分学长考雅机考平台 v0.9.23-rc.2，前端 build `1796110659346` / 2026-12-01T07:37:39Z）
方法：只做静态阅读（js-beautify 格式化后的副本在 scratchpad，不改原文件），没有运行应用，也没有向任何线上地址发请求。
标注约定：**[事实]** = 代码里直接看到的；**[推断]** = 从使用方式推出来的；**[未知]** = 静态看不出来。
位置写法：`文件 @字节偏移`（指原压缩文件，可用 `grep -b -o -F '<串>'` 复核）或可直接 grep 的特征串。

---

## 0. 先说结论（和"本地化"直接相关的几条）

1. **应用里已经有一套"本地资源包"模式**（`.xxpack` → 主进程 `content.db`），前端走 `window.xxggShell.loadLocalExamPayload`。但：
   - 是否启用由**服务器** `GET /practice/v1/runtime-mode` 决定（`effectiveMode === "pack_required"` 才走本地）；
   - 走本地时仍要**联网**调用 `GET /practice/v1/units/{id}/required-parts`，交卷、判分、解析页也全在服务器；
   - 资源包管理界面在这个版本里被写死关掉：`function pz(e={}){return !1}`（`showPackTools` 恒为 false）。
   **[事实]**，详见 §2.3。
2. **判分在服务器**：前端交卷只提交 `userAnswer`，正确答案（`rightAnswer`）、对错（`isCorrect`）、解析定位（`sentenceIndex`）都只出现在解析页接口的返回里；卷面接口 `/exam` 的数据前端不用来判分。**[事实：前端没有判分代码]**；**[推断：/exam 返回里大概率不含答案]**。所以完全离线要么抓下解析页接口的返回，要么自己在本地判分。
3. **听力音频**：进入听力卷后，把本卷所有 Part 的音频（加上引导音频）**一个接一个整段下载成内存 Blob**，全部下完才显示"音频已就绪"；没有磁盘缓存，重启应用或换卷就要重新下。这是"卡"的头号嫌疑。§3。
4. 基址由 preload 注入的 `window.__APP_CONFIG__` 决定，默认是线上 `https://www.9fnnn.com/api`，可用环境变量 `XXGG_*` 覆盖，这是把请求改到本地服务最省事的切入点。但**解析页查词功能只在基址正好等于线上地址时才开**（`ExamReviewPage @87318`）。§1.1。

---

## 1. 后端接口

### 1.1 基址怎么选

**[事实]** preload（`dist-electron/preload/index.cjs`）里有三套预设：

| apiMode | practiceApiBaseUrl / userAuthApiBaseUrl | apiBaseUrl（旧接口，"listen"） |
|---|---|---|
| `local` | `http://localhost:28080/api` | `http://localhost:28080/api/listen` |
| `online`（默认） | `https://www.9fnnn.com/api` | `https://www.9fnnn.com/api/listen` |
| `test` | `https://xxgg-test.jingying.vip/api` | `https://xxgg-test.jingying.vip/api/listen` |

- 选择：`process.env.XXGG_API_MODE` 是 `test`/`online`/`local` 时用对应预设，否则用 `online`。每个字段还能单独用 `XXGG_API_BASE_URL`、`XXGG_PRACTICE_API_BASE_URL`、`XXGG_USER_AUTH_API_BASE_URL` 覆盖，然后通过 `contextBridge.exposeInMainWorld("__APP_CONFIG__", …)` 暴露给前端。主进程也有同样三套预设（`apiMode ? … : k.isPackaged ? online : local`），由 A 报告细查。
- 前端（`index-BPBG2rUL.js @112689`，特征串 `window.__APP_CONFIG__`）：
  ```js
  const fo = window.__APP_CONFIG__ || {},
    p1 = fo.apiBaseUrl || "http://localhost:28080/api/listen",   // 旧客户端 hs
    ks = fo.practiceApiBaseUrl || "http://localhost:28080/api",  // 主客户端 St、examDataService
    vl = fo.userAuthApiBaseUrl || ks;                            // 邮箱验证码登录、续期
  ```
  也就是说，没有 preload 时（比如直接用浏览器打开）会退回 `localhost:28080`。
- 例外 1：`ExamReviewPage-DA1hkQtL.js @87318` 写死了 `const Ur="https://www.9fnnn.com/api"`，`pf()` 要求 `apiMode==="online"` 且两个基址都等于 `Ur` 才打开"解析页查词典/生词批注"功能（`Ze = pf({}, Nl)`）。如果把基址改到本地，这个功能会自己关掉。**[事实]**
- 例外 2：`IntensiveListeningPage-MTbNi-Ie.js @4352` 写死了 `https://xx-gg.com/api/listen/audio/sample-intensive.mp3`，它在 mock 数据 `Se` 里（`progressId:"mock-progress-001"`），精听/精读页面现在只用 mock 数据（`Ne(e)` 返回 `Se`）。**[事实]**
- `Mc()`（`index @~135900`，特征串 `"loopback-8080"`）只是在日志里给基址分类（`local-8080`/`test`/`online`…），而且 `ku()` 恒为 `false`，日志不会输出。

### 1.2 HTTP 客户端（两个）

| | 旧客户端 `hs = new nR`（`index @114583` `class nR`） | 主客户端 `St = new $R`（特征串 `class $R`，导出名 `q`） |
|---|---|---|
| 基址 | `p1`（`/api/listen`），可用 `opts.baseUrl` 覆盖 | `ks`（`/api`） |
| 鉴权头 | `token: <localStorage.token>`（登录类白名单不带） | `token: <localStorage.token>`（总是带，为空也带空串） |
| 参数 | GET 拼 query；**只有 POST** 带 JSON body | GET 拼 query；其余方法（POST/PUT/DELETE）带 JSON body |
| 超时 | 15s（AbortController） | 15s，单个调用可改（查词 1.6s、答题 20s） |
| 返回 | 信封 `{code:"200"|200, msg, data}`，成功只返回 `data` | 同左 |
| 过期判断 | HTTP 401/403，或业务 code 401/403/10401/10403 → 触发 `xxgg-auth-expired` | 同左，另有 `skipAuth`、`deferAuthExpired` 的特殊处理 |

另外 `examDataService` 自己用 `fetch` 调 `/practice/v1/units/{id}/exam` 和 `/practice/v1/attempts`，**没有走 St，`/exam` 也没有超时**（`examDataService @63429`）。

### 1.3 接口清单

缩写：Q = query 参数，B = JSON body。"认证"一列：`skip` = 白名单/匿名可调；`user` = 带 token；`defer` = 过期不立即弹登录。返回字段是从使用处推断的 **[推断]**，没写的就是 **[未知]**。

#### A. 登录 / 账号（旧客户端 `hs` 与 `vl`）

| 方法 路径 | 基址 | 参数 | 返回（推断） | 用在 |
|---|---|---|---|---|
| POST `/user-auth/v1/email-code/send` | vl(/api) | B `{email, purpose:"login"}`；头 `X-XXGG-Client-Id: electron-<uuid>`（存 localStorage `xxggEmailCodeClientId`） | — | 登录弹窗"发送验证码"（`index` 行 ~9034） |
| POST `/user-auth/v1/email-code/login` | vl | B `{email, code}` | `{token|accessToken|studentToken, user|wxUser|student|userInfo}` | 邮箱验证码登录（主登录方式） |
| POST `/user-auth/v1/session/renew` | vl | 空 B，超时 10s | 同上（新 token） | 自动续期 `aR()`：成功后 5 分钟、失败后 30 秒、两次尝试之间 10 秒内不重试；窗口获得焦点或页面可见时触发 |
| GET `/user/v1/login/web/url` | p1(/api/listen) | Q `returnTo` | 微信扫码 URL | 微信登录（经 `xxgg://wechat-login` 深链回调） |
| GET `/user/v1/login/web` | p1 | Q `code, state` | token + user | 微信回调换 token |
| GET `/user/v1/user/info` | p1 | — | 用户资料 | 刷新学生资料（`index` 行 ~30249） |
| GET `/user/v1/dev/test-users`、POST `/user/v1/dev/test-login` | p1 | B `{code}` | 测试账号 | 开发用测试登录（UI 是否可见：未知） |
| POST `/user/v1/login`、`/user/v1/register`、`/user/v1/email-code/*` | p1 | 邮箱+密码 | — | 在白名单里，**没找到调用处**（已废弃） |
| `/popular/science/v1/*`、`/home/v1/list/{t}`、`/module/v1/list`、`/unit/v1/list`、`/result/v1/result/{id}`、`/question/v1/analysis/question/miniapp` | p1 | — | — | 旧小程序接口，`hs` 上有方法但**没有调用处** |

#### B. 运行模式 / 维护 / 权限 / 杂项（St）

| 方法 路径 | 参数 | 返回（推断） | 用在 |
|---|---|---|---|
| GET `/practice/v1/runtime-mode` | skip | `{mode, effectiveMode: "online"|"pack_required", packReady, reason, packReadiness, updatedAt, updatedBy}` | **每次进阅读/听力卷前**（目录点击时调一次，考试页 `sY()` 再调一次） |
| GET `/practice/v1/maintenance/status` | 直接 fetch，超时 3–5s | `{active, accessAllowedDuringMaintenance, …}` | 启动、恢复焦点时的维护检查 |
| GET `/practice/v1/me/feature-entitlements` | user | `{entitlements:{}, features:[{featureCode, enabled}]}`，关键键 `mixed_practice`、`high_frequency_more_rows` | 组卷、高频题"更多行"权限 |
| GET `/practice/v1/me/entitlement-proof-submissions/current` | Q `targetGroupCode=share_access` | 审核状态 | "上传证明开通权限" |
| POST `/practice/v1/me/entitlement-proof-upload-intents` / `…-submissions` / `…-upload-sessions/cancel` | B | 上传意图（文件实际由主进程 `entitlement-proof:upload-stream` 上传） | 同上 |
| GET `/practice/v1/client-info-banners` | Q `placementCode, variantCode`；skip；内存缓存 | 横幅 | 目录、考试页提示条 |
| GET `/practice/v1/packs/latest` | skip | `list|items|packs[] {packId, packCode, packName, releaseId, latestVersionCode, latestVersionName, packageSha256, partCount, releasedAt}` | 资源包对比更新（UI 已关） |
| GET `/practice/v1/kepu/albums`、`/kepu/albums/{id}`、`/kepu/groups/{id}`；GET/POST `/kepu/videos/{id}/progress` | skip / user | 科普视频（有 `videoUrl` 字段） | "课程/科普"栏 |

#### C. 题库目录（St）

| 方法 路径 | 参数 | 返回（推断） | 用在 |
|---|---|---|---|
| GET `/practice/v1/albums` | Q `includeEntryModes=memory_link,spelling_recall`；skip | `list[]` 专辑 `{id, title, channel, mixedPracticeVisible, catalogFilterOptions, sectionTabMode…}` | 目录首页 |
| GET `/practice/v1/albums/{id}/units` | 同上 | `{list[], sectionTabs[], sectionTabMode, catalogFilterOptions}`；unit 行 `{id, title, titleZh, channel, partId, mixedSelectable, mixedSlot, mixedUnselectableReason…}` | 点专辑；静默刷新时与 albums 并行 |
| GET `/practice/v1/high-frequency/albums`、`/high-frequency/albums/{a}/slots/{s}/rows` | Q 同上 | 高频题专辑/行 | 高频栏 |
| GET `/practice/v1/units/writing/albums`、`/units/writing/albums/{id}/units` | skip | 写作专辑/题目 | 写作栏 |
| GET `/practice/v1/unit-status` | Q `partCodes`, `unitIds`（逗号分隔）；defer | `list[]` 每个 unit 的完成/得分状态 | 目录、搜索结果补状态 |
| GET `/practice/v1/unit-title-directory` | Q `knownHash`；skip | `{schemaVersion, directoryHash, …}` | 标题目录，**存 localStorage**，带 hash 增量 |
| GET `/practice/v1/part-keyword-search/manifest`、`…/package` + `packageUrl` 直取 | skip | manifest `{packageCode, packageHash, schemaVersion, indexes.topic.version}`；package `{items[], packageHash}` | 关键词搜索索引，**存 localStorage**（键 `<packageCode>:package`） |
| GET `/practice/v1/units`（Q `channel`） | — | — | 有方法，**没有调用处** |

#### D. 做题 / 交卷 / 解析（核心）

| 方法 路径 | 参数 | 返回（推断） | 用在 |
|---|---|---|---|
| **GET `/practice/v1/units/{unitId}/exam`** | 头 token；`examDataService` 直接 fetch；**无超时** | 整套卷 `{id?, channel, parts:[…]}`，可能包在 `data`/`result` 里（见 §2） | 阅读、听力考试页 `loadData()` |
| GET `/practice/v1/units/{unitId}/required-parts` | skip | 这套卷需要的 Part 列表（含版本/hash，喂给主进程覆盖检查） | 本地包模式：覆盖检查 + `loadLocalPackData` |
| **POST `/practice/v1/attempts`** | B 见 §2.4，超时 30s，`no-store` | `{resultId, …}` | 阅读/听力交卷 |
| GET `/practice/v1/results/{resultId}/review` | user | `{result:{unitId,…}, attempt:{elapsedSeconds,…}, parts:[…含 questions[].userAnswer/rightAnswer/isCorrect|state], details?}`——**完整卷面 + 答案** | 解析页（ExamReviewPage `@206848`） |
| GET `/practice/v1/results/{resultId}` | user | 单次结果 | 拼写页 |
| GET `/practice/v1/me/part-attempts` | Q `partId, pageNo, pageSize, selectedAttemptId` | 历次作答分页 | 解析页切换历史作答 |
| GET `/practice/v1/question-analysis` | Q `questionId, partId, groupId` | `{question:{sentenceIndex,…}, explanation/analysis…}` | 解析页"答案定位"：**每题一个请求，Promise.all 并发**（`ExamReview @176188`） |
| GET `/practice/v1/parts/{partId}/sentence-translations` | Q `locale=zh-CN` | `{hasTranslations, translations:[{sentenceIndex|sentenceKey, zhText}]}` | 解析页逐句翻译 |
| POST `/practice/v1/dictionary/lookup`、`/dictionary/match` | B `{query}` / `{segments}`；超时 1.6s | 词典释义 | 解析页查词（仅线上基址开启） |
| GET `/practice/v1/review-dictionary/state`；PUT `…/annotations`；POST `…/annotations/remove`；PUT `…/favorites`；GET/PUT `…/wordlist`、`…/wordlist/hidden` | — | 生词批注/收藏 | 解析页、生词本 |
| POST `/practice/v1/mixed-practice/compose`、`…/manual-compositions` | B 组卷条件 | `{compositionId, slots[], warningCode}` | 组卷练习 |
| GET `/practice/v1/mixed-practice/compositions/{id}/exam`；POST `…/attempts`；GET `…/review` | | 同 `/exam`，多 `originalParents[]`、`children[]`、`details[]` | 组卷做题、交卷、解析 |
| GET `/practice/v1/mixed-practice/compositions/history` | | | 有方法，没找到调用处 |
| GET `/practice/v1/listening/guidance-audios` | skip | `{unitIntro:{audioUrl,label}, unitOutro:{…}, partEndCheck…}`（每个 Part 结束时的检查音频） | 听力页挂载时（`Listening @28342`） |
| GET `/practice/v1/highlights`（Q `unitId`）/ POST | | | 有方法，**没有调用处**（考试中的高亮随交卷一起提交 `annotationSnapshot`） |

#### E. 写作（St）

| 方法 路径 | 返回（推断）/ 参数 | 用在 |
|---|---|---|
| GET `/practice/v1/units/writing/{unitId}`（Q `albumId`） | 写作题 `{unit:{…}, parts:[{id, partNum, title, titleZh, description, article, articleJson, assets:[{url|publicUrl|resourceUrl|ossUrl, mimeType, assetType, displayOrder}], groups:[{type, title1, description, supplementPrompt1/2, questions:[{prompt|question}]}]}], attempt}` | 写作页 |
| POST `/practice/v1/units/writing/attempts/submit` | B `{unitId, part, answerText, timer}` | 写作交卷 |
| GET `/practice/v1/units/writing/attempts/{id}/review` | — | 写作解析页 |
| GET `…/attempts/latest`、POST `…/attempts/draft` | — | 有方法，没找到直接调用处（草稿实际存在 localStorage，见 §5） |

#### F. 词汇 / 拼写（St）

| 路径（前缀 `/practice/v1`） | 用在 |
|---|---|
| `spelling-recall/catalog`、`/entry-availability`(POST)、`/units/{id}`、`/units/{id}/view`(Q `mode=study|exam`)、`/units/{id}/attempts`(POST)、`/attempts/{id}`、`/attempts/{id}/answers`(POST)、`/attempts/{id}/finish`(POST)、`/attempts/{id}/review`、`/wrong-words` | 机经词拼写（SpellingRecallPage）；音频字段 `answerAudioUrl`、`sentenceAudioUrl` |
| `listening/vocabulary`(Q `cursor, limit=1000, visibility`)、`/availability`、`/entries/{id}`、`/entries/{id}/hidden|favorite|wrong-exclusion`(PUT)、`/entries/{id}/wrong-history`、`/assessment-favorites`(PUT)、`/assessment-favorites/lookup`(POST) | 听力生词本 |
| `listening/vocabulary-dictation/groups`、`/rounds`(POST)、`/rounds/{id}`、`/rounds/{id}/answers`、`/prompted-answers`(POST)、`/wrong-groups`、`/wrong-rounds`(POST)、`/wrong-rounds/{id}`、`/answers`、`/items/{item}/exclusion`(PUT) | 听写（VocabularyDictationPage）；每词音频 `audioUrl` |

#### G. 用户数据（St）

| 路径（前缀 `/practice/v1`） | 用在 |
|---|---|
| `question-notes`(GET Q `questionIds` / PUT `{questionId, content, baseRevision}`)、`question-notes/catalog-summary`(Q `unitIds`)、`question-notes/attempt-summary`、`results/{id}/question-notes`(GET/PUT) | 题目笔记 |
| `question-tags`(GET Q `mode` / POST `{mode, displayName}`)、`question-tags/{tag}`(PUT 改名/DELETE)、`/{tag}/visibility`、`/{tag}/delete-impact`、`/{tag}/questions/{q}`(PUT/DELETE)、`question-tags/selections` | 错题/收藏标签 |
| `me/practice-history/calendar`、`…/calendar-window`、`…/records`、`me/practice-stats` | 做题记录、统计 |

---

## 2. 卷子数据模型

### 2.1 获取流程（阅读/听力，线上模式）

```
目录点击 unit ──► GET runtime-mode ──(online)──► router.push ReadingExam/ListeningExam?unitId&setId&setName&module&channel
                       │(pack_required)
                       └► GET units/{id}/required-parts → IPC pack:check-coverage → 不全则提示并停下
考试页挂载 ──► sY(): 再 GET runtime-mode ──► loadData(unitId)
      online : GET units/{id}/exam  （一次拿到整套：所有 Part、题、原文、音频 URL）
      local  : GET units/{id}/required-parts → IPC pack:load-local-exam-payload({unitId, unit:{id,title,channel,albumId,subjectId}, requiredParts})
听力还会：GET listening/guidance-audios（并行）→ 预下载全部音频（§3）
交卷   ──► POST attempts → resultId → 跳 /exam-review?resultId=…
解析页 ──► GET results/{id}/review（完整卷面+答案）→ 按需：question-analysis × 每题、sentence-translations、question-notes、question-tags、review-dictionary/state
```
**[事实]**：没有"列表→每题详情"的逐题请求，卷面是一次拿整套；音频是另外按 URL 下载。解析页会**再拿一次完整卷面**（review 接口），不复用考试时的数据。

### 2.2 一套卷的结构（从 `examDataService` 与各题型组件推断）

```jsonc
// GET /practice/v1/units/{unitId}/exam → data
{
  "id": "…", "channel": "reading" | "listening",   // 也可能是 "2"/"1"，前端 ct() 归一化
  "originalParents": [{ "partId", "originalUnitId" }],  // 组卷时
  "parts": [{
    "id": "…", "partNum": 1, "title": "…", "subtitle": "…",
    "audioUrl": "https://…mp3",                     // 听力；阅读为空
    "originalUnitId": "…",
    "articleJson": "{\"segments\":[…],\"questions\":[{qNumber, sentenceIndex…}]}", // 字符串或对象：原文/听力原文分句
    "content": "…",                                  // 旧字段
    "groups": [{
      "id": "…", "type": "<见下表>", "qRange": "1-5", "typeDescription": "…",
      "title1": "…", "title2": "…", "image": "https://…png",  // 图直接 <img src>
      "contentHtml": "<p>… <input placeholder=\"3\"> …</p>",  // 填空/表格/笔记题：用 placeholder="题号" 标空位
      "questionIds": ["…"],                          // contentHtml 型题的题号→questionId
      "options": [{ "optionNum": "A", "option" | "optionContent": "…" }],
      "optionLayoutHorizontal": false, "nb": "…",
      "questions": [{ "id": "…", "qNumber": 1, "question": "…", "options": [ … ],
                      "headingParagraphIndex": 2 }]  // 段落标题匹配题的段落定位
    }]
  }]
}
```

题型（`QuestionPanel` 分发，`examDataService` 行 ~2770–2935）**[事实]**：

| group.type | 组件 | 说明 |
|---|---|---|
| `fill-in-the-blank` | FillInTheBlankQuestion | `contentHtml` + placeholder 题号（填空、笔记、表格、流程图、句子补全都走这里） |
| `single-choice` | SingleChoiceQuestion | `questions[].question/options` |
| `multiple-choice` | MultipleChoiceQuestion | 多选，题号显示成范围 |
| `map` / `contain` | MapQuestion | 地图/平面图标注，配 `image` |
| `matching` | MatchingQuestion | 配对；带 `headingParagraphIndex` 时变成"段落标题拖放"（heading projection） |
| （判断题 TFNG/YNNG） | **[推断]** 归在 single-choice 或 matching，前端没有单独类型 |

**答案、解析不在卷面里**：`rightAnswer` 只从 `answerResults[q]`（解析页 review 返回 `parts[].groups[].questions[].rightAnswer / isCorrect|state|correct / userAnswer`，或 `details[]`）读取（`ExamReview` `function Mv`）。解析文字/定位来自 `question-analysis`（`question.sentenceIndex`、`explanation`），译文来自 `sentence-translations`。**[事实]**

### 2.3 本地资源包模式（已有但被半关）

- preload 暴露：`selectResourcePack / inspectResourcePack / listInstalledResourcePacks / forgetInstalledResourcePack / checkResourcePackCoverage / loadLocalExamPayload / inspectLocalPackAsset`。**[事实]**
- 前端包装：`index @645153`（`Local content.db reader is not available`），函数 `t7/n7/r7/i7/oY`。覆盖检查返回 `{summary:{total, covered, missing, versionMismatch, hashMismatch}, items, installedPackCount}`。
- 已安装包对象：`{id, packCode, packName, versionCode, versionName, releaseId, packageSha256, sizeBytes, partCount, contentDbRowCounts, installedAt, lastLinkedAt, localPath}`，文件扩展名 `.xxpack`。
- 触发条件：路由 query `examSource=local-pack|auto-local` 或 `localContent=1`，或服务器 `runtime-mode` 返回 `pack_required`（`index` 特征串 `"pack_required"`）。
- 本地模式下音频 URL 预期是 `pack:` 协议：`audioPreloadPolicy @35302` 把 `pack:` 归为 "LOCAL_DIRECT_READY"（不预下载，直接就绪）。**[推断：主进程注册了 `pack:` 协议，由 A 报告确认]**
- 资源包 UI 开关 `pz()` 恒为 `false`，用户在界面上看不到"关联资源包"按钮。**[事实]**
- 本地模式**仍依赖网络**：runtime-mode（2 次）、required-parts（2 次）、交卷、解析页。**[事实]**
- 机经词听写在 pack 模式下直接提示"暂不支持离线资源包模式"。

### 2.4 交卷数据（`buildSubmitData`，`examDataService @70489`）

```jsonc
{ "unitId": "…", "channel": "listening",
  "timer": { … },                        // getSubmitTimerPayload()
  "parts": [{ "id": "p1", "groups": [{ "id": "g1", "type": "fill-in-the-blank",
      "questions": [{ "id": "q…"|"", "qNumber": "1", "userAnswer": "…", "bookmarked": false }] }] }],
  "annotationSnapshot": { "annotations": [{type:"highlight"|"note", id, partId, noteContent, range…}] } }
```

---

## 3. 音频加载与"卡"的来源

### 3.1 机制（**[事实]**，`audioPreloadPolicy-DOKOXe5v.js` 类 `Ze`，单例 `Jt`；`useAudioPreloadSession-Blwob6oP.js`）

- 听力页算出本卷需要的 URL：`parts[].audioUrl` + （组卷时）`unitIntro/unitOutro.audioUrl`，去重（`Listening @30671` 附近的 `Ve`）。
- `Jt.retainOnly(urls)`：**释放所有不在这次列表里的旧 Blob**（换卷=丢缓存）。
- `session.setPlan(urls)` → `cacheAll()`：**`for` 循环逐个 `await` 下载，串行**；每个文件 `fetch(url)` 后用 `body.getReader()` 读完整个文件，拼成 `new Blob([...], {type:"audio/mpeg"})`，`URL.createObjectURL` 存进内存 `Map`。
- 30 秒没收到数据（stall）就中止（`stallTimeoutMs = 30e3`）；没有自动重试，失败后显示"重试"按钮。
- 下载期间显示 `AudioPreloadOverlay`（"音频加载中 x/y"），`preloadLocked` 锁住切换 Part 按钮，`blocksSubmit` 锁住交卷；自动播放模式要等 `preloadReady` 才开始。
- 播放：`new Audio()`，`src = Jt.getUrl(url)`（命中缓存就用 blob:，否则用原始远程 URL 流式播放）。
- `pack:` 协议 URL 不下载，直接就绪。

### 3.2 其他音频/媒体（**[事实]**）

- 听写/拼写的单词/例句音频：`index` 行 ~22100 的 `mU()` 播放器，`new Audio`、`preload="auto"`、`src=远程 URL`，**不进 Jt 缓存**，每次点播都靠浏览器 HTTP 缓存（是否命中取决于服务器缓存头，**[未知]**）。
- 解析页原文跟读（TextPanel）同样用 `audioUrl`。
- 题目图片 `group.image`、写作 `assets[].url`（字段名里有 `ossUrl`，**[推断]**在对象存储上）直接 `<img src>`，没有预取。
- 科普视频 `videoUrl` 远程播放。

### 3.3 可能卡在哪里（按嫌疑大小）

1. **听力整卷音频串行整段下载才能开始**：4 个 Part 的 mp3（每个几 MB 到十几 MB，**[推断]**）一个接一个下，总时间是各段之和；而且必须全部下完才解锁。网络到 9fnnn 慢时，这一步最明显。
2. **没有磁盘缓存**：Blob 只在内存里；重启应用、换卷（`retainOnly`）、重新进同一套卷（如果中途切过别的卷）都要重新下载。同一套卷反复练也每次重下。
3. **进卷前的串行请求链**：`runtime-mode`（目录）→ 跳转 → `runtime-mode`（考试页）→ `/exam`（无超时）→ 恢复草稿 → 音频。每一步都要往返一次服务器；`/exam` 返回整套卷（含 HTML、articleJson），体积不小 **[推断]**。
4. **解析页请求多**：`review` 再拿一次完整卷面；打开"答案定位"时**每题一个 `question-analysis` 并发请求**（40 题≈40 个）；再加笔记、标签、查词状态、翻译。
5. **目录**：`albums` → `albums/{id}/units` 串行，再加 `unit-status`、笔记汇总、搜索索引 manifest（package 有 localStorage 缓存）、标题目录（有缓存）、横幅、权限；窗口获得焦点时还会静默刷新和续期 token。
6. 维护检查、会话续期在启动/恢复焦点时发生（3–10s 超时），网络差时会拖慢首屏 **[推断]**。

---

## 4. preload API（`window.*`）在前端的使用

| 对象.方法 | IPC 通道 | 前端用途 |
|---|---|---|
| `__APP_CONFIG__`（数据） | — | 基址与 apiMode |
| `xxggApp`（数据） | — | 名称、版本号 |
| `xxggShell.platform / isDev` | — | macOS 快捷键差异 |
| `xxggShell.windowAction` | `window:action` | 窗口按钮 |
| `xxggShell.getServiceStatus` | `service-status:read` | 维护检查（`WT()`，与 HTTP 维护检查合用） |
| `xxggShell.setOverlayColor` | `window:set-overlay-color` | 标题栏颜色跟主题 |
| `xxggShell.onSpellingRecall{Close,Reload}Request / onSpellingRecallReplayShortcut` | `spelling-recall:*` | 拼写/听写页拦截关闭和刷新、快捷键重播 |
| `xxggShell.onMenuCommand` | `menu:command` | 菜单命令 |
| `xxggShell.onWechatLoginCallback / getPendingWechatLoginUrl` | `wechat-login:*` | 微信登录深链 `xxgg://wechat-login` |
| `xxggShell.selectResourcePack / inspectResourcePack / listInstalledResourcePacks / forgetInstalledResourcePack / checkResourcePackCoverage / loadLocalExamPayload / inspectLocalPackAsset` | `dialog:select-resource-pack`、`pack:*` | 本地资源包（§2.3）；`inspectLocalPackAsset` 前端**没有调用处** |
| `xxggShell.uploadEntitlementProofObject(Stream) / abortEntitlementProofUpload` | `entitlement-proof:*` | 权限证明上传 |
| `xxggUpdater.*` | `updater:*` | 自动更新状态、检查、下载、安装 |

**走主进程/本地库的只有**：本地资源包读卷（content.db）、更新、权限证明上传、窗口与菜单。**其余所有数据（目录、卷子、音频、交卷、解析、笔记、标签、记录、词汇）都是渲染进程直接 `fetch` 网络。** **[事实]**

---

## 5. 用户数据存在哪

| 数据 | 位置 | 依据 |
|---|---|---|
| 做题记录、成绩、历史、统计 | **服务器**（attempts / results / practice-history / practice-stats） | §1.3 D、G |
| 题目笔记 | **服务器**（question-notes），本地只存未发送草稿 `xxgg.reviewQuestionNote.draft.v2*` | |
| 错题/收藏标签 | **服务器**（question-tags） | |
| 生词批注/收藏、听力生词本、拼写错词 | **服务器**（review-dictionary、listening/vocabulary、spelling-recall/wrong-words） | |
| 考试中高亮、笔记、书签 | 作答中存 **localStorage**，交卷时随 `annotationSnapshot`、`bookmarked` 上传服务器 | `useExamTimerLifecycle` |
| 未交卷进度（答案、计时、当前 Part） | **localStorage**（`xxgg_exam_unsent_changes:v1:…`、按账号区分的进度键；还有 `xxgg_attempt_annotation_unarchived:v1:…`） | `useExamTimerLifecycle @~110` |
| 写作正文草稿 | **localStorage**（同上机制；服务器 draft 接口没被调用） | |
| 界面偏好 | localStorage：`xxgg.catalog.themePalette`、`xxgg.exam.textScale`、`xxgg.examImageResize`、`spelling-recall:playbackRate`、`xxgg.clientInfo.attentionDismissed`、`xxgg.updater.lastSeenVersion`、`app_version` | |
| 搜索索引、标题目录缓存 | localStorage | §1.3 C |
| 科普视频进度 | 服务器 | |

前端没有用 IndexedDB、Cache Storage 或 Service Worker。**[事实]**（grep 无结果）

---

## 6. 登录与鉴权

- **[事实]** token 存 `localStorage.token`，用户对象存 `localStorage.user`（`index @112296`，函数 `Bl()`）；登录响应里 token 字段可以是 `token|accessToken|studentToken`。
- 每个请求带**自定义头 `token: <token>`**（不是 `Authorization`），`credentials:"omit"`（不带 cookie），`mode:"cors"`。
- 过期判定：HTTP 401/403 或业务 code `401/403/10401/10403` → 清 token、派发 `xxgg-auth-expired` 事件、弹登录。
- 续期：`POST /user-auth/v1/session/renew`，有冷却时间（见 §1.3 A）；带"身份代次"（`Yn()/xn()`）防并发串号，响应晚到会被丢弃（`AUTH_RESPONSE_SUPERSEDED` 时 GET 重试一次）。
- 登录方式：邮箱验证码（主）、微信扫码（深链）；密码登录与注册接口在白名单里但没有 UI 调用。
- 目录、卷面（St 里的 `getUnitExam` 标了 `skipAuth` 但没被调用；实际调用 `/exam` 的 examDataService 会带 token）、专辑、运行模式、引导音频等都允许匿名；交卷、记录、笔记等需要登录。**[推断：服务器对匿名用户的卷面内容是否有限制，未知]**

---

## 7. 未知 / 需要别的报告或抓包确认

- `/exam`、`/review`、`required-parts`、`guidance-audios` 的**真实返回样本**（字段全集、是否含答案、音频 URL 的域名和形式）——静态只能推断。
- 音频服务器是否支持 Range 和缓存头；单个文件的大小。
- 主进程 `pack:` 协议、`content.db` 表结构、`.xxpack` 格式 → A 报告。
- `runtime-mode` 在线上现在返回什么（如果一直是 `online`，本地包路径从来不会被用到）。
- 判断题（TFNG）在数据里的具体 `type` 值。
