# 开源雅思写作评分调研与评测

**生产继续使用方案 C。** 调研 12 个开源或有公开工件的方案，在 v2 锁定集上前台实测 5 个，524 次评分全部完成。没有候选同时改善低档和高档偏差。训练来源可核对的 Stepwise 和 TFCS Ridge，筛后 MAE 比同篇 C 分别高 0.094 和 0.139 分。

OpenIELTS 的 DeepSeek 适配版在筛后 96 篇 Task 2 上最接近 C，MAE 0.573 对 0.578，半分命中率 74.0% 对 68.8%。MAE 配对差为 −0.005，95% 区间 [−0.077, +0.098]。高档偏差为 −1.107，较同篇 C 的 −0.786 更低。底座训练语料未公开，结果作为提示词对照。

## 候选与许可

权重和代码的许可按发布者声明记录。样本文本、标签、检索锚点及训练数据另行核对。规模为权重或运行组件的大致大小。CPU 与 LLM 的实测耗时见下文。

| 候选 | 许可证与训练来源 | 输出与运行成本 | 评测范围 |
| --- | --- | --- | --- |
| Stepwise ModernBERT MoE | 基模 Apache-2.0。微调权重未声明许可证，Writing9 数据卡标为 unknown。作者从该来源用 4,096 篇训练、256 篇选轮次，未公开相应训练作文 ID。 | Task 2 四项，取四项均值为总分。权重 600 MB，CPU 一次编码。 [模型卡](https://huggingface.co/Baileyy/stepwise-ielts-modernbert-moe/tree/a717d7902963f5f6a38a724e2decd629f7181b23) · [训练语料](https://huggingface.co/datasets/ndtran0101/writing9-ielts-essays) | 实测 |
| TFCS-IELTS | 源码 MIT。上游 chillies 数据卡未声明许可，发布 6,782/1,454/486 篇处理后的训练、验证、测试集。 | Task 2 总分。第一阶段是 5,000 特征 TF-IDF Ridge，可在 CPU 训练。后两阶段增加 DistilBERT 回归（典型 FP32 约 270 MB）、MiniLM 检索与本地 3B GGUF 生成。 [模型卡](https://github.com/teslaoruz/TFCS-IELTS/blob/4d34eb17fc3784bfe731222efc1def4a2ed635a7/MODEL_CARD.md) · [许可](https://github.com/teslaoruz/TFCS-IELTS/blob/4d34eb17fc3784bfe731222efc1def4a2ed635a7/LICENSE) · [训练语料](https://huggingface.co/datasets/chillies/IELTS-writing-task%2D2-evaluation) | 实测第一阶段 |
| OpenIELTS-AI | 源码 MIT。Task 2 配置是零样例提示，无评分器微调语料。底座训练名单未披露。 | Task 2 总分、四项与证据。单次 LLM 请求，格式失败时可重试。用 DeepSeek 适配原提示、配置和输出结构。 [源码与许可](https://github.com/Shpaldik/OpenIELTS-AI/tree/4d876f34407bd5ecfae5ae55114ced53c38c30b4) | 实测适配版 |
| Sebas DistilRoBERTa 回归 | 模型卡 Apache-2.0。模型卡未披露训练集、标注方式、输入格式及分值尺度。 | 82.1M 参数、328 MB FP32，单标量回归。CPU 一次编码。 [模型卡](https://huggingface.co/sebasgaviria79/ielts-grading-regression/tree/d46529679c9ba779c1fd0b567ceb20009b8b0c6c) | 实测，尺度按 Band 解释 |
| KevSun IELTS RoBERTa | 原权重卡与 safetensors 镜像均标 MIT。模型卡称约 18,000 篇，关联论文称 14,500 训练、2,000 测试。训练原文、样本 ID 与逐篇授权未公开。 | 499 MB FP32，四项及独立总分，共五维。CPU 一次编码。作者示例的逐篇最大值归一化会固定至少一维为 9。 [权重](https://huggingface.co/JacobLinCool/IELTS_essay_scoring_safetensors/tree/8d8d0193ec4cfcbc9c780fc6e71810dca7ee41f6) · [原模型卡](https://huggingface.co/KevSun/IELTS_essay_scoring) · [论文 §2.3](https://arxiv.org/html/2406.01198v1#S2.SS3) | 实测作者后处理 |
| Grade Your IELTS | README 声明 MIT，仓库无独立许可证文件，训练 CSV 的上游授权未核实。CSV 包含四项标签。 | 部署目标是 DeBERTa-v3 Task 2 总分，也有其他回归基线和训练笔记本。无固定部署权重。 [源码](https://github.com/edbertw/Grade-Your-IELTS/tree/016c9e5d439163bf8f85e86cd3ab761c7f232c0d) | 核查发布 CSV |
| Girafe BERT Band Predictor | 仓库无明确许可证。作者称从 Writing9 抓取 11,000 篇并分档平衡，未公开可核对的 DVC 样本或可直接加载的权重。 | BERT-base 约 110M 参数，Task 2 总分，部署方案支持 ONNX/TensorRT。 [训练及导出说明](https://github.com/girafe-ai/mlops-ielts-band-predictor/tree/2aa5ef1d53a4fca8112c76117a00dc14e92e8b2a) | 核查可见 Writing9 来源 |
| AdienAspen 多任务 DeBERTa | GitHub 无许可证，HF 标 other 且 LICENSE 为空。作者提到 Write & Improve、Learning Agency Lab AES 和 Chillest-IELTS。训练笔记本读公开主 CSV，其中包含派生分项和带偏移的档位。 | Task 2 四项，283 MB 自定义 PyTorch 权重，另需分项特征与运行环境。 [源码与数据](https://github.com/AdienAspen/ia-ml-ielts-essay-scoring/tree/a8dc165106085eade0d3aa8b72a5227e7c302990) · [权重](https://huggingface.co/AdienAspen/ML-IELTS-Essay_Scoring-NLP-Model/tree/131cddd3ef24150ba60f01c16bfac4fecf63b5d3) | 核查公开主 CSV 及训练子集 |
| Suladzhan IELTS Calibration | README 声明框架、提示词和结构为 MIT，真题量表和样本保留原权利。提示依赖公开样文作为上下文。 | Task 1/2 四项与总分。单次 LLM 请求，附完整锚点时输入较长。 [框架与样文](https://github.com/suladzhan/llm-ielts-writing-evaluation-framework/tree/42342b96e44b98b96d3d7b6d1d00c18f8b059c68) | 核查公开锚点 |
| KevSun English Essay RoBERTa | 权重卡标 MIT，ELLIPSE 原作者发布数据采用 CC BY-NC-SA 4.0，Kaggle 比赛数据另有条款。模型卡与论文所述语料量不同。 | 499 MB 权重，CPU 一次编码。Cohesion 可作为 CC 特征，Vocabulary/Phraseology 可作为 LR 特征，Syntax/Grammar/Conventions 可作为 GRA 特征，缺 TR/TA 与 IELTS 总分。 [模型卡](https://huggingface.co/KevSun/Engessay_grading_ML) · [原始语料](https://github.com/scrosseye/ELLIPSE-Corpus) · [比赛规则](https://www.kaggle.com/competitions/feedback-prize-english-language-learning/rules) | 核查公开训练语料 |
| LearningAgencyLab Longformer SetFit | 模型仓库未声明许可证或确切训练名单。ASAP 2.0 公开训练 CSV 用作代理，Kaggle 和发布者页面对各自分发版的许可标示不同。 | Longformer 权重 595 MB，输入最多约 4,098 tokens，加逻辑回归头，输出 1–6 整体类别。CPU 可运行，缺 IELTS 四项和原生档位。 [模型卡](https://huggingface.co/LearningAgencyLab/automated-essay-scoring-setfit/tree/69ce33643610dcb487421380dea28536488be7d5) · [比赛数据](https://www.kaggle.com/competitions/learning-agency-lab-automated-essay-scoring-2/data) · [语料发布者](https://the-learning-agency.com/datasets/asap-2-0/) | 审计代理语料 |
| S-GRADES IELTS 基线 | 研究平台及实验公开。IELTS 样本镜像未声明额外商业授权，Kaggle 上游标为 Other。 | Task 1/2 总分基准，运行成本从线性特征到编码器或 LLM，按所选基线而异。Task 1 图表缺失。 [论文](https://aclanthology.org/2026.findings-aacl.24/) · [项目](https://sgrades.eng.unt.edu/) · [IELTS 语料](https://huggingface.co/datasets/nlpatunt/D_Ielts_Writing_Dataset) | 核查公开训练、验证集 |

## 训练重叠核查

115 篇全部经过查重，含 94 篇教师评分 Task 2、9 篇官方考官评分及 12 篇来源待确认的缺图 Task 1。与原始 A/B/C/D 核对 ID、题组、题型、标签和来源后，用统一正文匹配。全文经 NFKC、小写化及英数分词。近似匹配先用词三元组召回，再用三元组双侧覆盖或编辑相似度判定。阈值和题组配对区间见 评测协议（`bankserver/grader/oss/PROTOCOL.md`）。

| 候选 | 核对的公开文本数 | 锁定集命中及处理 |
| --- | ---: | --- |
| Stepwise | Writing9 train 114,504、test 49,071、增广 2,500 | 两篇。owen-419 在 train 精确命中、在 test 另有近重复。ielts-ac-p23 在 train 近重复，编辑相似度 0.905。两篇均剔除。训练的 4,096 篇未逐篇公开，按整份已披露来源保守排除。 |
| TFCS Ridge | 发布的 train/val/test 共 8,722，上游 chillies train/test 共 10,324 | owen-419 精确命中实际训练集，也命中上游 train。验证和测试文件无命中。剔除这一篇。 |
| OpenIELTS | 原仓库示例 1 份，另查公开代理语料 | 示例无命中。评分提示没有作文示范。DeepSeek 的预训练及后训练语料无法核实，**可能泄漏**。与 C 使用相同底座，此处主要是评分提示的对照。 |
| Sebas | 无公开训练语料，查公开代理语料 | 无法将代理命中归因到训练，**可能泄漏**。 |
| KevSun IELTS | 模型卡公开演示 1 篇，另查公开代理语料 | 演示无命中。论文和模型卡均没有训练名单，**可能泄漏**。 |
| Grade Your IELTS | 发布的 IELTS CSV 1,435 | 12 篇精确重合，覆盖 v2 全部 Mazlum 缺图样本。该仓库训练输入与锁定集存在直接重叠，缺逐次训练切分名单，**可能泄漏**。 |
| Girafe BERT Band Predictor | 同站点 Writing9 166,075 篇 | 命中与 Stepwise 相同两篇，但这批语料与该项目抓取的 11,000 篇关系未核实，**可能泄漏**。 |
| AdienAspen | 主 CSV 11,984，训练子集 CSV 3,590 | 两文件均无命中。笔记本读主表并再切分。其他提及来源与训练检查点之间未能逐篇对应。 |
| Suladzhan | 三份 Markdown 里的 24 篇公开锚点 | 无命中。它依赖宿主 LLM，若采用同类运行方式，底座仍**可能泄漏**。 |
| KevSun English Essay | ELLIPSE 原作者公开 train 3,911 | 无命中。原作者另发的测试归档加密，模型训练名单未披露，公开分割无法覆盖作者所述完整规模，**可能泄漏**。 |
| LearningAgencyLab SetFit | ASAP 2.0 公开训练代理 17,307 | 无命中。未确认该代理是此权重的训练集，**可能泄漏**。 |
| S-GRADES IELTS | Mazlum 镜像 train 1,147、validation 144 | train 命中 12 篇，validation 命中其中 1 篇的另一份文本。若用这两部分训练，12 篇从比较中移除。 |

对 OpenIELTS、Sebas 和 KevSun，筛后结果保守排除 Writing9、chillies、Grade Your IELTS 和公开提示锚点的全部匹配。Task 2 剔除上表两篇，Sebas 和 KevSun 额外筛除 12 篇缺图 Task 1。另用 Owen 与 S-GRADES 作最敏感的排除检查。Owen 的非空文本中精确命中 94 篇教师作文，S-GRADES 精确匹配 12 篇。二者是本测试集的已知来源，目前没有证据把它们认定为这三个候选的完整训练集。

所有命中逐篇保留内部 ID、外部行号或公开 ID、覆盖率和相似度。后文另列有直接证据的候选命中篇评分。 重叠明细（`bankserver/grader/data/oss/results/overlap.json`）

### 命中来源的篇目

以下预测保留为查重证据。上面的候选比较排除了各自对应的命中篇目。

| 候选 | 样本 ID | 重叠证据 | 参考分 | 候选分 | C |
| --- | --- | --- | ---: | ---: | ---: |
| Stepwise | ielts-ac-p23 | Writing9 train 近重复 | 5.5 | 4.5 | 5.0 |
| Stepwise | owen-419 | Writing9 train 精确命中，test 另有近重复 | 7.0 | 7.5 | 7.5 |
| TFCS Ridge | owen-419 | TFCS train 精确命中，chillies train 同样命中 | 7.0 | 5.5 | 7.5 |
| OpenIELTS † | ielts-ac-p23、owen-419 | 两篇仅与外部代理语料匹配。按谨慎口径排除 | — | — | — |
| Sebas、KevSun † | 上述两篇及 12 篇 Grade Your IELTS 缺图匹配 | 代理语料匹配。按谨慎口径排除，逐篇 ID 见明细 | — | — | — |

锁定集一次评分使用 A 旧直接评分、B 单次量表、C 现用锚点方案和 D 第 2 轮锁定候选的原始首评。Stepwise 总分来自四项半档均值，TFCS 使用公开训练 CSV 和固定 Ridge 超参数。OpenIELTS 保留 Task 2 提示、四项配置、结果结构和原作者 1,600 token 上限，改走本机 JSON 接口。Sebas 训练输入约定未知，评价只基于正文加原始回归值的解释。

## 锁定集结果

| 方法 | 成功 / 适用 | 115 篇 MAE / 命中 / QWK | 103 篇人工标签 MAE / 命中 / QWK |
| --- | --- | --- | --- |
| A | 113/115 | 0.881 / 42.5% / 0.358 | 0.848 / 44.1% / 0.375 |
| B | 115/115 | 0.761 / 52.2% / 0.344 | 0.709 / 55.3% / 0.367 |
| C | 115/115 | 0.630 / 63.5% / 0.444 | 0.587 / 68.0% / 0.468 |
| D | 115/115 | 0.591 / 77.4% / 0.470 | 0.587 / 77.7% / 0.419 |

候选的适用范围按原方案设定。剔除可见重叠后，表中 C 使用候选与 C 共同成功的同一批篇目。† 表示训练语料有不可审计部分，结果仅作探索。

| 候选 | 成功 / 适用 | 筛后成功 / 样本 | 候选 MAE / 命中 / QWK | 同篇 C MAE / 命中 / QWK | 人工标签 n | 人工标签候选 / C MAE |
| --- | --- | --- | --- | --- | --- | --- |
| Stepwise | 98/98 | 96/96 | 0.672 / 64.6% / 0.382 | 0.578 / 68.8% / 0.416 | 96 | 0.672 / 0.578 |
| TFCS Ridge | 98/98 | 97/97 | 0.716 / 59.8% / 0.105 | 0.577 / 69.1% / 0.420 | 97 | 0.716 / 0.577 |
| OpenIELTS † | 98/98 | 96/96 | 0.573 / 74.0% / 0.383 | 0.578 / 68.8% / 0.416 | 96 | 0.573 / 0.578 |
| Sebas † | 115/115 | 101/101 | 1.292 / 23.8% / -0.015 | 0.589 / 67.3% / 0.452 | 101 | 1.292 / 0.589 |
| KevSun † | 115/115 | 101/101 | 2.946 / 1.0% / 0.000 | 0.589 / 67.3% / 0.452 | 101 | 2.946 / 0.589 |

### 与 A/B/C/D 的配对差

差值为候选减对照。括号内是按题目组配对重抽 3,000 次的 95% 百分位区间。命中率差按百分点计，A 有两篇首评失败，按各自配对分母计算。

| 候选 | 对照 | 篇目 / 题组 | Δ MAE | Δ 命中（百分点） | Δ QWK |
| --- | --- | --- | --- | --- | --- |
| Stepwise | A | 95 / 29 | -0.153 [-0.261, -0.053] | +20.0 [+10.3, +31.1] | +0.015 [-0.122, +0.143] |
| Stepwise | B | 96 / 30 | -0.031 [-0.148, +0.056] | +9.4 [+0.0, +22.2] | +0.058 [-0.064, +0.212] |
| Stepwise | C | 96 / 30 | +0.094 [-0.036, +0.200] | -4.2 [-16.9, +11.1] | -0.034 [-0.158, +0.116] |
| Stepwise | D | 96 / 30 | +0.109 [-0.057, +0.219] | -14.6 [-24.6, +1.4] | -0.045 [-0.188, +0.147] |
| TFCS Ridge | A | 96 / 29 | -0.120 [-0.237, +0.024] | +16.7 [+5.3, +27.1] | -0.247 [-0.451, -0.084] |
| TFCS Ridge | B | 97 / 30 | +0.015 [-0.094, +0.136] | +4.1 [-8.0, +14.6] | -0.222 [-0.417, -0.044] |
| TFCS Ridge | C | 97 / 30 | +0.139 [+0.059, +0.244] | -9.3 [-19.4, -2.0] | -0.315 [-0.507, -0.152] |
| TFCS Ridge | D | 97 / 30 | +0.160 [+0.034, +0.282] | -19.6 [-28.9, -9.9] | -0.325 [-0.542, -0.106] |
| OpenIELTS † | A | 95 / 29 | -0.253 [-0.336, -0.133] | +29.5 [+15.0, +40.8] | +0.013 [-0.103, +0.101] |
| OpenIELTS † | B | 96 / 30 | -0.130 [-0.213, -0.023] | +18.8 [+5.6, +28.8] | +0.059 [-0.063, +0.179] |
| OpenIELTS † | C | 96 / 30 | -0.005 [-0.077, +0.098] | +5.2 [-8.1, +15.4] | -0.033 [-0.127, +0.065] |
| OpenIELTS † | D | 96 / 30 | +0.010 [-0.056, +0.080] | -5.2 [-12.7, +0.0] | -0.044 [-0.171, +0.113] |
| Sebas † | A | 100 / 31 | +0.455 [+0.307, +0.617] | -21.0 [-29.7, -8.3] | -0.378 [-0.493, -0.279] |
| Sebas † | B | 101 / 32 | +0.574 [+0.417, +0.722] | -30.7 [-41.0, -15.4] | -0.366 [-0.507, -0.202] |
| Sebas † | C | 101 / 32 | +0.703 [+0.534, +0.870] | -43.6 [-55.5, -28.1] | -0.467 [-0.610, -0.309] |
| Sebas † | D | 101 / 32 | +0.698 [+0.488, +0.878] | -53.5 [-66.2, -34.5] | -0.416 [-0.576, -0.224] |
| KevSun † | A | 100 / 31 | +2.080 [+1.824, +2.273] | -43.0 [-51.6, -33.0] | -0.359 [-0.470, -0.264] |
| KevSun † | B | 101 / 32 | +2.228 [+1.968, +2.432] | -53.5 [-62.6, -42.2] | -0.351 [-0.490, -0.194] |
| KevSun † | C | 101 / 32 | +2.356 [+2.146, +2.514] | -66.3 [-74.2, -57.0] | -0.452 [-0.590, -0.295] |
| KevSun † | D | 101 / 32 | +2.351 [+2.104, +2.520] | -76.2 [-84.1, -64.7] | -0.401 [-0.564, -0.209] |

### 两端偏差

只用有官方或教师标签的筛后篇目。估分减参考分，正值为高估。C 按各候选的共同成功篇目计算。

| 候选 | 4–5 篇目 / 组 | 低档 候选 / C | 低档 Δ 偏差 | 5.5–6.5 篇目 / 组 | 中档 候选 / C | 中档 Δ 偏差 | 7–9 篇目 / 组 | 高档 候选 / C | 高档 Δ 偏差 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Stepwise | 15 / 15 | +0.333 / +0.533 | -0.200 [-0.600, +0.167] | 67 / 14 | -0.239 / -0.187 | -0.052 [-0.439, +0.201] | 14 / 14 | -0.893 / -0.786 | -0.107 [-0.464, +0.250] |
| TFCS Ridge | 15 / 15 | +1.000 / +0.533 | +0.467 [+0.100, +0.800] | 68 / 15 | -0.162 / -0.191 | +0.029 [-0.193, +0.382] | 14 / 14 | -1.107 / -0.786 | -0.321 [-0.714, +0.036] |
| OpenIELTS † | 15 / 15 | +0.500 / +0.533 | -0.033 [-0.233, +0.167] | 67 / 14 | -0.358 / -0.187 | -0.172 [-0.327, -0.034] | 14 / 14 | -1.107 / -0.786 | -0.321 [-0.500, -0.143] |
| Sebas † | 16 / 16 | -0.156 / +0.500 | -0.656 [-0.969, -0.375] | 68 / 15 | -1.213 / -0.191 | -1.022 [-1.104, -0.878] | 17 / 16 | -2.618 / -0.853 | -1.765 [-2.063, -1.441] |
| KevSun † | 16 / 16 | +4.094 / +0.500 | +3.594 [+3.250, +3.906] | 68 / 15 | +2.985 / -0.191 | +3.176 [+3.079, +3.310] | 17 / 16 | +1.706 / -0.853 | +2.559 [+2.250, +2.861] |

各候选在人工标签篇目上的两端偏差（`reports/writing-scorer-oss-eval.png`）

### 四项与题型

下表为同一筛后队列中有分项真值的 Task 2 误差。各格顺序为候选 / A / B / C / D 的 MAE。A 少一篇成功，细分分母和候选减 C 的区间均保存在统计文件。

| 候选 | 候选四项 n | TR | CC | LR | GRA |
| --- | --- | --- | --- | --- | --- |
| Stepwise | 93 | 0.753 / 0.783 / 0.747 / 0.688 / 0.699 | 0.720 / 0.788 / 0.763 / 0.742 / 0.677 | 1.301 / 0.908 / 0.742 / 0.683 / 0.651 | 1.258 / 1.185 / 0.801 / 0.629 / 0.581 |
| OpenIELTS † | 93 | 0.667 / 0.783 / 0.747 / 0.688 / 0.699 | 0.704 / 0.788 / 0.763 / 0.742 / 0.677 | 0.704 / 0.908 / 0.742 / 0.683 / 0.651 | 0.855 / 1.185 / 0.801 / 0.629 / 0.581 |
| KevSun † | 93 | 2.957 / 0.783 / 0.747 / 0.688 / 0.699 | 2.710 / 0.788 / 0.763 / 0.742 / 0.677 | 2.000 / 0.908 / 0.742 / 0.683 / 0.651 | 1.973 / 1.185 / 0.801 / 0.629 / 0.581 |

只有 Sebas 与 KevSun 输入了 Task 1。剔除代理语料中的 12 篇缺图作文后，余下为 5 篇官方图表或书信，均没有四项数字真值。样本很少，且两套编码器都缺可核实的 Task 1 训练说明。

| 题型 | 候选 | 与 C 共同篇目 / 题组 | 候选 MAE / 命中 / QWK | 同篇 C MAE / 命中 / QWK |
| --- | --- | --- | --- | --- |
| Task 1 | Sebas † | 5 / 2 | 2.100 / 20.0% / 0.000 | 0.800 / 40.0% / 0.704 |
| Task 1 | KevSun † | 5 / 2 | 2.400 / 20.0% / 0.000 | 0.800 / 40.0% / 0.704 |
| Task 2 | Stepwise | 96 / 30 | 0.672 / 64.6% / 0.382 | 0.578 / 68.8% / 0.416 |
| Task 2 | TFCS Ridge | 97 / 30 | 0.716 / 59.8% / 0.105 | 0.577 / 69.1% / 0.420 |
| Task 2 | OpenIELTS † | 96 / 30 | 0.573 / 74.0% / 0.383 | 0.578 / 68.8% / 0.416 |
| Task 2 | Sebas † | 96 / 30 | 1.250 / 24.0% / -0.010 | 0.578 / 68.8% / 0.416 |
| Task 2 | KevSun † | 96 / 30 | 2.974 / 0.0% / 0.000 | 0.578 / 68.8% / 0.416 |

如果再假定未知模型可能见过整个 Owen 和 S-GRADES，将两套来源全部剔除只剩少数官方公开样文。这个敏感性结果仅用于观察来源依赖。

| 候选 | 与 C 共同篇目 / 组 | 候选 / C MAE | 候选 / C 命中 |
| --- | --- | --- | --- |
| OpenIELTS | 3 / 2 | 1.667 / 1.500 | 33.3% / 33.3% |
| Sebas | 8 / 4 | 2.188 / 1.062 | 25.0% / 37.5% |
| KevSun | 8 / 4 | 2.312 / 1.062 | 12.5% / 37.5% |

### 运行成本

候选逐篇耗时按成功记录计算，含第一篇，不含权重下载和 Ridge 训练。CPU 模型顺序逐篇推理，最多四个 PyTorch 线程。OpenIELTS 走本机模型代理，耗时含网络及上游排队。

| 方案 | 中位耗时（秒） | P95（秒） | 失败数 |
| --- | --- | --- | --- |
| Stepwise | 2.936 | 4.888 | 0 |
| TFCS Ridge | 0.001 | 0.002 | 0 |
| OpenIELTS | 9.163 | 12.281 | 0 |
| Sebas | 0.603 | 1.147 | 0 |
| KevSun | 1.548 | 3.202 | 0 |

## 融合决策

- **Stepwise 低档的点估计改善 0.200 分，区间跨零。** 高档从 −0.786 变为 −0.893。分项上 LR 与 GRA 的配对 MAE 分别上升 0.618 和 0.629 分，95% 区间分别为 [+0.466, +0.799] 和 [+0.490, +0.807]。
- **TFCS Ridge 速度快，两端误差扩大。** 低档高估从 +0.533 变为 +1.000，高档低估从 −0.786 变为 −1.107。公开 CSV 能直接复查重叠，这个结果只对应第一阶段。
- **OpenIELTS 的命中率点估计多 5.2 个百分点，95% 区间为 [−8.1, +15.4]。** 高档偏差差为 −0.321，95% 区间 [−0.500, −0.143]。语法项配对 MAE 上升 0.226，区间 [+0.113, +0.386]。
- **两个训练不明的编码器输出档位过窄。** Sebas 的 115 个估分集中在 4.5（53 篇）和 5.0（62 篇），低档绝对偏差减小，高档低估扩大至 −2.618。KevSun 的原始总分 logit 有变化，作者后处理把 115 篇总分全部量化成 9.0。用固定镜像和作者公开示例原文复跑也得到 9.0，模型卡展示为 8.5。这限制了该发布工件的可复现性。

评分前已写入融合触发条件。要求两端的绝对平均偏差分别减少至少 0.20 分，且题目组配对区间均支持向零收敛，再核对服务端商用资格。没有候选通过两端条件，未触发融合训练或交叉验证。预定做法是在题目分组交叉验证的训练折中拟合带正则的线性残差，保留 C 及候选分值特征，并对每个评估折隔离同题锚点及校准样本。正式切换还需满足 v2 的 MAE、命中率、重复波动、覆盖率与题型门槛。线上使用 C。 本轮预定协议（`bankserver/grader/oss/PROTOCOL.md`） · v2 门槛（`bankserver/grader/EVAL_SPEC_v2.md`）

### 剩余问题

可靠低档由 Band 4.5–5 组成，高档每个候选只有 14–17 篇，Task 2 没有 Band 9。官方样文涉及 OCR 转写。多数可靠标签出自同一教师数据集，高分段与跨来源泛化的外推有限。Stepwise 微调版权和 Writing9 数据许可待确认，Sebas 和 KevSun 的训练名单未公开。TFCS 的 DistilBERT、检索与 LLM 后两阶段及其完整系统效果仍未验证。此次用 CPU 和本机 DeepSeek 代理完成评测。

## 复现与校验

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

- v2 校验通过 30 个冻结工件及锁定结果。结果 SHA-256 为 1fbc6f9a7b6593d30c5eed657f085b12568c202cd7c1d969b987aa02e47e796f。新增输入清单校验通过，Stepwise 权重 SHA-256 与作者清单相同。 CPU 输入清单（`bankserver/grader/data/oss/results/cpu-inputs.sha256`） · OpenIELTS 输入清单（`bankserver/grader/data/oss/results/openielts-inputs.sha256`） · 查重工件清单（`bankserver/grader/data/oss/results/audit-inputs.sha256`）
- 五种方案通过公开示例烟测。正式评分新产出 524 份、失败 0；锁定集不支持的 Task 1 不计入对应模型分母。现有评分单测 11/11 通过。汇总复算的 A/B/C/D MAE、命中率和偏差与 v2 持久结果一致，QWK 与 scikit-learn 在固定示例上独立对照一致。 CPU 日志（`bankserver/grader/data/oss/results/cpu.log`） · OpenIELTS 日志（`bankserver/grader/data/oss/results/openielts.log`） · 单测日志（`bankserver/grader/data/oss/results/unit.log`）
- Python 3.12、CPU PyTorch 2.15、Transformers 5.26、scikit-learn 1.9.1、Node.js 24.22。训练源文本、权重、逐篇估分和耗时均放在权限 700 的本地研究目录。报告所附图由汇总脚本生成。 查重日志（`bankserver/grader/data/oss/results/overlap.log`） · 完整配对统计（`bankserver/grader/data/oss/results/metrics.json`） · 评测图（`reports/writing-scorer-oss-eval.png`）
