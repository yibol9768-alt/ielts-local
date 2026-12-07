# 报告 A：主进程与 preload 静态分析（v0.9.23-rc.2）

分析日期：2026-12-06。只做了静态阅读，没有运行应用，也没有访问任何 9fnnn.com、jingying.vip 或 xx-gg.com 地址。

分析对象：
- `asar/dist-electron/main/index.js`（2485 行，下文写作 **M:行号**）
- `asar/dist-electron/preload/index.cjs`（只有 1 行的压缩文件，下文写作 **P**，按函数名定位）
- `asar/package.json`、`win/app/resources/app-update.yml`、`win/app/九分学长考雅机考平台.exe`（只读了其中的 fuse 字节）

标记说明：**[事实]** 表示代码里直接看到的；**[推断]** 表示根据代码推出来、但没有运行验证的；**[未知]** 表示要看前端报告或运行时才能确定的。

---

## 0. 结论速览

1. **[事实] 应用已经自带一套完整的“本地资源包”通道。** 用户导入 `.xxpack` 文件（本质是 zip，内含 `manifest.json`、`content.db`、`assets/`、`export-report.md`）。主进程用只读方式打开 `content.db` 读出整套题目，返回给前端的数据结构就是考试页要的格式；音频、图片通过自定义协议 `pack://` 从本地文件提供（M:164-977、M:2433）。前端已经在调用这条通道（`loadLocalPackData` → `xxggShell.loadLocalExamPayload`）。**改成纯本地最省事的做法，是自己生成 `.xxpack`。**
2. **[事实] `.xxpack` 没有签名，只校验 SHA-256，而且校验值写在包自己的 manifest 里。** `packageSha256` 可以留空，留空就跳过（M:189-191）。`content.db` 和资源文件的哈希同样以 manifest 和 `content_asset.sha256` 为准，这些字段留空也会跳过（M:192-194、M:493-495）。`content.db` 是**明文 SQLite**，打开时没有设置 key（M:355、M:469、M:616）。
3. **[事实] 所谓“加密 SQLite”实际上只用在一个启动自检里。** 每次启动都会运行 `Sn()`（M:2468），往 `userData/_poc.db` 写一行 `hello` 再读回来，同时验证错误的 key 会被拒绝。这个库不存放任何业务数据。key 是硬编码的测试串，在 **M:136**（变量 `it`），**M:144/146** 用到它。
4. **[事实] 主进程本身不做登录鉴权**：不带 token，也没有设备绑定、证书固定或请求签名。主进程发起的联网请求只有四类：维护状态、更新策略、electron-updater、往阿里云 OSS 上传“权益证明”。登录和取题都在前端（见报告 B）。
5. **[事实] 环境地址可以用环境变量整体改写，打包版也生效**：`XXGG_API_MODE`、`XXGG_PRACTICE_API_BASE_URL`、`XXGG_USER_AUTH_API_BASE_URL`、`XXGG_API_BASE_URL`、`XXGG_UPDATE_FEED_URL`；另有 `VITE_DEV_SERVER_URL`（M:1973、M:2104-2110、P、M:1245）。所以可以在本机起一个假后端，不改包就把全部 API 指过去。
6. **[事实] 有两处硬依赖或平台限制。** 一是导入 `.xxpack` 时用 `powershell.exe` 解压（M:327-353），**在 Mac 上必然失败**。二是“这一套卷子需要哪些 Part”（`requiredParts`）由前端 `getUnitRequiredParts(unitId)` 提供，[推断] 它来自服务端接口。

---

## 1. 窗口怎么加载前端

- **[事实] 用的是 `loadFile`，没有走自定义 https 域名。** 主窗口创建函数 `ze()` 在 M:2348-2384。
  - `It = path.join(__dirname, "..", "..", "dist", "index.html")`（M:1973），也就是 asar 内的 `dist/index.html`，以 `file://` 方式加载（M:2379）。
  - 如果设置了环境变量 `VITE_DEV_SERVER_URL`，就改成 `loadURL(该地址)` 并自动打开 DevTools（M:2377-2378）。**这里没有判断是否为打包版**，所以打包版同样生效。[推断] 可以借这个入口让窗口加载本机起的任意前端。
  - webPreferences：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: false`，preload 用 `dist-electron/preload/index.cjs`（M:2139-2147、M:2370-2375）。
- **[事实] `https://xxgg.local` 只出现在 macOS 菜单“帮助 → 查看项目主页”里**，作用是 `shell.openExternal("https://xxgg.local")`（M:2336-2339）。主进程没有为它调用 `protocol.handle`，前端 `asar/dist` 里也搜不到 `xxgg.local`。[推断] 它只是个占位链接，**和加载前端无关**。
- **[事实] 应用注册了两个自定义协议：**
  1. **`pack://`**：`protocol.registerSchemesAsPrivileged`，权限为 standard/secure/supportFetchAPI/stream（M:935-945）；`protocol.handle("pack", …)` 在 M:946-977，启动时由 `gr()` 注册（M:2468）。
     - URL 格式：`pack://<packCode>/<releaseId>/assets/<relKey>`，由 `vt()` 生成（M:429-435），由 `Vn()` 解析（M:447-455）。
     - 解析流程：在 `registry.json` 里找到已安装的包 → 打开它的 `content.db` 查 `content_asset` 中对应 `rel_key` 的那一行 → 读出 `unpacked/<sha>/assets/<relKey>` → 校验 sha256 → 返回 200，带 `content-type` 和 `x-xxgg-*` 响应头（M:484-508、M:949-962）。
     - 没找到时回退到 `resources/_poc_assets/<path>`（M:929-933、M:969-975）。安装目录里没有 `_poc_assets`，[推断] 这是开发期的残留。
     - [注意] 处理函数一次把整个文件读进内存（`readFileSync`，M:951）再返回，**不支持 Range 请求**。[推断] 长音频拖动进度条可能受影响，要看前端怎么播放。
  2. **`xxgg://`**：系统级深链接，用于微信登录回调（M:1973 `He="xxgg"`、M:2111-2138）。`xxgg://wechat-login?...` 通过 `second-instance` 或 `open-url` 转给渲染进程（事件 `wechat-login:callback`）。

---

## 2. IPC 与 preload 暴露的 API

### 2.1 preload 暴露给前端的全局对象（P）

| 全局对象 | 成员 | 对应 IPC / 作用 |
|---|---|---|
| `window.xxggApp` | `name`、`productName`、`packageName`、`version` | 静态常量：xxgg-ielts / 九分学长考雅机考平台 / 0.9.23-rc.2 |
| `window.__APP_CONFIG__` | `apiBaseUrl`、`practiceApiBaseUrl`、`userAuthApiBaseUrl`、`apiMode`、`env:"production"` | 依次取环境变量 `XXGG_API_BASE_URL`、`XXGG_PRACTICE_API_BASE_URL`、`XXGG_USER_AUTH_API_BASE_URL`、`XXGG_API_MODE`；没设置时按模式取默认值（见第 6 节） |
| `window.xxggShell` | `platform`、`isDev:false` | 常量 |
| | `windowAction(action)` | `invoke window:action` |
| | `getServiceStatus()` | `invoke service-status:read`（维护状态） |
| | `setOverlayColor({color,symbolColor})` | `invoke window:set-overlay-color` |
| | `onSpellingRecallCloseRequest(cb)` / `onSpellingRecallReloadRequest(cb)` / `onSpellingRecallReplayShortcut(cb)` | 拼写默写页拦截关窗、刷新和 Ctrl/Cmd+R；`send spelling-recall:*-guard / *-result`，监听 `spelling-recall:*-request` |
| | `onMenuCommand(cb)` | 监听 `menu:command`（nav-back / nav-forward） |
| | `onWechatLoginCallback(cb)` / `getPendingWechatLoginUrl()` | 监听 `wechat-login:callback`；`invoke wechat-login:get-pending-url` |
| | `selectResourcePack()` | `invoke dialog:select-resource-pack` |
| | `inspectResourcePack(path)` | `invoke pack:inspect-import`（导入 .xxpack） |
| | `listInstalledResourcePacks()` | `invoke pack:list-installed` |
| | `forgetInstalledResourcePack(id)` | `invoke pack:forget-installed` |
| | `checkResourcePackCoverage(req)` | `invoke pack:check-coverage` |
| | `loadLocalExamPayload(req)` | `invoke pack:load-local-exam-payload` |
| | `inspectLocalPackAsset(req)` | `invoke pack:inspect-local-asset` |
| | `uploadEntitlementProofObject(req)` | `invoke entitlement-proof:upload` |
| | `uploadEntitlementProofObjectStream(req, onProgress)` | `invoke entitlement-proof:upload-stream`，同时监听 `entitlement-proof:progress` |
| | `abortEntitlementProofUpload(req)` | `invoke entitlement-proof:upload-abort` |
| `window.xxggUpdater` | `getState` / `check(opts)` / `download` / `cancelDownload` / `refreshPolicy` / `openUpdateNotes` / `installAndRestart` / `copyDiagnostic` / `onEvent(cb)` | `updater:get-state`、`updater:check`、`updater:download`、`updater:cancel-download`、`updater:refresh-policy`、`updater:open-notes`、`updater:install`、`updater:copy-diagnostic`；事件 `updater:event` |

### 2.2 主进程处理器（全部列出）

| 通道 | 位置 | 参数 → 行为 |
|---|---|---|
| `wechat-login:get-pending-url` | M:2386-2389 | 返回并清空暂存的深链接 URL |
| `window:action` | M:2389-2418 | `minimize`、`toggle-maximize`、`close`、`reload`（受拼写页拦截控制）、`toggle-devtools`（只在开发版生效）、`show-about` |
| `window:set-overlay-color` | M:2419-2432 | `{color, symbolColor}` → 设置 Windows 标题栏覆盖层的颜色 |
| `pack:inspect-import` | M:2433 → `bn()` M:176-245 | 参数是文件路径，为空时弹出选择框 → 解压、校验、登记到 registry.json，返回 manifest、行数统计和 parts |
| `pack:list-installed` | M:2433 → `be()` M:246 | 返回 registry.json 里的 `packs` |
| `pack:forget-installed` | M:2433 → `Pn()` M:249-252 | 参数是包 id → 从 registry 删除这一项（不删除已解压的文件） |
| `pack:check-coverage` | M:2433 → `On()` M:253-272 | 参数 `requiredParts[{partCode,partVersion,contentHash}]` → 逐项给出 covered、missing、versionMismatch 或 hashMismatch |
| `pack:load-local-exam-payload` | M:2433 → `Hn()` M:567-598 | 参数 `{unitId, unit:{id,title,channel,...}, requiredParts}` → 从 content.db 组装整套考试数据，返回 `{ok, source:"local-content-db", data:{parts:[...]}, diagnostics}` |
| `pack:inspect-local-asset` | M:2433 → `Bn()` M:436-446 | 参数 `{packCode, releaseId, relKey}` → 列出资源并做哈希校验 |
| `dialog:select-resource-pack` | M:2433-2456 | 弹出文件选择框，只能选 `.xxpack`，返回 `{filePath, name, size}` |
| `service-status:read` | M:2475 | 只接受主窗口主 frame 的调用；返回维护状态（第 4 节） |
| `updater:*`（8 个） | M:1585-1614 | 见第 4 节 |
| `entitlement-proof:upload` / `-upload-stream` / `-upload-abort` | M:1937-1969 | 见第 4 节 |
| `spelling-recall:close-guard` / `close-result` / `reload-guard` / `reload-result` / `replay-guard`（`ipcMain.on`） | M:96-135 | 拼写页拦截关窗、刷新和重播 |

---

## 3. SQLite：一个加密的自检库，加上一个明文内容库

### 3.1 加密库 `_poc.db`：只是自检，不存数据
- **[事实]** 路径：`<userData>/_poc.db`；日志写到 `<userData>/_poc-sqlcipher.log`（M:138）。
- **[事实]** SQLite 启动自检使用源码内固定的测试密钥，同时验证错误密钥会被拒绝（M:136–153）。
- **[事实]** 表结构只有 `hello(msg TEXT NOT NULL)`，写入一行固定文本后再读回（M:144-147）。每次启动都会先删除这个文件（M:142），再由 `whenReady` 里的 `Sn()` 执行一遍（M:2468）。
- **[推断]** 这只是个概念验证（POC），用来确认原生模块的加密功能可用。它**不存卷子缓存，也不存做题记录**。做题记录和登录态如果存在本地，应该在渲染进程的 localStorage 或 IndexedDB 里（见报告 B）。

### 3.2 资源包里的 `content.db`：明文，存的就是卷子本体
- **[事实]** 路径：`<userData>/packs/unpacked/<整包sha256>/content.db`（M:184、M:281-286）。打开方式为 `new Database(path, {readonly:true, fileMustExist:true})`，**没有设置 key**（M:355、M:469、M:616）。[推断] 因此它必须是明文 SQLite。
- **[事实]** 表名映射在 M:164-175。下表的列名来自 M:360-369、M:471-478、M:618-680 里的 SELECT 语句：

| 表 | 用到的列 |
|---|---|
| `content_pack` / `content_pack_part` / `content_schema_meta` | 只做 `COUNT(*)` 统计，表不存在时按 0 计（M:375-382） |
| `content_part` | `id, formal_part_id, part_code, part_version, content_hash, channel, part_no, title, subtitle, description, article, article_json, sort_no` |
| `content_question_group` | `id, formal_group_id, part_code, title, subtitle, type, description, question_range, content_html, display_order` |
| `content_question` | `id, formal_question_id, group_id, part_code, question_number, question, right_answer, type, analysis_text, sentence_index, display_order` |
| `content_option` | `id, formal_option_id, question_id, option_label, option_content, display_order` |
| `content_question_analysis` | `id, formal_analysis_id, question_id, level, question, content, labels_one, labels_two, display_order` |
| `content_part_sentence` | `id, formal_sentence_id, part_code, content, translate, start_time_millis, end_time_millis, breakpoint1_millis, breakpoint2_millis, display_order`（听力原文逐句和时间轴） |
| `content_asset` | `id, formal_asset_id, owner_type, owner_id, formal_owner_id, asset_type, rel_key, mime_type, size_bytes, sha256, required, display_order` |

- **[事实]** 组装规则：
  - Part 的音频取 `content_asset` 中 `owner_id = part_code` 或 `formal_owner_id = formal_part_id`、且 `asset_type = 'audio'` 的第一条。它的 `pack://` URL 同时填进 `audioUrl` 和 `exAudioUrl`（M:672-694）。
  - 题组的 `image` 和 `imageUrl` 固定为空串（M:737-738）。[推断] 图片题需要放进 `content_html`，或者另行处理。
  - 输出字段名见 M:682-702、M:725-797。这些字段名应该和在线接口返回的 JSON 一致，需要报告 B 核对。

### 3.3 `.xxpack` 的格式与校验（自制资源包必须满足的条件）
- **[事实]** 扩展名必须是 `.xxpack`（M:180）。包内必须有 `manifest.json`、`content.db`、`assets/`（必须是目录）和 `export-report.md`（M:164、M:321-326）。
- **[事实]** 解压：`powershell.exe -Command [System.IO.Compression.ZipFile]::ExtractToDirectory(...)`（M:327-353）。[推断] 包是标准 zip。**Mac 和 Linux 上没有 powershell.exe，导入会失败**，要在 Mac 上用必须改这一段。
- **[事实]** 校验：
  - `manifest.packageSha256` 不为空时，必须等于整个 .xxpack 的 sha256（M:189-191）。哈希写在包自己里面、又要等于整包的哈希，[推断] 正常导出时这个字段应该就是空的。
  - `contentDbSha256`（或 `contentDb.sha256`）不为空时，必须等于 content.db 的哈希（M:192-194）。
  - 只抽查 `manifest.assets[0]` 一个资源的哈希，失败也不报错，只在结果里标 `ok:false`（M:383-401）。
  - 读取资源时，如果 `content_asset.sha256` 不为空就必须匹配，否则返回 404（M:493-495）。
  - **没有签名，没有设备或账号绑定，也没有联网校验。**
- **[事实]** manifest 会读取的字段：`manifestVersion, schemaVersion, packId, packCode, packName, releaseId, versionCode|packVersion, versionName, partCount, questionCount, assetCount, packageSha256, contentDbSha256|contentDb.sha256, assets[{relKey,sha256}]`（M:189-236、M:384）。
- **[事实]** 登记表 `<userData>/packs/registry.json` 的格式是 `{version:1, packs:[{id, packCode, packName, releaseId, versionCode, versionName, packageSha256, localPath, unpackedPath, sizeBytes, installedAt, lastLinkedAt, partCount, contentDbRowCounts, parts:[{partCode,partVersion,contentHash}]}]}`（M:195-214、M:287-316）。`packCode`、`releaseId`、`packageSha256` 任何一项相同，都会覆盖旧条目（M:317-320）。
- **[事实]** 选包规则：只有 `part_code`、`part_version`、`content_hash` 三项都和请求完全一致才算命中（M:837-842）。多个包都命中时，取 versionCode 最大的，其次 releaseId 最大，再次 installedAt 最新（M:843-857）。

`userData` 的位置：`app.getPath("appData")/xxgg-electron`（M:1990-1996）。Windows 上是 `%APPDATA%\xxgg-electron`；[推断] Mac 上是 `~/Library/Application Support/xxgg-electron`。打包版不会使用 smoke 测试那套目录隔离（M:46）。

---

## 4. 主进程发起的网络请求

| # | 地址 | 用途 | 鉴权与校验 | 位置 |
|---|---|---|---|---|
| 1 | `https://xxgg-maintenance.jingying.vip/status/v1/maintenance` | 维护公告和停服状态，前端通过 `getServiceStatus()` 拉取 | 不带鉴权（`credentials:"omit"`，只有 `Accept: application/json` 头），4 秒超时，`redirect:"error"`，响应最大 8 KB。返回 JSON 必须满足 `schemaVersion==1`、`environment=="production"`、`active:bool`、`revision`，可选 `notice{title,description,announcementUrl,details,maintenanceWindow}` | M:1616-1729、M:2469-2475 |
| 2 | `{practiceApiBaseUrl}/electron/update-policy?platform=windows-x64\|macos-universal&channel=stable`，默认就是 `https://www.9fnnn.com/api/electron/update-policy?...` | 强制更新策略：`paused`、`minSupportedVersion`、`installVersion`、`notesUrl`、`expiresAt`、`revision` | 不带鉴权，4 秒超时，`redirect:"error"`；**只在打包版启用** | M:1175-1238、M:1586、M:2476-2479 |
| 3 | `https://static.9fnnn.com/electron/stable/`（`latest.yml` / `latest-mac.yml` 和安装包），可以用 `XXGG_UPDATE_FEED_URL` 改写 | electron-updater 自动更新。`autoDownload=false`、`autoInstallOnAppQuit=false`，只在前端调用或策略要求时才检查 | `app-update.yml` 里没有 `publisherName`。[推断] Windows 上不校验安装包的代码签名，只用 latest.yml 里的 sha512 | M:1245、M:1368-1466；`app-update.yml` |
| 4 | `https://*.aliyuncs.com/...`（预签名 PUT 地址） | 上传“权益证明”文件（[推断] 是购买截图之类的凭证）。地址、请求头和文件内容都由前端传进来，主进程只用 `https.request` 发出 PUT，最长 10 分钟，空闲 60 秒超时 | 只允许 https，主机名必须以 `.aliyuncs.com` 结尾。鉴权完全依赖预签名 URL 和前端给的请求头，主进程不额外添加 | M:1730-1969 |
| 5 | `file://resources/_poc_assets/*`（`net.fetch`） | `pack://` 的本地兜底，不联网 | — | M:969-971 |

- **[事实] 维护检查只在线上模式运行。** `ro()` 要求 `apiMode === buildMode("online")`，而且维护地址的主机名必须和 API 主机名不同，否则返回 null，即不检查（M:1633-1643、M:2469-2474）。所以 `XXGG_API_MODE=local` 或 `test` 时，维护检查直接关闭。失败或超时时返回上一次的结果，首次就是 `null`，不会阻止使用（M:1722-1724）。[未知] 前端拿到 `active:true` 后会不会锁住界面，要看报告 B。
- **[事实] 主进程里没有以下内容**：`certificate-error` 或 `setCertificateVerifyProc`（证书固定）、`session.webRequest` 改写请求头、机器码或网卡信息采集、cookie 操作、请求签名（对 M 全文 grep 只命中注释和字符串）。**登录（含微信扫码回调）、token 和取题接口都在渲染进程里。** 主进程只负责转发 `xxgg://wechat-login` 深链接。
- **[事实] 日志只写在本地，不上报**：`<userData>/logs/startup.log`（M:2013-2041，会脱敏 token 和 code）和 `logs/updater-diagnostics.jsonl`（M:1131-1168）。

---

## 5. 可以直接利用的离线能力，以及必须联网的地方

**可以直接利用的**
- **[事实]** 本地资源包通道（第 3.2、3.3 节）可以把整套卷子（题干、选项、答案、解析、原文时间轴、音频）完全从本地读出来，音频走 `pack://`，不联网。
- **[事实]** 前端已经接上了这条通道：`loadLocalPackData` 会依次调用 `getUnitRequiredParts(unitId)` 和 `xxggShell.loadLocalExamPayload(...)`。日志文字为 “Exam data loaded successfully from local content.db”（`asar/dist/assets/` 中 examDataService 相关代码）。同时有 `Od()` 用来检测资源包功能是否可用。
- **[事实]** 维护检查和更新策略在失败时都会静默放行（M:1231-1233、M:1722-1724）。

**必须联网或有平台限制的地方**
1. **[推断，待报告 B 确认]** `requiredParts`（每套卷子需要哪些 partCode、partVersion 和 contentHash）由前端 `getUnitRequiredParts` 取得，很可能调用服务端接口。卷子目录和单元列表也来自服务端。要做到纯本地，必须在前端把这些接口改成本地实现，或者用本地假后端顶替。
2. **[推断]** 登录和权益判断（是否收费、`isCharge`、上传权益证明）都在前端和服务端之间完成，主进程不参与。
3. **[事实]** 导入 `.xxpack` 依赖 `powershell.exe`（M:333-336），在 Mac 上是硬限制。可以直接写 registry.json 绕过，或者修改 `Ln()`。
4. **[事实]** `pack://` 读取时每次都对整个资源文件算 sha256（M:493、M:552-554），而且一次读进内存。资源很大时会慢，可以把 `sha256` 留空来跳过校验。

---

## 6. 环境怎么选，以及可以从哪里覆盖

- **[事实] 主进程 `Ae()`（M:2103-2106）**：`mode = process.env.XXGG_API_MODE || "online"`。值为 `test` 时用 xxgg-test.jingying.vip，`online` 时用 www.9fnnn.com，`local` 时用 `http://localhost:28080`。其他值在打包版里按 online 处理，在开发版里按 local 处理。也就是说，**打包版默认是 online，但设置 `XXGG_API_MODE=local` 就能切到 localhost:28080。**
- **[事实] 主进程 `Uo()`（M:2107-2110）** 在 app ready 时，把选定环境的四个值写进 `process.env`，用的是 `||=`，已经存在的环境变量不会被覆盖。
- **[事实] preload（P，函数 `P()` 和 `__APP_CONFIG__`）** 每一项先取环境变量 `XXGG_API_BASE_URL`、`XXGG_PRACTICE_API_BASE_URL`、`XXGG_USER_AUTH_API_BASE_URL`，没有时再按 `XXGG_API_MODE` 取默认值。preload 自己在没有模式变量时默认 online。
- **因此能覆盖的入口如下：**
  - 环境变量：`XXGG_API_MODE`、`XXGG_API_BASE_URL`（听力和音频，`/api/listen`）、`XXGG_PRACTICE_API_BASE_URL`（练习 API，也决定更新策略的地址）、`XXGG_USER_AUTH_API_BASE_URL`（登录）、`XXGG_UPDATE_FEED_URL`（M:1245）、`VITE_DEV_SERVER_URL`（M:1973，改用 loadURL 加载前端并打开 DevTools）、`XXGG_LOCAL_CDP_PORT` 或 `XXGG_REMOTE_DEBUGGING_PORT`（M:1973、M:2102，打开 Chromium 远程调试端口，**打包版也生效**）。
  - 没有命令行参数解析，也没有读取配置文件来决定环境（`argv` 只用于深链接识别，M:2042-2048、M:2120-2122）。
  - 更新策略只接受 https，或者 local 模式下的 http://localhost（M:1182-1183）。所以在 local 模式下，本地假后端可以顺带提供 `/api/electron/update-policy`，也可以什么都不返回（失败就放行）。
- **[事实，来自 exe 的 fuse 字节] Electron 41.3.0** 的 fuse 字节串是 `101100011`（在 exe 偏移 185612208 处，紧跟标记串 `dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX` 之后）。[推断] 按 Electron fuse v1 的顺序解读：RunAsNode=开、CookieEncryption=关、NODE_OPTIONS=开、`--inspect` 参数=开、**EmbeddedAsarIntegrityValidation=关**、**OnlyLoadAppFromAsar=关**、LoadBrowserProcessSpecificV8Snapshot=关、GrantFileProtocolExtraPrivileges=开、WasmTrapHandlers=开。也就是说，**Windows 版直接修改或替换 `app.asar` 不会触发完整性校验**；也可以在 resources 下放一个 `app/` 目录或者用 `--inspect` 调试主进程。Mac 版的 fuse 和 Info.plist 里的完整性设置要看报告 C。

---

## 7. 对本地化方案的建议（供阶段 2 参考，都是推断）

- **路线 A（推荐，改动最少）：自制 `.xxpack` 或直接写 registry**，主进程完全不用改。再起一个本地假后端，用 `XXGG_API_MODE=local` 或几个 `XXGG_*_BASE_URL` 环境变量指过去，让它返回卷子目录、`requiredParts`、登录和权益接口的数据，前端就会走 `loadLocalPackData`。要先由报告 B 确认：前端什么条件下选本地通道而不是在线通道，以及在线接口的 JSON 格式。
- **路线 B：把 `/api/listen` 这类音频接口也指到本地假后端**，用静态文件提供。这是在资源包通道不覆盖某些功能时的兜底。
- **Mac 上要做的事**：把 `Ln()` 换成跨平台的解压方式（例如 `ditto -x -k` 或 Node 的 zip 库），或者跳过导入、直接写 registry.json 和解压目录。
- 卷子文本和音频都需要先用账号从线上抓下来，再转成 content.db 加 assets 的格式。抓取清单在阶段 2 汇总。

## 8. 未知项
- 前端什么条件下走 `loadLocalPackData`、什么条件下走在线接口；`getUnitRequiredParts` 调用的具体接口。（报告 B）
- 前端收到维护状态 `active:true` 时会不会锁住界面。（报告 B）
- 前端拿到 `pack://` 地址后，音频是用 `<audio>` 直接播放还是先 fetch 成 blob（这决定缺少 Range 支持有没有影响）。（报告 B）
- Mac 版主进程是否和 Win 版一致，以及 Mac 上的 fuse 和签名情况。（报告 C）
