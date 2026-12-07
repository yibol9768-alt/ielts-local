# A7 发布冒烟脚本：检查报告

检查日期：2026-12-07
范围：只做 A7 一节（发布前自动冒烟脚本）与共同规则；只读现有文件，新增文件仅限 `.qa/ds-A7/` 与本报文。

## 交付物

- 脚本：`.qa/ds-A7/release-smoke.mjs`（Node 24，仅用内置模块，无三方依赖；可直接拷进仓库或 CI）
- 自测：`.qa/ds-A7/selftest.sh`（自带 1 正 4 负用例，全部通过）
- 实测记录：`.qa/ds-A7/smoke-0.2.3-local.json`、`.qa/ds-A7/smoke-0.2.3-public.json`、`.qa/ds-A7/smoke-strict.log`

用法：

```bash
node .qa/ds-A7/release-smoke.mjs <app.asar> [题库地址] \
  [--package localapp/app/package.json] [--expect-version 0.2.3] \
  [--strict-package] [--require-catalog-401] [--json 结果.json]
```

退出码：0 全通过，1 有失败项，2 参数或环境错误，可直接当发布门禁。

## 结论

共发现 6 个问题（4 个中等、2 个较低）：最突出的是**简报口径与服务端实际行为冲突**，其次是**发布版本没有单一来源**、**敏感词表三处各维护一份**，其余为门禁缺口、UI 里残留的硬编码版本兜底和脚本自身局限。0.2.3 载荷本身实测干净：密钥、访问码、`18003`、旧品牌与第三方来源标签共 12 条规则 0 命中。

最严重的 5 条：

1. **`/v1/catalog` 无码返回 200，不是简报要求的 401。** 本地 `127.0.0.1:18780` 和公网 `https://ielts.deepresearcharena.com` 实测都是 200，响应只含 24 个 `access=public` 题包。服务端按设计在无码时过滤掉非 public 条目（`bankserver/server.mjs:286-292`，`BANKSERVER_HANDOFF.md:134` 也写明“仅 public”），所以**不是泄露**；但按 A7 简报的字面要求（无码 401）做门禁会一直红。脚本默认判为提醒，加 `--require-catalog-401` 才判失败，并在报告里写明冲突。
2. **发布版本没有单一来源。** `localapp/app/package.json` 仍是 `0.2.0`，0.2.3 只靠 `localapp/scripts/build-mac.sh --version 0.2.3` 在打包时注入 asar 内的 `package.json`。任何绕过构建脚本的打包（直接 `asar pack`、手工补丁）都会悄悄产出错版本。
3. **UI 产物里还留着硬编码的版本兜底 `0.2.0`。** `ui/assets/SettingsView-DGWuIdE9.js` 里有 `j="0.2.0"` 作为初始值，运行时被 `trainer:info` 的 `app.getVersion()`（`dist-electron/main/trainerBridge.js:187-190`）覆盖，所以正常安装后用户看到的是 `0.2.3`，**没有可见错误**；但只要跑在旧壳里或桥接失败，设置页就会显示 0.2.0。`reports/release-023.md` 说的“保留 0.2.0 文本”容易被误读成可见版本不一致。
4. **敏感词表三处各写一份，已经漂移。** `reports/final-release/scan-bundle.py`、`localapp/scripts/scan-win-release.py`、本脚本各有一份品牌/上游词表；Windows 版还多了 `jiufenxuezhang`、UTF-16LE 编码与大小写不敏感匹配。任一处改词，另外两处不会跟着变。
5. **现有两套扫描脚本都只是“扫字节”，没有发布门禁。** 它们不校验版本、UI 资源完整性、主进程入口、题库可用性；A7 脚本补上了这些，但还没接进 `build-*.sh`。

## 问题表

| 级别 | 对象 / 包 id | 文件内路径 | 问题 | 建议改法 |
| --- | --- | --- | --- | --- |
| 中 | bankserver（本地与公网） | `/v1/catalog` 无 `X-Access-Code` | 实测 200 + 24 个 public 题包；A7 简报要求 401。设计如此，但门禁口径与实现冲突 | 二选一：① 服务端改成无码 200 只能拿到“公开目录”的显式语义并在文档固定下来，简报改为“401 或 200 且仅 public”；② 真要求 401，则在 `server.mjs` 的 catalog 分支对 `!c.hasCode` 直接返回 401，并同步客户端首次列目录必须带码 |
| 中 | app.asar（0.2.3 Mac 载荷） | `/package.json` | 包内版本 `0.2.3` 与 `localapp/app/package.json` 的 `0.2.0` 不同；版本只在 `build-mac.sh --version` 注入，无单一来源 | 在仓库放一份 `VERSION`（或直接维护 `localapp/app/package.json`），`build-*.sh` 默认读它，`--version` 仅作覆盖；发布门禁加 `--strict-package` 强制一致 |
| 低 | app.asar（0.2.3 Mac 载荷） | `/ui/assets/SettingsView-DGWuIdE9.js`（`j="0.2.0"`） | UI 里硬编码版本兜底 `0.2.0`；运行时由主进程 `app.getVersion()` 覆盖为 `0.2.3`，正常安装不可见，旧壳/桥接异常时才露出 | 前端构建时注入版本常量（Vite `define` 的 `__APP_VERSION__`），去掉硬编码兜底；发布说明改成“UI 未重建，版本以主进程为准”，避免被读成可见版本错误 |
| 中 | 发布工具链 | `reports/final-release/scan-bundle.py:18-24`、`localapp/scripts/scan-win-release.py:26-31`、`.qa/ds-A7/release-smoke.mjs:41-51` | 同一套品牌/上游词表维护三份；Windows 版多 `jiufenxuezhang`、UTF-16LE、大小写不敏感 | 抽一个 `release-rules.json`（名称→正则，注明编码/大小写），三个脚本都读它；本脚本已支持 `--rules` 直接加载 |
| 中 | 发布工具链 | `localapp/scripts/build-mac.sh`、`build-win.sh` | 构建结束没有统一门禁；扫描、版本、UI 资源、题库连通分散在多个人工步骤 | 在 `build-*.sh` 末尾（或 `prepare-mac-release.mjs` 之后）调用 `release-smoke.mjs`，非 0 退出即中止发布 |
| 低 | 本脚本本身（已知局限） | `.qa/ds-A7/release-smoke.mjs` `referencedAssets()` | 只校验 `ui/index.html` 的直接引用（3 个），不校验入口 chunk 里动态 import 的其它 `assets/*.js|css` 是否齐全 | 若要闭环，增加“从 index.html 入口 JS 递归解析静态/动态 import 并核对存在性”的一步；Vite 产物文件名带哈希，漏文件会直接白屏，值得加 |

## 0.2.3 载荷实测结果

Mac 载荷 `./localapp/dist-mac/0.2.3-release/payload/app.asar`（18,407,290 字节），题库 `http://127.0.0.1:18780`：

| 检查项 | 结果 | 细节 |
| --- | --- | --- |
| asar 结构 | 通过 | 头部 JSON 273,415 字节，1,041 个条目 |
| asar 头部哈希 | 通过 | `7d090eac2bc9e83e…` 与同目录 `asar-integrity.txt` 一致 |
| 敏感词扫描 | 通过 | asar + `app.asar.unpacked`，12 条规则（含模型密钥、访问码、`18003`、旧品牌、上游来源），0 命中 |
| 版本一致 | 通过 | 包内 `package.json` = `0.2.3` = `release-version.txt` |
| 项目 package.json | 提醒 | `0.2.0` ≠ `0.2.3`，构建时由 `--version` 覆盖（见问题表第 2 条） |
| 主进程入口 | 通过 | `dist-electron/main/release.js`，6,291 字节 |
| ui/index.html | 通过 | 705 字节；引用 `theme-boot.js`、`assets/index-CtUq5ddh.js`、`assets/index-BzVPGAT7.css` 全部在包内 |
| 题库 `/healthz` | 通过 | 200，`service=ielts-bankserver api=1` |
| 题库 `/v1/catalog` 无码 | 提醒 | 200，24 个题包全部 `public`（见问题表第 1 条） |
| 题库 `/v1/catalog` 带码 | 通过 | 200，41 个题包（访问码未输出） |

公网 `https://ielts.deepresearcharena.com` 结果相同（`.qa/ds-A7/smoke-0.2.3-public.json`，退出码 0）。
按简报字面口径跑 `--strict-package --require-catalog-401` 得到 2 项失败，退出码 1（`.qa/ds-A7/smoke-strict.log`），说明这两个门禁开关确实会拦。

## 脚本做了哪些检查

1. **asar 结构与完整性**：手工解析 Electron asar 头部（`build-mac.sh:88` 用的同一套偏移：`[4,8)` 头部长度、`[12,16)` JSON 长度、数据区起点 `8+headerSize`），枚举全部条目；同目录有 `asar-integrity.txt` 时用头部 JSON 的 sha256 比对（对应 Info.plist 的 `ElectronAsarIntegrity`）。
2. **敏感内容**：对整份 asar（含头部索引里的文件名）与 `app.asar.unpacked` 逐字节扫描，命中会映射回包内路径。词表来自 `reports/final-release.md` 的“整包扫描”段落及其 `scan-bundle.py`：`9fnnn`、`jingying.vip`、`jiufenxuezhang`、`九分`、`Z家/d家`、`各家题库`、`deepseek-v4.1-flash`、`127.0.0.1:18003`、`opencode/opencode.json`，外加数字边界匹配的 `18003`。**访问码不写进脚本**，运行时从 `~/.config/jfxz/bank-access-code` 读取；模型密钥同理按 `~/.config/opencode/opencode.json` 的 `{file:…}` 引用解析。命中只报路径与规则名，值一律隐去。
3. **版本**：基准优先级为 `--expect-version` → asar 同目录/上一级的 `release-version.txt` → `--package` 指定的项目 `package.json`；包内 `package.json` 版本必须等于基准。项目 `package.json` 与基准不同默认只提醒（这套构建就是靠 `--version` 注入），`--strict-package` 才判失败。
4. **主进程入口**：`package.json.main` 指向的文件必须在包内且非空（`unpacked` 的查磁盘）。
5. **ui/index.html**：存在、非空，解析 `src`/`href`（跳过 `http:`、`data:`、`//`、`#`），相对路径按 `/ui/` 解析后逐个核对在包内且非 0 字节。
6. **题库**：`/healthz` 必须 200（有 JSON 时校验 `ok:true`）；`/v1/catalog` 无码必须 401，或 200 且不含非 `public` 条目（`--require-catalog-401` 时只认 401）；有访问码时再核对一次带码 200 与题包数。

## 检查方法与命令

```bash
# 实测（本机题库）
cd .
node .qa/ds-A7/release-smoke.mjs localapp/dist-mac/0.2.3-release/payload/app.asar \
  http://127.0.0.1:18780 --package localapp/app/package.json \
  --json .qa/ds-A7/smoke-0.2.3-local.json

# 实测（公网源站）
node .qa/ds-A7/release-smoke.mjs localapp/dist-mac/0.2.3-release/payload/app.asar \
  https://ielts.deepresearcharena.com --package localapp/app/package.json \
  --json .qa/ds-A7/smoke-0.2.3-public.json

# 按简报字面口径（无码必须 401、项目版本必须一致）
node .qa/ds-A7/release-smoke.mjs localapp/dist-mac/0.2.3-release/payload/app.asar \
  http://127.0.0.1:18780 --package localapp/app/package.json \
  --strict-package --require-catalog-401

# 自测（1 正 4 负）
.qa/ds-A7/selftest.sh
```

自测结果：最小包全通过、敏感词/访问码/版本/缺资源被抓、主进程入口缺失被抓、非法 asar 被抓、题库不可达被抓，5/5 通过。负向用例用的假访问码是 `[已清洗]`，只存在于 `selftest.sh`，与真实访问码无关；已核对 `.qa/ds-A7/` 下所有文件不含真实访问码与模型密钥。

## 局限

- 只测 asar 与 `.unpacked`，不测 dmg/exe 外层封装、签名与 Gatekeeper（那是 `reports/final-release/` 与 `reports/release-023/` 的既有流程）。
- UI 资源只覆盖 `index.html` 的直接引用，不递归解析打包后 chunk 的 import 图（问题表最后一条）。
- `/v1/catalog` 的 401 口径未擅自修改服务端；写的是“按简报判失败”的开关，最终改代码还是改简报需由主会话决定。
- 脚本不 push、不改任何现有文件；`git` 未使用。
