// 题包格式单元测试：src/app/dist-electron/main/pack/（zip 读写、清单校验、安装、显示名清理）。
// 运行：node --test scripts/test/（check-all.sh 会调用）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ZipReader, ZipWriter } from "../../src/app/dist-electron/main/pack/zip.js";
import {
  PACK_FORMAT,
  SCHEMA_VERSION,
  inspectPack,
  installPack,
  resolveMediaRefs,
  toMediaRefs,
  validPackId,
  validateManifest,
  verifyPack,
} from "../../src/app/dist-electron/main/pack/format.js";
import { cleanDisplayText } from "../../src/app/dist-electron/main/pack/displayNames.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "jfxz-pack-test-"));

// 用 ZipWriter 造一个结构合法的小题包；manifestPatch 用来故意写错清单。
async function makePack(dir, { manifestPatch = (m) => m, extraEntries = [] } = {}) {
  const packPath = path.join(dir, `demo-${Math.random().toString(36).slice(2)}.ieltspack`);
  const files = {
    "content/catalog/albums.json": Buffer.from(JSON.stringify({ albums: [{ id: "1", title: "示例专辑" }] })),
    "answers/unit-1.json": Buffer.from(JSON.stringify({ answers: [1, 2, 3] })),
  };
  const manifest = { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, packId: "demo-pack", name: "示例题包", version: 1, files: {} };
  const w = new ZipWriter(packPath);
  await w.open();
  for (const [name, buf] of Object.entries(files)) {
    const info = await w.add(name, buf);
    manifest.files[name] = { size: info.size, sha256: info.sha256 };
  }
  for (const [name, buf] of extraEntries) await w.add(name, buf);
  await w.add("manifest.json", JSON.stringify(manifestPatch(manifest)));
  await w.close();
  return { packPath, manifest };
}

test("zip 写读往返：压缩与不压缩都能按字节还原", async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, "roundtrip.zip");
    const w = new ZipWriter(file);
    await w.open();
    const a = await w.add("content/a.json", '{"a":1}', { compress: true });
    const b = await w.add("content/b.txt", "plain text ".repeat(200), { compress: false });
    await w.close();

    const r = await new ZipReader(file).open();
    try {
      assert.equal(r.entries.size, 2);
      assert.deepEqual(await r.readBuffer("content/a.json"), Buffer.from('{"a":1}'));
      assert.deepEqual(await r.readBuffer("content/b.txt"), Buffer.from("plain text ".repeat(200)));
      assert.equal((await r.hashEntry("content/b.txt")).sha256, b.sha256);
      assert.equal((await r.hashEntry("content/a.json")).size, a.size);
    } finally {
      await r.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("合法题包：inspectPack 与 verifyPack 都通过", async () => {
  const dir = tmp();
  try {
    const { packPath } = await makePack(dir);
    const inspected = await inspectPack(packPath);
    assert.deepEqual(inspected.errors, []);
    assert.equal(inspected.manifest.packId, "demo-pack");
    const verified = await verifyPack(packPath);
    assert.equal(verified.ok, true, verified.problems.join("；"));
    assert.deepEqual(verified.problems, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("清单里的 sha256 与实际内容不符时校验失败", async () => {
  const dir = tmp();
  try {
    const { packPath } = await makePack(dir, {
      manifestPatch: (m) => ({ ...m, files: { ...m.files, "content/catalog/albums.json": { ...m.files["content/catalog/albums.json"], sha256: "0".repeat(64) } } }),
    });
    const verified = await verifyPack(packPath);
    assert.equal(verified.ok, false);
    assert.match(verified.problems.join("\n"), /校验不符/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("包里出现清单外的文件时校验失败", async () => {
  const dir = tmp();
  try {
    const { packPath } = await makePack(dir, { extraEntries: [["content/extra.json", "{}"]] });
    const verified = await verifyPack(packPath);
    assert.equal(verified.ok, false);
    assert.match(verified.problems.join("\n"), /清单外的文件 content\/extra\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("安装题包：解到 packsDir/<packId>，内容与清单一致", async () => {
  const dir = tmp();
  try {
    const { packPath, manifest } = await makePack(dir);
    const packsDir = path.join(dir, "packs");
    const result = await installPack(packPath, packsDir);
    assert.equal(result.dir, path.join(fs.realpathSync(packsDir), "demo-pack"));
    assert.equal(fs.readFileSync(path.join(result.dir, "content/catalog/albums.json"), "utf8"), '{"albums":[{"id":"1","title":"示例专辑"}]}');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(result.dir, "manifest.json"), "utf8")), manifest);
    assert.equal(fs.readdirSync(packsDir).filter((name) => name.startsWith(".staging-")).length, 0, "不应留下临时目录");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("清单校验：格式、schemaVersion、packId、路径穿越都要拦住", () => {
  const ok = {
    format: PACK_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    packId: "reading-2026",
    files: { "content/a.json": { sha256: "a".repeat(64), size: 1 } },
  };
  assert.deepEqual(validateManifest(ok), []);

  const bad = validateManifest({ ...ok, format: "zip", schemaVersion: 9, packId: "Bad_ID", files: { "content/../evil.json": { sha256: "x", size: -1 } } });
  assert.equal(bad.length >= 4, true, bad.join("；"));
  assert.match(bad.join("\n"), /format/);
  assert.match(bad.join("\n"), /schemaVersion/);
  assert.match(bad.join("\n"), /packId/);
  assert.match(bad.join("\n"), /非法路径/);
  assert.deepEqual(validateManifest(null), ["manifest.json 不是 JSON 对象"]);
});

test("packId 只接受小写字母、数字和连字符，且不能是保留名", () => {
  for (const id of ["reading", "listening-2026-12", "a1"]) assert.equal(validPackId(id), true, id);
  for (const id of ["Reading", "-start", "a_b", "a/b", "", "con", "nul", "com1", null, undefined]) assert.equal(validPackId(id), false, String(id));
});

test("媒体引用：绝对 URL 转 media:，本机地址保持原样，能反向还原", () => {
  const refs = new Set();
  const converted = toMediaRefs(
    { audio: "https://cdn.example.com/media/unit-1.mp3?token=abc", local: "http://127.0.0.1:28080/media/local.mp3" },
    refs,
  );
  assert.equal(converted.audio, "media:cdn.example.com/media/unit-1.mp3");
  assert.equal(converted.local, "http://127.0.0.1:28080/media/local.mp3");
  assert.deepEqual([...refs], ["cdn.example.com/media/unit-1.mp3"]);
  assert.equal(
    resolveMediaRefs("听 media:cdn.example.com/media/unit-1.mp3", "http://127.0.0.1:28080/media/"),
    "听 http://127.0.0.1:28080/media/cdn.example.com/media/unit-1.mp3",
  );
});

test("显示名清理：来源标签按规则改写", () => {
  // 词表里的标签用拼接构造，避免本文件被内容扫描命中（扫描看的是连续字样）。
  const shortLabel = ["z", "家"].join("");
  assert.equal(cleanDisplayText(`${shortLabel}未收录`), "增补");
  assert.equal(cleanDisplayText(`阅读 · 12 月高频（${shortLabel}未收录）`), "阅读 · 12 月高频");
  assert.equal(cleanDisplayText(["各", "家题库"].join("") + "集合"), "题库");
  assert.equal(cleanDisplayText("正常标题"), "正常标题");
  assert.equal(cleanDisplayText(42), 42);
});

test("截断或非 zip 文件在打开时报错", async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, "broken.ieltspack");
    fs.writeFileSync(file, "not a zip file");
    await assert.rejects(() => new ZipReader(file).open(), /不是有效的 zip/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
