# AI 学习计划、督学与强弱项诊断后端

## 已交付

- Electron 主进程实现学习设定、策略生成、按题包排程、今日任务打勾、快慢与连续打卡、每日点评、聊天、调整预览与应用、系统提醒。学习状态写入本地 SQLite。调整保留历史和已完成任务。提醒点击进入 `#/today`。
- 追加的 `profileAnalysis`、`diagnosisReport`、`startDiagnostic`、`practiceByType` 均通过 `window.trainer.coach` 暴露。入门诊断使用真实题包组听力和阅读整套，并可选写作 Task 2 与口语 Part 1–3。完成后生成报告。三次新整卷后显示更新提示。
- 画像包含读听估分区间、题型正确率与样本量、Part 统计、时间和趋势、错因线索、写说分项评分、强弱项及题目引用。读听采用典型 40 题换算表。写说沿用已保存的 AI 评分。[IELTS 计分说明](https://ielts.org/take-a-test/your-results/ielts-scoring-in-detail) · [IDP 学术阅读换算](https://ielts.idp.com/uae/results/scores/reading) · [IDP 听力换算](https://ielts.idp.com/egypt/results/scores/listening)
- 计划使用有足够样本的诊断估分，把可练的弱题型提高优先级。今日接口返回本周重点，聊天提示包含画像。AI 调用复用 `main/ai` 的内置题库网关与 SSE。缺少访问码时计划和点评走规则，教练聊天返回结构化错误。
- 实现集中在 `localapp/app/dist-electron/main/coach/`。日期、进度算法、诊断字段与专项题目定位见接口文档。后端 API（`localapp/app/dist-electron/main/coach/API.md`）

## 前台测试

从项目目录执行。完整回归与最后的写作时长补测均等到进程退出，结果为 `PASS coach backend`，退出码为 0。

```bash
cd .
for coach_file in localapp/app/dist-electron/main/coach/*.js \
  localapp/app/dist-electron/main/coach/test/*.mjs \
  localapp/app/dist-electron/main/{trainerBridge,localBackend}.js \
  localapp/app/dist-electron/preload/index.cjs; do
  node --check "$coach_file" || exit 1
done

coach_sqlite="$PWD/linux-run/native/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node"
systemd-run --user --scope -p MemoryMax=6G env \
  COACH_TEST_DEEPSEEK=1 COACH_SQLITE_BINDING="$coach_sqlite" \
  COACH_TEST_SCREENSHOT="$PWD/reports/coach-backend-ipc.png" \
  ./linux-run/node_modules/electron/dist/electron --no-sandbox \
  --ozone-platform=headless --disable-gpu \
  localapp/app/dist-electron/main/coach/test/integration.mjs
```

单跑写作时长用例时，在上面的 `env` 参数中增加 `COACH_TEST_CASE=2`。

| 范围 | 结果 |
| --- | --- |
| 30 天模拟 | 导入 5 个真实题包，在临时 SQLite 验证超前、正常、落后、部分完成、连续打卡和预览。第 11 天调整后，前 10 天与当日已完成任务保留 |
| 策略容错 | 围栏和前后说明可解析。首次无效后重试一次，两次无效后切换规则 |
| 诊断与专项 | 通过真实本地组卷交卷接口提交读听整套。测试样本有 443 道已判题、19 类题型和 4 类统计到的错因。四步可完成，指定题型返回 6 道真实题，另做 3 套后提示更新 |
| 网关与真实模型 | 串行请求。初始计划 JSON 首次通过 3/3，每日点评 3/3，聊天调整建议 3/3，应用并保留历史 3/3，AI 诊断解读及缓存 1/1 |
| 写作时长补测 | 模型把写作 Task 2 提到 45 分钟，从其他任务中重新分配，日总预算仍为 80 分钟。规则解析覆盖「单科用时」「全日预算」与明确日期范围 |
| Electron IPC | 通过实际 preload 验证计划进度事件、题包与诊断接口、规则点评和结构化错误。用模拟系统通知验证同日只发一次、完成后不发和点击跳转 |

Electron 验证页包含实测接口返回、诊断覆盖和通知目标。IPC 验证截图（`reports/coach-backend-ipc.png`）

### 真实中文输出抽样

- **计划** · “三周内每天80分钟，重点补听力填空、阅读单选和写作任务回应，同时提升口语流利度。”
- **每日点评** · “昨天计划6项，完成2项……因为只有昨天这一天的判题记录，暂时无法比较两天的正确率。”
- **聊天调整** · “下周写作 Task 2 每日 45 分钟，从阅读专项挪 9 分钟，日总时长不变。”
- **诊断解读** · “听力表单填空10题、笔记填空10题，正确率均60%……写作6.5、口语6.0各只有1次评分，数据不足，只能当线索。”同一份解读给出了真实可练篇目、限时练法与复测条件。

## 验收边界

- 原生通知交付仍需 macOS 实机确认。Linux 无头环境的通知服务连接出现过超时，最终测试用模拟通知隔离系统依赖，并验证了实际 IPC 与跳转目标。
- 后端已经返回专项题号、错题定位字段和词书 ID。当前前端专项入口会打开相关篇目，精确跳到题号与按指定词书及定额启动仍需前端消费对应字段。
- 中文模型解读会随输入和采样变化。画像数据、每日时间预算、完成状态和实际排程由程序计算。
