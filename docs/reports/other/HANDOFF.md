# 雅思训练 / IELTS Trainer · 项目交接

> 写给下一个接手的 agent。最后更新：2026-12-07。
> 本文件只描述现状和做法，不含任何密钥或访问码内容；所有凭据只写路径。
> 项目根目录：`.`。

---

## 0. 五分钟速览

| 项目 | 现状 |
|---|---|
| 产品 | Electron 桌面应用「雅思训练 / IELTS Trainer」，macOS 通用版 + Windows 11 x64 |
| 定位 | 全离线雅思练习（听/说/读/写/单词/学习计划）。安装包只含软件，题库按题包从自建题库站下载 |
| 当前版本 | 应用 0.2.3（`package.json`），已上 GitHub Release 与题库站；0.2.4（视觉精修 + 单包下载 + 安全低风险项）在做 |
| 题库站 | https://ielts.deepresearcharena.com ，源站 `127.0.0.1:18780`，访问码保护 |
| 公开仓库 | `github.com/yibol9768-alt/ielts-local`（只放我们自己的代码、补丁、文档） |
| 私有仓库 | `github.com/yibol9768-alt/ielts-local-data`（导出工具、题库数据、安装包、发布清单） |
| 本机关键常驻服务 | `bankserver.service`（18780）、`cloudflared-ielts.service`（隧道）、`h20-deepseek-tunnel.service`（模型 18003） |
| 数据规模 | `data/` 约 3.4 GB 媒体 + 352 MB 响应 + 618 套答案；题包 41 个左右（读/听/写/说/词表） |

最常用的几条命令：

```bash
# 服务状态与健康检查
systemctl --user status bankserver.service cloudflared-ielts.service
curl --noproxy '*' -fsS http://127.0.0.1:18780/healthz

# 构建 / 校验题包
node localapp/pack/cli.mjs build data --out tmp/x.ieltspack --id jfxz-all
node localapp/pack/cli.mjs verify tmp/x.ieltspack

# 串行发布题包（必须带 flock）
flock bankserver/.publish.lock node bankserver/publish.mjs --list

# 断网跑新前端（Linux 无头 Electron + 题库 mock）
frontend/tools/run-offline.sh tmp/cfg frontend/.work/bank 29239

# 发布门禁冒烟
node .qa/ds-A7/release-smoke.mjs localapp/dist-mac/payload/app.asar --expect-version <x.y.z>
```

---

## 1. 项目目标与用户要求

### 1.1 产品目标

用户要的是一个「能在自己 Mac 上用的雅思机考练习软件」：

- 卷子、音频、解析、词书等内容全部在本地，打开和切题不卡。
- 内容来自用户自己的原平台账号（用户登录一次后导出），前端不好看的地方重写。
- 安装包只装软件；题库由我们自己组好、放到自建题库站，用户在应用内按需下载（不要手动导入大文件）。
- macOS 与 Windows 双平台；Mac 先行，Windows 后加。

### 1.2 用户明确要求（归纳自 PLAN.md / FRONTEND_PLAN.md / BANKSERVER_PLAN.md / briefs）

- **前端重写**：Vue 3 + Vite + TypeScript；考试页贴近雅思官方机考（题号条、计时、高亮/笔记、Review 标记），其余页面统一现代 Mac 风格；整体方向是 Claude 应用那种暖米白 + 陶土橙 + 衬线标题（`design/direction-A2.html`）。应用名「雅思训练 / IELTS Trainer」。
- **去掉本地版无意义的东西**：登录、会员/权益、上传证明、自动更新、维护提示、在线状态、"即将上线"。
- **AI 可选**：用内置题库网关（填访问码即可），不填也能完全离线使用；密钥不能进前端，调用要有本地日志、可清除。
- **背单词是完整模块**（对标百词斩）：FSRS、每日计划、打卡、认词/回想/听音/拼写/例句填空/选择、错词本/生词本/斩词、词书管理、离线查词、真题例句、统计。
- **学习计划与督学（coach）**：开局向导 → 定策略 → 展开到每天并挑真实题目 → 按练习记录自动打勾、判快慢 → 每日督学消息 → 教练聊天可预览并应用计划调整。
- **强弱项诊断**：入门诊断（听读各一整套必做，写作/口语选做）→ 分项估分、题型正确率、错因 → 弱项专项练习。
- **写作**：Task 1/2 做题、参考（提纲/范文/图表转写/讲解/表达）、AI 改卷（四项讲评、估分与"大致范围"、逐句批注、改写范文、多次对比）、手写稿拍照识别。
- **口语**：Part 1 话题、Part 2 题卡、Part 3 追问；考官英音朗读、Band 7 示范与音频、录音/回放/转写/AI 评分；也可复制资料包给外部语音助手陪练。
- **题库与下载中心**：按专辑/主题拆小包、版本化、断点续传、SHA-256 校验、暂停/继续/取消、启停/删除、有更新提示、访问码、离线提示。
- **公开/私有边界**：公开仓库只放自研代码与补丁；导出数据、题库工具、成品安装包放私有仓库，不进公开 git。
- **内容质量**：原创或有权使用的内容；用户可见处不得出现原平台名称（"九分学长"等）和第三方来源标签（"Z家/D家"）。

### 1.3 硬性边界（务必遵守）

- 不打印、不写入代码/日志/报告/仓库的密钥与访问码。需要时只在脚本里从文件读。
- 不向 `9fnnn.com` 或原平台任何域名发请求。**唯一例外**是导出器 `exporter/`（需要用户 token），只在用户明确要求补导数据时使用。
- 不 `git push`、不删仓库；`repo-public/`、`repo-data/` 的同步与推送由主会话/用户决定。子任务只做本地 commit。
- 重活（构建、评测、批量生成）用 `systemd-run --user --scope -p MemoryMax=6G ...` 包住，前台跑完再交报告。
- 发布题包只能串行：`flock bankserver/.publish.lock node bankserver/publish.mjs ...`。
- 目录归属（避免互相覆盖）：`frontend/` 归前端；`localapp/app/pack`、`trainerBridge.js`、preload 新接口归口语/题包任务；`bankserver/server.mjs` 与 `localapp/scripts/*mac*` 归 Mac 任务；写作/词图内容在 `data/`、`vocab/`、`bankserver/grader/`。改别人的目录前先在报告里写清楚，让主会话协调。
- DeepSeek 只在**新加坡时间 19:30–08:00** 可用；全机白天在途请求 ≤25、夜间 ≤50，单个任务按各自 brief（常见 ≤4）。测试/验收不应依赖模型可用性。
- 不碰 Windows 实机、不碰 `~/macvm`，除非任务明确是 Mac/Windows 任务。

---

## 2. 当前状态（2026-12-07）

### 2.1 已发布

- **0.2.3**：安全修复版（服务端 H1/H2/M1/M2、客户端题包路径/解压/下载限制、教练相对日期快修）。GitHub Release 与题库站均已上架，Mac 通用 DMG + Windows x64 安装程序。
- 0.2.2、0.2.1、0.2.0 的安装包仍保留在题库站旧路径；GitHub 上有 v0.2.0/v0.2.2/v0.2.3。
- 题库站当前有阅读/听力/写作/口语/词表共约 41 个包；阅读听力导出数据为 `access=code`，原创入门模考、口语包、词书为 `public`。

### 2.2 已完成的核心能力

- 本地后端（与原版接口同构，端口 28080）+ 题包安装/合并/启停/删除 + 断网回放兜底。
- 新前端全部页面：今天/计划/强弱项/教练、题库、下载中心、写作（做题+复盘）、口语、单词、统计、设置、考试/解析。
- 内置 AI 网关（聊天/讲题/整卷总结/词汇助记/转写/OCR/写作与口语评分）+ 写作校准评分。
- 口语题库两包（Part 1 / Part 2&3）、词书 21 本、写作参考、入门模考（`starter-mock-1`）。
- Mac/Windows 打包脚本、发布冒烟脚本、虚拟机验收流程。

### 2.3 进行中（0.2.4 / 第二批 DS 任务）

- 视觉精修（polish P0–P3），下载中心支持单包下载。
- 安全低风险项：客户端 M5、L1–L3；服务端 M4、L4/L5/L7/L8。
- 内容修订：词书 `mathematical` ID 与共享词条插图一致性（B1）、口语近义话题合并/撞题/示范重写（B2）、阅读与写作勘误（已有 `reports/fix/content.md`）。
- 性能与可访问性体检（B5/B6，只读报告）。

---

## 3. 目录地图

```
./
├── PLAN.md                   总计划与完成清单（第 7 项 Mac 实机验收仍未关闭）
├── FRONTEND_PLAN.md          前端重写计划、风格、背单词/口语/写作/AI 规格
├── BANKSERVER_PLAN.md        题库服务与下载中心的原始设计
├── BANKSERVER_HANDOFF.md     题库服务部署/公网入口/AI 网关运维（对外交接）
├── DESIGN.md / AIBANK_PLAN.md / AIBANK 交接
├── briefs/                   每个子任务的说明（历史任务都在这里）
├── frontend/                 ★ 新前端源码（唯一前端构建输入）
├── localapp/
│   ├── app/                  ★ 改造后的应用工作副本（dist-electron/main、ui、node_modules）
│   ├── pack/                 题包 CLI 与 SCHEMA.md
│   ├── scripts/              打包、运行、断网、CDP 脚本
│   ├── dist-mac/             各版本 Mac payload / dmg 产物
│   └── dist-win/             各版本 Windows 安装程序
├── bankserver/               ★ 题库服务、发布工具、AI 网关、写作评分
│   ├── server.mjs            只读 HTTP 服务（18780）
│   ├── publish.mjs           题包构建→校验→发布→目录切换
│   ├── ai-gateway.mjs        /v1/ai/* 网关（限流、配额、SSE）
│   ├── grader/               写作评分（校准、锚点、评测）
│   ├── packs/<id>/<ver>.ieltspack
│   └── app/                  Mac/Windows 安装包与 latest*.json
├── data/                     ★ 原平台导出快照（responses/answers/media/content-errata）
├── exporter/                 导出工具（唯一会访问原平台的程序）
├── aibank/                   原创入门模考生成（starter.ieltspack）
├── speaking/                 口语题库生成与音频（bank.py/render.py/release.py）
├── vocab/                    词书生成、配图、发音、打包与发布
├── design/                   设计样稿、设计变量、图标
├── docs/                     用户安装说明、版本说明
├── repo-public/              公开仓库工作副本（含 frontend/、src/app/、patches/、scripts/）
├── repo-data/                私有仓库工作副本（exporter/、manifest/、pack-data.sh）
├── reports/                  所有任务报告与截图证据
├── .qa/                      各任务的隔离测试目录（配置、日志、截图）
├── spec/ linux-run/ mac/ win/ asar/ uiaudit/   逆向分析与本地运行辅助
└── package.json              根版本号（当前 0.2.3）
```

**归属提醒**：`localapp/app` 是运行时工作副本，不是补丁源；公开仓库的主进程源码在 `repo-public/src/app/`，原版被改文件的补丁在 `repo-public/patches/`。同步方向见 §6.7。

---

## 4. 架构总览

```
┌──────────────────────────── Electron 应用 ────────────────────────────┐
│  渲染进程（新前端 ui/，file:// 加载，CSP 只放行 127.0.0.1）           │
│    window.trainer  ← preload 暴露的桥（题库、主题、题包、coach、口语）│
│         │ IPC                                     │ HTTP                │
│         ▼                                         ▼                    │
│  主进程（release.js 发布入口 / index.js 开发入口） 本地后端 127.0.0.1:28080
│    trainerBridge.js  localBackend.js  pack/*  ai/*  coach/*  vocabStore │
│         │                                         │                    │
│         └──────────────► userData（SQLite、packs、日志、草稿）         │
└───────────────────────────────────┬───────────────────────────────────┘
                                    │ HTTPS（只有联网功能）
                                    ▼
                        题库服务 127.0.0.1:18780
                        /v1/catalog、/v1/packs/...、/v1/ai/*、/v1/app/...
                                    │
              ┌─────────────────────┼─────────────────────┐
              ▼                     ▼                     ▼
        题包文件 packs/       AI 网关（本机 DeepSeek）   写作评分 grader/
```

关键数据流：

1. **内容**：`data/`（导出快照）→ `pack build` / `publish.mjs` → `.ieltspack` → 题库站；应用下载 → 校验 → 解到 `userData/packs/<packId>/` → 本地后端合并所有启用包返回原版形状的接口。
2. **作答**：前端提交 → 本地后端判分 → 写用户 SQLite；解析页从题包答案与译文读取。
3. **AI**：前端 `POST /ai/*`（本地后端）→ 主进程读取题库源和访问码 → 题库服务 `/v1/ai/*` → 本机模型/Whisper/评分器。
4. **学习计划**：coach 模块读本地练习记录 → 生成/调整计划 → 前端以 IPC 调用；AI 只负责策略和文案，日期展开与打勾由程序完成。

---

## 5. 各组件与怎么跑

### 5.1 新前端（`frontend/`）

- 技术栈：Vue 3.5 + Vite 6 + TypeScript + vue-router 4，无 UI 组件库；设计变量在 `src/styles/tokens.css`，组件在 `src/components/`。
- 路由（`src/router.ts`）：`/today`、`/plan`、`/diagnosis`、`/coach`、`/library`、`/downloads`、`/writing`、`/write/:unitId`、`/write/review/:attemptId`、`/speaking`、`/speaking/t/:id`、`/speaking/practice`、`/vocab`、`/vocab/words`、`/vocab/study`、`/stats`、`/settings`、`/exam/:unitId`、`/review/:resultId`。
- 数据访问：`src/lib/api.ts`（本地后端 HTTP）、`window.trainer`（主进程桥）、`src/lib/kv.ts`/`drafts.ts`（本地存储）。

开发：

```bash
cd frontend
npm ci                     # Node 24 / npm 11
npm run build              # vue-tsc + vite，产物默认 frontend/dist
frontend/tools/build-ui.sh # 构建到 localapp/app/ui 并同步 run-linux/app/ui（改前端后最常用）
```

主进程加载的是 `ui/index.html`，所以日常改前端用 `build-ui.sh` + 刷新页面；`npm run dev` 只适合单独调样式/组件（页面里的 `window.trainer` 和后端接口在纯浏览器里不可用）。需要完整环境时用下面的断网脚本。

断网验收（只有 lo 的 netns，同时起 mock 题库和新前端，CDP 可驱动）：

```bash
frontend/tools/run-offline.sh <cfg_dir> <bank_dir> [cdp_port]
frontend/tools/stop-offline.sh <cfg_dir>
# CDP 工具：tools/cdp.mjs（Node 原生 WebSocket）、tools/helpers.mjs、tools/tour.mjs、tools/shots.mjs
```

注意：

- 页面 CSP 只允许 `127.0.0.1`，不要引入外链字体/图片/CDN。
- 窗口最小 1024×700；1440×900 与 1280×720 都要看。
- 前端源码是唯一输入；`localapp/app/ui/` 是构建产物，不要手改。

### 5.2 主进程与 `window.trainer`

- 发布入口：`localapp/app/dist-electron/main/release.js`（`package.json.main`）；开发/测试入口：同目录 `index.js`。两者共用同一套模块。
- 我们新增/改造的模块：
  - `trainerBridge.js`：新窗口参数、主题、题库源与访问码、下载任务（Range/暂停/取消/校验/安装）、选题包对话框、`window.trainer` 注册。
  - `localBackend.js`：本地 HTTP 后端（见 5.3）。
  - `pack/{zip,format,store,displayNames}.js`：题包读写、规范化、索引合并。
  - `ai/{routes,store,upstream,prompts,bank-config}.js`：AI 路由与对话存储。
  - `coach/*`：学习计划、诊断、聊天、提醒。
  - `vocabStore.js`、`profile.js`、`localAccess.js`、`microphone.js`。
- `preload/index.cjs` 末尾追加 `window.trainer`（新前端默认使用；`XXGG_UI=legacy` 切回原版界面）。
- `trainerBridge.js` 中的 `newUiIndexHtml` 决定加载 `ui/index.html`；`newUiWindowOptions` 决定 1280×820、最小 1024×700、Mac 红绿灯位置。

常用环境变量：

| 变量 | 作用 |
|---|---|
| `XXGG_UI=new` / `legacy` | 新前端 / 原版前端（现默认 new） |
| `XXGG_LOCAL_PORT` | 本地后端端口（默认 28080） |
| `XXGG_LOCAL_DATA_DIR` | 回放数据目录（打包版优先用 `resources/local-data`） |
| `XXGG_REMOTE_DEBUGGING_PORT` | CDP 端口 |
| `TRAINER_BANK_URL` | 覆盖题库源（测试用） |
| `TRAINER_FAKE_MAC=1` | Linux 上画红绿灯占位 |

### 5.3 本地后端（`localapp/app/dist-electron/main/localBackend.js`）

- 监听 `127.0.0.1:28080`，路由分三类：
  - 原版同构 `/api/...`：目录、卷面、判分、解析、组卷、拼写、听写、统计、笔记、写作等。
  - `/local/...`：题包管理、词书、口语话题、键值存储。
  - `/ai/...`：AI 状态、聊天、讲题、评分、转写、OCR（详见 `localapp/app/dist-electron/main/ai/API.md`）。
- 内容来源优先级：启用的题包 → 否则 `data/responses` 回放（兼容旧数据）。多个包按安装顺序合并，按 id 去重。
- 用户数据（`app.getPath("userData")`，Linux 测试即 `$XDG_CONFIG_HOME/ielts-trainer`）：
  - `localapp-user.db`（SQLite，作答、草稿、词卡、计划、AI 对话）
  - `packs/<packId>/`、`trainer-bank.json`（题库源与访问码）、`logs/`
- 媒体：题包内 `media/<host>/<path>` 映射为 `http://127.0.0.1:28080/media/...`，支持 Range。
- 安全：只接受回环 Host/Origin；CSP 只放行 127.0.0.1；题包导入校验路径、大小、sha256，失败整体回滚。

运行：

```bash
# 模拟打包版（数据从 resources/local-data 读）
localapp/scripts/prepare-linux-run.sh
localapp/scripts/run-offline.sh <data_dir|-> <cfg_root> [cdp_port]

# 或一步启动并挂 CDP 网络日志
localapp/scripts/start.sh <data_dir> <cfg_dir> <netlog_out>
localapp/scripts/stop.sh
```

Electron 可执行文件在 `linux-run/node_modules/electron/dist/electron`；Linux 原生 SQLite 模块在 `linux-run/native/...`，由 `prepare-linux-run.sh` 替换。

### 5.4 题包格式与 CLI

- 规范：`localapp/pack/SCHEMA.md`（schemaVersion 1）。
- 容器：单个 zip（`.ieltspack`），只允许 `manifest.json`、`content/`、`answers/`、`media/<host>/<path>`；媒体引用写成 `media:<host>/<path>`；JSON 条目 deflate，媒体 store；支持 ZIP64。
- 内容：目录、卷面、译文、听力引导、写作专辑/单元/参考、拼写、词表、听写、搜索、口语话题、词书条目。
- 答案：`answers/<unitId>.json`，`rightAnswer` 原始 `|` 写法 + `acceptedAnswers[]`；判分规则见 SCHEMA §4。
- 多包：按安装顺序合并；同 id 先装优先；全局内容取第一个提供它的包。
- 版本演进：加字段不升版本；改语义/结构升 `schemaVersion`。

命令：

```bash
node localapp/pack/cli.mjs build <数据目录> --out x.ieltspack [--album <id> …] [--id packId] [--name 名称] [--version 1]
node localapp/pack/cli.mjs inspect x.ieltspack
node localapp/pack/cli.mjs verify  x.ieltspack     # 退出码 0 = 通过
```

注意：`--album` 只打目录/卷面/译文/答案/写作/媒体；拼写、词表、听写、搜索、引导音频只在整包或 `publish --global` 里。

### 5.5 题库服务（`bankserver/`）

- 只读 Node 服务，`127.0.0.1:18780`，systemd 用户单元 `bankserver.service`（`Linger=yes`，重启后自动起）。
- 接口：
  - `GET /healthz`
  - `GET /v1/catalog`（无码只列 public；错码 403；错码 10 次/60 秒 → 429 + `Retry-After`）
  - `GET|HEAD /v1/packs/{id}/{version}.ieltspack`（Range、ETag、If-Range、If-None-Match、416）
  - `GET /v1/app/latest.json`、`/v1/app/<file>.dmg|exe`（Mac/Windows 安装包）
  - `/v1/ai/*`（见 5.6）
- 目录源：`bankserver/catalog.source.json`（按 mtime 热加载，publish 后无需重启）。
- 公网：Cloudflare 命名隧道 `ielts-bank`，只转发 `/`、`/favicon.svg`、`/healthz`、`/v1/*`；配置 `~/.cloudflared/ielts-bank.yml`。
- 日志只记时间、接口、包 ID、状态码、字节数，不记 IP/请求头/访问码。

运维命令：

```bash
systemctl --user status bankserver.service
systemctl --user restart bankserver.service
journalctl --user -u bankserver.service -n 40 --no-pager
ss -ltn 'sport = :18780'

~/.local/bin/cloudflared tunnel ingress validate --config ~/.cloudflared/ielts-bank.yml
systemctl --user status cloudflared-ielts.service
```

发布（`publish.mjs`）：

```bash
# 按专辑
node bankserver/publish.mjs --source data --album <专辑id> --id reading-dec-high \
  --name '阅读 · 12 月高频' --category 阅读 --access code --description '…'
# 全局词表/拼写/听写
node bankserver/publish.mjs --global --source data --id wordlist-spelling \
  --name '拼写与词表 · 听力机经词' --category 词表 --access code
# 从现成题包（口语/词书/入门模考）
node bankserver/publish.mjs --from-pack x.ieltspack --id speaking-part1 \
  --name '口语 · Part 1 话题' --category 口语 --access public
# 批量读听
node bankserver/publish.mjs --all-reading-listening
# 目录/回滚
node bankserver/publish.mjs --list
node bankserver/publish.mjs --set-access <id> public|code
node bankserver/publish.mjs --rollback <id>
node bankserver/publish.mjs --unpublish <id> / --restore <id>
```

必须串行：`flock bankserver/.publish.lock node bankserver/publish.mjs ...`。每个包保留当前与上一版。`publish.mjs` 会拒绝包名/描述里出现原平台或来源标签。

### 5.6 AI 网关（`bankserver/ai-gateway.mjs`）

- `/v1/ai/status|chat|transcribe|vision|grade/writing|grade/speaking`；与题包共用访问码和错码冷却。
- 模型：本机 OpenAI 兼容端点 `http://127.0.0.1:18003/v1`，模型 `deepseek-v4.1-flash`；服务端固定模型，客户端不能选。
- 转写：本机 faster-whisper base.en，CPU int8，单进程，最长 180 秒 / 15 MiB。
- 限额（默认，可用环境变量调）：并发 8、排队 16/2.5 秒、每分钟 24 次/20 万 token、每日 300 次/40 万 token（UTC 自然日）；写作最多占 6 个槽。
- 客户端 API 文档：`localapp/app/dist-electron/main/ai/API.md`（错误码、SSE 事件、评分返回结构、下载中心错误码）。
- 服务端维护：`bankserver/HANDOFF_DEV.md` 的「AI 网关维护」。

```bash
# 本机验证
systemd-run --user --scope -p MemoryMax=6G node bankserver/test-ai-gateway.mjs
systemd-run --user --scope -p MemoryMax=6G node bankserver/test-secfix-live.mjs
```

### 5.7 写作评分（`bankserver/grader/`）

- 入口 `POST /v1/ai/grade/writing`，请求 `{task, question, answerText, chartDescription?}`。
- 生产开关：`~/.config/systemd/user/bankserver.service.d/30-writing-grader.conf` 里 `BANK_AI_WRITING_GRADER=1`。
- 返回：`overallBand`、`scores` 四项、`criterionFeedback`、`annotations`、`rewrite`、`improvementChecklist`、`estimatedBandRange`（界面显示"大致范围"）、`confidence`（研究区间）、`anchorsCompared`、`limitations`、`disclaimer`。
- 数据与工件：`bankserver/grader/data/`（权限 700，git 不收录）；模型 `all-MiniLM-L6-v2` 量化 ONNX。
- 文档：`bankserver/grader/README.md`、`EVAL_SPEC_v2.md`；报告 `reports/writing-scorer-v2.md`（当前生产为方案 C）。
- 评测命令（前台，`systemd-run ... MemoryMax=6G`）：`prepare_v2.py` → `eval-v2.mjs index` → `dev` → `seal` → `test` → `verify`；生产冒烟 `production-smoke-v2.mjs`。

### 5.8 学习计划 / 督学 / 诊断（coach）

- 代码：`localapp/app/dist-electron/main/coach/`（`service.js` 入口，`schedule.js` 排程，`analysis.js` 诊断，`progress.js` 打勾与快慢，`strategy.js` 策略与调整，`model.js` 提示词，`bridge.js` IPC）。
- 前端：`frontend/src/views/Coach*.vue`、`components/coach/*`、`lib/coach/*`。
- 接口文档：`localapp/app/dist-electron/main/coach/API.md`（`window.trainer.coach` 全部方法、`today()` 的 stale、调整/聊天、诊断、麦克风授权）。
- 存储：用户 SQLite；AI 通过内置网关，未配置访问码时计划/点评走规则，聊天返回 `AI_NOT_CONFIGURED`。
- 测试：`coach/test/integration.mjs`（Electron + 临时用户目录 + 真实题包），`COACH_TEST_DEEPSEEK=1` 走真实模型；报告 `reports/coach-backend.md`、`reports/fix/coach-quickfix.md`。

### 5.9 内容生产管线

| 内容 | 目录 | 入口 | 产出 |
|---|---|---|---|
| 原平台导出 | `exporter/` | `XXGG_TOKEN_FILE=... node export.mjs` / `run-full.sh` / `answers.mjs` | `data/responses`、`data/media`、`data/answers` |
| 原创入门模考 | `aibank/` | `gen.py`、`tts.py`、`build.py`、`pack.mjs` | `aibank/out/starter.ieltspack` |
| 口语题库 | `speaking/` | `bank.py`、`render.py`、`release.py`、`publish.sh <version> [1|2|both]` | `speaking/out/v*/speaking-part*.ieltspack` |
| 词书 | `vocab/` | `prepare*.py`、`package_v2.py`、`release_v4.py`、`audio*.py`、`images_v2.py` | `vocab/out/v*/`、21 本 `vocab-*.ieltspack` |
| 写作参考/勘误 | `data/content-errata/`、`vocab/scripts/writing_vocab_*` | 由内容任务维护 | 重新打包写作题包 |

词书规范：`vocab/SCHEMA-vocab.md`；写作参考与口语话题格式：`localapp/pack/SCHEMA.md` §3.4–3.6。

### 5.10 发布数据与快照

- `data/manifest.json` 记录导出时间、来源、请求 key 公式、计数。
- `data/answers` 618 套；`data/media` 3.4 GB；`data/content-errata` 是内容修订的叠加层。
- 数据本体不进 git；私有仓库用 `repo-data/scripts/pack-data.sh` 分卷上传 Release。

---

## 6. 打包与发布

### 6.1 版本号

- 根 `package.json` 是发布版本（当前 0.2.3）。
- `localapp/app/package.json`、`frontend/package.json` 仍是 0.2.0；实际版本由 `build-mac.sh --version` / `build-win.sh --version` 注入 asar。
- **已知坑**：版本没有单一来源，绕过构建脚本手工打包会得到错版本；UI 里还有 `0.2.0` 硬编码兜底（正常被主进程 `app.getVersion()` 覆盖）。见 `reports/ds/audit-A7.md`。

### 6.2 Mac 通用版

Linux 端准备 payload（不需要 Mac）：

```bash
systemd-run --user --scope -p MemoryMax=6G \
  bash localapp/scripts/build-mac.sh --version 0.2.3 --no-data --out localapp/dist-mac
```

产出 `localapp/dist-mac/payload/`：`app.asar` + `app.asar.unpacked/`、`asar-integrity.txt`、`finalize-mac.sh`、`release-version.txt`、`icon-1024.png`、`MANIFEST.sha256`。

在 macOS 虚拟机上封装（只用系统自带工具，ad-hoc 签名）：

```bash
# 虚拟机内：~/jfxz-mac-final/release-<ver>/
bash ./finalize-mac.sh <基础 .app 或 .dmg> <输出目录>
hdiutil create -srcfolder <layout> -volname "雅思训练 0.2.3" -format UDZO -fs APFS <image>.dmg
hdiutil verify <image>.dmg
codesign --verify --all-architectures --deep --strict 'Applications/雅思训练.app'
```

可参考 `reports/release-022-mac/sign-image.sh`（按 Electron 41.3.0 x64/arm64 官方 ZIP + SQLite ABI 145 模块合成 universal，再封装）。产出 DMG 与 `.sha256` 回传 Linux。

### 6.3 Windows x64

```bash
systemd-run --user --scope -p MemoryMax=6G \
  bash localapp/scripts/build-win.sh --version 0.2.3 --out localapp/dist-win
```

依赖 NSIS、7-Zip、Python/Pillow、rsync、curl、`asar`；脚本会校验 Electron 41.3.0 ZIP 与 SQLite 预构建模块的 SHA-256，生成 `IELTS-Trainer-<ver>-win-x64-setup.exe` 和 `.sha256`。安装器无 Authenticode 签名。

### 6.4 发布门禁

```bash
node .qa/ds-A7/release-smoke.mjs <app.asar> [题库地址] \
  --expect-version <x.y.z> --package localapp/app/package.json \
  --json tmp/smoke.json
```

检查：asar 头/完整性、包内无密钥/访问码/18003/原平台品牌/来源标签、版本与入口、UI 资源齐全、题库健康与目录不泄露 code 包。退出码 0/1/2 可直接当门禁。

注意：当前服务端无码 `/v1/catalog` **按设计返回 200 且只列 public**，所以默认不要加 `--require-catalog-401`；只有把语义改成 401 之后才用它。另有 `localapp/scripts/scan-win-release.py`、`reports/final-release/scan-bundle.py`；三处敏感词表尚未合并，见待办。

### 6.5 虚拟机冒烟

- Mac：`~/macvm`（macOS 13.7.8 Intel；SSH `ssh -F ~/macvm/ssh/config macos-vm` → 127.0.0.1:2222，QMP/VNC 见 `start-macos.sh`）。
- Windows：`~/winvm`（Win11 LTSC；SSH 127.0.0.1:2233，RDP 3390；`start-windows.sh`）。

```bash
~/macvm/start-macos.sh     # VNC 127.0.0.1:5903，SSH 2222，QMP/VNC 在 ~/macvm/run/
~/winvm/start-windows.sh   # VNC 127.0.0.1:5904，SSH 2233，RDP 3390，QMP 在 ~/winvm/run/
```

- 重启后需手动启动；关机用 `system_powerdown`（参考 `reports/release-023/powerdown.py`）。
- 冒烟脚本示例：`reports/release-023/smoke.mjs mac|windows`、`reports/release-022-final/verify-vm-ai.mjs`；覆盖安装、发布入口、做题交卷、真实 AI 改卷、访问码页面。
- 验收必须核对：升级后题包/记录/词卡/计划保留；断网可用；Mac 麦克风权限、Windows 组卷失败弹窗等。
- 注意：虚拟机无音频设备，听力"能出声"无法在 VM 里确认，只能验证解码与进度。

### 6.6 题库站上架

安装包放 `bankserver/app/`，原子替换 `latest.json`（Mac）与 `latest-win-x64.json`（Windows）；旧文件保留以便回滚。部署与验收脚本参考 `reports/release-022-final/deploy-downloads.sh`、`verify-downloads.py`。

必须验证：无码 401、错码 403、正确码 200；HEAD；Range 206/416；304；全量下载 SHA-256；公网与源站都测。

### 6.7 GitHub Release 与仓库同步

- GitHub CLI 已登录 `yibol9768-alt`（`~/.config/gh/hosts.yml`）。发布：

```bash
gh release create v0.2.4 <dmg> <dmg.sha256> <exe> <exe.sha256> \
  --repo yibol9768-alt/ielts-local --title "…" --notes-file <notes.md>
gh release view v0.2.4 -R yibol9768-alt/ielts-local
```

- **公开仓库**：`repo-public/`。主进程补丁用 `repo-public/scripts/sync-from-localapp.mjs --orig <原版解包目录> --mod localapp/app` 重新生成 `patches/` 与 `src/app/`；`frontend/` 需整体从工作区复制（两边会有差异，属于未同步的精修）。构建说明 `repo-public/docs/BUILD-mac.md`。
- **私有仓库**：`repo-data/`，放导出工具、`manifest/<tag>/`、数据分卷脚本与安装包清单。
- 扫描：公开源码/历史 git blob 不得有密钥、访问码、`18003`、原平台品牌、来源标签。参考 `reports/release-023/source-scan.log`、`repository-history-scan.log`。
- **只本地 commit，不 push**；推送与建 Release 由主会话/用户执行（除非任务明确授权）。

### 6.8 回滚

- 题包：`publish.mjs --rollback <id>`；已下载副本需客户端重新下载。
- 安装包：把 `latest*.json` 切回旧文件。
- 服务：`systemctl --user restart bankserver.service`；隧道 `cloudflared-ielts.service`。
- 公开入口整体回滚见 `BANKSERVER_HANDOFF.md`「回滚公网入口」。

---

## 7. 密钥、访问码与凭据（只写路径，不写内容）

| 用途 | 路径 | 说明 |
|---|---|---|
| DeepSeek 模型密钥 | `~/.config/opencode/opencode.json` 的 `provider.h20.options.apiKey` → `{file:~/.config/opencode/secrets/h20-deepseek.key}` | 脚本只按引用读文件；不打印 |
| 模型隧道 | systemd `h20-deepseek-tunnel.service` | 本机 18003 → h20 |
| 题库访问码 | `~/.config/jfxz/bank-access-code`（600） | 环境变量 `BANK_ACCESS_CODE_FILE`；测试脚本从文件读 |
| 原平台导出 token | `~/.config/jfxz/token`（600） | 环境变量 `XXGG_TOKEN_FILE`；仅导出器使用 |
| 题库站登录 token（历史） | `~/.config/jfxz/token`、`client-id`、`login.mjs` | 已导出完成，一般不再用 |
| Cloudflare 隧道 | `~/.cloudflared/cert.pem`、`~/.cloudflared/8b9e05bb-….json`、`~/.cloudflared/ielts-bank.yml`、`~/.cloudflared/ielts-bank-origin.env`（均 600） | 源站标识两处必须同步 |
| systemd 配置 | `~/.config/systemd/user/bankserver.service.d/20-ielts-tunnel.conf`、`30-writing-grader.conf` | 隧道标识、写作评分开关 |
| GitHub | `~/.config/gh/hosts.yml` | `gh` CLI 已登录 |
| 虚拟机密码 | `~/macvm/password.txt`、`~/winvm/password.txt` | 仅本机测试用 |
| 应用 AI 配置 | 用户 `userData` 内 SQLite / safeStorage | 内置 AI 模式下不需要用户填模型密钥 |

规则重申：这些内容不得出现在代码、日志、报告、题包、安装包、git 里；发布扫描会把它们当失败项。

---

## 8. 测试与 QA 基础设施

- `.qa/<任务名>/`：每个任务独占的 `cfg/`（XDG_CONFIG_HOME）、`shots/`、日志、临时应用副本。**不要复用或删除别人的 `.qa` 目录**。
- 常用端口约定：CDP 292xx/392xx；本地后端默认 28080，测试可设 `XXGG_LOCAL_PORT`。启动前确认端口没被占用。
- 通用规则见 `briefs/qa-common.md`：只读不改、独立配置、真实题库 `http://127.0.0.1:18780`、访问码从文件读、AI 并发 ≤2。
- UI 驱动：`frontend/tools/cdp.mjs`（`Runtime.evaluate`、截图、网络记录）、`helpers.mjs`、`tour.mjs`、`snap.mjs`、`vshots.mjs`；Mac 原生窗口证据用 `~/macvm/shot.py`。
- 断网：`unshare -rn`（只有 lo）+ `ip link set lo up`；真实服务断网验收见 `reports/frontend-progress.md`「后续离线验收」。
- 证据要求：命令 + 结果 + 截图路径；没有验证证据不算完成。测试/构建必须前台等退出。

---

## 9. 已知问题与待办

> 只汇总各报告明确写下的"下一版/未做/剩余/已知"。细节与复现步骤以原报告为准。

### 9.1 客户端 / 前端

| 事项 | 来源 |
|---|---|
| 客户端 M5：开发入口加导航拦截/禁止新窗口/sandbox、旧 preload 只在 legacy 暴露、外链经 `setWindowOpenHandler` 白名单、`cleanHtml` 去掉外链/表单 | `reports/secfix-client.md`「下一版」 |
| L1 访问码用 safeStorage 加密落盘、`getConfig` 只返回 `hasAccessCode`（需前端配合，避免把空码写回） | 同上 + `reports/polish/requests.md` |
| L2 非本机题库源强制 https、`redirect:"error"`；L3 目录缺 sha256 拒绝下载 | 同上 |
| 发布版本单一来源；UI 硬编码 `0.2.0` 兜底；release-smoke 未接入 build；敏感词表三份 | `reports/ds/audit-A7.md` |
| 下载中心离线行对写作/词书显示「0 篇 · 0 B」 | `reports/qa/regress-2.md` R2-03 |
| 诊断清单写「仿真」，实际弹窗是「手动/自动播放」 | `reports/qa/regress-2.md` C-06 |
| 教练相对日期（"下周"）与暂停科目在真实 AI 调整中可能偏一天/仍排暂停科目 | `reports/qa/regress-2.md` R2-01/R2-02；`reports/fix/coach-quickfix.md` 已修部分，需复验 |
| `/ai/result-summary` 偶发上游截断/无法识别，重试可成功 | `reports/frontend-progress.md` 第二阶段缺口 3 |
| `/ai/logs` 未配置时返回 409（建议空列表） | `reports/frontend-final.md` 剩余 3 |
| 写作复盘 `chartSummary` 曾传占位文案（已按报告修复，发布前用真实图表题复验） | `reports/qa/writing.md` W-01 |
| Mac 真机未验：红绿灯留位/拖动区、麦克风权限与录音、系统通知、Apple Silicon Gatekeeper | `reports/frontend-final.md`、`reports/mac-audio.md`、`reports/release-023.md` |
| 部分媒体缺失（题图/听力音频），界面显示"题图暂缺" | `reports/frontend-progress.md` 缺口 9 |

### 9.2 服务端 / 安全

| 事项 | 来源 |
|---|---|
| M4：全局生成槽之外完整读取请求体、上传总超时/最低速率、按 IP 网段限制在途、SSE 背压期限 | `reports/secfix-server.md`「下一版」 |
| L4 下载无进展断连/连接总数；L5 只允许目录存在的版本；L7 音频解码进程内存限制；L8 通用系统指令评估 | 同上 |
| Cloudflare 隧道 `connectTimeout`/`keepAliveTimeout` 调优；仪表盘按路径分开计数与限速 | 同上 |
| `/v1/catalog` 无码返回 200（只含 public）与部分文档/门禁的 401 口径冲突，需二选一固定语义 | `reports/ds/audit-A7.md` 问题 1 |
| 访问码网段限速、全站熔断、AI 全站额度已在 0.2.3 启用，仍需观察共享出口误伤 | `reports/release-023.md` |

### 9.3 内容

| 事项 | 来源 |
|---|---|
| 阅读/听力/写作/口语/词书抽检共 41 项（P1 9、P2 32），多数已在 `reports/fix/content.md` 修完并重新发布，剩余项按该报告核对 | `reports/qa/content.md` |
| 词书 `mathematical` 词条 ID 与词面不符；325 个共享词条 `imageRef` 跨册不一致 | `reports/ds/audit-A5.md`（B1 正在修） |
| 口语近义话题 `p1-neighbourhood`/`p1-neighbours`、跨话题撞题、Part 2 三张"从资料学东西"卡、Part 1/3 句式重复、英式拼写、卡内同义两问、5 条语速离群音频 | `reports/ds/audit-A4.md`（B2 正在修） |
| 口语标签分布不均：文化/社会/工作/科技/旅行/饮食偏少，下一版增补 | `reports/ds/audit-A4.md` Q11 |
| 阅读按句号切句会把 `K.`/`J.`/`Reid J.` 等缩写切开，需打包时合并并重排索引/译文 | `reports/ds/audit-A2.md` #17 |
| 写作 `analysisZh` 仍有"原文 326 词需删到 295"这类编辑过程叙述；图表转录/范文细节需与图一致 | `reports/qa/content.md` C23/C24/C26 |
| 词书配图批次未达发布门槛（当前核心词书保留无图基线）；`imageRef` 为 null 时界面留位 | `reports/final-release.md`、`reports/writing-vocab-images.md` |
| 口语 v1 无音频（系统语音）；v2/v3 已带 Kokoro 音频 | `reports/frontend-final.md` |

### 9.4 打包 / 发布

| 事项 | 来源 |
|---|---|
| Mac 仅 ad-hoc 签名、未公证；Apple Silicon 实机与网络下载后的 Gatekeeper 行为未验 | `reports/release-023.md` |
| Windows 安装包无 Authenticode 签名，SmartScreen 行为未验 | `reports/windows-build.md` |
| 虚拟机无音频设备，只能验证解码/进度，无法验证实际出声 | `reports/mac-final.md`、`reports/release-022-mac.md` |
| 0.2.3 使用 0.2.2 的 UI 快照（仅设置页版本文本差异），后续版本需重建 | `reports/release-023.md` |
| 重启后隧道/题库自启正常，但两台 VM 需手动启动 | `PLAN.md` 12-07 重启记录 |
| 私有 Release 附件多、体积大，上传与校验耗时；数据分卷上传流程见 `repo-data/README.md` | `repo-data/README.md` |

### 9.5 测试

| 事项 | 来源 |
|---|---|
| 教练集成测试写死旧题包版本（`speaking-part2-3/1`、`vocab-ielts-core/4`），需改成当前版本或自动取最新 | `reports/secfix-client.md` 剩余 2 |
| 下载超限 `TOO_LARGE` 只做了代码审查，未实际跑过 | 同上 剩余 5 |
| `release.js` 未单独启动验证（依赖打包版冒烟覆盖） | 同上 剩余 6 |
| 系统文件对话框导入只验证了后端一半，无头环境点不到原生对话框 | 同上 剩余 3 |
| Mac 录音缓冲/连续性仍需在实体 Mac 复测 | `reports/mac-audio.md` |

### 9.6 更大的未做项

- Mac 实机验收（PLAN 第 7 项）仍未关闭：实体 Intel/Apple Silicon 上的首次打开、麦克风、扬声器、通知。
- 0.2.4 的精修、单包下载、安全项完成后需要重新打包、双端冒烟、题库站与 GitHub 同步。
- 题包格式若要从"字符串化 articleJson"改成对象，需按 SCHEMA §7 升版本（当前保持兼容，不升）。

---

## 10. 报告索引（按主题）

| 主题 | 报告 |
|---|---|
| 总计划 / 进度 | `PLAN.md`、`reports/frontend-progress.md`、`reports/final-release.md` |
| 前端规格与验收 | `reports/frontend-spec.md`、`reports/ui-audit.md`、`frontend/screens/` |
| 本地后端 / 题包 | `reports/localapp.md`、`localapp/pack/SCHEMA.md` |
| 题库服务 | `reports/bankserver.md`、`BANKSERVER_HANDOFF.md`、`bankserver/HANDOFF_DEV.md` |
| AI 网关 | `reports/ai-gateway.md`、`localapp/app/dist-electron/main/ai/API.md` |
| 写作评分 | `reports/writing-scorer.md`、`writing-scorer-v2.md`、`writing-scorer-oss.md`、`bankserver/grader/` |
| 学习计划 / 诊断 | `reports/coach-backend.md`、`coach-frontend.md`、`coach-backend-fix.md`、`reports/fix/coach-quickfix.md` |
| 口语 | `reports/speaking-bank.md`、`reports/ds/audit-A4.md` |
| 词书 / 配图 | `reports/vocab.md`、`reports/writing-vocab-images.md`、`reports/ds/audit-A5.md` |
| 内容抽检与勘误 | `reports/qa/content.md`、`reports/fix/content.md`、`reports/ds/audit-A1/A2/A6.md` |
| Mac | `reports/mac.md`、`mac-audio.md`、`mac-final.md`、`release-022-mac.md` |
| Windows | `reports/windows-build.md` |
| 发布 | `reports/release-021.md`、`release-022.md`、`release-023.md`、`reports/ds/audit-A7.md` |
| 安全 | `reports/security-review.md`、`secfix-client.md`、`secfix-server.md`、`reports/ds/server-m4.md` |
| QA 巡检 | `reports/qa/*.md`（考试/单词/口语/写作/教练/引导/回归） |
| 设计 | `design/NOTES.md`、`design/direction-A2.html`、`design/tokens.css` |

---

## 11. 接手第一天建议

1. 跑一遍健康检查：`bankserver.service`、`cloudflared-ielts.service`、`h20-deepseek-tunnel.service`、`curl 127.0.0.1:18780/healthz`、公网首页。
2. 读 `PLAN.md` 的完成清单和最近 3 条日期记录，确认当前版本与正在做的任务。
3. 读 `reports/ds/audit-A7.md` 和 `reports/secfix-*.md` 的"下一版"，这是最接近当前状态的待办。
4. 用 `frontend/tools/run-offline.sh` 起一套隔离环境，打开今天/题库/下载中心/写作/口语/单词，确认没有白屏和控制台错误。
5. 需要改题包时：先 `publish --list` 看版本，改完 `cli.mjs verify` + `flock publish`，再在应用里更新并确认旧记录保留。
6. 需要发版时：按 §6 顺序走，先跑 `release-smoke.mjs`，再双端 VM 冒烟，最后才动 `latest*.json` 和 GitHub。
7. 任何不确定是否属于自己目录的改动，先写进报告让主会话协调；`frontend/`、`localapp/`、`bankserver/` 各有归属任务，不要越界修改。
