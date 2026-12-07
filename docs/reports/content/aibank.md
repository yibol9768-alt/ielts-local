# 雅思训练原创模考 01

## v2 修订

阅读 Part 3 将两处自我声明改为自然的研究叙述。Q29 重写题干及四个选项，定位到 Renner 综述所在的第 13 句，答案 A 对应较低的学业坚持性。逐篇核对人名、机构名和地名，更新跨篇重复或近似专名，并同步修改关联题面、引文、角色标签、译文和解析。80 题审阅稿开头逐条记录旧文与新版。 [修订对照](aibank-REVIEW.md#v2-修订记录)

受影响的阅读 3 篇和听力 Part 3–4 共 60 题通过自动校验。每段用 DeepSeek 进行两次互相独立的文字材料盲做，两位解题者与答案键完全一致。阅读 Q29 两次均为 A，听力 Q28 两次均为 D。 v2 盲做日志（`aibank/logs/v2-qa.log`） · 专名及用词扫描（`aibank/logs/v2-content-audit.log`）

## 产物

- starter.ieltspack（`aibank/out/starter.ieltspack`） 包含听力 4 段 40 题、阅读 3 篇 40 题、写作 Task 1 和 Task 2、口语 Part 1–3。附 405 条逐句译文、两张原创图和 4 段听力 MP3。
- [REVIEW.md](aibank-REVIEW.md) 按 80 道客观题逐题列出题干、选项、定位原句、答案及可接受写法、中文解析和常见干扰。末尾收录两篇写作范文、写作数据、口语题和盲做摘要。
- 题包 README（`aibank/out/README.md`） 记录内容来源、合成声音和许可。包内同时保存说明、写作原始数据和口语结构化题目。

## 流水线与质量关

1. **原创生成。** `prompts.py` 和 `gen.py` 从原创主题生成阅读、听力、写作、口语和逐句译文。模型为 `deepseek-v4.1-flash`，通过本机 18003 端口调用。密钥由客户端仅在进程内从 OpenCode 配置解析。v1 和 v2 的复核并发分别限制为 8 路和 6 路。题包转换参考本地字段结构。
2. **题面与证据。** `gen.py` 检查题号、选项、逐字引文、填空定位和字数。早期发现的 L1 字数问题、L4 引文和题号类型问题已修正。L2 地图逐点比对坐标和新版脚本，修订 Q17、Q20 对干扰点 E 的解释。L3 Q24–25 按证据出现顺序对齐答案和解析，修正 R3 摘要题的干扰选项字母。R1 Q12–13 用原题干呈现溶液采矿流程。L1 数字答案补充 `18/18th`、`12`、`1` 和 `20` 等写法。
3. **专名检查。** 发现草稿中的社区中心名与现实场地重合，替换成虚构的 Eldermere Fold，同时将公园定名为 Larkmere Reach。L4 使用无机构名的试验叙述，R3 移除重名大学的归属。同步更新受影响的英文、译文、解析、地图和音频。 [场地官方页面](https://hartwellparishcouncil.gov.uk/hartwell-community-centre/)
4. **图表与口语。** `figures.py` 按地图坐标画 A–H 和北向箭头，按 Task 1 数据画四种通勤方式的折线和图例。核对每年的比例合计 100%，修订范文对最后一年步行和骑行并列的描述。写作题及图表通过写作专辑字段入包。口语为 3 个 Part 1 话题、1 张含跟进问题的 Part 2 提示卡、2 组 Part 3 讨论。
5. **Schema 与打包。** `build.py` 组装卷面、答案、目录与译文，`pack.mjs` 复用本地题包转换器和 ZIP 写入器，写入内容来源及合成署名。`validate.py` 检查 80 题与答案逐一对应、定位句范围、输入位、译文覆盖、媒体引用和逐词时间轴。应用题包 CLI 交叉构建的 36 个共有文件与正式包的大小和 SHA-256 全部一致。正式包的 38 个清单文件全部通过 SHA-256、CRC 和大小校验，缺失媒体 0 项。 结构校验（`aibank/logs/schema-validation.json`） · 题包校验（`aibank/logs/verify.json`）

### v1 盲做复核

每个段落由两个独立请求作答，输入为原文或听力文字稿、题面，以及地图坐标。初轮 **80 题中 2 题** 至少有一位解题者与答案不一致，均在听力 Part 4。

| 题号 | 分歧 | 修正 |
| --- | --- | --- |
| L4 Q32 | `moisture` 和 `water` 均能解释旧笔记 | 用薄层储存量的句式收窄空位，定位到 `store a surprising amount of moisture`。前两次返工后复核仍有分歧，同步更新显示给考生的 notes 行后，整段重跑通过。 |
| L4 Q39 | 旧题可选 `maintenance` 或 `care` | 改成栽种后第一年需要偶尔照料，答案 `care`，引用 `Moss needs occasional care…`。 |

L2 地图稿重写后重新盲做并重新生成整段译文，6 道地图题与答案一致。后续修订旁白句式和专名后再核对译文，并对 L1、L2、L4、R3 各发两次独立盲做请求，四段均为 0 道新分歧。最终七段复核记录均为 0 道未解决分歧。 历史裁决（`aibank/logs/gen.log`） · 地图复核（`aibank/logs/l2-review.log`） · 最终专名改动后复核（`aibank/logs/final-name-blind.log`） · 逐题结果（`aibank/work/qa.json`）

## 听力音频

使用本地权重 **Kokoro-82M v1.0**（Apache-2.0），修订号 `f3ff3571791e39611d31c381e3a41a3af07b4987`。PyTorch 明确指定 CPU，合成进程在 `unshare -rn` 断网命名空间中运行，使用 `nice -n 10` 和 `systemd-run --user --scope -p MemoryMax=6G`。v2 重新生成听力 Part 3、4 的 MP3 和逐词时间轴。输出 MP3 为单声道、24 kHz、96 kb/s。包内署名保留模型卡列出的 CC BY 训练资料 Koniwa tnc 和 SIWIS。 Part 3 合成（`aibank/logs/tts-v2-p3.log`） · Part 4 合成（`aibank/logs/tts-v2-p4.log`） · [Kokoro 模型卡与许可](https://huggingface.co/hexgrad/Kokoro-82M/blob/f3ff3571791e39611d31c381e3a41a3af07b4987/README.md)

时间轴与卷面共用同一套切句编号。用 Kokoro 的 token 时间定位展示词，电话数字逐位读，保留句间、换人和看题停顿。四段合计 21 分 39 秒，覆盖 2,947 个展示词，逐词对齐回退均为 0，时间轴单调，文本与最终脚本一致。逐段用 FFprobe 读取全部 MP3 帧，核对格式和时长。

| Part | 旁白 | 角色声音 | 英文句数 | 时长 |
| --- | --- | --- | ---: | ---: |
| 1 | `bf_isabella` | Elinor `bf_emma`、Daniel `bm_george` | 107 | 6:15 |
| 2 | `bf_isabella` | Maya `bf_emma` | 36 | 3:36 |
| 3 | `bf_isabella` | Priya `bf_emma`、Evan `am_michael` | 82 | 6:10 |
| 4 | `bf_isabella` | Professor Leila Mensavi `bf_emma` | 65 | 5:38 |

## Linux 断网导入与作答

在独立用户目录启动现有 Linux 打包版副本，网络命名空间只有 `lo`，随包练习数据为空。通过 Linux 本地导入接口安装 `starter.ieltspack` v2，使用应用的组卷、卷面和交卷界面。阅读与听力分别提交全部 40 题，每科故意填错 1 题，均判为 **39/40**。阅读 Q29 的 A 和听力 Q28 的 D 均得 1 分。阅读覆盖字母判断、美式拼写别名、标题拖放、段落定位和选词填空。听力覆盖地图、数字别名、配对，以及 Q24–25 以与答案键相反顺序选择仍得 2 分。

四段媒体都返回 HTTP 206。卷面播放启动，解析页逐段验证播放时间推进、当前词高亮和定位。阅读核对新版 Q29 题干，听力确认 Q28 能显示 Amara Tavren 的中文译文。写作 Task 1 从目录进入卷面，折线图完整加载。渲染器请求记录限定于回环 HTTP 与本地资源协议。测试结束后关闭本次启动的 Electron 进程。 作答与媒体实测（`aibank/logs/offline-result.json`） · 网络记录（`aibank/logs/offline-network.jsonl`）

- 阅读标题拖放（`aibank/screens/01-reading-heading.png`）
- 阅读判分、原句与译文（`aibank/screens/02-reading-review.png`）
- 听力地图（`aibank/screens/03-listening-map.png`）
- 听力 Q15 解析、译文与词级播放高亮（`aibank/screens/04-listening-review.png`）
- 写作 Task 1 图表（`aibank/screens/05-writing-task1-chart.png`）

## 发布验收

通过 `bankserver/publish --from-pack` 以 `public` 替换 `starter-mock-1`。从 `http://127.0.0.1:18780/v1/catalog` 无访问码读取，目录中该 ID 只有「入门模考 · 第 1 套」v2 一条。发布工具保留 v1 作为回滚版，旧下载路径仍可访问。 发布记录（`aibank/logs/publish-v2.json`）

从目录返回的路径下载 15,907,895 字节，逐字节与本地题包一致，下载包的 38 个清单文件通过 `verify`。目录、下载文件和本地文件的 SHA-256 均为 `490cc83cd3cb9c775464e8e92c638e1473527e701c48326fd0ea91ca6942dcb1`。 目录及下载校验（`aibank/logs/publish-v2-download.json`） · 下载包 verify（`aibank/logs/publish-v2-download-verify.json`）

## 已知问题

- 盲做基于文字材料，听力的听辨难度、合成自然度和整体难度分布仍待人工抽听与审题。Q32、Q39 的笔记措辞刻意贴近定位句，以减少同义填空分歧。
- 口语 Part 1–3 已随包提供，当前本地版的口语入口尚待实现。Task 1 写作计时弹窗沿用现有应用文案，其中科目标签显示为“阅读”。
- Linux 使用本地导入接口。阅读和听力验证了完整 UI 作答与判分，写作验证到卷面和图表加载。

## 复现正式包

在 `aibank/` 下运行，所需模型和声音文件位于项目的 `models/Kokoro-82M/`。

```bash
CUDA_VISIBLE_DEVICES='' HF_HUB_OFFLINE=1 TTS_THREADS=3 \
  systemd-run --user --scope -p MemoryMax=6G unshare -rn nice -n 10 .venv/bin/python tts.py 1 2 3 4
systemd-run --user --scope -p MemoryMax=6G .venv/bin/python figures.py
systemd-run --user --scope -p MemoryMax=6G python3 build.py
node pack.mjs
node ../localapp/pack/cli.mjs verify out/starter.ieltspack
python3 validate.py
```

断网复测时以 `bash run-offline.sh` 启动应用，在另一个终端运行以下命令。

```bash
AIBANK_ELECTRON_PID=$(cat "$(cat run/latest)/electron.pid")
nsenter -t "$AIBANK_ELECTRON_PID" -U -n --preserve-credentials node offline-test.mjs
kill -TERM "$AIBANK_ELECTRON_PID"
```
