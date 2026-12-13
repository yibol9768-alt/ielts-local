# 本地后端 · 已安装题包接口（`/local/*`）

状态：2026-12-07。实现：`dist-electron/main/localBackend.js`（路由）、`dist-electron/main/pack/store.js`（`PackStore`）。
这里的接口是本应用自己的，不在原版线上 API 里；地址是 `http://127.0.0.1:28080`（端口可用 `XXGG_LOCAL_PORT` 改）。

本地后端的请求校验见 `localAccess.js`：Host 必须是 `127.0.0.1`/`localhost:<端口>`；应用页面发出的请求由主进程自动加
`X-IELTS-Local-Token`（令牌每次启动随机，不进渲染层 JS）。独立脚本验收时用 `TRAINER_LOCAL_TOKEN_FILE` 让主进程把令牌写到 0600 文件。
所有响应都是 `{ code, data, msg }`，下面的 `data` 只写内容部分。

## GET /local/packs

已安装题包列表 + 当前内容来源。离线也能用，不请求题库服务。

```jsonc
{
  "packs": [ InstalledPack, … ],        // 注册表里的全部题包（含已停用的），按安装顺序
  "active": { "kind": "packs", "packs": ["writing-task2", "reading-dec-high"] }
              // 没有任何启用的题包时是 { "kind": "replay" }（退回随包数据回放）
}
```

`InstalledPack`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `packId` | string | 题包 id，也是 `userData/packs/<packId>/` 目录名 |
| `name` | string | 显示名（已按展示规则清洗） |
| `version` | string | 包自身版本；同 `packId` 再次导入即覆盖升级 |
| `author` / `description` | string? | 清单里的作者/说明（有才返回） |
| `createdAt` | string | 打包时间（ISO 8601） |
| `installedAt` | string | 本机安装时间（ISO 8601） |
| `enabled` | boolean | 是否启用；停用的包内容不参与合并 |
| **`installedBytes`** | number | **安装后在磁盘上的实际占用**：`userData/packs/<packId>/` 下所有普通文件的字节数之和（解压后的内容 + manifest.json，不含文件系统块开销，不跟随符号链接）。目录不存在时为 `0` |
| **`counts`** | object | **内容量**，取自包内 `manifest.json` 的 `counts`：阅读/听力包看 `units`（套卷面）与 `questions`（题数），写作看 `writingUnits`，口语看 `speakingTopics`，词书看 `vocabEntries`/`vocabExamples`，另有 `albums`、`translations`、`answers`、`spellingUnits`、`mediaFiles`、`mediaMissing` 等。不同包类型的字段不同；只保留非负整数，清单里没有时是 `{}` |
| `mediaBytes` | number | 清单里记录的媒体总字节（压缩包内媒体原大小，不是磁盘占用） |
| `fileCount` | number | 清单里的文件数 |
| `source` | object? | `{ kind, exportedAt, sourceBase, albums }`，来源信息 |
| `importedFrom` | string? | 导入时的文件名 |
| `dirExists` | boolean | `userData/packs/<packId>/manifest.json` 是否还在（手工删过目录时为 false，此时 `installedBytes` 为 0） |

### 缓存规则（旧包首次读取）

`installedBytes` 需要遍历题包目录，`counts` 需要读清单。为了不在每次打开下载中心/设置时重复计算：

- 新装或升级时（`POST /local/packs/import`、下载中心安装）在安装完成后立即算好，写进注册表 `userData/packs/registry.json` 的对应条目；
- 升级前装的老包，注册表条目里没有这两个字段，**第一次调用本接口时**按目录/清单补齐并写回注册表，之后直接读缓存；
- 缓存只在导入/升级（覆盖条目）时刷新；手工改动已安装目录里的文件不会让大小自动变化，重新导入同一个包即可得到新值。

对前端：离线时下载中心/设置里的本机题包大小请用 `installedBytes`（`mediaBytes` 为 0 的纯 JSON 包也有正确大小），
内容量用 `counts`。

## POST /local/packs/import

```jsonc
// 请求；path 只能是主进程经系统文件对话框刚选出的文件（trainer:pick-pack-file 登记，一次有效）
{ "path": "/abs/x.ieltspack" }
// 返回
{ "pack": InstalledPack, "active": { … } }   // pack 与列表里的条目同形（dirExists 为 true）
```

串行执行；先解到临时目录逐个核对 `size`/`sha256`，全部通过才换入 `packsDir/<packId>/`，同 `packId` 覆盖升级（保留原来的 `enabled`）。

## PUT|PATCH /local/packs/{id}

```jsonc
{ "enabled": false }
// 返回 { "pack": InstalledPack, "active": { … } }；没有这个包时 { code: "40404" }
```

## DELETE /local/packs/{id}

删除注册表条目和 `packsDir/<packId>/` 目录。返回 `{ "removed": "<id>", "active": { … } }`。

## 测试

```
cd localapp/app
node --test dist-electron/main/pack/test/store.test.mjs   # installedBytes / counts / 旧包缓存
```
