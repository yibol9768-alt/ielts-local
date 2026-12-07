# 题库服务安全修复与写作字数验收

## 本版改动

- **H1 访问码。** IPv4 按单 IP 计数，IPv4 映射地址归入相同 IPv4，IPv6 按 /64 计数。每个网段 1 分钟内累计 5 次比较失败，错码进入 5 分钟冷却。全站滚动 1 小时累计 12 次比较失败后熔断，首次暂停 1 小时。恢复后 1 小时内再次触发会翻倍，最长 24 小时。熔断状态保存到服务状态目录的 SQLite，重启保留，并记录无凭证的 `access_code_fuse_open` 日志。带码验证至少等待 175 毫秒，合法格式的候选使用固定长度 SHA-256 摘要和 `timingSafeEqual` 比较。访问码沿用原配置。
- **M3 同出口正常访问。** 网段冷却期间，正确码可以通过，错误码返回 429。冷却网段的每一次错误比较也消耗全站预算，避免通过这个放行逻辑绕过总上限。全站熔断在比较前拦住所有带码验证，统一返回 429 和 `Retry-After`。因此全站熔断会暂时影响正确码用户，无码公开题包及健康检查仍可用。
- **H1 AI 额度。** 每个访问码与网段组合复用原有的分钟和日额度。全站额外共享每个 UTC 日 2,000 次请求和 300 万 token 的预算。单次调用先预留预算，再按上游报告的用量结算，缺少报告时保留预留值。两层额度在同一个 SQLite 事务中检查并记账，重启后保留。新全站额度从部署后累计。
- **写作讲评。** 服务端沿用评分端的单词计数规则，Task 1 和 Task 2 分别比对 150、250 词。评分、样本比较和讲评提示都收到服务端字数、门槛及是否达到的事实，并要求模型不得自行估算。评分依据与讲评检查明确的字数及篇幅判断。发现矛盾时重新生成一次，有冲突的句子仍在时将其剔除，保留同段其余句子。TR/TA 固定显示服务端计数，批注和提分清单也经过一致性过滤。

### 六位码时间估算

假设访问码在 100 万个六位组合中等概率选取，候选无重复，按对猜测方最有利的每小时 12 次失败计算，平均命中序号为 500,000.5，约 **4.75 年**。这还未计入指数退避。估算取决于访问码的不可预测性。

## 验证

| 命令 | 结果 |
| --- | --- |
| `systemd-run --user --scope -p MemoryMax=6G node --test bankserver/access-guard.test.mjs bankserver/ai-quota.test.mjs bankserver/grader/scorer.test.mjs bankserver/grader/scorer-v2.test.mjs` | 19 项通过。覆盖 IPv6 归并、网段锁定放行正确码、熔断比较前拒绝、退避与重启持久化、AI 全站请求与 token 预算、151／97／612／286 词的重生成及回退。 |
| `systemctl --user restart bankserver.service`，再检查 `is-active` 和本机 `/healthz` | 服务 active，最终重启 PID 109168，`NRestarts=0`，源站健康检查 HTTP 200。 |
| `systemd-run --user --scope -p MemoryMax=6G node bankserver/test-secfix-live.mjs` | 源站与公网均完成受保护目录、完整题包下载及 SHA-256 校验、带 If-Range 的续传、流式讲题和真实改卷。Task 1 的 144 词讲评为未达到 150，公网 286 词 Task 2 样本讲评为已达到 250。 |

两组测试均在前台等到退出。HTTP 验收为日志证据，无界面截图。公网只走正常流程。 单元测试（`reports/secfix-server-tests.log`） · 线上冒烟（`reports/secfix-server-live.log`）

## 下一版

- **M4** 在全局生成槽之外完整读取请求体，增加上传读取总超时、最低传输速率、按 IP 网段限制在途请求。SSE 设置上游读取进度与下游背压期限，限制输出积压。
- **低风险项** L4 为下载增加无进展断连及连接总数限制。L5 只允许目录明确存在的版本。L7 为音频解码进程加内存限制。L8 评估通用系统指令是否继续开放。
- **Cloudflare 隧道** 命名隧道配置通过 `cloudflared tunnel ingress validate`，`originRequest` 当前只有专用源站主机标识。可将回环源站的 `connectTimeout` 设为 5 秒，将空闲连接的 `keepAliveTimeout` 设为 8 秒，与源站 10 秒的 keep-alive 配合。两项为源站连接及空闲超时，上传和 SSE 读取保护仍在应用层实施。 [Cloudflare 隧道源站参数](https://developers.cloudflare.com/tunnel/reference/origin-parameters/)
- **Cloudflare 仪表盘** 按题库主机名将 `/v1/ai/*` 和题库下载路径分开计数，先观察正常客户端与共享出口的峰值。套餐支持时，优先用源站 403 响应计数并给共享出口留余量，避免正常重试和续传触发。机器客户端使用 429，避免交互式挑战。对受保护响应维持缓存绕过。边缘计数按机房分布，全站熔断由源站负责。 [WAF 限速参数](https://developers.cloudflare.com/waf/rate-limiting-rules/parameters/) · [Cloudflare 计数范围](https://developers.cloudflare.com/waf/rate-limiting-rules/request-rate/)
