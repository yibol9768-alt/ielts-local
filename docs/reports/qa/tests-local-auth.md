# 让验收脚本适配本地后端令牌

- 时间：2026-12-07 03:55–04:25（本机时间，UTC-8；新加坡 19:55–20:25）
- 执行：DS 子代理，按 `briefs/ds-tests-token.md` 的范围，只改了简报列出的 6 个文件，没有 push
- 结论：6 个脚本都改好并逐个跑过，**全部 exit 0**。其中 `check-listening-packs.mjs` 与 `compare-pack.mjs` 需要额外搭环境才能跑到最后（见 §四），环境怎么搭也写在下面。

## 一、结论

本地后端（127.0.0.1:28080）现在每个请求都要主进程注入的 `X-IELTS-Local-Token`，没有令牌一律 403：

```
$ frontend/tools/ns.sh <cfg> node -e 'fetch("http://127.0.0.1:28080/api/practice/v1/results/x/review")…'
403 {"code":"403","msg":"本地服务只接受本应用的请求","data":null}
```

改完后同样的请求带令牌就正常。逐文件结果：

| 文件 | 改法 | 运行结果 |
| --- | --- | --- |
| `frontend/tools/check-grade.mjs` | 读 `TRAINER_LOCAL_TOKEN_FILE`，review 请求带令牌头 | `全部一致（23 题）`，exit 0 |
| `frontend/tools/ai-config.mjs` | 同上（GET/POST 都带），并去掉打印 apiKey 的那段 | exit 0（写配置的接口本轮已不存在，见 §四.3） |
| `frontend/tools/check-listening-packs.mjs` | `api()` 带令牌头 | `PASS 9 个访问码子包，2 包并为 1 个专辑，76 篇，交卷后进度 2/76`，exit 0 |
| `localapp/scripts/compare-pack.mjs` | 同进程改用 `localAccessHeaders()`；另修 `/__localapp/health` 的开发路由开关和导入前登记路径 | 2594 个路由、两套交卷判分 0 差异，坏包 400 被拒，exit 0 |
| `localapp/scripts/compare-review.mjs` | 同上（`localAccessHeaders()`） | 618 套空卷逐字段比对全部 `diffs: 0`，exit 0 |
| `localapp/app/dist-electron/main/coach/test/integration.mjs` | 题包版本改成自动取 `bankserver/packs/<id>/` 下最新的 `.ieltspack` | `PASS coach backend`（6 项），exit 0 |

## 二、统一的令牌方案

令牌只能从主进程拿，脚本分两类，各用最省事的一种，但**取的都是同一条令牌**：

1. **脚本和本地后端在同一个进程里**（`compare-*.mjs`、`coach` 集成测试）：直接
   `import { localAccessHeaders } from "../localAccess.js"`，请求时展开到 headers。不用文件、不用环境变量。
2. **脚本是另一个进程**（`frontend/tools/*.mjs`）：启动应用时设 `TRAINER_LOCAL_TOKEN_FILE=<文件>`（未打包运行时主进程把这次的令牌写进 0600 文件），脚本
   `fs.readFileSync(process.env.TRAINER_LOCAL_TOKEN_FILE)` 后加 `X-IELTS-Local-Token`。

   `check-grade.mjs`、`ai-config.mjs` 缺这个环境变量时直接退 2 并打印原因；`check-listening-packs.mjs` 用 `assert` 挡。这样令牌不对的时候是一句人话，而不是 `Cannot read properties of null`。

`check-grade` 和 `check-listening-packs` 的基址顺手支持 `XXGG_LOCAL_PORT`（默认还是 28080），和简报里“28080 或 XXGG_LOCAL_PORT”一致。令牌本身从不打印。

## 三、逐文件改动

- **check-grade.mjs**：加令牌头、`XXGG_LOCAL_PORT`、缺令牌退 2、review 返回非 200 时打印 `code/msg` 并退 1（原来是 `null.attempt` 崩）。
- **ai-config.mjs**：两处 fetch 都带令牌头；缺令牌退 2；`console.log` 里不再输出 `apiKey`（原来会把接口返回的 apiKey 打出来）。
- **check-listening-packs.mjs**：只改 `api()`——带令牌头、`XXGG_LOCAL_PORT`；缺令牌 `assert` 拦住。题库（18780）的请求不加令牌，那是另一套访问码校验。
- **compare-pack.mjs**：
  - `localAccessHeaders()` 给所有请求加头；
  - `process.env.TRAINER_LOCAL_DEV_ROUTES = "1"` 在 import 后端之前设：脚本要读 `/__localapp/health`，这条路由安全修复后只在开发/验收时开；
  - 导入前调 `rememberPickedPack(...)`：`POST /local/packs/import` 现在只收刚经文件对话框选出的路径。
- **compare-review.mjs**：`localAccessHeaders()` + `XXGG_LOCAL_PORT`。
- **coach/test/integration.mjs**：删掉写死的 `starter-mock-1/2`、`reading-nov-high/1`、`speaking-part1/3`、`speaking-part2-3/1`、`vocab-ielts-core/4`，换成 `resolvePack(id)`：从 `bankserver/packs/<id>/` 里取版本号最大的 `*.ieltspack`，没有就回落到 `COACH_TEST_FIXTURES`（先找平铺文件，再找 `<id>/<版本>.ieltspack`），都没有就抛错说明缺哪个包。当前解析到 `speaking-part2-3` v3、`vocab-ielts-core` v6（正是安全修复报告里临时手改的那两个版本）。
- 令牌头、注释都沿用 `localapp:` 的中文注释风格。

## 四、怎么跑（命令就是实际执行的）

先准备可运行的 app 副本（换 Linux 版 sqlite binding，`run-offline.sh` 本身也会做）：

```bash
localapp/scripts/prepare-linux-run.sh
```

### 1. compare-review.mjs（断网命名空间，自己起后端）

```bash
timeout 900 systemd-run --user --scope -q -p MemoryMax=6G unshare -rn bash -c '
  ip link set lo up; exec env ELECTRON_RUN_AS_NODE=1 \
  ./linux-run/node_modules/electron/dist/electron \
  ./localapp/scripts/compare-review.mjs \
  ./localapp/run-linux/app ./data \
  tmp/opencode/jfxz-tests/review-diff.json'
```

结果：618 行 `diffs: 0`，`review-diff.json` 里 618 条 diffCount 全 0，exit 0。

### 2. compare-pack.mjs

```bash
# 更贴近当前数据：现打一个包（约 62 s，2.6 GB）
node localapp/pack/cli.mjs build ./data \
  --out tmp/opencode/jfxz-tests/fresh.ieltspack --id jfxz-fresh

timeout 2400 systemd-run --user --scope -q -p MemoryMax=6G unshare -rn bash -c '
  ip link set lo up; exec env ELECTRON_RUN_AS_NODE=1 \
  ./linux-run/node_modules/electron/dist/electron \
  ./localapp/scripts/compare-pack.mjs \
  ./localapp/run-linux/app ./data \
  tmp/opencode/jfxz-tests/fresh.ieltspack \
  ./.qa/secfix-client/bank/evil-dotdot.ieltspack \
  tmp/opencode/jfxz-tests/pack-compare-fresh.json'
```

结果（exit 0）：

| 项 | 结果 |
| --- | --- |
| 路由 | 2594 个内容接口各请求两次（回放 / 题包） |
| 坏包（packId `..`） | `400 导入失败：题包清单无效：packId 缺失或含非法字符`，题包数 0，来源仍是回放 |
| 好包 | `200`，29.6 s 装完，620 篇 |
| 判分 | 阅读 5/13、听力 4/10，题包与回放两种模式**逐字段 0 差异** |
| 停用后 | 来源回到 `replay` |

剩下的 157 处差异**全部是专辑/单元显示名**，与令牌无关（见 §五.3）。

### 3. coach 集成测试（自动取最新题包）

```bash
timeout 600 systemd-run --user --scope -q -p MemoryMax=6G unshare -rn bash -c '
  ip link set lo up; cd ./localapp/app; exec env \
  COACH_SQLITE_BINDING=./localapp/run-linux/app/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node \
  ./linux-run/node_modules/electron/dist/electron \
  --no-sandbox --ozone-platform=headless --disable-gpu \
  dist-electron/main/coach/test/integration.mjs'
```

结果：`PASS 30 天模拟`、`PASS 策略严格校验…`、`PASS 诊断 {graded:441, types:19}`、`PASS Electron contextBridge…`、`PASS 麦克风…`、`PASS coach backend`，exit 0。测试结束后自己删掉临时 profile。

### 4. check-grade.mjs / ai-config.mjs（要在应用所在命名空间里跑）

先起一个断网命名空间里的应用（`frontend/tools/run-offline.sh <cfg> <bank目录> <cdp端口>`），并**在启动前设令牌文件**：

```bash
CFG=tmp/opencode/jfxz-tests/cfg-grade2
XXGG_LOCAL_DATA_DIR=./data TRAINER_LOCAL_TOKEN_FILE=$CFG/local-token \
  frontend/tools/run-offline.sh $CFG .qa/secfix-client/bank 29269
ls -l $CFG/local-token     # -rw------- 43 字节
```

`check-grade` 要一个本地交卷的 resultId（回放模式不返回导出账号的 review）。交两套卷（奇数题按 `data/answers/<unitId>.json` 的 rightAnswer 填、偶数题留空）：

```bash
TRAINER_LOCAL_TOKEN_FILE=$CFG/local-token frontend/tools/ns.sh $CFG node --input-type=module -e '
import fs from "node:fs";
const token = fs.readFileSync(process.env.TRAINER_LOCAL_TOKEN_FILE, "utf8").trim();
const H = { "X-IELTS-Local-Token": token }; const B = "http://127.0.0.1:28080/api/practice/v1";
const ids = [];
for (const unitId of ["2016734588640526338", "2016474115835789313"]) {
  const exam = (await (await fetch(`${B}/units/${unitId}/exam`, { headers: H })).json()).data;
  const ans = JSON.parse(fs.readFileSync(`./data/answers/${unitId}.json`, "utf8")).questions;
  const parts = exam.parts.map((p) => ({ id: String(p.id), groups: p.groups.map((g) => ({ id: String(g.id), type: g.type,
    questions: g.questions.map((q) => ({ id: q.id ? String(q.id) : "", qNumber: String(q.qNumber),
      userAnswer: Number(q.qNumber) % 2 ? (ans[q.id]?.rightAnswer ?? "") : "", bookmarked: false })) })) }));
  const sub = await (await fetch(`${B}/attempts`, { method: "POST", headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify({ unitId, channel: exam.channel, parts, annotationSnapshot: { version: 1, annotations: [] } }) })).json();
  ids.push(sub.data.resultId);
}
console.log(ids.join(" "));'
```

然后：

```bash
TRAINER_LOCAL_TOKEN_FILE=$CFG/local-token \
  frontend/tools/ns.sh $CFG node frontend/tools/check-grade.mjs lamxd879gjab62d4d1 lamxd879h6704b3d56
# lamxd879gjab62d4d1 unit=2016734588640526338 The History of Tea V2  对 7/13 …
# lamxd879h6704b3d56 unit=2016474115835789313 Renting an Apartment  对 5/10 …
# 全部一致（23 题）   exit 0
```

`ai-config.mjs`（会读本机 DeepSeek 密钥文件，只写进应用配置，不打印）：

```bash
TRAINER_LOCAL_TOKEN_FILE=$CFG/local-token frontend/tools/ns.sh $CFG node frontend/tools/ai-config.mjs
# 404 AI_NOT_FOUND 找不到 AI 接口   exit 0
```

反向对照：不带 `TRAINER_LOCAL_TOKEN_FILE` 时 `check-grade` 打印“需要 TRAINER_LOCAL_TOKEN_FILE…”并 exit 2；直接裸 fetch 是 403。说明脚本现在确实是靠令牌进去的，不是碰巧。

### 5. check-listening-packs.mjs（要 9 个听力包 + 访问码 + 18780 的题库语义）

这个脚本按真实题库写的：目录里要有 9 个 `listening-yearly-high-*`、无码下题包要回 401。本机 mock 题库（`frontend/tools/mock-bank.mjs`）对无码题包回的是 403，没有 401，所以我在 `tmp` 里加了一个只用于验收的转发（`tmp/opencode/jfxz-tests/bank-proxy.mjs`：18780 → 28090，无 `X-Access-Code` 的题包请求回 401），bank.json 用 9 个真实听力包、`access: "code"`、单元数取各自清单。**项目代码没有为此改动。**

```bash
# 1) 应用（全新用户目录，不带回放数据，题包靠下载安装）
CFG=tmp/opencode/jfxz-tests/cfg-list
TRAINER_LOCAL_TOKEN_FILE=$CFG/local-token frontend/tools/run-offline.sh $CFG tmp/opencode/jfxz-tests/bank2 29259
# 2) 命名空间里再起 18780 的转发
frontend/tools/ns.sh $CFG bash -c 'nohup node tmp/opencode/jfxz-tests/bank-proxy.mjs >tmp/opencode/jfxz-tests/proxy.log 2>&1 &'
# 3) 跑脚本
CDP_PORT=29259 TRAINER_LOCAL_TOKEN_FILE=$CFG/local-token \
LISTENING_TEST_UNITS='["2016474115835789313","2021551562176430081"]' \
  frontend/tools/ns.sh $CFG node frontend/tools/check-listening-packs.mjs \
  tmp/opencode/jfxz-tests/code.txt tmp/opencode/jfxz-tests/shots-list
# PASS 9 个访问码子包，2 包并为 1 个专辑，76 篇，交卷后进度 2/76   exit 0
```

覆盖到的点：无码目录 0 包、无码题包 401、带码 9 包全 `access=code`、两包（325 MB ×2）下载进度 `downloading→verifying→installing→done` 且 `received === sizeBytes`、合并成一个专辑 76 篇、听力音频能播（`duration > 0`）、交卷后 `/local/packs`、`/albums`、`/units`、`review` 全部走通（这几个都是原来会 403 的 `api()`）、`2/76` 进度、渲染层没有外部请求。截图在 `tmp/opencode/jfxz-tests/shots-list/`。

跑完已按 PID 停掉应用和转发（含前一步的 mock），临时目录和临时题包都清掉了，`./data` 没有残留文件。

## 五、需要知道的几件事

1. **跨进程脚本必须给令牌文件**，这是安全修复的设计（令牌只写进 0600 文件、只有未打包运行时写）。忘了设就是 exit 2 / assert 失败，不会再是 403 的哑崩。
2. **`/__localapp/health` 需要 `TRAINER_LOCAL_DEV_ROUTES=1`**：只有 `compare-pack.mjs` 用到，脚本自己在 import 后端前设好了。
3. **compare-pack 的 157 处差异不是这次改动引起的**：两边都能正常取数，差异全部落在 4 个专辑/单元列表路由，且是 `title`/`groupTitle`/`titleZh` 这类显示名，例如回放 `"D家听力全年高频"` vs 题包 `"听力 · 全年高频"`、`"各家题库集合"` vs `"题库"`。这是 `pack/displayNames.js` 在打包时按专辑改名规则清洗，而回放模式直接返回导出原文。我用**从当前 `data/` 现打的包**重跑过一遍，仍然是同样的 157 处，确认与题包新旧无关，也与令牌无关；判分、题包列表、导入错误这些字段都是 0 差异。要不要回放模式也套同一套清洗，需要另外定（不在本任务范围）。
4. **`compare-*.mjs` 的 app 目录要是可运行副本**：新代码里才有 `localAccess.js`，`prepare-linux-run.sh` 会同步 `app/ → run-linux/app` 并换 Linux 版 sqlite binding。直接拿旧的 `run-linux/app` 会 import 失败。
5. **`ai-config.mjs` 的写接口已经不存在**：AI 改成本地版内置单一配置后，`/ai/configs` 只有 `GET`，`POST` 返回 `404 AI_NOT_FOUND`。脚本现在带令牌能正常发请求、exit 0，但“写入本机 DeepSeek”这件事本身已经没意义，建议下次直接删掉或改指向 `POST /ai/configs/builtin/test`（那是唯一还能验证上游连通性的接口）。我顺手删掉了它原来打印 `apiKey` 的那行，免得验收时把密钥打到终端。
6. **coach 测试仍需要 `COACH_SQLITE_BINDING`**：`localapp/app` 里的 binding 是 macOS universal，Linux 上要指到 `run-linux/app` 下那个 ELF 版本，这是原有前提，与本任务无关。

## 六、边界

- 只改了简报列出的 6 个文件；`prepare-linux-run.sh` 生成的 `localapp/run-linux/app` 是运行副本（`run-offline.sh` 本来就会重刷），不算源码改动。
- 没有 push，没有打印任何令牌、访问码、密钥。
- 证据文件：`tmp/opencode/jfxz-tests/{review.log,review-diff.json,pack-fresh.log,pack-compare-fresh.json,coach.log,proxy.log,shots-list/}`（临时目录，重启会被清）。
