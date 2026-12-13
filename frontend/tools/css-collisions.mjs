#!/usr/bin/env node
// 全局样式冲突检查（briefs/css-collision.md）。`npm run check:css` 调用，有冲突时退出码 1。
//
// 背景：Vue 组件里非 scoped 的 <style> 一旦加载就常驻全局。路由是分包懒加载的，用户进过某页后那一页的 CSS 才生效，
// 所以两个文件各写一套同名类时，样式会随访问顺序互相覆盖（例：单词页的裸 .ring 把「今天」页的进度环转了 -90°）。
//
// 判定（以文件为单位）：
//   U(F) = 文件 F 所有选择器里出现过的类（近似 F 的元素会带哪些类）。
//   文件 A 的一条非 scoped 规则 R，若 R 要求的全部类都 ⊆ U(B)（B≠A），R 就可能命中 B 的元素。
//   以下情况视为“有意复用”，不算冲突：
//     · A 是共享文件（base.css / tokens.css）：它们就是全局组件库（按钮、卡片、输入框……），本来就要命中所有页面；
//       但别的文件再写一个能命中 base.css 元素的同名规则（等于改全局通用类），仍算冲突。
//     · B 只是在定制 A 的元素：B 里含这个类的规则都带了 A 不认识的类（不会反过来命中 A），并且
//       A 是常驻样式（main.ts 引入的全局 CSS、App 外壳组件，加载顺序固定），或除 A 外没有别的模板渲染这个类
//       （元素来自 A 这个子组件，例如 MiniAudio 的 .mini-audio 被口语页加父级定制）。
//     · 规则里带了只有 A 自己模板才渲染的类（如 .aichat .composer），它只能命中 A 的元素。
//   其余都算冲突。scoped 的 <style> 只当“受害方”（它的规则带 data-v 属性，漏不出去）。
// 用法：node tools/css-collisions.mjs [--all] [--json]
//   --all  额外列出“多文件同名但判为有意复用”的类，供人工复核。
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// CSS_SRC=<目录> 可改扫描目录（自测用）
const ROOT = process.env.CSS_SRC || fileURLToPath(new URL("../src", import.meta.url));
const args = new Set(process.argv.slice(2));

// 有意共享的文件：它们里面的裸类就是全局组件库。
const SHARED_FILES = new Set(["styles/base.css", "styles/tokens.css"]);

// 逐条豁免：键为 "类名@被命中的文件"，值为理由。只放人工确认过不会串样式的。
// （base.css 全局 no-drag 列表只写 -webkit-app-region，解析时已自动跳过，不用列在这里。）
const ALLOW = {
  "ic@styles/base.css": "exam.css 的 .timer > .ic 只作用于考试计时胶囊；base.css 里的 .timer 只出现在 .drag :is(…) 的 no-drag 列表，并不渲染计时器",
};

// 不归本任务改的文件（口语改版任务在改），只报告不修。
const FROZEN = new Set([
  "views/SpeakingView.vue", "views/SpeakingTopic.vue", "views/SpeakingPractice.vue",
  "lib/speakpack.ts", "styles/speaking.css",
]);
const isFrozen = (f) => FROZEN.has(f) || f.startsWith("components/speaking/");

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(css|vue)$/.test(n)) out.push(p);
  }
  return out;
}

// 取出 .vue 里的 <style> 块（scoped 标记、起始行号）
function styleBlocks(file, text) {
  if (file.endsWith(".css")) return [{ css: text, scoped: false, line0: 1 }];
  const out = [];
  const re = /<style\b([^>]*)>([\s\S]*?)<\/style>/g;
  let m;
  while ((m = re.exec(text))) {
    const line0 = text.slice(0, m.index).split("\n").length;
    out.push({ css: m[2], scoped: /\bscoped\b/.test(m[1]) || /\bmodule\b/.test(m[1]), line0 });
  }
  return out;
}

// 极简 CSS 解析：返回 [{selector, line}]，跳过 @keyframes 内部、@font-face 等；支持 @media/@supports/@container 嵌套和原生嵌套（& / 后代）。
function rules(css, line0) {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  const out = [];
  const stack = []; // {kind:'at'|'rule'|'skip', sel}
  let buf = "", bufLine = line0, line = line0, quote = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\n") line++;
    if (quote) { buf += ch; if (ch === quote && src[i - 1] !== "\\") quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === "{") {
      const pre = buf.trim(); buf = "";
      const parentSkip = stack.some((s) => s.kind === "skip");
      if (pre.startsWith("@")) {
        const kind = /^@(media|supports|container|layer|document)\b/.test(pre) ? "at" : "skip";
        stack.push({ kind });
      } else if (parentSkip) {
        stack.push({ kind: "skip" });
      } else {
        const parent = [...stack].reverse().find((s) => s.kind === "rule");
        const sels = splitTop(pre, ",").map((s) => s.trim()).filter(Boolean);
        const full = parent
          ? sels.flatMap((s) => parent.sels.map((p) => (s.includes("&") ? s.replace(/&/g, p) : `${p} ${s}`)))
          : sels;
        const entry = { kind: "rule", sels: full, decl: "", outs: [] };
        stack.push(entry);
        for (const s of full) { const o = { selector: s, line: bufLine }; out.push(o); entry.outs.push(o); }
      }
      continue;
    }
    if (ch === "}") {
      const top = stack.pop();
      // 只有 -webkit-app-region 的规则（base.css 的全局 no-drag 列表）不改外观，不算“定义”
      if (top?.kind === "rule") { const props = [...(top.decl + buf).matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]); if (props.length && props.every((x) => x === "-webkit-app-region")) for (const o of top.outs) o.nostyle = true; }
      buf = ""; continue;
    }
    if (ch === ";") { const top = stack[stack.length - 1]; if (top?.kind === "rule") top.decl += buf + ";"; buf = ""; continue; }
    if (!buf.trim() && /\S/.test(ch)) bufLine = line;
    buf += ch;
  }
  return out;
}

function splitTop(s, sep) {
  const out = []; let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (depth === 0 && ch === sep) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

// :is()/:where() 是“任选其一”，展开成多条选择器分别处理
function expandIs(sel) {
  const m = /:(is|where)\(/.exec(sel);
  if (!m) return [sel];
  let i = m.index + m[0].length, d = 1;
  while (i < sel.length && d) { if (sel[i] === "(") d++; else if (sel[i] === ")") d--; i++; }
  const inner = sel.slice(m.index + m[0].length, i - 1);
  return splitTop(inner, ",").flatMap((alt) => expandIs(sel.slice(0, m.index) + alt.trim() + sel.slice(i)));
}
// 选择器拆成复合段（按后代/子/兄弟组合符）；:deep()/:global()/:is()/:where() 展开，:not()/:has() 去掉（不构成“定义”）。
function compounds(sel) {
  let s = sel.replace(/::?v-deep|:deep|:global|:slotted/g, "");
  s = stripFn(s, /:(not|has)\(/);
  s = s.replace(/:(is|where)\(/g, "(");
  s = s.replace(/\[[^\]]*\]/g, "[]").replace(/::?[\w-]+(\([^)]*\))?/g, "");
  const parts = []; let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && /[\s>+~]/.test(ch)) { if (cur.trim()) parts.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}
function stripFn(s, re) {
  let m;
  while ((m = re.exec(s))) {
    let i = m.index + m[0].length, d = 1;
    while (i < s.length && d) { if (s[i] === "(") d++; else if (s[i] === ")") d--; i++; }
    s = s.slice(0, m.index) + s.slice(i);
    re.lastIndex = 0;
  }
  return s;
}
const classesOf = (txt) => [...txt.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);

// ---------------------------------------------------------------- 收集
const files = walk(ROOT).sort();
const defs = []; // {file, cls, selector, line, scoped, allClasses}
const classFiles = new Map(); // 出现在任意位置的类 → 文件集合（判“私有”用）
for (const abs of files) {
  const file = relative(ROOT, abs).replace(/\\/g, "/");
  const text = readFileSync(abs, "utf8");
  for (const b of styleBlocks(file, text)) {
    for (const r0 of rules(b.css, b.line0).filter((x) => !x.nostyle)) for (const sel of expandIs(r0.selector)) {
      const r = { selector: sel, line: r0.line };
      const comps = compounds(r.selector);
      if (!comps.length) continue;
      const subject = comps[comps.length - 1];
      const all = new Set(classesOf(comps.join(" ")));
      for (const c of all) { if (!classFiles.has(c)) classFiles.set(c, new Set()); classFiles.get(c).add(file); }
      for (const cls of new Set(classesOf(subject))) {
        defs.push({ file, cls, selector: r.selector.replace(/\s+/g, " "), line: r.line, scoped: b.scoped, all });
      }
    }
  }
}
const byClass = new Map();
for (const d of defs) {
  if (!byClass.has(d.cls)) byClass.set(d.cls, new Map());
  const m = byClass.get(d.cls);
  if (!m.has(d.file)) m.set(d.file, []);
  m.get(d.file).push(d);
}
// 每个文件“用到的类”= 它所有选择器里出现过的类（作为该文件元素会带哪些类的近似）
const used = new Map();
for (const [c, fs] of classFiles) for (const f of fs) { if (!used.has(f)) used.set(f, new Set()); used.get(f).add(c); }

// ---------------------------------------------------------------- 模板里渲染的类、常驻样式
// 模板类：class="…" 与 :class 里的字符串字面量、对象键（近似；v-html 内容拿不到，只会让豁免更少，不会漏报）。
const tplClasses = new Map();
for (const abs of files) {
  const file = relative(ROOT, abs).replace(/\\/g, "/");
  if (!file.endsWith(".vue")) continue;
  const text = readFileSync(abs, "utf8");
  const t = (text.match(/<template>([\s\S]*)<\/template>/) || [, ""])[1];
  const set = new Set();
  for (const m of t.matchAll(/(?<![:\w-])class="([^"]*)"/g)) for (const c of m[1].split(/\s+/)) if (c) set.add(c);
  for (const m of t.matchAll(/:class="([^"]*)"/g)) {
    for (const q of m[1].matchAll(/'([^']*)'|`([^`]*)`/g)) for (const c of (q[1] ?? q[2]).replace(/\$\{[^}]*\}/g, " ").split(/\s+/)) if (/^-?[_a-zA-Z][\w-]*$/.test(c)) set.add(c);
    for (const q of m[1].matchAll(/[{,]\s*([_a-zA-Z][\w-]*)\s*:/g)) set.add(q[1]);
  }
  tplClasses.set(file, set);
}
// 常驻：main.ts 静态引入的 CSS，以及从 main.ts / App.vue 静态 import 可达的组件（不含路由懒加载的页面）。
const always = new Set();
{
  const seen = new Set(), stack = ["main.ts"];
  while (stack.length) {
    const f = stack.pop(); if (seen.has(f)) continue; seen.add(f); always.add(f);
    let text; try { text = readFileSync(join(ROOT, f), "utf8"); } catch { continue; }
    for (const m of text.matchAll(/^\s*import\s+(?:[^'"()]*?\s+from\s+)?["']([^"']+)["']/gm)) {
      let spec = m[1];
      if (spec.startsWith("@/")) spec = spec.slice(2);
      else if (spec.startsWith(".")) spec = join(f, "..", spec).replace(/\\/g, "/");
      else continue;
      for (const cand of [spec, spec + ".ts", spec + "/index.ts"]) {
        try { if (statSync(join(ROOT, cand)).isFile()) { stack.push(cand); break; } } catch {}
      }
    }
  }
}
const rulesOf = new Map(); // file → [{all, scoped}]
for (const d of defs) { if (!rulesOf.has(d.file)) rulesOf.set(d.file, []); rulesOf.get(d.file).push(d); }
const subset = (a, b) => { for (const c of a) if (!b.has(c)) return false; return true; };
// 只在 F 自己模板里渲染的类（F 是 .vue）。带这种类的规则只能命中 F 自己的元素（或 F 里嵌的子组件，那是有意定制）。
const renderers = new Map();
for (const [f, set] of tplClasses) for (const c of set) { if (!renderers.has(c)) renderers.set(c, new Set()); renderers.get(c).add(f); }
const confined = (r) => r.file.endsWith(".vue") && [...r.all].some((c) => { const s = renderers.get(c); return s && s.size === 1 && s.has(r.file); });

// ---------------------------------------------------------------- 判定
const hits = new Map(); // cls → Map(fileA → {rules, victims})
const excused = new Map(); // cls → [理由]
for (const d of defs) {
  if (d.scoped || SHARED_FILES.has(d.file) || confined(d)) continue;
  for (const [fb, ub] of used) {
    if (fb === d.file || !subset(d.all, ub) || ALLOW[`${d.cls}@${fb}`]) continue;
    // B 是否只是在定制 A 的元素
    const uA = used.get(d.file);
    const backHit = (rulesOf.get(fb) || []).some((r) => !r.scoped && !confined(r) && r.all.has(d.cls) && subset(r.all, uA));
    // 渲染这个类的其他模板：A 是懒加载组件时，只有“这个类只在 A 自己的模板里出现”才算 B 在定制 A 的子组件
    const others = [...tplClasses].filter(([f, set]) => f !== d.file && set.has(d.cls)).map(([f]) => f);
    const aSteady = always.has(d.file);
    if (!backHit && (aSteady || !others.length)) {
      if (!excused.has(d.cls)) excused.set(d.cls, new Set());
      excused.get(d.cls).add(`${fb} 定制 ${d.file} 的元素（${aSteady ? "后者常驻，加载顺序固定" : "只有后者的模板渲染这个类"}）`);
      continue;
    }
    if (!hits.has(d.cls)) hits.set(d.cls, new Map());
    const m = hits.get(d.cls);
    if (!m.has(d.file)) m.set(d.file, { rules: new Map(), victims: new Set() });
    const e = m.get(d.file);
    e.rules.set(`L${d.line}  ${d.selector}`, 1);
    e.victims.add(fb);
  }
}
const collisions = [], info = [];
for (const [cls, m] of [...hits].sort((a, b) => a[0].localeCompare(b[0]))) {
  const leakers = [...m].map(([file, e]) => ({ file, rules: [...e.rules.keys()], victims: [...e.victims].sort() }));
  const files = [...new Set(leakers.flatMap((l) => [l.file, ...l.victims]))].sort();
  collisions.push({ cls, files, leakers });
}
// 参考：被判为有意复用的
for (const [cls, why] of [...excused].sort((a, b) => a[0].localeCompare(b[0]))) if (!hits.has(cls)) info.push({ cls, why: [...why] });

if (args.has("--json")) {
  console.log(JSON.stringify({ collisions }, null, 2));
} else {
  console.log(`扫描 ${files.length} 个文件，${defs.length} 条类定义，${byClass.size} 个类名。`);
  if (args.has("--all") && info.length) {
    console.log(`\n多文件同名、判为有意复用（不算冲突，供人工复核）：${info.length} 个`);
    for (const r of info) console.log(`  .${r.cls}\n      ${r.why.join("\n      ")}`);
  }
  if (collisions.length) {
    const fz = collisions.filter((r) => r.files.some(isFrozen)).length;
    console.log(`\n冲突：${collisions.length} 个类名（其中 ${fz} 个涉及口语改版冻结文件）\n`);
    for (const r of collisions) {
      console.log(`.${r.cls}${r.files.some(isFrozen) ? "   ※涉及冻结文件" : ""}`);
      for (const l of r.leakers) {
        console.log(`    ${l.file}${isFrozen(l.file) ? " (冻结)" : ""}  →  会命中 ${l.victims.map((v) => v + (isFrozen(v) ? "(冻结)" : "")).join(", ")}`);
        for (const x of l.rules.slice(0, 4)) console.log(`        ${x}`);
        if (l.rules.length > 4) console.log(`        … 另 ${l.rules.length - 4} 条`);
      }
    }
  } else console.log("\n没有冲突。");
}
process.exit(collisions.length ? 1 : 0);
