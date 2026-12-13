// @vitest-environment jsdom
// C02 WebAPI 跨层测试（需 VITE_WEB=1，真实 startWebApi + 分账号 SQLite）：
// 覆盖 VR-08b Web 卸载单次 keepalive 原子提交（beforeunload/pagehide/visibilitychange）、
// VR-12 跨 flush 重试同 opId/Idempotency-Key 去重、旧 WebAPI 404/40404 平滑降级对照、
// 以及 Web 离线持久化队列按账号严格隔离（A 断网退出 -> B 登录零污染 -> A 联网重登自动续传）。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeDueCard,
  nodeHttpFetch,
  spawnHarness,
  waitUntil,
  writeEvidence,
  type HarnessClient
} from "../vocab-review/test-utils";

type FetchInterceptor = (
  url: string,
  init: RequestInit | undefined,
  forward: () => Promise<Response>
) => Promise<Response>;

let harness: HarnessClient;
let webInfo: { port: number; origin: string; apiBase: string; bookId: string };
let activeInterceptor: FetchInterceptor | null = null;
const cookieJar = new Map<string, string>();
const recordedRequests: Array<{ method: string; path: string; keepalive?: boolean; idempotencyKey?: string; expectedAccount?: string; body?: any }> = [];
const addedWindowListeners: Array<{ type: string; listener: EventListenerOrEventListenerObject; options?: any }> = [];
const trackedTimeouts = new Set<number>();
const origAddEventListener = window.addEventListener.bind(window);
const origRemoveEventListener = window.removeEventListener.bind(window);
const origSetTimeout = window.setTimeout.bind(window);
const origClearTimeout = window.clearTimeout.bind(window);

function installWindowTracker() {
  window.addEventListener = ((type: string, listener: any, options?: any) => {
    addedWindowListeners.push({ type, listener, options });
    return origAddEventListener(type, listener, options);
  }) as any;
  window.setTimeout = ((fn: any, ms?: number, ...args: any[]) => {
    const id = origSetTimeout(() => {
      trackedTimeouts.delete(id);
      if (typeof fn === "function") fn(...args);
    }, ms) as unknown as number;
    trackedTimeouts.add(id);
    return id as any;
  }) as any;
  window.clearTimeout = ((id: any) => {
    trackedTimeouts.delete(id);
    return origClearTimeout(id);
  }) as any;
}

function clearTrackedPageState() {
  for (const id of trackedTimeouts) origClearTimeout(id);
  trackedTimeouts.clear();
  for (const item of addedWindowListeners.splice(0)) {
    origRemoveEventListener(item.type, item.listener, item.options);
  }
}

function rewriteToWebApi(urlStr: string): string {
  const u = new URL(urlStr, "http://localhost");
  const idx = u.pathname.indexOf("/api/");
  const rel = idx >= 0 ? u.pathname.slice(idx + 4) : u.pathname;
  return `${webInfo.apiBase}${rel}${u.search}`;
}

async function rawWebAuthCall(route: string, body: Record<string, unknown>) {
  const res = await nodeHttpFetch(
    `${webInfo.apiBase}/v1/auth/${route}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    },
    { Origin: webInfo.origin },
    cookieJar
  );
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

const WEB_USERS = {
  A: { phone: "19900062011", password: "SynthWebA62!" },
  B: { phone: "19900062012", password: "SynthWebB62!" }
};
let uidA = "";
let uidB = "";

async function ensureRegistered(phone: string, password: string) {
  let r = await rawWebAuthCall("register", {
    phone,
    password,
    confirmPassword: password,
    deviceId: "web-synth-c02-device",
    deviceName: "Vitest WebC02"
  });
  if (r.status === 409) {
    r = await rawWebAuthCall("login", {
      phone,
      password,
      deviceId: "web-synth-c02-device",
      deviceName: "Vitest WebC02"
    });
  }
  expect([200, 201]).toContain(r.status);
  const uid = String(r.json.user.id);
  await rawWebAuthCall("logout", {});
  return uid;
}

async function loadFreshWebModules(opts: { preserveStorage?: boolean } = {}) {
  vi.resetModules();
  if (!opts.preserveStorage) {
    localStorage.clear();
    sessionStorage.clear();
  }
  delete (window as any).trainer;

  const legacy: TrainerLegacyState = { has: false, bound: false, retired: false, until: null };
  let st: TrainerAccountState = { signedIn: false, user: null, quota: null, status: "guest", legacy };
  const subs = new Set<(s: TrainerAccountState) => void>();
  const emit = () => subs.forEach((f) => f(JSON.parse(JSON.stringify(st))));
  let expectedUid: string | null = null;

  const accountBridge: TrainerAccountBridge = {
    async state() { return JSON.parse(JSON.stringify(st)); },
    async login({ phone, password }) {
      const r = await rawWebAuthCall("login", {
        phone,
        password,
        deviceId: "web-synth-c02-device",
        deviceName: "Vitest WebC02"
      });
      if (![200, 201].includes(r.status)) return { ok: false, code: "INVALID_CREDENTIALS", error: "login failed" };
      expectedUid = String(r.json.user.id);
      st = { signedIn: true, status: "signedIn", user: r.json.user, quota: null, legacy };
      emit();
      return { ok: true, user: r.json.user };
    },
    async register() { return { ok: false, code: "NOT_AVAILABLE", error: "unused" }; },
    async logout() {
      await rawWebAuthCall("logout", {});
      expectedUid = null;
      st = { signedIn: false, status: "guest", user: null, quota: null, legacy };
      emit();
      return { ok: true };
    },
    async logoutAll() { return this.logout(); },
    async changePassword() { return { ok: true }; },
    async me() {
      return st.signedIn && st.user
        ? { ok: true, user: st.user, quota: { resetAt: new Date(Date.now() + 86400_000).toISOString(), boost: 1, features: {} } as any }
        : { ok: false, code: "LOGIN_REQUIRED", error: "请先登录" };
    },
    async bindLegacy() { return { ok: false, code: "NOT_AVAILABLE", error: "unused" }; },
    onChange(cb) { subs.add(cb); return () => subs.delete(cb); }
  };

  (window as any).trainer = {
    web: true,
    apiBase: `http://localhost:3000/api`,
    account: accountBridge
  };

  const [session, auth, apiMod, store] = await Promise.all([
    import("@/web/session"),
    import("@/lib/auth"),
    import("@/lib/api"),
    import("@/lib/vocab/store")
  ]);
  expect(session.IS_WEB).toBe(true);
  session.setExpectedAccountProvider(() => expectedUid);
  await auth.initAuth();
  return { session, auth, apiMod, store };
}

const evidence: Record<string, any> = {};

beforeAll(async () => {
  harness = await spawnHarness();
  webInfo = await harness.call("startWeb");
  installWindowTracker();
  uidA = await ensureRegistered(WEB_USERS.A.phone, WEB_USERS.A.password);
  uidB = await ensureRegistered(WEB_USERS.B.phone, WEB_USERS.B.password);
}, 30_000);

beforeEach(async () => {
  activeInterceptor = null;
  recordedRequests.length = 0;
  cookieJar.clear();
  await harness.call("clearWebUserVocab", { userId: uidA });
  await harness.call("clearWebUserVocab", { userId: uidB });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input.url);
    const targetUrl = rewriteToWebApi(rawUrl);
    const u = new URL(targetUrl);
    const method = (init?.method || "GET").toUpperCase();
    const hdrs: Record<string, string> = {};
    if (init?.headers instanceof Headers) init.headers.forEach((v, k) => { hdrs[k.toLowerCase()] = v; });
    else if (Array.isArray(init?.headers)) for (const [k, v] of init.headers) hdrs[k.toLowerCase()] = v;
    else if (init?.headers) for (const [k, v] of Object.entries(init.headers)) hdrs[k.toLowerCase()] = String(v);
    let parsedBody: any = undefined;
    if (typeof init?.body === "string") {
      try { parsedBody = JSON.parse(init.body); } catch { parsedBody = init.body; }
    }
    recordedRequests.push({
      method,
      path: u.pathname,
      keepalive: init?.keepalive,
      idempotencyKey: hdrs["idempotency-key"],
      expectedAccount: hdrs["x-expected-account-id"],
      body: parsedBody
    });
    const forward = () => nodeHttpFetch(targetUrl, init, { Origin: webInfo.origin }, cookieJar);
    if (activeInterceptor) return activeInterceptor(targetUrl, init, forward);
    return forward();
  });
});

afterEach(() => {
  activeInterceptor = null;
  vi.restoreAllMocks();
  clearTrackedPageState();
});

afterAll(async () => {
  writeEvidence("web-commit-c02", evidence);
  await harness.close();
});

describe("C02 WebAPI 原子提交、keepalive 卸载、跨 flush 去重与旧端降级验证", () => {
  it("C02-W1 [VR-08b Web keepalive 原子提交] beforeunload 同步派发单次 keepalive POST /local/vocab/commit 落盘用户 SQLite", async () => {
    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;
    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await mods.apiMod.api.put("/local/vocab/cards", { cards: [makeDueCard("v46-almond", book, { reps: 1 })] });
    await mods.store.loadVocab(true);
    expect(mods.store.vocabSaveState.atomicSupported).toBe(true);

    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 400 });
    recordedRequests.length = 0;

    // 仅允许 keepalive: true 通过，非 keepalive 请求模拟浏览器卸载中止
    activeInterceptor = async (_url, init, forward) => {
      if (!init?.keepalive) throw new TypeError("Browser cancelled non-keepalive fetch during unload");
      return forward();
    };
    window.dispatchEvent(new Event("beforeunload"));
    expect(await waitUntil(async () => {
      const db = await harness.call("readWebUserDb", { userId: uidA });
      return db.cards.find((c: any) => c.id === "v46-almond")?.card?.reps === 2 && db.logs.length === 1;
    }, 2500, 20)).toBe(true);

    const atomicWrites = recordedRequests.filter((r) => r.method === "POST" && r.path.endsWith("/local/vocab/commit"));
    expect(atomicWrites).toHaveLength(1);
    expect(atomicWrites[0].keepalive).toBe(true);
    expect(atomicWrites[0].expectedAccount).toBe(uidA);
    expect(atomicWrites[0].idempotencyKey).toBeTruthy();
    evidence["C02-W1"] = { keepaliveAtomicCommits: atomicWrites.length, expectedAccount: atomicWrites[0].expectedAccount };
  }, 15_000);

  it("C02-W2 [VR-12 Web 跨 flush 重试幂等] 提交成功后丢响应并经历跨 flush 重试，复用同 opId 与 Idempotency-Key 零重复写入", async () => {
    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;
    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await mods.apiMod.api.put("/local/vocab/cards", { cards: [makeDueCard("v46-beacon", book, { reps: 1 })] });
    await mods.store.loadVocab(true);

    let attempts = 0;
    const keys: string[] = [];
    const opIds: string[] = [];
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/commit")) {
        attempts++;
        keys.push((init?.headers as any)?.["Idempotency-Key"] || "");
        opIds.push(JSON.parse(String(init?.body || "{}")).opId);
        if (attempts === 1) {
          await forward(); // 真实提交到 WebAPI SQLite
          throw new TypeError("Response dropped after commit");
        }
        if (attempts <= 3) throw new TypeError("Transient disconnect during webRequest retries");
        return forward(); // 下一轮 flush 恢复
      }
      return forward();
    };

    mods.store.rate("v46-beacon", 3, { kind: "review", mode: "meaning", correct: true, ms: 430 });
    await mods.store.flush();
    expect(await waitUntil(() => attempts >= 4 && mods.store.vocabSaveState.status === "saved", 6000, 30)).toBe(true);

    const db = await harness.call("readWebUserDb", { userId: uidA });
    const logs = db.logs.filter((l: any) => l.id === "v46-beacon");
    expect(logs).toHaveLength(1);
    expect(new Set(opIds).size).toBe(1);
    expect(new Set(keys).size).toBe(1);
    evidence["C02-W2"] = { attempts, stableOpId: new Set(opIds).size === 1, stableIdempotencyKey: new Set(keys).size === 1, sqliteRows: logs.length };
  }, 15_000);

  it("C02-W3 [Web 旧端 404/40404 平滑降级] 收到 40404 零写入后降级至 PUT cards + POST log 并成功落盘", async () => {
    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;
    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await mods.apiMod.api.put("/local/vocab/cards", { cards: [makeDueCard("v46-almond", book, { reps: 1 })] });

    // 模拟旧版 WebAPI：不返 _vocabCapabilities，且 POST /local/vocab/commit 返回 404 40404
    let commit404Hits = 0;
    let putHits = 0;
    let logHits = 0;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      const m = (init?.method || "GET").toUpperCase();
      if (m === "POST" && u.pathname.endsWith("/local/vocab/commit")) {
        commit404Hits++;
        return new Response(JSON.stringify({ code: "40404", msg: "Not Found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (m === "PUT" && u.pathname.endsWith("/local/vocab/cards")) putHits++;
      if (m === "POST" && u.pathname.endsWith("/local/vocab/log")) logHits++;
      return forward();
    };

    mods.store.putCard({ ...makeDueCard("v46-almond", book, { reps: 2 }), due: new Date(Date.now() + 86400_000).toISOString() });
    mods.store.logEvent({ id: "v46-almond", book, kind: "review", mode: "meaning", rating: 3, correct: true, ms: 370 });
    await mods.store.flush();

    expect(commit404Hits).toBe(1);
    expect(putHits).toBe(1);
    expect(logHits).toBe(1);
    expect(mods.store.vocabSaveState.atomicSupported).toBe(false);
    const db = await harness.call("readWebUserDb", { userId: uidA });
    expect(db.cards.find((c: any) => c.id === "v46-almond")?.card?.reps).toBe(2);
    expect(db.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
    evidence["C02-W3"] = { commit404Hits, putHits, logHits, downgradedOk: true };
  }, 15_000);

  it("C02-W4 [Web 离线队列跨账号隔离 A→B→A] A 断网暂存退出，B 登录零串写，A 联网重登自动续传落盘", async () => {
    const modsA = await loadFreshWebModules();
    const book = webInfo.bookId;
    expect((await modsA.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await modsA.apiMod.api.put("/local/vocab/cards", { cards: [makeDueCard("v46-almond", book, { reps: 1 })] });
    await modsA.store.loadVocab(true);

    let offline = true;
    activeInterceptor = async (url, init, forward) => {
      if (offline && (init?.method || "GET").toUpperCase() !== "GET" && url.includes("/local/vocab/")) {
        throw new TypeError("Simulated Web offline");
      }
      return forward();
    };

    modsA.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 440 });
    await modsA.store.flush();
    expect(modsA.store.vocabSaveState.status).toBe("offline");
    await modsA.auth.logout();

    // B 联网登录并保留 localStorage -> 绝不消费 A 的离线队列
    offline = false;
    clearTrackedPageState();
    const modsB = await loadFreshWebModules({ preserveStorage: true });
    expect((await modsB.auth.login(WEB_USERS.B.phone, WEB_USERS.B.password, true)).ok).toBe(true);
    await modsB.store.loadVocab(true);
    await new Promise((r) => origSetTimeout(r, 300));
    const dbB = await harness.call("readWebUserDb", { userId: uidB });
    expect(dbB.cards).toHaveLength(0);
    expect(dbB.logs).toHaveLength(0);

    // 换回 A 联网登录 -> 自动续传 A 的离线队列
    await modsB.auth.logout();
    clearTrackedPageState();
    const modsA2 = await loadFreshWebModules({ preserveStorage: true });
    expect((await modsA2.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await modsA2.store.loadVocab(true);
    expect(await waitUntil(async () => {
      const dbA = await harness.call("readWebUserDb", { userId: uidA });
      return dbA.cards.find((c: any) => c.id === "v46-almond")?.card?.reps === 2 && dbA.logs.length === 1;
    }, 3000, 25)).toBe(true);
    evidence["C02-W4"] = { bZeroLeak: true, aResumedOfflineQueue: true };
  }, 15_000);
});
