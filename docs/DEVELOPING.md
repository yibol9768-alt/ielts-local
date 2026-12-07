# 开发说明

面向在公开仓库里改代码的人。只想安装和使用请看 [README](../README.md) 和 [用户手册](USER-GUIDE.md)。

## 环境与目录

- Node.js 22.12 或以上。前端依赖：`cd frontend && npm ci`。
- `frontend/`：Vue 3 + Vite + TypeScript 界面，构建产物是 `ui/`。
- `src/app/`：本地后端、主进程扩展和题包读写（纯 Node，可用系统 Node 直接跑）。
- `patches/`：对原版应用文件的补丁，用偏移量和替换文本重建；`patches/base.json` 锁定底稿哈希。
- `scripts/`：构建、同步与质量检查脚本。
- 题包格式见 [pack/SCHEMA.md](../pack/SCHEMA.md)。

## 提交前跑一键质量检查

```bash
./scripts/check-all.sh
```

一条命令依次跑四项，最后给汇总；全部通过退出码 0，有失败项 1，用法/环境错误 2。不联网，不启动服务，不改动工作区。

| 检查 | 做什么 | 通过条件 |
| --- | --- | --- |
| 类型检查 | `frontend/` 下 `vue-tsc --noEmit` | 0 个类型错误 |
| 单元测试 | `node --test scripts/test/*.test.mjs` | 补丁引擎（`scripts/lib/patch.mjs`）与题包格式（`src/app/dist-electron/main/pack/`：zip 往返、清单校验、安装、媒体引用、显示名清理）全部通过 |
| 样式冲突 | `scripts/css-collisions.mjs` 扫 `frontend/src` | 没有「非 scoped 的同名类跨文件互相命中」 |
| 泄密/品牌扫描 | `scripts/scan-content.mjs` 扫 git 跟踪的文件 | 0 处命中 |

常用参数：

```bash
./scripts/check-all.sh -v              # 实时打印每一步完整日志（默认只在失败时打印末尾 30 行）
./scripts/check-all.sh --skip-typecheck
./scripts/check-all.sh --skip-tests
./scripts/check-all.sh --skip-css
./scripts/check-all.sh --skip-scan
```

失败时脚本会保留完整日志并打印目录；通过后临时日志自动删除。

### 各项说明

**样式冲突**：Vue 组件里非 scoped 的 `<style>` 一旦加载就常驻全局，路由又是懒加载的，两个文件写同名类时样式会随访问顺序互相覆盖。脚本的判定口径、豁免条件和已知局限写在 `scripts/css-collisions.mjs` 开头。可以单独跑：

```bash
node scripts/css-collisions.mjs --all    # 额外列出被判为“有意复用”的同名类，供人工复核
node scripts/css-collisions.mjs --json   # 机器可读
```

**泄密/品牌扫描**：词表在 `scripts/scan-rules.json`，结构与内部构建流水线用的词表一致（`secrets` 只登记文件路径，值在运行时读取，不落盘；`rules` 支持 `literals` 的 UTF-8/UTF-16LE 两种编码、大小写与边界，以及 `regex`）。扫描范围是 git 跟踪的文件加上未跟踪但未被忽略的文件，`node_modules/` 与构建产物不在内；词表自身不扫。若本机有密钥/访问码文件，它们的内容会临时加入词条参与匹配，命中只报文件名和行号，不输出内容。新增要拦的字样时改这个文件，并保持与内部词表同步（公开副本不写具体的上游模型名，用通用正则代替）。单独跑：

```bash
node scripts/scan-content.mjs -v
```

### 没有覆盖的部分

- 前端 `*.test.ts`（vitest）与依赖不在公开仓库里，脚本检测到 `frontend/node_modules/.bin/vitest` 和测试文件才跑，否则如实跳过。前端用例在内部工程运行。
- 安装包/`app.asar` 的发布门禁（包内扫描、版本一致性、题库可用性）由内部发布流程负责，不在本仓库范围。

### 加一个单元测试

放到 `scripts/test/*.test.mjs`，用 `node:test` 与 `node:assert/strict`，不引入第三方依赖；`check-all.sh` 会自动收集。需要临时目录时用 `fs.mkdtempSync(os.tmpdir())` 并在 `finally` 里清理。测试文件也会被泄密/品牌扫描，涉及词表字样的用例请用拼接构造，避免文件本身命中。
