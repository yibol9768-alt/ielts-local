# 修复块：背单词 + 首次使用/下载中心/设置 + 学习计划/强弱项（中断于重启）

状态：**中断于重启**（2026-12-07 约 00:20 PST / 16:20 SGT）。代码修改已全部落盘。前端在中断前已构建进 `localapp/app/ui`（00:19，`npm run build` 退出码 0），`vue-tsc` 类型检查通过。我起的 Electron 和 mock 题库进程都已按 PID 关掉。

## 续做清单（重启后）

1. 在 UTC−11 时区重启验收实例：`TZ=Pacific/Pago_Pago .qa/fix-vocabcoach/run.sh cfg-a 39231`。之后用 `nsenter -t $(cat .qa/fix-vocabcoach/cfg-a/electron-main.pid) -U -n --preserve-credentials node <脚本>` 跑：
   - 复验 C-04 的界面表现。最后一次改动（任务只认排进计划之后的练习）只有单元测试，还没在应用里看过。上一轮应用里今天没有任务，却显示“超前 2 天”。这次计划是在诊断卷之后生成的，应不再超前。
   - 补 C-02 的界面验证。上一轮今天是周日、不是学习日，没有口语任务，没能点开。办法：把 studyDays 改为全周后重新生成计划，再点今天的「整套练习」。
2. 等内容勘误任务把 `reports/fix/vocabcoach-content-handoff.json` 并入词书 v6，再复核 VOC-05/06/07。
3. 补全本报告：每条附上截图，写最终结论。

## 各条状态

图例：✅ 已修并在应用里验证；🟡 已修，只有单元测试或部分验证；⏸ 交给别的任务。截图在 `.qa/fix-vocabcoach/shots/`。

### 背单词（reports/qa/vocab.md）
| 编号 | 改了什么 | 验证 | 状态 |
|---|---|---|---|
| VOC-01 | `fsrs.ts` 不再由评分 1 推算 `wrong`。`store.rate` 改为显式记两项：客观答错数 `wrong` 和自评不认识 `unsure`。错词本收录这两类词，客观答错的排在前面。`wrongLabel` 显示「答错 N 次 · 自评不认识」。 | 用 QA 的同一组词端到端跑：`on` 选错 1 次，错词本显示「答错 1 次」；`in` 自评不认识，显示「自评不认识」。shots `voc01-group-end`、`voc01-wrong-list` | ✅ |
| VOC-02 | 拼写错输后靠提示改对，或主动要过提示，都记为「拼错 N 次，提示后答对」。这类不算首答正确，错输次数计入错词本，FSRS 评分最高给 2。结算抬头改为「首答正确率」。 | `as` 先输 `zz` 再改对：结算显示「拼错 1 次，提示后答对」，错词本显示「答错 1 次」 | ✅ |
| VOC-03 | 单词本新增「已掌握」标签，与首页数字同一口径。首页卡片改为打开 `tab=mastered`。 | 首页 1 个 → 列表 1 词 `say`。shot `voc03-mastered-list` | ✅ |
| VOC-04 | 查词不再作为一个标签。有关键词时显示搜索结果，清除后回到所选标签（默认「词书」）。 | 搜 `on` 得 120 词，清除后回到「词书」1680 词。shot `voc04-search-cleared` | ✅ |
| VOC-05/06/07 | 词书数据问题。内容勘误任务正在构建 v6，为避免两边各自重建、发布同一批包，我没有动题包，只写了精确勘误交接：`reports/fix/vocabcoach-content-handoff.json`（3 条例句换句、2 条译文、3 张图撤下）。 | — | ⏸ 待主会话协调并入 v6 |
| VOC-08 | 首页标题按当前队列显示。打卡后又有词到期时，显示「已打卡，又有 N 个词要复习」，并保留「已打卡」标签。 | 打卡后恢复已斩词：标题从「今天的任务完成了」变为「已打卡，又有 1 个词要复习」。shot `voc08-home-after-due` | ✅ |
| VOC-09 | 学习页切换英美音时调用 `saveSettings()`。 | 切美音后重载仍为美音，kv 中保存为 `en-US`。shot `voc09-accent-after-reload` | ✅ |
| VOC-10 | `styles/base.css`（共享文件，最小改动）把 `.fake-lights` 默认改为 `display:none`，只在 `data-fake-mac="1"` 时显示。 | Linux 上 display 为 none，退出键 left=16、标题 left=58，不再重叠 | ✅ |
| VOC-11 | 进度只数题目和详情卡，不计结算步骤，到结算时满格。 | 结算显示 30/30、100%。shot `voc01-group-end` | ✅ |

### 首次使用 / 下载中心 / 设置（reports/qa/onboarding.md）
| 编号 | 改了什么 | 验证 | 状态 |
|---|---|---|---|
| ONB-01 | 主进程 `trainer:bank-catalog` 增加 `probe` 参数，可用未保存的地址或访问码试连，不写配置；preload 和 `env.d.ts` 同步更新。`Onboarding.vue` 改为先试连、验证通过才保存，按结构化错误码提示。公开题包入口在验码失败、或旧版遗留错码时仍可用，跳过时清掉遗留的错码。 | 输错码：配置为空、公开入口可点，重载后仍可点。预存错码时可跳过并清掉。正确码验证后保存。shots `onb01-*` | ✅ |
| ONB-02 | `DownloadsView.vue` 更换访问码时先试连，失败则原码、权限和 AI 状态都不变，提示「原来的访问码保持不变」。 | 更换为错码后原码仍在，目录未降级。shot `onb02-replace-wrong-kept` | ✅ |
| ONB-03 | 设置页「测试连接」测的是表单里当前填的地址和码，结果前面标出实际探测的地址。 | 填 `127.0.0.1:39219` 不保存直接测：显示「…39219 · 无法连接题库服务」，已保存的地址不变。shot `onb03-test-unsaved-address` | ✅ |
| ONB-04 | 离线时这部分标题改为「已安装的题包 · 暂时连不上题库服务，无法检查更新」。来源显示「从题库下载，已安装」，不再露出 `.part` 文件名。 | 杀掉 mock 题库后，5 个包均按上述显示。shot `onb04-offline-installed` | ✅ |
| ONB-05 | `AiStatusRow.vue`：对话不可用但转写或识别可用时，显示「部分可用」和各项能力标签。 | 用 `trainer.ai.mock` 模拟 `unavailable` + 仅转写可用，显示「部分可用」，录音转写为可用状态。shot `onb05-ai-partial` | ✅（模拟状态，未接真实网关） |
| ONB-06 | `release.js` 的应用、编辑、显示、窗口菜单全部改为中文标签（关于、服务、隐藏、退出、撤销、拷贝等）。 | 仅 `node --check` 通过。`release.js` 是发布入口，验收实例走的是 `index.js`，菜单未在运行中查看。 | 🟡 待实际启动 release 入口查看 |

### 学习计划 / 强弱项 / 教练 / 统计（reports/qa/coach.md）
| 编号 | 改了什么 | 验证 | 状态 |
|---|---|---|---|
| C-01 | 出诊断结果后，在诊断状态里记 `awaiting:"start"`。今天页和诊断组件据此直接回到结果卡和「按诊断结果生成计划」；计划页显示「回到诊断结果」。生成计划或跳过后清除该状态。 | 真实交卷出结果 → 看完整分析 → 回今天：结果卡和按钮都在；计划页提示正确；生成计划后 awaiting 清空。shots `c01-*` | ✅ |
| C-02 | `nav.ts`：任务带 `speakingSetId` 时一律按整套打开（与口语页「整套」同一入口）。 | 代码已改。应用里今天是非学习日，没有口语任务，还没点开验证。 | 🟡 续做 |
| C-03 | 后端 `analysis.js`：空卷（一题没答）不计入估分、弱项、错因、趋势和练习数，另记 `blankAttempts` 并给出说明。`diagnostic.js`：空卷不算完成诊断步骤，标出 `blankAt`。`progress.js`：空卷不给正确率，不派生错题复盘。前端：诊断清单提示「上次交的是空卷…请重做」，结果卡提示证据不足；统计页写「N 题已判分 · 作答 M 题」；向导「不清楚」分支改用后端分析估分，口径统一。 | 单元测试通过。应用里交空卷听力后，该步未完成并给出重做提示。shot `c03-blank-listening-not-done` | ✅ |
| C-04 | `progress.js`：复盘任务只认原记录之后的重做；旧版误判为完成的会撤回。另新增：任务带 `plannedAt`，只认排进计划之后的练习（`service.js` 生成时写入）。 | 单元测试通过。后一项在应用里未复验（上一轮的“超前 2 天”就是它要修的） | 🟡 续做应用复验 |
| C-05 | 向导中「先做诊断」分支只显示诊断提示。 | 只出现 1 段提示，不含「中等水平」。shot `c05-wizard-diag` | ✅ |
| C-06 | 诊断清单改为如实说明：听力建议选「仿真」，阅读建议按考试时长计时。 | shot `c06-diag-steps` | ✅ |
| C-07 | 今天页（副标题和侧栏）、教练页：没有考试日期时都显示「距计划结束」。 | 今天页「距计划结束还有 41 天」，侧栏「距计划结束」，教练页「距计划结束 41 天」 | ✅ |
| C-08 | 策略卡日期改为按本地日期显示 `createdAt`。 | 在 UTC−11 时区（本地 12-06、UTC 12-07）显示「12 月 6 日生成」。shot `c08-plan-strategy-date` | ✅ |
| C-09 | 趋势标题改为「近 7 天 vs 前 7 天的正确率」；缺少上一周期时说明原因。 | shot `c09-trend` | ✅ |
| C-10 | `schedule.js`：临时调整（这周、下周、某几天）只重排范围内的日子，范围外原样保留。已完成任务超过调整后时长时写 `overBudgetZh`。`service.js` 在计划里写入 `adjustment` 范围。`AdjustDialog.vue` 显示适用范围和超额说明。 | 单元测试通过（下周 30 分钟不再把今天改回 60；超额给出说明）。应用里预览显示「适用范围：12/7 周一 – 12/13 周日，每个学习日 30 分钟。范围外的日子保持不变」，今天不在变化行里。shots `c10-*` | ✅ |
| 追加：统计错因 | `StatsView.vue`：错因按「非正确即错」统计（`state !== "1"`）。 | 4 条记录共 52 题：state 1 有 12 题，0 有 37 题，2 有 3 题。错因合计 40，等于记录里非正确的题数 40；旧逻辑只会得 37。shot `stats-causes` | ✅ |

## 测试

- `localapp/app/dist-electron/main/coach/test/fix-vocabcoach.mjs`（新增）：覆盖 C-03、C-04（含 plannedAt）、C-10，全部 PASS。运行：`ELECTRON_RUN_AS_NODE=1 COACH_SQLITE_MODULE=linux-run/native/node_modules/better-sqlite3-multiple-ciphers COACH_SQLITE_BINDING=…/better_sqlite3.node linux-run/node_modules/electron/dist/electron <该文件>`
- `coach/test/integration.mjs`：30 天模拟、策略、诊断、IPC 四段 PASS。诊断的已判分数从 443 变为 427，是因为模拟数据里的空卷不再计入，属预期变化。最后的 `verifyMicrophone` 失败，与本块无关：`microphone.js` 不是我改的，测试只捕获到最后注册的处理器，拿到的是 `unsupported`。请主会话转给负责麦克风的任务。
- 端到端验收脚本：`.qa/fix-vocabcoach/{onb,vocab,stats,offline,coach3}.mjs`，实例脚本 `.qa/fix-vocabcoach/run.sh`（独立网络命名空间 + mock 题库 + 应用副本）。
- 本块没有调用真实 AI。

## 改动的共享文件（都是最小改动）

`styles/base.css`（`.fake-lights`）、`env.d.ts`（`catalog` 签名）、`components/AiStatusRow.vue`、`components/Onboarding.vue`、主进程 `trainerBridge.js`（catalog probe）、`preload/index.cjs`（catalog 透传参数）、`release.js`（菜单中文）。
