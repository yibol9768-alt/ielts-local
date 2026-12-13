// @vitest-environment jsdom
// 46-vocab-review WebAPI 路径跨层基线验收（需 VITE_WEB=1 运行）：
// 真实 Vue（VocabStudy.vue）+ 真实 store.ts + 真实 api.ts(webRequest) + 真实 web/session.ts + 真实 webapi/server.mjs + 真实分账号 SQLite。
// 产品与既有测试只读；断言按真实正确性不变量编写。
import { createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeDueCard,
  nodeHttpFetch,
  spawnHarness,
  waitUntil,
  writeEvidence,
  type HarnessClient
} from "./test-utils";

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
let webInfo: { port: number; origin: string; apiBase: string; bookId: string };
let activeInterceptor: FetchInterceptor | null = null;
const cookieJar = new Map<string, string>();
let activeExpectedAccountId: string | null = null;
const recordedRequests: Array<{ method: string; path: string; keepalive?: boolean; idempotencyKey?: string; expectedAccount?: string }> = [];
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

async function registerAndLogin(phone: string, password: string) {
  let r = await rawWebAuthCall("register", {
    phone,
    password,
    confirmPassword: password,
    deviceId: "web-synth-46-device",
    deviceName: "Vitest Web46"
  });
  if (r.status === 409) {
    r = await rawWebAuthCall("login", {
      phone,
      password,
      deviceId: "web-synth-46-device",
      deviceName: "Vitest Web46"
    });
  }
  expect([200, 201]).toContain(r.status);
  const uid = String(r.json.user.id);
  activeExpectedAccountId = uid;
  return uid;
}

async function loginAccount(phone: string, password: string) {
  const r = await rawWebAuthCall("login", {
    phone,
    password,
    deviceId: "web-synth-46-device",
    deviceName: "Vitest Web46"
  });
  expect([200, 201]).toContain(r.status);
  const uid = String(r.json.user.id);
  activeExpectedAccountId = uid;
  return uid;
}

async function logoutAccount() {
  const r = await rawWebAuthCall("logout", {});
  expect(r.status).toBe(200);
  activeExpectedAccountId = null;
}

async function loadFreshWebModules() {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem("trainer.debug", "1");
  delete (window as any).trainer;
  const [session, apiMod, store, VocabStudy] = await Promise.all([
    import("@/web/session"),
    import("@/lib/api"),
    import("@/lib/vocab/store"),
    import("@/views/VocabStudy.vue")
  ]);
  expect(session.IS_WEB).toBe(true);
  session.setExpectedAccountProvider(() => activeExpectedAccountId);
  return { session, apiMod, store, VocabStudy: VocabStudy.default };
}

const WEB_USERS = {
  A: { phone: "19900046011", password: "SynthWebA46!" },
  B: { phone: "19900046012", password: "SynthWebB46!" }
};
let uidA = "";
let uidB = "";

const evidenceSummary: Record<string, any> = {};

beforeAll(async () => {
  harness = await spawnHarness();
  webInfo = await harness.call("startWeb");
  installWindowTracker();
  uidA = await registerAndLogin(WEB_USERS.A.phone, WEB_USERS.A.password);
  await logoutAccount();
  uidB = await registerAndLogin(WEB_USERS.B.phone, WEB_USERS.B.password);
  await logoutAccount();
}, 30_000);

beforeEach(async () => {
  activeInterceptor = null;
  recordedRequests.length = 0;
  cookieJar.clear();
  activeExpectedAccountId = null;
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
  delete (window as any).__vq;
  document.body.innerHTML = "";
});

afterAll(async () => {
  writeEvidence("web-summary", evidenceSummary);
  await harness.close();
});

describe("46-vocab-review WebAPI 跨层独立基线验收（IS_WEB=true + 真实 startWebApi + 分账号 SQLite）", () => {
  it("VR-01w [正例 · 用户可达] WebAPI 路径真实 VocabStudy 复习交互落库分账号 SQLite", async () => {
    const uid = await loginAccount(WEB_USERS.A.phone, WEB_USERS.A.password);
    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;

    // 预置 1 张到期复习卡并走真实 webapi 写入
    await mods.apiMod.api.put("/local/vocab/kv/settings", {
      value: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false }
    });
    await mods.apiMod.api.put("/local/vocab/cards", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })]
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/vocab", component: { render: () => h("div", "home") } },
        { path: "/vocab/study", component: mods.VocabStudy }
      ]
    });
    await router.push("/vocab/study?mode=review");
    await router.isReady();
    const app = createApp({ render: () => h(RouterView) });
    app.use(router);
    app.mount(host);
    try {
      expect(await waitUntil(() => typeof (window as any).__vq === "function" && (window as any).__vq()?.kind === "q" && host.querySelectorAll("button.opt4").length > 0, 4000, 20)).toBe(true);
      const vq = (window as any).__vq();
      const btns = [...host.querySelectorAll<HTMLButtonElement>("button.opt4")];
      btns[vq.ok].click();
      await nextTick();
      expect(await waitUntil(() => (window as any).__vq()?.kind === "finish", 3000, 20)).toBe(true);
      expect(await waitUntil(async () => {
        const db = await harness.call("readWebUserDb", { userId: uid });
        return db.logs.filter((l: any) => l.kind === "review").length === 1;
      }, 3000, 30)).toBe(true);

      const db = await harness.call("readWebUserDb", { userId: uid });
      const card = db.cards.find((c: any) => c.id === "v46-almond").card;
      evidenceSummary["VR-01w"] = {
        classification: "正例 · 用户可达（WebAPI 路径）",
        userId: uid,
        sqliteReps: card.reps,
        sqliteReviewLogs: db.logs.filter((l: any) => l.kind === "review").length,
        idempotencyRows: db.idempotencyCount
      };
      expect(card.reps).toBe(2);
      expect(db.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
    } finally {
      app.unmount();
      host.remove();
    }
  });

  it("VR-08b [反例 · 用户可达] Web 路径 600ms 防抖未到触发 beforeunload：flushOnUnload 未用 keepalive 且串行 await 导致关页丢日志/卡片", async () => {
    const uid = await loginAccount(WEB_USERS.A.phone, WEB_USERS.A.password);
    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;

    await mods.apiMod.api.put("/local/vocab/cards", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })]
    });
    await mods.store.loadVocab(true);

    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 400 });
    recordedRequests.length = 0;

    // 模拟浏览器真实 page unload 语义：仅 keepalive:true 的同步发起请求能在卸载后送达，非 keepalive 请求会被浏览器中止
    let unloading = true;
    activeInterceptor = async (url, init, forward) => {
      if (unloading && !init?.keepalive) {
        throw new TypeError("Browser cancelled non-keepalive fetch during page unload");
      }
      return forward();
    };

    // 防抖 600ms 未到即触发 beforeunload
    window.dispatchEvent(new Event("beforeunload"));
    await new Promise((r) => setTimeout(r, 120));
    // 真实浏览器卸载后不会再执行后续定时重试；停止卸载模拟后检查服务端 SQLite 与请求头
    const writesDuringUnload = recordedRequests.filter((r) => r.method !== "GET");
    const db = await harness.call("readWebUserDb", { userId: uid });

    evidenceSummary["VR-08b"] = {
      classification: "反例 · 用户可达（Web 关页丢数）",
      writesAttemptedSynchronously: writesDuringUnload.map((r) => ({ method: r.method, path: r.path, keepalive: !!r.keepalive })),
      sqliteRepsAfterUnload: db.cards.find((c: any) => c.id === "v46-almond")?.card?.reps,
      sqliteLogsAfterUnload: db.logs.length
    };

    // 不变量：Web 卸载时卡片和日志都应同步以 keepalive:true 发出并落盘
    expect(writesDuringUnload.some((r) => r.path.endsWith("/local/vocab/cards") && r.keepalive === true)).toBe(true);
    expect(writesDuringUnload.some((r) => r.path.endsWith("/local/vocab/log") && r.keepalive === true)).toBe(true);
    expect(db.cards.find((c: any) => c.id === "v46-almond")?.card?.reps).toBe(2);
    expect(db.logs).toHaveLength(1);
  });

  it("VR-12 [Part A 正例 / Part B 反例 · 低网抖动可达] WebAPI POST /local/vocab/log 已提交但响应丢失：同批次重试靠 Idempotency-Key 去重，跨 flush() 重试生成新键导致重复写库", async () => {
    const uid = await loginAccount(WEB_USERS.A.phone, WEB_USERS.A.password);
    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;

    await mods.apiMod.api.put("/local/vocab/cards", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-beacon", book, { reps: 1 })
      ]
    });
    await mods.store.loadVocab(true);

    // Part A（正例）：第 1 次 POST 已提交 SQLite 后响应丢失，webRequest 内建第 2 次重试复用同一 Idempotency-Key -> 零重复
    let partAAttempt = 0;
    const partAKeys: string[] = [];
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/log")) {
        partAAttempt++;
        const k = (init?.headers as any)?.["Idempotency-Key"] || "";
        partAKeys.push(k);
        const real = await forward();
        if (partAAttempt === 1) throw new TypeError("Response dropped after webapi commit (attempt 1)");
        return real;
      }
      return forward();
    };
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 420 });
    await mods.store.flush();
    const dbAfterPartA = await harness.call("readWebUserDb", { userId: uid });
    const partALogs = dbAfterPartA.logs.filter((l: any) => l.id === "v46-almond");
    expect(partAAttempt).toBe(2);
    expect(partAKeys[0]).toBe(partAKeys[1]);
    expect(partALogs).toHaveLength(1); // 正例：同批 webRequest 重试成功去重！

    // Part B（反例）：第 1 次 POST 已提交 SQLite 后响应丢失，且同批内建第 2、3 次重试遇短时断网失败 -> webRequest 抛错给 flush()
    // flush() 的 catch 600ms 后发起新 flush()，生成全新 Idempotency-Key -> SQLite 插入重复行！
    let partBAttempt = 0;
    const partBKeys: string[] = [];
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/log")) {
        partBAttempt++;
        const k = (init?.headers as any)?.["Idempotency-Key"] || "";
        partBKeys.push(k);
        if (partBAttempt === 1) {
          await forward(); // 真实写入 SQLite！
          throw new TypeError("Response dropped after webapi commit (flush#1 attempt 1)");
        }
        if (partBAttempt <= 3) {
          // webRequest 剩余 2 次内建重试期间网络仍短暂中断
          throw new TypeError("Transient disconnect during webRequest retries 2-3");
        }
        return forward(); // 600ms 后 flush#2 重试时网络恢复
      }
      return forward();
    };
    mods.store.rate("v46-beacon", 3, { kind: "review", mode: "meaning", correct: true, ms: 430 });
    await mods.store.flush();
    // 等待 flush#2（600ms 调度）执行完毕
    expect(await waitUntil(() => partBAttempt >= 4, 5000, 30)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));

    const dbAfterPartB = await harness.call("readWebUserDb", { userId: uid });
    const partBLogs = dbAfterPartB.logs.filter((l: any) => l.id === "v46-beacon");

    evidenceSummary["VR-12"] = {
      classification: "Part A 正例 / Part B 反例 · 低网抖动可达",
      partA: { attempts: partAAttempt, sameKey: partAKeys[0] === partAKeys[1], sqliteRows: partALogs.length },
      partB: {
        attempts: partBAttempt,
        flush1Key: partBKeys[0],
        flush2Key: partBKeys[3],
        keysDifferAcrossFlushes: partBKeys[0] !== partBKeys[3],
        sqliteRows: partBLogs.length,
        sqliteTimestamps: partBLogs.map((l: any) => l.at)
      }
    };

    // 不变量：跨 flush() 重试同一批待写事件时，不应因生成新 Idempotency-Key 而在 SQLite 写入重复日志
    expect(partBLogs).toHaveLength(1);
  }, 15_000);

  it("VR-16 [反例 · 用户可达 · P0] WebAPI 正常退出换号（合成账号 A → B）：A 的挂起防抖词卡/日志及 401 重试队列在 B 登录后写入 B 的独立 SQLite", async () => {
    // 账号 A 登录并复习
    await loginAccount(WEB_USERS.A.phone, WEB_USERS.A.password);

    const mods = await loadFreshWebModules();
    const book = webInfo.bookId;
    await mods.apiMod.api.put("/local/vocab/cards", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })]
    });
    await mods.store.loadVocab(true);

    // 账号 A 复习一词，600ms 防抖尚在挂起
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 510 });

    // 正常退出 A；等待一次 600ms 触发观察 401 后是否停手（真实情况：catch 不识别 401，继续 600ms 循环重试！）
    await logoutAccount();
    await new Promise((r) => setTimeout(r, 750));

    // 现在正常登录合成账号 B（同标签页 SPA 换号，Cookie 与 expectedAccountProvider 均变为 B）
    await loginAccount(WEB_USERS.B.phone, WEB_USERS.B.password);
    // 等待仍在循环重试的 store.ts 定时器把 A 的挂起队列（cards + log）发完并落盘
    await waitUntil(async () => {
      const dbCheck = await harness.call("readWebUserDb", { userId: uidB });
      return dbCheck.cards.length > 0 && dbCheck.logs.length > 0;
    }, 2500, 30);

    const dbA = await harness.call("readWebUserDb", { userId: uidA });
    const dbB = await harness.call("readWebUserDb", { userId: uidB });
    const writesUnderB = recordedRequests.filter(
      (r) => r.method !== "GET" && r.expectedAccount === uidB && (r.path.endsWith("/local/vocab/cards") || r.path.endsWith("/local/vocab/log"))
    );

    evidenceSummary["VR-16"] = {
      classification: "反例 · 用户可达（P0 Web 跨账号串写）",
      uidA,
      uidB,
      writesSentWithAccountBHeader: writesUnderB.map((r) => ({ method: r.method, path: r.path, expectedAccount: r.expectedAccount })),
      dbA_almondReps: dbA.cards.find((c: any) => c.id === "v46-almond")?.card?.reps,
      dbA_logCount: dbA.logs.length,
      dbB_cardIds: dbB.cards.map((c: any) => ({ id: c.id, reps: c.card.reps })),
      dbB_logCount: dbB.logs.length
    };

    // 不变量：A 退出后挂起词卡/日志不得在 B 登录后借用 B 的会话与 X-Expected-Account-Id 写入 B 的 SQLite
    expect(dbB.cards).toHaveLength(0);
    expect(dbB.logs).toHaveLength(0);
  }, 15_000);
});
