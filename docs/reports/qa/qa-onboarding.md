# 雅思训练 0.2.1 首次使用与设置巡检

2026-12-06（主机本地日期）。构建自 `repo-public` 的 `20f876f`。Linux Electron 41.3.0，独立配置目录和 CDP 39201，进程置于 3 GiB 的 systemd scope。联网阶段直接连接本机题库 `127.0.0.1:18780`。测试了浅色 1440×900、深色 1280×720，以及原生窗口下限。断网阶段使用仅有回环接口的独立网络命名空间。

Electron 的 Ozone 无头模式在宿主上两次退出，退出码均为 139。后续使用 Xvfb 跑同一发布入口。构建副本置于临时目录，使用 Linux 版 SQLite 原生模块，副本的页面策略将本地后端端口改为独占的 39211。

## 问题

| 编号 | 严重度 | 页面 | 复现步骤 | 实际与期望 | 截图 | 怀疑原因与涉及文件 |
|---|---|---|---|---|---|---|
| ONB-01 | P1 | 首次引导 · 访问码 | 全新用户进入欢迎页 → 输入错码 →「验证并继续」→ 尝试选择公开题包 → 重新加载 | 实际显示「访问码不正确」，错码仍保存在配置里。「没有访问码，先用公开题包」变灰，重新加载后仍无法选择。期望仅保存验证通过的访问码，验码失败后仍可直接使用公开题包。 | 拒绝错码（`.qa/onboarding/shots/03-wrong-code.png`）、重新加载后（`.qa/onboarding/shots/04-wrong-code-after-reload.png`） | [Onboarding.vue](../../../frontend/src/components/Onboarding.vue#L54) 先保存再验证，回滚按文本匹配 `403` 或 `429`，主进程返回的是中文错误和结构化错误码。公开题包按钮又依赖最近一次目录请求成功。 |
| ONB-02 | P1 | 下载中心 · 更换访问码 | 用有效码加载完整目录 → 点「更换」→ 输入错码 →「验证并保存」→ 检查下载中心状态和 AI 设置 | 实际显示新码错误，但原来有效的访问码已被清空。目录回到公开权限，AI 显示「需要访问码」。期望保留原码与既有权限，待新码验证成功后替换。重新输入原码后完整目录恢复。 | 更换失败后（`.qa/onboarding/shots/30-replace-code-downgrade.png`）、AI 状态（`.qa/onboarding/shots/31-ai-needs-code.png`） | [DownloadsView.vue](../../../frontend/src/views/DownloadsView.vue#L61) 先覆盖原码，失败时写入空值。 |
| ONB-03 | P1 | 设置 · 题库源 | 从已连接的真实题库进入设置 → 将地址改为无监听的 `http://127.0.0.1:39219` → 不保存，直接点「测试连接」→ 再点「保存」 | 实际输入框显示新地址，但「测试连接」返回「连接正常 · 41 个题包」。保存后才显示无法连接。期望测试当前填入的地址与访问码，或者明确提示测试的是已保存配置。 | 测试误报成功（`.qa/onboarding/shots/16-source-test-uses-saved-address.png`）、保存后连接失败（`.qa/onboarding/shots/17-source-bad-address.png`） | [SettingsView.vue](../../../frontend/src/views/SettingsView.vue#L47) 的测试按钮直接调用无参数 `catalog()`。[trainerBridge.js](../../../src/app/dist-electron/main/trainerBridge.js#L198) 从已保存配置读取地址和访问码。 |
| ONB-04 | P2 | 下载中心 · 断网 | 从真实服务安装入门模考、12 月高频阅读及大作文题包 → 断网重启 → 打开下载中心 | 实际下载的包被归入「本机导入的题包」，详情显示 `.ieltspack.part` 临时文件名。期望显示「已安装的题包」及实际来源，让用户确认安装已经完成。 | 离线下载中心（`.qa/onboarding/shots/36-offline-downloads.png`） | [DownloadsView.vue](../../../frontend/src/views/DownloadsView.vue#L56) 将在线目录没有返回的包全部视为本机导入，也直接展示安装来源文件名。 |
| ONB-05 | P2 | 设置 · AI 助手 | 已有访问码 → 模拟网关状态返回 `chat=false, transcribe=true, vision=false` → 在 AI 助手点「重试」 | 实际统一显示「暂时不可用」，没有显示录音转写可用。期望展示独立能力的状态，保留尚可使用的功能提示。此项用本进程注入状态响应复现。 | 部分能力可用时（`.qa/onboarding/shots/19-ai-partial-hidden.png`） | [ai/upstream.js](../../../src/app/dist-electron/main/ai/upstream.js#L153) 只用 `chat` 决定总体状态，[AiStatusRow.vue](../../../frontend/src/components/AiStatusRow.vue#L27) 只在总体状态为 `ready` 时渲染能力标签。 |
| ONB-06 | P2 | Linux 原生应用菜单 | 在测试环境打开左上角「雅思训练 / IELTS Trainer」菜单 | 中文界面中同一菜单栏混用中文和英文。应用菜单内显示 About、Services、Hide、Quit。期望中文界面的常用菜单项有对应的中文名称。 | 原生应用菜单（`.qa/onboarding/shots/45-native-app-menu.png`） | [release.js](../../../src/app/dist-electron/main/release.js#L96) 使用 Electron 的默认角色菜单项，中文只覆盖了部分顶层菜单与自定义项。 |

## 确认正常

- 全新欢迎页可进入公开题包引导。真实正确码解锁完整目录，推荐分阅读、听力、写作、口语和词表。前两组听力预选，词表仅预选核心册。可取消预选后仅下载入门模考。欢迎页（`.qa/onboarding/shots/01-welcome-light-1440.png`） · 公开推荐（`.qa/onboarding/shots/02-recommendations-public.png`） · 完整推荐（`.qa/onboarding/shots/05-recommendations-authorized.png`）
- 入门模考显示下载进度，切到下载中心后仍能完成安装。回到引导显示完成，点击「开始练习」可进入已安装题库。下载进度（`.qa/onboarding/shots/06-wizard-progress.png`） · 安装完成（`.qa/onboarding/shots/08-wizard-complete.png`） · 题库（`.qa/onboarding/shots/09-library-installed.png`）
- 阅读包显示进度与暂停后已下载字节。一次模拟 503 后可点「重试」，请求携带 `Range: bytes=419333-`，真实题库返回 HTTP 206，校验并安装成功。暂停（`.qa/onboarding/shots/11-paused.png`） · 失败与重试（`.qa/onboarding/shots/12-failed-retry.png`） · 安装结果（`.qa/onboarding/shots/13-retried-installed.png`）
- 下载中心可停用和重新启用题包。删除前有确认，可取消，确认后从已安装列表移除。通过设置 → 题包 → 高级，用原生文件选择器导入入门模考 v1，再在下载中心看到并完成 v2 更新。停用（`.qa/onboarding/shots/22-pack-disabled.png`） · 删除确认（`.qa/onboarding/shots/23-uninstall-confirm.png`） · 导入 v1（`.qa/onboarding/shots/25-native-import-v1.png`） · 更新到 v2（`.qa/onboarding/shots/27-pack-update-complete.png`）
- 外观可选跟随系统、浅色与深色，字号、原文字体和写作参考开关可设置。主题、原文字体与参考开关在页面切换后仍保留。同一道写作题可随设置显示或隐藏参考入口。保存真实题库地址后，目录和访问权限可恢复。外观设置（`.qa/onboarding/shots/14-settings-dark-1280.png`） · 深色下载中心（`.qa/onboarding/shots/15-downloads-dark-1280.png`） · 显示参考（`.qa/onboarding/shots/46-writing-reference-visible.png`） · 隐藏参考（`.qa/onboarding/shots/32-writing-reference-hidden.png`）
- 「关于」页显示版本、数据目录、已装/启用数量与 Electron 版本。原生窗口请求缩为 800×500 时实际停在 1024×700，内容区为 1024×672。「历史 → 后退/前进」快捷键正常。关于页（`.qa/onboarding/shots/28-about-dark-1280.png`） · 最小窗口（`.qa/onboarding/shots/29-minimum-window.png`）
- 已安装用户断网后，题库列表和阅读开题、进入作答正常。下载中心显示无法连接且可重试，题库源测试显示失败，AI 显示暂时不可用。写作、口语、单词、统计和学习计划页可打开。离线阅读作答（`.qa/onboarding/shots/35-offline-exam-open.png`） · 离线题库源（`.qa/onboarding/shots/37-offline-source.png`） · 离线 AI（`.qa/onboarding/shots/38-offline-ai.png`）
- 全新用户断网启动时，浅色与深色欢迎页都有连接错误及重试入口，下载中心和题库源设置可打开。通过高级导入安装本机写作包后，可在断网状态打开写作题。浅色欢迎页（`.qa/onboarding/shots/40-offline-fresh-welcome.png`） · 深色欢迎页（`.qa/onboarding/shots/52-offline-fresh-welcome-dark.png`） · 离线导入（`.qa/onboarding/shots/53-offline-file-import.png`）
- AI 无码状态和「去填访问码」入口可打开。模拟网关已启用、暂时不可用和限流响应，均看到对应状态，暂时不可用和限流状态提供重试。无码（`.qa/onboarding/shots/31-ai-needs-code.png`） · 模拟限流（`.qa/onboarding/shots/20-ai-rate-limited.png`） · 模拟已启用（`.qa/onboarding/shots/21-ai-ready-dark.png`）

## 验证范围

真实题库用来验证目录、访问码、下载、断点和更新。受 DeepSeek 使用时段限制，认证后的 AI 状态用进程内响应测试，真实网络不可用状态用断网测试。本次真实模型调用为 0，未验证实际 AI 生成或评分。

## 建议修复清单

1. **P1 · ONB-01、ONB-02**　让首次填写和更换访问码都先验证再保存。失败时保留上一份有效配置，处理结构化错误码，并保持公开题包入口可用。
2. **P1 · ONB-03**　连接测试使用表单暂存地址和访问码，无需保存。返回结果关联本次实际探测的地址。
3. **P2 · ONB-04**　离线时按安装记录展示本机题包与真实来源，隐藏下载过程的临时文件名。
4. **P2 · ONB-05**　按能力展示内置 AI 状态，部分能力可用时保留相应提示。
5. **P2 · ONB-06**　为中文界面补齐常用原生菜单项中文标签。
