#!/usr/bin/env node

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs, promisify } from "node:util";

const exec = promisify(execFile);
const maxAssetBytes = 2_000_000_000;
const idPattern = /^(?!.*\.\.)[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const versionPattern = /^\d{1,9}$/;
const root = path.resolve(process.env.BANK_ROOT || ".");
const catalogPath = path.join(root, "catalog.source.json");

const usage = `用法
  BANK_ROOT=<题库目录> node scripts/publish-packs-github.mjs [--dry-run] [--tag <标签>] [--ids <id,id>] [--only-public]

  默认标签为 packs-<UTC 日期>，默认仓库为 yibol9768-alt/ielts-local（可通过 MIRROR_REPO 覆盖）。
  未设置 BANK_ROOT 时使用当前目录。未加 --only-public 时会处理所有选中的题包。`;

function readCatalog() {
  const source = fs.readFileSync(catalogPath, "utf8");
  const catalog = JSON.parse(source);
  if (!Array.isArray(catalog?.packs)) throw new Error("catalog.source.json 的 packs 必须为数组");
  const entries = new Map();
  for (const entry of catalog.packs) {
    if (typeof entry?.id !== "string" || !idPattern.test(entry.id) || entries.has(entry.id)) {
      throw new Error("catalog.source.json 存在无效或重复的题包 ID");
    }
    entries.set(entry.id, entry);
  }
  return { source, catalog, entries };
}

function plan(entries, ids, onlyPublic) {
  const selected = ids ? ids.map((id) => {
    const entry = entries.get(id);
    if (!entry) throw new Error(`catalog 中没有题包 ${id}`);
    return entry;
  }) : [...entries.values()];
  const targets = selected.filter((entry) => !onlyPublic || entry.access === "public");
  if (!targets.length) throw new Error("没有符合条件的题包");

  return targets.map((entry) => {
    const { id, sizeBytes, sha256 } = entry;
    const version = String(entry.version);
    if (!versionPattern.test(version) || typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256)) {
      throw new Error(`${id} 的版本或 SHA-256 无效`);
    }
    const file = path.join(root, "packs", id, `${version}.ieltspack`);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw new Error(`缺少题包文件 packs/${id}/${version}.ieltspack`);
    if (stat.size >= maxAssetBytes) throw new Error(`${id} v${version} 必须小于 2 GB`);
    if (stat.size === 0 || stat.size !== sizeBytes) throw new Error(`${id} v${version} 的文件大小与 catalog 不符`);
    return { entry, version, file, name: `${id}-${version}.ieltspack`, size: stat.size };
  });
}

async function gh(args) {
  const { stdout } = await exec("gh", args, {
    env: { ...process.env, GH_PROMPT_DISABLED: "1" },
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

async function api(endpoint, ...args) {
  return JSON.parse(await gh(["api", "--hostname", "github.com", endpoint, ...args]));
}

async function getRelease(repo, tag) {
  const endpoint = `repos/${repo}/releases/tags/${encodeURIComponent(tag)}`;
  let release;
  try {
    release = await api(endpoint);
  } catch (error) {
    if (!/\(HTTP 404\)/.test(error.stderr ?? "")) throw error;
    await gh(["release", "create", tag, "--repo", `github.com/${repo}`, "--latest=false",
      "--title", `题库分卷 ${tag}`, "--notes", "雅思训练题包供应用内「下载中心」下载。"]);
    release = await api(endpoint);
  }
  if (release.draft) throw new Error(`Release ${tag} 是草稿，公开下载需要已发布的 Release`);
  return release;
}

async function listAssets(repo, release) {
  const pages = await api(`repos/${repo}/releases/${release.id}/assets?per_page=100`, "--paginate", "--slurp");
  return new Map(pages.flat().map((asset) => [asset.name, asset]));
}

async function uploadAsset(repo, tag, target) {
  // gh 使用文件的 basename 作为资产名。硬链接让上传使用正确名称，且无需复制题包。
  const stage = fs.mkdtempSync(path.join(path.dirname(target.file), ".github-upload-"));
  try {
    const assetFile = path.join(stage, target.name);
    fs.linkSync(fs.realpathSync(target.file), assetFile);
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(assetFile)) hash.update(chunk);
    if (hash.digest("hex") !== target.entry.sha256.toLowerCase()) {
      throw new Error("本地文件的 SHA-256 与 catalog 不符");
    }
    await gh(["release", "upload", tag, assetFile, "--repo", `github.com/${repo}`]);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function saveDownload(target, url) {
  const { entry, version } = target;
  const lock = path.join(root, ".publish-packs-github.lock");
  try {
    fs.mkdirSync(lock);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error("题包发布脚本正在写入 catalog，请稍后重试");
    throw error;
  }
  try {
    const { source, catalog, entries } = readCatalog();
    const current = entries.get(entry.id);
    if (!current || String(current.version) !== version || current.access !== entry.access ||
        current.sizeBytes !== entry.sizeBytes || current.sha256 !== entry.sha256) {
      throw new Error("catalog 中的题包已变更，请重新生成发布计划");
    }
    if (current.downloadUrl === url && current.downloadVersion === version) return;
    if (current.downloadUrl !== entry.downloadUrl || current.downloadVersion !== entry.downloadVersion) {
      throw new Error("catalog 中的下载地址已变更，请重新生成发布计划");
    }

    current.downloadUrl = url;
    current.downloadVersion = version;
    const staged = path.join(lock, "catalog.json");
    fs.writeFileSync(staged, JSON.stringify(catalog, null, 2) + "\n", {
      mode: fs.statSync(catalogPath).mode & 0o777,
    });
    if (fs.readFileSync(catalogPath, "utf8") !== source) throw new Error("catalog 正在更新，请重跑发布命令");
    fs.renameSync(staged, catalogPath);
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

async function main() {
  const { values: options } = parseArgs({ options: {
    help: { type: "boolean", short: "h" },
    "dry-run": { type: "boolean" },
    tag: { type: "string" },
    ids: { type: "string" },
    "only-public": { type: "boolean" },
  } });
  if (options.help) {
    console.log(usage);
    return;
  }

  const tag = options.tag ?? `packs-${new Date().toISOString().slice(0, 10)}`;
  if (!idPattern.test(tag) || tag.endsWith(".") || tag.endsWith(".lock")) throw new Error("无效的 --tag");
  const ids = options.ids?.split(",").map((id) => id.trim());
  if (ids && (ids.some((id) => !idPattern.test(id)) || new Set(ids).size !== ids.length)) {
    throw new Error("--ids 必须是逗号分隔且互不重复的题包 ID");
  }
  const requestedRepo = process.env.MIRROR_REPO || "yibol9768-alt/ielts-local";
  if (!/^[\w-]+\/[\w.-]+$/.test(requestedRepo)) throw new Error("MIRROR_REPO 必须采用 OWNER/REPO 格式");

  const targets = plan(readCatalog().entries, ids, options["only-public"]);
  console.log(`${requestedRepo} · ${tag} · ${targets.length} 个题包`);
  for (const { entry, name, size } of targets) console.log(`  ${name}  ${size} 字节  [${entry.access}]`);
  if (options["dry-run"]) return;

  const repository = await api(`repos/${requestedRepo}`);
  if (repository.visibility !== "public") throw new Error("目标仓库必须公开，客户端才能直接下载题包");
  const repo = repository.full_name;
  const release = await getRelease(repo, tag);
  let assets = await listAssets(repo, release);
  let failed = 0;
  for (const target of targets) {
    try {
      const existing = assets.has(target.name);
      if (!existing) {
        await uploadAsset(repo, tag, target);
        assets = await listAssets(repo, release);
      }
      const asset = assets.get(target.name);
      const expectedUrl = `https://github.com/${repo}/releases/download/${tag}/${target.name}`;
      if (asset?.state !== "uploaded" || asset.size !== target.size ||
          asset.digest !== `sha256:${target.entry.sha256.toLowerCase()}` || asset.browser_download_url !== expectedUrl) {
        throw new Error("GitHub 资产的状态、大小、SHA-256 或下载地址不符，请检查 Release 或换用新标签");
      }
      saveDownload(target, asset.browser_download_url);
      console.log(`✓ ${target.name} 已${existing ? "复用" : "上传"}，catalog 已同步`);
    } catch (error) {
      failed++;
      console.error(`✗ ${target.name}：${error.stderr?.trim() || error.message}`);
    }
  }
  console.log(`${targets.length - failed}/${targets.length} 个题包已同步到 catalog`);
  if (failed) process.exitCode = 2;
}

try {
  await main();
} catch (error) {
  console.error(error.stderr?.trim() || error.message);
  process.exitCode = 1;
}
