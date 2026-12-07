# 产品经理走查报告（pm-review）

- 日期：2026-12-07（新加坡时间约 20:20–21:30）
- 产出：方案 `reports/pm/PM-SPEC.md`，截图 `reports/pm/shots/01–38`
- 这次只写方案、截图，没有改 `frontend/`、`localapp/` 或任何仓库代码

## 做了什么
- 读了 COMMON、pm-review、speaking-redesign 和 speaking-examiner 的任务说明、HANDOFF、FRONTEND_PLAN、PLAN、coach brief、`reports/qa/onboarding.md`、`reports/polish/requests.md` 与 P0，以及前端的路由、侧栏、Onboarding、SetupWizard、CoachToday 等源码。
- 用无头 Electron 按全新用户实际走了一遍，截图 38 张；用脚本扫描了全局样式撞名。
- 方案分 7 节：结论、首次使用流程、控件规范、信息架构、逐页问题清单、4 个实施包、后端依赖和未覆盖范围。口语只写和口语改版对齐的部分；实施包避开了口语相关文件。

## 怎么验证的
- 启动脚本 `.qa/pm/launch.sh`：用 `systemd-run --scope MemoryMax=6G`，cfg 放在 `.qa/pm/cfg`，CDP 端口 39270，本地后端端口 39271，`TRAINER_BANK_URL=http://127.0.0.1:18780`。访问码由 `.qa/pm/code.mjs` 从 600 权限的文件读取，没有打印。
- 走查脚本：`.qa/pm/{s,code,dl,wiz,gen,pages,exam}.mjs`。下载了 6 个包，共 568 MB，全部“已安装”。AI 生成计划成功。
- 发现一个 P0：先进单词页再回今天，`.ring` 实测为 600×600（截图 35、37）。原因是 `views/VocabHome.vue` 里非 scoped 的 `.ring{width:100%}` 覆盖了 `styles/coach.css`。
- 走查用的 Electron 已经按 PID 关闭。

## 剩余问题
- 深色模式、交卷后的解析页、写作改卷、诊断全流程这次都没走。
- §6 列出的后端依赖（补题接口、任务手动打勾、第 1 天督学文案、策略文案、打卡口径）需要主会话分派。
- `.qa/pm/cfg` 里有约 600 MB 已装题包，发版后可以和其他测试目录一起清理。
