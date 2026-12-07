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

所有命中逐篇保留内部 ID、外部行号或公开 ID、覆盖率和相似度。后文另列有直接证据的候选命中篇评分。 重叠明细（`../bankserver/grader/data/oss/results/overlap.json`）
