#!/usr/bin/env node
// 从“原版解包目录”和“改造版目录”的差异重新生成 patches/ 与 src/app/。
// 用法:
//   node scripts/sync-from-localapp.mjs --orig <原版 app.asar 解包目录> --mod <改造版目录>
//   （也可用环境变量 JFXZ_ORIG_DIR / JFXZ_MOD_DIR）
// 规则:
//   - 两边都有且内容不同的文件 → patches/<相对路径>.json（偏移量与替换文本）
//   - 只在改造版里有的文件     → 原样复制到 src/app/<相对路径>
//   - 只在原版里有的文件       → 记入 patches/base.json 的 deleted
//   - 二进制文件被改           → 报错（不能做成字符串补丁）
// 会先清空 patches/ 与 src/app/ 再重写；src/styles/ 等其他目录不动。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makePatch, sha256 } from "./lib/patch.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, env) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : process.env[env]; };
const ORIG = opt("--orig", "JFXZ_ORIG_DIR"), MOD = opt("--mod", "JFXZ_MOD_DIR");
if (!ORIG || !MOD) { console.error("用法: node scripts/sync-from-localapp.mjs --orig <原版解包目录> --mod <改造版目录>"); process.exit(2); }

const BASE = JSON.parse(fs.readFileSync(path.join(REPO, "patches/base.json"), "utf8"));

function walk(root, skipBuiltFrontend = false) {
  const out = new Map();
  const rec = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      // localapp: 默认界面由公开 frontend/ 源码构建。
      if (skipBuiltFrontend && dir === root && ent.name === "ui") continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) rec(p);
      else if (ent.isFile()) out.set(path.relative(root, p).split(path.sep).join("/"), p);
      else if (ent.isSymbolicLink()) throw new Error(`不支持符号链接: ${p}`);
    }
  };
  rec(root);
  return out;
}

const o = walk(path.resolve(ORIG)), m = walk(path.resolve(MOD), true);
// 原版目录应与 base.json 记录的文件清单一致（防止拿错底稿）
const origListHash = sha256([...o.keys()].sort().map((k) => `${k}\t${sha256(fs.readFileSync(o.get(k)))}`).join("\n"));
if (BASE.origTreeSha256 && BASE.origTreeSha256 !== origListHash) {
  console.error(`原版目录内容与 patches/base.json 记录的不一致（${origListHash.slice(0, 12)}… ≠ ${BASE.origTreeSha256.slice(0, 12)}…）。--orig 需要是 ${BASE.version} 的 app.asar 解包目录。`);
  process.exit(1);
}

const patchDir = path.join(REPO, "patches"), srcApp = path.join(REPO, "src/app");
for (const ent of fs.readdirSync(patchDir)) if (ent !== "base.json") fs.rmSync(path.join(patchDir, ent), { recursive: true, force: true });
fs.rmSync(srcApp, { recursive: true, force: true });
fs.mkdirSync(srcApp, { recursive: true });

const patched = [], added = [], deleted = [];
let nEdits = 0;
for (const [rel, p] of [...m].sort()) {
  const mb = fs.readFileSync(p);
  if (!o.has(rel)) {
    const dst = path.join(srcApp, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, mb);
    added.push(rel);
    continue;
  }
  const ob = fs.readFileSync(o.get(rel));
  if (ob.equals(mb)) continue;
  if (ob.includes(0) || mb.includes(0)) throw new Error(`二进制文件被修改，不能做成字符串补丁: ${rel}`);
  const patch = makePatch(rel, ob, mb);
  nEdits += patch.edits.length;
  const dst = path.join(patchDir, rel + ".json");
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, JSON.stringify(patch, null, 2) + "\n");
  patched.push(rel);
  console.log(`补丁 ${rel}: ${patch.edits.length} 处`);
}
for (const rel of [...o.keys()].sort()) if (!m.has(rel)) deleted.push(rel);

const base = { ...BASE, app: "原版 macOS 应用", origTreeSha256: origListHash, patched, added, deleted,
  modTreeSha256: sha256([...m.keys()].sort().map((k) => `${k}\t${sha256(fs.readFileSync(m.get(k)))}`).join("\n")) };
fs.writeFileSync(path.join(patchDir, "base.json"), JSON.stringify(base, null, 2) + "\n");
console.log(`完成: ${patched.length} 个文件打补丁（共 ${nEdits} 处），新增 ${added.length} 个，删除 ${deleted.length} 个`);
for (const a of added) console.log(`  新增 src/app/${a}`);
