# 服务端 M4：慢连接保护与隧道源站超时

日期：2026-12-07（新加坡时间）　范围：`bankserver/ai-gateway.mjs`、`bankserver/test-ai-gateway.mjs`、新增 `bankserver/ai-m4.test.mjs` 与 `bankserver/test-m4-live.mjs`、`~/.cloudflared/ielts-bank.yml`。没有改访问码、额度逻辑和其他项目代码，没有 push（该目录不是 git 仓库）。

背景：`reports/security-review.md` 的 M4（持码者用极慢上传占满 AI 并发）与 `reports/secfix-server.md`「下一版」一节。

改前备份：`jfxz-backup/ds-server-m4-20261207-195454/`（ai-gateway.mjs、server.mjs、test-ai-gateway.mjs、test-secfix-live.mjs、ielts-bank.yml）。

## 结论

- 请求体先读完并通过校验才申请生成并发槽。读取有 30 秒总时长与 4 KB/s 最低平均速率，超限返回 `408 upload_timeout` 并按 `Connection: close` 断开，**不占任何并发槽**。
- 单网段同时在途的生成请求上限 2 个：IPv4 按单个地址、IPv6 按 /64（沿用 `networkSegment`）。第 3 个直接 `429 ai_ip_busy`，带 `Retry-After`。
- SSE 回复在下游写入出现背压后开始计时，60 秒内没有任何排空进展就中止上游、断开下游并释放槽位。
- 隧道 `originRequest` 增加 `connectTimeout: 5s`、`keepAliveTimeout: 8s`，`ingress validate` 通过，`cloudflared-ielts.service` 已重启。
- 全部测试通过；公网正常讲题（流式）与写作改卷均可用。

## 代码改动

### `bankserver/ai-gateway.mjs`

1. **请求体读取（`readBody`，:136）**
   - 新增 `policy = { totalMs, minRate, graceMs }`：总时长上限、最低平均速率、宽限期。
   - `setTimeout` 到期即中止；每 500 ms 按累计字节/耗时判定，即使一个字节都没到也能发现停滞。
   - 失败统一抛 `GatewayError(408, "upload_timeout")`，`req.pause()` 后由 `sendJson` 带 `Connection: close` 收尾。
   - 原有的 `Content-Length` 超限 413、读取中超限 413 行为不变。
2. **并发槽顺序（:474-497）**
   - 旧顺序：`acquire` → 读请求体。现在：读完请求体 → 校验 → `segmentGate.enter` → `acquireWriting`/`acquire`。
   - 校验点：写作路由先做一次 `JSON.parse`（与评分端 `inputError()` 同为 400 `invalid_request`）；转写先检查能力与语言；讲题/识图先跑 `readChat`/`imageChat`，无效请求连队都不排。
   - 注意：额度（分钟/日/全站）仍在身份校验后立刻记账，所以慢上传会消耗请求者自己的请求计数，但不再占并发槽；这是有意保留的，避免用慢上传探测免费额度。
3. **单网段在途上限（`createSegmentGate`，:172）**
   - 键就是 `clientKey(req)` 的返回值，即 Cloudflare 真客户端网段（IPv4 单地址 / IPv6 /64）。
   - 进入后返回 `leave`，在 `finally` 中释放（含入队等待期间），异常路径不会漏计数。
4. **下游停滞保护（`createStallGuard` :191 / `writeFrame` :302 / `relayStream`）**
   - `res.write` 返回 `false` 时启动 60 秒定时器，`drain` 到达即清除；定时器触发用 `GatewayError(408, "downstream_timeout")` 中止 `stall.signal`。
   - `lifetime` 现在由 `client 断开 + 90 秒总时长 + 停滞信号` 三者组成，任一触发都会取消上游 `fetch`。
   - 捕获到停滞时直接 `res.destroy()`（此时连接已不可用，写不回错误帧），`finally` 正常释放槽位与网段计数。
5. **可调环境变量**（默认即需求值，无需配置）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `BANK_AI_UPLOAD_MS` | 30000 | 请求体读取总时长 |
| `BANK_AI_UPLOAD_BPS` | 4096 | 最低平均速率（字节/秒） |
| `BANK_AI_SEGMENT_CONCURRENCY` | 2 | 单网段在途生成请求上限 |
| `BANK_AI_STREAM_STALL_MS` | 60000 | 下游停滞中止期限 |

### `bankserver/test-ai-gateway.mjs`

原来的「8 个挂起上传占满生成槽、排队 2.5 秒后 429」用例依赖旧行为，已改为新语义：8 个慢上传在途时，下一个请求 10-20 ms 内直接得到 400，证明它们不占槽。其余额度、输入上限用例未改。

### `~/.cloudflared/ielts-bank.yml`

```diff
 originRequest:
   httpHostHeader: <内部标识，未变>
+  connectTimeout: 5s
+  keepAliveTimeout: 8s
```

两者只作用于 cloudflared→源站（回环）的连接建立与空闲回收；上传和 SSE 的保护在应用层完成。

## 验证

| 命令 | 结果 |
| --- | --- |
| `node --test bankserver/ai-m4.test.mjs` | 3 项通过：IPv6 /64 归并到同一段、第 3 个进入被 429、释放后可再进；下游背压 60 ms 触发 `downstream_timeout` 且正常 drain 不触发；请求体停滞/50 B/s 慢速均 408、512 B 正常、2048 B 超 1024 上限 413。 |
| `node bankserver/test-ai-gateway.mjs --local-only` | 「8 个慢上传在途，下一个请求 13 ms 直接 400」；原有日额度持久化、分钟额度、两层 token 额度、输入上限全部通过。 |
| `node bankserver/test-m4-live.mjs` | ① 临时实例（回环随机端口，`BANK_AI_UPLOAD_MS=1200`）：8 个慢上传在途时正常请求 262 ms 得到 400；8 个慢上传全部 408。② `127.0.0.1:18780`：两个流式讲题在途时第 3 个 429 `ai_ip_busy` 且带 `Retry-After`；两个流都完整收到 delta 与 `[DONE]`；释放后同网段可继续请求。 |
| 线上配置慢速检查（`tmp/opencode/m4-prod-check.mjs`，只发 2 条回环连接） | 默认 30 s/4 KB/s 下，两条约 3 B/s 的上传在 1.7 s 被 408 断开；紧接着的正常流式讲题 200 且收到 `[DONE]`。 |
| `node bankserver/test-secfix-live.mjs` | 本机与公网都通过：健康检查、目录、题包下载与 SHA-256、`If-Range` 续传 206、流式讲题 SSE、写作改卷（本机 Task 1 144 词判未达 150；公网 Task 2 286 词判已达 250）。 |
| `cloudflared tunnel --config ~/.cloudflared/ielts-bank.yml ingress validate` | `OK` |
| `systemctl --user restart bankserver.service` / `restart cloudflared-ielts.service` | 两个单元 `active`；bankserver MainPID 134629，`NRestarts=0`；重启后 `curl /healthz` 200，公网 `https://ielts.deepresearcharena.com/healthz` 200；12 分钟内 journald 无 `event:"error"`。 |

日志：单元与额度测试（`reports/ds/server-m4-tests.log`） · M4 集成测试与正常流程（`reports/ds/server-m4-live.log`）

公网只做了正常流程（讲题、改卷、下载），没有对公网发慢上传或并发流量；慢上传与并发用例只在本机回环（127.0.0.1:18780 与临时实例）运行。

## 限制与注意

- **停滞计时只在出现背压时开始**：客户端停止读取但内核发送缓冲能吸收整个回复时不会触发 60 秒计时，这类请求由原有 90 秒总时长兜底。60 秒路径用「永远不 drain 的假流」做了单元测试，没有用真实慢读客户端压测（要占满回环缓冲需要数 MB，属于压测范围）。
- **共享出口**：同一 NAT/校园网出口的多个用户共用一个访问码时共享「2 个在途」上限，第 3 个会收到 429。客户端对所有 429 统一提示「AI 请求过多，请稍后重试」，无需改客户端；`Retry-After` 为 1 秒，只作提示。
- **IPv6 /64 只做了单元测试**：本机没有可用 IPv6 出口，线上流量经 Cloudflare，源站看到的是 `CF-Connecting-IP` 归并后的网段。
- 新增错误码 `ai_ip_busy`（429）与 `downstream_timeout`（408）；`upload_timeout` 复用原有码。
- 转写（单并发 70 秒）现在也要先读完 15 MB 以内的请求体才占媒体槽，慢上传同样无法独占。

## 回滚

```sh
B=jfxz-backup/ds-server-m4-20261207-195454
cp -a $B/ai-gateway.mjs $B/test-ai-gateway.mjs ./bankserver/
cp -a $B/ielts-bank.yml ~/.cloudflared/
rm -f ./bankserver/ai-m4.test.mjs ./bankserver/test-m4-live.mjs
systemctl --user restart bankserver.service cloudflared-ielts.service
```
