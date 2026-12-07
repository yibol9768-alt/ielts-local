# C 路：Mac 安装包、重新打包路线、本机可运行性（2026-12-06 21:46 SGT）

输入：`~/Downloads/jiufenxuezhang-ielts-0.9.23-rc.2-universal.dmg`（sha256 `1663f8a8…0a59d`，220 MB）。
标注：**[事实]** 有命令输出或 REA 证据；**[推断]** 依据外部知识或间接证据；**[未知]** 没查到。

## 0. 结论先说

1. **改 asar 后可以直接替换，不会被 Electron 拦**：两个架构的 fuse 都关了 `EnableEmbeddedAsarIntegrityValidation` 和 `OnlyLoadAppFromAsar`。Info.plist 里虽然有 `ElectronAsarIntegrity` 哈希，但运行时不会校验。顺手更新一下即可（脚本里已写）。[事实，REA `ev_d7492c6e…`]
2. **Mac 与 Win 的 app.asar 功能上一样**：主进程、preload、package.json、node_modules 的 JS 都是逐字节一致；前端 `dist/assets` 只差构建产生的东西（文件名哈希、Vue scoped id、压缩器变量名），大小也逐个相等；唯一实质差异是 `better_sqlite3.node`（Mac 版是 universal Mach-O，Win 版是 PE x64）。**所以用 Win 版 asar 分析出的结论可以直接用到 Mac 版**，改造时用 **Mac 版 asar 解包目录**（`mac/asar`）做底稿，保留它里面的 universal .node。
3. Electron **41.3.0**（Chrome 146.0.7680.188，Node 24.15.0，NODE_MODULE_VERSION **145**）。better-sqlite3-multiple-ciphers **12.9.0**（SQLite 3.53.0，SQLite3MC 2.3.3），用的是 V8/NAN 接口而不是 N-API，**原生模块和 Electron ABI 145 绑定**。
4. 原版用 Developer ID「Ji Qi (FW58M5FP4Y)」签名，开了 hardened runtime，已公证并钉上票据。改完 asar 后要 **ad-hoc 重签**。
5. 本机 Linux：Electron 41.3.0 已下好；better-sqlite3 有官方 Linux 预编译（electron-v145-linux-x64），**自己从源码编译也能成功**（2 分 20 秒，峰值 0.6 GB）。两种 .node 都在 Electron 41.3.0 的 Node 运行时下通过了加密库读写冒烟测试（没有启动应用）。

## 1. dmg 解包 [事实]

- 命令：`7z x <dmg>` → `./mac/dmg/`（HFS+ 分区，7z 直接读）。只报了 1 个错误：`Dangerous link path was ignored : …Applications : Applications`（dmg 里拖拽安装用的链接，无关）。
- 方便访问的链接：`./mac/App.app` → `mac/dmg/九分学长考雅机考平台 0.9.23-rc.2/九分学长考雅机考平台.app`
- 结构：`Contents/{Info.plist, MacOS/九分学长考雅机考平台, Frameworks/(Electron Framework, Mantle, ReactiveObjC, Squirrel, 4 个 Helper.app), Resources/(app.asar 20,125,812 B, app.asar.unpacked/, app-update.yml, icon.icns, *.lproj), _CodeSignature/CodeResources, CodeResources}`
- `app-update.yml`：`provider: generic`，`url: https://static.9fnnn.com/electron/stable/`，`updaterCacheDirName: xxgg-ielts-updater`（与 Win 相同）。
- `app.asar.unpacked` 里只有 `node_modules/better-sqlite3-multiple-ciphers/` 整个目录（asar 头里有 47 个文件标了 unpacked，共 1066 个文件）。
- **注意**：7z 把 HFS 扩展属性解成了单独文件（如 `xxx:com.apple.provenance`、`app.asar:com.apple.cs.CodeSignature`）。这个目录**只能用来分析，不能拿到 Mac 上当底稿打包**；Mac 上要从 dmg 用 `hdiutil attach` + `ditto` 原样拷贝。
- Mac 版 asar 已解到 `./mac/asar`（`@electron/asar` 4.3.4，装在 `linux-run/tools`）。

### Info.plist 要点 [事实]
- `CFBundleIdentifier` = `com.9fnnn.ielts`，版本 `0.9.23-rc.2`，`LSMinimumSystemVersion` 12.0，Xcode 16.4 / SDK macOS 15.5
- `NSAppTransportSecurity`：`NSAllowsArbitraryLoads` = true（本地 http 不受 ATS 限制）
- 有麦克风/摄像头/蓝牙/音频采集的使用说明字符串
- `ElectronAsarIntegrity` → `Resources/app.asar`：SHA256 `3cc0c5dc0a4adacdb833a3480b76e0a8ddbbdeaa20a71ce242f1deded03a394f`。
  已核对：它等于 **asar 头部 JSON 字符串的 sha256**（读文件第 12–16 字节得长度 n，再取 16..16+n 字节），不是整个文件的哈希；用这个公式算原版 asar 得到的正是 `3cc0c5dc…`。Win 版 exe 里嵌的是 `610b2049…`，也和 Win 版 asar 头部哈希一致。

## 2. Mac 与 Win 的 app.asar 对比 [事实]

- 整个文件的 sha256 不同（Mac `9ea21695…`，Win `ff15b7a8…`），两边都是 1066 个文件。
- `diff -rq asar mac/asar`：
  - `dist-electron/main/index.js`、`dist-electron/preload/index.cjs`、`package.json`、全部 `node_modules/**/*.js`：**完全一致**
  - `dist/version.json`：只有构建时间不同（Win `2026-12-01T07:37:39Z`，Mac `08:24:25Z`）
  - `dist/index.html`：只差引用的哈希文件名
  - `dist/assets`：78 个文件名带的内容哈希不同。去掉文件名哈希后，文件列表完全相同；逐对比较大小**全部相等**（如 index.js 都是 893,294 B）。再把 `data-v-xxxxxxxx` 统一掉后，剩下 9 个文件的差异只是压缩器起的变量名（`e3`↔`e6`、`e(r,`↔`r(e,`）和 scoped keyframe 后缀（`sbSearchIn-bf2db25d`↔`-7cff0c9a`）。→ [推断] 同一份源码分别构建了两次，功能一致。
  - `better_sqlite3.node`：Mac 是 `Mach-O universal (x86_64 + arm64) bundle`，Win 是 `PE32+ DLL x86-64`；两者都导出 `node_register_module_v145`。
- package.json：`"type": "module"`，`main: dist-electron/main/index.js`，依赖 better-sqlite3-multiple-ciphers ^12.9.0（实装 12.9.0）、electron-updater ^6.8.3、fuse.js、semver、vue、vue-router；engines node `>=24.15.0 <25`。asar 里没有其他原生模块（`find -name '*.node' -o -name '*.dylib' -o -name '*.so'` 只找到这一个）。
- 和重新打包相关的主进程细节（细节归 main.md）：没有自校验 asar/签名的代码（`grep` 不到 `integrity|codesign|app.asar`）；`createHash("sha256")` 只用在下载文件和 userData 上；有 `XXGG_REMOTE_DEBUGGING_PORT` 环境变量开关；`autoUpdater` 来自 electron-updater。

## 3. 版本、架构、签名、fuses

| 项 | 结果 | 证据 |
|---|---|---|
| Electron 版本 | 41.3.0 | Framework `Resources/Info.plist` 里 `CFBundleVersion` 41.3.0；二进制字符串 `Chrome/146.0.7680.188 Electron/41.3.0`；Linux 版 41.3.0 实测 `process.versions` = `{modules:"145", node:"24.15.0", napi:"10"}` |
| ABI | NODE_MODULE_VERSION 145 | Framework 内嵌 config `"node_module_version": 145`；.node 导出 `node_register_module_v145` |
| 主程序 / Framework / Helper | universal（x86_64 + arm64） | `file` |
| better_sqlite3.node | universal（x86_64 + arm64） | `file` |
| 签名 | Developer ID Application: **Ji Qi (FW58M5FP4Y)**；主程序、Framework、Helper、.node 都是 TeamID FW58M5FP4Y，CodeDirectory flags `0x10000`（**hardened runtime**），不是 ad-hoc | 自己写的 Python 解析 LC_CODE_SIGNATURE（`scratchpad/sig.py`）+ 证书字符串。REA `inspect_signature` 在 Linux 上不可用（"Native macOS utilities require macOS"） |
| entitlements（主程序、Renderer Helper） | `cs.allow-jit`、`cs.allow-unsigned-executable-memory`、`cs.disable-library-validation` | 同上 |
| 公证 | 已公证并钉票：`Contents/CodeResources` 开头是 `s8ch`（公证票据格式），内含 Apple System Integration CA 证书链 | `xxd` |
| Fuses（两个 slice 相同） | RunAsNode **开**；EnableCookieEncryption 关；EnableNodeOptionsEnvironmentVariable **开**；EnableNodeCliInspectArguments **开**；**EnableEmbeddedAsarIntegrityValidation 关**；**OnlyLoadAppFromAsar 关**；LoadBrowserProcessSpecificV8Snapshot 关；GrantFileProtocolExtraPrivileges 开；WasmTrapHandlers 开 | REA `inspect_electron_fuses` Evidence `ev_d7492c6ed825b23064880b72ca027efd3a93d7697901bc724439609accc1265f` |

由此可得：
- [事实] 替换 `app.asar` 后 Electron 不会检查哈希，原 plist 哈希对不上也能启动。
- [推断，依据 Electron 源码中的搜索顺序 `app` → `app.asar` → `default_app.asar`；本二进制里只看到它从 C++ 取 `appSearchPaths`，数组本身没直接看到] 因为 OnlyLoadAppFromAsar 关着，**还可以不打 asar**：直接在 `Resources/` 下放一个 `app/` 目录（解包后的源码，原生模块放在它的 node_modules 里），Electron 会优先加载它。在 Mac 上反复调试时很方便（改 JS 后只需重签，不用重新打包）。最终交付建议还是打成 asar。
- [事实] RunAsNode、NODE_OPTIONS、`--inspect` 都没被关掉，调试主进程可用 `--inspect` / `ELECTRON_RUN_AS_NODE`。

## 4. 在 Mac 上产出改造版 app 的步骤

脚本草稿：`./mac/build-mod-app.sh`（还没在 Mac 上跑过）。

**Mac 上要装的东西**
- 必需：Node ≥ 22.12（`@electron/asar` 4.3.4 的 engines 要求；装 Node 24 LTS 最省事，例如 `brew install node@24` 或官网 pkg），用来 `npx @electron/asar`。如果 asar 在 Linux 上打好再拷过去，Mac 上连 Node 都不用装（算哈希那步可以改用 `python3`）。
- macOS 自带就有：`hdiutil`、`ditto`、`codesign`、`/usr/libexec/PlistBuddy`、`xattr`。
- **不需要 Xcode 或命令行工具**，前提是只改 JS、不动原生模块（直接用原版 universal 的 `better_sqlite3.node`）。只有要重新编译原生模块（比如升级 better-sqlite3 或换 Electron 版本）时才需要 `xcode-select --install` + Python3。

**步骤**
1. 底稿：用 `mac/asar`（Mac 版解包目录）改 JS；保留 `node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node` 这个 universal 文件。
2. 在 Mac 上：`hdiutil attach -nobrowse -readonly <dmg>` → `ditto` 把 .app 拷到工作目录 → 卸载。
3. 删掉 `Resources/app.asar` 和 `app.asar.unpacked`，重新打包：
   `npx @electron/asar@4.3.4 pack <src> Resources/app.asar --unpack-dir "node_modules/better-sqlite3-multiple-ciphers"`
   （已在 Linux 上试过：生成的 `app.asar.unpacked` 和原版 `diff -rq` 一致。）
4. 更新 plist 哈希（可选，fuse 关着）：算 asar 头部 sha256 → `PlistBuddy -c "Set :ElectronAsarIntegrity:Resources/app.asar:hash <hash>"`。
5. `rm Contents/CodeResources`（原公证票据）。
6. `codesign --force --deep --sign - <App>.app`，然后 `codesign --verify --deep --strict` 检查。不加 `--options runtime`：不开 hardened runtime 就不需要 JIT 那些 entitlements。[推断] arm64 Mac 要求所有代码至少有 ad-hoc 签名，`--deep` 会把 Framework、Helper、.node 都重签。
7. `xattr -dr com.apple.quarantine <App>.app`，拷到 /Applications。用 scp/rsync 传过去的文件通常不会带 quarantine；从浏览器或 AirDrop 拿到的会带。
8. 第一次打开如果被拦，就右键 → 打开，或者到「系统设置 → 隐私与安全性」里放行。

**注意事项**
- [推断] 只换 asar、不重签：签名的资源封印已经坏了，带 quarantine 时 Gatekeeper 会报“已损坏”。不带 quarantine 时，Apple Silicon 运行时只校验 Mach-O 代码页，可能也能跑，但不可靠，所以一律重签。
- [推断] 重签后 TCC（麦克风等）权限按新签名记录，每次重签都可能要重新授权。
- [推断] 自动更新：electron-updater 在 Mac 上走 Squirrel.Mac，会校验新包和当前 app 的签名要求，ad-hoc 签名下必然失败；而且它会连 `static.9fnnn.com`。改造版要在主进程里把更新检查关掉，具体由阶段 2/3 结合 main.md 处理。
- 想和原版共存的话，改 `CFBundleIdentifier`（如 `com.local.jfxz`）和 package.json 的 `productName`/`name`，否则 userData 目录（`~/Library/Application Support/<productName>`）会共用。改 package.json 必须在打包前做。

## 5. 本机 Linux（WSL2 x64）先行验证

- [事实] `npm i electron@41.3.0` → `./linux-run/node_modules/electron/dist/`（约 298 MB，40 s，从 GitHub 下载）。`ELECTRON_RUN_AS_NODE=1 electron -p process.versions` 输出 modules 145 / node 24.15.0 / electron 41.3.0（只是 Node 模式取版本号，没有启动应用）。
- [事实] Mac/Win 的 .node 在 Linux 上都不能用，必须换成 Linux 版（ELF，ABI 145）。两条路都已跑通：
  - **预编译（推荐）**：`./linux-run/native/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node`
    命令：`cd <pkg> && npx prebuild-install --runtime electron --target 41.3.0 --arch x64 --platform linux`
    （下载地址 github.com/m4heshd/better-sqlite3-multiple-ciphers/releases/…/v12.9.0-electron-v145-linux-x64.tar.gz，HTTP 200）
  - **源码编译**：`./linux-run/native-src/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node`
    命令：`systemd-run --user --scope -p MemoryMax=6G npx node-gyp@11 rebuild --release --runtime=electron --target=41.3.0 --arch=x64 --dist-url=https://electronjs.org/headers --jobs=4`
    退出码 0，耗时 2:20，峰值 RSS 605 MB，头文件缓存在 `~/.cache/node-gyp/41.3.0`。也可以用 `npx @electron/rebuild -v 41.3.0 -m <app目录>`（没试）。
  - 冒烟测试（`ELECTRON_RUN_AS_NODE` 下运行的独立脚本，不涉及应用代码）：两个 .node 都能做到 `cipher='sqlcipher'` + key 建库、写入、重开读回 `hello`，SQLite 3.53.0；不给 key 打开时报 `SQLITE_NOTADB`。
  - 两种 .node 的版本字符串都和 Mac 原版一致（SQLite 3.53.0 / SQLite3MC 2.3.3）。
- 在 Linux 上组装可运行目录（还没做，按要求没启动）：复制 `linux-run/node_modules/electron/dist` → 把 `electron` 改名为任意名字（[推断] 可执行文件名不是 electron 时 `app.isPackaged` 才为 true，主进程里有 20 处依赖它，例如 `_poc_assets` 路径）→ `resources/app.asar` 用 `mac/asar` 重新打包，并把 unpacked 里的 .node 换成 Linux 版。或者直接放 `resources/app/` 目录。默认会连远端，**要等阶段 2 把网络层替换掉再启动**。WSL 的图形界面要靠 WSLg，可能需要加 `--no-sandbox`（chrome-sandbox 需要 root setuid）[推断]。
- 磁盘占用：`linux-run/` 406 MB（含 tools、native、native-src、repack-test），`mac/` 556 MB。没用 sudo。

## 6. 文件清单
- `./mac/dmg/…`：dmg 解包结果（只供分析）；`./mac/App.app`：指向 .app 的链接
- `./mac/asar/`：Mac 版 app.asar 解包（改造底稿）
- `./mac/build-mod-app.sh`：Mac 打包、重签脚本草稿
- `./linux-run/node_modules/electron/`：Electron 41.3.0 Linux x64
- `./linux-run/native/`、`native-src/`：Linux 版 better_sqlite3.node（预编译 / 源码编译）
- `./linux-run/tools/`：@electron/asar 4.3.4；`linux-run/repack-test/`：重新打包测试产物

## 7. 未知 / 待 Mac 就绪后验证
- [未知] ad-hoc 重签后，在用户的 macOS 版本上首次启动是否还要手动放行；`--deep` 重签 Framework 是否需要按从内到外的顺序（预计不需要）。
- [未知] 用户 Mac 的芯片（universal 两种都能跑，无所谓）。
- [事实] 主进程和 preload 里搜不到 `safeStorage`、`keytar`、`systemPreferences`、`askForMediaAccess`，所以不存在“换签名后读不出钥匙串”的问题（EnableCookieEncryption fuse 也是关的）。

## 雅思训练 0.1.0

本地版和公开仓库的 macOS 收尾脚本统一设置 Finder 名称、Bundle 名称「雅思训练」、独立标识 `com.local.jfxz.ielts`、短版本和构建号 `0.1.0`，麦克风用途为「用于口语练习录音」。默认加载新版 `ui/index.html`，`XXGG_UI=legacy` 可回到旧版。Linux 构建通过 ASAR 校验，最终的 macOS 签名、首次启动和系统权限提示尚待实机验证。
