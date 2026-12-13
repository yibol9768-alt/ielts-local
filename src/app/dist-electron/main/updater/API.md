# 应用内更新（主进程）

[更新桥文档](../../../../../docs/UPDATE-BRIDGE.md)记录三层版本、发布渠道、`window.trainer.update` 的参数、状态和错误。后台热更新的回退与迁移规则见 [改造报告](../../../../../reports/app-update-overhaul.md)。

## 整包更新

- `update.js` 优先检查官方 GitHub Release，兼容时回退到题库站；固定发布地址之外的 HTTP 源仅供开发外壳的本机验收。
- `download.js` 校验每一跳下载地址、版本化文件名、长度和 SHA-256。下载落盘于 `userData/updates/shell/`。`.part` 文件保留供续传，服务端必须返回匹配的 `Content-Range` 才追加。下载完成后原子保存校验记录，安装前重新核对文件。
- `index.js` 注册 IPC、合并并发下载或安装、广播进度，并在安排 Windows 安装后退出应用。Windows 启动后通过 `installOutcome` 读取并清除上次安装结果。
- `install.js` 使用 Electron 的退出后启动机制运行 Windows 安装助手。助手运行 NSIS `/S` 并检查退出码，再启动应用。macOS 用系统方式打开已校验的 DMG，保留系统安全检查，用户退出旧应用并拖入「应用程序」。Linux 保留外部下载入口。

## 界面热更新（hot UI）

只更新前端构建产物（`localapp/app/ui`），不重装应用。实现：`updater/hotui.js`（纯逻辑，可单测）、`updater/hotui-runtime.js`（Electron 接线）、`updater/uiKey.js`（内置签名公钥）。打包脚本：`localapp/scripts/make-ui-update.mjs`。

### 能热更新 / 不能热更新

| 可以热更新（发 ui-x.y.z.n.zip） | 必须走全量更新（发安装包） |
| --- | --- |
| `frontend/` 里的页面、组件、样式、文案、前端逻辑 | 外壳引导、窗口权限和更新器（后台业务 JS 使用独立后台热更新） |
| 打进前端包的内置数据（词表、提示语、静态 JSON、图片） | `dist-electron/preload/index.cjs`（`window.trainer` 新增/改接口） |
| 只调用**当前外壳已有**的 `window.trainer` 接口的改动 | Electron 版本、原生模块（better-sqlite3）、`package.json` 依赖 |
| | 窗口参数、菜单、协议、权限、安装器、签名 |
| | 前端改动依赖新的主进程/preload 接口时：前端包写 `--min-shell <新外壳版本>`，老外壳不会安装 |

### 版本号

界面版本 `x.y.z` 或 `x.y.z.n`。外壳 0.2.4 上的界面小改动依次发 `0.2.4.1`、`0.2.4.2`…；内置界面的版本 = `ui/ui-version.json` 的 `version`，没有时等于外壳版本。只有热更新版本**严格新于**内置界面时才使用，所以全量更新到 0.2.5 后会自动改用 0.2.5 的内置界面。

### 发布物（GitHub `yibol9768-alt/ielts-local` 的滚动发布 `ui-latest`；题库站 `/v1/app/` 为备份源）

`ui-manifest.json`：

```json
{ "schema": 1, "kind": "ielts-trainer-ui", "version": "0.2.4.1", "file": "ui-0.2.4.1.zip",
  "sha256": "<zip 的 sha256>", "size": 370940, "minShell": "0.2.4",
  "publishedAt": "2026-12-07T…Z", "notes": "…", "keyId": "ui-2026-12", "signature": "<Ed25519 base64>" }
```

签名内容：`JSON.stringify(["ielts-trainer-ui-manifest/v1", schema, kind, version, file, sha256, size, minShell, publishedAt ?? "", notes ?? ""])` 的 UTF-8 字节。私钥只在发布机 `~/.config/jfxz/ui-signing-key.pem`（600）。zip 内是 `ui/` 目录的全部文件（不含 `.map`）+ `ui-version.json`。

### 客户端流程

1. 启动 8 秒后自动检查（遵守“自动检查新版本”开关；6 小时内最多一次），用户点“立即检查”时强制检查。
2. 取清单：`https://github.com/yibol9768-alt/ielts-local/releases/download/ui-latest/ui-manifest.json` → 失败回退 `<题库源>/v1/app/ui-manifest.json`。手动跟重定向，每跳过白名单（同全量更新）；访问码只发给题库源。
3. 校验清单格式与 Ed25519 签名（公钥内置）→ 版本比当前在用/内置/已下载的都新、不在坏版本列表、`minShell` ≤ 外壳版本才下载（否则 `phase:"needs-shell"`）。
4. 下载 zip（超过声明大小立即中止）→ sha256 + 大小必须与清单一致 → 解到 `userData/ui/.stage-*` → 写 `.ui-meta.json`（每个文件的大小与 sha256）→ rename 成 `userData/ui/<版本>/` → 原子写 `userData/ui/state.json`（`current` 指向新版本，`previous` 指向正在用的版本）。只保留 current/previous 两个目录。
5. 生效：下次启动，或用户点“立即生效”（`apply()`：所有窗口 `loadFile` 新入口，保留当前路由）。

`state.json` 就是 brief 里的 “`userData/ui/current`” 指针（Windows 上建符号链接需要权限，所以用 JSON 指针 + 原子 rename）：

```json
{ "current": "0.2.4.1", "previous": null, "trial": null, "confirmed": ["0.2.4.1"], "bad": [{"version":"0.2.4.2","reason":"首屏 20 秒内没有就绪","at":0}], "lastCheckAt": 0 }
```

### 启动选界面与回滚

- 每次启动：`current` → `previous` → 内置 `ui/`，取第一个“不在坏版本列表、比内置新、文件逐个 sha256 核对无误、minShell 满足”的版本。文件缺失或被改动 → 记坏版本并回退。
- 未确认过的版本以“试运行”加载（`state.trial`）。首屏就绪的判定：`#app` 下出现子元素（主进程每 300ms 探测），或渲染层调用 `window.trainer.update.ui.ready()`。就绪即写入 `confirmed`。
- 试运行期间渲染进程崩溃、主框架加载失败、或 20 秒内没就绪 → 记坏版本、指针退回上一版、立即重载窗口。
- 试运行期间应用被强退/卡死：下次启动发现 `trial` 还在 → 记坏版本、回退。
- 坏版本以后不再下载安装（`phase:"latest"`）。

### 渲染层接口：`window.trainer.update.ui`

| 方法 | 说明 |
| --- | --- |
| `state()` | `{ phase, active:{version,source:"hot"\|"bundled",trial}, bundledVersion, shellVersion, staged, latest:{version,minShell,notes,size,publishedAt}\|null, source:"github"\|"bank"\|null, progress, error:{code,message}\|null, rolledBack:{version,reason}\|null, bad:[...], lastCheckAt }` |
| `check({force})` | 检查并在有新版时后台下载安装，返回 `state()` |
| `apply()` | 立即生效：`{ ok, version?, code?, message?, state }`，成功后窗口重载 |
| `ready()` | 可选：前端首屏挂载后调用，提前确认 |
| `onChange(cb)` | 事件 `trainer:ui-update`，载荷同 `state()`；返回退订函数 |

`phase`：`idle | checking | downloading | ready（已下载待生效，看 staged）| latest | needs-shell | error | disabled`。

错误码：`UI_MANIFEST_INVALID`、`UI_SIGNATURE_INVALID`、`UI_SHA256_MISMATCH`、`UI_PACKAGE_INVALID`、`UI_BAD_URL`、`UI_HTTP_ERROR`、`UI_CHECK_FAILED`；`apply()` 另有 `UI_NOTHING_TO_APPLY`、`UI_UNUSABLE`、`UI_NOT_READY`。

调试开关（仅开发模式 `!app.isPackaged`）：`TRAINER_UI_GITHUB_BASE=<url>|off`、`TRAINER_UI_READY_TIMEOUT_MS`；任何模式 `TRAINER_UI_HOT=0` 关闭热更新（只用内置界面）。

页面白名单：热更新界面在 `userData/ui/<版本>/index.html`，本地后端令牌（`localAccess.registerRendererAccess`）与麦克风权限（`microphone.js` 的 `isTrainerUiPage`）都已放行这些入口。
