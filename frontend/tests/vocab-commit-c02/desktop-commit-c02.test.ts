// @vitest-environment jsdom
// C02 Desktop 跨层测试（真实 Vue + store.ts + commitQueue.ts + localBackend.js + SQLite + CloudSync）：
// 覆盖 52 原子提交路由故障注入（VR-10/VR-11）、路由退出竞态（VR-07）、离线持久化重开与跨账号隔离（VR-09）、
// 旧端两步平滑降级与局部失败防重发、VOCAB_OP_CONFLICT 与 ACCOUNT_MISMATCH 区分、
// VocabStudy 快捷键与输入框防误触、pagehide/visibilitychange keepalive 以及 VocabHome 驾驶舱与保存指示。
import { createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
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

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })
  });
}

if (typeof globalThis.Audio === "undefined" || !HTMLMediaElement.prototype.play) {
  (globalThis as any).Audio = class FakeAudio {
    playbackRate = 1;
    onplaying: any = null;
    onended: any = null;
    onerror: any = null;
    play() { return Promise.resolve(); }
    pause() {}
  };
}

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
  return { bridge };
}

async function loadFreshModules(opts: { preserveStorage?: boolean; withAccountBridge?: boolean; logoutDelayMs?: number } = {}) {
  vi.resetModules();
  if (!opts.preserveStorage) {
    localStorage.clear();
    sessionStorage.clear();
  }
  localStorage.setItem("trainer.debug", "1");
  const acc = opts.withAccountBridge ? makeDesktopAccountBridge({ logoutDelayMs: opts.logoutDelayMs }) : null;
  (window as any).trainer = {
    apiBase: `http://127.0.0.1:${deskInfo.port}/api`,
    ...(acc ? { account: acc.bridge } : {})
  };
  const [auth, store, VocabStudy, VocabHome, OverlayHost] = await Promise.all([
    import("@/lib/auth"),
    import("@/lib/vocab/store"),
    import("@/views/VocabStudy.vue"),
    import("@/views/VocabHome.vue"),
    import("@/components/ui/OverlayHost.vue")
  ]);
  if (opts.withAccountBridge) await auth.initAuth();
  return {
    auth,
    store,
    VocabStudy: VocabStudy.default,
    VocabHome: VocabHome.default,
    OverlayHost: OverlayHost.default
  };
}

async function mountVocabApp(mods: Awaited<ReturnType<typeof loadFreshModules>>, initialPath = "/vocab") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/vocab", component: mods.VocabHome },
      { path: "/vocab/study", component: mods.VocabStudy },
      { path: "/vocab/words", component: { render: () => h("div", "words") } },
      { path: "/downloads", component: { render: () => h("div", "downloads") } },
      { path: "/today", component: { render: () => h("div", "today") } }
    ]
  });
  await router.push(initialPath);
  await router.isReady();
  const app = createApp({
    render: () => [
      h(RouterView, null, { default: ({ Component, route }: any) => (Component ? h(Component, { key: route.fullPath }) : null) }),
      h(mods.OverlayHost)
    ]
  });
  app.use(router);
  app.mount(host);
  await nextTick();
  return {
    host,
    router,
    unmount() {
      app.unmount();
      host.remove();
    }
  };
}

function getVq(): { kind?: string; t?: string; word?: string; ok?: number; answered?: boolean } | null {
  const fn = (window as any).__vq;
  return typeof fn === "function" ? fn() : null;
}

const evidence: Record<string, any> = {};

beforeAll(async () => {
  harness = await spawnHarness();
  deskInfo = await harness.call("startDesktop", { resetCloud: true });
  installWindowTracker();
}, 30_000);

beforeEach(async () => {
  activeInterceptor = null;
  recordedRequests.length = 0;
  await harness.call("clearDesktopVocab");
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
}, 30_000);

afterEach(async () => {
  activeInterceptor = null;
  clearTrackedPageState();
  for (let i = 0; i < 6; i++) {
    if (inFlightFetches.size > 0) await Promise.allSettled([...inFlightFetches]);
    await new Promise((r) => origSetTimeout(r, 15));
    if (inFlightFetches.size === 0) break;
  }
  vi.restoreAllMocks();
  delete (window as any).__vq;
  document.body.innerHTML = "";
});

afterAll(async () => {
  writeEvidence("desktop-commit-c02", evidence);
  await harness.close();
});

describe("C02 Desktop 原子事务接入、故障注入、离线队列与交互验证", () => {
  it("C02-D1 [VR-10 原子路由故障注入] POST /local/vocab/commit 500 失败零割裂，同 opId 自动重试原子落盘", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);
    expect(mods.store.vocabSaveState.atomicSupported).toBe(true);

    let failOnce = true;
    const seenOpIds: string[] = [];
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/commit")) {
        const body = JSON.parse(String(init?.body || "{}"));
        seenOpIds.push(body.opId);
        if (failOnce) {
          failOnce = false;
          return new Response(JSON.stringify({ code: "500", msg: "simulated atomic commit failure" }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
          });
        }
      }
      return forward();
    };

    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 420 });
    await mods.store.flush();

    // 失败瞬间：SQLite 绝无割裂（reps 仍为 1，logs 仍为 0），保存状态为 error，无任何旧两步降级请求
    const dbWhileFail = await harness.call("readDesktopDb");
    expect(dbWhileFail.cards.find((c: any) => c.id === "v46-almond").card.reps).toBe(1);
    expect(dbWhileFail.logs).toHaveLength(0);
    expect(mods.store.vocabSaveState.status).toBe("error");
    expect(mods.store.vocabSaveState.pendingCount).toBe(1);
    expect(recordedRequests.some((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/cards"))).toBe(false);

    // 600ms 后自动重试（或手动 retryVocabSync）：携带同一个 opId 原子落盘
    expect(await waitUntil(() => seenOpIds.length >= 2 && mods.store.vocabSaveState.status === "saved", 2500, 20)).toBe(true);
    expect(seenOpIds[0]).toBeTruthy();
    expect(seenOpIds[0]).toBe(seenOpIds[1]);

    const dbAfter = await harness.call("readDesktopDb");
    expect(dbAfter.cards.find((c: any) => c.id === "v46-almond").card.reps).toBe(2);
    expect(dbAfter.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
    expect(mods.store.vocabSaveState.pendingCount).toBe(0);

    evidence["C02-D1"] = { seenOpIds, atomicNoSplit: true, finalReps: 2, finalLogs: 1 };
  });

  it("C02-D2 [VR-11 原子提交响应丢失重放] 服务端已提交后断网丢响应，同 opId 重试返回 replayed=true 且零重复日志", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);

    let attempts = 0;
    const opIds: string[] = [];
    let secondReceipt: any = null;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/commit")) {
        attempts++;
        opIds.push(JSON.parse(String(init?.body || "{}")).opId);
        const res = await forward();
        if (attempts === 1) throw new TypeError("Network lost after commit");
        secondReceipt = await res.clone().json();
        return res;
      }
      return forward();
    };

    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 500 });
    await mods.store.flush();
    expect(await waitUntil(() => attempts >= 2 && mods.store.vocabSaveState.status === "saved", 2500, 20)).toBe(true);

    const db = await harness.call("readDesktopDb");
    expect(opIds[0]).toBe(opIds[1]);
    expect(secondReceipt?.data?.replayed).toBe(true);
    expect(db.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
    evidence["C02-D2"] = { attempts, sameOpId: opIds[0] === opIds[1], replayed: secondReceipt?.data?.replayed, sqliteLogs: db.logs.length };
  });

  it("C02-D3 [VR-07 退回首页零竞态] 作答后立即退出回 VocabHome，即使原子提交慢速在途首页 UI 仍精确展示最新待复习与今日计数", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-beacon", book, { reps: 1 }),
        makeDueCard("v46-canyon", book, { reps: 1 })
      ],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=review");
    try {
      expect(await waitUntil(() => getVq()?.kind === "q" && app.host.querySelectorAll("button.opt4").length > 0, 3000, 15)).toBe(true);
      const commitGate = deferred<void>();
      let commitStarted = false;
      activeInterceptor = async (url, init, forward) => {
        const u = new URL(url);
        if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/commit") && !commitStarted) {
          commitStarted = true;
          await commitGate.promise;
        }
        return forward();
      };

      const vq = getVq()!;
      app.host.querySelectorAll<HTMLButtonElement>("button.opt4")[vq.ok!].click();
      await nextTick();
      app.host.querySelector<HTMLButtonElement>("button.exit-btn")!.click();

      expect(await waitUntil(() => commitStarted, 2000, 15)).toBe(true);
      commitGate.resolve();
      expect(await waitUntil(() => mods.store.vs.loaded && !mods.store.vs.loading && !!app.host.querySelector(".vh-nums"), 3000, 15)).toBe(true);
      await nextTick();

      const nums = [...app.host.querySelectorAll(".vh-nums > div")];
      const reviewLeft = Number(nums[1]?.querySelector("b")?.textContent?.trim() || "-1");
      expect(reviewLeft).toBe(2);
      expect(mods.store.reviewedToday()).toBe(1);
      evidence["C02-D3"] = { reviewLeft, reviewedToday: mods.store.reviewedToday() };
    } finally {
      app.unmount();
    }
  });

  it("C02-D4 [VR-09 离线持久化重开 + 账号隔离] 断网作答非明文落盘，重开自动补传；切号 B 零串号，换回 A 自动续传", async () => {
    deskInfo = await harness.call("startDesktop", { resetCloud: true });
    const book = deskInfo.bookId;
    const modsA = await loadFreshModules({ withAccountBridge: true, logoutDelayMs: 30 });
    expect((await modsA.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true)).ok).toBe(true);
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    await harness.call("deskSyncNow");
    await modsA.store.loadVocab(true);

    // 模拟断网并作答
    let offline = true;
    activeInterceptor = async (url, init, forward) => {
      if (offline && (init?.method || "GET").toUpperCase() !== "GET") {
        throw new TypeError("Failed to fetch (offline)");
      }
      return forward();
    };
    modsA.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 460 });
    await modsA.store.flush();
    expect(modsA.store.vocabSaveState.status).toBe("offline");
    expect(modsA.store.vocabSaveState.pendingCount).toBe(1);

    // 校验 localStorage 中绝无词条明文（非明文编码持久化）
    const lsDump = JSON.stringify(Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => {
      const k = localStorage.key(i)!;
      return [k, localStorage.getItem(k)];
    })));
    expect(lsDump).not.toContain("v46-almond");
    expect(lsDump).not.toContain("almond");

    // 断网期间直接退出 A 并登录 B（保留 localStorage 模拟真实设备重启/换号）
    await modsA.auth.logout();
    offline = false;
    clearTrackedPageState();

    const modsB = await loadFreshModules({ preserveStorage: true, withAccountBridge: true });
    expect((await modsB.auth.login(deskInfo.users.B.phone, deskInfo.users.B.password, true)).ok).toBe(true);
    await modsB.store.loadVocab(true);
    await new Promise((r) => origSetTimeout(r, 300));
    const dbB = await harness.call("readDesktopDb");
    expect(dbB.cards).toHaveLength(0);
    expect(dbB.logs).toHaveLength(0);

    // 换回 A（模拟联网重开）：A 的离线持久化队列必须自动重放落库，且完成后清理存储键
    await modsB.auth.logout();
    clearTrackedPageState();
    const modsAReload = await loadFreshModules({ preserveStorage: true, withAccountBridge: true });
    expect((await modsAReload.auth.login(deskInfo.users.A.phone, deskInfo.users.A.password, true)).ok).toBe(true);
    await modsAReload.store.loadVocab(true);
    expect(await waitUntil(async () => {
      const dbA = await harness.call("readDesktopDb");
      return dbA.cards.find((c: any) => c.id === "v46-almond")?.card?.reps === 2 && dbA.logs.length === 1;
    }, 3000, 25)).toBe(true);

    // 队列落盘后本地存储键已清空
    const remainingQKeys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith("trainer.vocab.q2."));
    expect(remainingQKeys).toHaveLength(0);
    await modsAReload.auth.logout();
    // 恢复干净的桌面游客服务实例，避免 CloudSync 切号状态影响后续用例
    deskInfo = await harness.call("startDesktop", { resetCloud: true });
    evidence["C02-D4"] = { noPlaintextInStorage: true, bZeroLeak: true, aReplayedAfterReload: true };
  }, 30_000);

  it("C02-D5 [旧端两步平滑降级对照] 旧 Desktop 假 200 (data:null) 触发平滑降级至 PUT cards + POST log，且 log 失败重试绝不重发 cards", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    // 模拟旧端：GET /cards 不返回 _vocabCapabilities，先假设未知（测试未先 loadVocab 或假 200 路径）
    let fakeCommitHits = 0;
    let putCardsHits = 0;
    let postLogHits = 0;
    let failFirstLog = true;

    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      const m = (init?.method || "GET").toUpperCase();
      if (m === "POST" && u.pathname.endsWith("/local/vocab/commit")) {
        fakeCommitHits++;
        // 旧 Desktop 未知路由假 200
        return new Response(JSON.stringify({ code: "200", data: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (m === "PUT" && u.pathname.endsWith("/local/vocab/cards")) {
        putCardsHits++;
        return forward();
      }
      if (m === "POST" && u.pathname.endsWith("/local/vocab/log")) {
        postLogHits++;
        if (failFirstLog) {
          failFirstLog = false;
          return new Response(JSON.stringify({ code: "500", msg: "log blip" }), {
            status: 500,
            headers: { "Content-Type": "application/json" }
          });
        }
        return forward();
      }
      return forward();
    };

    mods.store.putCard({ ...makeDueCard("v46-almond", book, { reps: 2 }), due: new Date(Date.now() + 86400_000).toISOString() });
    mods.store.logEvent({ id: "v46-almond", book, kind: "review", mode: "meaning", rating: 3, correct: true, ms: 390 });
    await mods.store.flush();

    expect(fakeCommitHits).toBe(1);
    expect(mods.store.vocabSaveState.atomicSupported).toBe(false);
    expect(putCardsHits).toBe(1);
    expect(postLogHits).toBe(1);

    // 600ms 重试：因为 cards 已标记 legacyCardsCommitted=true，绝不再重复 PUT /cards！
    expect(await waitUntil(() => postLogHits >= 2 && mods.store.vocabSaveState.status === "saved", 2500, 20)).toBe(true);
    expect(putCardsHits).toBe(1);
    expect(fakeCommitHits).toBe(1);

    const db = await harness.call("readDesktopDb");
    expect(db.cards.find((c: any) => c.id === "v46-almond").card.reps).toBe(2);
    expect(db.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
    evidence["C02-D5"] = { fakeCommitHits, putCardsHits, postLogHits, downgradedCleanly: true };
  });

  it("C02-D6 [52 错误矩阵校验] VOCAB_OP_CONFLICT 不触发串号重置且换新 opId 重试成功；INVALID_VOCAB_COMMIT 不死循环不降级", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);

    let conflictOnce = true;
    const opIds: string[] = [];
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/commit")) {
        const body = JSON.parse(String(init?.body || "{}"));
        opIds.push(body.opId);
        if (conflictOnce) {
          conflictOnce = false;
          return new Response(JSON.stringify({ code: "VOCAB_OP_CONFLICT", msg: "op conflict", data: { opId: body.opId } }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        }
      }
      return forward();
    };

    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 380 });
    await mods.store.flush();
    expect(opIds).toHaveLength(2);
    expect(opIds[0]).not.toBe(opIds[1]);
    expect(mods.store.vs.loaded).toBe(true); // 未被误判为 ACCOUNT_MISMATCH 导致清空会话！
    expect(mods.store.vocabSaveState.atomicSupported).toBe(true); // 未被错误降级！

    // INVALID_VOCAB_COMMIT：不降级且不死循环
    let invalidHits = 0;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/commit")) {
        invalidHits++;
        return new Response(JSON.stringify({ code: "INVALID_VOCAB_COMMIT", msg: "bad payload" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return forward();
    };
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 380 });
    await mods.store.flush();
    await new Promise((r) => origSetTimeout(r, 750));
    expect(invalidHits).toBe(1);
    expect(mods.store.vocabSaveState.status).toBe("error");
    expect(mods.store.vocabSaveState.atomicSupported).toBe(true);
    evidence["C02-D6"] = { opConflictReissued: true, sessionPreserved: true, invalidStoppedLoop: true };
  });

  it("C02-D7 [快捷键与驾驶舱 UI] K 键斩词防连按、输入框聚焦不误触、pagehide/visibilitychange keepalive 与 VocabHome 保存重试", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-beacon", book, { reps: 1, wrong: 2 })],
      kv: { settings: { book, newPerDay: 4, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=new");
    try {
      expect(await waitUntil(() => getVq()?.kind === "q" && app.host.querySelectorAll("button.opt4").length > 0, 3000, 15)).toBe(true);
      const w1 = getVq()!.word!;
      // 数字键作答 + 进入详情卡
      window.dispatchEvent(new KeyboardEvent("keydown", { key: String(getVq()!.ok! + 1), repeat: false }));
      await nextTick();
      // Enter 立即跳过答对自动等待进入详情卡
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: false, cancelable: true }));
      expect(await waitUntil(() => getVq()?.kind === "card", 2000, 15)).toBe(true);

      // 模拟输入框聚焦时按 K：绝不触发斩词！
      const fakeInput = document.createElement("input");
      app.host.appendChild(fakeInput);
      fakeInput.focus();
      fakeInput.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true }));
      await nextTick();
      expect(getVq()?.kind).toBe("card");
      expect(getVq()?.word).toBe(w1);
      fakeInput.remove();

      // 正常按 K + 同帧 repeat K：仅斩第 1 词，不误斩第 2 词
      recordedRequests.length = 0;
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", repeat: false, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", repeat: true, cancelable: true }));
      await nextTick();
      expect(getVq()?.kind).toBe("q");
      expect(getVq()?.word).not.toBe(w1);

      // pagehide 触发 keepalive 原子提交，立即落库 SQLite
      window.dispatchEvent(new Event("pagehide"));
      expect(await waitUntil(async () => {
        const db = await harness.call("readDesktopDb");
        return db.logs.filter((l: any) => l.kind === "kill").length === 1;
      }, 2500, 20)).toBe(true);
      expect(recordedRequests.some((r) => r.method === "POST" && r.path.endsWith("/local/vocab/commit") && r.keepalive === true)).toBe(true);

      // 回到 VocabHome，核对驾驶舱展示掌握进度、错词突击入口与已保存指示
      await app.router.push("/vocab");
      expect(await waitUntil(() => !!app.host.querySelector(".vh-master") && !!app.host.querySelector(".vh-blitz-btn"), 2500, 20)).toBe(true);
      expect(app.host.querySelector(".vh-master")?.textContent).toContain("已掌握");
      expect(app.host.querySelector(".vh-blitz-btn")?.textContent).toContain("错词突击");
      expect(app.host.querySelector(".vh-sync-pill")?.textContent).toContain("已保存");
      evidence["C02-D7"] = { killShortcutSafe: true, inputGuardOk: true, pagehideKeepalive: true, cockpitRendered: true };
    } finally {
      app.unmount();
    }
  });
});
