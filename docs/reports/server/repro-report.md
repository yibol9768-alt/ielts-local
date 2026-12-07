以下命令从项目根目录运行。CPU 固定四个 PyTorch 线程。DeepSeek 使用项目现有本机模型代理，最多四个并发。两次正式评分均以前台进程运行并等到退出，CPU 有独立运行锁，OpenIELTS 每篇有单独回执。已有输出时用最后的汇总和校验命令复核。

```bash
node bankserver/grader/eval-v2.mjs verify
systemd-run --user --scope -p MemoryMax=6G node --test bankserver/grader/scorer.test.mjs bankserver/grader/scorer-v2.test.mjs
systemd-run --user --scope -p MemoryMax=6G env OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1 python3 -u bankserver/grader/oss/audit_overlap.py
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/oss/openielts.mjs smoke
systemd-run --user --scope -p MemoryMax=6G node bankserver/grader/oss/openielts.mjs test
systemd-run --user --scope -p MemoryMax=6G env CUDA_VISIBLE_DEVICES= OMP_NUM_THREADS=4 OPENBLAS_NUM_THREADS=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 python3 -u bankserver/grader/oss/run_cpu.py smoke
systemd-run --user --scope -p MemoryMax=6G env CUDA_VISIBLE_DEVICES= OMP_NUM_THREADS=4 OPENBLAS_NUM_THREADS=1 HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 python3 -u bankserver/grader/oss/run_cpu.py test
systemd-run --user --scope -p MemoryMax=6G env OPENBLAS_NUM_THREADS=1 python3 -u bankserver/grader/oss/summarize.py
sha256sum -c bankserver/grader/data/oss/results/{cpu,openielts,audit}-inputs.sha256
```

- v2 校验通过 30 个冻结工件及锁定结果。结果 SHA-256 为 1fbc6f9a7b6593d30c5eed657f085b12568c202cd7c1d969b987aa02e47e796f。新增输入清单校验通过，Stepwise 权重 SHA-256 与作者清单相同。 CPU 输入清单（`../bankserver/grader/data/oss/results/cpu-inputs.sha256`） · OpenIELTS 输入清单（`../bankserver/grader/data/oss/results/openielts-inputs.sha256`） · 查重工件清单（`../bankserver/grader/data/oss/results/audit-inputs.sha256`）
- 五种方案通过公开示例烟测。正式评分新产出 524 份、失败 0；锁定集不支持的 Task 1 不计入对应模型分母。现有评分单测 11/11 通过。汇总复算的 A/B/C/D MAE、命中率和偏差与 v2 持久结果一致，QWK 与 scikit-learn 在固定示例上独立对照一致。 CPU 日志（`../bankserver/grader/data/oss/results/cpu.log`） · OpenIELTS 日志（`../bankserver/grader/data/oss/results/openielts.log`） · 单测日志（`../bankserver/grader/data/oss/results/unit.log`）
- Python 3.12、CPU PyTorch 2.15、Transformers 5.26、scikit-learn 1.9.1、Node.js 24.22。训练源文本、权重、逐篇估分和耗时均放在权限 700 的本地研究目录。报告所附图由汇总脚本生成。 查重日志（`../bankserver/grader/data/oss/results/overlap.log`） · 完整配对统计（`../bankserver/grader/data/oss/results/metrics.json`） · 评测图（`writing-scorer-oss-eval.png`）
