# 写作评分服务

评分入口为 `POST /v1/ai/grade/writing`，请求头为 `X-Access-Code`。使用题库网关的错码冷却、全局并发和每 IP 请求及 token 限额。写作工作最多占 6 个并发槽，每篇内各次模型调用顺序执行，逐次记账。校准模型与锚点加载自同目录下的 `data/`。其内容由服务端维护，有审校和资料权限的运行环境可显式配置 `BANK_AI_WRITING_GRADER=1`。

| 项目 | 约定 |
|---|---|
| JSON 请求 | `{task:"task1"\|"task2", question, answerText, chartDescription?}`。`answer` 是兼容别名。Task 1 图表传独立数据转写（题包 `parts[i].reference.chartSummary`）；讲评中的年份、类别和数值清单只以它为唯一依据。书信把写信要求完整放在题面。 |
| 现有字段 | `overallBand`、`scores`、`improvementChecklist`、`rewrite`、`annotations`、`limitations`、`disclaimer`、`usage`。索引使用原始作文的 UTF-16 下标。 |
| 四项讲评 | `criterionFeedback` 按 `scores` 同名键返回 `{band,comment,nextBandAction,evidence}`。引文仅来自考生本篇作文，可能为空。 |
| 大致范围 | `estimatedBandRange: {lower,upper}\|null`。估分使用 `overallBand`。范围取独立开发残差的较保守半径，Task 1 与 Task 2 一致限制在 ±1 分内；缺同类样本时按合并池取半径，同样不超过 1 分。显示为“大致范围”，避免标注为确定概率。超短作答或残差工件不可用时为 null。 |
| 研究区间 | `confidence: {level,lower,upper,calibrationSize,method}`。`level=0.8`。题型有独立残差时为 `split-conformal`；缺独立残差时用其他题型的合并残差给出 `pooled-conformal`（半径不超过 1 分，并在 `limitations` 注明参考性较低）。仅当连合并残差都不可用时上下界为 null、`method="unavailable"`。 |
| 样本对比 | `anchorsCompared: [{band,comparison}]`。按半分档显示方向和简短分项对比。 |
| 错误 | 无码 401、错码 403、配额或并发 429（`Retry-After`）、无效请求 400、评分输出无效 502、服务不可用 503。旧服务或关闭此路由返回 404。主进程收到网关的这类 404 时沿用旧写作评分。 |

## 运行与复核

在项目根目录执行。数据文件和模型工件使用服务器目录 `bankserver/grader/data/`，目录权限 700。代码仓库只同步评分模块和约定文档。数据来源和标签局限见报告。取官方文件时保留原始 PDF 和版权说明。

```bash
umask 077
uv pip install --python /usr/bin/python3 --target bankserver/grader/data/python onnxruntime==1.24.4 tokenizers==0.22.2
hf download sentence-transformers/all-MiniLM-L6-v2 tokenizer.json onnx/model_quint8_avx2.onnx \
  --revision 1110a243fdf4706b3f48f1d95db1a4f5529b4d41 --local-dir bankserver/grader/data/models/all-MiniLM-L6-v2
hf download Owenxu/LLMs-AES-IELTS-TASK2 data.csv README.md --type dataset \
  --revision e85f947c23c609553b358411c759d72f4dbb0aae --local-dir bankserver/grader/data/raw/owen
hf download nlpatunt/D_Ielts_Writing_Dataset train.csv validation.csv README.md --type dataset \
  --revision 38a7230b6421441a5cfcecbbb7171c91f34ef4b5 --local-dir bankserver/grader/data/raw/sgrades
```

按报告里的官方来源下载 PDF 为 `data/raw/ielts-ac.pdf` 和 `data/raw/ielts-gt.pdf`，分别运行 `pdftotext -layout` 生成同名 `.txt`。对有权使用的本地文件，`official-ocr.mjs` 依赖 Poppler 的 `pdfimages` 及现有模型代理，抽取扫描原文。OCR 只读取样文图像，评分标签来自独立提取的 PDF 文字。生成样本后按协议完成开发和一次性测试。

```bash
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/official-ocr.mjs
systemd-run --user --scope -p MemoryMax=6G python3 bankserver/grader/prepare.py
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/build-index.mjs
systemd-run --user --scope -p MemoryMax=6G node --test bankserver/grader/scorer.test.mjs
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/eval.mjs dev
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/eval.mjs test
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/smoke.mjs
```

每条命令在前台等待完成。评测只允许单进程，内部最多 6 个模型请求并发。测试 lock、断点结果、指标和校准的哈希在 `data/`。原有测试集用于一次性验收，后续有经确认的新数据时使用新的题目组进行独立测试。活跃服务只需样本索引、锚点、校准结果、Python 依赖及 ONNX 模型和 tokenizer。

## 第 2 轮

生产的 systemd 开关在用户单元的 `30-writing-grader.conf`，内容为 `Environment=BANK_AI_WRITING_GRADER=1`。旧客户端仍按现有响应字段读取评分。前端可在 `estimatedBandRange` 非空时读取上下界。Academic Task 1 题包的 `parts[i].reference.chartSummary` 传入请求的 `chartDescription`。

一次性评测的事先约定及决策门槛见 EVAL_SPEC_v2.md（`bankserver/grader/EVAL_SPEC_v2.md`）。以下命令都以前台方式运行。现有站点的数据目录已完成冻结及评测时只运行最后的校验命令。

```bash
systemd-run --user --scope -p MemoryMax=6G python3 bankserver/grader/prepare_v2.py
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/eval-v2.mjs index
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/eval-v2.mjs dev
node bankserver/grader/eval-v2.mjs seal
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/eval-v2.mjs test
node bankserver/grader/eval-v2.mjs verify
```

验收当前生产服务可运行 `node bankserver/grader/production-smoke-v2.mjs`。它只输出验证状态、估分、上下界、批注数量和耗时。第 2 轮数据、对照模型输出和锁存放于 `data/v2/`。
