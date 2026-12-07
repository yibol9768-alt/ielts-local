# 题库服务监控（ops）

雅思题库服务（`127.0.0.1:18780` + Cloudflare 隧道 `ielts.deepresearcharena.com`）的健康检查与自愈。
本目录新增于 2026-12-07，只做「看」和「拉起」，不改服务本身。

## 组成

| 文件 | 作用 |
| --- | --- |
| `healthcheck.sh` | 检查脚本。默认完整检查；`--units-only` 只查服务状态 |
| `ielts-healthcheck.service` / `.timer` | systemd --user timer：**每 5 分钟**完整检查 |
| `ielts-unitwatch.service` / `.timer` | systemd --user timer：**每 1 分钟**只看两个服务是否在跑 |
| `selftest.sh` | 自测（用假 unit + 注入地址/阈值，不碰生产服务） |
| `alerts.log` | 告警流水（超过 2 MB 自动滚一份 `alerts.log.1`） |
| `state/last-run-full.json`、`state/last-run-units.json` | 最近一次运行的结论 |
| `state/restarts/` | 重启限流记账 |

装到用户级 systemd 的是：

```
~/.config/systemd/user/ielts-healthcheck.{service,timer}
~/.config/systemd/user/ielts-unitwatch.{service,timer}
```

改过本目录的 unit 文件后要同步并重载：

```bash
cd ./bankserver/ops
cp -f ielts-healthcheck.service ielts-healthcheck.timer \
      ielts-unitwatch.service  ielts-unitwatch.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user restart ielts-healthcheck.timer ielts-unitwatch.timer
```

## 检查什么

完整检查（5 分钟一次，约 3 秒跑完）：

1. 本地 `GET http://127.0.0.1:18780/healthz` 必须 200 且 `{"ok":true}`；
2. 公网 `GET https://ielts.deepresearcharena.com/healthz` 必须 200（隧道链路）；
3. `bankserver.service`、`cloudflared-ielts.service` 必须是 active；
4. 磁盘 `/` 与 `/data`：可用 < 10 GiB 或使用率 > 92% 告警；
5. AI 网关：
   - 用**格式非法的假访问码**请求 `/v1/ai/status`，应为 403（证明网关路由和鉴权链路活着；
     非法格式不消耗访问码验证预算，也不消耗 AI 配额；注意访问码现在只用于 AI，
     题包已改为从 GitHub Release 下载，不再需要访问码）；
   - 直接探上游 `http://127.0.0.1:18003/v1/models`（密钥只在脚本内从 `opencode.json` 指向的文件读取，不落命令行、不打日志）；
   - 近 30 分钟 AI 生成请求（chat / grade/writing / vision）的失败率。

只查服务状态的看门狗（1 分钟一次，约 0.1 秒）：只看第 3 项和第 4 项里的 unit 状态，
不碰网络、不读日志，所以可以跑得很密。

## 异常时做什么

- 全部异常写 `ops/alerts.log`，一行一条，空格分隔的 key=value：

  ```
  2026-12-07T12:28:50Z key=tunnel_unit_down action=none repeats=0 detail=state=deactivating result=success
  ```

  `key` 是检查项，`action` 是采取的动作（`none` / `restart` / `restart-suppressed` / `restart-failed` / `restart-skipped` / `recovered`）。
  同一项持续异常时**不会每轮刷屏**：默认 30 分钟内只记一条，中间的次数累计在 `repeats` 里；
  但「重启/被限流/被跳过/恢复」这类动作事件每次都记，方便事后核对。

- 自动重启：

  | 现象 | 动作 |
  | --- | --- |
  | 本地 `/healthz` 不通，或 `bankserver.service` 不在跑 | `systemctl --user restart bankserver.service`，再复测一次 healthz |
  | 本地正常但公网 `/healthz` 不通 | `systemctl --user restart cloudflared-ielts.service` |
  | `cloudflared-ielts.service` 不在跑（含被 bankserver 重启连带停掉） | 同上 |
  | 磁盘、AI 网关、上游模型服务 | **只告警不重启**（AI 上游是共享的 h20 隧道，重启会打断别的项目；网关问题重启 bankserver 有丢请求风险，交人工判断） |

- 同一服务 30 分钟内最多重启 **2** 次，第 3 次只记 `restart_suppressed`，避免重启风暴。
- 有发布在跑时不重启：检测到 `bankserver/publish.mjs` 进程或 `.publish.lock` 被占用时，
  记 `restart_skipped reason=publish_in_progress`，下一轮再看。
- 每轮结束写 `state/last-run-full.json`（或 `last-run-units.json`），例：

  ```json
  {"t":"2026-12-07T12:35:03Z","mode":"full","local_healthz":true,"public_healthz":true,
   "bankserver":true,"cloudflared":true,"disk_root":"ok","disk_data":"ok",
   "ai_gateway":true,"ai_error_rate":0.01,"alerts":0,"restarts":0}
  ```

## 怎么看

```bash
# 最近一次结果
cat ./bankserver/ops/state/last-run-full.json
cat ./bankserver/ops/state/last-run-units.json

# 告警流水（含恢复记录）
tail -50 ./bankserver/ops/alerts.log
grep -v action=recovered ./bankserver/ops/alerts.log | tail   # 只看未恢复的异常

# timer 状态与下次触发时间
systemctl --user list-timers 'ielts-*'
systemctl --user status ielts-healthcheck.timer ielts-unitwatch.timer --no-pager

# 每轮执行日志
journalctl --user -u ielts-healthcheck.service -u ielts-unitwatch.service --since today

# 手动跑一轮（前台，带明细）
./bankserver/ops/healthcheck.sh --verbose
```

## 怎么停

临时停（保留开机自启配置、不影响已装的东西）：

```bash
systemctl --user stop ielts-healthcheck.timer ielts-unitwatch.timer   # 停止后续检查
systemctl --user disable ielts-healthcheck.timer ielts-unitwatch.timer # 连开机自启一起取消
```

重新启用：

```bash
systemctl --user enable --now ielts-healthcheck.timer ielts-unitwatch.timer
```

**维护提醒**：监控会自动拉起 `bankserver.service` 和 `cloudflared-ielts.service`。
要手动停这两个服务做维护，先停两个 timer，否则一分钟内就会被拉回来。

## 自测（不要在生产上停服务来测）

```bash
./bankserver/ops/selftest.sh
```

它会临时建两个假 unit（`ielts-selftest-bank.service`、`ielts-selftest-tunnel.service`），
用 `HEALTH_*` 环境变量把脚本指向假 unit、死端口和临时状态目录，跑 9 条用例：
全绿不告警、停 unit 被拉起、发布锁占用时跳过、30 分钟限流、本地 healthz 异常、公网异常、
磁盘阈值告警、`--units-only` 模式、两种模式并发跑。跑完自动删除假 unit 和临时目录，**不触碰生产服务**。

## 可调参数（环境变量）

| 变量 | 默认 | 含义 |
| --- | --- | --- |
| `HEALTH_MIN_FREE_GIB` | `10` | 磁盘可用空间下限（GiB） |
| `HEALTH_MAX_USED_PCT` | `92` | 磁盘使用率上限（%） |
| `HEALTH_RESTART_WINDOW` / `HEALTH_RESTART_MAX` | `1800` / `2` | 重启限流窗口与次数 |
| `HEALTH_ALERT_REPEAT` | `1800` | 同一告警重复记录的最小间隔（秒） |
| `HEALTH_AI_WINDOW_MIN` | `30` | AI 错误率统计窗口（分钟） |
| `HEALTH_AI_MIN_SAMPLES` / `HEALTH_AI_MAX_RATE` | `4` / `0.25` | 样本下限与失败率上限 |
| `HEALTH_BANK_UNIT` / `HEALTH_TUNNEL_UNIT` | `bankserver.service` / `cloudflared-ielts.service` | 监控的 unit |
| `HEALTH_LOCAL_HEALTHZ` / `HEALTH_PUBLIC_HEALTHZ` / `HEALTH_AI_STATUS_URL` | 见脚本 | 检查地址 |
| `HEALTH_STATE_DIR` / `HEALTH_ALERT_LOG` / `HEALTH_PUBLISH_LOCK` | 本目录 | 状态与日志位置（自测用） |

## 已知局限

1. **AI 错误率是近似值**：`server.mjs` 的 AI 路由访问日志只有 `route/ipHash/tokens/elapsedMs`，
   没有 `status`。所以失败率只能按「生成类请求 `tokens=0` 且耗时 ≥1s」估算（成功生成必然 tokens>0；
   客户端错误如 400/401/415/429 耗时极短，不计入），再加上 `event:"error"` 和任何路由的 5xx 计数。
   想要准确值，需要在 `server.mjs` 的 `res.on("close")` 日志里给 AI 路由补一个 `status` 字段（1 行改动，
   `server.mjs` 属 Mac 任务维护，本任务未改）。
2. **AI 上游探活**：`/v1/models` 探活只证明模型服务可达，不代表能生成（生成失败会在错误率里体现）。
   `h20-deepseek-tunnel.service` 是多个项目共用的，本监控只告警、不重启它。
3. `cloudflared-ielts.service` 里写了 `Requires=bankserver.service`，所以**每次重启 bankserver
   都会连带停掉隧道**，公网会断几秒到一分钟——现在由 1 分钟看门狗兜底，最慢约 70 秒恢复。
4. 检测周期决定恢复延迟：完整检查最慢 5 分钟，服务状态最慢 1 分钟；崩溃的进程本身还有
   systemd `Restart=on-failure` 兜底。
5. **不覆盖 GitHub Releases**：题包已改为从 `yibol9768-alt/ielts-local` 的 Release（`packs-2026-12-07`）
   下载，本监控只保证题库站自身（`/healthz`）和 AI 网关可用；GitHub 侧是否可下载没有纳入检查
   （如需要，建议发布后单独抽查一次，不必每 5 分钟轮询）。

## 事故记录

- 2026-12-07 20:24:33–20:27:00（新加坡时间）：执行本任务的验收测试时在生产环境手动停掉了
  `cloudflared-ielts.service`，当时 5 分钟 timer 的下一次触发在 20:28:50，加上主会话在 20:27:00
  手动拉起，公网出现约 2 分 27 秒的 530。此后**不再在生产上停服务做测试**，
  自愈逻辑一律用 `selftest.sh` 的假 unit 验证；同时把服务状态的检查周期压到 1 分钟。
