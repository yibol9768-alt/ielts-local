import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { promisify } from "node:util";
import { startBankserver, startFakeModel } from "../../../../../../bankserver/test/support/harness.mjs";
import { AccountApi } from "../../account/api.js";
import { AccountStore } from "../../account/store.js";
import { localAccessHeaders, setLocalPort } from "../../localAccess.js";
import { AiRoutes } from "../routes.js";

const run = promisify(execFile);
const admin = new URL("../../../../../../bankserver/accounts-admin.mjs", import.meta.url);
const hour = 3_600_000;

async function localPort() {
  for (let tries = 0; tries < 30; tries++) {
    const port = randomInt(39000, 40000);
    const probe = createServer();
    probe.listen(port, "127.0.0.1");
    try { await once(probe, "listening"); }
    catch (error) { if (error.code === "EADDRINUSE") continue; throw error; }
    await new Promise((resolve) => probe.close(resolve));
    return port;
  }
  throw new Error("没有找到可用的 39xxx 测试端口");
}

const grade = {
  scores: { taskResponse: 6, coherenceAndCohesion: 6, lexicalResource: 6, grammaticalRangeAndAccuracy: 6 },
  annotations: [], rewrite: "Students have time for sports.", improvementChecklist: ["Check agreement."]
};

class TestDb extends DatabaseSync {
  transaction(fn) {
    return () => {
      this.exec("BEGIN");
      try { fn(); this.exec("COMMIT"); }
      catch (error) { this.exec("ROLLBACK"); throw error; }
    };
  }
}

test("临时 bankserver 配合桌面主进程完成登录、重启、刷新、额度与旧码过渡", async (t) => {
  const profile = await mkdtemp(join(tmpdir(), "trainer-login-e2e-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const clockFile = join(profile, "clock-offset");
  const epoch = Date.parse("2027-01-01T00:00:00Z");
  const offset = epoch - Date.now();
  await writeFile(clockFile, String(offset));
  const model = await startFakeModel();
  t.after(() => model.close());
  let invalidSpeaking = 0;
  model.state.reply = (input) => {
    if (!input.response_format) return "测试回复。";
    if (input.messages.at(-1).content.includes('"task":"speaking"')) {
      if (invalidSpeaking > 0) { invalidSpeaking--; return '{"scores":{}}'; }
      return JSON.stringify({ ...grade,
        scores: { fluencyAndCoherence: 6, lexicalResource: 6, grammaticalRangeAndAccuracy: 6, pronunciation: 6 }
      });
    }
    return JSON.stringify(grade);
  };
  const bank = await startBankserver({
    port: await localPort(), model,
    env: { TEST_CLOCK_FILE: clockFile, BANK_ACCOUNTS: "1", BANK_AI_SEGMENT_CONCURRENCY: "8", BANK_AI_READ_SEGMENT_CONCURRENCY: "8",
      BANK_AI_ACCOUNT_CONCURRENCY: "3", BANK_ADMIN_QUOTA_PHOTO: "0" }
  });
  t.after(() => bank.stop());
  const source = `http://127.0.0.1:${bank.port}`;
  const cfg = { sourceUrl: source, accessCode: "" };
  const getBankConfig = () => cfg;
  const file = join(profile, "trainer-account.json");
  const openStore = () => new AccountStore({ file });
  const clock = () => Date.now() + offset + localOffset;
  let account, localOffset = 0, refreshes = 0;
  const fetchImpl = (url, options) => {
    if (url.endsWith("/auth/refresh")) refreshes++;
    return fetch(url, options);
  };
  const reopen = () => new AccountApi({ store: openStore(), getBankConfig, fetchImpl, clock });
  account = reopen();
  t.after(() => clearTimeout(account.timer));
  const db = new TestDb(":memory:");
  const routes = new AiRoutes({ db, getBankConfig, account });
  const local = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    void routes.handle({ req, res, url, path: url.pathname, headers: {},
      json: (status, data) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data))
    });
  });
  local.listen(await localPort(), "127.0.0.1");
  await once(local, "listening");
  setLocalPort(local.address().port);
  t.after(async () => {
    await new Promise((resolve) => { local.close(resolve); local.closeAllConnections(); });
    db.close();
  });
  const localUrl = `http://127.0.0.1:${local.address().port}`;
  const call = (route, body) => fetch(localUrl + "/ai/" + route, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: { ...localAccessHeaders(), "Content-Type": "application/json" },
    signal: AbortSignal.timeout(10_000)
  });
  const form = { phone: "+86 138 0013 8000", password: "local-fixture-password" };
  const chat = () => call("chat", { messages: [{ role: "user", content: "hello" }] });
  const status = async () => {
    const response = await call("status");
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  assert.equal((await account.state()).status, "guest");
  assert.equal((await (await call("status")).json()).code, "AI_LOGIN_REQUIRED");
  const registered = await account.register(form);
  assert.equal(registered.ok, true);
  assert.equal(registered.user.phone, "13800138000");
  assert.deepEqual(Object.keys(registered), ["ok", "user"]);
  assert.equal(registered.user.role, "user");
  assert.equal((await account.state()).quota.features.writing.remaining, 5);
  const roleCommand = (command) => run(process.execPath, [admin.pathname, command, registered.user.phone, "--state-dir", join(bank.root, "state")]);
  await roleCommand("promote");
  const promoted = await account.me();
  assert.equal(promoted.user.role, "admin");
  assert.equal(promoted.quota.features.writing.remaining, 1000);
  const adminStatus = await status();
  assert.equal(adminStatus.user.role, "admin");
  assert.equal(adminStatus.quota.features.photo.unlimited, true);
  assert.equal(adminStatus.quota.features.photo.remaining, null);
  await roleCommand("demote");
  assert.equal((await account.me()).user.role, "user");
  assert.equal((await account.logout()).ok, true);

  cfg.accessCode = bank.code;
  assert.equal((await account.login({ ...form, remember: true })).ok, true);
  assert.equal((await account.state()).legacy.prompt, true);
  const beforeRestart = openStore().read().refreshToken;
  clearTimeout(account.timer);
  account = reopen();
  routes.upstream.account = account;
  const restored = await account.state();
  assert.equal(restored.status, "signedIn");
  assert.equal(restored.legacy.until, (await status()).legacy.until);
  assert.equal(refreshes, 1);
  assert.equal(openStore().read().refreshToken === beforeRestart, false);

  // 仅拨服务端时钟，让三条真实流式请求先收到 TOKEN_EXPIRED，再共享一次刷新。
  await writeFile(clockFile, String(offset + hour + 1_000));
  const beforeRefresh = openStore().read().refreshToken;
  const streams = await Promise.all(Array.from({ length: 3 }, async () => (await chat()).text()));
  for (const stream of streams) {
    assert.match(stream, /event: delta/);
    assert.match(stream, /event: done/);
    assert.doesNotMatch(stream, /event: error/);
  }
  assert.equal(refreshes, 2);
  assert.equal(openStore().read().refreshToken === beforeRefresh, false);
  assert.equal(bank.logs.some(({ event }) => event === "auth_refresh_reuse"), false);
  assert.equal((await status()).account, "account");

  const writing = { task: "task2", question: "Is sport useful?", answer: "Many students has time for sports." };
  for (let i = 0; i < 5; i++) {
    const response = await call("grade/writing", writing);
    assert.equal(response.status, 200, (await response.json()).code);
  }
  const exhausted = await call("grade/writing", writing);
  const over = await exhausted.json();
  assert.equal(exhausted.status, 429);
  assert.equal(over.code, "AI_QUOTA_EXCEEDED");
  assert.deepEqual([over.data.feature, over.data.used, over.data.limit], ["writing", 5, 5]);
  assert.equal(String(over.data.retryAfterSeconds), exhausted.headers.get("retry-after"));
  assert.equal(over.data.resetAt, (await status()).quota.resetAt);
  const spent = (await status()).quota.features;
  assert.deepEqual([spent.writing.remaining, spent.chat.remaining, spent.speaking.remaining], [0, 47, 20]);
  const speaking = { question: "Tell me about sports.", transcript: "I play tennis.", mode: "transcript" };
  const gradeIds = [];
  const request = routes.upstream.request.bind(routes.upstream);
  routes.upstream.request = (options) => {
    if (options.responseType === "grade") gradeIds.push(options.requestId);
    return request(options);
  };
  invalidSpeaking = 1;
  const speak = await call("grade/speaking", speaking);
  assert.equal(speak.status, 200, (await speak.json()).code);
  assert.equal(gradeIds.length, 2);
  assert.ok(gradeIds[0]);
  assert.equal(gradeIds[0], gradeIds[1]);
  const speakingUsed = (await status()).quota.features;
  assert.equal(speakingUsed.chat.remaining, 47);
  assert.equal(speakingUsed.speaking.used, 1);
  invalidSpeaking = 2;
  const failed = await call("grade/speaking", speaking);
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).code, "AI_INVALID_GRADE");
  assert.deepEqual(gradeIds.slice(2), [gradeIds[2], gradeIds[2]]);
  assert.notEqual(gradeIds[2], gradeIds[0]);
  assert.equal((await status()).quota.features.speaking.used, 1);

  localOffset = Date.parse(over.data.resetAt) - epoch + 1_000;
  await writeFile(clockFile, String(offset + localOffset));
  const next = await call("grade/writing", writing);
  assert.equal(next.status, 200);
  await next.text();
  assert.equal((await status()).quota.features.writing.remaining, 4);
  assert.deepEqual(await account.bindLegacy({ code: bank.code }), { ok: true, legacyCodeBound: true });
  assert.equal((await account.state()).legacy.bound, true);

  assert.equal((await account.logout()).ok, true);
  assert.equal(openStore().read(), null);
  const legacy = await status();
  assert.equal(legacy.account, "legacy_code");
  assert.equal(legacy.legacy.active, true);
  assert.equal(legacy.quota.features.writing.remaining, 5);
  assert.equal(cfg.accessCode, bank.code);
  const legacyChat = await chat();
  assert.match(await legacyChat.text(), /event: done/);
  assert.equal((await status()).quota.features.chat.remaining, 49);
  invalidSpeaking = 1;
  const legacySpeak = await call("grade/speaking", speaking);
  assert.equal(legacySpeak.status, 200, (await legacySpeak.json()).code);
  assert.equal((await status()).quota.features.speaking.used, 1);

  const until = "2026-12-31T00:00:00.000Z";
  await run(process.execPath, [admin.pathname, "legacy-until", until, "--state-dir", join(bank.root, "state")]);
  const retired = await call("status");
  assert.equal(retired.status, 401);
  assert.equal((await retired.json()).code, "AI_LEGACY_RETIRED");
  assert.deepEqual((await account.state()).legacy, { has: true, bound: false, retired: true, active: false, until, prompt: false });

  // 其他设备的凭据在改密码或全退后变成被动登出，本机改密后仍可用。
  const otherStore = new AccountStore({ file: join(profile, "other-device.json") });
  const other = new AccountApi({ store: otherStore, getBankConfig, clock });
  t.after(() => clearTimeout(other.timer));
  assert.equal((await account.login({ ...form, remember: false })).ok, true);
  assert.equal((await other.login({ ...form, remember: false })).ok, true);
  const newPassword = "new-local-fixture-password";
  assert.deepEqual(await account.changePassword({ currentPassword: form.password, newPassword }), { ok: true, revokedSessions: 1 });
  assert.equal((await account.state()).signedIn, true);
  assert.equal((await other.me()).code, "TOKEN_INVALID");
  assert.equal((await other.state()).status, "expired");
  assert.equal((await other.login({ ...form, password: newPassword, remember: false })).ok, true);
  assert.deepEqual(await account.logoutAll(), { ok: true, revokedSessions: 2 });
  assert.equal((await account.state()).signedIn, false);
  assert.equal((await other.me()).code, "TOKEN_INVALID");
});
