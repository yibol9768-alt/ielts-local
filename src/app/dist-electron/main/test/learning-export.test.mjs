// 导出学习档案：快照含 WAL 中已提交的数据；敏感键和非档案表进 excluded；清单摘要可复核；页面键按白名单过滤
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { buildLearningArchive, desktopSourceId, encode, writeArchiveFile, defaultArchiveName } from "../learningExport.js";

function profile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "learning-export-"));
  const db = new DatabaseSync(path.join(dir, "localapp-user.db"));
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE attempts (id TEXT PRIMARY KEY, kind TEXT NOT NULL, unit_id TEXT, channel TEXT, created_at TEXT NOT NULL, elapsed_seconds INTEGER, correct INTEGER, total INTEGER, graded INTEGER, payload TEXT, result TEXT);
    CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT, updated_at TEXT);
    CREATE TABLE vocab_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, entry_id TEXT, book TEXT, at TEXT NOT NULL, kind TEXT, mode TEXT, rating INTEGER, correct INTEGER, ms INTEGER);
    CREATE TABLE speaking_audio (id TEXT PRIMARY KEY, data BLOB);`);
  db.prepare("INSERT INTO attempts VALUES (?,?,?,?,?,?,?,?,?,?,?)").run("a1", "exam", "u1", "reading", "2026-12-01T00:00:00.000Z", 600, 5, 13, 1, "{}", "{}");
  db.prepare("INSERT INTO kv VALUES (?,?,?)").run("vocab:settings", '{"newPerDay":20}', "x");
  db.prepare("INSERT INTO kv VALUES (?,?,?)").run("bank:accessCode", '"secret"', "x");
  db.prepare("INSERT INTO vocab_log(entry_id,book,at,kind,ms) VALUES (?,?,?,?,?)").run("en-1", "b", "2026-12-01T00:00:00.000Z", "new", 9007199254740993n);
  db.prepare("INSERT INTO speaking_audio VALUES (?,?)").run("s1", Buffer.from("x"));
  return { dir, db };
}

test("导出含 WAL 里已提交的记录，排除敏感键和录音表，摘要与记录一致", async () => {
  const { dir, db } = profile();
  try {
    // 连接未关闭：最新写入只在 -wal 里
    db.prepare("INSERT INTO attempts VALUES (?,?,?,?,?,?,?,?,?,?,?)").run("a2", "exam", "u2", "listening", "2026-12-02T00:00:00.000Z", 1, 1, 1, 1, "{}", "{}");
    assert.ok(fs.statSync(path.join(dir, "localapp-user.db-wal")).size > 0);
    const data = await buildLearningArchive(dir, { renderer: { "trainer.prefs.v1": '{"theme":"dark"}', "trainer.exam.v1:u1": "{}", "token": "x", "trainer.bankConfig": "y" } });
    const { manifest, records } = JSON.parse(data.toString("utf8"));
    assert.equal(manifest.format, "ielts-learning");
    assert.equal(manifest.formatVersion, 1);
    assert.equal(manifest.sourceId, desktopSourceId(dir));
    assert.deepEqual(records.attempts.map((r) => r.id), ["a1", "a2"]);
    assert.deepEqual(records.kv.map((r) => r.k), ["vocab:settings"]);
    assert.ok(manifest.excluded.includes("bank:accessCode"));
    assert.ok(manifest.excluded.includes("speaking_audio"));
    assert.ok(!data.toString("utf8").includes("secret"));
    // 超出安全整数的值不丢精度
    assert.deepEqual(records.vocab_log[0].ms, { sqliteInteger: "9007199254740993" });
    assert.deepEqual(records.web_records.map((r) => r.id), ["trainer.exam.v1:u1", "trainer.prefs.v1"]);
    assert.equal(manifest.counts.attempts, 2);
    assert.equal(manifest.recordsSha256, crypto.createHash("sha256").update(encode(records)).digest("hex"));
    // 导出不改原库
    assert.equal(db.prepare("SELECT count(*) n FROM attempts").get().n, 2);
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("没有数据库时报 NO_DATA；写文件先写临时文件再改名", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "learning-export-empty-"));
  try {
    await assert.rejects(buildLearningArchive(dir), (e) => e.code === "NO_DATA");
    const file = path.join(dir, defaultArchiveName(new Date(2026, 11, 8)));
    assert.match(path.basename(file), /20261208\.json$/);
    await writeArchiveFile(file, Buffer.from("{}"));
    assert.equal(fs.readFileSync(file, "utf8"), "{}");
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes(".part-")), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
