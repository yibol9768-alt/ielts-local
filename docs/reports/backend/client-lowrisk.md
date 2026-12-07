# 客户端低风险安全项（L1–L3）· 实现报告

- 日期：2026-12-07 04:20（新加坡时间 20:20）
- 范围：`localapp/app/dist-electron/main/` 下的访问码存储、题库源地址校验、题包下载校验；未改 `frontend/`、`localAccess.js`、本地后端令牌与 Host/Origin 逻辑，未 push。
- 备份：<code>jfxz-backup/ds-client-lowris&#107;-20261207-041454/</code>（改动前整个 `dist-electron/main`，含 `ai/`、`coach/`、`pack/` 子目录）
- 结论：三项都完成，8 个 node 单元测试全过，`ai/test/integration.mjs` 回归通过（exit 0）；另外补跑了两组 Electron 冒烟（IPC 层、下载端到端），也全部通过。0.2.3 打包窗口的处理见 §六。

## 一、结论

| 项目 | 做法 | 结果 |
| --- | --- | --- |
| L1 访问码明文落盘 | 访问码用 `safeStorage.encryptString` 加密后写 `accessCodeCipher`（`safeStorage:v1:<base64>`），落盘文件原子写 + 0600；启动时把旧 `accessCode` 明文迁移成密文并删除明文字段；safeStorage 不可用时保留旧行为、收紧权限并记日志；解密失败按“未设置”处理，不崩溃 | 完成 |
| L2 题库源允许 http | 非 `127.0.0.1`/`localhost`/`::1` 的地址必须是 https。保存、试连目录、下载、AI 上游四处统一校验；不合法时 `trainer:bank-set-config` 返回 `{ ok:false, code:"INSECURE_SOURCE_URL", error:"…" }`，不写文件。另外给 `bankFetch` 加了 `redirect:"error"`，`X-Access-Code` 不会跟着跨域重定向发出去 | 完成 |
| L3 缺 sha256 也能装 | 目录条目没有合法 64 位 hex sha256 时，`trainer:bank-download` 和下载任务本体都返回 `CHECKSUM_REQUIRED`，不建任务、不写盘、不安装；校验步骤改为无条件执行（原来 `if (j.sha256)` 会跳过） | 完成 |
| 回归 | 单元测试 8/8；`ai/test/integration.mjs` 全流程 PASS；本机 http 题库源下载、校验、安装成功；sha 不符时拒绝安装且不落目录 | 通过 |

## 二、改了什么

| 文件 | 改动 | 说明 |
| --- | --- | --- |
| `main/bankConfigStore.js`（新增，178 行） | `BankConfigStore`、`validateSourceUrl`、`packChecksum`、`encryptionAvailable`、`getBankConfigStore()` 单例 | 不 `import electron`，safeStorage 由调用方注入，所以能直接用 node 跑单元测试。文件路径 `userData/trainer-bank.json`；密文字段 `accessCodeCipher`；写盘先写 `*.tmp-<pid>`（0600）再 rename，并 chmod 0600 |
| `main/trainerBridge.js` | 删掉自己的 `readCfg`/`writeCfg`/`cfgFile`，改用 store；`registerTrainerBridge()` 里启动迁移；`bank-set-config` 校验并返回结构化结果；`baseUrl()` 统一校验（目录试连也走这里）；`bankFetch` 加 `redirect:"error"`；下载入口和 `runJob` 都要求 sha256，校验改为无条件；断点续传的暂停任务记录改用 `packChecksum(p)` | `get-config` 仍返回明文访问码（前端设置页保存时会把读到的码原样写回，这次不能改 frontend），见 §五 |
| `main/ai/bank-config.js` | 改用同一个 store 读配置（解密后使用）；`bankConnection` 在发请求前校验地址，http 非本机返回 `AI_UNAVAILABLE`（原文“请检查题库源地址”换成具体原因） | AI 和下载中心共用同一份配置，避免两套读法不一致 |
| `main/test/lowrisk.test.mjs`（新增，156 行） | `node --test` 单测，覆盖 L1 迁移/加密/不可用/密文损坏、L2 地址规则与拒绝保存、L3 sha256 归一与拒绝 | 用假 safeStorage，不依赖 Electron |

没有改：`frontend/`、`main/localAccess.js`、`main/index.js`、`main/release.js`、`main/localBackend.js`、`main/pack/*`。备份目录与现文件逐文件比对，只有上表 4 个文件不同/新增。

### L1 细节

- 迁移时机：`registerTrainerBridge()` 启动时调用 `store.migrate()`。开发入口 `index.js` 和发布入口 `release.js` 都会调用它，两条路都覆盖。
- 迁移条件：文件里有非空 `accessCode` 且 safeStorage 可用 → 加密写回，删掉 `accessCode`，写 `accessCodeCipher`；已迁移的文件再启动是空操作。
- safeStorage“可用”的判定：`isEncryptionAvailable()` 为真，且 Linux 上 `getSelectedStorageBackend()` 不是 `basic_text`。`basic_text` 用固定密钥，等于没加密，所以按不可用处理（本机无头环境实测就是 `basic_text`）。
- 不可用时：保留明文、chmod 0600、打一条日志（不打印访问码），行为与旧版一致；下次系统钥匙串可用了会自动迁移。
- 解密失败（例如把用户目录拷到另一台机器）：按未设置处理并记日志，用户重填访问码即可，不会让设置页报错。
- 权限：每次写盘和迁移后都 chmod 0600（Windows 上等价 no-op）。
- 访问码不会出现在任何日志、错误信息或 `publicJob()` 里；`read()` 返回给渲染层的对象已剔除 `accessCodeCipher`。

### L2 细节与错误码

| 场景 | 返回 |
| --- | --- |
| `http://bank.example.com`、`http://192.168.1.9:8080`、`http://10.0.0.5` | `{ ok:false, code:"INSECURE_SOURCE_URL", error:"题库地址必须使用 HTTPS（只有本机 127.0.0.1/localhost 可以用 HTTP）" }` |
| `ftp://…`、`file://…`、`https://…`、`not a url` | `code:"INVALID_SOURCE_URL"` |
| 空地址 | 保存时允许（保持旧行为：等于“未配置”，随后试连/下载会报 `SOURCE_NOT_CONFIGURED`）；`AI` 侧仍是 `AI_NEEDS_ACCESS_CODE` 优先 |
| 本机 http（含 `[::1]`、大小写、带路径） | 允许；保存时统一去掉末尾 `/` |
| 保存被拒 | 文件一个字节都不改（单测断言了前后内容相等） |

目录试连（`trainer:bank-catalog` 的 probe）走同一个 `baseUrl()`，所以填 `http://公网地址` 点“测试”会直接显示 HTTPS 错误，而不是先去连一次。

### L3 细节

- `packChecksum(pack)`：trim 后必须是 `^[a-f0-9]{64}$`（大小写不敏感，统一归一为小写）；否则 `null`。
- `trainer:bank-download`：`validPack` 之后立刻校验，失败返回 `{ ok:false, code:"CHECKSUM_REQUIRED", error:"题库目录缺少 SHA-256，已拒绝下载安装" }`，不会出现在 `bank-jobs` 里。
- `runJob`：任务开始时再校验一次（覆盖“上次没下完、重启后从暂停任务续传”的路径），并把 `j.sha256` 设为归一后的值；校验步骤不再判空，sha 不符仍然删掉 `.part` 并报 `CHECKSUM_MISMATCH`。
- 目录列表本身不拒绝缺 sha 的包（界面仍能看到“无包可下”之外的信息），只有下载/安装拒绝。

## 三、单元测试

命令（前台，工作目录 `.`）：

```
node --test localapp/app/dist-electron/main/test/lowrisk.test.mjs
```

结果：`tests 8 / pass 8 / fail 0`，exit 0。用例：

1. 旧版明文迁移为密文、删明文、权限 0600、无临时文件残留、二次迁移空操作；
2. 保存新访问码加密落盘、清空后两个字段都不留；
3. safeStorage 不可用时保留明文 + 0600 + 日志；
4. Linux `basic_text` 按不可用处理；
5. 密文损坏按未设置处理且不抛异常；
6. L2 地址矩阵（https 任意主机、http 本机各写法、公网/局域网 http 拒绝、非法协议/凭据）；
7. L2 保存被拒时原文件不变、本机 http 可保存；
8. L3 sha256 大小写/空白归一，缺失、短串、超长、非字符串一律 `null`。

## 四、回归与额外冒烟

### 4.1 指定回归：AI 集成测试

准备：把改后的 `main/` 同步到 `.qa/ds-lowrisk/app/`（`node_modules` 指向 `.qa/secfix-client/app/node_modules` 的 Linux 版 SQLite），前台运行：

```
cd ./.qa/ds-lowrisk
XXGG_LOCAL_PORT=28181 ./linux-run/node_modules/electron/dist/electron \
  --no-sandbox --ozone-platform=headless app/dist-electron/main/ai/test/integration.mjs \
  ./bankserver/packs/reading-nov-high/2.ieltspack \
  ./bankserver/packs/listening-yearly-high-01/2.ieltspack
```

结果：`PASS AI 集成、访问码迁移、能力状态、错误字段、真实题包讲题、暂停扣时、复盘笔记`，`EXIT=0`。完整输出在 `.qa/ds-lowrisk/integration.log`。日志里的 `ANGLE/EGL ... default X display` 是无头环境没有 GPU 的正常噪声，不影响结果。

说明：这个测试自己写明文 `trainer-bank.json`（`saveBank()`），正好验证了“旧明文格式仍能读”的兼容路径；它跑在 `safeStorage=false, backend=basic_text` 的环境里，也就是 L1 的“不可用”分支。

### 4.2 IPC 冒烟（真实 Electron）

脚本 `.qa/ds-lowrisk/ipc-smoke.mjs`：在真实 Electron 里 `registerTrainerBridge()`，预置明文配置，然后直接调用已注册的 IPC 处理器：

```
cd ./.qa/ds-lowrisk
./linux-run/node_modules/electron/dist/electron --no-sandbox --ozone-platform=headless ipc-smoke.mjs
```

输出（exit 0）：

```
[bank-config] safeStorage 不可用（没有可用的系统钥匙串），迁移明文访问码时保留旧版明文行为，文件权限已设为 0600
PASS 启动迁移：safeStorage=false backend=basic_text 密文=false 权限=600
PASS 保存 http 公网地址被拒：INSECURE_SOURCE_URL 题库地址必须使用 HTTPS（只有本机 127.0.0.1/localhost 可以用 HTTP）
PASS 保存 http 局域网地址被拒
PASS 保存 https 与本机 http 正常，拒绝时文件不变
PASS 缺 sha256 拒绝下载：CHECKSUM_REQUIRED 题库目录缺少 SHA-256，已拒绝下载安装
PASS 非法 sha256 拒绝下载
PASS 低风险项 IPC 冒烟全部通过
```

### 4.3 下载端到端（真实 Electron + 本地后端 + mock 题库）

脚本 `.qa/ds-lowrisk/app/download-smoke.mjs`：启动本地后端和 `frontend/tools/mock-bank.mjs`（`http://127.0.0.1:28190`，两个条目：正常包 + 一个 sha 被改坏的包），走完整 IPC 下载链路：

```
cd ./.qa/ds-lowrisk/app
./linux-run/node_modules/electron/dist/electron --no-sandbox --ozone-platform=headless download-smoke.mjs
```

输出（exit 0）：

```
PASS 本机 http 题库源可以保存
PASS 目录返回 2 个包，sha256 存在
PASS 有 sha256 的包下载、校验、安装成功：reading-nov-high
PASS sha256 不符时拒绝安装：CHECKSUM_MISMATCH 文件校验失败（SHA-256 不一致），已删除，请重新下载
PASS 下载链路端到端通过（userData=lowrisk‐dl-...）
```

这一组同时证明：L2 没有把本机 http mock 源挡掉；L3 的正向路径（有 sha 能装）和负向路径（sha 不符不装）都成立。

## 五、已知限制 / 需要协调的事

1. **`trainer:bank-get-config` 仍把明文访问码返回给渲染层**。这是 L1 遗留：设置页保存时会 `Object.assign(src, await getConfig())` 再原样写回，改成只回 `hasAccessCode` 必须同时改前端，超出本次“不许改 frontend”的范围。落盘已经是密文，渲染层拿到的明文只在本进程内存里。建议下一版前端配合改成“不回传、空值表示不修改”。
2. **保存被拒时设置页仍会弹“题库源已保存”**。`SettingsView.vue` 的 `saveSource()` 不检查返回值，`Object.assign(src, c)` 拿不到 `sourceUrl`，随后的“测试连接”会显示 HTTPS 错误，所以用户能看到正确原因，但 toast 文案是错的。修法同样在前端：判断 `c.ok === false` 后 `toast(c.error, "error")` 并 return。已写进本报告，没动前端。
3. **safeStorage 的加密强度取决于系统钥匙串**。无头 Linux 是 `basic_text`，按不可用处理；Windows/macOS 正常可用。加密分支目前只在单元测试（假 safeStorage）里跑过，真实环境没有钥匙串可验证。密文与当前系统用户绑定，换机器/换用户后需要重填访问码（会记为“解密失败、按未设置处理”）。
4. **下载中断的任务**：旧版本留下的 `.part` 若对应目录条目缺 sha256，续传会直接报 `CHECKSUM_REQUIRED` 并停在 error（不会再无条件安装）。这是预期行为。
5. **没有跑界面回归**。无头环境没有窗口，本轮只跑了主进程侧测试；`reports/secfix-client/ui-regression.mjs` 那种整套 UI 回归没有重跑，发版前建议在能开窗口的环境里至少手点一次“设置页保存 https / http 地址”和“下载中心装一个包”。
6. **服务端目录仍未签名**。sha256 和包来自同一来源，只能防传输损坏，防不了恶意题库源（security-review 里也提到）。服务端签名 + 客户端内置公钥是后续独立改动。
7. `bankFetch` 把 `redirect:"error"` 触发的失败统一报成 `NETWORK`（“无法连接题库服务”），文案略笼统；行为是对的（不会跟随重定向）。

## 六、0.2.3 打包窗口的处理

按你的要求，改动前先等 0.2.3 的两个产物。实际情况：

- `localapp/dist-mac/0.2.3-release/signed/IELTS-Trainer-0.2.3-mac-universal.dmg` 在 03:51 就有；
- Windows 安装包在 `localapp/dist-win/0.2.3-release/IELTS-Trainer-0.2.3-win-x64-setup.exe`（03:50，带 `.sha256`），但你指定的顶层路径 `localapp/dist-win/IELTS-Trainer-0.2.3-win-x64-setup.exe` 一直没有出现；
- 03:58–04:15 前台每 60 秒轮询（共 17 次左右），顶层 exe 始终不存在；同期 `ps` 里没有任何 `build-win/nsis/hdiutil/codesign` 进程，`dist-win`、`dist-mac` 也没有新文件（最后一次写入停在 03:51）。`scripts/build-win.sh` 的最后一步才是把 exe `mv` 到 `--out` 根目录，看起来本次构建用了 `--out dist-win/0.2.3-release`，顶层发布拷贝留给后续步骤。

判定：0.2.3 的 asar 快照在 03:49/03:50 已冻结、打包进程已结束，改 `main/` 不会再影响这次安装包，于是在 04:14 先备份再开始改。如果顶层 exe 的拷贝还会发生，它拷的是旧快照，不受本次改动影响。

## 七、文件清单

| 文件 | 行数 | md5 |
| --- | --- | --- |
| `main/bankConfigStore.js` | 178 | `41437b9687267cc03a74e6dcddc1ae17` |
| `main/trainerBridge.js` | 271 | `0e460dbf58179026f38913b1a9649309` |
| `main/ai/bank-config.js` | 27 | `e075c20243ba978b515ec7a2995cdd11` |
| `main/test/lowrisk.test.mjs` | 156 | `0fe14cb67fd7c5d108a31ac8a8acf878` |

验收脚本与日志（不属于发布产物）：`.qa/ds-lowrisk/{ipc-smoke.mjs, download-smoke.mjs, bank/bank.json, integration.log}`；Electron 副本在 `.qa/ds-lowrisk/app/`。
