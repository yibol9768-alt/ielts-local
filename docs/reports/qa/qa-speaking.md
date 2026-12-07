# 雅思训练口语巡检

2026-12-07，新加坡时间 15:27–15:48。共确认 **14 项问题**，其中 P0 2 项、P1 4 项、P2 7 项、P3 1 项。资料包弹窗无法关闭，来回切题会清空已经输入的答案。

## 测试环境与覆盖

- Linux 无头 Electron。用巡检开始时的前端源码构建到独占临时目录，搭配本地应用主进程和 Linux 原生模块。Electron 使用独占 `.qa/speaking/cfg`、CDP 39204 和内存上限 3 GiB 的 systemd scope。
- 在宿主网络连接真实本机题库 `http://127.0.0.1:18780`。通过下载中心安装 `speaking-part1 v3` 与 `speaking-part2-3 v2`。真实应用后端使用备用端口 39214，因为默认 28080 被并行巡检占用。前端 CSP 拦截备用端口，记录 QA-SP-06 后，仅在本次测试窗口临时放行。截图和结论均来自本次运行。
- 检查了 1440×900 和 1280×720 的浅色与深色话题、题卡、练习及资料包页面。模考跑通 10 题，顺序为 Part 1 六题、Part 2 一题、Part 3 三题。
- 无麦克风环境验证了错误提示、文字作答、评分入口及访问码引导。脚本从规定路径读访问码，仅向本机 `/v1/catalog` 验证其有效。带码的 `/v1/ai/status` 也会探测 DeepSeek，巡检发生于允许调用的 19:30–08:00 窗口之外，未提交真实评分。评分结果、评分记录写入、真实录音及转写仍未验证。外部 ChatGPT 语音行为仅做提示词静态审阅，未把资料发送给外部服务。

## 问题清单

| 编号 | 严重度 | 页面 | 复现步骤 | 实际与期望 | 截图 | 怀疑原因与涉及文件 |
| --- | --- | --- | --- | --- | --- | --- |
| QA-SP-01 | P0 | AI 陪练资料包 | 分别从家乡话题、Part 2 题卡、模考与记录打开资料包，按 Esc，再点弹窗外的遮罩 | 三个入口均无关闭按钮，Esc 和点击遮罩后弹窗仍挡住页面，只能借助刷新或路由导航离开。期望能关闭并返回原页面 | `.qa/speaking/shots/cannot-close-part1.png`、cannot-close-part2-3.png（`.qa/speaking/shots/cannot-close-part2-3.png`）、cannot-close-mock.png（`.qa/speaking/shots/cannot-close-mock.png`） | `frontend/src/components/ui/Modal.vue:4` 的可选布尔 prop 缺省为 false，三个关闭路径都要求其值不为 false。`frontend/src/components/speaking/SpeakPackDialog.vue` 调用时未传 `closable` |
| QA-SP-02 | P0 | 口语练习 · 文字作答 | 家乡第 3 题选文字作答并输入两句英文。点击「上一题」，在第 2 题打开文字作答后点「下一题」，返回第 3 题并再打开文字作答 | 第 3 题文本变为空，切题时没有提示，返回后也无法恢复。期望在同一轮练习中保留各题草稿 | `.qa/speaking/shots/13-before-switching-question.png`、13-draft-missing-after-navigation.png（`.qa/speaking/shots/13-draft-missing-after-navigation.png`） | `frontend/src/components/speaking/SpeakRun.vue:33` 进入任一题就清空 `s.transcript`，上一题和下一题都执行此逻辑 |
| QA-SP-03 | P1 | 话题详情 · 继续练习 | 家乡第 1 题输入回答并点下一题，结束练习返回详情，点击「继续练习」 | 详情显示第 1 题已练，按钮却仍打开第 1／4 题。期望从首道未练题或上次停留的题继续 | `.qa/speaking/shots/10-p1-practiced.png`、11-resume-starts-at-question-1.png（`.qa/speaking/shots/11-resume-starts-at-question-1.png`） | `frontend/src/views/SpeakingTopic.vue:44` 按进度切换文案，但始终调用 `go(0)` |
| QA-SP-04 | P1 | 口语练习 · 练过标记 | 在未练过的家乡第 2 题点「文字作答」，输入框保持空白，直接点「下一题」，结束练习查看详情 | 该题被打勾，计入练习进度。期望未录音、未输入答案、仅跳过的题保持未练 | `.qa/speaking/shots/12-empty-answer-marked-practiced.png` | `frontend/src/components/speaking/SpeakRun.vue:129` 用 `s.tab === "sample"` 作为练过条件，而示范页签是进入文字作答后的默认页签 |
| QA-SP-05 | P1 | Part 2 练习 · 准备倒计时 | 从「处事冷静的同事」开始练题卡，不跳过考官播报，观察播报前后计时 | 考官还在播报时计时已降至 0:56。21.10 秒题卡音频播完后只剩 0:38。期望播报结束后给满 1 分钟准备 | `.qa/speaking/shots/18-part2-timer-during-examiner.png`、19-part2-timer-after-examiner.png（`.qa/speaking/shots/19-part2-timer-after-examiner.png`） | `frontend/src/components/speaking/SpeakRun.vue:33` 启动播报后立即调用 `countdown` |
| QA-SP-06 | P1 | 下载中心 · 使用备用本地后端端口 | 用 `XXGG_LOCAL_PORT=39214` 启动应用并下载两包，保持生产 CSP，刷新下载中心 | 本地后端返回两包已安装，前端请求被 CSP 拦截，页面仍显示两个「下载」。期望前端读取实际本地后端并显示已安装 | `.qa/speaking/shots/24-alternate-port-installed-state.png`、01-two-packs.png（`.qa/speaking/shots/01-two-packs.png`） | `frontend/index.html:6` 的 `connect-src` 与 `media-src` 固定 28080，`localapp/app/dist-electron/preload/index.cjs:14` 支持覆写端口。对照图为同一窗口临时放行后 |
| QA-SP-07 | P2 | Part 2 练习 · 文字入口 | 在无麦克风的环境进入 Part 2 准备页，查看准备好了以后的可选操作 | 两个可见选项是「直接看示范」和启动麦克风。想直接文字作答只能先看示范，或等启动麦克风失败。期望准备页提供独立的文字作答入口 | `.qa/speaking/shots/15-light-1280-mock-part2-prep.png`、20-part2-auto-record-fallback.png（`.qa/speaking/shots/20-part2-auto-record-fallback.png`） | `frontend/src/components/speaking/SpeakRun.vue:207` 的准备页未提供录音区已有的「文字作答」动作 |
| QA-SP-08 | P2 | 口语练习 · 无输入设备提示 | 在系统没有音频输入设备时点击麦克风 | 中文提示夹带 `Requested device not found`，用户可以继续打字，但不易分辨是未连接设备还是权限问题。期望明确提示未检测到麦克风，并保留文字作答入口 | `.qa/speaking/shots/08-no-microphone.png` | `frontend/src/components/speaking/SpeakRun.vue:90` 直接拼入浏览器错误消息 |
| QA-SP-09 | P2 | 口语练习 · AI 评分文案 | 输入文字回答，切到「AI 评分」，查看分项说明 | 页面承诺四项给分且声称发音分基于转写。评分实现始终把发音设为 `null`，总分由可评项计算。期望文案说明仅凭转写无法评估发音 | `.qa/speaking/shots/09-text-answer-grade-gate.png` | `frontend/src/components/speaking/SpeakRun.vue:285` 和 `frontend/src/views/SpeakingView.vue:110` 的文案与 `localapp/app/dist-electron/main/ai/prompts.js:251` 的返回契约不一致 |
| QA-SP-10 | P2 | Linux 口语练习 · 窗口标题 | 在原生 Linux 模式打开任一话题练习，观察左上角 `Speaking` | 应用报告 `platform=linux`、`fakeMac=false`，但三枚仿 Mac 圆点仍显示并遮住标题。浅深两色和两个尺寸均复现。期望 Linux 模式隐藏仿 Mac 圆点，标题完整可读 | `.qa/speaking/shots/light-1280-practice.png`、dark-1440-practice.png（`.qa/speaking/shots/dark-1440-practice.png`） | `frontend/src/styles/base.css:131` 的全局 `.fake-lights { display: flex }` 与 `frontend/src/App.vue:29` 的默认隐藏规则冲突 |
| QA-SP-11 | P2 | Part 3 示范 · 让你想起往事的一首歌 | 打开该题卡，展开 Part 3 第 2 题「Do you think sharing a song with someone can create a shared memory…」的示范 | 示范句和「好用表达」都写成 `that rack becomes ours`，整套模拟导出也原样带出。上下文说的是歌曲，期望写成 `that track becomes ours` | `.qa/speaking/shots/22-song-sample-typo.png`、23-song-vocabulary-typo.png（`.qa/speaking/shots/23-song-vocabulary-typo.png`） | `speaking-part2-3 v2` 的 `content/speaking/topics.json`，题号 `p2-song-memory-q2`，`sample.text` 和 `sample.vocab` 同时含错字 |
| QA-SP-12 | P2 | Linux 话题列表 · 搜索快捷键 | 在 Linux 口语题库查看搜索框提示，然后按 Ctrl+K | 搜索框显示 `⌘K`，实测 Ctrl+K 能聚焦。期望按平台提示 Ctrl+K | `.qa/speaking/shots/21-linux-search-shortcut.png` | `frontend/src/views/SpeakingView.vue:57` 写死 `⌘K`，键盘处理同时识别 Meta 和 Ctrl |
| QA-SP-13 | P2 | AI 陪练资料包 · 小窗口提示 | 在 1280×720 打开资料包预览，连续点击复制和下载 | 两条提示叠在弹窗底部，短暂盖住部分「下载资料（.md）」和复制按钮。复制与文件生成成功。期望成功提示避开底部操作区 | `.qa/speaking/shots/export-mock.png`、export-part1.png（`.qa/speaking/shots/export-part1.png`） | `frontend/src/components/ui/OverlayHost.vue:30` 的浮层固定在窗口底部并高于弹窗 |
| QA-SP-14 | P3 | 导出资料 · 考官提示词 | 导出一份中文反馈的资料包，对照弹窗「考试过程始终用英文」和导出规则 | 文件明确了反馈语言和答题节奏，考官用英语和何时开始由模型根据上下文推断。建议写明开启语音后用英文开始第一题，按所选语言反馈。外部模型行为未实测 | `.qa/speaking/shots/export-mock.png` | `frontend/src/lib/speakpack.ts:57` 的考官规则与 `frontend/src/components/speaking/SpeakPackDialog.vue` 的界面说明 |

## 确认正常

- 两份公开口语包从真实本机题库下载、校验、安装并启用。显示 60 个 Part 1 话题、80 张 Part 2 & 3 题卡，共 640 题。只读检查题包的 640 道题均有示范文本、考官音频引用和示范音频引用，安装记录显示 0 个媒体缺失。 安装截图（`.qa/speaking/shots/01-two-packs.png`）
- 英文 `hometown` 与中文「家乡」均搜到家乡话题。地点标签显示 7 个且实际筛出 7 个，无匹配可清空筛选。详情可切换中文、打开示范、从指定题开练。输入文字并点下一题后，返回详情有练过标记，列表的「练过」和「没练完」筛选可切换。 Part 1 列表（`.qa/speaking/shots/02-light-1440-topic-list.png`）、双语详情（`.qa/speaking/shots/03-light-1440-p1-detail.png`）
- 抽查三部分的考官与示范 MP3，共 6 条。播放后媒体进入就绪状态、`currentTime` 前进，音频请求及 Range 抽查均返回 HTTP 206 和 `audio/mpeg`。无头环境通过播放器和 HTTP 验证。 Part 1 示范播放（`.qa/speaking/shots/06-p1-model-playing.png`）、Part 3 示范播放（`.qa/speaking/shots/07-p3-model-playing.png`）

| 播放样本 | 考官音频 | 示范音频 |
| --- | ---: | ---: |
| Part 1 家乡第 1 题 | 3.55 秒 | 17.18 秒 |
| Part 2 处事冷静的同事题卡 | 21.10 秒 | 98.83 秒 |
| Part 3 同一题卡的第 1 道讨论题 | 5.00 秒 | 37.37 秒 |

- 无麦克风点击录音后能进入文字回答，英文可输入并编辑。评分页可打开并显示访问码入口。整套随机模考可以通过文字作答走完 Part 1、Part 2 和 Part 3，Part 2 可记准备要点，计时归零后在无麦克风环境自动转到文字回答，最后显示「这一轮练完了」并能返回模考页。 准备页（`.qa/speaking/shots/15-light-1280-mock-part2-prep.png`）、完成页（`.qa/speaking/shots/17-light-1280-mock-finished.png`）
- 三份资料包均实际复制并读回剪贴板，实测下载为 UTF-8 Markdown。剪贴板、预览与下载文件分隔线后的提示词逐字一致。逐份阅读全文并对照题库，当前样本的题目、题卡要点、示范齐全。换一套确实换了话题和题卡，教练模式、反馈语言与目标分反映到导出内容。提示词明确考官角色、逐题等待、Part 顺序、结束语、反馈项和示范仅用于点评。 Part 1 导出（`.qa/speaking/shots/export-part1.png`）、Part 2 & 3 导出（`.qa/speaking/shots/export-part2-3.png`）、整套导出（`.qa/speaking/shots/export-mock.png`）

| 全文抽样 | 实际开题内容 | 示范 | 导出选项 | 提示词长度 |
| --- | --- | ---: | --- | ---: |
| 家乡 | 4 道 Part 1 题 | 4 | 考试模拟，中文反馈，目标 7.0 | 579 词 |
| 处事冷静的同事 | 1 张题卡、4 个要点、4 道 Part 3 题 | 5 | 教练模式，英文反馈，目标 7.5 | 1,271 词 |
| 年长亲属、收藏、让你想起往事的一首歌 | 8 道 Part 1 题、1 张题卡及 4 个要点、4 道 Part 3 题 | 13 | 考试模拟，中文反馈，目标 7.0 | 2,048 词 |

## 建议修复清单

1. **P0** 恢复资料包弹窗默认可关闭的行为，验证三个入口均支持关闭按钮、Esc 和点击遮罩。为同一轮内各题保留文字草稿，补测上一题、下一题和退出前的未提交答案。对应 QA-SP-01、02。
2. **P1** 根据题目进度恢复练习，区分看示范、跳过和实际作答。把 Part 2 准备计时移到考官播报结束后。使前端允许的本机地址与实际后端端口一致，并验证默认和备用端口。对应 QA-SP-03 至 06。
3. **P2** 在 Part 2 准备页提供明确的文字作答入口，本地化无设备提示并修正发音评分说明。修正题库中 `rack` 的示范与表达，核对对应朗读音频。修复 Linux 标题、快捷键提示及小窗成功提示遮挡。对应 QA-SP-07 至 13。
4. **P3** 在导出的考官指令里明确语音开启后的第一句、面试语言和反馈语言。对应 QA-SP-14。
