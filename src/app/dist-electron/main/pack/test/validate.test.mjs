// localapp: 题包校验单元测试（packId 白名单、清单路径逐段检查、解压大小截断、压缩比上限、缺 sha256 拒绝）。
// 直接跑：node --test dist-electron/main/pack/test/validate.test.mjs
// 不依赖 Electron，只用 Node 标准库；所有题包都在临时目录里现造。
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ZipWriter, ZipReader, ZIP_LIMITS } from "../zip.js";
import {
  PACK_FORMAT, SCHEMA_VERSION, PACK_ID_RE, validPackId, validateManifest,
  inspectPack, verifyPack, installPack
} from "../format.js";

const BODY = Buffer.from('{"ok":true}\n');
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-validate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function writeZip(dir, name, entries) {
  const file = path.join(dir, name);
  const w = new ZipWriter(file);
  await w.open();
  for (const [entryName, source, opts] of entries) await w.add(entryName, source, opts);
  await w.close();
  return file;
}

function makeManifest(files, overrides = {}) {
  return {
    format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION,
    packId: "test-pack", name: "测试包", version: "1",
    ...overrides, files
  };
}

const goodEntry = (buf = BODY) => ({ size: buf.length, sha256: sha256(buf) });

async function rejects(fn, re, label) {
  let error = null;
  try { await fn(); } catch (e) { error = e; }
  assert.ok(error, `${label}：本应被拒绝，但没有报错`);
  assert.match(error.message, re, `${label}：报错内容不符（${error.message}）`);
  return error;
}

// 把中央目录里某个条目的“未压缩大小”改掉（模拟说谎的中央目录，M2 的手法）。
function tamperCentralUsize(file, entryName, usize) {
  const buf = fs.readFileSync(file);
  const sig = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  let o = buf.indexOf(sig);
  while (o !== -1) {
    const nl = buf.readUInt16LE(o + 28);
    const name = buf.toString("utf8", o + 46, o + 46 + nl);
    if (name === entryName) {
      buf.writeUInt32LE(usize, o + 24);
      fs.writeFileSync(file, buf);
      return file;
    }
    o = buf.indexOf(sig, o + 4);
  }
  throw new Error(`找不到中央目录条目 ${entryName}`);
}

// ---------------------------------------------------------------- packId 白名单
test("packId 白名单：合法 ID 通过", () => {
  for (const id of [
    "a", "0", "pack-all-20261207", "speaking-part1", "reading-nov-high",
    "a1-b2-c3", "a".repeat(100), "0".repeat(100), "com10", "lpt10", "cons", "nulish"
  ]) assert.equal(validPackId(id), true, id);
  for (const id of ["a", "speaking-part1", "a".repeat(100)]) assert.equal(PACK_ID_RE.test(id), true, id);
});

test("packId 白名单：大写、下划线、点、空格、分隔符和长度超限被拒", () => {
  for (const id of [
    "", "-a", "A", "Evil", "a.b", "a_b", "a b", "a/b", "a\\b", "..", ".", "../x",
    " a", "a ", "a\n", "a\0b", "题包", "a".repeat(101), "-".repeat(3), "pack-all- 2026"
  ]) assert.equal(validPackId(id), false, JSON.stringify(id));
  assert.equal(PACK_ID_RE.test("A"), false);
  // 边界：100 个字符可以，101 个不行
  assert.equal(validPackId("x".repeat(100)), true);
  assert.equal(validPackId("x".repeat(101)), false);
});

test("packId 白名单：Windows 保留名与 registry 被拒", () => {
  for (const id of ["con", "prn", "aux", "nul", "com0", "com1", "com9", "lpt0", "lpt1", "lpt9", "registry"]) {
    assert.equal(validPackId(id), false, id);
  }
  // 只保留 COM/LPT 0–9；com10 之类不是 Windows 保留名，允许
  assert.equal(validPackId("com10"), true);
  assert.equal(validPackId("lpt10"), true);
});

test("packId 白名单：非字符串一律拒绝，PACK_ID_RE 与 validPackId 等价", () => {
  for (const value of [null, undefined, 0, 42, {}, [], true, Buffer.from("abc"), new String("abc")]) {
    assert.equal(validPackId(value), false, String(value));
  }
  for (const id of ["ok-pack", "Bad", "..", "", "con", "a.b", "a".repeat(101)]) {
    assert.equal(PACK_ID_RE.test(id), validPackId(id), id);
  }
});

test("validateManifest 报出非法 packId", () => {
  for (const id of ["..", ".", "../x", "Evil", "con", "a.b", "-a", "a/b", 42, undefined]) {
    const errors = validateManifest(makeManifest({ "content/a.json": goodEntry() }, { packId: id }));
    assert.ok(errors.some((e) => /packId/.test(e)), `${String(id)}：${errors.join("；")}`);
  }
  assert.deepEqual(validateManifest(makeManifest({ "content/a.json": goodEntry() })), []);
});

test("安装时非法 packId 被拒，用户题包目录不留残余", async (t) => {
  const dir = tempDir(t);
  const packs = path.join(dir, "packs");
  fs.mkdirSync(packs);
  for (const id of ["..", ".", "../escape", "Evil", "con"]) {
    const file = await writeZip(dir, `id-${Buffer.from(String(id)).toString("hex")}.ieltspack`, [
      ["manifest.json", JSON.stringify(makeManifest({ "content/a.json": goodEntry() }, { packId: id }))],
      ["content/a.json", BODY]
    ]);
    await rejects(() => installPack(file, packs), /packId/, `packId ${JSON.stringify(id)}`);
  }
  assert.deepEqual(fs.readdirSync(packs), [], "失败后 packs 目录必须为空（没有 staging、没有 .old）");
  assert.equal(fs.existsSync(path.join(dir, "..")), true);
});

// ---------------------------------------------------------------- 清单路径逐段检查
test("清单路径：合法路径通过校验", () => {
  const paths = [
    "content/a.json", "answers/1.json", "media/example.com/a.mp3",
    "media/example.com/dir/a b.mp3", "content/unit-1_v2.json",
    `content/${"a".repeat(1016)}`, "media/x.y/z/w.bin", "content/中文.json"
  ];
  for (const p of paths) {
    const errors = validateManifest(makeManifest({ [p]: goodEntry() }));
    assert.deepEqual(errors, [], p);
  }
});

test("清单路径：点段、空段、绝对路径、反斜杠被拒", () => {
  for (const p of [
    "content/../a.json", "content/./a.json", "content//a.json", "content/a.json/",
    "content/", "/content/a.json", "//content/a.json", "content/..", "content/.",
    "content/../", "content\\a.json", "content\\..\\a.json", "content/a\\b.json", "content/.. /a.json"
  ]) {
    const errors = validateManifest(makeManifest({ [p]: goodEntry() }));
    assert.ok(errors.some((e) => /非法路径/.test(e)), `${JSON.stringify(p)}：${errors.join("；")}`);
  }
});

test("清单路径：Windows 非法字符与结尾点/空格被拒", () => {
  for (const p of [
    "content/a:b.json", "content/a<b.json", "content/a>b.json", "content/a|b.json",
    'content/a"b.json', "content/a?b.json", "content/a*b.json", "content/a\0b.json",
    "content/a.json.", "content/a.json ", "content/a b. "
  ]) {
    const errors = validateManifest(makeManifest({ [p]: goodEntry() }));
    assert.ok(errors.some((e) => /非法路径/.test(e)), `${JSON.stringify(p)}：${errors.join("；")}`);
  }
  // 记录现状：只禁止结尾的点和空格，以点开头的文件名（隐藏文件）允许；它不会造成越权
  assert.deepEqual(validateManifest(makeManifest({ "content/.hidden.json": goodEntry() })), []);
});

test("清单路径：前缀必须是 content/answers/media，且长度不超过 1024", () => {
  for (const p of [
    "manifest.json", "contentx/a.json", "Content/a.json", "content", "other/a.json",
    "./content/a.json", "/answers/1.json", "media", `content/${"a".repeat(1024)}`
  ]) {
    const errors = validateManifest(makeManifest({ [p]: goodEntry() }));
    assert.ok(errors.some((e) => /非法路径/.test(e)), `${p.slice(0, 40)}：${errors.join("；")}`);
  }
  // 1024 字符整好是上限
  assert.deepEqual(validateManifest(makeManifest({ [`content/${"b".repeat(1016)}`]: goodEntry() })), []);
});

// ---------------------------------------------------------------- 清单条目完整性
test("清单缺 sha256 或 size 一律拒绝", () => {
  const cases = [
    {}, { size: 8 }, { sha256: sha256(BODY) }, { size: null, sha256: sha256(BODY) },
    { size: 8, sha256: null }, { size: 8, sha256: "" }, { size: 8, sha256: "  " },
    { size: 8, sha256: sha256(BODY).toUpperCase() }, { size: 8, sha256: sha256(BODY).slice(0, 63) },
    { size: 8, sha256: `${sha256(BODY)}0` }, { size: 8, sha256: 42 },
    { size: -1, sha256: sha256(BODY) }, { size: 1.5, sha256: sha256(BODY) },
    { size: "8", sha256: sha256(BODY) }, { size: Number.MAX_SAFE_INTEGER + 1, sha256: sha256(BODY) }
  ];
  for (const entry of cases) {
    const errors = validateManifest(makeManifest({ "content/a.json": entry }));
    assert.ok(errors.some((e) => /缺少 sha256\/size/.test(e)), `${JSON.stringify(entry)}：${errors.join("；")}`);
  }
  // 空文件是合法的
  assert.deepEqual(validateManifest(makeManifest({ "content/empty.json": { size: 0, sha256: sha256(Buffer.alloc(0)) } })), []);
});

test("verifyPack：清单缺 sha256 时 ok=false，且不会被当成可安装", async (t) => {
  const dir = tempDir(t);
  const manifest = makeManifest({ "content/a.json": { size: BODY.length } });
  const file = await writeZip(dir, "no-sha.ieltspack", [
    ["manifest.json", JSON.stringify(manifest)], ["content/a.json", BODY]
  ]);
  const result = await verifyPack(file);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => /缺少 sha256\/size/.test(p)), result.problems.join("；"));

  const packs = path.join(dir, "packs");
  await rejects(() => installPack(file, packs), /题包清单无效.*sha256/, "缺 sha256 安装");
  assert.deepEqual(fs.readdirSync(packs), []);
});

test("清单格式错误：format / schemaVersion / files 缺失被拒，缺文件清单也报错", async (t) => {
  const dir = tempDir(t);
  assert.ok(validateManifest(makeManifest({}, { format: "zip" })).some((e) => /format/.test(e)));
  assert.ok(validateManifest(makeManifest({}, { schemaVersion: 2 })).some((e) => /schemaVersion/.test(e)));
  assert.ok(validateManifest({ format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, packId: "x" }).some((e) => /files 清单/.test(e)));
  assert.deepEqual(validateManifest(null), ["manifest.json 不是 JSON 对象"]);

  const bad = await writeZip(dir, "bad-json.ieltspack", [["manifest.json", "{not json"]]);
  await rejects(() => installPack(bad, path.join(dir, "packs")), /manifest\.json 损坏/, "清单不是 JSON");

  const over = await writeZip(dir, "big-manifest.ieltspack", [["manifest.json", Buffer.alloc(16 * 1024 * 1024 + 1, 0x20)]]);
  await rejects(() => installPack(over, path.join(dir, "packs")), /manifest\.json 损坏.*上限/, "清单超过 16 MiB");
  assert.deepEqual(fs.readdirSync(path.join(dir, "packs")), []);
});

test("包里有清单外的文件被拒（verify 与 install）", async (t) => {
  const dir = tempDir(t);
  const file = await writeZip(dir, "extra.ieltspack", [
    ["manifest.json", JSON.stringify(makeManifest({ "content/a.json": goodEntry() }))],
    ["content/a.json", BODY], ["content/extra.json", Buffer.from("{}")]
  ]);
  const result = await verifyPack(file);
  assert.equal(result.ok, false);
  assert.ok(result.problems.some((p) => /清单外的文件/.test(p)), result.problems.join("；"));
  const packs = path.join(dir, "packs");
  await rejects(() => installPack(file, packs), /清单外的文件/, "多余文件安装");
  assert.deepEqual(fs.readdirSync(packs), []);
});

test("inspectPack：摘要不带 files 明细，正常包 errors 为空", async (t) => {
  const dir = tempDir(t);
  const manifest = makeManifest({ "content/a.json": goodEntry() });
  const file = await writeZip(dir, "inspect.ieltspack", [
    ["manifest.json", JSON.stringify(manifest)], ["content/a.json", BODY]
  ]);
  const info = await inspectPack(file);
  assert.equal("files" in info.summary, false, "摘要里不应带逐文件清单");
  assert.deepEqual(info.errors, []);
  assert.equal(info.zipEntries, 2);
});

// ---------------------------------------------------------------- 解压大小截断
test("解压截断：maxBytes 小于声明大小时直接拒绝，不写盘", async (t) => {
  const dir = tempDir(t);
  const content = Buffer.alloc(64 * 1024, 0x61);
  const file = await writeZip(dir, "limit.ieltspack", [["content/a.bin", content, { compress: false }]]);
  const r = await new ZipReader(file).open();
  t.after(() => r.close());
  await rejects(() => r.readBuffer("content/a.bin", { maxBytes: 1024 }), /超过大小上限/, "readBuffer maxBytes");
  await rejects(() => r.extractTo("content/a.bin", path.join(dir, "out.bin"), { maxBytes: 1024 }), /超过大小上限/, "extractTo maxBytes");
  assert.equal(fs.existsSync(path.join(dir, "out.bin")), false);
  await rejects(() => r.hashEntry("content/a.bin", { maxBytes: 1024 }), /超过大小上限/, "hashEntry maxBytes");
});

test("解压截断：中央目录谎报大小，超限立即中止且写盘为 0", async (t) => {
  const dir = tempDir(t);
  const content = crypto.randomBytes(4 * 1024 * 1024); // 随机数据，压缩比≈1，先绕开压缩比上限
  const file = await writeZip(dir, "lie-size.ieltspack", [["content/a.bin", content]]);
  tamperCentralUsize(file, "content/a.bin", 10);

  const r = await new ZipReader(file).open();
  t.after(() => r.close());
  const dest = path.join(dir, "out", "a.bin");
  let peak = 0;
  const timer = setInterval(() => { try { peak = Math.max(peak, fs.statSync(dest).size); } catch {} }, 2);
  try {
    await rejects(() => r.extractTo("content/a.bin", dest), /超过声明大小/, "中央目录谎报大小");
  } finally {
    clearInterval(timer);
  }
  peak = Math.max(peak, fs.existsSync(dest) ? fs.statSync(dest).size : 0);
  assert.equal(peak, 0, `声明 10 字节，中止前不应写盘（实测 ${peak} 字节）`);
  assert.equal(fs.existsSync(dest), false, "失败后不能留下半截文件");
});

test("解压截断：安装时同样中止，题包目录不留残余", async (t) => {
  const dir = tempDir(t);
  const content = crypto.randomBytes(2 * 1024 * 1024);
  const manifest = makeManifest({ "content/a.bin": { size: 10, sha256: "0".repeat(64) } });
  const file = await writeZip(dir, "lie-size-install.ieltspack", [
    ["manifest.json", JSON.stringify(manifest)], ["content/a.bin", content]
  ]);
  tamperCentralUsize(file, "content/a.bin", 10);

  const packs = path.join(dir, "packs");
  await rejects(() => installPack(file, packs), /题包已损坏.*超过声明大小/, "安装时截断");
  assert.deepEqual(fs.readdirSync(packs), [], "失败后 packs 目录必须为空");
});

test("安装时清单大小与 zip 声明不一致，解压前就拒绝", async (t) => {
  const dir = tempDir(t);
  const content = Buffer.alloc(1024 * 1024, 0x7a);
  const manifest = makeManifest({ "content/a.bin": { size: 10, sha256: "0".repeat(64) } });
  const file = await writeZip(dir, "size-mismatch.ieltspack", [
    ["manifest.json", JSON.stringify(manifest)], ["content/a.bin", content]
  ]);
  const packs = path.join(dir, "packs");
  await rejects(() => installPack(file, packs), /大小与清单不符/, "清单/zip 大小不符");
  assert.deepEqual(fs.readdirSync(packs), []);
});

// ---------------------------------------------------------------- 压缩比上限
test("压缩比上限：全零大条目被拒（比例远超 200:1）", async (t) => {
  const dir = tempDir(t);
  const zeros = Buffer.alloc(4 * 1024 * 1024);
  const file = await writeZip(dir, "ratio.ieltspack", [["content/a.bin", zeros]]);
  const r = await new ZipReader(file).open();
  t.after(() => r.close());
  const entry = r.entries.get("content/a.bin");
  assert.ok(entry.usize > ZIP_LIMITS.ratioFloor);
  assert.ok(entry.usize / entry.csize > ZIP_LIMITS.maxRatio, "构造的包压缩比应超过上限");
  const dest = path.join(dir, "out.bin");
  await rejects(() => r.extractTo("content/a.bin", dest), /压缩比异常/, "压缩比炸弹");
  assert.equal(fs.existsSync(dest), false);
  await rejects(() => r.readBuffer("content/a.bin"), /压缩比异常/, "压缩比炸弹 readBuffer");
});

test("压缩比上限：小于 1 MiB 的条目不受比例限制", async (t) => {
  const dir = tempDir(t);
  const zeros = Buffer.alloc(512 * 1024); // 512 KiB 全零，压缩比很高但低于检查下限
  const file = await writeZip(dir, "small-ratio.ieltspack", [["content/a.bin", zeros]]);
  const r = await new ZipReader(file).open();
  t.after(() => r.close());
  const entry = r.entries.get("content/a.bin");
  assert.ok(entry.usize < ZIP_LIMITS.ratioFloor);
  assert.ok(entry.usize / entry.csize > ZIP_LIMITS.maxRatio, "比例本身很高");
  const dest = path.join(dir, "out.bin");
  const result = await r.extractTo("content/a.bin", dest);
  assert.equal(result.size, zeros.length);
  assert.equal(result.sha256, sha256(zeros));
});

test("压缩比上限：正常可压缩的 JSON 能解出且哈希一致", async (t) => {
  const dir = tempDir(t);
  const rows = [];
  for (let i = 0; i < 30000; i++) rows.push({ q: i, text: `listening question ${i % 113} about campus life` });
  const text = Buffer.from(JSON.stringify({ rows }));
  assert.ok(text.length > ZIP_LIMITS.ratioFloor, "样本要超过 1 MiB 才会触发比例检查");
  const file = await writeZip(dir, "json.ieltspack", [["content/a.json", text]]);
  const r = await new ZipReader(file).open();
  t.after(() => r.close());
  const entry = r.entries.get("content/a.json");
  const ratio = entry.usize / entry.csize;
  assert.ok(ratio > 1 && ratio < ZIP_LIMITS.maxRatio, `正常样本压缩比应在上限内（实测 ${ratio.toFixed(1)}:1）`);
  const dest = path.join(dir, "out.json");
  const result = await r.extractTo("content/a.json", dest);
  assert.equal(result.size, text.length);
  assert.equal(result.sha256, sha256(text));
  assert.equal(fs.readFileSync(dest).equals(text), true);
});

// ---------------------------------------------------------------- 端到端：正常包可装
test("正常题包：installPack 安装成功，内容与清单一致", async (t) => {
  const dir = tempDir(t);
  const payload = Buffer.from(JSON.stringify({ hello: "题包" }));
  const manifest = makeManifest({ "content/a.json": goodEntry(payload) });
  const file = await writeZip(dir, "good.ieltspack", [
    ["manifest.json", JSON.stringify(manifest)], ["content/a.json", payload]
  ]);
  const packs = path.join(dir, "packs");
  const installed = await installPack(file, packs);
  assert.equal(installed.manifest.packId, "test-pack");
  assert.deepEqual(fs.readdirSync(packs), ["test-pack"]);
  const installedFile = path.join(packs, "test-pack", "content", "a.json");
  assert.equal(fs.readFileSync(installedFile).equals(payload), true);
  assert.equal(fs.existsSync(path.join(packs, "test-pack", "manifest.json")), true);
  const verified = await verifyPack(file);
  assert.equal(verified.ok, true, verified.problems.join("；"));
});

// ---------------------------------------------------------------- 现网题包抽检（可选）
test("现网题包抽检：现有题包清单能通过新校验", async (t) => {
  const root = "/home/liuyibo/re/jfxz/bankserver/packs";
  if (!fs.existsSync(root)) return t.skip("没有 bankserver/packs，跳过");
  const files = [];
  for (const dirent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue;
    const sub = path.join(root, dirent.name);
    for (const name of fs.readdirSync(sub)) if (name.endsWith(".ieltspack")) files.push(path.join(sub, name));
  }
  if (!files.length) return t.skip("bankserver/packs 下没有题包，跳过");
  files.sort();
  const picks = [...new Set([0, Math.floor(files.length / 3), Math.floor((files.length * 2) / 3), files.length - 1])]
    .map((i) => files[i]);
  for (const file of picks) {
    const info = await inspectPack(file);
    assert.deepEqual(info.errors, [], `${file}：${info.errors.join("；")}`);
  }
});
