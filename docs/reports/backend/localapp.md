# 报告 L：本地后端 + app 改造（第 1 轮 2026-12-06 晚；第 2 轮深夜；第 3 轮“题包”）

## 第 3 轮：题包（.ieltspack）

结论：格式 v1、工具、后端安装/合并/启停/删除、导入菜单都做好了。用当时 data/（620 套卷面、4 份答案、421 个媒体 2.6 GB）打的整包，在断网环境下**全新用户目录 → 导入 → 2593 个内容接口与回放模式逐一比对：0 差异**（只有导出账号自己的 4 个进度字段不同，题包按设计不带用户状态）；同样作答的阅读 5/13、听力 5/10，两种来源的 review 逐字段一致。改一个字节的坏包导入被拒绝（指出具体哪个文件校验失败），不留残余、原内容不受影响。

| 项 | 做法 / 结果 |
|---|---|
| 格式文档 | `localapp/pack/SCHEMA.md`：容器约定、manifest、content/ 各文件结构与示例、answers/、`media:<host>/<path>` 媒体引用、不含用户状态、多包合并规则、版本演进规则 |
| 规范化 | 去掉信封和导出 key 哈希，文件名即 id；目录行/题目上的个人进度与作答字段去掉（后端按原版默认值补回）；答案单独放 `answers/`，同时给出 `rightAnswer`（原始 `|` 写法）和 `acceptedAnswers[]`；媒体地址统一成 `media:` 引用（含 HTML 里的地址），只收被引用且已下载的文件，缺的计入 `counts.mediaMissing` |
| zip | 自写流式读写（`pack/zip.js`，无依赖）：写入时边写边算 CRC32/SHA-256、定位回填文件头；ZIP64；读取按中央目录流式解出并校验 CRC。4.4 GB 单文件 + 其后条目的 ZIP64 测试通过（峰值内存 140 MB，Python zipfile 和 unzip 都能读） |
| 工具 | `node localapp/pack/cli.mjs build|inspect|verify`。整包 build 26 s（2.6 GB，峰值 570 MB，主要是内容 JSON）；verify 2.6 GB 约 20 s、164 MB；`--album` 拆包：Z家阅读12月高频 1.3 MB（82 套卷面，题图未下载）、D家听力全年高频 2.8 GB |
| 后端 | 新增 `pack/store.js`（PackStore）：读 `userData/packs/registry.json`，合并所有启用包的索引，按原版接口路径还原返回；`localBackend.js` 改为“有启用的题包就用题包，否则用 data/responses 回放”。目录进度叠加、判分、组卷、拼写、听写、解析、媒体（含 Range）都走同一套内容接口 |
| 管理接口 | `GET /local/packs`（列表+当前内容来源）、`POST /local/packs/import {path}`（串行；先解到临时目录逐个核对 sha256，全部通过才换入，同 packId 覆盖升级）、`PUT /local/packs/{id} {enabled}`、`DELETE /local/packs/{id}`（删目录）。实测：两个专辑包同时启用→目录出现两个专辑；停用一个→只剩一个；删除→目录被删；全部停用→回到回放模式 |
| 菜单 | `index.js`：Mac 菜单“文件 → 导入题包…（⌘O）”→ 文件对话框（只认 .ieltspack）→ 调后端导入 → 成功提示并刷新窗口 / 失败提示原因。Linux/Windows 原版本来就不设菜单，所以这条只能在 Mac 上验证（Linux 上用同一个导入函数的 HTTP 接口测过） |
| 回归 | 模拟打包版、不带随包数据、全新用户目录：导入两个专辑包 → 做阅读（5 对）、听力（5 对，音频从包内媒体播放）→ 解析页正常（`r5-01`~`r5-06`）。网络记录只有 127.0.0.1:28080、file://、blob: |
| 比对脚本 | `localapp/scripts/compare-pack.mjs`（结果 `run-linux/pack-compare.json`） |

已知/待办：
- `articleJson` 在 v1 里保持原版的“字符串化 JSON”（保证与原版逐字一致），新前端需要 `JSON.parse`；如要改成对象，按 SCHEMA.md 第 7 节升版本。
- 线上导出时账号已登录，原始目录行带了该账号的进度（如“已完成”“结果 id”）；题包不带这些，应用里从零开始，这是有意的。
- 全量数据到齐后：`node localapp/pack/cli.mjs build ./data --out <x>.ieltspack --id jfxz-all`，再 `verify`；Mac 版可以用 `build-mac.sh --no-data` 出 app、题包单独分发（或继续用随包 local-data 回放，两者兼容）。
- 产物：`localapp/dist-packs/jfxz-all-test.ieltspack`（2.6 GB，部分媒体，测试用）、`album-2061451478900510721.ieltspack`（1.3 MB）。

---


## 0. 结论

- 第 2 轮 6 项：改名独立 ✅；未判分显示 ✅（原版前端最小改动）；判分对齐线上 review ✅（试点 2 套空卷逐字段比对 **0 差异**，除 id/时间/userId）；组卷本地实现 ✅（听力 4 篇组卷 → 做题 → 交卷 → 整套解析跑通；阅读因 P2/P3 卷面还没导出暂不能组卷）；数据随包 + `build-mac.sh`/`finalize-mac.sh` ✅（Linux 部分已跑通，带当时 282 MB 数据打出 316 MB payload，并用产物在 Linux 上模拟“打包版”运行）；真实数据断网回归阅读/听力/写作/拼写 ✅。
- 按主会话补充（前端将整体重写，后端以与线上同构为主）还补了：`listening/vocabulary/availability`、听写整套流程（rounds/answers/prompted-answers）、`part-keyword-search/package`、回放里 `viewer:"anonymous"` 统一改成已登录、统计“共做 N 题”不再依赖答案。听写页不再显示“去登录”。
- 全程在 `unshare -rn` 断网命名空间里跑（只有 lo），渲染进程请求只有 `127.0.0.1:28080`、`file://`、`blob:`，没有任何发往 9fnnn.com / jingying.vip / xx-gg.com / aliyuncs.com 的请求。

## 1. 目录与脚本

| 路径 | 内容 |
|---|---|
| `localapp/app/` | 改造版源码（底稿 `mac/asar`，保留 universal `better_sqlite3.node`） |
| `localapp/app/dist-electron/main/localBackend.js` | 本地后端（约 1270 行，86 条本地路由） |
| `localapp/app/dist/localapp.css` | 新增样式（未判分灰色） |
| `localapp/scripts/build-mac.sh` | **Linux 上**打 `app.asar`（better-sqlite3 整目录 unpacked，校验 .node 是 Mach-O universal）、算 ElectronAsarIntegrity、rsync 随包数据、拷 finalize 脚本、写 MANIFEST → `localapp/dist-mac/payload/` |
| `localapp/scripts/finalize-mac.sh` | **Mac 上**唯一要跑的脚本（见 §5） |
| `localapp/scripts/prepare-linux-packed.sh` | 用 payload 在 Linux 上拼一个“打包版”：Electron 可执行改名（`app.isPackaged=true`）+ `resources/app.asar` + `resources/local-data` |
| `localapp/scripts/restart-packed.sh` | 重打 asar → 模拟打包版 → 断网启动 |
| `localapp/scripts/compare-review.mjs` | 本地交空卷 → 本地 review 与线上 review 逐字段比对（§3.2） |
| `localapp/scripts/run-offline.sh` / `start.sh` / `stop.sh` / `cdp.mjs` / `dnd.js` | 断网启动（`systemd-run MemoryMax=6G` + `unshare -rn` + headless）、按 PID 关闭、CDP 驱动 |
| `localapp/screens/` | `real-*`/`fx-*` 第 1 轮；`r2-*`、`r3-*` 第 2 轮 |
| `localapp/run-linux/` | 运行副本、各轮 userData、网络记录、`review-diff.json` |

## 2. 改了哪些文件（都带 `localapp:` 注释）

第 1 轮（不变，略述）：`index.js` 关更新/维护/权益上传/powershell、强制本地基址、ready 时启动后端；preload 固定本地配置 + 自动登录；`ExamReviewPage` 本地也开查词；精听 mock 音频地址。

第 2 轮新增：
- **改名独立**
  - `package.json`：`name: xxgg-ielts-local`，`productName: 九分学长雅思·本地版`。
  - `index.js` L1980 `Jt`（app 名）→ 本地版；**L1997 userData 目录 `xxgg-electron` → `xxgg-ielts-local`**（原版是硬编码，不随 productName 变；实测 Linux 下落在 `$XDG_CONFIG_HOME/xxgg-ielts-local`，Mac 上会是 `~/Library/Application Support/xxgg-ielts-local`）；L2151 `Fo()` 不再注册 `xxgg://` 深链（不和原版抢协议）；L2427 关于框名称。
  - preload：`xxggApp.name/productName` 改为本地版；`dist/index.html` 标题改为本地版。
  - Mac 端 `CFBundleIdentifier=com.local.jfxz.ielts`、`CFBundleName/DisplayName` 由 finalize 脚本改（§5）。
- **未判分**（没有标准答案的题：review 里 `state=null`、`rightAnswer=null`）
  - `ExamReviewPage-an-1413z.js`：`Mv()` 读 review 时给每题加 `ungraded`（state 为空）；对/错计数 `ss()`、`Us()` 跳过未判分并多返回 `ungraded` 数；题号条 `i()`（错）排除未判分、`y()`/题号按钮加 `ungraded` 类；标题追加“（N 题未判分）”；解析面板“答案”行在未判分时显示“未判分（暂无标准答案）”（同时保留写笔记/标签按钮）。
  - `TextPanel-1hy-oO4e.js`：段落标题题的“错”样式和“显示正确答案”提示排除未判分，加 `heading-dropzone-row--ungraded`。
  - `examDataService-XKsk4pIV.js`：选择题/配对/填空/拖放各题型的 `wrong` 判断排除未判分，填空框和拖放格加 `ungraded` 类（并在重绘时移除）。
  - `dist/localapp.css`（新文件，`index.html` 引入）：`.ungraded` 灰色。
  - 第 1 轮“（暂无标准答案，未判分）”占位写进 rightAnswer 的做法已去掉，后端现在和线上一样给 `null`。
- 后端：`localBackend.js` 判分/解析/组卷/拼写/数据目录（§3、§4）。

## 3. 本地后端

### 3.1 数据目录与回放
- 数据目录优先级：**① `process.resourcesPath/local-data`（随包，需含 `responses/index.jsonl`）② `XXGG_LOCAL_DATA_DIR` ③ `userData/local-data`**（`resolveDataDir()`）。模拟打包版实测读到 `run-linux/packed/resources/local-data`。
- 回放 key 与 `exporter/lib/core.mjs` 一致；近似匹配只放过无关参数，不同游标/unitIds 不顶替；外网 URL 一律改写到 `/media/<host>/<path>`；`/media` 支持 Range。
- 信封改成和线上一样：`{"code":"200","data":…,"msg":"OK"}`（code 是字符串）。

### 3.2 判分与 review（对齐线上）
- 答案来源：`data/answers/<unitId>.json`，按 E 的格式读 `questions{<questionId>:{qNumber,rightAnswer,…}}`（兼容旧测试格式）。没有文件就不判分。
- 交卷 `POST attempts` 返回 `{annotationSnapshot, attemptId, resultId}`（与线上相同）。
- `GET results/{id}/review` 与线上同结构：`annotationSnapshot`、`attempt{accuracy,channel,correctCount,correctness,createdAt,details[],elapsedSeconds,id,parts[],result,status,submittedAt,timerDurationMinutes,timerMode,timerStartedAt,totalCount,unitId,userId}`、`correctness`、`details[]{attemptId,bookmarked,id,partId,qNumber,questionGroupId,questionId,rightAnswer,score,state,type,unitId,userAnswer}`、`noteQuestionIds`（本卷全部题 id）、`noteScope:"attempt"`、`parts`（卷面 + 每题 `bookmarked/rightAnswer/state/userAnswer`）、`result{channel,unitId}`、`unit`（卷面顶层 + `titleZh` + parts 摘要，`partRole:"primary"`、`partLabelOverride:null`、`displayOrder`）。时间格式 `YYYY-MM-DD HH:mm:ss`。
- **比对**（`scripts/compare-review.mjs`，结果 `run-linux/review-diff.json`）：按 E 的 `answers.mjs` 同样方式本地交空卷，和 E 在线上交空卷拿到的 review 逐字段比，忽略 `id/attemptId/resultId/userId/createdAt/submittedAt`。第一次比出 5 处差异，已全部修掉：信封 `code` 数字→字符串、`msg` "ok"→"OK"、`noteQuestionIds` 线上是全部题 id（我原来给空）、`unit.titleZh` 线上为 null（我原来从目录补了中文名）、交卷响应的 `annotationSnapshot` 线上没有 `source`。**现在两套都是 0 差异。**
- 只有一处有意偏离：`attempt.totalCount` 本地只数**有答案的题**（线上空卷时 = 题数，两套都有全部答案所以比对一致）；没有答案时为 0，组卷整套的“错题数”（前端用 totalCount−correctCount）才不会把未判分题算成错。
- 判分规则（**线上真实判分规则无法核对**：E 只交过空卷，线上 state 全是 "0"；以下是本地规则）：
  - 线上答案用 `|` 分隔多个可接受写法（如 `1 November|November 1|1st November|November 1st`），任一匹配即对。
  - 不区分大小写、合并多余空格、去掉首尾标点（`Balcony.` = `balcony`），全角转半角；`T/F/NG/Y/N` 等同 `TRUE/FALSE/NOT GIVEN/YES/NO`。
  - **单复数、冠词不放宽**（`double`≠`doubles`、`the station`≠`station`），按雅思阅卷标准从严。
  - 多选题（同组多题，如 Choose TWO）答案不分顺序，同一选项只算一次。
  - 实测（真实答案）：`354 forest`✓、` 07817983602 `✓、`DENTIST`✓、`november 1`✓、`Balcony.`✓、`furnished`✗、`double`✗、`gardens`✗、`the station`✗ → 6/10。
- 有答案时 `state "1"/"0"`、`score 1/0`；没答案时 `state/rightAnswer/score` 都是 `null`，前端显示未判分。

### 3.3 组卷（mixed-practice）
- `POST compose`：阅读 P1–P3、听力 P1–P4，每个槽位从**本地有卷面数据**的单元里挑（目录行的 `mixedSlot`、`mixedSelectable`、`lockedForOrdinaryUsers`）；支持 `onlyUndone`、`excludePartIds`（重新组合）、`difficulty`（按目录平均正确率分三档）、`seed`；凑不齐返回 `MIXED_PRACTICE_NOT_ENOUGH_PARTS`。
- `POST manual-compositions`（自主组卷）：按 `selections[{albumId,unitId,partId}]` 组；无效项返回 `invalidSelections`。
- `GET compositions/{id}/exam`：各单元卷面拼成整套，带 `originalUnitId/originalParents/sessionType:"mixed"`。
- `POST compositions/{id}/attempts`：按原单元**拆成普通作答**保存（目录进度、历史、单篇解析都复用），返回 `{compositionId, status:"submitted", children[{partId,resultId,originalUnitId,annotationSnapshot}]}`——前端会逐个 child 核对批注快照、并要求 `status==="submitted"`，这两点第一次没给导致“提交失败”，已修。
- `GET compositions/{id}/review`：拼各单元 review 的 `parts/details`，`children[]` 带 `attempt/accuracy/attemptResolution:"pinned"/noteScope/noteQuestionIds`，前端“整套/单篇”切换可用。
- 线上组卷接口的真实返回没有样本（要登录），结构是按前端读取的字段推的。

### 3.4 拼写（spelling-recall）与听写（vocabulary-dictation）
- 改成按前端 `I1/Ra()/C1()` 的结构实现：开始（有未完成的就 `resumed`）、逐题作答（重复提交返回 `duplicate`）、结束（`status:"submitted"`）、解析（`unansweredNumbers/Items`）。题目来自回放的 `spelling-recall/units/{id}`，标准写法来自 `…/view?mode=study` 的 `acceptedAnswers/answerWord`；拼错一个字母标 `near`（近正）。错词进 `spelling-wrong-words`；历史记录里拼写走 `spelling_recall_attempt` 目标。
- 实测（真实数据 Choir Celebration）：`anniversary`、`80`（可接受 `80|eighty`）、`9th April`（可接受 4 种写法）都判对，`/view?mode=study` 的 `acceptedAnswers` 直接当标准答案。
- 听写按前端 `nu()/Pu()` 实现：`POST rounds`（同组有未完成的轮次就续上）、`GET rounds/{id}`、`POST rounds/{id}/answers` 和 `prompted-answers`；词来自回放的 `listening/vocabulary` 全部分页（`acceptedAnswers`、`answerAudioUrl`），分组键 `regular:<首字母>` 或 category（`identifier_string/name_spelling/numeric_value`）。组内顺序线上未知，本地按字母排；`promptProtocol` 用 0（非实时题面）。错词本（wrong-rounds）仍是通用实现。
- `listening/vocabulary/availability` 返回 `{available, version=snapshotVersion, viewer:"authenticated"}`（前端要求 version 与词表快照一致）。
- `part-keyword-search/package`：有回放就回放，否则读 manifest 里 `packageUrl` 对应的本地媒体文件；两者都没有返回 40404（E 尚未下载该 JSON，搜索仍不可用）。
- 写作题图：响应里的 `assets[].url` 已改写到本地 `/media/static.9fnnn.com/practice/group/…`（实测请求都打到本机），目前 404 是因为 E 的媒体还没下到；页面上露出的 `practice/group/…jpg` 是 `<img>` 的 alt 文字，不是未改写的地址。

### 3.5 其他（第 1 轮已有，未变）
登录类、runtime-mode、维护、权益、笔记（按作答范围）、标签、生词批注、写作交卷/解析、统计/历史/日历、目录进度叠加、科普进度。

## 4. 回归（真实数据，断网，模拟打包版）

运行方式：`build-mac.sh --no-data` → `prepare-linux-packed.sh <data>` → `LOCALAPP_PACKED=1 start.sh`（数据从 `resources/local-data` 读，userData 为 `xxgg-ielts-local`）。窗口标题和 `xxggApp` 均为“九分学长雅思·本地版”。数据为 E 全量导出进行中的快照（回归时约 770–1300 条响应，71+ 套卷面，试点 2 套有答案）。

| 流程 | 结果 | 截图 |
|---|---|---|
| 首页/目录 | 正常 | `r2-01-home`、`r3-01-home` |
| 阅读（有答案）做题→交卷→解析 | 判对 3 题（9/10/12）、其余判错，题号条红绿正确 | `r2-02-reading-review-graded` |
| 听力（有答案）作答（含大小写/空格/句点/多写法）→播放→交卷→解析 | 5 对 5 错，与规则一致；音频本地播放 | `r3-02-listening-playing`、`r3-03-listening-review-graded` |
| 听力（无答案）解析 | 标题“（10 题未判分）”，计数 ✓0/✗0，题号灰色，答案行“未判分（暂无标准答案）” | `r2-03-ungraded-review` |
| 写作（真实题 Household Spending）写→交→解析 | 正常，耗时 10 秒；题图还没下载（E 的媒体在后面），显示为破图 | `r2-05`、`r2-06` |
| 组卷（听力随机 4 篇）→做题→交卷→整套解析 | 正常；“40 题未判分”，整套计数 ✓0 | `r2-07`~`r2-12` |
| 组卷（阅读） | 现有数据只有 P1 有卷面，返回“不足以组卷”（符合预期） | — |
| 拼写（Choir Celebration）开始→听→写 3 题→退出 | 3/3 判对；记录、解析接口结构正确；单词音频还没下载，需先点一次播放才能作答（前端要求） | `r4-01`~`r4-05` |
| 听写（常规 A 组） | 不再显示“去登录”；开始 0/60 → 作答 2 题（判错显示可接受写法） | `r4-06-dictation`、`r4-08-dictation-answered` |

断网结论：三次第 2 轮运行的网络记录同第 1 轮，只有本机三类地址；媒体缺失时请求的是 `127.0.0.1:28080/media/static.9fnnn.com/…`（本地 404），不会回落到外网。

## 5. Mac 打包

`scripts/build-mac.sh [--data <dir>|--no-data]`（Linux 已跑通）：
1. 检查 `app/` 里 `better_sqlite3.node` 是 Mach-O universal、package.json 已改名、主进程语法；
2. `@electron/asar 4.3.4 pack … --unpack-dir node_modules/better-sqlite3-multiple-ciphers`（与原版一致）；
3. 算 asar 头部 sha256 写 `asar-integrity.txt`（本次 `aeea647c…`，随代码变化）；
4. rsync 数据到 `payload/local-data`（排除 `answers/_submissions.jsonl` 账本）；
5. 拷 `finalize-mac.sh`，写 `MANIFEST.sha256`。
带数据跑过一次（当时数据 44 MB，payload 82 MB）；全量数据约 4–5 GB，打包时间主要是 rsync。

`finalize-mac.sh <原版.dmg|原版.app> [输出目录]`（只用 macOS 自带工具，未在 Mac 上跑过）：ditto 拷出原版 → 换 `app.asar(+unpacked)` → 删 `app-update.yml` → 放 `Resources/local-data` → PlistBuddy 改 `CFBundleIdentifier=com.local.jfxz.ielts`、`CFBundleName/DisplayName=九分学长雅思·本地版`、删 `CFBundleURLTypes`、写 `ElectronAsarIntegrity` → 删 `_CodeSignature` 与 `CodeResources`（公证票据）→ `xattr -cr` → `codesign --force --deep -s -` → `codesign --verify --deep --strict`。输出 `~Applications/九分学长雅思·本地版.app`，可与原版并存（不同 bundle id、不同 userData、不抢深链）。
待 Mac 验证：主可执行文件和 Helper 名没改（仍是“九分学长考雅机考平台”），Electron 按可执行名找 Helper，所以只改显示名应当可行；首次打开需右键→打开。

## 6. 还缺什么 / 已知问题

1. 拼写/听写的单词、句子音频还没下载（E 的媒体在后面），回归时音频播放失败；判分和接口流程已验证。拼写“退出”时前端不调用 finish，轮次保持 in_progress 下次续上（与前端设计一致）。
2. 判分规则只与线上**结构**对齐，线上**规则**（单复数、拼写容错等）没有非空交卷样本无法核对；如需核对，需要用账号交几份有答案的卷（会在账号留记录，需用户同意）。
3. 组卷返回结构没有线上样本，按前端字段推出；阅读组卷待阅读卷面导出后再测。
4. 听写错词本（wrong-rounds）仍是通用实现；查词词典无数据；搜索包等 E 下载 `catalog-part-search/v3/*.json`。
7. 审查报告 A8（“只有机经/只有背景”两个专辑点开要上外网飞书）没有在后端过滤，留给新前端处理。
5. 测试里阅读“段落标题”拖放偶尔没进答案（CDP 合成拖放的问题，第 1 轮同一操作成功过），不影响结论。
6. 图片/音频媒体要等 E 下载完；目前缺失的媒体显示为破图/“重试”，均为本地 404。
