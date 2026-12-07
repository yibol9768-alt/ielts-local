# 题库服务备份与恢复（BACKUP.md）

最后更新：2026-12-07

## 1. 备份什么

每天新加坡时间 **04:00** 对 `./bankserver/` 下的运行数据做增量快照：

| 源路径（相对 bankserver/） | 内容 | 约体积 |
| --- | --- | --- |
| `packs/` | 全部题包 `*.ieltspack`（含各版本） | 11 GB |
| `catalog.source.json`、`catalog*.json` | 题目目录（`/v1/catalog` 的数据源） | 55 KB |
| `app/latest*.json` | 客户端更新清单（mac / win） | 3 KB |
| `grader/data/` | 写作评分数据（锚点、索引、测试集、模型等），目录 700 / 文件 600 | 2.2 GB |

不含：`app/*.dmg`、`app/*.exe` 安装包（GitHub Releases 有正式副本，且体积大）、源码、日志。

备份目标：`agent-large/ielts-bank-backup/`

```
agent-large/ielts-bank-backup/
├── daily/
│   ├── 2026-12-07/       # 当天快照，路径结构与 bankserver/ 一致
│   ├── 2026-12-08/
│   └── …                 # 只保留最近 7 天
├── latest -> daily/2026-12-08
├── logs/backup.log       # 追加日志（超过 10 MB 自动轮转为 .1）
├── LAST_RUN.json         # 最近一次运行摘要（文件数/字节数/体积）
├── .backup.lock          # 防并发锁
└── ops 脚本在 bankserver/ops/backup.sh
```

快照采用 `rsync --link-dest`：没变化的文件与前一天是**同一个 inode（硬链接）**，不额外占空间。所以每天新增占用≈当天变化的题包，7 份快照的物理占用≈1 份 + 每天增量（当前约 14 GB）。

## 2. 自动化

| 项目 | 位置 |
| --- | --- |
| 备份脚本 | `./bankserver/ops/backup.sh` |
| systemd 服务 | `~/.config/systemd/user/ielts-bank-backup.service` |
| systemd 定时器 | `~/.config/systemd/user/ielts-bank-backup.timer`（`OnCalendar=*-*-* 04:00:00 Asia/Singapore`，`Persistent=true`：关机错过的运行开机后补跑） |

查看状态与下次运行时间：

```bash
systemctl --user list-timers ielts-bank-backup.timer
systemctl --user status ielts-bank-backup.service
journalctl --user -u ielts-bank-backup.service -n 50 --no-pager
tail -n 50 agent-large/ielts-bank-backup/logs/backup.log
cat agent-large/ielts-bank-backup/LAST_RUN.json
```

手动立即备份（前台执行，约 1–2 分钟）：

```bash
./bankserver/ops/backup.sh
# 只看计划：ops/backup.sh --dry-run
# 跳过抽样 sha256（不推荐）：ops/backup.sh --no-verify
```

同日重跑会**替换当天快照**（用当天旧快照做 `--link-dest`，只补差异），不会产生第二份。

暂停 / 恢复定时备份：

```bash
systemctl --user stop ielts-bank-backup.timer      # 停定时（不影响手动运行）
systemctl --user disable ielts-bank-backup.timer   # 取消开机启用
systemctl --user enable --now ielts-bank-backup.timer   # 重新启用
```

脚本运行时会占用发布锁 `bankserver/.work/publish.lock`（最长等 10 分钟），保证快照与 catalog 一致；备份期间执行 `publish.mjs` 会提示「发布锁不可用」，等备份结束重试即可。04:00 一般没有发布。

### 备份会自检

每次运行结束前校验并写日志：

1. `packs/` + `grader/data/` 的文件数与总字节数，源和快照必须完全一致；
2. 随机抽 5 个 `*.ieltspack` 做逐字节 `cmp`（等价 sha256 一致）并打印摘要；
3. `grader/data/` 目录权限修正为 700；
4. 清理超过 7 天的旧快照。

任一步失败脚本返回非 0，systemd 记为 failed，日志里能看到原因。

## 3. 恢复步骤

先停服务，避免恢复过程中被写入：

```bash
systemctl --user stop bankserver.service
```

### 3.1 整目录恢复到原位置（最常用）

```bash
SNAP=agent-large/ielts-bank-backup/daily/2026-12-07      # 选一份快照
BANK=./bankserver

# 1) 先把现状挪开（不要直接删）
mv "$BANK/packs" "$BANK/packs.broken-$(date +%Y%m%d-%H%M)"
mv "$BANK/grader/data" "$BANK/grader/data.broken-$(date +%Y%m%d-%H%M)"
cp -a "$BANK/catalog.source.json" "$BANK/catalog.source.json.broken-$(date +%Y%m%d-%H%M)" 2>/dev/null || true
cp -a "$BANK/app/latest.json" "$BANK/app/latest.json.broken-$(date +%Y%m%d-%H%M)" 2>/dev/null || true

# 2) 从快照复制回来（-a 保留权限，grader/data 仍是 700）
cp -a "$SNAP/packs" "$BANK/packs"
cp -a "$SNAP/grader/data" "$BANK/grader/data"
cp -a "$SNAP/catalog.source.json" "$BANK/catalog.source.json"
cp -a "$SNAP/app/latest.json" "$BANK/app/latest.json"
cp -a "$SNAP/app/latest-win-x64.json" "$BANK/app/latest-win-x64.json"

# 3) 权限复核（grader/data 必须 700，文件 600）
chmod 700 "$BANK/grader/data"
find "$BANK/grader/data" -type f -exec chmod 600 {} +

# 4) 启动并验证
systemctl --user start bankserver.service
curl -fsS http://127.0.0.1:18780/healthz   # 端口以实际配置为准；返回 ok 即恢复
```

> 用 `cp -a` 而不是 `mv`：快照里的文件可能与其它天的快照是硬链接，移动会破坏历史快照；复制则完全安全。

### 3.2 只恢复单个题包

```bash
SNAP=agent-large/ielts-bank-backup/daily/2026-12-07
cp -a "$SNAP/packs/speaking-part1/2.ieltspack" \
      ./bankserver/packs/speaking-part1/2.ieltspack
# catalog.source.json 里的 version/sha256 必须与该文件对应；如需回滚版本用：
#   flock ./bankserver/.publish.lock node bankserver/publish.mjs --rollback <packId>
```

### 3.3 只恢复写作评分数据

```bash
SNAP=agent-large/ielts-bank-backup/daily/2026-12-07
systemctl --user stop bankserver.service
mv ./bankserver/grader/data ./bankserver/grader/data.broken-$(date +%Y%m%d-%H%M)
cp -a "$SNAP/grader/data" ./bankserver/grader/data
chmod 700 ./bankserver/grader/data
systemctl --user start bankserver.service
```

### 3.4 恢复到另一台/另一个目录做演练

```bash
rsync -a agent-large/ielts-bank-backup/latest/ tmp/opencode/restore-test/
```

恢复后可用 `publish.mjs --list` 或 GET `/v1/catalog` 检查目录条目数与题包文件是否一一对应。

## 4. 容量与保留

- 保留最近 **7 份按日快照**，第 8 份生成时自动删除最旧一份。
- 首次全量约 14 GB；之后每天只增加变化的题包（单包约 340 MB），7 天合计通常 < 20 GB。
- `/data` 当前剩余 600+ GB，空间充足。
- 写入前按要求跑了容量检查：`python3 AgentStorage/tools/check-large-write.py agent-large/ielts-bank-backup 20000000000` → Approved，剩余 628.61 GiB。

## 5. 已知限制

- 备份只覆盖上述运行数据；**访问码、密钥不在备份里**（分别放在 `~/.config/jfxz/bank-access-code` 与 `~/.config/opencode/opencode.json` 指向的文件，需另行保管）。
- 备份与题库服务在同一台机器、同一块 `/data` 盘；磁盘整机损坏时仍会同时丢失。如需异地副本，可另行用 `rclone` 同步 `agent-large/ielts-bank-backup/latest/` 到云盘（本任务未配置）。
- 快照按天，最坏情况丢失 24 小时内新发布的题包（源数据可从 `packs/` 重建发布，或用 publish 重新发布）。
- 若 04:00 正在发布，备份会等发布锁最多 10 分钟然后继续；日志里会记录 WARNING。
