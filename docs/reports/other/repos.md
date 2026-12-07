# 报告：公开/私有仓库（2026-12-06）

## 仓库
- 公开 https://github.com/yibol9768-alt/ielts-local （PUBLIC，main：98e2c83、23b4491）——工作目录 `<repo>`
- 私有 https://github.com/yibol9768-alt/ielts-local-data （PRIVATE，main：a6e8bfe）——工作目录 `./repo-data`
- 提交作者 Yibo Liu <[已清洗]>，提交信息末尾带 Co-Authored-By 行。**数据 Release 还没上传**（等通知）。

## 公开仓库：原版 + 补丁
| 路径 | 作用 |
|---|---|
| `patches/base.json` | 锁定原版 0.9.23-rc.2：app.asar sha256 `9ea21695…6f142`；记录改过的 8 个文件、新增的 2 个文件、原版/成品文件树哈希 |
| `patches/<相对路径>.json` | 每个原版文件一份：`origSha256`、`patchedSha256`、`edits[]`（`{find,replace}` 或长段用 `{from,to,origLength,replace}`）。共 55 处，最长定位串 106 字符（上限 200） |
| `src/app/` | 新增文件原样：`dist-electron/main/localBackend.js`、`dist/localapp.css` |
| `frontend/` | 预留给自有前端（Vue 3 + Vite + TS），README 写了路线：现阶段=原版+补丁，下一阶段=自有前端替换 |
| `scripts/lib/patch.mjs` | token 级 Myers diff → 字符串补丁；应用：所有定位串在原版里必须唯一，一次性拼接，再验 sha256 |
| `scripts/build.mjs` | `--app <原版.app>` 或 `--asar <app.asar>`（要带 .unpacked）→ 校验 sha256 → 解包 → 打补丁 → 加新文件 → `node --check` → 文件树哈希校验 → 打 asar（better-sqlite3 unpacked）→ asar-integrity.txt + finalize-mac.sh |
| `scripts/finalize-mac.sh` | Mac：ditto 拷原版 → 换 asar → 删 app-update.yml → 可选 `--data` 拷进 Resources/local-data → 改 bundle id/名称、删 URL types、写 ElectronAsarIntegrity → 删原签名和公证票据 → `xattr -cr` → ad-hoc `codesign --deep` 并 verify。基于 L 的脚本改写（加了 --data/--out、dmg 自动卸载） |
| `scripts/make-mac-app.sh` | Mac 上一条命令：`bash scripts/make-mac-app.sh <原版.dmg> --data <数据>` |
| `scripts/sync-from-localapp.mjs` | `--orig mac/asar --mod localapp/app`：重新生成 patches/ 与 src/app/，每个补丁自检能逐字节还原；路径用参数，不写死本机路径 |

以后 localapp/app 有改动时：
```
cd <repo>
node scripts/sync-from-localapp.mjs --orig ./mac/asar --mod ./localapp/app
node scripts/build.mjs --asar ./mac/App.app/Contents/Resources/app.asar --out tmp/x   # 验证
# 再跑泄密检查（下面两个脚本）后提交推送
```

## 构建验证（Linux，以 mac/App.app 里的原版 app.asar 为输入）
- sha256 校验通过；8 个文件打补丁、2 个新增文件；文件树哈希与 localapp/app 一致。
- `diff -r build/app localapp/app`：**完全一致**（两边都是 1068 个文件，没有需要放过的差异）。
- 生成的 app.asar 再解包后与 localapp/app 一致；**app.asar 与 L 的 `localapp/dist-mac/payload/app.asar` 逐字节相同**（asar 头 sha256 都是 `64aea8f6…`）；app.asar.unpacked 与原版相同。
- 反例：asar 多一个字节 → 报“原版版本不匹配”退出；原版文件被改 → 报 sha256 不对；定位串找不到 → 报“第 N 处修改找不到原字符串，原版版本不匹配”。
- 没在 Mac 上跑过：finalize-mac.sh、make-mac-app.sh 只过了 `bash -n`；等 Mac 虚拟机好了再测。

## 私有仓库
- `exporter/`（同步自 ./exporter，没有 logs/）、README（导出方法；token 只写“用 XXGG_TOKEN_FILE 指向一个 600 文件”）、`manifest/`（每个 Release 的 summary.json、files.sha256、parts.sha256）、`scripts/pack-data.sh`、`scripts/restore-data.sh`。
- pack：tar（按名字排序、owner 0）| gzip/pigz | split 分卷（默认 1900m，脚本拒绝 ≥2GB）；排除 `answers/_submissions.jsonl`、`*.part`、`*.tmp`；`--upload` 才会 `gh release create/upload`。
- 试打包（没上传）：从 data 抽 308 个文件（29 MB）放进 scratchpad，用 5m 分卷打出 3 卷 → restore `--from` → 分卷校验、逐文件 sha256 校验通过，`diff -r` 一致。试打包的清单没提交。
- 全量上传时：`cd repo-data && scripts/pack-data.sh ./data --tag data-YYYYMMDD --upload`，然后提交 `manifest/<tag>/`。

## 泄密检查（脚本 `reports/leakcheck/secrets.sh`、`overlap.mjs`；结果 `secrets.txt`、`public-overlap.txt`）
对两个仓库的工作树、全部提交和提交信息都查了：
- token、client-id 的值（`grep -F -f` 600 临时文件，不打印）：两个仓库都**没查到**。正对照：模式能命中原 token/client-id 文件。
- `deepseek-key`、`[已清洗]`、`[已清洗]/[已清洗]`、`[已清洗]…`、`.config/jfxz`、本机路径（/home、/root、/mnt）、用户名 liuyibo、Bearer、JWT：都**没查到**。
- 邮箱只有 [已清洗]（提交作者）和 [已清洗]；手机号形态 0 个；仓库里没有 logs/ 或 data/ 文件，也没有 >1MB 的文件。
- 公开仓库是否含原版文件：原版 1010 个不同的文件哈希（mac/asar + app.asar.unpacked），和仓库全部 24 个 blob（含历史）、22 个工作树文件比，**同哈希 0 个**。
- 和原版的最长公共子串（64 字符 n-gram 索引，≥79 字符一定能查到）：补丁最长 106（preload 定位串）、88（index.js），新文件 ≤65（sqlite3.c 里的分隔线）。**唯一超过 200 的是 LICENSE 和 node_modules/ms 的 MIT 标准条文**（1026 字符，是 MIT 模板文字，不是原版代码）。
- 原版特征串：`examDataService` 只作为文件名出现（base.json、补丁文件的 file 字段）；`class $R`、`__APP_CONFIG__` 没有出现。

## 说明
- 按主会话补充：mac-polish.css 一开始提交过（98e2c83），第二个提交已删掉。它是我们自己写的，不涉及原版和密钥，所以没有改写历史。
- 品牌名“九分学长”出现在 README 免责声明和 app 显示名（九分学长雅思·本地版，是 L 定的）里；README 写明与九分学长无关。
