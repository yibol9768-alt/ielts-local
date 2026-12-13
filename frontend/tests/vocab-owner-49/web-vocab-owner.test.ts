// @vitest-environment jsdom
// 49-vocab-owner WebAPI 跨层正反对照测试（需 VITE_WEB=1 运行）：
// 复用 46 原始真实 startWebApi + 分账号 SQLite 夹具（只读），使用合成双账号 A/B，
// 覆盖：正常退出优先提交 A 挂起队列、B 零串号、账号过期 401 停重试→同号重登恢复 vs 异号丢弃、
// A→B→A 往返、无挂起正常换号、在途加载隔离、网络瞬断同号恢复、共享存储零明文。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deferred,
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
const recordedRequests: Array<{ method: string; path: string; keepalive?: boolean; expectedAccount?: string; idempotencyKey?: string }> = [];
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

function assertNoVocabPlaintextInSharedStorage(forbiddenTokens: string[]) {
  const dump = JSON.stringify({
    ls: Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => {
      const k = localStorage.key(i)!;
      return [k, localStorage.getItem(k)];
    })),
    ss: Object.fromEntries(Array.from({ length: sessionStorage.length }, (_, i) => {
      const k = sessionStorage.key(i)!;
      return [k, sessionStorage.getItem(k)];
    }))
  });
  for (const tok of forbiddenTokens) {
    expect(dump).not.toContain(tok);
  }
}

const WEB_USERS = {
  A: { phone: "19900049011", password: "SynthWebA49!" },
  B: { phone: "19900049012", password: "SynthWebB49!" }
};
let uidA = "";
let uidB = "";

async function ensureRegistered(phone: string, password: string) {
  let r = await rawWebAuthCall("register", {
    phone,
    password,
    confirmPassword: password,
    deviceId: "web-synth-49-device",
    deviceName: "Vitest Web49"
  });
  if (r.status === 409) {
    r = await rawWebAuthCall("login", {
      phone,
      password,
      deviceId: "web-synth-49-device",
      deviceName: "Vitest Web49"
    });
  }
  expect([200, 201]).toContain(r.status);
  const uid = String(r.json.user.id);
  await rawWebAuthCall("logout", {});
  return uid;
}

async function loadFreshWebModules(opts: { logoutDelayMs?: number } = {}) {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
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
        deviceId: "web-synth-49-device",
        deviceName: "Vitest Web49"
      });
      if (![200, 201].includes(r.status)) return { ok: false, code: "INVALID_CREDENTIALS", error: "login failed" };
      expectedUid = String(r.json.user.id);
      st = { signedIn: true, status: "signedIn", user: r.json.user, quota: null, legacy };
      emit();
      return { ok: true, user: r.json.user };
    },
    async register() { return { ok: false, code: "NOT_AVAILABLE", error: "unused" }; },
    async logout() {
      if (opts.logoutDelayMs) await new Promise((r) => origSetTimeout(r, opts.logoutDelayMs));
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
  return {
    session,
    auth,
    apiMod,
    store,
    expireSessionOnServer() {
      // 模拟服务端会话/Cookie 过期，客户端 authState 进入 expired
      cookieJar.clear();
      st = { signedIn: false, status: "expired", user: null, quota: null, legacy, code: "TOKEN_EXPIRED" };
      emit();
    }
  };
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
    recordedRequests.push({
      method,
      path: u.pathname,
      keepalive: init?.keepalive,
      idempotencyKey: hdrs["idempotency-key"],
      expectedAccount: hdrs["x-expected-account-id"]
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
  writeEvidence("web-owner-49", evidence);
  await harness.close();
});

describe("49-vocab-owner WebAPI 端到端数据归属、进度保留与会话生命周期", () => {
  it("VO-W1 [正例 · Web 正常退出优先提交 + 换号零污染 + 无共享明文] 正常退出先将 A 挂起写入提交到 A 库，B 零串号且 A 重登可见进度", async () => {
    const mods = await loadFreshWebModules({ logoutDelayMs: 60 });
    const book = webInfo.bookId;

    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await mods.apiMod.api.put("/local/vocab/cards", { cards: [makeDueCard("v46-almond", book, { reps: 1 })] });
    await mods.store.loadVocab(true);

    // A 复习一词（600ms 防抖尚在挂起）+ 收藏一词
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 460 });
    mods.store.toggleStar("ember", mods.store.vs.byId["v46-ember"]);

    // 正常退出 A（beforeLogout 优先以 keepalive + X-Expected-Account-Id: uidA 提交，再吊销 A 会话）
    await mods.auth.logout();
    expect(mods.store.vs.loaded).toBe(false);
    expect(Object.keys(mods.store.vs.cards)).toHaveLength(0);
    expect(Object.keys(mods.store.vs.stars)).toHaveLength(0);

    // 登录 B 并等待超过防抖时间
    expect((await mods.auth.login(WEB_USERS.B.phone, WEB_USERS.B.password, true)).ok).toBe(true);
    await new Promise((r) => origSetTimeout(r, 750));
    await mods.store.loadVocab();

    const dbA = await harness.call("readWebUserDb", { userId: uidA });
    const dbB = await harness.call("readWebUserDb", { userId: uidB });
    expect(dbA.cards.find((c: any) => c.id === "v46-almond")?.card?.reps).toBe(2);
    expect(dbA.logs.filter((l: any) => l.id === "v46-almond" && l.kind === "review")).toHaveLength(1);
    expect(dbA.kv.stars?.["v46-ember"]).toBeTruthy();

    expect(dbB.cards).toHaveLength(0);
    expect(dbB.logs).toHaveLength(0);
    expect(dbB.kv.stars).toBeNull();
    expect(Object.keys(mods.store.vs.cards)).toHaveLength(0);

    // 换回 A：已有进度完整保留
    await mods.auth.logout();
    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await mods.store.loadVocab();
    expect(mods.store.vs.cards["v46-almond"]?.reps).toBe(2);
    expect(mods.store.isStarred(mods.store.vs.byId["v46-ember"])).toBe(true);
    assertNoVocabPlaintextInSharedStorage(["v46-almond", "v46-ember", "almond", "ember"]);

    evidence["VO-W1"] = {
      dbA_almondReps: dbA.cards.find((c: any) => c.id === "v46-almond")?.card?.reps,
      dbA_logs: dbA.logs.length,
      dbB_cards: dbB.cards.length,
      dbB_logs: dbB.logs.length,
      keepaliveCommits: recordedRequests.filter((r) => r.keepalive && r.expectedAccount === uidA).length
    };
  }, 15_000);

  it("VO-W2 [正反对照 · Web 账号过期 401] 过期后停止 600ms 重试：同号 A 重登恢复补传，换号 B 彻底丢弃且零污染", async () => {
    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;

    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await mods.apiMod.api.put("/local/vocab/cards", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-beacon", book, { reps: 1 })
      ]
    });
    await mods.store.loadVocab(true);

    // Part A（正例）：A 复习 v46-almond 后 Cookie 失效触发 401（先不切 authState，测纯 401 响应也能停重试并暂存）
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 440 });
    cookieJar.clear(); // 服务端立即返回 401
    recordedRequests.length = 0;
    await mods.store.flush();
    const writesAfter401 = recordedRequests.filter((r) => r.method !== "GET" && r.path.includes("/local/vocab/")).length;
    await new Promise((r) => origSetTimeout(r, 750));
    const writesAfterWait = recordedRequests.filter((r) => r.method !== "GET" && r.path.includes("/local/vocab/")).length;
    // 401 后不得继续 600ms 循环重试
    expect(writesAfterWait).toBe(writesAfter401);

    // 同步状态进入 expired，然后同一账号 A 重新登录 -> 自动恢复并落盘 learn/A.sqlite
    mods.expireSessionOnServer();
    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    expect(await waitUntil(async () => {
      const dbA = await harness.call("readWebUserDb", { userId: uidA });
      return dbA.cards.find((c: any) => c.id === "v46-almond")?.card?.reps === 2 &&
        dbA.logs.some((l: any) => l.id === "v46-almond" && l.kind === "review");
    }, 3000, 25)).toBe(true);

    // Part B（反例）：A 复习 v46-beacon 后过期，随后换号 B 登录 → A 的暂存队列彻底丢弃，B 零污染
    mods.store.rate("v46-beacon", 3, { kind: "review", mode: "meaning", correct: true, ms: 410 });
    mods.expireSessionOnServer();
    await new Promise((r) => origSetTimeout(r, 700));

    expect((await mods.auth.login(WEB_USERS.B.phone, WEB_USERS.B.password, true)).ok).toBe(true);
    await new Promise((r) => origSetTimeout(r, 750));
    const dbB = await harness.call("readWebUserDb", { userId: uidB });
    expect(dbB.cards).toHaveLength(0);
    expect(dbB.logs).toHaveLength(0);

    evidence["VO-W2"] = {
      stoppedRetryAfter401: writesAfterWait === writesAfter401,
      sameAccountRecovered: true,
      crossAccountZeroLeak: dbB.cards.length === 0 && dbB.logs.length === 0
    };
  }, 15_000);

  it("VO-W3 [正反对照 · Web 在途加载隔离 + 网络瞬断同号恢复 + A→B→A] 慢加载不串号，瞬断恢复不丢进度", async () => {
    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;

    // 预置 A 与 B 各自独立数据
    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await mods.apiMod.api.put("/local/vocab/cards", { cards: [makeDueCard("v46-almond", book, { reps: 2 })] });
    await mods.auth.logout();

    expect((await mods.auth.login(WEB_USERS.B.phone, WEB_USERS.B.password, true)).ok).toBe(true);
    await mods.apiMod.api.put("/local/vocab/cards", { cards: [makeDueCard("v46-beacon", book, { reps: 5 })] });
    await mods.auth.logout();

    // A 发起慢加载，未返回前切到 B，A 的响应晚到绝不污染 B
    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    const holdA = deferred<void>();
    let held = false;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "GET" && u.pathname.endsWith("/local/vocab/cards") && !held) {
        held = true;
        const res = await forward();
        await holdA.promise;
        return res;
      }
      return forward();
    };
    const pLoadA = mods.store.loadVocab(true);
    expect(await waitUntil(() => held, 2000, 15)).toBe(true);

    await mods.auth.logout();
    expect((await mods.auth.login(WEB_USERS.B.phone, WEB_USERS.B.password, true)).ok).toBe(true);
    await mods.store.loadVocab(true);
    expect(Object.keys(mods.store.vs.cards)).toEqual(["v46-beacon"]);

    holdA.resolve();
    await pLoadA;
    expect(Object.keys(mods.store.vs.cards)).toEqual(["v46-beacon"]);

    // B 遇网络瞬断后恢复：同号重试成功落盘 learn/B.sqlite
    let dropOnce = true;
    activeInterceptor = async (url, init, forward) => {
      if (dropOnce && (init?.method || "GET").toUpperCase() === "PUT" && url.includes("/local/vocab/cards")) {
        dropOnce = false;
        throw new TypeError("Simulated transient Web network blip");
      }
      return forward();
    };
    mods.store.rate("v46-beacon", 3, { kind: "review", mode: "meaning", correct: true, ms: 390 });
    await mods.store.flush();
    const dbB = await harness.call("readWebUserDb", { userId: uidB });
    expect(dbB.cards.find((c: any) => c.id === "v46-beacon")?.card?.reps).toBe(6);

    // 换回 A：A 的原数据完好且不含 B 的 v46-beacon
    activeInterceptor = null;
    await mods.auth.logout();
    expect((await mods.auth.login(WEB_USERS.A.phone, WEB_USERS.A.password, true)).ok).toBe(true);
    await mods.store.loadVocab();
    expect(Object.keys(mods.store.vs.cards)).toEqual(["v46-almond"]);
    expect(mods.store.vs.cards["v46-almond"]?.reps).toBe(2);

    evidence["VO-W3"] = {
      inflightALoadBlockedFromB: true,
      bTransientRecoveredReps: 6,
      aRestoredCards: Object.keys(mods.store.vs.cards)
    };
  }, 15_000);
});
