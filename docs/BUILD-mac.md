# 在 macOS 上构建雅思训练

准备 Node.js 22.12 或以上版本，以及你合法持有的原版 **0.9.23-rc.2 macOS universal DMG**。构建会校验原版 `app.asar` 的 SHA-256，应用补丁，再从 `frontend/` 构建默认界面。依赖通过 npm 安装。

```bash
git clone https://github.com/yibol9768-alt/ielts-local.git
cd ielts-local
bash scripts/make-mac-app.sh "$PWD/original.dmg"
```

将 `original.dmg` 换成你自己的安装包路径。构建生成 `~/Applications/雅思训练.app`，可用 `--out` 修改输出目录。也可提供原版 `.app` 路径。首次启动如果受 macOS 拦截，可在「系统设置 → 隐私与安全性」中选择「仍要打开」。口语录音时，macOS 会询问麦克风权限。

获取安装包和首次启动帮助可查看项目首页。 [下载入口](../README.md#下载) · [Mac 安装说明](INSTALL-mac.md) · [版本说明](RELEASE-NOTES.md)

## 分步构建

```bash
npm ci
node scripts/build.mjs --app "/path/to/Original.app"
bash build/payload/finalize-mac.sh "/path/to/Original.app"
```

构建脚本也接受 `--asar /path/to/app.asar`，旁边需有 `app.asar.unpacked/`。收尾脚本需要 macOS。可用 `--data /path/to/local-data` 随包带入你有权使用的本地数据，也可以在应用内下载或导入题包。

## 开发

`frontend/` 是 Vue 3、Vite 和 TypeScript 前端。`src/app/` 是本地后端、主进程扩展和题包处理代码。`patches/` 锁定兼容的原版文件哈希，用偏移量和替换内容重建修改。`scripts/sync-from-localapp.mjs` 从两个解包目录重新生成补丁，并验证补丁能逐字节还原目标。
