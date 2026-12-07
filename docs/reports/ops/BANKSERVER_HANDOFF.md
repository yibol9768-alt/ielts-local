# 雅思训练题库服务部署交接

## 本机服务

用户 `liuyibo` 的 `bankserver.service` 已启用，监听 `127.0.0.1:18780`。该用户的 systemd linger 已开启，重启主机后用户服务可在登录前启动。公网入口见末尾部署记录。

| 路径 | 用途 |
|---|---|
| `./bankserver/server.mjs` | Node.js v24 只读服务 |
| `bankserver/index.html`、`bankserver/favicon.svg` | 首页和站点图标，随服务代码部署 |
| `./bankserver/bankserver.service` | 用户单元源文件，已用 systemd 链接并启用 |
| `./bankserver/catalog.source.json` | 目录源配置，发布完成后服务自动读取 |
| `./bankserver/packs/<id>/<version>.ieltspack` | 已发布包 |
| `bankserver/app/latest.json`、`bankserver/app/<file>.dmg` | Mac 版发布清单与磁盘映像，沿用题库访问码 |
| `./bankserver/.work/` | 发布锁及构建暂存目录 |
| `~/.config/jfxz/bank-access-code` | `BANK_ACCESS_CODE_FILE` 指向的访问码文件，权限 `0600` |

```bash
systemctl --user status bankserver.service
systemctl --user is-enabled bankserver.service
systemctl --user start bankserver.service
systemctl --user stop bankserver.service
# 改过 unit 时先执行 systemctl --user daemon-reload
systemctl --user restart bankserver.service
journalctl --user -u bankserver.service -n 40 --no-pager
ss -ltn 'sport = :18780'
curl --noproxy '*' -fsS http://127.0.0.1:18780/healthz
```

健康检查返回 HTTP 200 和 `{"ok":true,"service":"ielts-bankserver","api":1}`。从同机调用 v1 接口可检查目录和实际文件；健康检查只确认 HTTP 服务在运行。

## Mac 版下载

首页「下载 Mac 版」表单通过同源 HTTPS 请求传递 `X-Access-Code`，获取版本后下载映像。访问码不进入下载 URL。两个接口均支持 `GET` 和 `HEAD`，缺码返回 `401`，错码返回 `403`，触发错码冷却时返回 `429`。

| 路径 | 用途 |
|---|---|
| `/v1/app/latest.json` | 获取 `version`、`file`、`path`、`sizeBytes`、`sha256` |
| `/v1/app/<file>.dmg` | 下载清单指定的安装镜像。支持 `Range`、`ETag`、`If-Range`、`If-None-Match` |

当前镜像为 `IELTS-Trainer-0.1.0-mac-universal.dmg`，245,944,386 字节，SHA-256 为 `526f3c47e514d941ea5b8870dd890a6181b27fcc83ca6186f130fbd9f08902e5`。本机和公网均复验了访问码、`HEAD` 与 `Range`，本机完整下载的 SHA-256 一致。

发布新版时，先校验 `.dmg` 和其中应用的签名，将映像以新的文件名写到 `bankserver/app/`，再原子替换 `latest.json`。清单从磁盘读取，无需为仅替换版本而重启服务。回滚可将清单切回旧文件。隧道现有 `/v1/*` 路由涵盖此接口。下载响应标记为 `private, no-store, no-transform`，需继续绕过共享缓存。

使用下方的 `bank_curl` 复查授权状态和 `Range`。命令不输出访问码。

```bash
curl -s -o /dev/null -w '%{http_code}\n' "$base/v1/app/latest.json"
curl -s -H 'X-Access-Code: [已清洗]' -o /dev/null -w '%{http_code}\n' "$base/v1/app/latest.json"
release=$(bank_curl -f "$base/v1/app/latest.json")
app_path=$(node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).path' <<< "$release")
bank_curl -I "$base$app_path"
bank_curl -D - -o /dev/null -H 'Range: bytes=0-63' "$base$app_path"
```

最终用户的操作步骤见 [Mac 安装说明](../../../docs/INSTALL-mac.md)。

## 发布和版本回滚

在发布目录用 `./publish --list` 查看目录。构建命令以 4 GiB 内存上限运行。每次发布先构建、用本地 CLI 校验、计算整包 SHA-256，再切换目录。包 ID 保持稳定，版本自动递增。

```bash
cd ./bankserver
./publish --list

# 导出题库，示例为更新小作文包
systemd-run --user --scope -p MemoryMax=4G ./publish --source ../data \
  --album 2073433017335480321 --id writing-task1 --name '写作 · 小作文高频' \
  --category 写作 --access code --description '学术类小作文高频练习'

# 拼写、词表、听写及其引用媒体
systemd-run --user --scope -p MemoryMax=4G ./publish --global --source ../data \
  --id wordlist-spelling --name '拼写与词表 · 听力机经词' \
  --category 词表 --access code --description '听力机经词拼写、词表与听写练习'

# 答案齐备后，批量发布八个阅读和听力专辑
systemd-run --user --scope -p MemoryMax=4G ./publish --all-reading-listening

# 自有模考包生成后发布
systemd-run --user --scope -p MemoryMax=4G ./publish --from-pack ../aibank/out/starter.ieltspack \
  --id starter-mock-1 --name '入门模考 · 第 1 套' --category 阅读 --access public

# 调整可见性或切回上一版
./publish --set-access writing-task1 code
./publish --rollback writing-task1
```

批量命令在构建前检查至少有 600 个答案 JSON，并检查每个有题目的卷面是否逐题具备可用答案。非卷面的机经和背景资料无需答案。批量构建全部通过后一次切换目录。详情见[开发验收报告](../server/bankserver.md)。

每个包保留当前和上一版。回滚会把上一版重新设为目录当前版并保留当前访问策略。已下载到客户端的副本需在客户端重新下载或重装；需要让客户端识别为新版本时，以原有包 ID 重新发布修复后的题包。改为 `code` 立即覆盖当前和上一版 URL，已下载副本仍在客户端。

## 命名 Cloudflare Tunnel

已部署的命名隧道通过 `~/.cloudflared/ielts-bank.yml` 将 `ielts.deepresearcharena.com` 的精确路径 `/`、`/favicon.svg`、`/healthz` 和 `/v1/*` 转发到 `http://127.0.0.1:18780`，其余请求由隧道返回 404。证书 `~/.cloudflared/cert.pem` 用于管理隧道和 DNS，运行使用该隧道的专用 JSON 凭据。[Cloudflare 本地管理隧道](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/) · [ingress 配置和验证](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/)

```bash
~/.local/bin/cloudflared tunnel --config ~/.cloudflared/ielts-bank.yml ingress validate
~/.local/bin/cloudflared tunnel info ielts-bank
systemctl --user status cloudflared-ielts.service
journalctl --user -u cloudflared-ielts.service -n 40 --no-pager
```

cloudflared 转发时覆盖源站请求的 `Host`。题库服务通过 `~/.config/systemd/user/bankserver.service.d/20-ielts-tunnel.conf` 读取同一个专用源站标识，仅对回环连接且标识匹配的请求使用有效的 `CF-Connecting-IP`。直连回环请求按连接 IP 限速。该标识保存在权限为 `0600` 的隧道配置与 `~/.cloudflared/ielts-bank-origin.env` 中。变更标识时须同步两处，然后重启题库和隧道服务。

## 无域名时的临时入口

临时联调可在前台运行下面的命令，使用输出里的 `https://…trycloudflare.com` 地址。Quick Tunnel 会把该主机名的请求都转给题库服务，应用只处理指定接口；命名隧道提供 ingress 路径过滤。须先确认临时联调允许使用该入口，以及 `cloudflared` 默认目录没有干扰 Quick Tunnel 的配置。结束时在前台按 Ctrl+C。

```bash
~/.local/bin/cloudflared tunnel --url http://127.0.0.1:18780
```

随机域名每次启动会变，进程退出时失效；当前文档列出 200 个并发请求上限、超限返回 429、无 SSE 和无可用性保证。保留命名隧道作为稳定入口。[Cloudflare Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

## 公网验收

浏览器和客户端使用 HTTPS。保持源站在回环地址，防火墙无需放行 18780。导出数据保持 `code`；只有有权公开的内容使用 `public`。访问码只在 `X-Access-Code` 请求头传输，避免将该头写到访问日志、调试跟踪或代理日志。题包和目录均要求绕过共享缓存。验证错码限速时使用独立测试客户端，因为尝试触发冷却后，该客户端的正确码也会暂时收到 429。

以下 Bash 示例需要能读取本机码文件。复查源站时将 `base` 改为 `http://127.0.0.1:18780`。认证头以 stdin 交给 curl，关闭 shell 跟踪并避免 curl 的 verbose 或 trace。

```bash
set +x
base=https://ielts.deepresearcharena.com
export BANK_ACCESS_CODE_FILE=~/.config/jfxz/bank-access-code
bank_curl() {
  printf 'X-Access-Code: %s\n' "$(cat "$BANK_ACCESS_CODE_FILE")" |
    curl -sS --header @- "$@"
}

curl -fsSI "$base/"
curl -fsSI "$base/favicon.svg"
curl -fsS "$base/healthz"
curl -sS -o /dev/null -w '%{http_code}\n' "$base/admin"  # 404
curl -fsS "$base/v1/catalog"                             # 仅 public
curl -sS -o /dev/null -w '%{http_code}\n' -H 'X-Access-Code: [已清洗]' "$base/v1/catalog"  # 403
bank_curl -f "$base/v1/catalog"                          # 当前全部题包
pack="$base/v1/packs/wordlist-spelling/1.ieltspack"       # 版本以目录为准
curl -sS -o /dev/null -w '%{http_code}\n' "$pack"        # 401
bank_curl -I "$pack"                                    # 200、长度、ETag、Accept-Ranges
bank_curl -D - -o /dev/null -r 0-99 "$pack"             # 206 和 Content-Range
```

拿 HEAD 的 ETag 原值发送 `If-None-Match` 应返回 304；带相同 ETag 的 `If-Range` 应续传，越界单段 Range 应返回 416。下载到临时文件后将 `sha256sum` 与目录的 `sha256` 比较，再用以下命令校验包内文件。较大的听力包也要经公网实测完整下载和中断续传。

```bash
downloaded_pack=/替换为实际路径/下载的题包.ieltspack
systemd-run --user --scope -p MemoryMax=4G node ./localapp/pack/cli.mjs verify "$downloaded_pack"
```

## 部署记录

2026-12-06 UTC。公网地址为 [ielts.deepresearcharena.com](https://ielts.deepresearcharena.com/)。

| 项目 | 实际部署 |
|---|---|
| 隧道 | `ielts-bank`，UUID `8b9e05bb-2553-4bac-a46c-49fb7ba7dcaf` |
| DNS | `ielts.deepresearcharena.com`，代理 CNAME，指向 `8b9e05bb-2553-4bac-a46c-49fb7ba7dcaf.cfargotunnel.com`，记录 ID `9807104fdf8a32981e46797a933266d4` |
| 用户单元 | `cloudflared-ielts.service`，`active`、`enabled`、`Restart=on-failure`，用户 `Linger=yes` |
| 配置 | `~/.cloudflared/ielts-bank.yml`、`~/.cloudflared/ielts-bank-origin.env`，与隧道凭据均为 `0600` |
| 源站 | `bankserver.service`，`127.0.0.1:18780` |

创建前在 DNS API 按完整记录名核对为零条，创建后核对为上述一条代理 CNAME。Cloudflare 变更仅为该记录和命名隧道。

公网返回 `/healthz` 200、非入口路径 404、已知路由 CORS 预检 204。目录无码返回 1 个公开包，正确码在首批验收时返回 4 个包，阅读和听力专辑补发后返回全部 12 个包。受保护的 `writing-task2` v1 无码下载返回 401，带码完整下载返回 200，从 101,782 字节偏移续传返回 206，两次下载的完整内容均为 286,159 字节且 SHA-256 匹配目录。目录和下载均观察到 `CF-Cache-Status: DYNAMIC`。前 10 次错码返回 403，第 11 次返回 429，带 `Retry-After: 300`，冷却自然结束后正确码恢复到 200。详见[首批公网验证结果](../server/bankserver.md#首批公网验证结果)。

### 首页上线

2026-12-06 16:28 UTC。部署 `bankserver/index.html` 和 `bankserver/favicon.svg`，在命名隧道新增精确的 `/` 和 `/favicon.svg` 入口，保留原有 API 入口和 404 兜底。校验 ingress 后重启 `bankserver.service` 和 `cloudflared-ielts.service`，两个用户单元均为 `active (running)`。DNS 无变更。

公网首页、图标、健康检查和目录均返回 200。Chromium 中首页显示服务正常和 1 个公开题包。桌面与手机的浅色和深色截图存于 bankserver/screens/（`bankserver/screens`）。详见[首页上线验收](../server/bankserver.md#首页上线验收)。

### 回滚公网入口

停用入口并撤掉题库专用的 systemd 配置。题库继续通过回环地址提供服务。

```bash
systemctl --user disable --now cloudflared-ielts.service
rm ~/.config/systemd/user/bankserver.service.d/20-ielts-tunnel.conf
systemctl --user daemon-reload
systemctl --user restart bankserver.service
curl --noproxy '*' -fsS http://127.0.0.1:18780/healthz
```

在 Cloudflare 管理界面核对 DNS 记录的名称、类型和目标，再删除该项目的专用 CNAME。

停用后可保留隧道与本机配置以便恢复。永久撤除时，在删除专用 CNAME 并停止连接器后执行 `~/.local/bin/cloudflared tunnel delete 8b9e05bb-2553-4bac-a46c-49fb7ba7dcaf`。

## 内置 AI 网关

AI 与题包共用部署入口和访问码。公网 `/v1/*` 隧道路由已覆盖 AI。应用主进程把 `X-Access-Code` 发送到当前题库源。服务器复用错码限流，仅在回环隧道专用 Host 匹配时采信 `CF-Connecting-IP`。

| 接口 | 请求 | 结果 |
|---|---|---|
| `GET /v1/ai/status` | 访问码 | `{capabilities:{chat,transcribe,vision}}`，模型探测缓存 10 秒 |
| `POST /v1/ai/chat` | JSON，字段 `messages,temperature?,max_tokens?,stream?,response_format?` | OpenAI 兼容 JSON 或 SSE。服务端固定模型。 |
| `POST /v1/ai/transcribe?language=en` | 原始音频字节，标准音频 MIME | `{text,segments:[{start,end,text}]}`，时间单位为秒 |
| `POST /v1/ai/vision` | 原始 PNG、JPEG、WebP 或 GIF 字节 | `{text,usage?}`，识别原文由应用展示并让用户确认 |

无码、错码分别返回 401 `access_code_required`、403 `bad_access_code`。并发排队和额度错误返回 429、`Retry-After` 和 `retryAfterSeconds`。AI journal 字段为时间、接口、HMAC IP 摘要、token 数和耗时。持久额度在用户 systemd 状态目录 `ielts-bankserver-ai` 内，重启保留。聊天生成使用本机 DeepSeek 隧道，密钥在服务端按 OpenCode 的文件引用读取。

### 限额、熔断与内部测试额度（X2 修复后）

- 读请求体阶段单独限流：全站 16 个、单 IP 段 3 个（`BANK_AI_READ_CONCURRENCY` / `BANK_AI_READ_SEGMENT_CONCURRENCY`），超出 429 `ai_read_busy`；每个请求体只在内存保留该路由上限（聊天 1 MiB、识图 8 MiB、转写 15 MiB、写作 256 KiB），超出 413 `body_too_large`。
- 上传总时限按大小放宽：`BANK_AI_UPLOAD_BASE_MS`（默认 30000）+ 大小 / `BANK_AI_UPLOAD_PACE_BPS`（默认 16384），封顶 `BANK_AI_UPLOAD_MAX_MS`（默认 900000，即 15 分钟）；最低平均速率 `BANK_AI_UPLOAD_BPS`（4096）仍然生效。超时返回 408 `upload_timeout`，客户端可据此提示“网络太慢、可重试”。
- token 额度一律按实际用量结算：有上游 usage 用 usage，否则按“输入预留 + 已下发字符”，首帧前中止结算 0，多余预留退回。
- 访问码熔断：全站错码阈值 `BANK_ACCESS_GLOBAL_MAX`（默认 200 次/小时，同一 IP 段每分钟最多计 1 次），最近 30 天用正确码成功过的 IP 段进入白名单、熔断期间照常验证；熔断期间白名单外的新验证按 `BANK_ACCESS_FUSE_DELAY_MS`（默认 2000）逐次延迟、全站排队，每小时上限 `BANK_ACCESS_FUSE_MAX`（默认 60）。清除熔断状态：删除 `%S/ielts-bankserver-ai/access-guard.sqlite` 中 `breaker` 表，或停服后删库；换码后预期有一段失败高峰。
- 内部测试额度：本机回环请求带 `X-Internal-Test`（值为 `~/.config/jfxz/internal-test-token` 的内容，文件 600 权限，可按 `BANK_INTERNAL_TEST_TOKEN_FILE` 覆盖路径）时计入独立的内部桶，不占用户 IP 与全站预算，也不受按 IP 段的并发门限制；额度 `BANK_AI_INTERNAL_DAY_TOKENS`（默认 3000000/日）、`BANK_AI_INTERNAL_DAY_REQUESTS`（默认 20000/日）与每分钟桶，用尽返回 429 `ai_internal_quota`。不带该头的回环请求行为不变。

### 本机转写

```bash
cd .
systemd-run --user --scope -p MemoryMax=6G uv venv bankserver/.work/ai-venv
systemd-run --user --scope -p MemoryMax=6G uv pip install --python bankserver/.work/ai-venv/bin/python 'faster-whisper==1.2.1'
systemd-run --user --scope -p MemoryMax=6G hf download Systran/faster-whisper-base.en \
  config.json tokenizer.json model.bin vocabulary.txt --local-dir bankserver/.work/ai-whisper --max-workers 2
systemctl --user daemon-reload
systemctl --user restart bankserver.service
systemd-run --user --scope -p MemoryMax=6G node bankserver/test-ai-gateway.mjs
```

Whisper 使用英语 base.en、CPU int8 和四线程，同时只运行一个转写进程。单段最长 180 秒，系统服务内存上限 6 GiB。视觉识别由同一模型服务处理。运行验证在进程内读取访问码文件，避免用 shell 参数传入码。部署参数与额度详见 [开发交接](../server/HANDOFF_DEV.md#ai-网关维护)。
