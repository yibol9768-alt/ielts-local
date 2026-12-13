// localapp: 已安装题包列表的大小/内容量字段单元测试（installedBytes、counts、旧包缓存）。
// 直接跑：cd localapp/app && node --test dist-electron/main/pack/test/store.test.mjs
// 不依赖 Electron，只用 Node 标准库；题包和注册表都在临时目录里现造。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ZipWriter } from "../zip.js";
import { PACK_FORMAT, SCHEMA_VERSION } from "../format.js";
import { PackStore } from "../store.js";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pack-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function packsDir(t) {
  const dir = path.join(tempDir(t), "packs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// 独立实现的“磁盘占用”：只累加普通文件（不跟随符号链接），用于和被测实现对照。
function diskBytes(dir) {
  let total = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += diskBytes(p);
    else if (e.isFile()) total += fs.statSync(p).size;
  }
  return total;
}

function readRegistry(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "registry.json"), "utf8"));
}
function writeRegistry(dir, packs) {
  fs.writeFileSync(path.join(dir, "registry.json"), JSON.stringify({ version: 1, packs }, null, 1));
}
function store(dir) {
  return new PackStore(dir, { mediaPrefix: "/media/" });
}

// 造一个合法的 .ieltspack（清单 + 内容文件），返回清单和安装后应占的字节数。
async function writePackZip(dir, name, { packId = "test-pack", version = "1", counts = { units: 2, questions: 6 }, files = {} } = {}) {
  const w = new ZipWriter(path.join(dir, name));
  await w.open();
  const manifestFiles = {};
  let contentBytes = 0;
  for (const [rel, body] of Object.entries(files)) {
    const buf = Buffer.from(body);
    const r = await w.add(rel, buf, { compress: false });
    manifestFiles[rel] = { size: r.size, sha256: r.sha256 };
    contentBytes += r.size;
  }
  const manifest = {
    format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, packId, name: "测试包", version,
    author: "", createdAt: new Date().toISOString(), counts, mediaBytes: 0,
    fileCount: Object.keys(files).length + 1, files: manifestFiles
  };
  await w.add("manifest.json", JSON.stringify(manifest, null, 1), { compress: true });
  await w.close();
  // 安装时 manifest.json 是按 JSON.parse 后的对象重新序列化写出的，大小按同样方式算。
  const installedBytes = contentBytes + Buffer.byteLength(JSON.stringify(JSON.parse(JSON.stringify(manifest)), null, 1));
  return { file: path.join(dir, name), manifest, installedBytes };
}

// 手工造一个“旧包”目录（目录里有 manifest.json 和内容文件，但注册表条目缺字段）。
function writeOldPackDir(dir, packId, { files = { "content/a.json": '{"x":1}' }, counts = { units: 3, questions: 9 } } = {}) {
  const packDir = path.join(dir, packId);
  fs.mkdirSync(packDir, { recursive: true });
  const manifest = { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, packId, name: "旧包", version: "1", ...(counts === null ? {} : { counts }), files: {} };
  fs.writeFileSync(path.join(packDir, "manifest.json"), JSON.stringify(manifest, null, 1));
  for (const [rel, body] of Object.entries(files)) {
    const f = path.join(packDir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  }
  return packDir;
}

test("空注册表：list() 返回空数组", (t) => {
  assert.deepEqual(store(packsDir(t)).list(), []);
});

test("导入后 installedBytes 等于磁盘上文件大小之和", async (t) => {
  const dir = packsDir(t);
  const pack = await writePackZip(dir, "p.ieltspack", { files: { "content/a.json": '{"a":1}', "content/b.json": '{"b":"汉字"}' } });
  const s = store(dir);
  await s.import(pack.file);
  const [entry] = s.list();
  assert.equal(entry.dirExists, true);
  assert.equal(typeof entry.installedBytes, "number");
  assert.equal(entry.installedBytes, diskBytes(path.join(dir, "test-pack")));
  assert.equal(entry.installedBytes, pack.installedBytes);
  assert.ok(entry.installedBytes > 0);
});

test("导入后 counts 来自清单，且只保留非负整数", async (t) => {
  const dir = packsDir(t);
  const pack = await writePackZip(dir, "p.ieltspack", {
    counts: { units: 5, questions: 40, speakingTopics: 7, odd: "x", neg: -2, frac: 1.5 }
  });
  const s = store(dir);
  await s.import(pack.file);
  const [entry] = s.list();
  assert.deepEqual(entry.counts, { units: 5, questions: 40, speakingTopics: 7 });
});

test("导入返回的条目也带 installedBytes/counts", async (t) => {
  const dir = packsDir(t);
  const pack = await writePackZip(dir, "p.ieltspack", { counts: { units: 1 } });
  const returned = await store(dir).import(pack.file);
  assert.equal(returned.packId, "test-pack");
  assert.equal(returned.installedBytes, pack.installedBytes);
  assert.deepEqual(returned.counts, { units: 1 });
  assert.equal(returned.dirExists, true);
});

test("旧包缺 installedBytes/counts：首次 list() 从磁盘和清单补齐，并写回注册表", (t) => {
  const dir = packsDir(t);
  writeOldPackDir(dir, "old-pack", { counts: { units: 3, questions: 9, vocabularyWords: 20 } });
  writeRegistry(dir, [{ packId: "old-pack", name: "旧包", version: "1", enabled: true }]);
  const s = store(dir);
  const [entry] = s.list();
  assert.equal(entry.installedBytes, diskBytes(path.join(dir, "old-pack")));
  assert.deepEqual(entry.counts, { units: 3, questions: 9, vocabularyWords: 20 });
  const saved = readRegistry(dir).packs[0];
  assert.equal(saved.installedBytes, entry.installedBytes);
  assert.deepEqual(saved.counts, entry.counts);
});

test("旧包缓存：第一次 list() 之后不再重新遍历目录", (t) => {
  const dir = packsDir(t);
  const packDir = writeOldPackDir(dir, "old-pack");
  writeRegistry(dir, [{ packId: "old-pack", name: "旧包", version: "1", enabled: true }]);
  const first = store(dir).list()[0].installedBytes;
  assert.equal(first, diskBytes(packDir));
  fs.appendFileSync(path.join(packDir, "content", "a.json"), "x".repeat(4096));
  // 新实例也走注册表缓存，不会因为磁盘变化而重算（缓存只在导入/升级时刷新）
  assert.equal(store(dir).list()[0].installedBytes, first);
  assert.equal(readRegistry(dir).packs[0].installedBytes, first);
});

test("已有 installedBytes 的条目不会重复写注册表", (t) => {
  const dir = packsDir(t);
  writeOldPackDir(dir, "old-pack");
  writeRegistry(dir, [{ packId: "old-pack", name: "旧包", version: "1", enabled: true }]);
  const s = store(dir);
  s.list();
  const mtime = fs.statSync(path.join(dir, "registry.json")).mtimeMs;
  const stamp = JSON.stringify(readRegistry(dir));
  s.list();
  assert.equal(JSON.stringify(readRegistry(dir)), stamp);
  assert.equal(fs.statSync(path.join(dir, "registry.json")).mtimeMs, mtime);
});

test("目录不存在（没有 manifest.json）：installedBytes 记 0、dirExists=false，不写缓存", (t) => {
  const dir = packsDir(t);
  writeRegistry(dir, [{ packId: "gone-pack", name: "已删除", version: "1", enabled: false }]);
  const [entry] = store(dir).list();
  assert.equal(entry.dirExists, false);
  assert.equal(entry.installedBytes, 0);
  assert.deepEqual(entry.counts, {});
  assert.equal(readRegistry(dir).packs[0].installedBytes, undefined);
});

test("counts 不是对象时从清单重建", (t) => {
  const dir = packsDir(t);
  writeOldPackDir(dir, "old-pack", { counts: { units: 4 } });
  writeRegistry(dir, [{ packId: "old-pack", name: "旧包", version: "1", counts: "坏数据", installedBytes: 123 }]);
  const [entry] = store(dir).list();
  assert.deepEqual(entry.counts, { units: 4 });
  assert.equal(entry.installedBytes, 123); // 已有的数字不重算
});

test("清单缺 counts 时返回空对象而不是 undefined", (t) => {
  const dir = packsDir(t);
  writeOldPackDir(dir, "old-pack", { counts: null });
  writeRegistry(dir, [{ packId: "old-pack", name: "旧包", version: "1" }]);
  const [entry] = store(dir).list();
  assert.deepEqual(entry.counts, {});
  assert.equal(typeof entry.installedBytes, "number");
});

test("setEnabled 返回与列表相同形状的条目", async (t) => {
  const dir = packsDir(t);
  const pack = await writePackZip(dir, "p.ieltspack", { counts: { units: 2 } });
  const s = store(dir);
  await s.import(pack.file);
  const entry = s.setEnabled("test-pack", false);
  assert.equal(entry.enabled, false);
  assert.equal(entry.installedBytes, pack.installedBytes);
  assert.deepEqual(entry.counts, { units: 2 });
  assert.equal(s.setEnabled("no-such-pack", false), null);
});

test("覆盖升级：同 packId 再次导入，installedBytes 按新版本重算", async (t) => {
  const dir = packsDir(t);
  const v1 = await writePackZip(dir, "v1.ieltspack", { version: "1", counts: { units: 1 }, files: { "content/a.json": "a" } });
  const v2 = await writePackZip(dir, "v2.ieltspack", { version: "2", counts: { units: 9 }, files: { "content/a.json": "a".repeat(5000) } });
  const s = store(dir);
  await s.import(v1.file);
  await s.import(v2.file);
  const packs = s.list();
  assert.equal(packs.length, 1);
  assert.equal(packs[0].version, "2");
  assert.deepEqual(packs[0].counts, { units: 9 });
  assert.equal(packs[0].installedBytes, v2.installedBytes);
  assert.notEqual(v1.installedBytes, v2.installedBytes);
});

test("升级保留原来的启用状态", async (t) => {
  const dir = packsDir(t);
  const v1 = await writePackZip(dir, "v1.ieltspack", { version: "1" });
  const v2 = await writePackZip(dir, "v2.ieltspack", { version: "2" });
  const s = store(dir);
  await s.import(v1.file);
  s.setEnabled("test-pack", false);
  await s.import(v2.file);
  const [entry] = s.list();
  assert.equal(entry.version, "2");
  assert.equal(entry.enabled, false);
});

test("删除题包后列表与注册表都不再包含它", async (t) => {
  const dir = packsDir(t);
  const pack = await writePackZip(dir, "p.ieltspack");
  const s = store(dir);
  await s.import(pack.file);
  assert.equal(await s.remove("test-pack"), true);
  assert.deepEqual(s.list(), []);
  assert.deepEqual(readRegistry(dir).packs, []);
  assert.equal(fs.existsSync(path.join(dir, "test-pack")), false);
  assert.equal(await s.remove("test-pack"), false);
});

test("符号链接不计入 installedBytes", async (t) => {
  const dir = packsDir(t);
  const outside = path.join(tempDir(t), "outside.bin");
  fs.writeFileSync(outside, Buffer.alloc(64 * 1024, 7));
  const packDir = writeOldPackDir(dir, "link-pack");
  try {
    fs.symlinkSync(outside, path.join(packDir, "content", "big-link.bin"));
  } catch (e) {
    t.skip(`当前系统不能创建符号链接：${e.code || e.message}`);
    return;
  }
  writeRegistry(dir, [{ packId: "link-pack", name: "旧包", version: "1" }]);
  const [entry] = store(dir).list();
  assert.equal(entry.installedBytes, diskBytes(packDir));
  assert.ok(entry.installedBytes < 64 * 1024);
});

test("多个包按注册表顺序返回，非法 packId 的条目跳过", (t) => {
  const dir = packsDir(t);
  writeOldPackDir(dir, "aaa");
  writeOldPackDir(dir, "bbb");
  writeRegistry(dir, [
    { packId: "aaa", name: "A", version: "1" },
    { packId: "../escape", name: "坏", version: "1" },
    { packId: "bbb", name: "B", version: "1" }
  ]);
  const packs = store(dir).list();
  assert.deepEqual(packs.map((p) => p.packId), ["aaa", "bbb"]);
});

test("注册表损坏时按空列表处理，不抛错", (t) => {
  const dir = packsDir(t);
  fs.writeFileSync(path.join(dir, "registry.json"), "{ 不是 JSON");
  assert.deepEqual(store(dir).list(), []);
});

test("空目录（只有 manifest.json）的 installedBytes 就是清单自身大小", (t) => {
  const dir = packsDir(t);
  writeOldPackDir(dir, "empty-pack", { files: {} });
  writeRegistry(dir, [{ packId: "empty-pack", name: "空包", version: "1" }]);
  const [entry] = store(dir).list();
  assert.equal(entry.installedBytes, fs.statSync(path.join(dir, "empty-pack", "manifest.json")).size);
  assert.ok(entry.installedBytes > 0);
});

test("注册表无法写回时仍能返回结果（只影响缓存）", (t) => {
  if (process.platform === "win32") {
    t.skip("Windows 上 chmod 不阻止写入");
    return;
  }
  const dir = packsDir(t);
  writeOldPackDir(dir, "old-pack");
  writeRegistry(dir, [{ packId: "old-pack", name: "旧包", version: "1" }]);
  fs.chmodSync(dir, 0o500);
  try {
    const [entry] = store(dir).list();
    assert.equal(entry.installedBytes, diskBytes(path.join(dir, "old-pack")));
    assert.ok(entry.counts && typeof entry.counts === "object");
  } finally {
    fs.chmodSync(dir, 0o700);
  }
});
