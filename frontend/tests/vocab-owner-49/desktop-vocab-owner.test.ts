// @vitest-environment jsdom
// 49-vocab-owner Desktop 跨层正反对照测试：
// 复用 46 原始真实 localBackend + CloudSync + 临时 SQLite 夹具（只读），使用合成双账号 A/B，
// 覆盖：正常退出优先提交旧号待写、A→B 零串号、A→B→A 往返保留与恢复、无挂起正常换号与在途加载隔离、
// 账号过期同号重登恢复 vs 换号丢弃、网络瞬断同号重试 vs 换号止损、桌面游客离线与共享存储零明文。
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
let deskInfo: { port: number; headers: Record<string, string>; bookId: string; users: { A: any; B: any } };
let activeInterceptor: FetchInterceptor | null = null;
const recordedRequests: Array<{ method: string; path: string; keepalive?: boolean; body?: any }> = [];
const inFlightFetches = new Set<Promise<unknown>>();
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

/** 构造与真实桌面 preload 同形状的合成账号桥，驱动真实 auth.ts + harness.deskLogin/deskLogout */
function makeDesktopAccountBridge(opts: { logoutDelayMs?: number } = {}) {
  const legacy: TrainerLegacyState = { has: false, bound: false, retired: false, until: null };
  let st: TrainerAccountState = { signedIn: false, user: null, quota: null, status: "guest", legacy };
  const subs = new Set<(s: TrainerAccountState) => void>();
  const emit = () => subs.forEach((f) => f(JSON.parse(JSON.stringify(st))));
  const bridge: TrainerAccountBridge = {
    async state() { return JSON.parse(JSON.stringify(st)); },
    async login({ phone }) {
      const who = phone === deskInfo.users.A.phone ? "A" : "B";
      const u = deskInfo.users[who];
      await harness.call("deskLogin", { who });
      st = { signedIn: true, status: "signedIn", user: { id: u.id, phone: u.phone, email: null, legacyCodeBound: false, activeSessions: 1 }, quota: null, legacy };
      emit();
      return { ok: true, user: st.user! };
    },
    async register() { return { ok: false, code: "NOT_AVAILABLE", error: "unused" }; },
    async logout() {
      // 真实 Electron 场景下 beforeLogout 的 loopback keepalive 先发出，IPC 登出紧随其后
      if (opts.logoutDelayMs) await new Promise((r) => origSetTimeout(r, opts.logoutDelayMs));
      await harness.call("deskLogout");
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
  return {
    bridge,
    setExpired() {
      st = { signedIn: false, status: "expired", user: null, quota: null, legacy, code: "TOKEN_EXPIRED" };
      emit();
    },
    setOffline() {
      st = { ...st, status: "offline" };
      emit();
    },
    setOnline() {
      st = { ...st, status: "signedIn" };
      emit();
    }
  };
}

async function loadFreshDesktopModules(bridgeOpts?: { logoutDelayMs?: number }) {
  vi.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  const acc = makeDesktopAccountBridge(bridgeOpts);
  (window as any).trainer = {
    apiBase: `http://127.0.0.1:${deskInfo.port}/api`,
    account: acc.bridge
  };
  const [auth, store] = await Promise.all([
    import("@/lib/auth"),
    import("@/lib/vocab/store")
  ]);
  await auth.initAuth();
  return { auth, store, acc };
}

const evidence: Record<string, any> = {};

beforeAll(async () => {
  harness = await spawnHarness();
  installWindowTracker();
}, 30_000);

beforeEach(async () => {
  activeInterceptor = null;
  recordedRequests.length = 0;
  deskInfo = await harness.call("startDesktop", { resetCloud: true });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: RequestInit) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : String(input.url);
    const u = new URL(urlStr);
    const method = (init?.method || "GET").toUpperCase();
    let parsedBody: any = undefined;
    if (typeof init?.body === "string") {
      try { parsedBody = JSON.parse(init.body); } catch { parsedBody = init.body; }
    }
    recordedRequests.push({ method, path: u.pathname, keepalive: init?.keepalive, body: parsedBody });
    const forward = () => nodeHttpFetch(urlStr, init, deskInfo.headers);
    const p = activeInterceptor ? activeInterceptor(urlStr, init, forward) : forward();
    inFlightFetches.add(p);
    p.finally(() => inFlightFetches.delete(p)).catch(() => {});
    return p;
  });
});

afterEach(async () => {
  activeInterceptor = null;
  clearTrackedPageState();
  for (let i = 0; i < 6; i++) {
    if (inFlightFetches.size > 0) await Promise.allSettled([...inFlightFetches]);
    await new Promise((r) => origSetTimeout(r, 15));
    if (inFlightFetches.size === 0) break;
  }
  vi.restoreAllMocks();
});

afterAll(async () => {
  writeEvidence("desktop-owner-49", evidence);
  await harness.close();
});

describe("49-vocab-owner Desktop 端到端数据归属、进度保留与会话生命周期", () => {
  it("VO-D1 [正例 · 正常退出优先提交 + A→B 零污染 + 无共享明文] 正常退出先提交 A 挂起复习与收藏，B 零串号且 A 换回可恢复", async () => {
    const book = deskInfo.bookId;
    const mods = await loadFreshDesktopModules({ logoutDelayMs: 60 });

    // A 登录并预置 1 张到期复习卡
    const loginA = await mods.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true);
    expect(loginA.ok).toBe(true);
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    await harness.call("deskSyncNow");
    await mods.store.loadVocab(true);

    // A 复习 v46-almond（600ms 防抖挂起未到）并收藏 v46-ember
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 420 });
    mods.store.toggleStar("ember", mods.store.vs.byId["v46-ember"]);
    expect(mods.store.isStarred(mods.store.vs.byId["v46-ember"])).toBe(true);

    // A 正常退出（不手动 await flush）：beforeLogout 必须优先用 keepalive + A 守卫提交挂起队列，并立即清空内存视图
    await mods.auth.logout();
    expect(mods.store.vs.loaded).toBe(false);
    expect(Object.keys(mods.store.vs.cards)).toHaveLength(0);
    expect(mods.store.vs.log).toHaveLength(0);
    expect(Object.keys(mods.store.vs.stars)).toHaveLength(0);
    expect(mods.store.vs.checkins).toHaveLength(0);

    // B 登录并等待超过 600ms（确保无残留定时器误写 B）
    const loginB = await mods.auth.login(deskInfo.users.B.phone, deskInfo.users.B.password, true);
    expect(loginB.ok).toBe(true);
    await new Promise((r) => origSetTimeout(r, 750));
    await mods.store.loadVocab();
    await harness.call("deskSyncNow");

    const localB = await harness.call("readDesktopDb");
    const remoteB = await harness.call("readRemoteDb", { accountId: String(deskInfo.users.B.id) });
    expect(localB.cards).toHaveLength(0);
    expect(localB.logs).toHaveLength(0);
    expect(localB.kv.stars).toBeNull();
    expect(remoteB.cards).toHaveLength(0);
    expect(remoteB.logs).toHaveLength(0);
    expect(Object.keys(mods.store.vs.cards)).toHaveLength(0);
    expect(Object.keys(mods.store.vs.stars)).toHaveLength(0);

    // 换回 A（A→B→A）：验证 A 正常退出前优先提交的进度没有被简单丢弃，已完整恢复并同步到 A 云端
    await mods.auth.logout();
    const loginABack = await mods.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true);
    expect(loginABack.ok).toBe(true);
    await harness.call("deskSyncNow");
    await mods.store.loadVocab();

    const localABack = await harness.call("readDesktopDb");
    const remoteABack = await harness.call("readRemoteDb", { accountId: String(deskInfo.users.A.id) });
    const almondA = localABack.cards.find((c: any) => c.id === "v46-almond")?.card;
    const remoteAlmondA = remoteABack.cards.find((c: any) => c.id === "v46-almond")?.card;
    expect(almondA?.reps).toBe(2);
    expect(localABack.logs.filter((l: any) => l.id === "v46-almond" && l.kind === "review")).toHaveLength(1);
    expect(remoteAlmondA?.reps).toBe(2);
    expect(mods.store.vs.cards["v46-almond"]?.reps).toBe(2);
    expect(mods.store.isStarred(mods.store.vs.byId["v46-ember"])).toBe(true);

    // 共享存储绝不含个人词汇明文
    assertNoVocabPlaintextInSharedStorage(["v46-almond", "v46-ember", "almond", "ember"]);

    evidence["VO-D1"] = {
      bLocalCards: localB.cards.length,
      bRemoteCards: remoteB.cards.length,
      aRestoredReps: almondA?.reps,
      aRestoredLogs: localABack.logs.length,
      aRemoteReps: remoteAlmondA?.reps,
      aStarRestored: mods.store.isStarred(mods.store.vs.byId["v46-ember"])
    };
  }, 15_000);

  it("VO-D2 [正反对照 · 无挂起正常换号 + 在途加载隔离] 空队列换号重置全部视图状态，A 慢加载晚到绝不覆盖 B 视图", async () => {
    const book = deskInfo.bookId;
    const mods = await loadFreshDesktopModules();

    // 预置 A（有自定义设置/打卡/收藏/卡片）与 B（各自独立数据）
    await mods.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true);
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 3 })],
      kv: {
        settings: { book, newPerDay: 55, reviewCap: 300, accent: "en-US", autoPlay: false, followPlan: false },
        checkins: ["2026-12-12"],
        stars: { "v46-almond": { at: "2026-12-12T08:00:00.000Z", word: "almond" } }
      }
    });
    await harness.call("deskSyncNow");
    await mods.store.loadVocab(true);
    expect(mods.store.vs.loaded).toBe(true);
    expect(mods.store.vs.settings.newPerDay).toBe(55);
    expect(mods.store.vs.checkins).toEqual(["2026-12-12"]);

    // Part A：无挂起队列正常换号 A → B，B 必须从自己的干净数据开始（不得沿用 A 的 loaded/settings/stars/checkins）
    await mods.auth.logout();
    await mods.auth.login(deskInfo.users.B.phone, deskInfo.users.B.password, true);
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-beacon", book, { reps: 4 })],
      kv: { settings: { book, newPerDay: 15, reviewCap: 150, accent: "en-GB", autoPlay: true } }
    });
    await harness.call("deskSyncNow");

    // 模拟 B 进学习页调 loadVocab()（不传 force）
    await mods.store.loadVocab();
    expect(Object.keys(mods.store.vs.cards)).toEqual(["v46-beacon"]);
    expect(mods.store.vs.settings.newPerDay).toBe(15);
    expect(mods.store.vs.settings.accent).toBe("en-GB");
    expect(mods.store.vs.checkins).toEqual([]);
    expect(Object.keys(mods.store.vs.stars)).toHaveLength(0);

    // Part B：换回 A 发起慢速在途 loadVocab(true)，中途切到 B；A 的慢 GET 晚到后不得覆盖 B 的 vs
    await mods.auth.logout();
    await mods.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true);
    const slowAGet = deferred<void>();
    let aGetHeld = false;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "GET" && u.pathname.endsWith("/local/vocab/cards") && !aGetHeld) {
        aGetHeld = true;
        const res = await forward(); // 先拿到 A 的响应体，再延迟返回给渲染层
        await slowAGet.promise;
        return res;
      }
      return forward();
    };
    const loadAP = mods.store.loadVocab(true);
    expect(await waitUntil(() => aGetHeld, 2000, 15)).toBe(true);

    // A 加载未返前切号到 B，并完成 B 加载
    await mods.auth.logout();
    await mods.auth.login(deskInfo.users.B.phone, deskInfo.users.B.password, true);
    await mods.store.loadVocab(true);
    expect(Object.keys(mods.store.vs.cards)).toEqual(["v46-beacon"]);

    // 放行 A 的旧 GET 响应 -> 必须被丢弃，B 的视图完好无损
    slowAGet.resolve();
    await loadAP;
    expect(Object.keys(mods.store.vs.cards)).toEqual(["v46-beacon"]);
    expect(mods.store.vs.settings.newPerDay).toBe(15);
    expect(mods.store.vs.checkins).toEqual([]);

    evidence["VO-D2"] = {
      bCardsAfterCleanSwitch: Object.keys(mods.store.vs.cards),
      bNewPerDay: mods.store.vs.settings.newPerDay,
      staleInflightDiscarded: !("v46-almond" in mods.store.vs.cards)
    };
  }, 15_000);

  it("VO-D3 [正反对照 · 账号过期] 过期后停止轮询重试：同号重登自动恢复待写不丢进度，异号登录彻底丢弃旧待写", async () => {
    const book = deskInfo.bookId;
    const mods = await loadFreshDesktopModules();

    await mods.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true);
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-canyon", book, { reps: 1 })
      ],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    await harness.call("deskSyncNow");
    await mods.store.loadVocab(true);

    // Part A（正例）：A 复习 v46-almond + 收藏 v46-ember，期间被动过期 → 停止重试 → 同号 A 重登后全部恢复落库
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 380 });
    recordedRequests.length = 0;
    mods.acc.setExpired();
    mods.store.toggleStar("ember", mods.store.vs.byId["v46-ember"]);
    await new Promise((r) => origSetTimeout(r, 750));
    // 过期期间绝不产生重试风暴
    expect(recordedRequests.filter((r) => r.method !== "GET")).toHaveLength(0);

    // 同号 A 重登（模拟真实重登触发 authGeneration 变化）
    const reloginA = await mods.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true);
    expect(reloginA.ok).toBe(true);
    expect(await waitUntil(async () => {
      const db = await harness.call("readDesktopDb");
      return db.cards.some((c: any) => c.id === "v46-almond" && c.card.reps === 2) &&
        db.logs.some((l: any) => l.id === "v46-almond" && l.kind === "review") &&
        Boolean(db.kv.stars?.["v46-ember"]);
    }, 3000, 25)).toBe(true);

    // Part B（反例）：A 复习 v46-canyon 后过期，改为异号 B 登录 → A 的暂存队列必须彻底丢弃，B 零污染
    mods.store.rate("v46-canyon", 3, { kind: "review", mode: "meaning", correct: true, ms: 360 });
    mods.acc.setExpired();
    await new Promise((r) => origSetTimeout(r, 700));

    const loginB = await mods.auth.login(deskInfo.users.B.phone, deskInfo.users.B.password, true);
    expect(loginB.ok).toBe(true);
    await new Promise((r) => origSetTimeout(r, 750));
    await harness.call("deskSyncNow");

    const localB = await harness.call("readDesktopDb");
    const remoteB = await harness.call("readRemoteDb", { accountId: String(deskInfo.users.B.id) });
    expect(localB.cards).toHaveLength(0);
    expect(localB.logs).toHaveLength(0);
    expect(remoteB.cards).toHaveLength(0);
    expect(remoteB.logs).toHaveLength(0);

    evidence["VO-D3"] = {
      sameAccountRecovered: true,
      crossAccountAfterExpiredClean: localB.cards.length === 0 && remoteB.cards.length === 0
    };
  }, 15_000);

  it("VO-D4 [正反对照 · 网络瞬断] 同号瞬断保留重试并成功补写；瞬断重试挂起期间换号则立即止损不写入新号", async () => {
    const book = deskInfo.bookId;
    const mods = await loadFreshDesktopModules();

    await mods.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true);
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-beacon", book, { reps: 1 })
      ],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    await harness.call("deskSyncNow");
    await mods.store.loadVocab(true);

    // Part A（正例）：同号 A 瞬断 1 次后恢复，600ms 重试成功写库
    let failWrites = true;
    let failedCount = 0;
    activeInterceptor = async (url, init, forward) => {
      if (failWrites && (init?.method || "GET").toUpperCase() !== "GET") {
        failedCount++;
        throw new TypeError("Transient disconnect");
      }
      return forward();
    };
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 400 });
    await mods.store.flush();
    expect(failedCount).toBeGreaterThanOrEqual(1);
    failWrites = false;
    expect(await waitUntil(async () => {
      const db = await harness.call("readDesktopDb");
      return db.cards.find((c: any) => c.id === "v46-almond")?.card?.reps === 2 &&
        db.logs.some((l: any) => l.id === "v46-almond" && l.kind === "review");
    }, 2500, 25)).toBe(true);

    // Part B（反例）：A 再次遇瞬断（已排 600ms 重试），网络恢复前切号到 B → 重试必须被取消，B 零污染
    failWrites = true;
    failedCount = 0;
    mods.store.rate("v46-beacon", 3, { kind: "review", mode: "meaning", correct: true, ms: 410 });
    await mods.store.flush();
    expect(failedCount).toBeGreaterThanOrEqual(1);

    await mods.auth.logout();
    failWrites = false;
    await mods.auth.login(deskInfo.users.B.phone, deskInfo.users.B.password, true);
    await new Promise((r) => origSetTimeout(r, 800));
    await harness.call("deskSyncNow");

    const localB = await harness.call("readDesktopDb");
    const remoteB = await harness.call("readRemoteDb", { accountId: String(deskInfo.users.B.id) });
    expect(localB.cards).toHaveLength(0);
    expect(localB.logs).toHaveLength(0);
    expect(remoteB.cards).toHaveLength(0);

    evidence["VO-D4"] = {
      transientSameAccountRecovered: true,
      transientSwitchZeroLeak: localB.cards.length === 0 && remoteB.cards.length === 0
    };
  }, 15_000);

  it("VO-D5 [正例 · 桌面纯游客离线兼容] 未登录纯游客离线正常加载、复习、收藏与落盘", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    const mods = await loadFreshDesktopModules();
    expect(mods.auth.authState.status).toBe("guest");

    await mods.store.loadVocab(true);
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 350 });
    mods.store.toggleStar("ember", mods.store.vs.byId["v46-ember"]);
    await mods.store.flush();

    const db = await harness.call("readDesktopDb");
    expect(db.cards.find((c: any) => c.id === "v46-almond")?.card?.reps).toBe(2);
    expect(db.logs.filter((l: any) => l.id === "v46-almond" && l.kind === "review")).toHaveLength(1);
    expect(db.kv.stars?.["v46-ember"]).toBeTruthy();

    evidence["VO-D5"] = { guestOfflineReps: 2, guestOfflineLogs: db.logs.length, guestStarSaved: true };
  }, 15_000);
});
