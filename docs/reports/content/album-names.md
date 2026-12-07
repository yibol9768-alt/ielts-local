# 题包专辑名称与来源标签

## 实现

- 主进程读取单专辑题包时，直接用 `manifest.json` 的展示名生成专辑标题，去掉末尾分卷编号。已安装包可以原地使用。相同专辑 ID 的分卷继续合并，下载中心和已启用题包列表可用分卷编号区分单个文件。多专辑包保留各专辑名称，旧导出专辑按其稳定 ID 对应到已发布的展示名。读取逻辑（`localapp/app/dist-electron/main/pack/store.js`） · 共用命名规则（`localapp/app/dist-electron/main/pack/displayNames.js`）
- 分组展示名统一为「题库」。目录和热榜上的「Z家未收录」显示为「增补」。同一规则覆盖专辑副标题、`tagText`、描述、单元目录与卷面标题元数据。实测篇目「新西兰作家」仍按原题名显示。
- CLI 构建和题库服务的按专辑发布、导入旧包发布、按单元拆卷发布，都在写入 JSON 时规范化展示字段，并用写出的字节生成清单哈希。导入发布会检查同 ID、版本和名称的旧包内容。教练读取同一主进程目录，旧诊断缓存随上下文修订失效。构建（`localapp/app/dist-electron/main/pack/format.js`） · 发布（`bankserver/publish.mjs`） · 诊断修订（`localapp/app/dist-electron/main/coach/analysis.js`） · 题包规范（`localapp/pack/SCHEMA.md`）

| 题包清单展示名 | 主进程专辑 `title` | 有分组时的 `groupTitle` |
|---|---|---|
| 听力 · 全年高频 1/9 至 9/9 | 听力 · 全年高频 | 题库 |
| 阅读 · 12 月高频 | 阅读 · 12 月高频 | 题库 |
| 阅读 · 增补 | 阅读 · 增补 | 题库 |
| 写作 · 小作文高频 | 写作 · 小作文高频 | — |

### 前端交接

原先 `frontend/src/lib/format.ts` 的 `albumName()` 只按「阅读」「听力」「写作」匹配开头，会把主进程发来的「阅读 · 12 月高频」再加一个间隔点。由「前端小修 2」处理，本任务未编辑前端源码。最终截图用包含该修正的独立构建，界面显示「阅读 · 12 月高频」和「听力 · 全年高频」。专辑名称的精确断言放在主进程接口上。前端格式化函数（`./frontend/src/lib/format.ts:2`）

## 全量扫描

扫描本机服务目录 69 个题包归档，包含当前 41 个目录包、留存版本和下架包。共检查 4,479 个内容、答案及搜索索引 JSON，也检查了题包清单和下载目录中的展示元数据。以下为原始归档中的来源标签命中，规范化后复扫为零。

| 文件与字段 | 次数 | 处理 |
|---|---:|---|
| `content/catalog/albums.json` 的 `albums[].title` | 16 | D 家前缀 11 次、Z 家前缀或括注 5 次，改为清单对应的专辑名 |
| 同文件的 `albums[].groupTitle` | 17 | 「各家题库集合」改为「题库」 |
| `content/catalog/album-units/<id>.json` 的 `units[].unitLabel.text` | 119 | 「Z家未收录」改为「增补」 |
| `content/catalog/high-frequency.json` 的 `boards[].slots[].list[].unitLabel.text` | 20 | 热榜中的同一标签改为「增补」 |

副标题、`tagText`、题目标题和平台品牌在可见文本中未命中实际来源标签。宽松扫描另发现「各家企业」「各家零售商」「OPOL家庭」等普通题文，以及「北京英国大使馆」的跨词命中。这些按原义保留。旧媒体定位路径和题目 HTML 的 CSS 类名属于内部引用。AI 讲题会提取 HTML 纯文本。

## 前台验证

以下命令从项目根目录运行，均已等到退出码 0。

```bash
for album_file in bankserver/publish.mjs \
  localapp/app/dist-electron/main/pack/{displayNames,format,store}.js \
  localapp/app/dist-electron/main/coach/analysis.js \
  localapp/pack/{cli,test-album-names}.mjs; do
  node --check "$album_file" || exit 1
done

album_ui_dir=$(mktemp -d tmp/album-names-ui.XXXXXXXX)
(
  cd frontend
  systemd-run --user --scope -p MemoryMax=6G npm run build -- \
    --outDir "$album_ui_dir" --emptyOutDir
)
ALBUM_TEST_UI="$album_ui_dir" systemd-run --user --scope -p MemoryMax=6G \
  unshare -rn node localapp/pack/test-album-names.mjs

coach_sqlite="$PWD/linux-run/native/node_modules/better-sqlite3-multiple-ciphers/build/Release/better_sqlite3.node"
systemd-run --user --scope -p MemoryMax=6G env COACH_SQLITE_BINDING="$coach_sqlite" \
  COACH_TEST_DEEPSEEK=0 unshare -rn sh -c 'ip link set lo up &&
  exec ./linux-run/node_modules/electron/dist/electron --no-sandbox --ozone-platform=headless --disable-gpu \
  localapp/app/dist-electron/main/coach/test/integration.mjs'
```

- 构建通过类型检查。CLI、按专辑发布、旧包导入发布和拆卷发布均通过文件哈希验证。发布命令串行加锁，输出到隔离测试目录。
- Electron 通过正常导入接口实装 5 个旧包。倒序安装听力第 2、1 卷，题库合并显示一个 76 篇的专辑。断言盘上题包 JSON 仍是原始归档内容，而目录接口、合并专辑和热榜返回规范化结果。题库两页可见文本均通过来源标签断言。
- 通过正常交卷接口填入 15 条练习记录，诊断生成 9 条典型错题引用。主进程真实发到本地测试网关的 coach 请求包含「阅读 · 增补」「听力 · 全年高频」，逐项按专辑 ID 核对，并断言整份请求没有被清理的标签。网关给截图返回固定文本，验收验证的是应用发出的请求内容。
- 现有教练后端回归输出 `PASS coach backend`，包括 443 道已判题、19 类题型和 Electron IPC。端到端测试（`localapp/pack/test-album-names.mjs`） · 现有教练回归（`localapp/app/dist-electron/main/coach/test/integration.mjs`）

截图均为 Linux Electron 的 1440 × 900 实际界面。阅读题库（`frontend/screens/album-names-library.png`） · 合并后的听力题库（`frontend/screens/album-names-listening.png`） · 强弱项和典型错题（`frontend/screens/album-names-diagnosis.png`）

## 剩余事项

主会话同步仓库并将此次实现纳入后续客户端构建。用户在新版客户端可继续使用已安装题包。
