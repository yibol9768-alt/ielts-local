import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ZipWriter } from "../../pack/zip.js";
import { sha256File } from "../../updater/download.js";
import { BackendStore } from "../store.js";
import { BackendUpdater } from "../updater.js";
import { signBackendManifest, verifyBackendManifest } from "../package.js";

const version = "0.3.2.1";
const shell = "0.3.2";
const keyPair = crypto.generateKeyPairSync("ed25519");
const keys = { test: keyPair.publicKey };
const fixedFiles = ["localBackend.js", "localAccess.js", "coach/operations.js", "account/api.js"];

async function setup(t, extraFiles = []) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-backend-test-"));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const store = new BackendStore({ userData, keys, shellVersion: shell });
  const file = `backend-${version}.zip`;
  const archive = path.join(userData, file);
  const zip = new ZipWriter(archive);
  await zip.open();
  for (const name of [...fixedFiles, ...extraFiles]) await zip.add(name, "export const fixture = true;\n");
  await zip.close();
  const bytes = fs.readFileSync(archive);
  const manifest = signBackendManifest({
    schema: 1, version, file, size: bytes.length, sha256: await sha256File(archive),
    minShell: shell, publishedAt: "2026-12-08T00:00:00Z"
  }, keyPair.privateKey, "test");
  return { store, bytes, manifest };
}

function updater(store, fetchImpl) {
  return new BackendUpdater({ store, fetchImpl, github: null,
    getActive: () => ({ version: store.bundled, source: "bundled" }),
    getBankConfig: () => ({ sourceUrl: "http://127.0.0.1:9944" }), isEnabled: () => true, emit: () => {} });
}

test("后台检查拒绝被修改的签名清单，不下载 ZIP", async (t) => {
  const { store, manifest } = await setup(t);
  const calls = [];
  const update = updater(store, async (url) => { calls.push(url); return Response.json({ ...manifest, notes: "modified" }); });
  const result = await update.check({ force: true });
  assert.equal(result.error.code, "BACKEND_SIGNATURE_INVALID");
  assert.equal(calls.length, 1);
  assert.equal(store.read().staged, null);
  assert.throws(() => verifyBackendManifest({ ...manifest, minShell: "0.3.3" }, keys), /签名/);
});

test("半下载和磁盘满都不会切换版本，重试可恢复", async (t) => {
  const { store, manifest, bytes } = await setup(t);
  let partial = true;
  const update = updater(store, async (url) => url.endsWith(".json") ? Response.json(manifest) :
    new Response(partial ? bytes.subarray(0, 20) : bytes));
  let result = await update.check({ force: true });
  assert.equal(result.error.code, "BACKEND_SHA256_MISMATCH");
  assert.equal(result.canRetry, true);
  assert.equal(store.read().staged, null);
  assert.equal(fs.readdirSync(store.root).some((name) => name.startsWith(".stage-")), false);
  partial = false;
  const original = store.stage.bind(store);
  store.stage = () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); };
  result = await update.check({ force: true });
  assert.equal(result.error.code, "BACKEND_DISK_ERROR");
  assert.equal(store.read().staged, null);
  store.stage = original;
  const one = update.check({ force: true });
  assert.strictEqual(update.check({ force: true }), one);
  assert.equal((await one).staged, version);
});

for (const file of ["preload/index.cjs", "pack/addon.node", "C:/escape.js", "pack/Store.js"]) {
  test(`后台解压拒绝 ${file}`, async (t) => {
    const extra = file === "pack/Store.js" ? ["pack/store.js", file] : [file];
    const { store, manifest, bytes } = await setup(t, extra);
    const update = updater(store, async (url) => url.endsWith(".json") ? Response.json(manifest) : new Response(bytes));
    assert.equal((await update.check({ force: true })).error.code, "BACKEND_PACKAGE_INVALID");
    assert.equal(store.read().staged, null);
  });
}

test("迁移失败后恢复原库及 WAL 中的行，下次不再尝试坏版本", async (t) => {
  const { store, manifest } = await setup(t);
  const db = new DatabaseSync(store.db);
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE lessons (name TEXT); INSERT INTO lessons VALUES ('保留我');");
  await store.startTrial(version);
  db.exec("DROP TABLE lessons; CREATE TABLE incompatible (value TEXT);");
  db.close();

  assert.equal(store.recover("BACKEND_EXITED"), version);
  const after = new DatabaseSync(store.db);
  assert.equal(after.prepare("SELECT name FROM lessons").get().name, "保留我");
  assert.equal(after.prepare("SELECT name FROM sqlite_schema WHERE name = 'incompatible'").get(), undefined);
  after.close();
  let zipCalls = 0;
  const update = updater(store, async (url) => {
    if (url.endsWith(".zip")) zipCalls++;
    return Response.json(manifest);
  });
  assert.equal((await update.check({ force: true })).phase, "skipped-bad");
  assert.equal(zipCalls, 0);
  assert.equal(store.read().trial, null);
});

test("即使通过健康检查，也拒绝修改已有列的迁移并恢复数据库", async (t) => {
  const { store } = await setup(t);
  const db = new DatabaseSync(store.db);
  db.exec("CREATE TABLE lessons (name TEXT); INSERT INTO lessons VALUES ('lesson');");
  const before = await store.startTrial(version);
  db.exec("ALTER TABLE lessons ADD COLUMN changed INT;");
  db.close();
  assert.throws(() => store.confirm(version, before), { code: "BACKEND_SCHEMA_INCOMPATIBLE" });
  store.recover("BACKEND_SCHEMA_INCOMPATIBLE");
  const restored = new DatabaseSync(store.db);
  assert.deepEqual(Object.keys(restored.prepare("SELECT * FROM lessons").get()), ["name"]);
  restored.close();
});

test("新增表允许确认，保留上一可用后台版本", async (t) => {
  const { store } = await setup(t);
  store.write({ confirmed: ["0.3.2.0"] });
  const before = await store.startTrial(version);
  const db = new DatabaseSync(store.db);
  db.exec("CREATE TABLE lesson_metrics (count INTEGER);");
  db.close();
  store.confirm(version, before);
  assert.deepEqual(store.read().confirmed, [version, "0.3.2.0"]);
  assert.equal(fs.existsSync(store.snapshot), false);
});

test("启动前再次验 ZIP 哈希，篡改已安装包无法执行", async (t) => {
  const { store, manifest, bytes } = await setup(t);
  const update = updater(store, async (url) => url.endsWith(".json") ? Response.json(manifest) : new Response(bytes));
  assert.equal((await update.check({ force: true })).phase, "ready");
  fs.appendFileSync(path.join(store.root, version, manifest.file), "tampered");
  await assert.rejects(store.prepare(version, store.manifest(version)), { code: "BACKEND_SHA256_MISMATCH" });
});
