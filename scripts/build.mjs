#!/usr/bin/env node
// localapp: 校验用户提供的安装包，打补丁并构建雅思训练的默认前端。
// 用法:
//   node scripts/build.mjs --app <原版 .app 路径>            （读 Contents/Resources/app.asar）
//   node scripts/build.mjs --asar <原版 app.asar 路径>       （同目录下必须有 app.asar.unpacked/）
//   可选: --out <输出目录，默认 build>   --no-pack（只生成 build/app 目录，不打 asar）
// 产出:
//   <out>/app/                         解包 + 补丁 + 默认前端
//   <out>/payload/app.asar(.unpacked)  打好的包
//   <out>/payload/asar-integrity.txt   asar 头部 sha256（写进 Info.plist 的 ElectronAsarIntegrity）
//   <out>/payload/finalize-mac.sh      Mac 上的收尾脚本
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyPatch, sha256, PatchError } from "./lib/patch.mjs";
import { prepareMacRelease } from "./prepare-mac-release.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const die = (msg) => { console.error(`错误: ${msg}`); process.exit(1); };

let asarPath = opt("--asar");
if (opt("--app")) asarPath = path.join(opt("--app"), "Contents/Resources/app.asar");
if (!asarPath) die("用法: node scripts/build.mjs (--app <原版.app> | --asar <原版 app.asar>) [--out build] [--no-pack]");
asarPath = path.resolve(asarPath);
const OUT = path.resolve(opt("--out") || path.join(REPO, "build"));
const BASE = JSON.parse(fs.readFileSync(path.join(REPO, "patches/base.json"), "utf8"));

let asar;
try { asar = await import("@electron/asar"); } catch { die("缺少 @electron/asar，请先在仓库目录执行 npm ci（或 npm install）"); }

// 1. 校验原版
if (!fs.existsSync(asarPath)) die(`找不到 ${asarPath}`);
if (!fs.existsSync(asarPath + ".unpacked")) die(`找不到 ${asarPath}.unpacked/（原版 app.asar 旁边的原生模块目录，要一起提供）`);
const got = sha256(fs.readFileSync(asarPath));
if (got !== BASE.asarSha256) {
  die(`原版版本不匹配。本仓库只支持「${BASE.app}」${BASE.version}（app.asar sha256 ${BASE.asarSha256}），你提供的是 ${got}。`);
}
console.log(`原版 ${BASE.app} ${BASE.version}：app.asar sha256 校验通过`);

// 2. 解包
const APP = path.join(OUT, "app");
fs.rmSync(APP, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
asar.extractAll(asarPath, APP);
console.log(`已解包到 ${APP}`);

// 3. 打补丁
try {
  for (const rel of BASE.patched) {
    const patch = JSON.parse(fs.readFileSync(path.join(REPO, "patches", rel + ".json"), "utf8"));
    const f = path.join(APP, rel);
    if (!fs.existsSync(f)) throw new PatchError(`原版里没有 ${rel}，版本不匹配`);
    fs.writeFileSync(f, applyPatch(fs.readFileSync(f), patch));
    console.log(`  补丁 ${rel}（${patch.edits.length} 处）`);
  }
} catch (e) {
  if (e instanceof PatchError) die(e.message);
  throw e;
}
// 4. 新增文件、删除文件
for (const rel of BASE.added) {
  const src = path.join(REPO, "src/app", rel), dst = path.join(APP, rel);
  if (fs.existsSync(dst)) die(`新增文件 ${rel} 与原版文件重名`);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  console.log(`  新增 ${rel}`);
}
for (const rel of BASE.deleted || []) fs.rmSync(path.join(APP, rel), { force: true });

// 5. 语法检查
for (const rel of [...BASE.patched, ...BASE.added].filter((r) => /\.(m?js|cjs)$/.test(r) && r.startsWith("dist-electron/"))) {
  execFileSync(process.execPath, ["--check", path.join(APP, rel)], { stdio: "inherit" });
}
if (BASE.modTreeSha256) {
  const files = [];
  const rec = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? rec(p) : files.push(path.relative(APP, p).split(path.sep).join("/")); } };
  rec(APP);
  const h = sha256(files.sort().map((k) => `${k}\t${sha256(fs.readFileSync(path.join(APP, k)))}`).join("\n"));
  if (h !== BASE.modTreeSha256) die(`构建结果的文件树哈希与预期不一致（${h.slice(0, 12)}… ≠ ${BASE.modTreeSha256.slice(0, 12)}…）`);
  console.log("构建结果与预期逐文件一致（文件树哈希校验通过）");
}
// localapp: 前端源码是唯一构建输入，生成的 ui/ 随 app.asar 一起安装。
const FRONTEND = path.join(REPO, "frontend");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
if (!fs.existsSync(path.join(FRONTEND, "node_modules", "vite", "package.json"))) {
  execFileSync(npm, ["ci", "--no-audit", "--no-fund"], { cwd: FRONTEND, stdio: "inherit" });
}
const uiOutput = path.join(APP, "ui");
execFileSync(npm, ["run", "build", "--", "--outDir", uiOutput], { cwd: FRONTEND, stdio: "inherit" });
if (!fs.existsSync(path.join(uiOutput, "index.html"))) die("缺少新前端的 ui/index.html");
if (args.includes("--no-pack")) { console.log(`完成（未打包）: ${APP}`); process.exit(0); }
const releaseVersion = prepareMacRelease(APP, path.join(FRONTEND, "package.json"));

// 6. 打 asar（与原版一致：better-sqlite3 整个目录放到 app.asar.unpacked）
const P = path.join(OUT, "payload");
fs.rmSync(P, { recursive: true, force: true });
fs.mkdirSync(P, { recursive: true });
await asar.createPackageWithOptions(APP, path.join(P, "app.asar"), { unpackDir: BASE.unpackDir });
// ElectronAsarIntegrity：asar 头部 JSON 字符串的 sha256
{
  const fd = fs.openSync(path.join(P, "app.asar"), "r");
  const b = Buffer.alloc(16); fs.readSync(fd, b, 0, 16, 0);
  const n = b.readUInt32LE(12); const h = Buffer.alloc(n); fs.readSync(fd, h, 0, n, 16); fs.closeSync(fd);
  fs.writeFileSync(path.join(P, "asar-integrity.txt"), crypto.createHash("sha256").update(h.toString("utf8")).digest("hex"));
}
fs.copyFileSync(path.join(REPO, "scripts/finalize-mac.sh"), path.join(P, "finalize-mac.sh"));
fs.chmodSync(path.join(P, "finalize-mac.sh"), 0o755);
fs.writeFileSync(path.join(P, "release-version.txt"), releaseVersion + "\n");
fs.copyFileSync(path.join(REPO, "assets", "icon-1024.png"), path.join(P, "icon-1024.png"));
console.log(`完成: ${P}`);
console.log(`  asar 头部 sha256 = ${fs.readFileSync(path.join(P, "asar-integrity.txt"), "utf8")}`);
