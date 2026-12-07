# 雅思训练 / IELTS Trainer

在 macOS 或 Windows 上练习雅思机考。题包安装后，做题、播放音频、交卷、判分、复盘和学习记录都可以离线使用。

- **机考模拟**：阅读、听力、写作和口语，支持计时、暂停、组卷、笔记与错题复盘。
- **学习计划和强弱项**：设置考试目标、做入门诊断，按每天的可用时间制定计划。练习完成后，「今天」自动更新任务进度。
- **AI 助手**：按题讲解、整卷总结、写作批改与估分范围、口语转写、教练聊天。填写题库访问码后可联网使用。AI 估分仅供参考。
- **背单词**：分册词书、双语例句、音频、间隔复习和拼写练习。
- **题库下载中心**：应用内下载安装或手动导入 `.ieltspack`。题库独立分发，可从[题库下载中心](https://ielts.deepresearcharena.com)查看目录。

## 在 macOS 上构建

准备 Node.js 22.12 或以上版本，以及你合法持有的原版 **0.9.23-rc.2 macOS universal DMG**。构建会校验原版 `app.asar` 的 SHA-256，应用补丁，再从 `frontend/` 构建默认界面。依赖通过 npm 安装。

```bash
git clone https://github.com/yibol9768-alt/ielts-local.git
cd ielts-local
bash scripts/make-mac-app.sh "$PWD/original.dmg"
```

将 `original.dmg` 换成你自己的安装包路径。构建生成 `~/Applications/雅思训练.app`，可用 `--out` 修改输出目录。也可提供原版 `.app` 路径。首次启动如果受 macOS 拦截，可在「系统设置 → 隐私与安全性」中选择「仍要打开」。口语录音时，macOS 会询问麦克风权限。

可在题库站下载 macOS 通用版或 Windows x64 安装包。Mac 安装与升级见 [Mac 安装说明](docs/INSTALL-mac.md)，本次版本的变化见 [0.2.2 更新说明](docs/RELEASE-NOTES.md)。 [题库站](https://ielts.deepresearcharena.com)

### 分步构建

```bash
npm ci
node scripts/build.mjs --app "/path/to/Original.app"
bash build/payload/finalize-mac.sh "/path/to/Original.app"
```

构建脚本也接受 `--asar /path/to/app.asar`，旁边需有 `app.asar.unpacked/`。收尾脚本需要 macOS。可用 `--data /path/to/local-data` 随包带入你有权使用的本地数据，也可以在应用内下载或导入题包。

## 开发

`frontend/` 是 Vue 3、Vite 和 TypeScript 前端。`src/app/` 是本地后端、主进程扩展和题包处理代码。`patches/` 锁定兼容的原版文件哈希，用偏移量和替换内容重建修改。`scripts/sync-from-localapp.mjs` 从两个解包目录重新生成补丁，并验证补丁能逐字节还原目标。

## 免责声明

本项目仅供个人学习与研究，与原版应用及其运营方无关联，未获授权或认可。请合法取得原版安装包和有权使用的题库，遵守适用的用户协议与法律。仓库仅提供自主编写的源码和构建补丁，原版安装文件、第三方真题、音频、图片和答案均不随仓库分发。MIT 许可证只适用于本仓库自主编写的代码。
