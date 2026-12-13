# 默认构建模式（Web / 桌面）行为验收说明

本目录用于在不从 shell 手动注入 `VITE_WEB` 环境变量的前提下，直接验证候选前端默认命令 `npm run build:web` 与 `npm run build` 生成产物的真实运行时 UI 行为（不覆盖共享 `dist` / `dist-web`，不修改产品源码、依赖或系统证书信任库）。

## 验证覆盖

1. **`BM1_default_web_build_mobile_login_onboarding_api_and_sw`**：
   - 在 `TMPDIR` 独立快照副本中，清空 `VITE_WEB` 后直接执行 `npm run build:web`；
   - 使用本地无头 Chromium（`390×844` 移动视口）+ 临时 1 天回环自签 HTTPS 证书（仅通过 `--ignore-certificate-errors-spki-list` 放行，不写入系统信任）+ 真实 `candidate/webapi/server.mjs` 与合成账号；
   - 断言产物真实进入 Web 模式：`html.is-web` 生效、`window.trainer.web === true`、`apiBase === <origin>/web/api`、未登录自动跳转 `#/login` 手机登录页、登录走真实 `/web/api/v1/auth/login` 且零请求发往桌面 `127.0.0.1:28080`、登录后可进入 `#/welcome` 引导、隐藏桌面侧栏「题包」并将 `#/downloads` 重定向到 `#/library`、真实注册激活 `/web/sw.js`（作用域 `/web/`）且不缓存 `/web/api/*` 与 `/v1/media/*`。
2. **`BM2_default_desktop_build_preserves_local_entry_and_no_web_sw`**：
   - 在同一隔离快照（已存在 `.env.web`）中清空 `VITE_WEB` 后直接执行 `npm run build`；
   - 断言产物使用相对 `./assets/` 且不含 `sw.js`、`manifest.webmanifest`、`icon.svg`；
   - 在 HTTPS 安全上下文下带 Electron 风格 preload（本地回环 API）与无 preload 两种场景断言：`html.is-web` 为 `false`、不覆写 `window.trainer`、不强跳 `#/login`、保留侧栏「题包」与 `#/downloads` 本地入口、请求命中本地桌面 API 且零请求发往 `/web/api/*`、零 Web Service Worker 注册。
3. **`BM3_default_web_build_upgrade_interruption_offline_fallback_and_recovery`**：
   - 在 `TMPDIR` 两个独立副本中均通过默认 `npm run build:web`（不传 `VITE_WEB`）生成内容哈希不同的版本 A 与版本 B；
   - 在版本 A 登录并保存做题草稿后切至版本 B 并对 B 入口 JS 注入 HTTP 503 中断升级；
   - 断言断网后仍可离线进入上一可用版（A）并保留练习草稿，恢复联网与 503 后自动切换至版本 B（在线与离线均可打开且草稿完整）。

## 运行方式

```bash
cd /data/agent-large/ielts-20261212/candidate/frontend
TMPDIR=/data/agent-large/ielts-20261212/t44 \
BUILD_MODES_EVIDENCE_DIR=/data/agent-large/ielts-20261212/jobs/44-web-build/evidence/after \
env -u VITE_WEB node tests/build-modes/run.mjs
```

### 可选环境变量

- `TMPDIR`：隔离构建副本、临时自签证书与无头浏览器 profile 根目录（默认工作根下 `t44`；运行结束后自动清理本轮子目录）。
- `BUILD_MODES_EVIDENCE_DIR`：输出 `results.json` 及 `build-web-A.log`、`build-web-B.log`、`build-desktop.log` 的目录。
- `BUILD_MODES_ONLY`：按子串过滤只跑单个场景（如 `BM1`、`BM2`、`BM3`）。
- `BUILD_MODES_KEEP_TMP=1`：排障时保留本轮临时目录。
