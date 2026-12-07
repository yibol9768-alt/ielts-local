# 内置 AI 网关验收

题库服务已部署内置 AI。应用主进程用当前题库源和已保存的访问码调用网关。讲题、整卷总结、写作与口语改卷、词汇助手、录音转写、拍照识别、教练聊天与每日消息沿用已有入口。主进程启动时清除旧 SQLite 自定义 AI 配置和密钥，继续读取原有对话与调用记录。学习教练所调用的 AI 方法签名保持兼容。

网关复用题库访问码校验和错码冷却。生成与媒体请求共享 8 个并发槽位，排队超时返回 429 和 `Retry-After`。每个 IP 默认每分钟 24 次、20 万 token，每个 UTC 自然日 300 次、40 万 token。额度入账使用 SQLite，服务重启后继续生效。生成上限为 4000 token，文本消息合计上限为 160000 UTF-8 字节，音频限 15 MiB、180 秒，图片限 8 MiB。AI 日志只含时间、IP 的 HMAC 摘要、接口、token 数和耗时。对话流出口只发送可用内容、结束原因及用量，服务端模型和认证细节留在服务端。

上游已实测支持图片转写。录音用本机英语 Whisper base.en，CPU int8、最多四线程，同时只跑一个转写进程。服务端配置及部署方法见 [部署交接](../ops/BANKSERVER_HANDOFF.md#内置-ai-网关) 与 [开发交接](HANDOFF_DEV.md#ai-网关维护)。

## 前端契约

`GET /ai/status` 成功时的 `data` 含 `provider: "builtin"`、`status: "ready" | "unavailable"` 和三项能力开关 `capabilities: {chat, transcribe, vision}`。设置保存后重新取状态即可。原有聊天 `meta/delta/done/error` 事件及评分、媒体响应结构保留。

| 错误码 | 前端处理 |
|---|---|
| `AI_NEEDS_ACCESS_CODE` | HTTP 401，引导填写访问码 |
| `ACCESS_CODE_INVALID` | HTTP 403，引导更新访问码 |
| `AI_RATE_LIMITED` | HTTP 429 或 SSE `error`，`data.retryAfter` 和顶层 `retryAfter` 为秒数，JSON 响应也带 `Retry-After` |
| `AI_UNAVAILABLE` | HTTP 503 或 SSE `error`，提示暂时不可用 |
| `AI_CAPABILITY_UNAVAILABLE` | HTTP 503，`data.capability` 为 `vision` 或 `transcribe`，可提示手输 |
| `AI_MEDIA_UNREADABLE` | HTTP 422，提示重录、重拍或手输 |
| `AI_BODY_TOO_LARGE` | HTTP 413，提示缩小文件 |

完整接口见 主进程 AI API（`localapp/app/dist-electron/main/ai/API.md`）。

## 验证

以下命令从项目根目录前台执行。访问码由测试进程从文件读取。

```bash
systemd-analyze --user verify bankserver/bankserver.service
systemctl --user daemon-reload
systemctl --user restart bankserver.service
systemctl --user is-active bankserver.service cloudflared-ielts.service
systemd-run --user --scope -q -p MemoryMax=6G node bankserver/test-ai-gateway.mjs
systemd-run --user --scope -q -p MemoryMax=6G node bankserver/test-ai-gateway.mjs --media
```

- 本机和公网均验证了 401、403、200 和三个能力开关。健康检查和鉴权题库目录也通过。隔离服务验证了占满 8 个槽后排队可继续、超时返回 429 和 `Retry-After`、分钟和每日请求数与 token 限额、重启保留每日计数、直连伪造 Cloudflare 请求头不能换配额，以及文本和媒体大小上限。
- Cloudflare 公网流式首个正文增量在 1.531 秒到达，8.423 秒收到 `[DONE]`，共 244 段正文增量。请求中的自选模型名被忽略。联调期间出现过一次 Cloudflare 530，随后重复执行完整网关验收通过。
- Kokoro 英语 WAV 从本机上传，转成 Opus/WebM 后从公网再传。分别耗时 7.799 和 11.307 秒。两次均 1 个词差异 / 21 词，WER 4.76%，差异是 `neighbours` 与 `neighbors` 的英美拼写。WER 忽略大小写和标点。
- 公网识别合成手写体图片与参考文本逐词一致，0/21 词错误，最终复测耗时 2.072 秒。识别测试使用同一张图复测。 测试原图（`reports/ai-gateway-handwriting.png`） · 实际 OCR 输出对照图（`reports/ai-gateway-ocr-result.png`）

Electron 41 回归使用独立目录内的应用副本，将 SQLite 原生模块换成项目已有的 Linux Electron ABI 版本。命令验证模拟网关的错误字段、旧配置删除、聊天历史、讲题证据、整卷总结降级、批改和媒体契约，并使用两份实际题包通过公网跑真实 AI。

```bash
stage=bankserver/.work/ai-electron-fixture
XXGG_LOCAL_PORT=28437 AI_TEST_BANK_CODE_FILE=~/.config/jfxz/bank-access-code \
  systemd-run --user --scope -q -p MemoryMax=6G \
  linux-run/node_modules/electron/dist/electron --no-sandbox --ozone-platform=headless --disable-gpu \
  "$stage/dist-electron/main/ai/test/integration.mjs" \
  bankserver/packs/reading-dec-high/1.ieltspack bankserver/packs/listening-yearly-high-01/1.ieltspack
```

最终整套 Electron 验收退出码为 0，真实调用均通过。

| 功能 | 真实验证 |
|---|---|
| 讲题 | 阅读、听力各 1 次，分别返回 2907、1733 字符 |
| 写作改卷 | Task 1、Task 2 各 1 次，分别 7.0 分 / 8 条批注、7.5 分 / 11 条批注 |
| 口语改卷 | 两份转写均为 6.5 分，分别返回 5 条、3 条批注，发音字段为 null |
| 教练聊天 | 2 次均收到完整回复，分别收到 200、168 段 |
| 整卷总结 | 返回 4775 字符，模型完成整份总结 |
| 每日督学 | 返回 160 字符，来源为 AI |

联调定位了两个问题。上游的默认推理模式有时耗尽正文预算，网关使用实测生效的关闭推理参数后，公网流式和真实业务用例通过。口语改卷解析保留可用评分并丢弃无法定位的批注，且从转写评分时固定将发音设为 null，回归测试覆盖了这些情况。 [vLLM 模型参数文档](https://recipes.vllm.ai/deepseek-ai/DeepSeek-V4.1-Flash)

```bash
localapp/scripts/build-mac.sh --no-data --out ./bankserver/.work/ai-gateway-mac-build
payload=bankserver/.work/ai-gateway-mac-build/payload
rg -a -l '18003|opencode/opencode\.json|deepseek-v4\.1-flash' "$payload/app.asar" "$payload/app.asar.unpacked"
```

构建退出码为 0。对 `app.asar` 和 `app.asar.unpacked` 的二进制 rg 扫描无命中。另用 Node 脚本在进程内读取服务端配置引用的实际密钥，对同一批文件逐字节扫描，无命中，扫描过程只输出通过状态。最终 ASAR 头部 SHA-256 为 `e768dd7b0d19b15aa1a17ceff4fdfe410ac159900260d831b4878d6de3989839`。

## 剩余验证范围

OCR 的样本只有一张合成手写体图，真实纸稿、潦草笔迹、暗光和透视畸变尚无数据。转写准确率来自一段已知的短英语录音。Linux 上已构建 macOS 应用载荷并执行内容扫描，Mac 签名、安装与发布由对应任务验收。
