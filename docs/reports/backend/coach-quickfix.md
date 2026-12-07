# 教练调整计划快修

已修复回归巡检 R2-01 和 R2-02。改动位于 `localapp/app/dist-electron/main/coach/`。

- 相对日期用 `Asia/Singapore` 的日历计算，一周为周一至周日。教练收到本地算出的起止日。应用建议时，用户原话里的日期优先于模型输出里的日期。旧聊天建议也会按原始消息日期解析。有明确日期且已超出可调整范围时，应用返回错误。
- 教练建议把暂停科目传给排程。预览与确认均从可排任务中排除这些科目，组卷也遵守暂停规则。已经完成的任务保留，范围内的待办与部分完成任务重新排程，范围外的日任务保持原样。

## 前台验证

以下命令在 `.` 执行，均已等到进程退出。

```bash
node --test localapp/app/dist-electron/main/coach/test/quickfix.mjs

ELECTRON_RUN_AS_NODE=1 TZ=Asia/Singapore \
  COACH_SQLITE_MODULE="$PWD/linux-run/native/node_modules/better-sqlite3-multiple-ciphers" \
  COACH_SQLITE_BINDING="$PWD/linux-run/native/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node" \
  linux-run/node_modules/electron/dist/electron \
  localapp/app/dist-electron/main/coach/test/fix-vocabcoach.mjs

TZ=Asia/Singapore \
  COACH_SQLITE_BINDING="$PWD/linux-run/native/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node" \
  COACH_TEST_FIXTURES="$PWD/.qa/release-022/coach-fixtures" \
  systemd-run --user --scope -p MemoryMax=6G \
  linux-run/node_modules/electron/dist/electron --no-sandbox --ozone-platform=headless --disable-gpu \
  localapp/app/dist-electron/main/coach/test/integration.mjs

TZ=Asia/Singapore COACH_TEST_QUICKFIX=1 \
  COACH_TEST_APP="$PWD/.qa/regress-2/app" \
  COACH_TEST_SCREENSHOTS="$PWD/reports/fix/coach-quickfix-evidence" \
  systemd-run --user --scope -p MemoryMax=6G \
  node localapp/app/dist-electron/main/coach/test/real-ui.mjs .qa/regress-2/cfg/ielts-trainer
```

- 新增 3 项单测全部通过。覆盖新加坡跨午夜、下周、这周、周末、具体日期、已完成任务保留、暂停科目从日程和组卷中移除，以及旧建议误填 12 月 8–14 日时仍按用户原话调整到 12 月 14–20 日。
- C-03、C-04、C-10 回归通过。30 天模拟、策略校验与回退、诊断、Electron IPC、麦克风权限集成测试全部通过。
- Linux Electron 使用回归巡检封存构建，测试副本中覆盖本次教练模块。新加坡时间 19:44 实际发送一次「下周很忙，暂停写作口语」。内置 AI 聊天耗时 2.2 秒，调整策略耗时 4.5 秒，调用串行完成。原计划七天内确实有写作和口语。预览只调整 12 月 14 日周一至 20 日周日，期间仍有其他任务，待办写作和口语均为零。预览前后计划修订号一致。确认后修订号更新、聊天记录标记为已应用，排程与预览一致，范围外日任务逐日一致。
- 现场验证首次通过 IPC 写入测试计划后，界面还缓存着旧状态。通过计划页刷新后回到同一条聊天建议，继续完成预览和确认。复现脚本已把该刷新加到发消息之前，现场只发送一次真实聊天。 聊天（`reports/fix/coach-quickfix-evidence/coach-realai-chat-quickfix.png`） · 预览（`reports/fix/coach-quickfix-evidence/coach-realai-preview-quickfix.png`） · 确认（`reports/fix/coach-quickfix-evidence/coach-realai-applied-quickfix.png`） · 前台日志（`reports/fix/coach-quickfix-evidence/real-ai.log`）

## 剩余事项

本次验证覆盖 Linux Electron 开发入口。合并到客户端发布构建后的跨平台安装包验收由主会话统一执行。
