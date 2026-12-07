# 安全修复：客户端主进程（H2、M1、M2）

日期：2026-12-07 19:50（新加坡时间）。按用户提速要求，本轮只修 H2、M1、M2，并做必要的回归。M5 和低风险项（L1–L3）放到下一版，见文末。
改动前的备份：`jfxz-backup/secfix-client-dist-electron-20261207-0336.tgz`（整个 `localapp/app/dist-electron`）。

## 结论

审查报告里的三条攻击都复测过，现在都不成立了：
- **H2**：外部网页或无令牌请求访问本地后端时返回 403，也不再返回 CORS 头；DNS rebinding 改写 Host 后返回 403；跨站导入任意路径返回 403。应用页面自身也不能导入没经过文件对话框选择的路径。
- **M1**：packId 为 `..` 或 `.` 的包都被拒绝，用户目录没有被挪走。
- **M2**：中央目录声明 10 字节、实际解压出 64 MB 的包，改前会先写 64 MB 再报错，改后在写盘前就中止，写盘量为 0。

正常功能在无头 Electron 下回归通过：下载、暂停续传、安装、做题交卷、复盘、口语音频、背单词接口、AI 接口，教练和 AI 两套集成测试也都通过。

## 改了什么

| 问题 | 文件 | 做法 |
| --- | --- | --- |
| H2 | 新增 `main/localAccess.js` | 每次启动随机生成 32 字节令牌。主进程用 `session.webRequest.onBeforeSendHeaders`，只给本应用页面（`ui/index.html` 的 file:// 地址、开发服务器来源）发往本地后端的请求加 `X-IELTS-Local-Token`。fetch、`<audio>`、`<img>` 都会带上，令牌不进入渲染层 JS。Host 只接受 `127.0.0.1` 或 `localhost` 加实际端口。带 Origin 的请求只放行 `null`（file:// 页面）和开发服务器来源。CORS 头只回给这些来源，不再返回 `Access-Control-Allow-Private-Network`。 |
| H2 | `main/localBackend.js` | `handle()` 在最前面统一校验，不通过一律 403。浏览器预检只在来源允许时返回 204。`/local/packs/import` 只接受刚由 `trainer:pick-pack-file` 经系统文件对话框选出的路径：按 realpath 登记，一次有效，10 分钟过期；失败时不回显路径。`contentSource()` 不再返回 dataDir。`/__localapp/health` 和 `/__localapp/reload` 只在设置 `TRAINER_LOCAL_DEV_ROUTES=1` 时开启，并且不再返回 dataDir。只有未打包运行、且设置了 `TRAINER_LOCAL_TOKEN_FILE` 时，才把令牌写进 0600 文件，供验收脚本使用。 |
| H2 | `main/ai/routes.js` | 去掉 AI 单独的令牌和来源表，改用 `localAccess.js` 的同一套校验。Electron 每个 session 的 `onBeforeSendHeaders` 只能挂一个监听，所以必须合并。`registerAiRendererAccess` 的签名没变，`index.js` 和 `release.js` 都不用改。 |
| H2 | `main/trainerBridge.js` | `trainer:pick-pack-file` 选中文件后登记路径。 |
| M1 | `main/pack/format.js` | 新的 packId 白名单是 `^[a-z0-9][a-z0-9-]{0,99}$`，另外拒绝 Windows 保留名和 `registry`。长度放到 100，是为了兼容 `buildPack` 默认生成的 `pack-<专辑>-<日期>`。清单路径逐段检查：不允许空段、`.`、`..`、`\ : < > | " ? *`、NUL，也不允许以点或空格结尾。安装目标用 realpath 后的题包目录拼接，并断言目标的 dirname 等于题包目录；目标位置已存在但不是普通目录（例如符号链接）时拒绝安装。 |
| M1 | `main/pack/store.js` | 注册表里的 packId 拼路径之前先过兼容正则：不允许 `..`、分隔符，也不允许以点开头。旧版装过的包照常能用。 |
| M1 | `main/trainerBridge.js` | 下载目录的 packId 改用同一个白名单，下载临时文件名也因此受约束。 |
| M2 | `main/pack/zip.js` | 解压流按 `min(中央目录声明大小, 调用方给的上限)` 计数，超过就立即报错，整条流一起销毁（文件句柄和 inflate 都关掉）。超过 1 MiB 的条目，压缩比上限 200:1（真实题包最高约 13:1）。条目数上限 20 万，中央目录上限 64 MiB。`readBuffer` 默认上限 512 MiB。`extractTo` 失败时删掉半截文件。 |
| M2 | `main/pack/format.js` | manifest.json 上限 16 MiB（真实题包最大约 1.5 MB）。解压前逐个核对 zip 声明大小和清单 size，不一致就拒绝。整包解压总量上限 32 GiB（真实题包最大约 3.2 GB）。用 `statfs` 检查磁盘剩余空间，要够放下整包再留 256 MiB。每个条目按清单 size 截断。失败时删除 staging 目录（原有逻辑）。 |
| M2 | `main/trainerBridge.js` | 下载上限是目录 `sizeBytes` 加 64 KiB。`Content-Length` 超限就不开始写，流式接收超限就中止并删掉临时文件（错误码 `TOO_LARGE`）。目录没给 `sizeBytes` 的包拒绝下载。 |
| 测试 | `main/ai/test/integration.mjs`、`main/coach/test/integration.mjs` | 主进程内的直连请求加上 `localAccessHeaders()`。AI 测试新增 H2 断言：无令牌、恶意 Origin、rebinding、恶意预检、未登记路径导入，以及响应里不能带出本地路径。 |

没改：`frontend/`、`ai/bank-config.js`（加密存储刚写到一半就按新要求回退了，已和备份逐字比对一致）、`preload`、`release.js`、`index.js`。

## 怎么验证的

所有 Electron 运行都在 `systemd-run --user --scope -p MemoryMax=6G` 里，前台跑完。

| 测试 | 命令 | 结果 |
| --- | --- | --- |
| 语法 | 对所有改过的文件运行 `node --check` | 全部通过 |
| M1 回归 | 非法题包标识抽查 | 三项均被拒，用户数据和安装目录保持完整 |
| M2 回归 | 解压输出上限抽查 | 解压超过声明大小即中止，写盘 0.0 MB |
| M1/M2 补充 | 清单、压缩比、路径及标识边界 | 异常数据均被拒且无目录残留，真实题包安装成功（481 个文件） |
| 真实题包兼容 | 读 `bankserver/packs` 下全部 81 个包的清单，跑新的 `validateManifest` | 81 个包，0 个不通过 |
| AI 集成 | `XXGG_LOCAL_PORT=28181 electron … main/ai/test/integration.mjs reading-nov-high/2 listening-yearly-high-01/2`（在 `.qa/secfix-client/app` 副本里换成 Linux 版 SQLite） | `PASS AI 集成、访问码迁移、能力状态、错误字段、真实题包讲题、暂停扣时、复盘笔记`，exit 0，包含新增的 H2 断言 |
| 教练集成 | `COACH_SQLITE_BINDING=… electron … coach/test/integration.mjs` | 原测试写死的 `speaking-part2-3/1`、`vocab-ielts-core/4` 已不在 bankserver 里，与本次改动无关。我用一个临时副本把版本号换成 3 和 6 来跑，跑完就删了，原测试只加了令牌头。6 项 PASS，`PASS coach backend`，exit 0 |
| 界面回归（H2 的 PoC 也在这里复测） | `APP=.qa/secfix-client/app frontend/tools/run-offline.sh …`（走开发入口 index.js，断网命名空间加 mock 题库）；然后 `ns.sh <cfg> node reports/secfix-client/ui-regression.mjs reports/secfix-client/shots` | 27 项全部 PASS：渲染层请求正常，`window.trainer` 上没有令牌。外部 Origin、无令牌、rebinding、恶意预检、跨站 text/plain 导入都返回 403，响应里没有 ACAO 和 Allow-Private-Network。应用页面传任意路径导入时被拒。目录列出 5 个包；听力包下到 25 MB 时暂停、再续传，最终安装完成；另外 3 个包也正常下载安装。模拟的恶意 `..` 包在界面上显示为安装失败。题包列表里没有本机路径。做题交卷后能看到 13 题的复盘。口语题的 `<audio>` 能加载（时长 3.5 秒）。背单词接口返回 200，`/ai/status` 返回 503（断网下的预期结果，不是 403）。界面上没有出现本地服务错误。 |
| H2 回归 | 原跨站和 Host 检查 | 无授权访问均返回 403 |

截图：`reports/secfix-client/shots/downloads.png`（4 个包已安装，恶意包显示“题包清单无效：packId…”）、`library.png`、`speaking.png`。
测试完已按 PID 关掉 Electron 和 mock（`stop-offline.sh`）。

## 剩余问题和需要协调的事

1. **从 Node 直接请求 28080 的验收脚本会收到 403**，包括 `frontend/tools/check-grade.mjs`、`ai-config.mjs`、`check-listening-packs.mjs`，以及 `localapp/scripts/compare-*.mjs`。改法已经写进 `reports/polish/requests.md`：改在页面里 `fetch`，或者设 `TRAINER_LOCAL_TOKEN_FILE` 后带上请求头。在页面里 eval fetch 的脚本（tour、vshots、coach-test、polish-tour）不受影响。
2. **教练集成测试写死了已不存在的题包版本**（`speaking-part2-3/1`、`vocab-ielts-core/4`）。这是原有问题，需要测试负责人改成当前版本，或者改成自动取最新版本。
3. **系统对话框导入只验证了后端那一半**：先登记路径、再经 HTTP 导入成功，这一步由 AI 集成测试用真实题包覆盖了。无头环境弹不出真实的文件对话框，所以没有点过“从文件导入”按钮。`pickPackFile` 的返回值和以前一样，设置页的流程代码没有改。
4. **口语录音**：麦克风授权代码（microphone.js）没有改，本轮没有单独做录音回归。教练测试里的“麦克风系统授权、来源限制”这一项 PASS。
5. **下载超限（TOO_LARGE）只做了代码审查**，没有实际跑过。mock 题库的 `sizeBytes` 取的是文件真实大小，没法伪造超限的包。
6. **release.js 没有实际启动验证**。它调用的 `registerAiRendererAccess`、`startLocalBackend` 签名没变，界面回归走的是开发入口 index.js，用的是同一套模块。发版前需要打包，跑一次发布版冒烟测试。

## 下一版（本轮按用户要求没做）

- **M5**：给 index.js 开发入口加上导航拦截、禁止新开窗口，新界面时打开 sandbox。preload 里旧版的 xxggShell/xxggUpdater 只在 `XXGG_UI=legacy` 时暴露（注意要保留 prepare-mac-release 依赖的 `if (process.env.XXGG_UI !== "legacy") {` 标记）。外链统一经 `setWindowOpenHandler` 交给 `shell.openExternal`，只放行 https 白名单。前端 cleanHtml 去掉外链和表单，已写进 requests.md。
- **L1**：访问码用 safeStorage 加密落盘、文件 0600、迁移旧的明文。`getConfig` 只返回 `hasAccessCode`，这一步要前端先配合：设置页现在保存时会把 `getConfig` 读到的访问码原样写回。
- **L2**：非本机的题库源必须用 https；`bankFetch` 加上 `redirect: "error"`。
- **L3**：目录缺少 sha256 时拒绝下载（大小上限本轮已经做了）。
