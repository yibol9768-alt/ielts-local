// @vitest-environment jsdom
// 50-vocab-study 专属跨层验证（真实 Vue + store.ts + localBackend.js + SQLite）：
// 覆盖 VR-02（完成打卡/及时提交/未达标不误报/离页不重复）、VR-03b（首次复习 meaning 答错看详情与补考/不重复计入复习/兼容 new 与 wrong 模式）、
// VR-06（点斩与自评同帧连击/键盘长按与焦点回车/不误挡合法下一题）及重开数据对照。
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
} from "../vocab-review/test-utils";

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
const recordedRequests: Array<{ method: string; path: string; keepalive?: boolean; body?: any; ts: number }> = [];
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

async function loadFreshModules() {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem("trainer.debug", "1");
  (window as any).trainer = {
    apiBase: `http://127.0.0.1:${deskInfo.port}/api`
  };
  const [store, VocabStudy, VocabHome, OverlayHost] = await Promise.all([
    import("@/lib/vocab/store"),
    import("@/views/VocabStudy.vue"),
    import("@/views/VocabHome.vue"),
    import("@/components/ui/OverlayHost.vue")
  ]);
  return {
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

function readHomeNums(host: HTMLElement) {
  const nums = [...host.querySelectorAll(".vh-nums > div")];
  const learnedRaw = nums[0]?.querySelector("b")?.textContent?.trim() || "";
  const reviewLeftRaw = nums[1]?.querySelector("b")?.textContent?.trim() || "";
  return {
    learnedRaw,
    learned: Number((learnedRaw.split("/")[0] || "").trim()),
    reviewLeft: Number(reviewLeftRaw),
    checkedInBadge: !!host.querySelector(".vh-done-tag")
  };
}

function getVq(): { kind?: string; t?: string; word?: string; ok?: number; answered?: boolean } | null {
  const fn = (window as any).__vq;
  return typeof fn === "function" ? fn() : null;
}

async function waitForStepKind(wantKind: string, timeoutMs = 4000) {
  const ok = await waitUntil(() => getVq()?.kind === wantKind, timeoutMs, 15);
  if (!ok) throw new Error(`Timed out waiting for step kind=${wantKind}, got=${JSON.stringify(getVq())}`);
}

async function answerCurrentQuestion(host: HTMLElement, correct: boolean) {
  const ok = await waitUntil(() => {
    const vq = getVq();
    return vq?.kind === "q" && !vq.answered && host.querySelectorAll("button.opt4").length > 0;
  }, 4000, 15);
  if (!ok) throw new Error(`Question buttons not ready: ${JSON.stringify(getVq())}`);
  const vq = getVq()!;
  const btns = [...host.querySelectorAll<HTMLButtonElement>("button.opt4")];
  const idx = correct ? vq.ok! : (vq.ok! + 1) % btns.length;
  btns[idx].click();
  await nextTick();
  return vq;
}

const evidenceSummary: Record<string, any> = {};

beforeAll(async () => {
  harness = await spawnHarness();
  deskInfo = await harness.call("startDesktop", { resetCloud: true });
  installWindowTracker();
}, 30_000);

beforeEach(async () => {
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
    recordedRequests.push({ method, path: u.pathname, keepalive: init?.keepalive, body: parsedBody, ts: Date.now() });
    const p = nodeHttpFetch(urlStr, init, deskInfo.headers);
    inFlightFetches.add(p);
    p.finally(() => inFlightFetches.delete(p)).catch(() => {});
    return p;
  });
});

async function drainPendingRequests() {
  clearTrackedPageState();
  for (let i = 0; i < 6; i++) {
    if (inFlightFetches.size > 0) await Promise.allSettled([...inFlightFetches]);
    await new Promise((r) => origSetTimeout(r, 15));
    if (inFlightFetches.size === 0) break;
  }
}

afterEach(async () => {
  await drainPendingRequests();
  vi.restoreAllMocks();
  delete (window as any).__vq;
  document.body.innerHTML = "";
});

afterAll(async () => {
  writeEvidence("vocab-study-50-summary", evidenceSummary);
  await harness.close();
});

describe("50-vocab-study VocabStudy 专项交互与重开对照验收", () => {
  it("VS-01 [VR-02 正例 · 打卡/及时提交/离页不重复/重开对照] 复习完成当日最后任务打卡 1 次，离开与卸载不重复提交，重开一致", async () => {
    const book = deskInfo.bookId;
    const todayIso = new Date().toISOString();
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        ...["v46-beacon", "v46-canyon", "v46-drizzle", "v46-ember", "v46-falcon"].map((id) =>
          makeDueCard(id, book, { reps: 2, due: new Date(Date.now() + 5 * 86400_000).toISOString() })
        )
      ],
      logs: [{ id: "v46-beacon", book, at: todayIso, kind: "new", mode: "group", rating: 3, correct: null, ms: null }],
      kv: { settings: { book, newPerDay: 5, reviewCap: 200, accent: "en-GB", autoPlay: false }, checkins: [] }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      recordedRequests.length = 0;
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("finish");

      expect(await waitUntil(async () => {
        const db = await harness.call("readDesktopDb");
        return db.logs.filter((l: any) => l.kind === "review").length === 1 && Array.isArray(db.kv.checkins) && db.kv.checkins.length === 1;
      }, 2500, 20)).toBe(true);

      const todayK = mods.store.dayKey();
      const finishText = app.host.querySelector(".end-head")?.textContent || "";
      expect(finishText).toContain("今日已打卡");
      expect(finishText).toContain("连续 1 天");

      const reqsBeforeLeave = {
        checkinPuts: recordedRequests.filter((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/kv/checkins")).length,
        cardPuts: recordedRequests.filter((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/cards")).length,
        logPosts: recordedRequests.filter((r) => r.method === "POST" && r.path.endsWith("/local/vocab/log")).length
      };

      // 点击「回到单词」离页 + 触发 beforeunload，验证离页不重复写入
      const backBtn = [...app.host.querySelectorAll<HTMLButtonElement>(".end-act button")].find((b) => b.textContent?.includes("回到单词"));
      expect(backBtn).toBeTruthy();
      backBtn!.click();
      await nextTick();
      window.dispatchEvent(new Event("beforeunload"));
      await new Promise((r) => origSetTimeout(r, 150));

      const reqsAfterLeave = {
        checkinPuts: recordedRequests.filter((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/kv/checkins")).length,
        cardPuts: recordedRequests.filter((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/cards")).length,
        logPosts: recordedRequests.filter((r) => r.method === "POST" && r.path.endsWith("/local/vocab/log")).length
      };
      expect(reqsBeforeLeave).toEqual({ checkinPuts: 1, cardPuts: 1, logPosts: 1 });
      expect(reqsAfterLeave).toEqual({ checkinPuts: 1, cardPuts: 1, logPosts: 1 });

      // 重开应用对照 VocabHome 与 SQLite
      app.unmount();
      const mods2 = await loadFreshModules();
      const app2 = await mountVocabApp(mods2, "/vocab");
      try {
        expect(await waitUntil(() => mods2.store.vs.loaded)).toBe(true);
        const reopenUi = readHomeNums(app2.host);
        const db = await harness.call("readDesktopDb");
        evidenceSummary["VS-01"] = { reqsBeforeLeave, reqsAfterLeave, reopenUi, dbCheckins: db.kv.checkins, dbReviewLogs: db.logs.filter((l: any) => l.kind === "review").length };
        expect(reopenUi.reviewLeft).toBe(0);
        expect(reopenUi.checkedInBadge).toBe(true);
        expect(db.kv.checkins).toEqual([todayK]);
        expect(db.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
      } finally {
        app2.unmount();
      }
    } finally {
      app.unmount();
    }
  });

  it("VS-02 [VR-02 反例 · 未达标不误报] 仍有新词、定额复习未清完或空复习页均不得打卡与误报", async () => {
    const book = deskInfo.bookId;

    // (a) 仍有未学新词（newLeft > 0）时完成全部 1 词复习
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 5, reviewCap: 200, accent: "en-GB", autoPlay: false }, checkins: [] }
    });
    const modsA = await loadFreshModules();
    const appA = await mountVocabApp(modsA, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      recordedRequests.length = 0;
      await answerCurrentQuestion(appA.host, true);
      await waitForStepKind("finish");
      expect(await waitUntil(async () => (await harness.call("readDesktopDb")).logs.some((l: any) => l.kind === "review"), 2500, 20)).toBe(true);
      const textA = appA.host.querySelector(".end-head")?.textContent || "";
      const dbA = await harness.call("readDesktopDb");
      expect(modsA.store.plan().done).toBe(false);
      expect(textA).not.toContain("今日已打卡");
      expect(modsA.store.vs.checkins).toEqual([]);
      expect(dbA.kv.checkins).toEqual([]);
      expect(recordedRequests.filter((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/kv/checkins"))).toHaveLength(0);
    } finally {
      appA.unmount();
    }

    // (b) 定额 ?mode=review&r=1 仅复习 1 词，仍有 1 词到期（reviewLeft=1）
    await drainPendingRequests();
    await harness.call("clearDesktopVocab");
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-beacon", book, { reps: 1 }),
        ...["v46-canyon", "v46-drizzle", "v46-ember", "v46-falcon"].map((id) =>
          makeDueCard(id, book, { reps: 2, due: new Date(Date.now() + 5 * 86400_000).toISOString() })
        )
      ],
      kv: { settings: { book, newPerDay: 5, reviewCap: 200, accent: "en-GB", autoPlay: false }, checkins: [] }
    });
    const modsB = await loadFreshModules();
    const appB = await mountVocabApp(modsB, "/vocab/study?mode=review&r=1");
    try {
      await waitForStepKind("q");
      recordedRequests.length = 0;
      await answerCurrentQuestion(appB.host, true);
      await waitForStepKind("finish");
      expect(await waitUntil(async () => (await harness.call("readDesktopDb")).logs.some((l: any) => l.kind === "review"), 2500, 20)).toBe(true);
      const textB = appB.host.querySelector(".end-head")?.textContent || "";
      const dbB = await harness.call("readDesktopDb");
      expect(modsB.store.plan().reviewLeft).toBe(1);
      expect(modsB.store.plan().done).toBe(false);
      expect(textB).not.toContain("今日已打卡");
      expect(dbB.kv.checkins).toEqual([]);
      expect(recordedRequests.filter((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/kv/checkins"))).toHaveLength(0);
    } finally {
      appB.unmount();
    }

    // (c) 空复习页（0 词到期，显示 EmptyState）即使当日 plan().done=true 也不应由空页触发 finish 写入
    await drainPendingRequests();
    await harness.call("clearDesktopVocab");
    const todayIso = new Date().toISOString();
    await harness.call("seedDesktop", {
      cards: ["v46-almond", "v46-beacon", "v46-canyon", "v46-drizzle", "v46-ember", "v46-falcon"].map((id) =>
        makeDueCard(id, book, { reps: 2, due: new Date(Date.now() + 5 * 86400_000).toISOString() })
      ),
      logs: [{ id: "v46-almond", book, at: todayIso, kind: "new", mode: "group", rating: 3, correct: null, ms: null }],
      kv: { settings: { book, newPerDay: 5, reviewCap: 200, accent: "en-GB", autoPlay: false }, checkins: [] }
    });
    const modsC = await loadFreshModules();
    const appC = await mountVocabApp(modsC, "/vocab/study?mode=review");
    try {
      expect(await waitUntil(() => appC.host.textContent?.includes("今天没有要复习的词") === true, 3000, 20)).toBe(true);
      await new Promise((r) => origSetTimeout(r, 120));
      const dbC = await harness.call("readDesktopDb");
      expect(dbC.kv.checkins).toEqual([]);
      expect(recordedRequests.filter((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/kv/checkins"))).toHaveLength(0);
      evidenceSummary["VS-02"] = {
        caseAUnfinishedNew: { checkedIn: false },
        caseBQuotaPartialReview: { reviewLeft: 1, checkedIn: false },
        caseCEmptyReviewState: { checkedIn: false }
      };
    } finally {
      appC.unmount();
    }
  });

  it("VS-03 [VR-02 正例 · 已打卡后二次复习不重复写 checkins] 当日已打卡再复习离开，不重复发 PUT checkins", async () => {
    const book = deskInfo.bookId;
    const modsPre = await loadFreshModules();
    const todayK = modsPre.store.dayKey();
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        ...["v46-beacon", "v46-canyon", "v46-drizzle", "v46-ember", "v46-falcon"].map((id) =>
          makeDueCard(id, book, { reps: 2, due: new Date(Date.now() + 5 * 86400_000).toISOString() })
        )
      ],
      kv: { settings: { book, newPerDay: 5, reviewCap: 200, accent: "en-GB", autoPlay: false }, checkins: [todayK] }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      recordedRequests.length = 0;
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("finish");
      expect(await waitUntil(async () => (await harness.call("readDesktopDb")).logs.some((l: any) => l.kind === "review"), 2500, 20)).toBe(true);
      app.host.querySelector<HTMLButtonElement>("button.exit-btn")!.click();
      await nextTick();
      await new Promise((r) => origSetTimeout(r, 120));
      const db = await harness.call("readDesktopDb");
      const checkinPuts = recordedRequests.filter((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/kv/checkins")).length;
      evidenceSummary["VS-03"] = { checkinPuts, dbCheckins: db.kv.checkins };
      expect(checkinPuts).toBe(0);
      expect(db.kv.checkins).toEqual([todayK]);
    } finally {
      app.unmount();
    }
  });

  it("VS-04 [VR-03b 正例 · 首次复习 meaning 答错完整闭环 + 重开对照] 展示对应详情卡与组末补考，不二次计入复习", async () => {
    const book = deskInfo.bookId;
    const todayIso = new Date().toISOString();
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-beacon", book, { reps: 1 }),
        ...["v46-canyon", "v46-drizzle", "v46-ember", "v46-falcon"].map((id) =>
          makeDueCard(id, book, { reps: 2, due: new Date(Date.now() + 5 * 86400_000).toISOString() })
        )
      ],
      logs: [{ id: "v46-canyon", book, at: todayIso, kind: "new", mode: "group", rating: 3, correct: null, ms: null }],
      kv: { settings: { book, newPerDay: 5, reviewCap: 200, accent: "en-GB", autoPlay: false }, checkins: [] }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      expect(getVq()?.t).toBe("meaning");
      const firstWord = String(getVq()?.word);
      const firstId = `v46-${firstWord}`;
      const secondId = firstId === "v46-almond" ? "v46-beacon" : "v46-almond";

      // 第 1 词答错
      await answerCurrentQuestion(app.host, false);
      const detailBtn = [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("看详情"));
      expect(detailBtn).toBeTruthy();
      detailBtn!.click();
      await waitForStepKind("card");

      // 校验展示的是对应词的只读详情卡（无自评/斩按钮）
      expect(getVq()?.word).toBe(firstWord);
      expect(app.host.querySelector(".vs-card")?.textContent?.toLowerCase()).toContain(firstWord);
      expect(app.host.querySelector("button.rate.kill")).toBeNull();
      expect(app.host.querySelector("button.rate.r3")).toBeNull();

      // 点「继续」进入第 2 词
      const contBtn = [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("继续"));
      expect(contBtn).toBeTruthy();
      contBtn!.click();
      await waitForStepKind("q");
      expect(getVq()?.word).not.toBe(firstWord);

      // 第 2 词答对 -> 自动推进到第 1 词的末尾补考题（带「再考一次」标签）
      await answerCurrentQuestion(app.host, true);
      expect(await waitUntil(() => getVq()?.kind === "q" && getVq()?.word === firstWord && !getVq()?.answered, 2500, 20)).toBe(true);
      expect(app.host.querySelector(".q-type .tag.warn")?.textContent?.trim()).toBe("再考一次");

      // 补考答对 -> finish 且触发打卡
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("finish");
      expect(await waitUntil(async () => {
        const db = await harness.call("readDesktopDb");
        return db.logs.filter((l: any) => l.kind === "review").length === 2
          && db.logs.filter((l: any) => l.kind === "test").length === 1
          && Array.isArray(db.kv.checkins) && db.kv.checkins.length === 1;
      }, 3000, 20)).toBe(true);

      const db = await harness.call("readDesktopDb");
      const firstCard = db.cards.find((c: any) => c.id === firstId).card;
      const secondCard = db.cards.find((c: any) => c.id === secondId).card;
      expect(firstCard.reps).toBe(2); // 补考绝不二次加 reps
      expect(firstCard.lapses).toBe(1);
      expect(firstCard.state).toBe(3);
      expect(firstCard.wrong).toBe(1);
      expect(secondCard.reps).toBe(2);
      expect(secondCard.lapses).toBe(0);
      expect(secondCard.state).toBe(2);
      expect(db.logs.filter((l: any) => l.id === firstId && l.kind === "review")).toHaveLength(1);
      expect(db.logs.filter((l: any) => l.id === firstId && l.kind === "test" && l.correct === true)).toHaveLength(1);

      // 完全重开对照
      app.unmount();
      const mods2 = await loadFreshModules();
      const app2 = await mountVocabApp(mods2, "/vocab");
      try {
        expect(await waitUntil(() => mods2.store.vs.loaded)).toBe(true);
        const reopenUi = readHomeNums(app2.host);
        evidenceSummary["VS-04"] = {
          firstId,
          firstCard: { reps: firstCard.reps, lapses: firstCard.lapses, state: firstCard.state, wrong: firstCard.wrong },
          secondCard: { reps: secondCard.reps, lapses: secondCard.lapses, state: secondCard.state },
          reopenUi,
          reopenReviewedToday: mods2.store.reviewedToday()
        };
        expect(reopenUi.reviewLeft).toBe(0);
        expect(reopenUi.checkedInBadge).toBe(true);
        expect(mods2.store.reviewedToday()).toBe(2);
      } finally {
        app2.unmount();
      }
    } finally {
      app.unmount();
    }
  });

  it("VS-05 [VR-03b 反例边界 · 补考再答错不死循环、不二次计复习且及时提交] 补考答错仅再看一次详情卡后直接 finish", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false }, checkins: [] }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      // 首答答错 -> 看详情 -> 继续 -> 补考
      await answerCurrentQuestion(app.host, false);
      [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("看详情"))!.click();
      await waitForStepKind("card");
      [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("继续"))!.click();
      await waitForStepKind("q");
      expect(app.host.querySelector(".q-type .tag.warn")?.textContent?.trim()).toBe("再考一次");

      // 补考再次答错 -> 再次看详情 -> 点继续应直接到 finish（不无限补考）且立即提交（<400ms，不等 600ms 防抖）
      await answerCurrentQuestion(app.host, false);
      const tRetryEnd = Date.now();
      [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("看详情"))!.click();
      await waitForStepKind("card");
      [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("继续"))!.click();
      await waitForStepKind("finish");

      expect(await waitUntil(async () => {
        const db = await harness.call("readDesktopDb");
        return db.logs.filter((l: any) => l.kind === "review").length === 1
          && db.logs.filter((l: any) => l.kind === "test").length === 1;
      }, 450, 15)).toBe(true);
      const flushLatencyMs = Date.now() - tRetryEnd;

      const db = await harness.call("readDesktopDb");
      const card = db.cards.find((c: any) => c.id === "v46-almond").card;
      evidenceSummary["VS-05"] = {
        flushLatencyMs,
        reps: card.reps,
        lapses: card.lapses,
        reviewLogs: db.logs.filter((l: any) => l.kind === "review").length,
        testLogs: db.logs.filter((l: any) => l.kind === "test")
      };
      expect(card.reps).toBe(2);
      expect(card.lapses).toBe(1);
      expect(db.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
      expect(db.logs.filter((l: any) => l.kind === "test")).toHaveLength(1);
      expect(db.logs.find((l: any) => l.kind === "test").correct).toBe(false);
    } finally {
      app.unmount();
    }
  });

  it("VS-06 [VR-03b 模式兼容正例] 保留新学 mode=new meaning 答错进自带自评卡，且错词 mode=wrong meaning 答错有详情卡与补考", async () => {
    const book = deskInfo.bookId;

    // (a) mode=new：首词 meaning 答错 → 点「看详情」直接到自带自评/斩按钮的详情卡（不重复插卡）
    await harness.call("seedDesktop", {
      kv: { settings: { book, newPerDay: 3, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    const modsNew = await loadFreshModules();
    const appNew = await mountVocabApp(modsNew, "/vocab/study?mode=new");
    try {
      await waitForStepKind("q");
      const w1 = getVq()?.word;
      await answerCurrentQuestion(appNew.host, false);
      [...appNew.host.querySelectorAll("button")].find((b) => b.textContent?.includes("看详情"))!.click();
      await waitForStepKind("card");
      expect(getVq()?.word).toBe(w1);
      // 应有自评与斩按钮（rate=true）
      expect(appNew.host.querySelector("button.rate.r3")).toBeTruthy();
      expect(appNew.host.querySelector("button.rate.kill")).toBeTruthy();
      appNew.host.querySelector<HTMLButtonElement>("button.rate.r3")!.click();
      await waitForStepKind("q");
      expect(getVq()?.word).not.toBe(w1);
    } finally {
      appNew.unmount();
    }

    // (b) mode=wrong：reps=1 错词 meaning 答错 → 看详情卡（rate=false）→ 继续 → 补考 → 补考答对不二次计 review
    await drainPendingRequests();
    await harness.call("clearDesktopVocab");
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1, wrong: 2, due: new Date(Date.now() + 5 * 86400_000).toISOString() })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    const modsWrong = await loadFreshModules();
    const appWrong = await mountVocabApp(modsWrong, "/vocab/study?mode=wrong");
    try {
      await waitForStepKind("q");
      expect(getVq()?.t).toBe("meaning");
      await answerCurrentQuestion(appWrong.host, false);
      [...appWrong.host.querySelectorAll("button")].find((b) => b.textContent?.includes("看详情"))!.click();
      await waitForStepKind("card");
      expect(appWrong.host.querySelector("button.rate.kill")).toBeNull();
      [...appWrong.host.querySelectorAll("button")].find((b) => b.textContent?.includes("继续"))!.click();
      await waitForStepKind("q");
      expect(appWrong.host.querySelector(".q-type .tag.warn")?.textContent?.trim()).toBe("再考一次");
      await answerCurrentQuestion(appWrong.host, true);
      await waitForStepKind("finish");
      expect(await waitUntil(async () => (await harness.call("readDesktopDb")).logs.length === 2, 2500, 20)).toBe(true);
      const db = await harness.call("readDesktopDb");
      const card = db.cards.find((c: any) => c.id === "v46-almond").card;
      evidenceSummary["VS-06"] = { newModePreserved: true, wrongModeReps: card.reps, wrongModeLogs: db.logs.map((l: any) => l.kind) };
      expect(card.reps).toBe(2);
      expect(db.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
      expect(db.logs.filter((l: any) => l.kind === "test")).toHaveLength(1);
    } finally {
      appWrong.unmount();
    }
  });

  it("VS-07 [VR-06 正反例 · 同帧连击/混点/合法连斩/重开对照] 斩与自评同帧连击绝不误伤下一词，且不误挡合法下一词操作", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      kv: { settings: { book, newPerDay: 4, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=new");
    try {
      // 第 1 词：meaning → 详情卡 → 同帧 3 连点「斩」+ 同帧点「认识」
      await waitForStepKind("q");
      const w1 = getVq()?.word;
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("card");
      const killBtn1 = app.host.querySelector<HTMLButtonElement>("button.rate.kill")!;
      const r3Btn1 = app.host.querySelector<HTMLButtonElement>("button.rate.r3")!;
      killBtn1.click();
      killBtn1.click();
      killBtn1.click();
      r3Btn1.click();
      await nextTick();

      // 下一词应正常停在 meaning 题，且未被斩
      expect(getVq()?.kind).toBe("q");
      const w2 = getVq()?.word;
      expect(w2).not.toBe(w1);
      expect(mods.store.vs.cards[`v46-${w2}`]).toBeUndefined();

      // 合法立即作答第 2 词并进入第 2 词详情卡，立即合法点击「斩」（不得误挡！）
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("card");
      expect(getVq()?.word).toBe(w2);
      app.host.querySelector<HTMLButtonElement>("button.rate.kill")!.click();
      await nextTick();
      expect(getVq()?.kind).toBe("q");
      const w3 = getVq()?.word;
      expect(w3).not.toBe(w2);

      // 第 3 词：进入详情卡，同帧双击「认识」(selfRate)，确保不误标第 4 词为已自评
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("card");
      const r3Btn3 = app.host.querySelector<HTMLButtonElement>("button.rate.r3")!;
      r3Btn3.click();
      r3Btn3.click();
      await nextTick();
      expect(getVq()?.kind).toBe("q");
      const w4 = getVq()?.word;
      expect(w4).not.toBe(w3);

      // 在第 4 词未看详情卡时点击退出并确认保存已学部分
      app.host.querySelector<HTMLButtonElement>("button.exit-btn")!.click();
      await nextTick();
      const confirmBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "退出" && !b.classList.contains("exit-btn")
      );
      expect(confirmBtn).toBeTruthy();
      confirmBtn!.click();

      expect(await waitUntil(async () => {
        const db = await harness.call("readDesktopDb");
        return db.logs.filter((l: any) => l.kind === "kill").length === 2
          && db.logs.filter((l: any) => l.kind === "new").length === 1;
      }, 2500, 20)).toBe(true);

      const db = await harness.call("readDesktopDb");
      const killedIds = db.cards.filter((c: any) => c.card.mastered).map((c: any) => c.id).sort();
      const learnedIds = db.cards.filter((c: any) => !c.card.mastered).map((c: any) => c.id);
      expect(killedIds).toEqual([`v46-${w1}`, `v46-${w2}`].sort());
      expect(learnedIds).toEqual([`v46-${w3}`]);
      expect(db.cards.some((c: any) => c.id === `v46-${w4}`)).toBe(false);

      // 重开验证 newLeft=1（4 - 2 斩 - 1 自评 = 1，第 4 词仍在队列中）
      app.unmount();
      const mods2 = await loadFreshModules();
      await mods2.store.loadVocab(true);
      const p = mods2.store.plan();
      evidenceSummary["VS-07"] = { killedIds, learnedIds, untouchedW4: `v46-${w4}`, reopenPlan: p };
      expect(p.learned).toBe(3);
      expect(p.newLeft).toBe(1);
    } finally {
      app.unmount();
    }
  });

  it("VS-08 [VR-06 键盘路径正反例] 长按重复键不穿透下一词、聚焦看详情/斩按回车不跳卡不误斩、合法快敲与继续连点安全", async () => {
    const book = deskInfo.bookId;

    // (a) 新学：详情卡按 1（repeat=false）紧跟长按 repeat=true 不穿透下一题；紧跟合法按 1（repeat=false）正常作答；聚焦斩按回车+连击仅斩当前词
    await harness.call("seedDesktop", {
      kv: { settings: { book, newPerDay: 4, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    const modsNew = await loadFreshModules();
    const appNew = await mountVocabApp(modsNew, "/vocab/study?mode=new");
    try {
      await waitForStepKind("q");
      const w1 = getVq()?.word;
      await answerCurrentQuestion(appNew.host, true);
      await waitForStepKind("card");

      // 按 1 自评认识 + 同帧长按 repeat=true 试图穿透到第 2 词
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", repeat: false, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", repeat: true, cancelable: true }));
      await nextTick();
      expect(getVq()?.kind).toBe("q");
      const w2 = getVq()?.word;
      expect(w2).not.toBe(w1);
      expect(getVq()?.answered).toBe(false); // 长按重复键未误答第 2 词！

      // 合法按键（repeat=false）立即可答第 2 词（不误挡！）
      const okKey2 = String((getVq()?.ok ?? 0) + 1);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: okKey2, repeat: false, cancelable: true }));
      await nextTick();
      expect(getVq()?.answered).toBe(true);
      await waitForStepKind("card");
      expect(getVq()?.word).toBe(w2);

      // 聚焦「斩」按钮，模拟键盘 Enter 激活 + 同帧 repeat Enter + 紧跟重复 click
      const killBtn = appNew.host.querySelector<HTMLButtonElement>("button.rate.kill")!;
      killBtn.focus();
      const evRepeat = new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true });
      killBtn.click(); // 首次 Enter 触发原生 click
      killBtn.dispatchEvent(evRepeat);
      killBtn.click(); // 同帧第二次 click
      await nextTick();
      await modsNew.store.flush();
      expect(evRepeat.defaultPrevented).toBe(true);
      expect(getVq()?.kind).toBe("q");
      expect(getVq()?.word).not.toBe(w2);
      const dbNew = await harness.call("readDesktopDb");
      expect(dbNew.logs.filter((l: any) => l.kind === "kill")).toHaveLength(1);
      expect(dbNew.cards.filter((c: any) => c.card.mastered).map((c: any) => c.id)).toEqual([`v46-${w2}`]);
    } finally {
      appNew.unmount();
    }

    // (b) 复习：meaning 答错 → 聚焦「看详情」按 Enter（window keydown 应 preventDefault 且同帧 click 不跳过详情卡）→ 同帧双击「继续」到 finish 不白屏
    await drainPendingRequests();
    await harness.call("clearDesktopVocab");
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    const modsRev = await loadFreshModules();
    const appRev = await mountVocabApp(modsRev, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      await answerCurrentQuestion(appRev.host, false);
      const detailBtn = [...appRev.host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("看详情"))!;
      detailBtn.focus();
      const enterEv = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, repeat: false });
      detailBtn.dispatchEvent(enterEv);
      // 模拟同帧再点一次「看详情」+ 长按 Enter repeat=true
      detailBtn.click();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, cancelable: true }));
      await nextTick();
      expect(enterEv.defaultPrevented).toBe(true);
      expect(getVq()?.kind).toBe("card"); // 必须停在详情卡，不能跳过！

      // 继续 → 补考答错 → 详情卡 → 同帧双击「继续」到 finish，不得越界白屏
      const contBtn1 = [...appRev.host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("继续"))!;
      contBtn1.click();
      await waitForStepKind("q");
      await answerCurrentQuestion(appRev.host, false);
      [...appRev.host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("看详情"))!.click();
      await waitForStepKind("card");
      const contBtn2 = [...appRev.host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("继续"))!;
      contBtn2.click();
      contBtn2.click();
      await nextTick();
      expect(getVq()?.kind).toBe("finish");
      expect(appRev.host.querySelector(".end-head")?.textContent).toContain("本次学习完成");
      evidenceSummary["VS-08"] = { repeatBlocked: true, detailEnterPrevented: enterEv.defaultPrevented, finishNoBlank: true };
    } finally {
      appRev.unmount();
    }
  });
});
