import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { changeProfileChoice, migrateUserData, prepareUserData } from "../profile.js";

const dbName = "localapp-user.db";

function fixture(t, { current = true, legacy = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-profile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const old = path.join(root, "xxgg-ielts-local");
  const next = path.join(root, "ielts-trainer");
  if (legacy) fs.mkdirSync(old);
  if (current) fs.mkdirSync(next);
  return { root, old, next };
}

function createDb(dir, statements = "") {
  const db = new DatabaseSync(path.join(dir, dbName));
  try {
    db.exec(`CREATE TABLE attempts (id TEXT PRIMARY KEY);
      CREATE TABLE vocab_cards (id TEXT PRIMARY KEY);
      CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE ai_usage_log (id TEXT PRIMARY KEY);
      ${statements}`);
  } finally { db.close(); }
}

function addWalAttempt(root, legacy) {
  const writerDir = path.join(root, "writer");
  fs.mkdirSync(writerDir);
  createDb(writerDir);
  const writer = path.join(writerDir, dbName);
  const db = new DatabaseSync(writer);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; INSERT INTO attempts VALUES ('legacy-wal');");
    // 像意外退出后的旧档案一样，已提交的作答只在 WAL 里，且没有 SHM。
    fs.copyFileSync(writer, path.join(legacy, dbName));
    fs.copyFileSync(`${writer}-wal`, path.join(legacy, `${dbName}-wal`));
  } finally { db.close(); }
}

function bytes(dir) {
  return Object.fromEntries(fs.readdirSync(dir).map((name) => [name, fs.readFileSync(path.join(dir, name))]));
}

function attemptIds(dir) {
  const db = new DatabaseSync(path.join(dir, dbName), { readOnly: true });
  try { return db.prepare("SELECT id FROM attempts ORDER BY id").all().map(({ id }) => id); }
  finally { db.close(); }
}

test("空新档案整体备份，旧 WAL 里的作答和目录内容复制到新档案", (t) => {
  const { root, old, next } = fixture(t);
  addWalAttempt(root, old);
  fs.mkdirSync(path.join(old, "Local Storage"));
  fs.writeFileSync(path.join(old, "Local Storage", "fixture"), "旧写作草稿");
  createDb(next, `INSERT INTO ai_usage_log VALUES ('metadata');
    INSERT INTO kv VALUES ('vocab:settings', '{"goal":15}'), ('ui:speaking-history', '[]'), ('ui:speaking-practiced', '{}');`);
  fs.writeFileSync(path.join(next, "preferences"), "新档案设置");
  const previousDb = fs.readFileSync(path.join(old, dbName));
  const previousWal = fs.readFileSync(path.join(old, `${dbName}-wal`));
  const nextBefore = bytes(next);

  assert.deepEqual(prepareUserData(root, next), { path: next, legacyData: null });
  assert.deepEqual(attemptIds(next), ["legacy-wal"]);
  assert.equal(fs.readFileSync(path.join(next, "Local Storage", "fixture"), "utf8"), "旧写作草稿");
  assert.deepEqual(fs.readFileSync(path.join(old, dbName)), previousDb);
  assert.deepEqual(fs.readFileSync(path.join(old, `${dbName}-wal`)), previousWal);
  assert.equal(fs.existsSync(path.join(old, `${dbName}-shm`)), false);
  const backups = fs.readdirSync(root).filter((name) => name.startsWith("ielts-trainer.empty-"));
  assert.equal(backups.length, 1);
  assert.deepEqual(bytes(path.join(root, backups[0])), nextBefore);
  assert.deepEqual(prepareUserData(root, next), { path: next, legacyData: null }, "复制得到的两份档案不应提示冲突");
});

test("两边都有记录时保留新档案，提示一次，支持选择旧档案和切回", (t) => {
  const { root, old, next } = fixture(t);
  createDb(old, "INSERT INTO kv VALUES ('ui:speaking-history', '[{\"id\":\"old-speaking\"}]');");
  createDb(next, "INSERT INTO vocab_cards VALUES ('new-word');");
  const oldBefore = bytes(old);
  const newBefore = bytes(next);

  let profile = prepareUserData(root, next);
  assert.equal(profile.path, next);
  assert.deepEqual(profile.legacyData, { path: old, active: "current", prompt: true });
  assert.deepEqual(bytes(old), oldBefore);
  assert.deepEqual(bytes(next), newBefore);
  assert.deepEqual(changeProfileChoice(profile), { ok: true, restart: false });
  assert.equal(prepareUserData(root, next).legacyData.prompt, false);
  assert.deepEqual(changeProfileChoice(profile, "legacy"), { ok: true, restart: true });

  profile = prepareUserData(root, next);
  assert.equal(profile.path, old);
  assert.deepEqual(profile.legacyData, { path: old, active: "legacy", prompt: false });
  assert.deepEqual(changeProfileChoice(profile, "current"), { ok: true, restart: true });
  assert.equal(prepareUserData(root, next).path, next);
  assert.deepEqual(bytes(old), oldBefore);
  assert.deepEqual(fs.readFileSync(path.join(next, dbName)), newBefore[dbName]);
});

test("新档案改名后复制失败，旧档案字节保持原样，新档案恢复", (t) => {
  const { root, old, next } = fixture(t);
  addWalAttempt(root, old);
  fs.writeFileSync(path.join(old, "settings"), "旧设置");
  fs.writeFileSync(path.join(next, "settings"), "新设置");
  const oldBefore = bytes(old);
  const nextBefore = bytes(next);
  let failedAfterBackup = false;
  const copy = fs.cpSync;
  const mock = t.mock.method(fs, "cpSync", (source, dest, options) => {
    if (source !== old) return copy(source, dest, options);
    failedAfterBackup = !fs.existsSync(next) && fs.readdirSync(root).some((name) => name.startsWith("ielts-trainer.empty-"));
    fs.mkdirSync(dest);
    fs.writeFileSync(path.join(dest, "partial"), "未完成的复制");
    throw Object.assign(new Error("injected disk full"), { code: "ENOSPC" });
  });
  const warn = t.mock.method(console, "warn", () => {});

  assert.deepEqual(prepareUserData(root, next), { path: next, legacyData: null });
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(failedAfterBackup, true);
  assert.ok(warn.mock.calls.some(({ arguments: args }) => args.includes("ENOSPC")));
  assert.deepEqual(bytes(old), oldBefore);
  assert.deepEqual(bytes(next), nextBefore);
  assert.deepEqual(fs.readdirSync(root).sort(), [".ielts-trainer-migration.lock", "ielts-trainer", "writer", "xxgg-ielts-local"]);
});

test("只有旧档案时沿用改名迁移", (t) => {
  const { root, old, next } = fixture(t, { current: false });
  createDb(old, "INSERT INTO attempts VALUES ('legacy-only');");
  assert.equal(migrateUserData(root, next), undefined);
  assert.equal(fs.existsSync(old), false);
  assert.deepEqual(attemptIds(next), ["legacy-only"]);
});

test("只有新档案时原样打开，显式 userData 跳过迁移", (t) => {
  const { root, old, next } = fixture(t, { legacy: false });
  createDb(next, "INSERT INTO attempts VALUES ('new-only');");
  const before = bytes(next);
  assert.deepEqual(prepareUserData(root, next), { path: next, legacyData: null });
  const override = path.join(root, "isolated-profile");
  fs.mkdirSync(old);
  createDb(old, "INSERT INTO attempts VALUES ('older');");
  assert.deepEqual(prepareUserData(root, next, override), { path: override, legacyData: null });
  assert.deepEqual(bytes(next), before);
  assert.deepEqual(fs.readdirSync(root).sort(), ["ielts-trainer", "xxgg-ielts-local"]);
});

test("较早的实例在备份后中断，下次启动先恢复备份再迁移", (t) => {
  const { root, old, next } = fixture(t);
  createDb(old, "INSERT INTO attempts VALUES ('recovered-after-crash');");
  fs.writeFileSync(path.join(next, "settings"), "新设置");
  const work = `${next}.migration`;
  const backup = `${next}.empty-interrupted`;
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(work, "backup.json"), JSON.stringify(path.basename(backup)));
  fs.renameSync(next, backup);

  assert.deepEqual(prepareUserData(root, next), { path: next, legacyData: null });
  assert.deepEqual(attemptIds(next), ["recovered-after-crash"]);
  assert.equal(fs.existsSync(work), false);
  const backups = fs.readdirSync(root).filter((name) => name.startsWith("ielts-trainer.empty-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(root, backups[0], "settings"), "utf8"), "新设置");
  assert.deepEqual(attemptIds(old), ["recovered-after-crash"]);
});

test("已有实例正在备份时不打开或更改进行中的档案", (t) => {
  const { root, old, next } = fixture(t);
  createDb(old, "INSERT INTO attempts VALUES ('old');");
  const lock = new DatabaseSync(path.join(root, ".ielts-trainer-migration.lock"));
  lock.exec("BEGIN IMMEDIATE");
  const before = bytes(old);
  try {
    assert.deepEqual(prepareUserData(root, next), { path: next, legacyData: null, busy: true });
    assert.deepEqual(bytes(old), before);
    assert.deepEqual(fs.readdirSync(next), []);
  } finally { lock.close(); }
});
