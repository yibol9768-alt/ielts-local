#!/usr/bin/env node
// 公开仓库内容检查：按词表扫描仓库里的泄密与品牌残留（被 git 忽略的构建产物不在范围内）。
//
// 用法：
//   node scripts/scan-content.mjs [--rules <词表>] [-v]
//
// 词表默认 scripts/scan-rules.json（localapp/scripts/scan-rules.json 的公开副本），
// 结构与 localapp 的一致：secrets 只登记文件路径，rules 支持 literals（含 utf8/utf16le 两种编码、
// 大小写与边界）和 regex。若本机存在密钥/访问码文件，会把它们的值也作为词条参与扫描，
// 值只在内存里用于匹配，绝不打印。
//
// 扫描范围：git 跟踪的文件 + 未跟踪但未被忽略的文件；词表自身不扫（它按定义含有要拦的词）。
// 退出码：0 无命中，1 有命中，2 参数或词表错误。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_RULES = path.join(SCRIPT_DIR, "scan-rules.json");
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_PRINT = 200;

// 词表自身含有要拦的字样，必须排除（否则永远命中自己）。
const EXCLUDED = new Set([path.join("scripts", "scan-rules.json")]);

const argv = process.argv.slice(2);
const opts = { rules: DEFAULT_RULES, verbose: false };
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  const value = () => {
    const next = argv[++i];
    if (next === undefined) throw new Error(`选项 ${arg} 缺少取值`);
    return next;
  };
  if (arg === "-h" || arg === "--help") {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 14).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
    process.exit(0);
  } else if (arg === "--rules") opts.rules = path.resolve(value());
  else if (arg === "-v" || arg === "--verbose") opts.verbose = true;
  else if (arg.startsWith("-")) throw new Error(`未知选项 ${arg}`);
  else throw new Error(`多余的参数 ${arg}`);
}

// ---------------------------------------------------------------- 词表

function expandHome(file) {
  return file.startsWith("~") ? path.join(os.homedir(), file.slice(1)) : path.resolve(file);
}

/** 与 localapp/scripts/scan-rules.json 相同的结构；也兼容旧的扁平格式 {"名称": "正则"}。 */
function loadRules(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  const entries = [];
  const secretSpecs = [];
  if (Array.isArray(parsed.rules)) {
    for (const rule of parsed.rules) {
      for (const source of rule.regex ?? []) entries.push({ label: rule.label, re: new RegExp(source, "gi") });
      for (const literal of rule.literals ?? []) {
        for (const encoding of rule.encodings ?? ["utf8"]) {
          entries.push({
            label: rule.label,
            needle: Buffer.from(literal, encoding),
            ignoreCase: rule.ignoreCase !== false,
            boundary: rule.boundary ?? null,
            encoding,
          });
        }
      }
    }
    secretSpecs.push(...(parsed.secrets ?? []));
  } else {
    for (const [label, source] of Object.entries(parsed)) entries.push({ label, re: new RegExp(source, "gi") });
  }
  return { entries, secretSpecs };
}

// ---------------------------------------------------------------- 敏感值

function resolveKeyFile() {
  const config = path.join(os.homedir(), ".config", "opencode", "opencode.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(config, "utf8"));
    const reference = parsed?.provider?.h20?.options?.apiKey;
    const match = typeof reference === "string" ? /^\{file:(.+)\}$/.exec(reference) : null;
    if (!match) return null;
    return path.resolve(path.dirname(config), expandHome(match[1]));
  } catch {
    return null;
  }
}

function secretEntries(specs, notes) {
  const entries = [];
  for (const spec of specs) {
    const file = spec.kind === "opencode-api-key" ? resolveKeyFile() : expandHome(spec.file);
    if (!file) {
      notes.push(`${spec.label}：未登记文件，跳过`);
      continue;
    }
    let value;
    try {
      value = fs.readFileSync(file, "utf8").trim();
    } catch (error) {
      notes.push(`${spec.label}：未找到 ${file}（${error.code || error.message}），跳过`);
      continue;
    }
    if (!value) {
      notes.push(`${spec.label}：${file} 为空，跳过`);
      continue;
    }
    for (const encoding of spec.encodings ?? ["utf8"]) {
      entries.push({
        label: `${spec.label}泄露`,
        needle: Buffer.from(value, encoding),
        ignoreCase: false,
        boundary: spec.boundary ?? null,
        encoding,
      });
    }
  }
  return entries;
}

// ---------------------------------------------------------------- 匹配

function asciiLower(buffer) {
  const out = Buffer.allocUnsafe(buffer.length);
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    out[i] = byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte;
  }
  return out;
}

function byteClass(kind) {
  if (kind === "digits") return (byte) => byte >= 0x30 && byte <= 0x39;
  return (byte) =>
    (byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x5a) || (byte >= 0x61 && byte <= 0x7a);
}

function isBounded(buffer, at, length, kind) {
  const test = byteClass(kind);
  const before = at > 0 ? buffer[at - 1] : null;
  const after = at + length < buffer.length ? buffer[at + length] : null;
  return (before === null || !test(before)) && (after === null || !test(after));
}

function scanBuffer(buffer, entries) {
  const found = [];
  let lower = null;
  for (const rule of entries) {
    if (rule.re) {
      // latin1 视图保证字符下标 = 字节偏移
      const text = buffer.toString("latin1");
      rule.re.lastIndex = 0;
      let match;
      while ((match = rule.re.exec(text)) !== null) {
        found.push({ label: rule.label, offset: match.index, encoding: "utf8" });
        if (match[0].length === 0) rule.re.lastIndex += 1;
      }
      continue;
    }
    let haystack = buffer;
    let needle = rule.needle;
    if (rule.ignoreCase) {
      if (!lower) lower = asciiLower(buffer);
      haystack = lower;
      needle = asciiLower(rule.needle);
    }
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
      if (!rule.boundary || isBounded(buffer, at, needle.length, rule.boundary)) {
        found.push({ label: rule.label, offset: at, encoding: rule.encoding });
      }
    }
  }
  const seen = new Set();
  return found.filter((hit) => {
    const key = `${hit.label}@${hit.offset}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const lineStarts = (buffer) => {
  const starts = [0];
  for (let i = 0; i < buffer.length; i += 1) if (buffer[i] === 10) starts.push(i + 1);
  return starts;
};

function lineAt(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

// ---------------------------------------------------------------- 文件清单

function gitFiles() {
  const result = spawnSync("git", ["-C", REPO, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) return null;
  return result.stdout
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

function walkFiles(dir, prefix = "", out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walkFiles(path.join(dir, entry.name), rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function collectFiles() {
  const listed = gitFiles();
  const files = (listed ?? walkFiles(REPO)).filter((rel) => {
    if (EXCLUDED.has(rel)) return false;
    if (rel.split("/").includes("node_modules")) return false;
    if (rel.startsWith(".git/")) return false;
    return fs.existsSync(path.join(REPO, rel));
  });
  return { files: files.sort(), source: listed ? "git ls-files" : "目录遍历（未找到 git）" };
}

// ---------------------------------------------------------------- 主流程

let rules;
try {
  rules = loadRules(opts.rules);
} catch (error) {
  console.error(`读取词表失败：${opts.rules}（${error.message}）`);
  process.exit(2);
}

const notes = [];
const entries = [...rules.entries, ...secretEntries(rules.secretSpecs, notes)];
if (!entries.length) {
  console.error(`词表里没有可用的规则：${opts.rules}`);
  process.exit(2);
}

const { files, source } = collectFiles();
console.log(`内容检查：${REPO}`);
console.log(`  词表：${path.relative(REPO, opts.rules)}（${rules.entries.length} 条固定规则${entries.length > rules.entries.length ? ` + ${entries.length - rules.entries.length} 条敏感值` : ""}）`);
console.log(`  范围：${source}，${files.length} 个文件`);
for (const note of notes) console.log(`  提示：${note}`);

const hits = [];
let skipped = 0;
for (const rel of files) {
  const abs = path.join(REPO, rel);
  let stat;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    continue;
  }
  if (!stat.isFile() || stat.size === 0) continue;
  if (stat.size > MAX_FILE_BYTES) {
    skipped += 1;
    continue;
  }
  const buffer = fs.readFileSync(abs);
  const found = scanBuffer(buffer, entries);
  if (!found.length) continue;
  const starts = lineStarts(buffer);
  for (const hit of found) {
    hits.push({ file: rel, line: lineAt(starts, hit.offset), offset: hit.offset, label: hit.label, encoding: hit.encoding });
  }
  if (opts.verbose) console.log(`  ${rel}：${found.length} 处命中`);
}

if (skipped) console.log(`  跳过 ${skipped} 个超过 ${MAX_FILE_BYTES >> 20} MB 的文件`);

if (!hits.length) {
  console.log("\n结果：0 处命中。");
  process.exit(0);
}

hits.sort((a, b) => a.file.localeCompare(b.file) || a.offset - b.offset);
const byLabel = new Map();
for (const hit of hits) byLabel.set(hit.label, (byLabel.get(hit.label) ?? 0) + 1);
console.log(`\n命中 ${hits.length} 处（${[...byLabel].map(([label, n]) => `${label} ${n}`).join("，")}）：`);
for (const hit of hits.slice(0, MAX_PRINT)) {
  const where = hit.encoding === "utf8" ? `${hit.file}:${hit.line}` : `${hit.file}@字节 ${hit.offset}（UTF-16LE）`;
  console.log(`  ${where}  ${hit.label}`);
}
if (hits.length > MAX_PRINT) console.log(`  …… 另 ${hits.length - MAX_PRINT} 处未列出`);
console.log("\n结果：发现泄密/品牌残留，需清理后再提交。");
process.exit(1);
