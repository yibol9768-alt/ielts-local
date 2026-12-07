# A1 题库下载全量检查 · 报告

- 检查时间：2026-12-07 03:56–04:05（本机时间，UTC-8）；目录 `generatedAt = 2026-12-07T11:56:36.978Z`
- 检查对象：`http://127.0.0.1:18780/v1/catalog` 列出的 41 个题包（全部为各 id 的最新版本），以及公网 `https://ielts.deepresearcharena.com` 抽样 5 个包
- 结论：**0 个阻断性问题。41/41 个包全部通过；公网 5/5 通过。** 另有 6 条观察项（无一条影响下载正确性）

## 一、结论

数值汇总：

| 项目 | 结果 |
|---|---|
| 目录条目 | 41 个包，合计 4,794.8 MB（5,027,733,460 B） |
| HEAD 检查 | 41/41 通过：全部 `200`，`Content-Length` 与目录 `sizeBytes` 完全一致，`ETag` 全部等于目录 `sha256`，`Accept-Ranges: bytes` |
| 首/末 1KB Range | 41×2=82 个请求全部 `206`，`Content-Range` 起止与总长正确，字节与本地包文件首尾逐字节相同 |
| 全量下载（<50MB） | 21 个包，共 468,183,896 B（446.5 MB），下载内容 sha256 = 目录 sha256 = 本地文件 sha256，21/21 一致 |
| ≥50MB 包 | 20 个，按规则只比对首尾字节 + 本地文件；**补充**：对这 20 个包的本地文件做全量 sha256，与目录 sha256 全部一致（见 §四） |
| 公网抽样 | 5 个包 HEAD / 首尾 Range 全通过，ETag 与本地目录 sha256 一致；另补做 starter-mock-1 全量下载 sha256 一致 |
| 本地文件/目录一致性 | 41/41 大小与 sha256 一致；manifest 的 `format/schemaVersion/packId/version` 全部与目录对应 |
| 访问控制 | 无码 401、错码 403、Range 无码 401（不泄露字节）；public 包无码 200/206 |

最严重的 5 条（均为观察项，按重要性排序）：

1. **未发布的 3 个大包仍占 3.3 GB 磁盘**：`packs/listening-yearly-high/1.ieltspack`（3.30 GB）、`listening-recall-only`、`reading-background-only` 不在 `/v1/catalog`，但文件仍在 `packs/`。`catalog.source.json` 的 `unpublished` 区块记录了它们，本地文件 size/sha256 与记录完全一致（不是损坏，是空间问题）。
2. **服务端忽略多段 Range**：`Range: bytes=0-9,20-29` 对 writing-task2 返回 `200` + 完整 806,507 B。RFC 允许服务器忽略 Range，但对 324–362 MB 的听力包，客户端若发多段 Range 会白下载整包。
3. **≥50MB 包的网络侧完整性只覆盖首尾 2 KB**：本次用「本地全量 sha256 = 目录 sha256」把这条补强了，但“服务端流式发送的中间字节”仍未被逐字节验证过。建议发布前每个大包做一次完整下载比对（或至少对新发布的大包做一次）。
4. **`/v1/catalog` 只下发 10 个字段**（id/name/description/category/version/sizeBytes/sha256/unitCount/updatedAt/access + path），不含 `counts`、`previous`。当前客户端不用这两个字段，所以不是 bug；如果以后要在下载前显示“共 N 词/N 篇”或做旧版回滚列表，会取不到数据。另：所有词书包 `unitCount: 0`（词书没有“单元”，语义正确，前端别当成空包）。
5. **公网 `/healthz` 出现过一次 530**：11:56 前后一次请求返回 `530`（Cloudflare 源站错误），约 2 分钟后恢复 `200`。属于 A7 的范围，这里只记录；若源站偶发重启，客户端首连失败需要重试策略。

第 6 条观察项（非问题）：旧版本仍可下载（回滚设计），抽查 7 个旧版本 + 公网 starter-mock-1 v1，sha256 全部与 `catalog.source.json` 的 `previous` 记录一致。

## 二、问题表

**无阻断问题**（41 个包 + 公网 5 个包的检查全部通过，问题表为空）。上表 5 条观察项落成可执行项如下：

| 包 id / 位置 | 文件内路径 | 问题 | 建议改法 |
|---|---|---|---|
| listening-yearly-high、listening-recall-only、reading-background-only | `bankserver/packs/<id>/1.ieltspack` | 未发布（不在 `/v1/catalog`），仍占 3.34 GB；内容与 `catalog.source.json` 的 `unpublished` 记录一致 | 若要保留作素材，按大文件规则归档到 `AgentStorage\large-artifacts\` 并留恢复索引；确认不再用则删除，避免和线上 9 个分卷包混淆 |
| 所有包（服务端 `serveFile`） | — | 多段 Range 被忽略，返回 200 全量 | 可接受；若要节省带宽，对多段 Range 只回第一段（206）或回 416 |
| 20 个 ≥50MB 包 | `packs/<id>/<ver>.ieltspack` | 规则只比对首尾 1KB，中间字节网络侧未逐字节验证 | 发布流程里对每个新包做一次完整下载 + sha256；本地侧已有 `node localapp/pack/cli.mjs verify` |
| `/v1/catalog`（server.mjs `PUBLIC_FIELDS`） | — | 不下发 `counts`/`previous`；词书包 `unitCount=0` | 保持现状即可；若前端要用，把 `counts` 加进 `PUBLIC_FIELDS`（注意别把 `previous.sha256` 之外的信息泄露给无码用户） |
| ielts.deepresearcharena.com | `/healthz` | 抽样时出现一次 530，随后 200 | 观察；客户端对目录/健康检查加重试与退避（3 次，指数退避） |
| 所有包 | — | 旧版本可下载（设计如此） | 无需改；`--rollback` 依赖它 |

逐包结果（本机目录，HEAD/首尾 Range/全量 sha256）：

| 包 id | 版本 | 大小 | HEAD CL/ETag | 首 1KB | 末 1KB | 全量 sha256（<50MB） | 结论 |
|---|---|---|---|---|---|---|---|
| writing-task1 | 3 | 54.3 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| writing-task2 | 3 | 0.8 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 0.8MB | 通过 |
| wordlist-spelling | 1 | 171.0 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| starter-mock-1 | 2 | 15.2 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 15.2MB | 通过 |
| reading-dec-high | 2 | 2.0 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 2.0MB | 通过 |
| reading-dec-mid | 2 | 1.1 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 1.1MB | 通过 |
| reading-nov-high | 2 | 1.8 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 1.8MB | 通过 |
| reading-nov-mid | 2 | 1.1 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 1.1MB | 通过 |
| reading-extra | 2 | 3.8 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 3.8MB | 通过 |
| listening-yearly-high-01 | 2 | 324.0 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| listening-yearly-high-02 | 1 | 337.7 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| listening-yearly-high-03 | 1 | 352.8 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| listening-yearly-high-04 | 2 | 362.0 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| listening-yearly-high-05 | 1 | 359.4 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| listening-yearly-high-06 | 2 | 353.2 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| listening-yearly-high-07 | 2 | 351.8 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| listening-yearly-high-08 | 2 | 356.2 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| listening-yearly-high-09 | 2 | 345.8 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-ielts-core | 6 | 188.3 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-ielts-intermediate | 6 | 83.2 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-ielts-advanced | 6 | 83.7 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-nawl | 6 | 49.6 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 49.6MB | 通过 |
| vocab-ngsl | 6 | 216.7 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-topic-environment | 5 | 42.9 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 42.9MB | 通过 |
| vocab-topic-education | 6 | 50.1 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-topic-technology | 6 | 15.9 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 15.9MB | 通过 |
| vocab-topic-health | 6 | 38.9 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 38.9MB | 通过 |
| vocab-topic-transport | 6 | 42.3 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 42.3MB | 通过 |
| vocab-topic-culture | 6 | 38.9 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 38.9MB | 通过 |
| vocab-topic-work | 6 | 67.9 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-topic-nature | 6 | 35.3 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 35.3MB | 通过 |
| vocab-topic-architecture | 5 | 22.5 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 22.5MB | 通过 |
| vocab-topic-society | 6 | 69.2 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-topic-media | 6 | 18.0 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 18.0MB | 通过 |
| vocab-topic-tourism | 5 | 24.4 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 24.4MB | 通过 |
| vocab-topic-food | 6 | 18.9 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 18.9MB | 通过 |
| vocab-topic-science | 6 | 29.2 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 29.2MB | 通过 |
| vocab-topic-daily | 6 | 63.3 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |
| vocab-topic-general | 5 | 5.9 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 5.9MB | 通过 |
| speaking-part1 | 3 | 38.0 MB | OK / =sha256 | 206×1024 | 206×1024 | 一致 38.0MB | 通过 |
| speaking-part2-3 | 3 | 157.6 MB | OK / =sha256 | 206×1024 | 206×1024 | 跳过（≥50MB） | 通过 |

公网抽样（`https://ielts.deepresearcharena.com`，全部带浏览器 UA）：

| 包 id | 版本 | 大小 | HEAD CL/ETag | 首 1KB | 末 1KB | 结论 |
|---|---|---|---|---|---|---|
| starter-mock-1 | 2 | 15.2 MB | OK / =sha256 | 206×1024 | 206×1024 | 通过 |
| vocab-ielts-core | 6 | 188.3 MB | OK / =sha256 | 206×1024 | 206×1024 | 通过 |
| vocab-nawl | 6 | 49.6 MB | OK / =sha256 | 206×1024 | 206×1024 | 通过 |
| speaking-part1 | 3 | 38.0 MB | OK / =sha256 | 206×1024 | 206×1024 | 通过 |
| vocab-topic-general | 5 | 5.9 MB | OK / =sha256 | 206×1024 | 206×1024 | 通过 |

公网目录的 24 个 public 条目与本机目录中的 public 条目逐字段完全一致（name/category/version/sizeBytes/sha256/unitCount/updatedAt/access/path/description 零差异），说明公网没有落后或超前发布。

## 三、检查方法

1. **目录**：`GET /v1/catalog`（带 `X-Access-Code`，码从 `~/.config/jfxz/bank-access-code` 读取，脚本内不打印）取 41 个包；本地路径按 `bankserver/packs/<id>/<version>.ieltspack` 定位，只看目录中的最新版本。另外发现 `reading-nov-high` 等目录里留有旧版本文件，目录版本号与磁盘最大版本号 41/41 一致，无版本错位（`extra-a1.py`）。
2. **HEAD**：逐包 `HEAD`，核对状态 `200`、`Content-Length == sizeBytes`、`ETag == sha256`、`Accept-Ranges: bytes`。
3. **首尾 Range**：`Range: bytes=0-1023` 与 `Range: bytes=-1024`，核对 `206`、返回 1024 B、`Content-Range` 起止/总长；再与本地文件首 1KB、末 1KB 逐字节比对（`sendFile` 用的是同一个 fd，ETag 在 size 与 `published.sizeBytes` 一致时才等于 sha256，本次 41/41 都命中该分支）。
4. **全量下载**：小于 50 MB 的 21 个包整体下载，`sha256` 同时与目录 sha256、本地文件 sha256 比对；≥50 MB 的 20 个包按规则跳过全量，补做本地全量 sha256 与目录比对（`extra-a1.py`）。
5. **公网**：`GET https://ielts.deepresearcharena.com/v1/catalog` 取 public 列表，抽 starter-mock-1、vocab-ielts-core、vocab-nawl、speaking-part1、vocab-topic-general，做同样的 HEAD + 首尾 Range（带 Chrome 131 UA），并与本地文件和本机目录 sha256 比对；另外全量下载 starter-mock-1 v2/v1 校验 sha256。
6. **补充**（不是原定要求，用来把“看起来对”变成“确实对”）：
   - `edge-a1.py`：无码 401、错码 403、无码 Range 401 且无字节、public 无码 200/206、`If-None-Match` 304、越界 Range 416 + `bytes */size`、多段 Range 行为、`unpublished` 三个包的本地 sha256。
   - `extra2-a1.py`：磁盘版本集合是否恰为 {current, previous}（无“永远取不到的死文件”）、7 个小体积旧版本 + 公网 starter-mock-1 v1 的下载 sha256 与 `previous` 记录比对。
   - 逐包 `unzip -p manifest.json` 核对 `format/schemaVersion/packId/version`（41/41 与目录一致）；目录字段合法性（id 正则、sha256 格式、path/version 一致、access 取值）。
   - 本机目录与公网目录逐字段比对。
   - 用 `curl` 独立下载 writing-task2 复算 sha256，交叉验证脚本本身没有比错文件。

## 四、命令

全部前台运行，脚本与原始数据在 `./.qa/ds-A1/`：

```bash
mkdir -p ./.qa/ds-A1
cd ./.qa/ds-A1
python3 check-a1.py        # 主检查：41 包 HEAD/Range/全量 + 公网 5 包，写 results.json（46 s）
python3 extra-a1.py        # 本地版本一致性 + 20 个大包本地全量 sha256，写 extra.json（8 s）
python3 edge-a1.py         # 访问控制 / Range 边界 / 未发布包校验，写 edge.json
python3 extra2-a1.py       # 死文件版本 + 旧版本下载 sha256，写 extra2.json
```

关键实现点（`check-a1.py`）：访问码 `open(~/.config/jfxz/bank-access-code)` 后只放进请求头；`urllib.request` 直接读响应头与 `Content-Range`；所有请求 `User-Agent` 用 Chrome 131 的完整串；`Content-Length`/`Content-Range`/`ETag` 全部按字符串精确比对，不做近似。

补充证据：

```bash
# 交叉验证：独立 curl 下载 + unzip -l 确认是合法 zip
CODE=$(cat ~/.config/jfxz/bank-access-code)
curl -s -H "X-Access-Code: $CODE" http://127.0.0.1:18780/v1/packs/writing-task2/3.ieltspack -o wt2.bin
sha256sum wt2.bin   # 5b26a2598aa7587a4936497856582be6f477e36d4756bb0798b2b72ba143c1d8 = 目录 sha256

# 访问控制与边界
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:18780/v1/packs/writing-task2/3.ieltspack                      # 401
curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Access-Code: [已清洗]' http://127.0.0.1:18780/v1/packs/writing-task2/3.ieltspack  # 403
curl -s -o /dev/null -w '%{http_code}\n' -H 'X-Access-Code: ...' -r 806507-807506 http://127.0.0.1:18780/v1/packs/writing-task2/3.ieltspack  # 416

# 公网首尾 Range（带浏览器 UA）
UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
curl -s -o /dev/null -w '%{http_code} %{size_download}\n' -A "$UA" -r 0-1023 https://ielts.deepresearcharena.com/v1/packs/starter-mock-1/2.ieltspack
curl -s -o /dev/null -w '%{http_code} %{size_download}\n' -A "$UA" -r -1024  https://ielts.deepresearcharena.com/v1/packs/starter-mock-1/2.ieltspack
```

耗时与吞吐：本机 21 个包全量下载 446.5 MB，单包吞吐 4.1–143.4 MB/s（小包受建连开销影响），整体 46 s；Range 请求单次约 0.18 s。公网 5 包 HEAD+Range 均在 1 s 内完成。

## 五、未覆盖 / 需要说明

- 仅检查了 `/v1/catalog` 列出的最新版本；`previous` 旧版本只抽查了 8 个（7 个小体积 + 公网 starter-mock-1 v1），未对全部旧版本做全量校验。
- ≥50MB 的包按规则没有走“全量下载”路径；我用“本地全量 sha256 = 目录 sha256”补强了目录与文件的一致性，但服务端到客户端的中间字节只能靠客户端下载后自校验（应用导入时本来就逐个文件核对 `size`/`sha256`，见 `SCHEMA.md` §1，所以这条在应用侧有兜底）。
- 未检查断点续传（`If-Range` + 中途断开）与并发限速；`If-None-Match` 304 只做了一次。
- `/healthz` 的 530 是 Cloudflare 侧现象，未深入定位源站重启原因（属 A7）。
