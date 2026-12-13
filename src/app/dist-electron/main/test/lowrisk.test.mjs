// localapp: 客户端低风险项（L1 访问码加密存储、L2 题库源必须 https、L3 缺 sha256 拒绝安装）的单元测试。
// 直接跑：node --test dist-electron/main/test/lowrisk.test.mjs
// 不依赖 Electron：safeStorage 由测试注入一个假实现。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  BankConfigStore, encryptionAvailable, packChecksum, validateSourceUrl, DEFAULT_BANK_SOURCE
} from "../bankConfigStore.js";

const SECRET = "SECRET-code-9f3a";
const SOURCE = "https://bank.example.com";

function fakeSafeStorage({ available = true, backend = "gnome_libsecret" } = {}) {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from("fake-enc:" + text, "utf8"),
    decryptString: (buf) => {
      const text = Buffer.from(buf).toString("utf8");
      if (!text.startsWith("fake-enc:")) throw new Error("bad ciphertext");
      return text.slice("fake-enc:".length);
    }
  };
}

function tempStore(safeStorage, mode = 0o644) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bank-config-"));
  const file = path.join(dir, "trainer-bank.json");
  fs.writeFileSync(file, JSON.stringify({ sourceUrl: SOURCE, accessCode: SECRET }), { mode });
  fs.chmodSync(file, mode);
  const logs = [];
  const store = new BankConfigStore({ file, safeStorage, log: (...args) => logs.push(args.join(" ")) });
  return { dir, file, store, logs };
}

test("L1 旧版明文访问码在启动时迁移为密文并删除明文", () => {
  const { dir, file, store } = tempStore(fakeSafeStorage());
  assert.equal(store.read().accessCode, SECRET);

  const result = store.migrate();
  assert.deepEqual(result, { migrated: true, encrypted: true });

  const bytes = fs.readFileSync(file, "utf8");
  assert.ok(!bytes.includes(SECRET), "落盘文件里不能出现明文访问码");
  const raw = JSON.parse(bytes);
  assert.equal("accessCode" in raw, false, "迁移后必须删除明文字段");
  assert.equal(typeof raw.accessCodeCipher, "string");
  assert.equal(raw.sourceUrl, SOURCE);

  const config = store.read();
  assert.equal(config.accessCode, SECRET, "读出来仍是原访问码");
  assert.equal("accessCodeCipher" in config, false, "密文字段不能传给渲染层");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "配置文件权限必须是 0600");
  assert.deepEqual(fs.readdirSync(dir), ["trainer-bank.json"], "原子写不能留下临时文件");

  assert.deepEqual(store.migrate(), { migrated: false, encrypted: true }, "再迁移一次是空操作");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("L1 保存新访问码时加密落盘，读回一致", () => {
  const { dir, file, store } = tempStore(fakeSafeStorage(), 0o644);
  store.migrate();
  const saved = store.write({ sourceUrl: SOURCE, accessCode: "  NEXT-code  " });
  assert.equal(saved.accessCode, "NEXT-code");
  const bytes = fs.readFileSync(file, "utf8");
  assert.ok(!bytes.includes("NEXT-code"));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(store.read().accessCode, "NEXT-code");
  // 清空访问码：两个字段都不留
  store.write({ sourceUrl: SOURCE, accessCode: "" });
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal("accessCode" in raw || "accessCodeCipher" in raw, false);
  assert.equal(store.read().accessCode, "");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("L1 safeStorage 不可用时保持旧明文行为并记录日志", () => {
  const { dir, file, store, logs } = tempStore(fakeSafeStorage({ available: false }), 0o644);
  const result = store.migrate();
  assert.equal(result.migrated, false);
  assert.equal(result.reason, "safeStorage-unavailable");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.accessCode, SECRET, "不可用时保留旧行为，不能把访问码弄丢");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, "仍然收紧权限");
  assert.ok(logs.some((line) => /safeStorage 不可用/.test(line)), "必须记录一条日志");
  assert.equal(store.read().accessCode, SECRET);
  // 写入新码同样退回明文
  store.write({ sourceUrl: SOURCE, accessCode: "legacy-code" });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).accessCode, "legacy-code");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("L1 Linux basic_text 后端按不可用处理", () => {
  assert.equal(encryptionAvailable(fakeSafeStorage({ available: true, backend: "basic_text" })), false);
  assert.equal(encryptionAvailable(fakeSafeStorage({ available: true, backend: "gnome_libsecret" })), true);
  assert.equal(encryptionAvailable(fakeSafeStorage({ available: false })), false);
  assert.equal(encryptionAvailable(null), false);
});

test("L1 密文损坏时按未设置处理，不抛异常", () => {
  const { dir, file, store, logs } = tempStore(fakeSafeStorage());
  fs.writeFileSync(file, JSON.stringify({ sourceUrl: SOURCE, accessCodeCipher: "safeStorage:v1:bm90LWEtY2lwaGVy" }));
  assert.equal(store.read().accessCode, "");
  assert.ok(logs.some((line) => /解密失败/.test(line)));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("L1 钥匙串授权失败时保存地址不改密文，拒绝清空或覆盖，重新授权可读", (t) => {
  const storage = fakeSafeStorage();
  const { dir, file, store, logs } = tempStore(storage);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  store.migrate();
  const original = store.raw().accessCodeCipher;
  const denied = new BankConfigStore({ file, safeStorage: {
    ...storage,
    decryptString() { throw new Error(SECRET); }
  }, log: (line) => logs.push(line) });

  assert.equal(denied.read().accessCodeUnreadable, true);
  assert.equal(denied.read().accessCode, "");
  assert.equal(denied.write({ sourceUrl: "https://other.example" }).accessCodeUnreadable, true);
  const saved = fs.readFileSync(file, "utf8");
  for (const accessCode of ["", "replacement"]) {
    assert.throws(() => denied.write({ accessCode }), { code: "ACCESS_CODE_UNREADABLE" });
    assert.equal(fs.readFileSync(file, "utf8"), saved);
  }
  assert.equal(denied.raw().accessCodeCipher, original);
  assert.equal(logs.filter((line) => line.includes("解密失败")).length, 1);
  assert.ok(logs.every((line) => !line.includes(SECRET) && !line.includes(original)));
  const reopened = new BankConfigStore({ file, safeStorage: storage });
  assert.deepEqual(reopened.read(), { sourceUrl: "https://other.example", accessCode: SECRET });
});

test("L2 非本机地址必须 https", () => {
  for (const url of [SOURCE, "https://sub.example.com/bank/", "https://127.0.0.1:4443", "https://localhost"]) {
    assert.equal(validateSourceUrl(url).ok, true, url);
  }
  for (const url of ["http://127.0.0.1:28080", "http://localhost:18780", "http://[::1]:9000", "http://127.0.0.1/bank/"]) {
    assert.equal(validateSourceUrl(url).ok, true, url);
  }
  assert.equal(validateSourceUrl("https://bank.example.com///").url, "https://bank.example.com");
  for (const url of ["http://bank.example.com", "http://192.168.1.20:8080", "http://10.0.0.5", "http://bank.example.com/bank"]) {
    const result = validateSourceUrl(url);
    assert.equal(result.ok, false, url);
    assert.equal(result.code, "INSECURE_SOURCE_URL", url);
    assert.match(result.error, /HTTPS/);
  }
  for (const url of ["ftp://bank.example.com", "file:///tmp/x", "https://user:pw@bank.example.com", "not a url", "https://"]) {
    const result = validateSourceUrl(url);
    assert.equal(result.ok, false, url);
    assert.equal(result.code, "INVALID_SOURCE_URL", url);
  }
  assert.equal(validateSourceUrl("").code, "SOURCE_NOT_CONFIGURED");
  assert.deepEqual(validateSourceUrl("", { allowEmpty: true }), { ok: true, url: "" });
  const dflt = validateSourceUrl(DEFAULT_BANK_SOURCE);
  assert.equal(dflt.ok, true, "默认选题库地址必须合法");
});

test("L2 保存非 https 的非本机地址被拒绝，原配置不变", () => {
  const { dir, file, store } = tempStore(fakeSafeStorage());
  store.migrate();
  const before = fs.readFileSync(file, "utf8");
  assert.throws(() => store.write({ sourceUrl: "http://bank.example.com", accessCode: SECRET }),
    (error) => error.code === "INSECURE_SOURCE_URL" && /HTTPS/.test(error.message));
  assert.equal(fs.readFileSync(file, "utf8"), before, "拒绝保存时不能改动文件");
  // 本机 http 源可以保存
  assert.equal(store.write({ sourceUrl: "http://127.0.0.1:28080", accessCode: SECRET }).sourceUrl, "http://127.0.0.1:28080");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("L3 题库目录缺 sha256 的包不能下载安装", () => {
  const digest = "a".repeat(64);
  assert.equal(packChecksum({ sha256: digest }), digest);
  assert.equal(packChecksum({ sha256: digest.toUpperCase() }), digest, "大小写归一");
  assert.equal(packChecksum({ sha256: `  ${digest}  ` }), digest);
  for (const pack of [{}, { sha256: null }, { sha256: "" }, { sha256: "abc" }, { sha256: digest + "0" }, { sha256: 42 }, null, undefined]) {
    assert.equal(packChecksum(pack), null, JSON.stringify(pack));
  }
});
