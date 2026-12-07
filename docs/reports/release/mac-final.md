# 雅思训练 0.1.0 · Mac 打包与验收

## Release 附件

- 目标仓库 `yibol9768-alt/ielts-local`，发布由主会话执行。
- 安装镜像 245,944,386 字节（234.55 MiB），SHA-256 `526f3c47e514d941ea5b8870dd890a6181b27fcc83ca6186f130fbd9f08902e5`。 DMG（`localapp/dist-mac/0.1.0-current/IELTS-Trainer-0.1.0-mac-universal.dmg`） · SHA-256 附件（`localapp/dist-mac/0.1.0-current/IELTS-Trainer-0.1.0-mac-universal.dmg.sha256`） · [发布说明草稿](../../../docs/RELEASE-NOTES.md)
- 最终镜像使用 `design/icon/icon-1024.png`。`iconutil` 生成 `.icns`，主二进制和 SQLite 模块均含 `x86_64`、`arm64`。前端快照构建时间为 2026-12-06 18:39 PST，最终 ASAR 头部 SHA-256 为 `93e85e9fe145380ccdd373a47f24d6b876be2ab45b028edbf5f3f15de1c7b84d`。

## 打包和部署

- Linux 端运行 `systemd-run --user --scope -p MemoryMax=6G bash localapp/scripts/build-mac.sh --no-data --out <输出目录>`。Vite 构建新前端，ASAR 只收录新界面，原生 SQLite 模块保留 `x86_64` 和 `arm64`。安装镜像不随包提供题库。
- 在 macOS 13.7.8 x86_64 的 QEMU 虚拟机中，从本地底包运行 `finalize-mac.sh`。主应用和 Electron Helper 使用独立 Bundle ID、显示名和可执行文件名，移除了原版权字段、旧深链和自动更新配置。应用用 `codesign --force --deep --sign -` 签名。
- macOS 磁盘映像使用 `hdiutil create` 制作，内含「雅思训练.app」和指向 `Applications` 的拖放入口。`hdiutil verify` 通过。挂载最终镜像后，逐字节比对镜像内和 `Applications` 内的 ASAR、`Info.plist` 及图标，三项一致。Finder 双击完成系统校验并打开。`mac-17-finder-app.png`、`mac-17-finder-launch.png`。
- 题库服务增加两条受访问码保护的 Mac 下载接口。首页表单通过请求头送码。改动部署后重启了 `bankserver.service`。GitHub Release 附件与说明草稿在本机准备，发布由主会话执行。

## Mac 虚拟机验收

验收通过 SSH 连接 `dev`，用应用现有 CDP 测试入口操作 Electron 界面，用 `~/macvm/shot.py` 取得 macOS 原生窗口证据。题库、组卷、背单词与导入先验收，最终镜像另用空用户目录验收原生启动与新引导。所有截图都在 `frontend/screens/`。

| 项目 | 结果与证据 |
|---|---|
| 最终版首次启动与访问码 | 空目录双击运行后即出现三步引导。读取到的默认地址为 `https://ielts.deepresearcharena.com`。测试错码后看到中文提示，正确码解锁受限题包。勾选「阅读 · 12 月中频」，经公网下载 1,115,258 字节，校验并安装成功。点击「开始练习」进入题库。访问码由脚本从权限为 0600 的文件读取，截图避开了输入中的真实码。`mac-15-onboarding-*.png`。 |
| 三类题包 | 阅读 `reading-dec-mid` 下载 1,115,258 字节，词书 `vocab-topic-general` 下载 3,592,909 字节，两包完整走公网。听力 `listening-yearly-high-01` 共 339,780,447 字节，从公网开始下载，因实测约 13–15 KB/s 暂停，续传接入同一题库服务的源站。三包都经历下载、校验、安装及完成。`mac-03-listening-download.png`、`mac-04-installed-*.png`。 |
| 原生名称与窗口 | Finder 安装名「雅思训练」，应用和窗口标题「雅思训练 / IELTS Trainer」，About 显示 0.1.0，用户数据在 `~/Library/Application Support/ielts-trainer`。窗口宽 1100 时从标题空白区拖动，原生坐标 `x` 从 50 到 93，红绿灯没有覆盖文字或按钮。`mac-05-about.png`、`mac-06-titlebar-drag.png`。 |
| 阅读 | 以示例答案交卷，《Dust and the American West》的逐题解析显示 13 题，服务端回读保留作答。`mac-07-reading-exam.png`、`mac-08-reading-submit.png`、`mac-08-reading-review.png`。 |
| 听力 | 《Renting an Apartment》从本地媒体接口加载，播放器计时前进到 3.4 秒，媒体总长 355.84 秒，其后交卷进入解析。`mac-09-listening-playback.png`、`mac-09-listening-review.png`。 |
| 背单词 | 「话题词 · 通用表达」完成一组 10 词，包含选义、自评、听音、回测和拼写。发音文件的本地 URL 和播放进度通过检测。`mac-10-vocab-start.png`、`mac-10-vocab-audio.png`、`mac-11-vocab-group-complete.png`。 |
| 自由组卷 | 阅读随机、阅读自主、听力随机、听力自主均走通。分别在阅读 3 个 Part 与听力 4 个 Part 中作答，再一次交卷。4 套整套解析均回读到 40 题及完整分节。随机和自主选择、卷面、提交、解析截图为 `mac-12-compose-*.png`。 |
| 口语与系统权限 | 在口语练习点录音，应用显示无输入设备并提供文字作答。随后用同一已签名应用的 Electron 主进程调用原生权限请求，macOS 弹窗识别应用为「雅思训练」，用途显示「用于口语练习录音」。最终镜像另从公网安装口语 Part 1 包，读到 60 个话题，并复验录音入口和无设备提示。`mac-13-system-microphone-prompt.png`、`mac-18-final-speaking-*.png`。 |
| 原生导入 | 从「文件 → 导入题包…」选择 `mac-qa-starter.ieltspack`，弹出「题包已导入」，本地目录返回 `starter-mock-1`。`mac-14-import-picker.png`、`mac-14-import-success.png`。 |
| 断网 | QMP 对 `net0` 设置 `up:false`，宿主无法再连接虚拟机的 CDP。应用在断网期间打开已装阅读，开始听力并推进本地音频进度。用 `up:true` 恢复，公网 `/healthz` 恢复 200。`mac-16-offline-reading.png`、`mac-16-offline-listening.png`。 |

界面问题交由前端任务处理。整套考试的交卷弹窗标题显示「提交本节？」，实测会提交整套结果。欢迎页访问码使用明文输入框，输入内容会在验证前显示。

最终镜像的 Finder 图标、欢迎页图标及 `.icns` 文件均使用新版图标。虚拟机上先前安装过同 Bundle ID 的候选版，About 与 Dock 仍显示本项目候选版的「雅」字图标。最终 `.icns` 也与镜像挂载后的文件逐字节一致。关闭测试调试端口并正常重启后，最终版显示已安装的阅读与口语题包，见 `mac-19-final-library.png`。

虚拟机的 `system_profiler SPAudioDataType` 无设备，QEMU `query-audiodevs` 为空。听力和词书已验证加载、解码、播放进度，现场出声和实际录音需要具备音频设备的 Mac 复测。

## 服务验证

`node --check bankserver/server.mjs` 和首页内嵌脚本语法检查通过。`systemctl --user restart bankserver.service` 后状态为 `active`。在 `http://127.0.0.1:18780` 及 `https://ielts.deepresearcharena.com` 分别实测：

- `/v1/app/latest.json` 和 `.dmg` 缺码 `401`、错码 `403`、正确码 `200`。
- `.dmg` 的 `HEAD` 提供长度、下载文件名与 `ETag`。`Range: bytes=0-63` 返回 `206`，越界返回 `416`，条件请求返回 `304`。未知文件返回 `404`。
- 首页卡片、健康检查和公开目录可访问；目录未向匿名请求返回受限题包。源站整包下载并与本机 SHA-256 比对。公网验证收到正确的文件头与 `206` 内容；公网完整镜像下载受带宽限制，测试中止。

复查命令和发布说明见 [题库服务交接](../ops/BANKSERVER_HANDOFF.md)。最终用户手册见 [Mac 安装说明](../../../docs/INSTALL-mac.md)。

## 复查命令

```bash
bash -n localapp/scripts/build-mac.sh localapp/scripts/finalize-mac.sh
node --check bankserver/server.mjs
(cd localapp/dist-mac/0.1.0-current && sha256sum -c IELTS-Trainer-0.1.0-mac-universal.dmg.sha256)
node localapp/dist-mac/mac-release/qa-bank-download.mjs
node localapp/dist-mac/mac-release/qa-onboarding.mjs
node localapp/dist-mac/mac-release/qa-practice.mjs compose
```

Mac 验收脚本通过 SSH 转发连接虚拟机的 `127.0.0.1:29248`。引导脚本需要空用户目录，四种组卷需要安装覆盖各 Part 的题包。应用安装时的 Bundle ID 是 `com.local.jfxz.ielts`，ad-hoc 签名校验命令为 `codesign --verify --deep --strict 'Applications/雅思训练.app'`。
