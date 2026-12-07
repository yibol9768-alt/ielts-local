# 题包发布与回滚

题包随 GitHub Release 的 Assets 分发。软件的「下载中心」读取题库服务的 catalog，按所选题包的版本和校验值下载。每个 `.ieltspack` 资产必须小于 **2 GB（2,000,000,000 字节）**。超限时先按内容拆分为独立题包，为每卷分配各自的 ID 和 catalog 条目。[当前题包 Release](https://github.com/yibol9768-alt/ielts-local/releases/tag/packs-2026-12-07) · [GitHub Release 资产限制](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases#storage-and-bandwidth-quotas)

## 发布与更新

1. 用题库维护工具生成包文件和 `catalog.source.json`。更新已有题包时保留 ID、递增版本号，并生成对应的 `sizeBytes` 和 `sha256`。保留上一版的 catalog 条目及其 Release 或本地包文件，以便回滚。
2. 准备 Node.js 22.12+ 和 GitHub CLI。在 `gh` 中登录有目标仓库 Release 写权限的账户。将 `BANK_ROOT` 指向包含 `catalog.source.json` 和 `packs/<id>/<version>.ieltspack` 的题库目录。未设置时使用当前目录。catalog、题包文件和登录凭据都留在仓库外。
3. 在仓库根目录先预览，再用同一组选项发布。以下命令使用题包 ID `writing-task1`、`writing-task2` 作为示例。发布前审核题包内容及分发权限。GitHub 上的资产可直接公开下载，即使它在 catalog 中标为 `access: "code"`。

   ```sh
   BANK_ROOT="$bank_root" node scripts/publish-packs-github.mjs \
     --tag packs-2026-12-07 --ids writing-task1,writing-task2 --only-public --dry-run

   BANK_ROOT="$bank_root" node scripts/publish-packs-github.mjs \
     --tag packs-2026-12-07 --ids writing-task1,writing-task2 --only-public
   ```

   `--dry-run` 只检查本地 catalog、文件和大小，并打印发布计划。`--ids` 省略时选中 catalog 中的所有题包。`--only-public` 将范围缩小到 `access: "public"`，省略时包含选中范围内的所有访问级别。`--tag` 默认为 `packs-<UTC 日期>`。目标仓库默认为 `yibol9768-alt/ielts-local`，可用 `MIRROR_REPO=OWNER/REPO` 指定另一个公开仓库。

4. 脚本复用指定的 Release，或创建一个新 Release 并将「最新版本」留给应用安装包。每个资产命名为 `<id>-<version>.ieltspack`。脚本通过 GitHub API 校验资产大小和 SHA-256，然后立即原子更新该包的 catalog 条目。同标签重跑会复用名称、大小和 SHA-256 均匹配的资产。遇到同名资产冲突时，检查 Release 或换用新标签。批次部分失败时，已完成的条目会保留，可用原命令重试。更新同一个 catalog 的构建、发布和回滚操作应串行执行。

## catalog 与旧客户端

脚本把 GitHub 资产 API 返回的 `browser_download_url` 写入 `downloadUrl`，并把对应的题包版本写入 `downloadVersion`。地址形式为 `https://github.com/OWNER/REPO/releases/download/TAG/ID-VERSION.ieltspack`。题库服务重新读取 catalog 后，支持 `downloadUrl` 的客户端可直接用它下载。[GitHub Release 资产 API](https://docs.github.com/en/rest/releases/assets)

旧客户端仍访问 `/v1/packs/<id>/<version>.ieltspack`。题库服务在完成原有访问校验后，如果请求版本与 `downloadVersion` 一致，就返回 HTTP `302`，将客户端重定向到 GitHub 资产。没有匹配镜像的版本仍可由题库服务从对应的本地文件提供。

## 回滚上一版

1. 备份当前 `catalog.source.json`。从发布前的备份或该题包的 `previous` 记录取回上一版的版本、大小、SHA-256、题目计数等元数据。仅恢复目标题包的条目，并保留其它题包的更新。
2. 若上一版已发布到 GitHub，在其原 Release 找到对应资产，核对大小和 SHA-256，把该资产的下载地址和上一版版本号一起填入 `downloadUrl`、`downloadVersion`。若上一版只保存在题库服务器，确认上一版包文件仍在 `packs/<id>/<version>.ieltspack`，然后同时删除这两个字段，让服务直接提供该文件。题库构建工具的 `publish --rollback <id>` 会恢复上一版元数据，但可能沿用当前镜像字段。使用它时先在副本操作，并在部署前修正这两个字段。
3. 在同一目录准备修改后的 catalog 文件，完成校验后用重命名原子替换 `catalog.source.json`。服务会自动重新加载。检查 `/v1/catalog` 中目标包的版本、校验值和下载地址，再检查旧下载路径能返回对应的上一版。保留各版本的 Release 资产，已获取旧下载链接的客户端仍可使用。
