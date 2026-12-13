# 口语资料包合成验收套件（`tests/speaking-pack`）

> **验收口径声明**：本目录全部题包数据均为**原创合成数据**，仅用于离线验证 `src/lib/speakpack.ts` 的生成逻辑以及原 `src/lib/speakpack.test.ts`（5 项）的可复跑执行链路，**绝不等同于真实商业题库验收通过**。真实商业题库的最终验收仍须在受控环境中指向真实 `SPEAK_PACKS` 目录单独完成。

## 文件说明

- `generate-synthetic-packs.mjs`：原创合成 `speaking-part1`（9 个话题）与 `speaking-part2-3`（7 张题卡）生成器；输出结构完全遵循 `COMMON.md` 与 `src/lib/speaking.ts` 的 `content/speaking/topics.json` 约定，并写入 `SYNTHETIC-PACK.json` 合成标记。
- `speaking-pack.test.ts`：专属 Vitest 校验套件，核实三份实际导出 Markdown（`full-test.md`、`part1-topic.md`、`part2-3-card.md`）与以下真实边界：
  - 有效长卡（含 5 条题卡要点、追问、7 道 Part 3 讨论题与四段 Band 8.0 范文）及 3 话题 + 长卡触发考官备注预算裁剪；
  - 缺选填项（缺 `titleZh`/`textZh`/`promptZh`/`bulletsZh`/`tags`/`audio`/`followUp`/`sample`/`vocab`/`band`，无 `"You should say:"` 引导语，空 `part3`，空 `bullets`，全无 `sample`，纯空白 `followUp`/`sample.text`/`vocab.en`/`bullet`）；
  - 换行、标点与缩写（标题/题干/要点/追问/词汇中的 `\n`，内联 `"You should say: ..."`，`Dr. Patel` / `e.g.` 缩写不提前截断，HTML 注释中的 `-->` 与换行，strict 队列编号与 `packKeys` 对齐）；
  - 模式与反馈语言矩阵（`exam`/`coach` × `zh`/`en` × 不同目标分）及 AI 英文提示零中文泄露、考官备注「不要朗读」边界。
- `run.mjs`：一键独立临时目录运行入口（仅在子进程设置 `SPEAK_PACKS` 与 `SPEAK2_OUT`，跑完自动清理临时目录）。

## 一键运行（合成口语包 + 原 5 项 + 专属边界套件）

在 `candidate/frontend` 目录下执行：

```bash
TMPDIR=/data/agent-large/ielts-20261212/t38 node tests/speaking-pack/run.mjs
```

如需同时保留三份导出 Markdown 与日志证据：

```bash
TMPDIR=/data/agent-large/ielts-20261212/t38 node tests/speaking-pack/run.mjs \
  --evidence-dir /data/agent-large/ielts-20261212/jobs/38-speaking-pack/evidence
```

## 下一轮全前端验收按需生成合成目录命令

下一轮跑全前端 Vitest（含原 `src/lib/speakpack.test.ts` 5 项，不修改原测试、不污染全局环境变量）时，在 `candidate/frontend` 目录下直接执行以下单条可复跑命令（将 `<TMP_BASE>` 替换为当轮自有短临时目录，例如 `/data/agent-large/ielts-20261212/tXX`）：

```bash
TMPDIR=<TMP_BASE> bash -euo pipefail -c '
  d="$(mktemp -d "${TMPDIR}/spk-synth-XXXXXX")"
  trap "rm -rf \"$d\"" EXIT
  node tests/speaking-pack/generate-synthetic-packs.mjs --out "$d/packs" --quiet
  SPEAK_PACKS="$d/packs" SPEAK2_OUT="$d/out" npx vitest run --maxWorkers=2 --minWorkers=1 src
  SPEAK_PACKS="$d/packs" SPEAK2_OUT="$d/out" SPEAKPACK_REQUIRE_PREWRITTEN=1 npx vitest run --maxWorkers=2 --minWorkers=1 tests/speaking-pack/speaking-pack.test.ts
'
```
