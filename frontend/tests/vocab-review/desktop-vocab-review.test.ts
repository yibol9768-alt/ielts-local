// @vitest-environment jsdom
// 46-vocab-review 桌面路径跨层基线验收：
// 真实 Vue（VocabHome.vue / VocabStudy.vue / OverlayHost.vue）+ 真实 store.ts + 真实 localBackend.js + 真实 SQLite + CloudSync。
// 产品与既有测试只读；断言按真实正确性不变量编写，不删断言、不放宽期望掩盖问题。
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

// jsdom 无音频播放实现：最小化桩避免 speak() 产生未捕获异常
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
    render: () => [h(RouterView, null, { default: ({ Component, route }: any) => (Component ? h(Component, { key: route.fullPath }) : null) }), h(mods.OverlayHost)]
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
    heading: host.querySelector(".vh-today h2")?.textContent?.trim() || "",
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
  delete (window as any).__vq;
  document.body.innerHTML = "";
});

afterAll(async () => {
  writeEvidence("desktop-summary", evidenceSummary);
  await harness.close();
});

describe("46-vocab-review Desktop 跨层独立基线验收（真实 Vue + localBackend + SQLite）", () => {
  it("VR-01 [正例 · 用户可达] 正常复习完成 3 词 + 等待落盘 + 回到首页并重开，UI 与 SQLite 完全一致", async () => {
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
    const app = await mountVocabApp(mods, "/vocab");
    try {
      expect(await waitUntil(() => mods.store.vs.loaded && readHomeNums(app.host).reviewLeft === 3)).toBe(true);
      const beforeUi = readHomeNums(app.host);

      // 真实点击首页「复习 3」按钮
      const revBtn = [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("复习 3"));
      expect(revBtn).toBeTruthy();
      revBtn!.click();
      await waitForStepKind("q");

      const answeredWords: string[] = [];
      for (let i = 0; i < 3; i++) {
        const vq = await answerCurrentQuestion(app.host, true);
        answeredWords.push(String(vq.word));
        // 等待 650/750ms 自动切题到下一题或 finish
        await waitUntil(() => getVq()?.kind === "finish" || (getVq()?.kind === "q" && !getVq()?.answered && getVq()?.word !== vq.word), 2500, 20);
      }
      await waitForStepKind("finish");

      // 等待 600ms 防抖真正落库
      expect(await waitUntil(async () => {
        const db = await harness.call("readDesktopDb");
        return db.logs.filter((l: any) => l.kind === "review").length === 3;
      }, 3000, 30)).toBe(true);

      const dbAfterFinish = await harness.call("readDesktopDb");
      const now = Date.now();
      for (const id of ["v46-almond", "v46-beacon", "v46-canyon"]) {
        const row = dbAfterFinish.cards.find((c: any) => c.id === id);
        expect(row).toBeTruthy();
        expect(row.card.reps).toBe(2);
        expect(row.card.state).toBe(2);
        expect(Date.parse(row.card.due)).toBeGreaterThan(now);
      }
      expect(dbAfterFinish.logs.filter((l: any) => l.kind === "review")).toHaveLength(3);

      // 模拟完全重开应用（全新 store + 重新挂载 VocabHome）
      app.unmount();
      const mods2 = await loadFreshModules();
      const app2 = await mountVocabApp(mods2, "/vocab");
      try {
        expect(await waitUntil(() => mods2.store.vs.loaded)).toBe(true);
        const reopenUi = readHomeNums(app2.host);
        evidenceSummary["VR-01"] = {
          classification: "正例 · 用户可达",
          beforeUi,
          answeredWords,
          dbCards: dbAfterFinish.cards.map((c: any) => ({ id: c.id, reps: c.card.reps, state: c.card.state, dueInFuture: Date.parse(c.card.due) > now })),
          dbReviewLogs: dbAfterFinish.logs.filter((l: any) => l.kind === "review").length,
          reopenUi,
          reopenReviewedToday: mods2.store.reviewedToday()
        };
        expect(reopenUi.reviewLeft).toBe(0);
        expect(mods2.store.reviewedToday()).toBe(3);
      } finally {
        app2.unmount();
      }
    } finally {
      app.unmount();
    }
  });

  it("VR-02 [反例 · 用户可达] 仅剩最后 1 词复习完成全部今日任务到达 finish 页时，应触发打卡并落库 vocab:checkins", async () => {
    const book = deskInfo.bookId;
    const todayIso = new Date().toISOString();
    // 全部 6 词都已学过（今日已学完新词定额），仅 1 词到期复习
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
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("finish");
      await waitUntil(async () => (await harness.call("readDesktopDb")).logs.some((l: any) => l.kind === "review"), 2500, 30);

      const db = await harness.call("readDesktopDb");
      const todayK = mods.store.dayKey();
      const planNow = mods.store.plan();
      const finishText = app.host.querySelector(".end-head")?.textContent || "";
      evidenceSummary["VR-02"] = {
        classification: "反例 · 用户可达",
        planNow,
        todayK,
        uiCheckins: [...mods.store.vs.checkins],
        dbCheckins: db.kv.checkins,
        finishText: finishText.trim()
      };

      expect(planNow.done).toBe(true);
      // 不变量：完成当日最后一项复习任务后，应触发打卡并持久化到 vocab:checkins
      expect(mods.store.vs.checkins).toContain(todayK);
      expect(db.kv.checkins).toContain(todayK);
      expect(finishText).toContain("今日已打卡");
    } finally {
      app.unmount();
    }
  });

  it("VR-03 [正例 · 用户可达] 复习答错组内补考不重复计 reps/review，且 10 分钟后合理二次复习不误判为重复计分", async () => {
    const book = deskInfo.bookId;
    // 注：reps=3 对应 reviewType="word"（会走答错→详情卡→末尾补考路径；reps=1 的 meaning 题型在 VocabStudy.vue:135 跳过详情卡与补考）
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 3 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    // 第一轮：答错 → 详情卡 → 组末补考答对
    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      await answerCurrentQuestion(app.host, false);
      const detailBtn = [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("看详情"));
      expect(detailBtn).toBeTruthy();
      detailBtn!.click();
      await waitForStepKind("card");
      const contBtn = [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("继续"));
      contBtn!.click();
      await waitForStepKind("q");
      // 补考题（retry=true）答对
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("finish");
      await waitUntil(async () => (await harness.call("readDesktopDb")).logs.length === 2, 2500, 30);
    } finally {
      app.unmount();
    }

    const dbRound1 = await harness.call("readDesktopDb");
    const c1 = dbRound1.cards.find((c: any) => c.id === "v46-almond").card;
    expect(c1.reps).toBe(4); // 补考不应把 reps 加成 5
    expect(c1.lapses).toBe(1);
    expect(c1.state).toBe(3);
    expect(dbRound1.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
    expect(dbRound1.logs.filter((l: any) => l.kind === "test")).toHaveLength(1);

    // 模拟 10 分钟后该重学卡合理再次到期，用户再次进入复习并答对
    await harness.call("seedDesktop", {
      cards: [{ ...c1, due: new Date(Date.now() - 60_000).toISOString() }]
    });
    const mods2 = await loadFreshModules();
    const app2 = await mountVocabApp(mods2, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      await answerCurrentQuestion(app2.host, true);
      await waitForStepKind("finish");
      await waitUntil(async () => (await harness.call("readDesktopDb")).logs.filter((l: any) => l.kind === "review").length === 2, 2500, 30);

      const dbRound2 = await harness.call("readDesktopDb");
      const c2 = dbRound2.cards.find((c: any) => c.id === "v46-almond").card;
      const revLogs = dbRound2.logs.filter((l: any) => l.kind === "review");
      evidenceSummary["VR-03"] = {
        classification: "正例 · 用户可达",
        round1: { reps: c1.reps, lapses: c1.lapses, state: c1.state, reviewLogs: 1, testLogs: 1 },
        round2: {
          reps: c2.reps,
          state: c2.state,
          reviewLogs: revLogs.length,
          distinctTimestamps: new Set(revLogs.map((l: any) => l.at)).size,
          reviewedTodayDistinctWords: mods2.store.reviewedToday(),
          dueAfter: mods2.store.dueCards().length
        }
      };
      expect(c2.reps).toBe(5);
      expect(c2.state).toBe(2);
      expect(revLogs).toHaveLength(2);
      expect(new Set(revLogs.map((l: any) => l.at)).size).toBe(2); // 两次不同时刻的合理复习
      expect(mods2.store.reviewedToday()).toBe(1); // 当日去重复习词数仍为 1
      expect(mods2.store.dueCards().length).toBe(0);
    } finally {
      app2.unmount();
    }
  });

  it("VR-03b [反例 · 用户可达] 复习模式首次复习（reps=1, meaning 题型）答错点击「看详情」应展示详情卡并安排组末补考", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      expect(getVq()?.t).toBe("meaning");
      await answerCurrentQuestion(app.host, false);
      const detailBtn = [...app.host.querySelectorAll("button")].find((b) => b.textContent?.includes("看详情"));
      expect(detailBtn).toBeTruthy();
      detailBtn!.click();
      await nextTick();
      const afterClick = getVq();
      evidenceSummary["VR-03b"] = {
        classification: "反例 · 用户可达（VocabStudy.vue:135 meaning 漏判 reviewing）",
        buttonLabel: detailBtn!.textContent?.trim(),
        stepAfterClickDetail: afterClick
      };
      // 不变量：按钮明确写着「看详情」，点击后应进入详情卡（kind="card"），而不是直接跳到 finish
      expect(afterClick?.kind).toBe("card");
    } finally {
      app.unmount();
    }
  });

  it("VR-04 [正例 · 用户可达] 新学中途退出只保存已自评词，未看详情卡的词重开后继续出现", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      kv: { settings: { book, newPerDay: 4, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=new");
    try {
      await waitForStepKind("q");
      const firstQ = await answerCurrentQuestion(app.host, true);
      await waitForStepKind("card");
      // 对第 1 词自评「认识」
      const r3Btn = app.host.querySelector<HTMLButtonElement>("button.rate.r3");
      r3Btn!.click();
      await waitForStepKind("q");
      const secondWord = getVq()?.word;
      expect(secondWord).not.toBe(firstQ.word);

      // 第 2 词还没看详情卡，点击退出并确认弹窗（Modal 经 Teleport 挂到 document.body）
      app.host.querySelector<HTMLButtonElement>("button.exit-btn")!.click();
      await nextTick();
      const confirmBtn = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.trim() === "退出" && !b.classList.contains("exit-btn")
      );
      expect(confirmBtn).toBeTruthy();
      confirmBtn!.click();

      await waitUntil(async () => (await harness.call("readDesktopDb")).logs.some((l: any) => l.kind === "new"), 2500, 30);
      const db = await harness.call("readDesktopDb");
      expect(db.cards).toHaveLength(1);
      expect(db.cards[0].card.reps).toBe(1);
      expect(db.logs.filter((l: any) => l.kind === "new")).toHaveLength(1);

      // 重开核对今日新学=1，剩余新词=3
      app.unmount();
      const mods2 = await loadFreshModules();
      await mods2.store.loadVocab(true);
      const p = mods2.store.plan();
      evidenceSummary["VR-04"] = {
        classification: "正例 · 用户可达",
        firstWord: firstQ.word,
        unseenSecondWord: secondWord,
        dbCardIds: db.cards.map((c: any) => c.id),
        dbNewLogs: db.logs.filter((l: any) => l.kind === "new").length,
        reopenPlan: p
      };
      expect(p.learned).toBe(1);
      expect(p.newLeft).toBe(3);
    } finally {
      app.unmount();
    }
  });

  it("VR-05 [正例 · 用户可达] 复习选择题快速连点选项与连按数字键 1-4，仅计 1 次 reps 与 1 条 review 日志", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=review");
    try {
      await waitForStepKind("q");
      const vq = getVq()!;
      const btns = [...app.host.querySelectorAll<HTMLButtonElement>("button.opt4")];
      // 同一事件循环内快速连点 3 次 + 连续派发数字键 1-4
      btns[vq.ok!].click();
      btns[vq.ok!].click();
      btns[(vq.ok! + 1) % 4].click();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "1" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "2" }));
      await nextTick();
      await waitForStepKind("finish");
      await waitUntil(async () => (await harness.call("readDesktopDb")).logs.length >= 1, 2500, 30);
      await new Promise((r) => setTimeout(r, 700));

      const db = await harness.call("readDesktopDb");
      const card = db.cards.find((c: any) => c.id === "v46-almond").card;
      const revLogs = db.logs.filter((l: any) => l.kind === "review");
      evidenceSummary["VR-05"] = {
        classification: "正例 · 用户可达",
        reps: card.reps,
        reviewLogs: revLogs.length
      };
      expect(card.reps).toBe(2);
      expect(revLogs).toHaveLength(1);
    } finally {
      app.unmount();
    }
  });

  it("VR-06 [反例 · 用户可达/边界连点] 详情卡同帧快速连点「斩」(doKill) 不得误斩下一个词", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      kv: { settings: { book, newPerDay: 4, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    const app = await mountVocabApp(mods, "/vocab/study?mode=new");
    try {
      await waitForStepKind("q");
      await answerCurrentQuestion(app.host, true);
      await waitForStepKind("card");
      const firstCardWord = getVq()?.word;

      // 在 Vue 下一帧移除按钮前快速连点两次「斩」（模拟触屏/鼠标双击同帧触发）
      const killBtn = app.host.querySelector<HTMLButtonElement>("button.rate.kill")!;
      expect(killBtn).toBeTruthy();
      killBtn.click();
      killBtn.click();
      await nextTick();
      await mods.store.flush();

      const db = await harness.call("readDesktopDb");
      const killLogs = db.logs.filter((l: any) => l.kind === "kill");
      const killedCardIds = db.cards.filter((c: any) => c.card.mastered).map((c: any) => c.id);
      evidenceSummary["VR-06"] = {
        classification: "反例 · 用户可达（同帧快速双击）",
        firstCardWord,
        killedCardIds,
        killLogCount: killLogs.length,
        killLogIds: killLogs.map((l: any) => l.id)
      };

      // 不变量：用户只对第 1 个词点了「斩」，绝不能把第 2 个还没看过的词一起斩掉
      expect(killedCardIds).toHaveLength(1);
      expect(killLogs).toHaveLength(1);
    } finally {
      app.unmount();
    }
  });

  it("VR-07 [反例 · 用户可达] 600ms 防抖未到点「退出」回 VocabHome：首页 loadVocab(true) 与未等待的 flush() 竞态导致 UI 显示旧计数", async () => {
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
      await waitForStepKind("q");
      const putGate = deferred<void>();
      let putEntered = false;
      let getCountAfterPut = 0;

      // 模拟真实轻量延迟：PUT /local/vocab/cards 正在落盘（仅 1 次可控门控）时，VocabHome 卸载挂载并发起 GET
      activeInterceptor = async (url, init, forward) => {
        const u = new URL(url);
        const method = (init?.method || "GET").toUpperCase();
        if (method === "PUT" && u.pathname.endsWith("/local/vocab/cards")) {
          putEntered = true;
          await putGate.promise;
          return forward();
        }
        if (putEntered && method === "GET" && (u.pathname.endsWith("/local/vocab/cards") || u.pathname.endsWith("/local/vocab/log"))) {
          getCountAfterPut++;
          return forward();
        }
        return forward();
      };

      const answered = await answerCurrentQuestion(app.host, true);
      // 不等 600ms 防抖，立即点击「退出」回到 VocabHome
      app.host.querySelector<HTMLButtonElement>("button.exit-btn")!.click();

      // 等待 VocabStudy 触发 PUT，且 VocabHome 的 GET 已经发出并先返回
      expect(await waitUntil(() => putEntered && getCountAfterPut >= 2, 3000, 15)).toBe(true);
      await waitUntil(() => mods.store.vs.loaded && !mods.store.vs.loading, 3000, 15);
      // 放行 PUT 及其后的 POST，让 SQLite 最终落库
      putGate.resolve();
      await waitUntil(async () => (await harness.call("readDesktopDb")).logs.some((l: any) => l.kind === "review"), 3000, 20);
      await nextTick();

      const homeUi = readHomeNums(app.host);
      const db = await harness.call("readDesktopDb");
      const answeredCard = db.cards.find((c: any) => c.card.id === Object.values(mods.store.vs.byId).find((e) => e.headword === answered.word)?.id);

      evidenceSummary["VR-07"] = {
        classification: "反例 · 用户可达",
        answeredWord: answered.word,
        homeUiAfterExit: homeUi,
        uiReviewedToday: mods.store.reviewedToday(),
        uiDueCount: mods.store.dueCards().length,
        sqliteCardReps: answeredCard?.card?.reps,
        sqliteReviewLogs: db.logs.filter((l: any) => l.kind === "review").length
      };

      // SQLite 已成功落库
      expect(answeredCard?.card?.reps).toBe(2);
      expect(db.logs.filter((l: any) => l.kind === "review")).toHaveLength(1);
      // 不变量：回到 VocabHome 后，UI 必须与 SQLite 一致（待复习=2，今日已复习=1），不能被早到的旧 GET 覆盖成 3 和 0
      expect(homeUi.reviewLeft).toBe(2);
      expect(mods.store.reviewedToday()).toBe(1);
    } finally {
      app.unmount();
    }
  });

  it("VR-08a [正例 · 用户可达] Desktop 路径 600ms 防抖未到触发 beforeunload，keepalive 同步发往本地后端并落库 SQLite", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 420 });

    // 防抖 600ms 未到，立即派发 beforeunload
    recordedRequests.length = 0;
    window.dispatchEvent(new Event("beforeunload"));

    expect(await waitUntil(async () => {
      const db = await harness.call("readDesktopDb");
      return db.cards.some((c: any) => c.id === "v46-almond" && c.card.reps === 2) && db.logs.length === 1;
    }, 2500, 20)).toBe(true);

    const db = await harness.call("readDesktopDb");
    const keepaliveWrites = recordedRequests.filter((r) => r.method !== "GET");
    evidenceSummary["VR-08a"] = {
      classification: "正例 · 用户可达（Desktop keepalive）",
      keepaliveWrites: keepaliveWrites.map((r) => ({ method: r.method, path: r.path, keepalive: r.keepalive })),
      dbReps: db.cards[0]?.card?.reps,
      dbLogs: db.logs.length
    };
    expect(keepaliveWrites.some((r) => r.method === "PUT" && r.path.endsWith("/local/vocab/cards") && r.keepalive === true)).toBe(true);
    expect(keepaliveWrites.some((r) => r.method === "POST" && r.path.endsWith("/local/vocab/log") && r.keepalive === true)).toBe(true);
    expect(db.cards[0].card.reps).toBe(2);
    expect(db.logs).toHaveLength(1);
  });

  it("VR-09 [正例 + 反例 · 用户可达] 断网作答页内恢复可补写，但离线重开（刷新）因无本地持久化导致进度全丢", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-beacon", book, { reps: 1 })
      ],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    // Part A（正例）：页内不关闭，断网作答 → 失败 → 恢复连接后 600ms 重试成功
    const modsA = await loadFreshModules();
    await modsA.store.loadVocab(true);
    let offline = true;
    let failedAttempts = 0;
    activeInterceptor = async (url, init, forward) => {
      if (offline && (init?.method || "GET").toUpperCase() !== "GET") {
        failedAttempts++;
        throw new TypeError("Failed to fetch (simulated offline)");
      }
      return forward();
    };
    modsA.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 500 });
    expect(await waitUntil(() => failedAttempts >= 1, 2000, 20)).toBe(true);
    const dbWhileOffline = await harness.call("readDesktopDb");
    expect(dbWhileOffline.cards.find((c: any) => c.id === "v46-almond").card.reps).toBe(1);

    // 恢复网络，等待 600ms 调度自动补写
    offline = false;
    expect(await waitUntil(async () => {
      const db = await harness.call("readDesktopDb");
      return db.cards.find((c: any) => c.id === "v46-almond").card.reps === 2 && db.logs.length === 1;
    }, 2500, 30)).toBe(true);

    // Part B（反例）：断网作答第 2 词后离线刷新/重开，检验离线未落盘进度是否保留
    offline = true;
    failedAttempts = 0;
    modsA.store.rate("v46-beacon", 3, { kind: "review", mode: "meaning", correct: true, ms: 500 });
    expect(await waitUntil(() => failedAttempts >= 1, 2000, 20)).toBe(true);

    // 模拟真实页面关闭/刷新重开：销毁旧页面所有定时器与监听器，保留 localStorage，新建 JS 模块上下文
    clearTrackedPageState();
    offline = false;
    const modsB = await loadFreshModules();
    await modsB.store.loadVocab(true);
    await new Promise((r) => setTimeout(r, 800));
    const dbAfterReopen = await harness.call("readDesktopDb");
    const beaconRow = dbAfterReopen.cards.find((c: any) => c.id === "v46-beacon");

    evidenceSummary["VR-09"] = {
      classification: "Part A 正例 / Part B 反例 · 用户可达",
      partA_recoveredInPage: { almondReps: dbAfterReopen.cards.find((c: any) => c.id === "v46-almond")?.card?.reps },
      partB_afterOfflineReopen: {
        beaconReps: beaconRow?.card?.reps,
        beaconLogs: dbAfterReopen.logs.filter((l: any) => l.id === "v46-beacon").length,
        stillDueAfterReopen: modsB.store.dueCards().map((c) => c.id)
      }
    };

    // 不变量：断网作答后重开应能从本地持久队列恢复补传（或至少保留状态），不应静默丢失
    expect(beaconRow?.card?.reps).toBe(2);
    expect(dbAfterReopen.logs.filter((l: any) => l.id === "v46-beacon")).toHaveLength(1);
  });

  it("VR-10 [反例 · 用户可达] 卡片 PUT 成功落库但日志 POST 返回 500 失败 → SQLite 卡片与日志割裂，重开后待复习归零但今日复习为 0", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);

    let cardPutCount = 0;
    let logPostFailCount = 0;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      const method = (init?.method || "GET").toUpperCase();
      if (method === "PUT" && u.pathname.endsWith("/local/vocab/cards")) {
        cardPutCount++;
        return forward();
      }
      if (method === "POST" && u.pathname.endsWith("/local/vocab/log")) {
        logPostFailCount++;
        return new Response(JSON.stringify({ code: "500", msg: "simulated log write error" }), {
          status: 500,
          headers: { "Content-Type": "application/json" }
        });
      }
      return forward();
    };

    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 600 });
    await mods.store.flush();

    // 紧接着立即检查 SQLite 与重开视角（如用户此时关页/重开）
    const dbAfterPartialFail = await harness.call("readDesktopDb");
    const almondAfterFail = dbAfterPartialFail.cards.find((c: any) => c.id === "v46-almond").card;

    // 再等一次 600ms 重试，观察是否把已经成功的卡片重复 PUT
    expect(await waitUntil(() => logPostFailCount >= 2, 2000, 20)).toBe(true);

    // 模拟重开
    activeInterceptor = null;
    const mods2 = await loadFreshModules();
    await mods2.store.loadVocab(true);

    evidenceSummary["VR-10"] = {
      classification: "反例 · 用户可达",
      cardPutCountOnRetry: cardPutCount,
      logPostFailCount,
      sqliteCardReps: almondAfterFail.reps,
      sqliteCardDueInFuture: Date.parse(almondAfterFail.due) > Date.now(),
      sqliteReviewLogs: dbAfterPartialFail.logs.length,
      reopenDueCount: mods2.store.dueCards().length,
      reopenReviewedToday: mods2.store.reviewedToday()
    };

    // 不变量：卡片状态推进与复习日志应保持原子一致（要么都落盘，要么都未推进），且已成功的卡片不应在日志重试时被盲目重复 PUT
    expect(cardPutCount).toBe(1);
    expect(dbAfterPartialFail.logs.length).toBe(1);
    expect(mods2.store.reviewedToday()).toBe(1);
  });

  it("VR-11 [反例 · 用户可达] Desktop 路径：POST /local/vocab/log 已被 SQLite 接收提交但响应丢失，600ms 重试造成重复日志行", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);

    let logPostAttempts = 0;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/log")) {
        logPostAttempts++;
        const realRes = await forward(); // 真实落库 SQLite！
        if (logPostAttempts === 1) {
          // 模拟服务端已提交但响应丢失/连接断开
          throw new TypeError("Network connection lost after server commit");
        }
        return realRes;
      }
      return forward();
    };

    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 550 });
    await mods.store.flush();
    // 等待 600ms 重试完成
    expect(await waitUntil(() => logPostAttempts >= 2, 2500, 20)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));

    const db = await harness.call("readDesktopDb");
    const revLogs = db.logs.filter((l: any) => l.kind === "review");
    // 同步重新加载 VocabHome，查看热力图/作答数与去重复习数差异
    const mods2 = await loadFreshModules();
    await mods2.store.loadVocab(true);
    const todayRawCount = mods2.store.todayEvents().length;

    evidenceSummary["VR-11"] = {
      classification: "反例 · 用户可达（Desktop 响应丢失重试）",
      logPostAttempts,
      sqliteReviewLogCount: revLogs.length,
      sqliteLogTimestamps: revLogs.map((l: any) => l.at),
      reopenReviewedTodayDistinct: mods2.store.reviewedToday(),
      reopenTodayRawEventCount: todayRawCount
    };

    // 不变量：同一条用户作答事件重试后 SQLite 只能有 1 条记录，不能产生两条同时间戳重复日志
    expect(revLogs).toHaveLength(1);
    expect(todayRawCount).toBe(1);
  });

  it("VR-13 [反例 · 边界可达/合成时序] 第一次慢保存期间同一张卡再次更新且第二次先成功，旧请求随后失败重试将 SQLite 回退为旧状态", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);

    const firstPutHold = deferred<void>();
    let putCallNo = 0;
    const putSnapshots: Array<{ callNo: number; reps: number; mastered: boolean; state: number }> = [];

    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "PUT" && u.pathname.endsWith("/local/vocab/cards")) {
        const myNo = ++putCallNo;
        const body = JSON.parse(String(init?.body || "{}"));
        const c = body.cards?.[0];
        if (c) putSnapshots.push({ callNo: myNo, reps: c.reps, mastered: !!c.mastered, state: c.state });
        if (myNo === 1) {
          // 第 1 次慢保存挂起，稍后失败
          await firstPutHold.promise;
          throw new TypeError("Simulated slow 1st PUT failure");
        }
        return forward();
      }
      return forward();
    };

    // 第 1 次作答：答错（reps=2, state=3, mastered=false），触发慢保存 #1
    mods.store.rate("v46-almond", 1, { kind: "review", mode: "meaning", correct: false, ms: 900, wrong: 1 });
    const flush1 = mods.store.flush();
    expect(await waitUntil(() => putCallNo === 1, 1500, 15)).toBe(true);

    // 慢保存 #1 仍在途，用户继续对该词操作（例如斩词 mastered=true, state=2 或再次评分 reps=3）并触发保存 #2
    mods.store.kill("v46-almond");
    await mods.store.flush();

    // 验证 #2 已经把更新后的状态写入 SQLite
    const dbAfterFlush2 = await harness.call("readDesktopDb");
    const cardAfterFlush2 = dbAfterFlush2.cards.find((c: any) => c.id === "v46-almond").card;
    expect(cardAfterFlush2.mastered).toBe(true);

    // 现在让慢保存 #1 失败，并等待其 catch 调度的 600ms 重试 #3 完成
    firstPutHold.resolve();
    await flush1;
    expect(await waitUntil(() => putCallNo >= 3, 2500, 20)).toBe(true);
    await new Promise((r) => setTimeout(r, 150));

    const dbFinal = await harness.call("readDesktopDb");
    const cardFinal = dbFinal.cards.find((c: any) => c.id === "v46-almond").card;

    evidenceSummary["VR-13"] = {
      classification: "反例 · 边界可达/合成时序",
      putSnapshots,
      cardAfterFlush2: { reps: cardAfterFlush2.reps, state: cardAfterFlush2.state, mastered: !!cardAfterFlush2.mastered },
      cardFinalInSqlite: { reps: cardFinal.reps, state: cardFinal.state, mastered: !!cardFinal.mastered },
      uiMemoryCard: { reps: mods.store.vs.cards["v46-almond"].reps, mastered: !!mods.store.vs.cards["v46-almond"].mastered }
    };

    // 不变量：第 1 次失败的旧请求重试绝不能把 SQLite 中已成功的第 2 次更新（mastered=true）回退成旧快照（mastered=false）
    expect(cardFinal.mastered).toBe(true);
    expect(cardFinal.state).toBe(2);
  });

  it("VR-14 [正例 + 反例 · 用户可达] 第一次慢保存期间作答另一词（双词均应落库），且局部 PUT 成功/POST 失败期间若旧词被二次修改不得被 catch 旧值覆盖", async () => {
    const book = deskInfo.bookId;
    await harness.call("seedDesktop", {
      cards: [
        makeDueCard("v46-almond", book, { reps: 1 }),
        makeDueCard("v46-beacon", book, { reps: 1 })
      ],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });

    // Part A（正例）：词 A 慢保存失败，期间词 B 保存成功，重试后 A 与 B 均落库
    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);
    const slowAGate = deferred<void>();
    let aPutSeen = 0;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "PUT" && u.pathname.endsWith("/local/vocab/cards")) {
        const body = JSON.parse(String(init?.body || "{}"));
        if (body.cards?.some((c: any) => c.id === "v46-almond") && aPutSeen === 0) {
          aPutSeen++;
          await slowAGate.promise;
          throw new TypeError("slow A PUT failed");
        }
      }
      return forward();
    };
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 400 });
    const f1 = mods.store.flush();
    expect(await waitUntil(() => aPutSeen === 1, 1500, 15)).toBe(true);

    mods.store.rate("v46-beacon", 3, { kind: "review", mode: "meaning", correct: true, ms: 400 });
    await mods.store.flush(); // B 成功落库
    slowAGate.resolve();
    await f1; // A 失败并安排重试
    expect(await waitUntil(async () => {
      const db = await harness.call("readDesktopDb");
      return db.cards.find((c: any) => c.id === "v46-almond")?.card?.reps === 2 &&
        db.cards.find((c: any) => c.id === "v46-beacon")?.card?.reps === 2 &&
        db.logs.filter((l: any) => l.kind === "review").length === 2;
    }, 2500, 30)).toBe(true);

    // Part B（反例）：词 A 的 PUT 成功但 POST 挂起期间，词 A 在本地被再次更新进入 dirty（未发），随后 POST 失败触发 catch -> dirty.set(c.id, oldC) 覆盖新 dirty！
    activeInterceptor = null;
    const postHold = deferred<void>();
    let postFailOnce = false;
    activeInterceptor = async (url, init, forward) => {
      const u = new URL(url);
      if ((init?.method || "GET").toUpperCase() === "POST" && u.pathname.endsWith("/local/vocab/log") && !postFailOnce) {
        postFailOnce = true;
        await postHold.promise;
        return new Response(JSON.stringify({ code: "500", msg: "log failed" }), { status: 500, headers: { "Content-Type": "application/json" } });
      }
      return forward();
    };
    mods.store.rate("v46-almond", 1, { kind: "review", mode: "word", correct: false, ms: 500, wrong: 1 }); // reps=3, mastered=false
    const fPostSlow = mods.store.flush();
    expect(await waitUntil(() => postFailOnce, 1500, 15)).toBe(true);
    // 在 POST 挂起期间用户斩词（写入 dirty：mastered=true）
    mods.store.kill("v46-almond");
    // 放行 POST 失败 -> catch 执行 dirty.set("v46-almond", oldCard) 覆盖了 dirty 中刚写入的 mastered=true！
    postHold.resolve();
    await fPostSlow;
    // 下一次 flush 成功后检查 SQLite
    activeInterceptor = null;
    await mods.store.flush();

    const dbFinal = await harness.call("readDesktopDb");
    const almondFinal = dbFinal.cards.find((c: any) => c.id === "v46-almond").card;
    evidenceSummary["VR-14"] = {
      classification: "Part A 正例 / Part B 反例 · 用户可达",
      partA_bothSaved: true,
      partB_almondFinalInSqlite: { reps: almondFinal.reps, mastered: !!almondFinal.mastered, state: almondFinal.state },
      partB_almondInMemory: { reps: mods.store.vs.cards["v46-almond"].reps, mastered: !!mods.store.vs.cards["v46-almond"].mastered }
    };
    expect(almondFinal.mastered).toBe(true);
  });

  it("VR-15 [反例 · 用户可达 · P0] Desktop 正常退出换号（合成账号 A → B）：A 的挂起防抖词卡与日志被写入 B 的 SQLite 并同步到 B 云端，且内存缓存串号", async () => {
    const book = deskInfo.bookId;
    // 账号 A 登录并同步
    await harness.call("deskLogin", { who: "A" });
    await harness.call("seedDesktop", {
      cards: [makeDueCard("v46-almond", book, { reps: 1 })],
      kv: { settings: { book, newPerDay: 6, reviewCap: 200, accent: "en-GB", autoPlay: false } }
    });
    await harness.call("deskSyncNow");

    const mods = await loadFreshModules();
    await mods.store.loadVocab(true);
    expect(mods.store.vs.cards["v46-almond"]?.reps).toBe(1);

    // 账号 A 复习一词，600ms 防抖挂起中（尚未 flush）
    mods.store.rate("v46-almond", 3, { kind: "review", mode: "meaning", correct: true, ms: 480 });

    // 正常退出 A 并登录 B（桌面 CloudSync 会暂存 A、清空本地库并绑定 B）
    await harness.call("deskLogout");
    await harness.call("deskLogin", { who: "B" });
    const metaB = await harness.call("readDesktopSyncMeta");
    expect(metaB.boundAccountId).toBe(String(deskInfo.users.B.id));

    // 等待 A 留下的 600ms 定时器自然触发并落地
    await new Promise((r) => setTimeout(r, 850));
    await harness.call("deskSyncNow");

    const localDbUnderB = await harness.call("readDesktopDb");
    const remoteDbB = await harness.call("readRemoteDb", { accountId: String(deskInfo.users.B.id) });

    // 同时检验 B 直接打开 VocabStudy（其 onMounted 调 loadVocab() 不传 force）是否仍看到 A 的内存卡片
    const appB = await mountVocabApp(mods, "/vocab/study?mode=review");
    let studySawStaleA = false;
    try {
      await waitUntil(() => !mods.store.vs.loading, 1500, 15);
      studySawStaleA = Object.keys(mods.store.vs.cards).includes("v46-almond") && mods.store.vs.loaded;
    } finally {
      appB.unmount();
    }

    evidenceSummary["VR-15"] = {
      classification: "反例 · 用户可达（P0 跨账号串写）",
      boundAccountIdAfterSwitch: metaB.boundAccountId,
      localDbUnderB_cardIds: localDbUnderB.cards.map((c: any) => ({ id: c.id, reps: c.card.reps })),
      localDbUnderB_logCount: localDbUnderB.logs.length,
      remoteDbB_cardIds: remoteDbB.cards.map((c: any) => ({ id: c.id, reps: c.card.reps })),
      remoteDbB_logCount: remoteDbB.logs.length,
      vsMemoryStillHeldA: studySawStaleA
    };

    // 不变量：A 退出并换号 B 后，B 的本地库、B 的云端库均不得出现 A 的挂起词卡或日志
    expect(localDbUnderB.cards).toHaveLength(0);
    expect(localDbUnderB.logs).toHaveLength(0);
    expect(remoteDbB.cards).toHaveLength(0);
    expect(remoteDbB.logs).toHaveLength(0);
  });
});
