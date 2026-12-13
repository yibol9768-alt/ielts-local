import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AccountStore } from "./store.js";

const fixture = { source: "https://bank.example", refreshToken: "fixture-refresh", accessToken: "fixture-access" };

function setup(t, safeStorage) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-account-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "trainer-account.json");
  const reopen = () => new AccountStore({ file, safeStorage });
  return { dir, file, reopen, store: reopen() };
}

test("safeStorage 密文、设备 ID 和首次提示可跨启动恢复", (t) => {
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value.split("").reverse().join("")),
    decryptString: (value) => String(value).split("").reverse().join("")
  };
  const { file, store, reopen } = setup(t, safeStorage);
  const deviceId = store.deviceId();
  assert.match(deviceId, /^[a-f0-9]{32}$/);
  store.save(fixture);
  assert.equal(store.plaintext, false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const raw = fs.readFileSync(file, "utf8");
  assert.match(raw, /safeStorage:v1:/);
  assert.doesNotMatch(raw, /fixture-refresh|fixture-access/);
  assert.equal(store.markLegacyPrompted(fixture.source, 1), true);
  const opened = reopen();
  assert.equal(opened.read().refreshToken, fixture.refreshToken);
  assert.equal(opened.deviceId(), deviceId);
  assert.equal(opened.markLegacyPrompted(fixture.source, 1), false);
  assert.equal(opened.markLegacyPrompted("https://other.example", 1), true);
  opened.clear();
  assert.equal(reopen().read(), null);
  assert.equal(reopen().deviceId(), deviceId);
});

test("没有系统钥匙串时以 0600 保存，轮换失败不破坏现有文件", (t) => {
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "basic_text",
    encryptString: () => assert.fail("固定密钥后端不能用于加密"),
    decryptString: () => assert.fail("明文无需解密")
  };
  const { dir, file, store, reopen } = setup(t, safeStorage);
  store.save(fixture);
  assert.equal(store.plaintext, true);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /fixture-access/);
  const before = fs.statSync(file).ino;
  const rename = t.mock.method(fs, "renameSync", () => { throw new Error("fixture rename failure"); });
  assert.throws(() => store.save({ ...fixture, refreshToken: "new-refresh" }), /fixture rename failure/);
  assert.deepEqual(fs.readdirSync(dir), ["trainer-account.json"]);
  assert.equal(reopen().read().refreshToken, fixture.refreshToken);
  rename.mock.restore();
  store.save({ ...fixture, refreshToken: "new-refresh" });
  assert.notEqual(fs.statSync(file).ino, before);
  assert.equal(reopen().read().refreshToken, "new-refresh");
});
