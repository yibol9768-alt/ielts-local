# 雅思训练 0.2.3 发布验收

## 版本范围

- 客户端纳入本地服务来源、Host 和令牌校验，限制题包标识、安装路径、解压和下载大小。 [客户端修复](../backend/secfix-client.md)
- 生产题库服务已启用访问码网段限速、全站熔断、AI 全站额度和写作字数一致性检查。客户端 M5、服务端 M4 和两份修复报告列出的低风险项留到下一版。 [服务端修复](../server/secfix-server.md)
- 教练按新加坡时区和周一开周计算相对日期，预览和应用会从待排任务中排除暂停科目。封存应用快照的三项教练单测再次通过。 [教练快修](../backend/coach-quickfix.md)
- 使用任务指定的 `localapp/app/ui` 快照，未重建前端。与上版包的编译输出比较，排除资源哈希文件名变化后仅设置页的内嵌版本文本有差异。本版保留了这份 UI 的 `0.2.0` 文本。应用外壳、安装程序与发布清单使用 `0.2.3`。 UI 文件校验清单（`reports/release-023/ui.sha256`）

## 安装包核验

- 使用 `systemd-run --user --scope -p MemoryMax=6G` 前台运行 `localapp/scripts/build-mac.sh --version 0.2.3 --no-data` 和 `localapp/scripts/build-win.sh --version 0.2.3`，通过 `JFXZ_BUILD_APP_DIR` 和 `JFXZ_BUILD_UI_DIR` 指向同一份封存输入。Mac 在客体运行 `bash ~/jfxz-mac-final/release-023/sign-image.sh` 完成封装。两端的 65 个 UI 文件和 28 个主进程及 preload 文件逐字节相同。 Mac 构建（`reports/release-023/mac-build.log`） · Windows 构建（`reports/release-023/windows-build.log`） · 载荷比对（`reports/release-023/payload-compare.log`）
- Mac 镜像 248,500,236 字节。镜像完整性通过 `hdiutil verify`，主程序、框架和 SQLite 均通过 `lipo -verify_arch x86_64 arm64`，应用通过 `codesign --verify --all-architectures --deep --strict`。签名为 ad-hoc，未公证。Apple Silicon 实机运行和网络下载后的 Gatekeeper 行为未验。 镜像及签名日志（`reports/release-023/mac-sign.log`） · 通用 DMG（`localapp/dist-mac/0.2.3-release/signed/IELTS-Trainer-0.2.3-mac-universal.dmg`）
- Windows 安装程序 151,080,499 字节。客体 `certutil -hashfile` 的 SHA-256 与构建机一致，`Get-AuthenticodeSignature` 返回 `NotSigned`。安装后程序版本为 `0.2.3.0`。 校验截图（`reports/release-023/windows-checksum-signature.png`） · Windows 安装程序（`localapp/dist-win/0.2.3-release/IELTS-Trainer-0.2.3-win-x64-setup.exe`）
- 使用 `localapp/scripts/scan-win-release.py` 检查 Windows 解包内容 125 个文件及 Mac 应用 321 个文件，凭据、模型上游信息、旧平台品牌和第三方来源标签均零命中。两端 ASAR 的 `18003` 检查通过。UI 和主进程文件与原版逐文件哈希比对，完全相同的文件为 0。 Mac 扫描（`reports/release-023/mac-scan.log`） · Windows 扫描（`reports/release-023/windows-build.log`） · 原版文件比对（`reports/release-023/source-rebuild.log`）

## 虚拟机冒烟

双端在独立虚拟机并行覆盖安装，继续使用 0.2.2 的测试档案。前台执行 `node reports/release-023/smoke.mjs windows` 和 `node reports/release-023/smoke.mjs mac`。每端通过编译版 preload 读取应用版本，从题库界面用已装题包作答并交卷，再对同一篇 286 词的已交卷 Task 2 作文发起一次真实内置 AI 改卷。两端也完成了访问码页面的掩码和生产题库连通检查。

| 平台 | 覆盖安装、发布入口与交卷 | 真实 AI |
| --- | --- | --- |
| Windows 11 x64 | 启动 0.2.3 并交卷，复盘已写入。 题库（`reports/release-023/windows-library.png`） · 复盘（`reports/release-023/windows-reading-review.png`） · 访问码（`reports/release-023/windows-access-code.png`） | 7.5、四项讲评、14 条批注，明确记录 286 词已达到 250 词。 讲评（`reports/release-023/windows-writing-grade.png`） · 前台日志（`reports/release-023/windows-smoke.log`） |
| macOS 13.7.8 Intel | 镜像挂载与安装副本签名均通过，启动 0.2.3 并交卷，复盘已写入。 题库（`reports/release-023/mac-library.png`） · 复盘（`reports/release-023/mac-reading-review.png`） · 访问码（`reports/release-023/mac-access-code.png`） | 7.5、四项讲评、15 条批注，明确记录 286 词已达到 250 词。 讲评（`reports/release-023/mac-writing-grade.png`） · 前台日志（`reports/release-023/mac-smoke.log`） |

Mac 安装首次读取 SHA-256 时校验文件还在生成，待写完后重试通过。旧测试档案保留了本机题库地址，切到生产题库后访问码连接通过。原计划直接载入的旧作文记录不在该档案里，改由正式版写作页提交同一份 286 词样本再测试。前两次均未发出 AI 评分请求。Windows 复盘首张截图拍到加载占位，随后从刚写入的历史记录打开同一次交卷并补拍。

## 下载入口与本地提交

- 新加坡时间 19:59 前，题库站的 Mac 和 Windows 清单均已切到 0.2.3。前台执行 `systemd-run --user --scope -p MemoryMax=6G bash reports/release-023/deploy-downloads.sh` 成功。源站和公网均验证清单与安装文件的无码 401、错码 403、正确码 200，以及安装包首尾 Range 206。源站全量下载的字节数和 SHA-256 均一致。公网 GET 200 核对了首 64 KiB 和首尾分段。两个平台的 0.2.2 及更早的 Mac 版本仍可从旧路径下载。 生产下载验收（`reports/release-023/production-downloads.log`） · [题库站](https://ielts.deepresearcharena.com/)
- `repo-public` 本地提交 `55222e6130e845d80d79ec2adf042bf52977c8ad`，保留 README 提交 `4854bac`。用源仓补丁重建应用文件树并对照两端实际安装载荷，从封存 UI 验证了逐字节一致。候选源码 184 个文件的品牌与凭据扫描零命中，暂存区及历史 343 个 Git blob 的凭据扫描零命中。 源码重建（`reports/release-023/source-rebuild.log`） · 源码扫描（`reports/release-023/source-scan.log`） · 仓库历史扫描（`reports/release-023/repository-history-scan.log`）
- `repo-data` 本地提交 `a43afc5f7c35883ab0f92040f0f4893e0b07112e`。0.2.3 发布清单三份文件及暂存区和历史 28 个 Git blob 的扫描均零命中。两仓库工作树干净，本任务没有推送或创建 GitHub Release。 发布清单（`repo-data/manifest/app-0.2.3/summary.json`） · 清单扫描（`reports/release-023/data-manifest-scan.log`）

两端冒烟在新加坡时间 19:59 前完成。前台执行 `python3 reports/release-023/powerdown.py winvm` 和 `python3 reports/release-023/powerdown.py macvm`。Mac 收到虚拟电源事件后，用客体的 System Events 请求正常关机。两端均收到 `guest-shutdown`，QEMU 进程和 QMP 套接字均已退出。 Windows 关机日志（`reports/release-023/windows-powerdown.log`） · Mac 关机日志（`reports/release-023/mac-powerdown.log`）

## 可发布

| 安装包 | SHA-256 |
| --- | --- |
| macOS 通用 DMG | `05fb1d946415b0f2dd2a79612888bc25b1be0bb56bdddb173b3713d9ce81a4e0` |
| Windows x64 安装程序 | `f6ffd6d0ae633c400a99dd7c9c77f7f2d01dbc23e40746ebed4dfa2246568094` |
