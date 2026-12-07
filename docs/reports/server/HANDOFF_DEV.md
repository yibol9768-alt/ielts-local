# bankserver 开发交接（给接手开发者）

> 部署/公网入口用的文档是 `./BANKSERVER_HANDOFF.md`（**还没写**，见下一步清单）。本文只讲开发状态。
> 访问码：一律从环境变量 `BANK_ACCESS_CODE_FILE` 指向的文件读取（本机 `~/.config/jfxz/bank-access-code`，600 权限）。代码、配置、日志、报告、文档里都不要写明文；测试时用 `"$(cat "$BANK_ACCESS_CODE_FILE")"` 读取，不要回显。

## 1. 目标

完整要求见 `./BANKSERVER_PLAN.md`（含末尾“12-06 用户补充”）。题包格式见 `localapp/pack/SCHEMA.md`，打包工具是 `localapp/pack/cli.mjs`（build / inspect / verify）。前端会按 PLAN 的 v1 接口对接，接口不要随便改；改了要写进报告。

要交付的东西：
1. `bankserver/server.mjs`：只读静态服务，监听 127.0.0.1:18780，提供 `/healthz`、`/v1/catalog`、`/v1/packs/{id}/{version}.ieltspack`；按包区分 public/code 访问；错码按 IP 限速；日志只记时间、接口、包 ID、状态码、字节数。
2. `bankserver/publish.mjs`：build → verify → 放进 packs/ → 更新目录源配置。
3. systemd --user 服务 `bankserver.service`，开机自启。
4. 首批发布 + 本机验证。
5. `BANKSERVER_HANDOFF.md`（部署文档）和 `reports/bankserver.md`（中文报告）。

只许写：`bankserver/`、`BANKSERVER_HANDOFF.md`、`reports/bankserver.md`。不许改 `localapp/`、`frontend/`、`data/`、`aibank/`。不许向 9fnnn.com 等域名发请求。重活用 `systemd-run --user --scope -p MemoryMax=4G`。不配置公网入口，不登录任何账号。

## 2. 已完成（约 25%）

- `bankserver/server.mjs`：**写完、通过 `node --check`，还没跑过任何测试**。
- `bankserver/packs/`：空目录。
- 没有进程在跑；`bankserver.service` 尚未创建（`systemctl --user is-active bankserver.service` = inactive）；端口 18780 空闲。
- **还没有发布任何包**。

## 3. server.mjs 结构

- 环境变量：`BANK_PORT`（18780）、`BANK_HOST`（127.0.0.1）、`BANK_ROOT`（默认 server.mjs 所在目录）、`BANK_ACCESS_CODE_FILE`、`BANK_TRUST_PROXY`（默认 1）。
- 目录源配置 `BANK_ROOT/catalog.source.json`，格式 `{packs:[{id,name,description,category,access,version,sizeBytes,sha256,unitCount,updatedAt, …内部字段}]}`；按 mtime 热加载，publish 改完不用重启。对外只输出 PLAN 规定的字段，另加 `path`（下载路径，纯新增字段），顶层另有 `api:1`、`generatedAt`。
- 包文件：`BANK_ROOT/packs/<id>/<version>.ieltspack`。`id` 校验 `^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`，`version` 只允许纯数字（版本号自增整数）。必须在 catalog 里有这个 id 才会提供；同 id 的旧版本文件只要还在就能下载（方便正在续传的人）。
- 访问码：文件按 mtime 热加载，内存里只存 sha256 摘要；比较用两边摘要做 `crypto.timingSafeEqual`。
- 状态码约定（**PLAN 里没规定，属于我定的，报告里要写给前端**）：
  - 不带码：catalog 只列 public；下 code 包 → `401 {"error":"access_code_required"}`。
  - 错码：catalog 和下载都 → `403 {"error":"bad_access_code"}`（catalog 错码不静默降级成只列 public，方便前端提示“访问码不对”）。
  - 限速：同一客户端 60 秒内错码超过 10 次 → 冷却 5 分钟，期间带码请求一律 `429` + `Retry-After`。限速只在内存里，不落盘。
  - 客户端识别：来源是回环地址且 `BANK_TRUST_PROXY=1` 时取 `CF-Connecting-IP` / `X-Forwarded-For` 首项（为 Cloudflare Tunnel 准备，否则所有人都是 127.0.0.1），否则取 socket 地址。
- 下载：单段 Range（`bytes=a-b`、`a-`、`-n`），越界 → 416 + `Content-Range: bytes */size`；多段 Range 忽略、返回整包 200。ETag：当前版本用 `"<sha256>"`（catalog 里 sizeBytes 与文件大小一致时），否则 `"size-mtime"`。支持 If-None-Match（304）、If-Range（不匹配就整包 200）、HEAD。`Cache-Control: private, no-transform`（防止 CDN 缓存 code 包后发给无码用户）。
- 加了 CORS（`*`，允许 `X-Access-Code`/`Range`，暴露 `Content-Range`/`ETag` 等）和 OPTIONS 204，方便 Electron 渲染进程直接 fetch。
- 只接受 GET/HEAD/OPTIONS，其他 405；除 `/healthz`、`/v1/catalog`、`/v1/packs/...` 外一律 404。
- 日志：每请求一行 JSON 到 stdout（journald）：`t, route, method, pack, status, bytes[, aborted]`，不记 IP、不记请求头。

## 4. 调研结论（写 publish.mjs 要用）

- 数据：`./data`（responses 2710 个、media 3.4 GB）。`data/answers` 交接时 **149 个**（目标约 600，还在增长）。
- 阅读/听力专辑（`convertExport` 读出，名字里的“D家/Z家”是原数据，包名要中性）：

| 专辑 id | 类型 | 单元 | 原标题 | 建议 packId / 包名 |
|---|---|---|---|---|
| 2056561736288907265 | 听力 | 341 | D家听力全年高频 | listening-yearly-high / 听力 · 全年高频 |
| 2065405851121795074 | 听力 | 79 | D家听力只有机经 | listening-recall-only / 听力 · 只有机经 |
| 2061451478900510721 | 阅读 | 81 | Z家阅读12月高频 | reading-dec-high / 阅读 · 12 月高频 |
| 2061451682714324993 | 阅读 | 60 | Z家阅读12月中频 | reading-dec-mid / 阅读 · 12 月中频 |
| 2056561475252203522 | 阅读 | 76 | Z家阅读11月高频 | reading-nov-high / 阅读 · 11 月高频 |
| 2056561323720388610 | 阅读 | 66 | Z家阅读11月中频 | reading-nov-mid / 阅读 · 11 月中频 |
| 2058062087176896514 | 阅读 | 119 | 阅读增补（Z家未收录） | reading-extra / 阅读 · 增补 |
| 2065296563455967233 | 阅读 | 42 | 阅读只有背景 | reading-background-only / 阅读 · 只有背景 |
| 2073433017335480321 | 写作 | 124 | 小作文高频难题 | writing-task1 / 写作 · 小作文高频 |
| 2072937087343591426 | 写作 | 252 | 大作文高频难题 | writing-task2 / 写作 · 大作文高频 |

- **拼写/词表无法用 `cli.mjs build --album` 打出来**：`format.js` 的 `convertExport` 只在不带 `--album`（整包）时才放拼写、听力词表、听写分组、搜索索引、引导音频。整包含全部媒体约 3.5 GB，不适合当“词表包”。建议 publish.mjs 加 `--global` 模式：在 bankserver 里 `import { convertExport, MEDIA_REF_RE, PACK_FORMAT, SCHEMA_VERSION } from localapp/app/dist-electron/main/pack/format.js` 和 `ZipWriter`（`zip.js`，`add(name, Buffer|{file}, {compress})` 返回 `{size, sha256}`），只保留 `content/spelling|vocabulary|search|listening/` 这些文件，用 `MEDIA_REF_RE` 扫出它们引用的媒体，按 `buildPack` 的 manifest 结构自己写包（只 import，不改 localapp），然后照常 `cli.mjs verify`。包名如“拼写与词表 · 听力机经词”，packId `wordlist-spelling`，category 词表。
- `buildPack` 不传 `--name` 时默认名含“九分学长”，**publish 必须总传 `--name`**，并建议在 publish.mjs 里拒绝名称/描述含该字样。manifest 的 `source.sourceBase` 里有原站域名，这是数据字段，不是包名，可保留。
- `--from-pack`：包内 manifest 的 `version`/`packId` 必须和 catalog 一致（前端靠它判断“已安装/有更新”）。不一致时要重新打包：用 `ZipReader.extractTo` 解到临时目录，再用 `ZipWriter` 写入新 manifest（version、packId、name 改掉，files 表不变）。
- 建议 `unitCount = counts.units + counts.writingUnits + counts.spellingUnits`（写进报告）。
- 构建临时文件放 `bankserver/.work/`，不要放 packs/ 里；verify 通过再 rename 到 `packs/<id>/<version>.ieltspack`；catalog 写临时文件再 rename；加锁文件防并发发布；每个包保留最近 2 个版本以便回滚。
- 已装 `cloudflared`：`~/.local/bin/cloudflared`（部署文档可用）。systemd --user 可用，Linger=yes。磁盘剩余约 369 GB。
- AI 自有题库 `./aibank/out/starter.ieltspack` 交接时**不存在**。

## 5. 运行 / 测试命令

```bash
cd ./bankserver
# 前台试跑
BANK_ACCESS_CODE_FILE=~/.config/jfxz/bank-access-code node server.mjs
# 测试（码从文件读，不回显）
C="$(cat ~/.config/jfxz/bank-access-code)"
curl -s localhost:18780/healthz
curl -s localhost:18780/v1/catalog                                  # 只有 public
curl -s -H "X-Access-Code: [已清洗]" -o /dev/null -w '%{http_code}\n' localhost:18780/v1/catalog   # 403
curl -s -H "X-Access-Code: $C" localhost:18780/v1/catalog           # 全部
curl -s -H "X-Access-Code: $C" -r 0-99 -D - -o /dev/null localhost:18780/v1/packs/<id>/<ver>.ieltspack  # 206
# 隔离环境中验证同一客户端反复提供错码会进入冷却，响应 429
# 下载后完整性
node ./localapp/pack/cli.mjs verify <下载的包>
```

## 6. 下一步（按顺序）

1. 跑起 server.mjs，用空 catalog + 一个小测试包把第 5 节命令全部过一遍（含 304、If-Range、416、HEAD、断点续传后 sha256 一致、限速冷却）。
2. 写 `publish.mjs`：`--source --album… --id --name --category 阅读|听力|写作|词表|口语 --access public|code [--description]`、`--global`、`--from-pack <file>`，以及 `--list`、`--set-access <id> public|code`、`--rollback <id>`。版本号自增，算 sha256/大小/unitCount/updatedAt。
3. 首批发布（全部 access=code）：先看 `ls data/answers | wc -l`；明显少于 600 时只发写作两包 + 词表包，阅读/听力等主会话通知答案齐了再发，并在报告注明。答案够就发第 4 节表里全部包。听力全年高频包可能上 GB，可接受，写进报告。
4. `aibank/out/starter.ieltspack` 若存在，`--from-pack` 发成 `starter-mock-1` /“入门模考 · 第 1 套”/ access=public；否则报告注明待发布。
5. 写 `bankserver/bankserver.service`（`ExecStart=/usr/bin/env node …/server.mjs`，`Environment=BANK_ACCESS_CODE_FILE=…`，`Restart=on-failure`，`MemoryMax`），装到 `~/.config/systemd/user/`，`systemctl --user daemon-reload && systemctl --user enable --now bankserver.service`。Node 路径用 `which node` 的绝对路径（v24.22.1）。
6. 本机验证全套 + 大包下载速度（`curl -o /dev/null -w '%{speed_download}'`）+ 下载包 `cli.mjs verify`。
7. 写 `./BANKSERVER_HANDOFF.md`（部署：启停、端口、健康检查、目录、发布；Cloudflare Tunnel 命名隧道步骤，`cloudflared tunnel login` 需用户在浏览器登录；quick tunnel 临时方案及局限；安全要点；验收命令；回滚）和 `reports/bankserver.md`（中文：接口、状态码约定、已发包及大小、验证结果）。

## 7. 验收标准

- catalog：无码只见 public；正确码见全部；错码 403；连续错码第 11 次起 429 带 Retry-After。
- 下载：200 带 Content-Length/ETag/Accept-Ranges；Range 206 正确；续传拼接后 sha256 与 catalog 一致；HEAD 无 body；304、416 正确。
- 下载的包 `cli.mjs verify` 退出码 0。
- 服务以 `bankserver.service` 开机自启，只监听 127.0.0.1:18780。
- 日志里没有 IP、没有访问码；仓库/文档/报告里搜不到访问码明文；包名里没有“九分学长”。

## AI 网关维护

`server.mjs` 在题包处理之前分派 `/v1/ai/*`，复用题库访问码和错码冷却。`ai-gateway.mjs` 负责参数和字节上限、并发排队、额度结算、SSE 与安全日志。`ai-credentials.mjs` 从服务端文件配置读取上游认证。`ai-media.py` 负责限定容器格式的英语录音解码和本机转写。接口形状和部署命令见 [部署交接](../ops/BANKSERVER_HANDOFF.md#内置-ai-网关)。

| 配置 | 默认值和含义 |
|---|---|
| `BANK_AI_STATE_DIR` | systemd 设置为用户状态目录。独立启动未设置时临时用内存。 |
| `BANK_AI_QUEUE_MS` / `BANK_AI_QUEUE_SIZE` | 2500 毫秒 / 16，等待超时或队满返回 429 |
| `BANK_AI_CONCURRENCY` | 8，可调低。转写子进程同时最多 1 个。 |
| `BANK_AI_MINUTE_REQUESTS` / `BANK_AI_MINUTE_TOKENS` | 24 次 / 200000 token |
| `BANK_AI_DAY_REQUESTS` / `BANK_AI_DAY_TOKENS` | 300 次 / 400000 token，按 UTC 自然日 |
| `BANK_AI_PYTHON` / `BANK_AI_WHISPER_DIR` | systemd 指向服务工作目录下的 Python 环境和本机模型文件 |
| `BANK_AI_READ_CONCURRENCY` / `BANK_AI_READ_SEGMENT_CONCURRENCY` | 16 / 3，读请求体阶段的全站与单 IP 段并发上限，超出 429 `ai_read_busy` |
| `BANK_AI_UPLOAD_BASE_MS` / `BANK_AI_UPLOAD_PACE_BPS` / `BANK_AI_UPLOAD_MAX_MS` | 30000 / 16384 / 900000，上传总时限 = base + 大小/速率，封顶 max；`BANK_AI_UPLOAD_MS` 仍可整体覆盖 |
| `BANK_AI_INTERNAL_DAY_TOKENS` / `BANK_AI_INTERNAL_DAY_REQUESTS` | 3000000 / 20000，内部测试桶（见下） |
| `BANK_INTERNAL_TEST_TOKEN_FILE` | 内部测试令牌文件，默认 `~/.config/jfxz/internal-test-token` |

所有认证成功的 AI 请求计入请求次数。聊天请求在调用模型前预留 UTF-8 字节估算的输入额度与最大生成额度，图片保守预留 36000 token。结算一律按实际用量：有上游 usage 时用 usage，否则按“输入预留 + 已下发字符”，首帧前中止或失败结算 0，多余预留退回；客户端中途断开也走同一条结算路径。转写使用 CPU 并仅计请求次数。网关以持久化的 HMAC 盐生成 IP 摘要，使用 SQLite 事务更新分钟和每日两个窗口。

限制为每条聊天请求最多 200 条消息，消息内容合计 160000 UTF-8 字节，JSON 1 MiB，生成 4000 token。音频 15 MiB、180 秒，图片 8 MiB。上传总时限按大小放宽（30 秒 + 大小/16KB/s，最长 15 分钟，最低 4KB/s 仍生效），转写限时 70 秒，模型请求限时 90 秒。请求体只在内存保留该路由上限大小。

降级排查优先看本机访问码状态和模型连通性。如转写不可用，检查虚拟环境、模型文件和 `bankserver.service` 内存上限。

### 内部测试额度

本机回环请求带 `X-Internal-Test` 头（值取自 `~/.config/jfxz/internal-test-token`，600 权限；路径可用 `BANK_INTERNAL_TEST_TOKEN_FILE` 覆盖，文件按 mtime 热加载）时，计入独立的内部桶（默认 3000000 token / 20000 次每日，另有每分钟桶），不占用户 IP 与全站预算，也不受按 IP 段的并发门限制；用尽返回 429 `ai_internal_quota`。不带该头的回环请求与以前完全一致。令牌内容不要写进仓库、日志或报告。

SSE 使用 `text/event-stream`，逐帧发送内容、结束原因和用量，空闲时发注释心跳。上游成功响应按预期字段转发并脱敏，上游错误正文不回传。Cloudflare Tunnel 以 SSE 内容类型识别可流式转发的响应。 [Cloudflare 流式转发说明](https://developers.cloudflare.com/tunnel/troubleshooting/#cloudflare-tunnel-is-buffering-my-streaming-response-instead-of-streaming-it-live)
