# 雅思训练题库服务 v1 验收报告

2026-12-06。本机 `bankserver.service` 已启动并设为开机启动，仅监听 `127.0.0.1:18780`。公网入口为 `https://ielts.deepresearcharena.com`，由 `cloudflared-ielts.service` 提供。[部署交接](../ops/BANKSERVER_HANDOFF.md#部署记录)

## 接口和错误码

| 方法和路径 | 响应 |
|---|---|
| `GET /` | `200`，雅思训练首页，显示服务状态和公开题库。 |
| `GET /favicon.svg` | `200`，站点 SVG 图标。 |
| `GET /healthz` | `200`，`{"ok":true,"service":"ielts-bankserver","api":1}` |
| `GET /v1/catalog` | `200`，包含 `packs`。请求无访问码时只返回 `public` 包，访问码正确时返回所有包。 |
| `GET /v1/packs/{id}/{version}.ieltspack` | `200` 完整下载或 `206` 单段续传。包含 `Content-Length`、`Accept-Ranges: bytes`、`ETag`。 |
| `HEAD` | 返回对应 GET 的状态和响应头，省略响应体。 |
| 已知路由的 `OPTIONS` | `204`。允许 `X-Access-Code`、`Range`、`If-None-Match`、`If-Range`，向跨域客户端暴露续传和限速所需的响应头。 |

每个 `packs[]` 对象提供 `id`、`name`、`description`、`category`、`version`、`sizeBytes`、`sha256`、`unitCount`、`updatedAt`、`access`。目录额外提供顶层 `api: 1`、`generatedAt` 和包条目的相对下载地址 `path`。版本为数字字符串，时间为 UTC ISO 8601，`sha256` 为整包哈希。客户端续传可保存 `ETag`，传 `Range: bytes=<已下载字节数>-` 和 `If-Range`；收到 206 才追加，收到 200 则从头写入。

| 状态 | 错误或处理 |
|---|---|
| `304` | `If-None-Match` 匹配，无响应体。 |
| `400` | `bad_request`，路径无法解码。 |
| `401` | `access_code_required`，下载受保护的包时缺少访问码。 |
| `403` | `bad_access_code`，目录或下载请求提交了错误码。 |
| `404` | `not_found`，无此路由、包或可下载版本。 |
| `405` | `method_not_allowed`，发送了 GET、HEAD、OPTIONS 以外的方法。 |
| `416` | 单段请求不满足范围，响应带 `Content-Range: bytes */<大小>`，响应体为空。 |
| `429` | `too_many_attempts`，带 `Retry-After` 响应头和 `retryAfterSeconds` 数值。同一客户端在 60 秒内第 11 次错码触发 5 分钟冷却。期间带码请求会被拒绝。 |
| `500` | `internal`，源站处理失败。 |

保留前任的 401、403、429 约定。公开包可无码下载；如果显式附上错码，公开包下载也返回 403。未知路径的 OPTIONS 返回 404。多段 Range 忽略并返回完整文件；不匹配的 `If-Range` 同样返回 200。保留版本沿用其 SHA-256 ETag，发布新版后仍能按旧版 ETag 续传。下载响应为 `private, no-store, no-transform`，目录响应为 `no-store`。题库服务对来自本机且带有隧道专用源站标识的请求按有效的 `CF-Connecting-IP` 限速，直连按连接 IP 限速。

## 已发布题包

| 包 ID | 名称 | 分类 | 访问 | 版本 | 字节 | MiB | 单元 |
|---|---|---|---|---|---:|---:|---:|
| `writing-task1` | 写作 · 小作文高频 | 写作 | `code` | 1 | 56,623,452 | 54.00 | 124 |
| `writing-task2` | 写作 · 大作文高频 | 写作 | `code` | 1 | 286,159 | 0.27 | 252 |
| `wordlist-spelling` | 拼写与词表 · 听力机经词 | 词表 | `code` | 1 | 179,298,823 | 170.99 | 73 |
| `starter-mock-1` | 入门模考 · 第 1 套 | 阅读 | `public` | 2 | 15,907,895 | 15.17 | 9 |
| `reading-dec-high` | 阅读 · 12 月高频 | 阅读 | `code` | 1 | 2,091,489 | 1.99 | 82 |
| `reading-dec-mid` | 阅读 · 12 月中频 | 阅读 | `code` | 1 | 1,115,258 | 1.06 | 60 |
| `reading-nov-high` | 阅读 · 11 月高频 | 阅读 | `code` | 1 | 1,897,825 | 1.81 | 77 |
| `reading-nov-mid` | 阅读 · 11 月中频 | 阅读 | `code` | 1 | 1,176,926 | 1.12 | 66 |
| `reading-extra` | 阅读 · 增补 | 阅读 | `code` | 1 | 3,992,199 | 3.81 | 119 |
| `listening-yearly-high-01` | 听力 · 全年高频 1/9 | 听力 | `code` | 1 | 339,780,447 | 324.04 | 38 |
| `listening-yearly-high-02` | 听力 · 全年高频 2/9 | 听力 | `code` | 1 | 354,150,181 | 337.74 | 38 |
| `listening-yearly-high-03` | 听力 · 全年高频 3/9 | 听力 | `code` | 1 | 369,911,110 | 352.77 | 38 |
| `listening-yearly-high-04` | 听力 · 全年高频 4/9 | 听力 | `code` | 1 | 379,575,968 | 361.99 | 38 |
| `listening-yearly-high-05` | 听力 · 全年高频 5/9 | 听力 | `code` | 1 | 376,886,398 | 359.43 | 38 |
| `listening-yearly-high-06` | 听力 · 全年高频 6/9 | 听力 | `code` | 1 | 370,310,613 | 353.16 | 38 |
| `listening-yearly-high-07` | 听力 · 全年高频 7/9 | 听力 | `code` | 1 | 368,922,391 | 351.83 | 38 |
| `listening-yearly-high-08` | 听力 · 全年高频 8/9 | 听力 | `code` | 1 | 373,474,089 | 356.17 | 38 |
| `listening-yearly-high-09` | 听力 · 全年高频 9/9 | 听力 | `code` | 1 | 362,626,378 | 345.83 | 37 |

`unitCount` 取 manifest 的 `units + writingUnits + spellingUnits`。拼写词表包另含 1,812 个词条及 3,274 个引用媒体文件；入门模考的口语套题单列在 manifest 的 `speakingSets`。首批四个包的 manifest 均报告 `mediaMissing=0`。入门模考使用导入重打包模式同步 manifest 与目录的名称、版本和 ID，内容及原有署名保留。

## 首批本机验证结果

- systemd 单元通过验证，状态为 `active`、`enabled`，用户 `Linger=yes`，端口只由该服务绑定在回环地址。健康检查 HTTP 200。
- 隔离目录验证空目录和混合访问权限。实际目录无码只返回入门模考，正确码返回四个包，错码返回 403。无码访问受限包返回 401。
- 实测完整下载 200、单段与后缀 Range 206、超界 416、HEAD 无响应体、匹配 ETag 返回 304。匹配 `If-Range` 时续传，失配时返回 200。拼写词表包分两次补齐后，整包 SHA-256 与目录一致。
- 四个经 HTTP 下载的包均匹配目录字节数与整包 SHA-256，且 `localapp/pack/cli.mjs verify` 成功。校验文件数依次为 252、256、3,352 和 38。
- 179,298,823 字节的拼写词表包以 curl 单连接完整下载到 `/dev/null`，耗时约 0.58 秒，平均 310,067,172 B/s，约 295.7 MiB/s。数据来自本机回环测试。
- 实际服务第 11 次错码返回 429 和 `Retry-After: 300`，同一客户端用正确码也收到 429，冷却结束后恢复为 200。隔离测试还核对了受信反代模式下不同客户端的限速互相独立。
- 隔离发布验证覆盖并发锁、损坏包拒绝、旧版续传、权限切换、回滚和只保留两个版本。合成的八专辑批量测试验证了缺答案时保持目录原状、补齐时一次发布全部版本。
- 请求日志仅包含时间、路由、方法、包 ID、HTTP 状态和记录的响应字节数，中断时附标记。验证了日志无访问码、请求头和客户端 IP 字段。

## 首批公网验证结果

- 2026-12-06 UTC，`cloudflared-ielts.service` 为 `active`、`enabled`，用户 `Linger=yes`。HTTPS `/healthz` 返回 200，`/`、`/admin`、`/v1` 和 `/healthz/extra` 在隧道层返回 404，未知 API 路径返回 404。目录 CORS 预检返回 204。
- 正确码目录返回首批全部 4 个题包，随后无码请求仍只返回 1 个公开包。目录与题包下载均观察到 `CF-Cache-Status: DYNAMIC`，源站响应分别带 `no-store` 和 `private, no-store, no-transform`。
- `writing-task2` v1 无码下载返回 401。带码完整下载返回 200，HEAD 提供长度、ETag 和 `Accept-Ranges: bytes`。匹配 ETag 返回 304，越界返回 416。中断另一次正常下载，携带 `If-Range` 从偏移 101,782 字节续传，返回 206 和正确的 `Content-Range`。完整下载和续传组合均为 286,159 字节，SHA-256 均匹配目录。
- 公网前 10 次错码返回 `403 bad_access_code`，60 秒窗口内第 11 次返回 `429 too_many_attempts`，带 `Retry-After: 300`。冷却期间公网带正确码仍为 429，无码仍为 200，源站直连带正确码为 200。一分钟后公网依然返回 429，`Retry-After` 降到 239 秒。冷却自然结束后公网正确码恢复为 200。
- 源站本机验证中，直连请求交替提交不同的 IP 转发头，仍触发同一个冷却。使用隧道专用标识模拟两个访客，其中一方触发冷却后，另一方仍可凭正确码访问。

## 2026-12-06 阅读、听力补发验收

- 全量导出的 618 套阅读与听力卷面都有标准答案后，使用 `./publish --all-reading-listening` 补发八个专辑，均为 `code`、v1。机经资料和背景资料包仅含目录资料，`unitCount` 均为 0。
- 本机 `http://127.0.0.1:18780/v1/catalog` 无码仅返回公开入门模考，带码返回全部 12 包。新增八包的名称均符合中性命名要求。
- 补发后复验公网目录，正确码返回同样的 12 个题包，无码仍只返回 1 个公开包，两个响应的 `CF-Cache-Status` 均为 `DYNAMIC`。
- 补发后公网 HEAD 确认 `listening-yearly-high` v1 长度为 3,295,624,485 字节，携带 `If-Range` 从偏移 3,295,623,461 字节请求返回 206，最后 1,024 字节与源文件逐字节一致。
- 通过回环 HTTP 下载听力全年高频和阅读 12 月高频，两包字节数和 SHA-256 均与目录一致。最大包听力全年高频为 3,295,624,485 字节，`localapp/pack/cli.mjs verify` 校验 1,411 个文件全部通过。
- 在只有回环网卡的网络命名空间，用全新用户目录启动本地版 Electron 后端，经本地接口导入两包、取卷、交卷并读取解析。阅读 12 月高频卷 `2016734588640526338` 判对 5 题、判错 8 题；听力全年高频卷 `2016474115835789313` 判对 5 题、判错 5 题。两卷均有已作答的错题，未判分均为 0。

## 首页上线验收

- 2026-12-06 UTC，两个用户服务重启后均正常运行。公网 `/`、`/favicon.svg`、`/healthz`、`/v1/catalog` 均返回 200，`/admin`、`/v1`、`/healthz/extra`、`/favicon.svg/extra` 和 `/faviconXsvg` 均返回 404。
- 无访问码的目录返回 1 个公开题包。无头 Chromium 从公网载入页面，在桌面 1440×900 和手机 390×844 的浅色及深色模式均显示服务正常、图标和该题包的完整目录信息，页面无横向溢出。
- 截图已逐张检查。桌面浅色（`bankserver/screens/desktop-light.png`）、桌面深色（`bankserver/screens/desktop-dark.png`）、手机浅色（`bankserver/screens/mobile-light.png`）、手机深色（`bankserver/screens/mobile-dark.png`）。


## 2026-12-06 全年高频拆包与下架

- 从已发布 v1 按原目录顺序划分为 `1–38`、`39–76`、`77–114`、`115–152`、`153–190`、`191–228`、`229–266`、`267–304`、`305–341` 九段。目录说明列出原序号、Part 和首末篇标题。子包均为 `code`，沿用专辑 ID `2056561736288907265` 和原 Part 标签。9 个子包均通过 `verify`，合计 341 篇、3,410 题，与原包实际目录及 ZIP 条目一致。原 v1 的 manifest 报 342 个单元和 3,420 题，实际各少 1 篇和 10 题。逐条核对 1,407 个卷面、答案、译文和媒体文件的哈希，拆包前后一致。
- 听力机经资料有 79 条 `memory_link`（Part 1 有 12 条，Part 4 有 67 条），阅读背景资料有 42 条 `memory_link`（Part 1、2、3 分别为 16、19、7 条）。两包实际卷面和答案文件均为 0，无可练习卷面需要迁移。
- 通过 `./publish --unpublish listening-yearly-high listening-recall-only reading-background-only` 一次下架三个包，原文件和目录条目元数据保留。可用 `./publish --restore <包ID> …` 恢复。拆包用 `--from-pack <单专辑包> --units-from <首篇> --units-to <末篇>`，序号从 1 开始，两端均包含。
- Linux Electron 在只有回环网卡的命名空间、全新用户目录中，依序导入 1/9 和 2/9。目录只显示一个专辑，原序增加至 76 篇，Part 1 和 Part 2 分别显示 64 篇和 12 篇。各包各做一篇，两篇解析均为 10/10，目录进度从 0/76 更新到 2/76，正确率 100%。界面按已安装目录行统计，后端专辑原始总数仍为 341。按 v1 合并规则，默认行顺序随安装顺序，高频榜和标题目录等全局文件取首个提供它的包。
- 公网 `/v1/catalog` 无码返回入门模考（公开 v2），带码返回与源目录一致的 18 包，其中 17 包为 `code`。三个下架包的旧下载地址均返回 404。隔离目录测试了三包恢复、再次下架及元数据无损往返。
- 随机抽中 `listening-yearly-high-03` v1，经 Windows 和 Linux 客户端从公网分段下载并续传，按字节范围拼接为 369,911,110 字节。SHA-256 与目录一致，为 `2029f058163f2b832258fd9c4ecd514373196c89f33f2d3afa2a6df92099074f`，`localapp/pack/cli.mjs verify` 校验 170 个文件通过，问题数 0。
