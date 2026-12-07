# 学习计划后端修复与真实 AI 验收

## 已完成

- 快慢以截至昨天的计划分钟为基准，今天完成和提前完成的练习都计入实际。昨天进度正常时，今天尚未学习仍显示正常。`deltaDays` 保持超前为正、落后为负。
- 昨日或今日任务状态、计划版本、快慢档位或天数变化时，旧督学点评失效。`today()` 返回 `message:null` 和 `stale:true`。生成中发生变化时，返回基于最新记录的规则点评，旧模型结果不会覆盖新缓存。数据和快慢由程序写入点评，AI 根据真实待办给建议。
- `startDiagnostic({readOnly:true})` 读取最新完成状态。无会话时返回 `null`，已完成的诊断保留原 ID，组合传入 `restart:true` 时也不启动新诊断。
- 典型错题用篇目英文标题，缺失时用中文，两者都缺失时显示科目和 Part。保留 `unitId`、`resultId` 与题号用于跳转。
- macOS 从 Electron 主进程请求系统麦克风授权。现有 `getUserMedia` 会等待授权。新增 `window.trainer.speaking.requestMicrophoneAccess()` 供页面在录音前主动调用，已拒绝返回 `status:"denied"` 和 `openSettings:true`。打包脚本已声明 `NSMicrophoneUsageDescription`。
- 实际联调发现调整对话框会原样提交「摘要（原因）」。后端识别这一格式，并按原原因生成预览，确认时复用策略，将对应的聊天建议持久化为「已应用」。接口约定（`localapp/app/dist-electron/main/coach/API.md`）

## 前台验证命令

```bash
cd .
for coach_file in localapp/app/dist-electron/main/coach/*.js \
  localapp/app/dist-electron/main/coach/test/*.mjs \
  localapp/app/dist-electron/main/{trainerBridge,microphone}.js \
  localapp/app/dist-electron/preload/index.cjs; do
  node --check "$coach_file" || exit 1
done

coach_sqlite="$PWD/linux-run/native/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node"
systemd-run --user --scope -p MemoryMax=6G env COACH_SQLITE_BINDING="$coach_sqlite" \
  ./linux-run/node_modules/electron/dist/electron --no-sandbox \
  --ozone-platform=headless --disable-gpu \
  localapp/app/dist-electron/main/coach/test/integration.mjs

systemd-run --user --scope -p MemoryMax=6G \
  node localapp/app/dist-electron/main/coach/test/real-ui.mjs
```

语法检查与两套测试均在前台结束，退出码均为 0。离线回归输出 `PASS coach backend`，覆盖 30 天任务记录模拟、当天点评失效及并发覆盖、策略重试、两套诊断交卷、443 道已判题及错题标题、真实 Electron IPC 和模拟 macOS 权限分支。

真实验收输出 `PASS 两轮真实内置 AI 界面验收`。测试加载已构建的 `localapp/app/ui`，使用独立测试用户目录并复用前端验收的题包及练习记录，将练习日期移至前两天以覆盖正确率对比。隔离网络只转发本机真实题库服务的 `/v1/ai/*` 所在端口，访问码由脚本直接读取受限文件。

| 流程 | 结果 |
| --- | --- |
| 生成计划 | 2/2 使用 AI，策略 JSON 首次校验通过。分别从向导和「重新生成」进入，均挑出已安装题包里的真实任务。 |
| 每日督学 | 界面核验 2/2 使用 AI 建议。两轮都正确展示阅读前天 13%、昨天 12%，听力前天 0%、昨天 4%，并针对 12 分钟听力笔记填空和 20 分钟阅读匹配给出练法。 |
| 教练聊天及应用 | 建议 JSON 2/2 解析通过，调整策略 JSON 2/2 首次校验通过，确认后 2/2 持久化为已应用。两轮分别排为 25 和 45 分钟，均连续生效七天，第八天恢复 60 分钟。 |
| 诊断解读 | 2/2 使用 AI，第二轮由「重新解读」触发。两轮都有具体练法和复测建议，并指出口语缺评分。模型对少量写作样本的措辞仍偶尔偏肯定。 |

需要结构化 JSON 的输出共 6/6 首次通过，包括两份初始策略、两份聊天建议和两份调整策略。督学与诊断按中文正文验收。题库网关共记录 11 次成功操作，包括应用定时预取的一条督学点评。

## 截图

| 界面 | 第一轮 | 第二轮 |
| --- | --- | --- |
| 学习计划 | 计划（`frontend/screens/coach-realai-plan-1.png`） | 计划（`frontend/screens/coach-realai-plan-2.png`） |
| 今日督学 | 今天（`frontend/screens/coach-realai-today-1.png`） | 今天（`frontend/screens/coach-realai-today-2.png`） |
| 教练聊天 | 建议（`frontend/screens/coach-realai-chat-1.png`） | 建议（`frontend/screens/coach-realai-chat-2.png`） |
| 调整落地 | 预览（`frontend/screens/coach-realai-preview-1.png`）、确认后（`frontend/screens/coach-realai-applied-1.png`） | 预览（`frontend/screens/coach-realai-preview-2.png`）、确认后（`frontend/screens/coach-realai-applied-2.png`） |
| AI 诊断 | 解读（`frontend/screens/coach-realai-diagnosis-1.png`） | 重新解读（`frontend/screens/coach-realai-diagnosis-2.png`） |

## 剩余事项

- Linux 验证覆盖首次录音授权、并发合并和拒绝等分支。macOS 系统弹窗、切到系统设置后重新授权及实际录音需随新版应用在 Mac 实机复验。
- 前端可在刷新 `today()` 后消费 `stale`，自动替换页面里仍显示的旧文本，并移除基于旧 `expectedPct` 口径的二次判断。现有录音界面已走主进程权限检查，接入 `requestMicrophoneAccess()` 后可按 `openSettings` 显示定向引导。前端目录由主会话协调。
- 聊天给出的逐科分钟是练习建议，实际选题与时长由排程决定，以调整预览为准。模型有时会把可用词书的册数直接解读为词汇材料少，这两轮验证仅确认计划生成、建议应用及整体时长。
