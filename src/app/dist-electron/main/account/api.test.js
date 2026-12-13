import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AccountApi } from "./api.js";
import { AccountStore } from "./store.js";
import { AiUpstream } from "../ai/upstream.js";

const sourceUrl = "https://bank.example";
const user = { id: 1, phone: "13800001234", role: "admin", activeSessions: 1, legacyCodeBound: false };
const phoneForm = { phone: user.phone, password: "fake-password" };

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-account-api-"));
  const config = { sourceUrl, accessCode: "135790" };
  const store = new AccountStore({ file: path.join(dir, "trainer-account.json") });
  const requests = [];
  const auth = { clock: Date.now(), networkError: false, invalid: false, refreshGuard: null, refreshes: 0 };
  const tokenData = (n) => ({ accessToken: "access-" + n, refreshToken: "refresh-" + n,
    accessExpiresAt: new Date(auth.clock + 3_600_000).toISOString() });
  const fetchImpl = async (url, opts) => {
    const route = new URL(url).pathname;
    requests.push({ url, route, headers: opts.headers, body: JSON.parse(opts.body ?? "{}") });
    if (auth.networkError) throw new TypeError("fixture network error");
    if (route.endsWith("/refresh")) {
      auth.refreshes++;
      await auth.refreshGuard;
      if (auth.invalid) return Response.json({ error: "TOKEN_INVALID", message: "登录已失效。" }, { status: 401 });
      return Response.json(tokenData(auth.refreshes));
    }
    if (route.endsWith("/me")) return Response.json({ user: auth.loginUser ?? user, quota: { day: "fixture" } });
    if (route.endsWith("/login") || route.endsWith("/register")) return Response.json({ user: auth.loginUser ?? user, ...tokenData(0) });
    if (route.endsWith("/status")) return Response.json({ capabilities: { chat: true }, quota: { day: "legacy" } });
    if (route.endsWith("/logout")) return Response.json({ ok: true });
    if (route.endsWith("/delete")) {
      if (JSON.parse(opts.body).password !== phoneForm.password) {
        return Response.json({ error: "WRONG_PASSWORD", message: "密码不对。" }, { status: 403 });
      }
      await auth.deleteGuard;
      return Response.json({ ok: true });
    }
    if (route.endsWith("/legacy-code/bind")) {
      if (auth.rejectBind) return Response.json({ error: "BAD_ACCESS_CODE", message: "访问码不对。" }, { status: 403 });
      return Response.json({ user: { ...user, legacyCodeBound: true } });
    }
    assert.fail(route);
  };
  const reopen = () => new AccountApi({ store: new AccountStore({ file: store.file }), getBankConfig: () => config,
    fetchImpl, clock: () => auth.clock });
  const account = new AccountApi({ store, getBankConfig: () => config, fetchImpl, clock: () => auth.clock });
  t.after(() => { clearTimeout(account.timer); fs.rmSync(dir, { recursive: true, force: true }); });
  return { config, store, account, requests, auth, reopen };
}

test("注销需要正确密码，成功后清除本机账号会话并广播", async (t) => {
  const { account, store, requests, reopen } = setup(t);
  assert.equal((await account.deleteAccount({ password: phoneForm.password })).code, "LOGIN_REQUIRED");
  await account.login(phoneForm);
  const events = [];
  account.onChange((state) => events.push(state));

  assert.equal((await account.deleteAccount({ password: "wrong" })).code, "WRONG_PASSWORD");
  assert.equal(store.read().refreshToken, "refresh-0");
  assert.equal(account.snapshot().signedIn, true);
  assert.deepEqual(await account.deleteAccount({ password: phoneForm.password }), { ok: true });
  assert.deepEqual(requests.filter(({ route }) => route.endsWith("/delete")).map(({ headers, body }) =>
    [headers.Authorization, body.password]), [["Bearer access-0", "wrong"], ["Bearer access-0", phoneForm.password]]);
  assert.equal(store.read(), null);
  assert.equal(events.at(-1).status, "guest");
  assert.equal(events.at(-1).legacy.has, true);
  assert.equal((await reopen().state()).signedIn, false);
});

test("迟到的注销回包保留另一个账号的登录，同一账号的新会话也会清除", async (t) => {
  const { account, store, auth } = setup(t);
  await account.login(phoneForm);
  for (const loginUser of [{ ...user, id: 2, phone: "13800001235" }, null]) {
    const pending = Promise.withResolvers();
    auth.deleteGuard = pending.promise;
    const deletion = account.deleteAccount({ password: phoneForm.password });
    if (loginUser) auth.loginUser = loginUser;
    await account.login({ ...phoneForm, phone: (auth.loginUser ?? user).phone });
    pending.resolve();
    assert.deepEqual(await deletion, { ok: true });
    assert.equal(account.snapshot().signedIn, Boolean(loginUser));
    assert.equal(store.read()?.user.id ?? null, loginUser?.id ?? null);
  }
});

test("默认绑定本机保存的旧码，手输可覆盖失效旧码或补上缺失旧码", async (t) => {
  const { account, config, auth, requests } = setup(t);
  await account.login(phoneForm);
  auth.rejectBind = true;
  assert.equal((await account.bindLegacy()).code, "BAD_ACCESS_CODE");
  auth.rejectBind = false;
  assert.deepEqual(await account.bindLegacy({ code: " 246810 " }), { ok: true, legacyCodeBound: true });
  assert.equal(account.snapshot().legacy.bound, true);
  assert.equal(account.snapshot().legacy.prompt, false);
  assert.deepEqual(await account.bindLegacy({}), { ok: true, legacyCodeBound: true });
  config.accessCode = "";
  assert.equal((await account.bindLegacy()).code, "BAD_ACCESS_CODE");
  assert.equal((await account.bindLegacy({ code: "987654" })).ok, true);
  assert.deepEqual(requests.filter(({ route }) => route.endsWith("/bind")).map(({ body }) => body.code),
    ["135790", "246810", "135790", "987654"]);
});

test("预刷新单飞，轮换先写回，迟到的 401 共用已换发令牌", async (t) => {
  const { account, store, auth, requests } = setup(t);
  const logged = await account.login(phoneForm);
  assert.equal(logged.ok, true);
  assert.equal(logged.user.phone, user.phone);
  assert.equal(logged.user.role, "admin");
  assert.equal("accessToken" in logged, false);
  assert.equal(store.read().refreshToken, "refresh-0");
  assert.equal((await account.state()).legacy.prompt, true);
  assert.equal((await account.me()).user.role, "admin");
  auth.clock += 3_500_000;
  const sameSource = { source: sourceUrl, accessCode: "135790" };
  const creds = await Promise.all(Array.from({ length: 3 }, () => account.aiCredentials(sameSource)));
  assert.deepEqual(creds.map((c) => c.token), ["access-1", "access-1", "access-1"]);
  assert.equal(store.read().refreshToken, "refresh-1");
  assert.equal(await account.retryAccess(creds[0].session, "access-0"), "access-1");
  assert.equal(auth.refreshes, 1);
  assert.deepEqual(requests.filter(({ route }) => route.endsWith("/refresh")).map(({ body }) => body.refreshToken), ["refresh-0"]);
});

test("断网保留缓存和会话，确定失效后清令牌并阻止静默回退访问码", async (t) => {
  const { account, store, auth, reopen } = setup(t);
  assert.equal((await account.register(phoneForm)).ok, true);
  auth.networkError = true;
  const restarted = reopen();
  t.after(() => clearTimeout(restarted.timer));
  assert.deepEqual(await restarted.me().then(({ ok, code }) => [ok, code]), [false, "NETWORK"]);
  const offline = await restarted.state();
  assert.equal(offline.signedIn, true);
  assert.equal(offline.status, "offline");
  assert.equal(offline.quota.day, "fixture");
  assert.equal(store.read().refreshToken, "refresh-0");
  auth.networkError = false;
  auth.invalid = true;
  assert.equal((await restarted.me()).code, "TOKEN_INVALID");
  assert.deepEqual(await restarted.state().then(({ signedIn, status, quota }) => [signedIn, status, quota?.day]),
    [false, "expired", "fixture"]);
  assert.equal(restarted.store.read(), null);
  await assert.rejects(restarted.aiCredentials({ source: sourceUrl, accessCode: "135790" }), { code: "LOGIN_REQUIRED" });
  assert.equal((await restarted.logout()).ok, true);
  const legacy = await restarted.state();
  assert.equal(legacy.legacy.has, true);
  assert.equal(legacy.quota.day, "legacy");
});

test("不记住登录，重启后无账号会话，迁移提示只登记一次", async (t) => {
  const { account, store, reopen } = setup(t);
  assert.equal((await account.login({ ...phoneForm, remember: false })).ok, true);
  assert.equal(store.read(), null);
  assert.equal((await account.state()).legacy.prompt, true);
  const restarted = reopen();
  assert.equal((await restarted.state()).signedIn, false);
  assert.equal((await restarted.login({ ...phoneForm, remember: false })).ok, true);
  assert.equal((await restarted.state()).legacy.prompt, false);
  t.after(() => clearTimeout(restarted.timer));
});

test("退出与单飞刷新并发，本机立即退出并通知服务端吊销换发后的会话", async (t) => {
  const { account, store, requests, auth } = setup(t);
  await account.login(phoneForm);
  const guard = Promise.withResolvers();
  auth.refreshGuard = guard.promise;
  auth.clock += 3_500_000;
  const pending = account.aiCredentials({ source: sourceUrl, accessCode: "135790" });
  const rejection = assert.rejects(pending, { code: "LOGIN_REQUIRED" });
  await account.logout();
  assert.equal(store.read(), null);
  assert.equal((await account.state()).signedIn, false);
  guard.resolve();
  await rejection;
  assert.equal(requests.find(({ route }) => route.endsWith("/logout")).body.refreshToken, "refresh-1");
  assert.equal(store.read(), null);
});

test("改题库源不会转送先前的账号令牌", async (t) => {
  const { account, config, requests } = setup(t);
  await account.login(phoneForm);
  config.sourceUrl = "https://other.example";
  assert.equal((await account.state()).signedIn, false);
  assert.equal(requests.some(({ url, headers }) => url.startsWith(config.sourceUrl) && headers.Authorization), false);
});

test("AI 仅重放一次 TOKEN_EXPIRED，后续 401 进入 expired", async (t) => {
  const { account, config, auth } = setup(t);
  await account.login(phoneForm);
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    sent.push(options.headers);
    return Response.json({ error: "TOKEN_EXPIRED" }, { status: 401 });
  });
  const ai = new AiUpstream(null, () => config, account);
  await assert.rejects(ai.chat(null, { messages: [{ role: "user", content: "test" }], onDelta: () => assert.fail() }),
    { code: "AI_LOGIN_REQUIRED" });
  const requestId = sent[0]["X-AI-Request-Id"];
  assert.match(requestId, /^[a-f\d-]{36}$/);
  assert.deepEqual(sent, ["access-0", "access-1"].map((token) => ({
    Authorization: "Bearer " + token, "X-AI-Feature": "chat", "Content-Type": "application/json", "X-AI-Request-Id": requestId
  })));
  assert.equal(auth.refreshes, 1);
  assert.equal((await account.state()).status, "expired");
});

test("流式聊天一旦产生 delta，连接断开后不重放", async (t) => {
  const { account, config, auth } = setup(t);
  await account.login(phoneForm);
  const resumed = Promise.withResolvers();
  const get = t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    async start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"片段"}}]}\n\n'));
      await resumed.promise;
      controller.error(new TypeError("fixture disconnect"));
    }
  }), { headers: { "Content-Type": "text/event-stream" } }));
  const ai = new AiUpstream(null, () => config, account);
  const chunks = [];
  await assert.rejects(ai.chat(null, { messages: [{ role: "user", content: "test" }], onDelta: (delta) => {
    chunks.push(delta);
    resumed.resolve();
  } }), { code: "NETWORK" });
  assert.deepEqual(chunks, ["片段"]);
  assert.equal(get.mock.callCount(), 1);
  assert.equal(auth.refreshes, 0);
  assert.equal((await account.state()).status, "offline");
});
