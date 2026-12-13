// @vitest-environment jsdom
/**
 * 43-plan-rollover：真实 Vue 计划页（CoachPlan.vue + TaskRow.vue + ScoreTrend.vue + lib/coach/index.ts）
 * + 真实 CoachService 后端 + 38 合成多日口语题库 + 可控时钟。
 *
 * 覆盖：
 * - P1 停留在 /plan 跨午夜（前台自然跨日、默认跟随今天、与 /today 及点击去向一致）
 * - P2 手机后台跨午夜（仅 visibilitychange/pageshow）；查看历史/未来日期时不抢回今天；「回到今天」与未来日期跨日变今天
 * - P3 窄屏周模式跨周、跨阶段、跨月跨年（2026-12-31 -> 2027-01-01）
 * - P4 离线跨日不把昨天完成题/昨天草稿误配给今天 + 历史复盘/未来只读可用 + 联网自动恢复
 * - P5 慢旧响应晚到不覆写新日状态
 * - P6 反复并发唤醒去重 + 路由切换卸载后无残留计时器/监听
 * - P7 与真实 CoachToday.vue 跨日字段/任务/点击去向一致性核对
 * - P8 合成服务端与浏览器不同时区、日期刚好不同的只读对照观测（写证据文件，不改时区协议）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp, defineComponent, h, nextTick, reactive, type Component } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initLearningDb, LearningCore } from "../../../localapp/app/dist-electron/main/learningCore.js";
import { PackStore } from "../../../localapp/app/dist-electron/main/pack/store.js";
import {
  appendSpeakingFeedback,
  initSpeakingDb,
  speakingState
} from "../../../localapp/app/dist-electron/main/speakingStore.js";
import { initVocabDb } from "../../../localapp/app/dist-electron/main/vocabStore.js";
import { CoachService } from "../../../localapp/app/dist-electron/main/coach/service.js";
import { buildSyntheticSpeakingPacks } from "../speaking-pack/generate-synthetic-packs.mjs";

const harness = vi.hoisted(() => {
  let narrowMatches = false;
  const mqListeners = new Set<() => void>();
  if (typeof window !== "undefined") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        get matches() { return query.includes("1180") ? narrowMatches : false; },
        media: query,
        addEventListener: (_: string, fn: () => void) => { mqListeners.add(fn); },
        removeEventListener: (_: string, fn: () => void) => { mqListeners.delete(fn); },
        addListener: (fn: () => void) => { mqListeners.add(fn); },
        removeListener: (fn: () => void) => { mqListeners.delete(fn); },
        dispatchEvent: () => false
      })
    });
  }

  let impl: any = null;
  let visibility: DocumentVisibilityState = "visible";
  let onlineFlag = true;
  let routeName = "plan";

  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility
  });
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => onlineFlag
  });

  const routerPush = vi.fn(async () => {});
  const routerReplace = vi.fn(async () => {});
  const toast = vi.fn();

  const bridge = {
    getProfile: async () => impl.getProfile(),
    saveProfile: async (p: any) => impl.saveProfile(p),
    generatePlan: async (o: any) => impl.generatePlan(o),
    onPlanProgress: () => () => {},
    getPlan: async () => impl.getPlan(),
    today: async () => impl.today(),
    dailyMessage: async (o: any) => impl.dailyMessage(o),
    adjustPlan: async (o: any) => impl.adjustPlan(o),
    refillMaterials: async () => impl.refillMaterials(),
    setTaskStatus: async (o: any) => impl.setTaskStatus(o),
    profileAnalysis: async () => impl.profileAnalysis(),
    scoreHistory: async () => ({ weeks: [], count: { listening: 0, reading: 0, writing: 0, speaking: 0, total: 0 }, totalChange: null }),
    chat: {
      history: async () => [],
      send: async () => ({ text: "" }),
      clear: async () => []
    }
  };

  (window as any).trainer = {
    web: true,
    coach: bridge
  };

  return {
    routerPush,
    routerReplace,
    toast,
    setImpl: (next: any) => { impl = next; },
    setVisibility: (v: DocumentVisibilityState) => { visibility = v; },
    setOnline: (v: boolean) => { onlineFlag = v; },
    setRouteName: (n: string) => { routeName = n; },
    getRouteName: () => routeName,
    setNarrow: (v: boolean) => {
      narrowMatches = v;
      for (const fn of [...mqListeners]) fn();
    },
    getSpeakingRecords: () => (impl?.getSpeakingRecords ? impl.getSpeakingRecords() : { history: [], practiced: {} })
  };
});

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {}, name: harness.getRouteName() }),
  useRouter: () => ({
    push: harness.routerPush,
    replace: harness.routerReplace,
    back: vi.fn(),
    forward: vi.fn()
  }),
  RouterLink: defineComponent({
    props: { to: { type: [String, Object], required: true } },
    setup(props, { slots, attrs }) {
      const href = typeof props.to === "string" ? `#${props.to}` : "#/";
      return () => h("a", { ...attrs, href }, slots.default?.());
    }
  })
}));

vi.mock("@/lib/overlay", () => ({
  toast: harness.toast,
  confirmDialog: vi.fn(async () => true)
}));

vi.mock("@/lib/ai", () => ({
  aiState: reactive({ checked: true, configured: false, status: "ready" }),
  needsLogin: () => false,
  openAccessCode: vi.fn(),
  plainAi: (s: string) => s,
  refreshAi: vi.fn(async () => {})
}));

vi.mock("@/lib/coach/drawer", () => ({ openCoach: vi.fn() }));
vi.mock("@/lib/library", async (orig) => {
  const actual = await orig<typeof import("@/lib/library")>();
  return {
    ...actual,
    loadLibrary: vi.fn(async () => {}),
    loadPacks: vi.fn(async () => [])
  };
});
vi.mock("@/lib/speaking", async (orig) => {
  const actual = await orig<typeof import("@/lib/speaking")>();
  return {
    ...actual,
    loadSpeaking: vi.fn(async () => {})
  };
});
vi.mock("@/lib/speakingRecords", () => ({
  loadSpeakingRecords: vi.fn(async () => harness.getSpeakingRecords())
}));
vi.mock("@/lib/speakpack", async (orig) => {
  const actual = await orig<typeof import("@/lib/speakpack")>();
  return {
    ...actual,
    copyPack: vi.fn(async () => true)
  };
});
vi.mock("@/lib/writing", () => ({
  history: vi.fn(async () => []),
  albums: vi.fn(async () => [])
}));
vi.mock("@/lib/kv", () => ({
  kvGet: vi.fn(async (_k: string, d: any) => d),
  kvSet: vi.fn(async () => {})
}));

import { cs, loadCoach, usingMock } from "@/lib/coach";
import { lib } from "@/lib/library";
import { spk } from "@/lib/speaking";
import CoachPlan from "@/views/CoachPlan.vue";
import CoachToday from "@/views/CoachToday.vue";

const at = (day: string, hour = "10", min = "00", sec = "00") => new Date(`${day}T${hour}:${min}:${sec}`).toISOString();

function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function makeStarterPack(packsDir: string) {
  const dir = path.join(packsDir, "starter-mock-1");
  writeJson(path.join(dir, "manifest.json"), { packId: "starter-mock-1", name: "合成入门模考 · 第 1 套", version: "1" });
  writeJson(path.join(dir, "content/speaking/set-1.json"), {
    part1: [
      { topic: "Daily commute", topicZh: "日常通勤", questions: ["How do you usually commute?", "Do you enjoy your daily journey?"] }
    ],
    part2: {
      topic: "Describe a small park near your home",
      topicZh: "描述你家附近的小公园",
      bullets: ["You should say:", "where it is", "how often you go there"],
      followUp: "Do you prefer visiting parks in the morning or evening?"
    },
    part3: [
      { theme: "Green spaces", themeZh: "城市绿地", questions: ["Why are neighbourhood parks valuable?"] }
    ]
  });
}

function createPlanFixture(opts: {
  initialDay: string;
  initialHour?: string;
  initialMin?: string;
  initialSec?: string;
  prepWeeks?: number;
  serverClockOffsetMs?: number;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jfxz-43-vue-"));
  const packsDir = path.join(tmpDir, "packs");
  makeStarterPack(packsDir);
  const syn = buildSyntheticSpeakingPacks();

  const p1Dir = path.join(packsDir, "speaking-part1");
  writeJson(path.join(p1Dir, "manifest.json"), { packId: "speaking-part1", name: "合成口语 · Part 1", version: "1" });
  writeJson(path.join(p1Dir, "content/speaking/topics.json"), { topics: syn.part1Topics });

  const p2Dir = path.join(packsDir, "speaking-part2-3");
  writeJson(path.join(p2Dir, "manifest.json"), { packId: "speaking-part2-3", name: "合成口语 · Part 2-3", version: "1" });
  writeJson(path.join(p2Dir, "content/speaking/topics.json"), { topics: syn.part23Topics });

  writeJson(path.join(packsDir, "registry.json"), {
    version: 1,
    packs: [
      { packId: "starter-mock-1", name: "合成入门模考 · 第 1 套", version: "1", enabled: true },
      { packId: "speaking-part1", name: "合成口语 · Part 1", version: "1", enabled: true },
      { packId: "speaking-part2-3", name: "合成口语 · Part 2-3", version: "1", enabled: true }
    ]
  });

  const backend: any = new LearningCore("test-43-vue");
  const db: any = new DatabaseSync(":memory:");
  db.transaction = (fn: () => any) => () => {
    db.exec("BEGIN");
    try { const r = fn(); db.exec("COMMIT"); return r; }
    catch (e) { db.exec("ROLLBACK"); throw e; }
  };
  backend.db = db;
  initLearningDb(db);
  initSpeakingDb(db);
  initVocabDb(db);
  backend.packs = new PackStore(packsDir, { mediaPrefix: "media:" });
  backend.content = backend.packs;
  backend.contentSource = () => ({ kind: "packs", packs: backend.packs.enabled.map((p: any) => p.packId) });
  backend.contentEnvelope = (m: string, p: string, q: any) => {
    const d = backend.packs.lookup(m, p, q);
    return d === undefined ? null : { code: "200", data: d, msg: "OK" };
  };
  backend.ai = { store: { hasConfigs: () => false }, getReview: () => null };

  let serverSkewMs = opts.serverClockOffsetMs ?? 0;
  const setNow = (day: string, hour = "09", min = "00", sec = "00") => {
    vi.setSystemTime(new Date(`${day}T${hour}:${min}:${sec}`));
  };
  const setServerSkewMs = (ms: number) => { serverSkewMs = ms; };
  setNow(opts.initialDay, opts.initialHour ?? "09", opts.initialMin ?? "00", opts.initialSec ?? "00");

  const service = new CoachService(backend, {
    clock: () => new Date(Date.now() + serverSkewMs)
  });

  service.saveProfile({
    targetBand: { overall: 7 },
    currentBand: { overall: 6 },
    prepWeeks: opts.prepWeeks ?? 2,
    dailyMinutes: 18,
    studyDays: [0, 1, 2, 3, 4, 5, 6]
  });
  service.generatePlan({ useAi: false });

  lib.loaded = true;
  lib.error = "";
  lib.packs = [{ id: "starter-mock-1", name: "合成入门模考 · 第 1 套", enabled: true } as any];
  lib.albums = [];
  spk.loaded = true;
  spk.topics = [...syn.part1Topics, ...syn.part23Topics] as any;
  spk.sets = [{
    setId: "starter-mock-1:set-1",
    title: "合成入门模考 · 第 1 套",
    part1: [{ topic: "Daily commute", topicZh: "日常通勤", questions: ["How do you usually commute?", "Do you enjoy your daily journey?"] }],
    part2: { topic: "Describe a small park near your home", topicZh: "描述你家附近的小公园", bullets: ["You should say:", "where it is", "how often you go there"], followUp: "Do you prefer visiting parks in the morning or evening?" },
    part3: [{ theme: "Green spaces", themeZh: "城市绿地", questions: ["Why are neighbourhood parks valuable?"] }]
  } as any];

  let offline = false;
  let todayHook: ((orig: () => Promise<any>) => Promise<any>) | null = null;
  let planHook: ((orig: () => Promise<any>) => Promise<any>) | null = null;
  const counts = { today: 0, plan: 0, profile: 0 };

  const impl = {
    getProfile: async () => {
      counts.profile++;
      if (offline) throw new Error("连不上服务器");
      return service.getProfile();
    },
    saveProfile: async (p: any) => service.saveProfile(p),
    generatePlan: async (o: any) => service.generatePlan(o),
    getPlan: async () => {
      counts.plan++;
      const run = async () => {
        if (offline) throw new Error("连不上服务器");
        return JSON.parse(JSON.stringify(service.getPlan()));
      };
      return planHook ? planHook(run) : run();
    },
    today: async () => {
      counts.today++;
      const run = async () => {
        if (offline) throw new Error("连不上服务器");
        return JSON.parse(JSON.stringify(await service.refreshToday()));
      };
      return todayHook ? todayHook(run) : run();
    },
    dailyMessage: async (o: any) => {
      if (offline) throw new Error("连不上服务器");
      return service.dailyMessage(o);
    },
    adjustPlan: async (o: any) => service.adjustPlan(o),
    refillMaterials: async () => service.refillMaterials(),
    setTaskStatus: async (o: any) => service.setTaskStatus(o),
    profileAnalysis: async () => ({ weaknesses: [], strengths: [], questions: 0, update: { due: false, setsSince: 0 } }),
    getSpeakingRecords: () => speakingState(backend)
  };
  harness.setImpl(impl);

  const completeSpeakingViaFeedback = (day: string, task: any, hour = "15", min = "00") => {
    const keys = (task.target.speakingQuestions || []).map((q: any) => q.key);
    const saved = appendSpeakingFeedback(backend, {
      at: at(day, hour, min, "00"),
      part: 0,
      question: task.titleZh,
      transcript: "",
      band: 6.5,
      source: "chatgpt",
      feedback: "SCORES: FC 6.5 | LR 6.5 | GRA 6.5 | P 6.5 | Overall 6.5",
      scope: {
        taskId: task.id,
        topicId: task.target.speakingSetId ? undefined : task.target.speakingTopicId,
        keys
      }
    }, { practicedKeys: keys });
    expect(saved?.saved).toBe(true);
  };

  return {
    tmpDir,
    db,
    service,
    counts,
    setNow,
    setServerSkewMs,
    setOffline: (v: boolean) => { offline = v; harness.setOnline(!v); },
    setTodayHook: (fn: typeof todayHook) => { todayHook = fn; },
    setPlanHook: (fn: typeof planHook) => { planHook = fn; },
    completeSpeakingViaFeedback,
    cleanup: () => {
      try { db.close(); } catch {}
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

function resetCoachStore() {
  cs.loaded = false;
  cs.loading = false;
  cs.error = "";
  cs.profile = null;
  cs.plan = null;
  cs.today = null;
  cs.stamp = 0;
}

async function flush(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

function mountView(comp: Component) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const app = createApp(comp);
  app.component("RouterLink", defineComponent({
    props: { to: { type: [String, Object], required: true } },
    setup(props, { slots, attrs }) {
      const href = typeof props.to === "string" ? `#${props.to}` : "#/";
      return () => h("a", { ...attrs, href }, slots.default?.());
    }
  }));
  app.mount(host);
  return {
    host,
    unmount: () => {
      app.unmount();
      host.remove();
    }
  };
}

function readPlanDom(host: HTMLElement) {
  const daysLeftText = host.querySelector(".pl-tiles .pl-tile .num")?.textContent?.trim() || "";
  const calLabel = host.querySelector(".pl-cal-label")?.textContent?.trim() || "";
  const todayCells = [...host.querySelectorAll(".cal-d.co-today")].map((el) => ({
    num: el.querySelector(".num")?.textContent?.trim() || "",
    title: el.getAttribute("title") || "",
    classes: [...el.classList]
  }));
  const selCells = [...host.querySelectorAll(".cal-d.cal-sel")].map((el) => ({
    num: el.querySelector(".num")?.textContent?.trim() || "",
    title: el.getAttribute("title") || "",
    classes: [...el.classList]
  }));
  const dayTitle = host.querySelector(".pl-day-head h3")?.textContent?.trim() || "";
  const dayMeta = host.querySelector(".pl-day-head .meta")?.textContent?.trim() || "";
  const futureNote = host.querySelector(".pl-day-note")?.textContent?.trim() || "";
  const alertText = host.querySelector('[role="alert"]')?.textContent?.trim() || "";
  const curPhases = [...host.querySelectorAll(".phase.cur h4")].map((el) => el.textContent?.trim() || "");
  const curWeeks = [...host.querySelectorAll(".wk-table tr.cur td:first-child")].map((el) => el.textContent?.trim() || "");
  const tasks = [...host.querySelectorAll(".day-panel .task")].map((el) => ({
    title: el.querySelector(".t-title")?.textContent?.trim() || "",
    kindSpeak: el.classList.contains("k-speak"),
    status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo",
    readonly: el.classList.contains("ro"),
    action: el.querySelector(".t-go")?.textContent?.trim() || "",
    gptDone: Boolean(el.querySelector(".t-gpt-done")),
    hasBackBtn: Boolean(el.querySelector(".t-back"))
  }));
  const backToTodayBtn = [...host.querySelectorAll("button")].find((b) => /回到今天|返回今天/.test(b.textContent || "")) || null;
  return {
    daysLeftText,
    calLabel,
    todayCells,
    selCells,
    dayTitle,
    dayMeta,
    futureNote,
    alertText,
    curPhases,
    curWeeks,
    tasks,
    hasBackToToday: Boolean(backToTodayBtn),
    backToTodayBtn
  };
}

function findCalCell(host: HTMLElement, mdPrefix: string): HTMLButtonElement | null {
  return ([...host.querySelectorAll("button.cal-d")] as HTMLButtonElement[]).find((b) =>
    (b.getAttribute("title") || "").startsWith(mdPrefix)
  ) || null;
}

describe("43-plan-rollover · 真实 Vue 计划页跨日与日期选择一致性", () => {
  const cleanups: (() => void)[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    harness.routerPush.mockClear();
    harness.routerReplace.mockClear();
    harness.toast.mockClear();
    harness.setVisibility("visible");
    harness.setOnline(true);
    harness.setNarrow(false);
    harness.setRouteName("plan");
    resetCoachStore();
  });

  afterEach(() => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { fn?.(); } catch {}
    }
    vi.useRealTimers();
  });

  it("P1: 停留在 /plan 前台自然跨午夜（无 focus/visibility/reload）时，默认跟随今天、更新今日高亮/倒计时/任务且点击进入次日新口语", async () => {
    expect(usingMock).toBe(false);
    const fx = createPlanFixture({ initialDay: "2026-12-20", initialHour: "23", initialMin: "50", initialSec: "00" });
    cleanups.push(fx.cleanup);

    const d1Today = fx.service.today();
    const d1Spk = d1Today.tasks.find((t: any) => t.kind === "speaking");
    expect(d1Spk).toBeTruthy();
    const d1TopicId = d1Spk.target.speakingSetId ?? d1Spk.target.speakingTopicId;
    fx.completeSpeakingViaFeedback("2026-12-20", d1Spk, "23", "54");
    fx.setNow("2026-12-20", "23", "59", "55");

    const mounted = mountView(CoachPlan);
    cleanups.push(mounted.unmount);
    await flush();

    const before = readPlanDom(mounted.host);
    expect(before.daysLeftText).toBe("13 天");
    expect(before.todayCells[0]?.num).toBe("20");
    expect(before.dayTitle).toBe("今天");
    expect(before.dayMeta).toContain("12 月 20 日");
    expect(before.tasks.find((t) => t.kindSpeak)?.status).toBe("done");

    // 自然跨过午夜 23:59:55 -> 00:00:02（不发任何 focus/visibility 事件）
    await vi.advanceTimersByTimeAsync(7_000);
    await flush(12);

    const d2Backend = fx.service.today();
    expect(d2Backend.date).toBe("2026-12-21");
    const d2Spk = d2Backend.tasks.find((t: any) => t.kind === "speaking");
    const d2TopicId = d2Spk.target.speakingSetId ?? d2Spk.target.speakingTopicId;
    expect(d2TopicId).not.toBe(d1TopicId);

    const after = readPlanDom(mounted.host);
    expect(after.daysLeftText).toBe("12 天");
    expect(after.todayCells[0]?.num).toBe("21");
    expect(after.selCells[0]?.num).toBe("21");
    expect(after.dayTitle).toBe("今天");
    expect(after.dayMeta).toContain("12 月 21 日");
    expect(after.futureNote).toBe("");
    const spkRow = after.tasks.find((t) => t.kindSpeak);
    expect(spkRow?.status).toBe("todo");
    expect(spkRow?.readonly).toBe(false);
    expect(spkRow?.action).toContain("开始");

    // 点击次日口语任务：去往第 2 天新口语，绝不进入第 1 天复盘
    harness.routerPush.mockClear();
    (mounted.host.querySelector(".day-panel .task.k-speak") as HTMLElement).click();
    await flush();
    expect(harness.routerPush).toHaveBeenCalledTimes(1);
    const dest = harness.routerPush.mock.calls[0][0] as any;
    expect(String(dest.path || "")).not.toContain("/speaking/review");
    expect(dest.query?.from).toBe("plan");
    expect(
      String(dest.path || "").includes(encodeURIComponent(d2TopicId)) ||
      String(dest.query?.set || "") === String(d2TopicId)
    ).toBe(true);

    // 点回昨天（12 月 20 日）：保留历史复盘语义
    const d1Btn = findCalCell(mounted.host, "12 月 20 日");
    expect(d1Btn).toBeTruthy();
    d1Btn!.click();
    await flush();
    const hist = readPlanDom(mounted.host);
    expect(hist.dayTitle).toBe("12 月 20 日");
    expect(hist.tasks.find((t) => t.kindSpeak)?.status).toBe("done");
    expect(hist.tasks.find((t) => t.kindSpeak)?.action).toContain("复盘");

    harness.routerPush.mockClear();
    (mounted.host.querySelector(".day-panel .task.k-speak") as HTMLElement).click();
    await flush();
    expect(harness.routerPush).toHaveBeenCalledTimes(1);
    const revDest = harness.routerPush.mock.calls[0][0] as any;
    expect(revDest.path).toBe("/speaking/review");
    expect(revDest.query?.day).toBe("2026-12-20");
    expect(revDest.query?.from).toBe("plan");
  });

  it("P2: 手机后台跨午夜（仅 visibilitychange/pageshow）更新今日；用户查看历史/未来日期时不抢回今天，提供「回到今天」，未来日期跨日成今天后解锁可点击", async () => {
    const fx = createPlanFixture({ initialDay: "2026-12-20", initialHour: "23", initialMin: "55" });
    cleanups.push(fx.cleanup);

    const d1Spk = fx.service.today().tasks.find((t: any) => t.kind === "speaking");
    fx.completeSpeakingViaFeedback("2026-12-20", d1Spk, "23", "56");

    const mounted = mountView(CoachPlan);
    cleanups.push(mounted.unmount);
    await flush();

    // 2a: 默认跟随今天，切后台过午夜仅触发 visibilitychange
    harness.setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    fx.setNow("2026-12-21", "00", "05", "00");
    harness.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);

    let dom = readPlanDom(mounted.host);
    expect(dom.todayCells[0]?.num).toBe("21");
    expect(dom.dayTitle).toBe("今天");
    expect(dom.dayMeta).toContain("12 月 21 日");
    expect(dom.daysLeftText).toBe("12 天");

    // 2b: 用户明确点击历史日期 12 月 20 日复盘 -> 再跨日到 12 月 22 日 -> 不得抢回今天
    const d1Cell = findCalCell(mounted.host, "12 月 20 日");
    expect(d1Cell).toBeTruthy();
    d1Cell!.click();
    await flush();
    expect(readPlanDom(mounted.host).dayTitle).toBe("12 月 20 日");
    expect(readPlanDom(mounted.host).hasBackToToday).toBe(true);

    fx.setNow("2026-12-22", "08", "00", "00");
    window.dispatchEvent(new Event("pageshow"));
    await flush(12);

    dom = readPlanDom(mounted.host);
    expect(dom.todayCells[0]?.num).toBe("22");
    expect(dom.daysLeftText).toBe("11 天");
    // 仍停留在用户选的历史日期 12 月 20 日，不抢回今天
    expect(dom.dayTitle).toBe("12 月 20 日");
    expect(dom.selCells[0]?.num).toBe("20");
    expect(dom.tasks.find((t) => t.kindSpeak)?.status).toBe("done");
    expect(dom.hasBackToToday).toBe(true);

    // 点击「回到今天」：跳回 12 月 22 日并恢复跟随今天
    dom.backToTodayBtn!.click();
    await flush();
    dom = readPlanDom(mounted.host);
    expect(dom.dayTitle).toBe("今天");
    expect(dom.dayMeta).toContain("12 月 22 日");
    expect(dom.selCells[0]?.num).toBe("22");
    expect(dom.tasks.find((t) => t.kindSpeak)?.status).toBe("todo");

    // 2c: 用户明确选择未来日期 12 月 24 日 -> 保持只读语义 -> 跨日到 12 月 23 日仍不抢回且仍只读 -> 跨日到 12 月 24 日自然变为今天且可点击
    const d5Cell = findCalCell(mounted.host, "12 月 24 日");
    expect(d5Cell).toBeTruthy();
    d5Cell!.click();
    await flush();
    dom = readPlanDom(mounted.host);
    expect(dom.dayTitle).toBe("12 月 24 日");
    expect(dom.futureNote).toContain("还没到这一天");
    expect(dom.tasks.every((t) => t.readonly)).toBe(true);

    // 点击未来任务不应跳转
    harness.routerPush.mockClear();
    (mounted.host.querySelector(".day-panel .task.k-speak") as HTMLElement).click();
    await flush();
    expect(harness.routerPush).not.toHaveBeenCalled();

    // 跨日到 12 月 23 日：不抢回今天，12 月 24 日仍只读
    fx.setNow("2026-12-23", "08", "00", "00");
    harness.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);
    dom = readPlanDom(mounted.host);
    expect(dom.todayCells[0]?.num).toBe("23");
    expect(dom.dayTitle).toBe("12 月 24 日");
    expect(dom.futureNote).toContain("还没到这一天");
    expect(dom.tasks.every((t) => t.readonly)).toBe(true);

    // 再跨日到 12 月 24 日：所选日期正好变成今天，自动解除只读并可点击
    fx.setNow("2026-12-24", "08", "00", "00");
    harness.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);
    dom = readPlanDom(mounted.host);
    expect(dom.todayCells[0]?.num).toBe("24");
    expect(dom.dayTitle).toBe("今天");
    expect(dom.futureNote).toBe("");
    const spkRow = dom.tasks.find((t) => t.kindSpeak);
    expect(spkRow?.readonly).toBe(false);
    expect(spkRow?.action).toContain("开始");

    harness.routerPush.mockClear();
    (mounted.host.querySelector(".day-panel .task.k-speak") as HTMLElement).click();
    await flush();
    expect(harness.routerPush).toHaveBeenCalledTimes(1);
  });

  it("P3: 窄屏周模式跨周、跨阶段与跨月跨年（2026-12-31 -> 2027-01-01），月历/周条/阶段/每周统计同步推进", async () => {
    harness.setNarrow(true);
    const fx = createPlanFixture({ initialDay: "2026-12-20", initialHour: "23", initialMin: "55", prepWeeks: 2 });
    cleanups.push(fx.cleanup);

    const plan = fx.service.getPlan();
    const phases = plan.strategy.phases;
    expect(phases.length).toBeGreaterThanOrEqual(2);

    const mounted = mountView(CoachPlan);
    cleanups.push(mounted.unmount);
    await flush();

    // 初始：2026-12-20（周日），窄屏 weekMode，第 1 周本周高亮
    let dom = readPlanDom(mounted.host);
    expect(dom.curWeeks[0]).toContain("第 1 周");
    expect(dom.calLabel).toContain("12 月 14 日");
    expect(dom.curPhases[0]).toContain(phases[0].name);

    // 跨周日 -> 周一（2026-12-21）：周条推进到 12 月 21 日 – 27 日，本周高亮移至第 2 周
    fx.setNow("2026-12-21", "00", "05", "00");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);
    dom = readPlanDom(mounted.host);
    expect(dom.calLabel).toContain("12 月 21 日");
    expect(dom.curWeeks[0]).toContain("第 2 周");
    expect(dom.todayCells[0]?.num).toBe("21");

    // 跨阶段边界（切到第二阶段首日）：进行中阶段自动切换到 phases[1]
    fx.setNow(phases[1].from, "09", "00", "00");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);
    dom = readPlanDom(mounted.host);
    expect(dom.curPhases[0]).toContain(phases[1].name);

    // 展开整月并在 2026-12-31 跨到 2027-01-01（跨月跨年）
    fx.setNow("2026-12-31", "23", "55", "00");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);
    const toggleBtn = mounted.host.querySelector(".pl-cal-toggle") as HTMLButtonElement;
    toggleBtn.click();
    await flush();
    expect(readPlanDom(mounted.host).calLabel).toBe("2026 年 12 月");

    fx.setNow("2027-01-01", "00", "05", "00");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);
    dom = readPlanDom(mounted.host);
    expect(dom.calLabel).toBe("2027 年 1 月");
    expect(dom.todayCells[0]?.num).toBe("1");
    expect(dom.selCells[0]?.num).toBe("1");
    expect(dom.dayTitle).toBe("今天");
    expect(dom.dayMeta).toContain("1 月 1 日");
    expect(dom.daysLeftText).toBe("1 天");
  });

  it("P4: 离线跨日不把昨天完成题或昨天贴回草稿误配给今天，保留历史复盘与未来只读，联网后自动恢复今日新题", async () => {
    const fx = createPlanFixture({ initialDay: "2026-12-20", initialHour: "23", initialMin: "50" });
    cleanups.push(fx.cleanup);

    const d1Spk = fx.service.today().tasks.find((t: any) => t.kind === "speaking");
    const d1TopicId = d1Spk.target.speakingSetId ?? d1Spk.target.speakingTopicId;

    const mounted = mountView(CoachPlan);
    cleanups.push(mounted.unmount);
    await flush();

    // 在第 1 天点「复制给 ChatGPT」建立贴回草稿上下文（t-gpt-done + t-back）
    const gptBtn = mounted.host.querySelector(".day-panel .task.k-speak .t-gpt") as HTMLButtonElement | null;
    expect(gptBtn).toBeTruthy();
    gptBtn!.click();
    await flush();
    expect(readPlanDom(mounted.host).tasks.find((t) => t.kindSpeak)?.gptDone).toBe(true);
    expect(readPlanDom(mounted.host).tasks.find((t) => t.kindSpeak)?.hasBackBtn).toBe(true);

    // 完成第 1 天口语并同步一次
    fx.completeSpeakingViaFeedback("2026-12-20", d1Spk, "23", "54");
    fx.setNow("2026-12-20", "23", "55", "00");
    await loadCoach(true);
    await flush(10);
    expect(readPlanDom(mounted.host).tasks.find((t) => t.kindSpeak)?.status).toBe("done");

    // 断网并跨午夜到第 2 天
    fx.setOffline(true);
    fx.setNow("2026-12-21", "08", "30", "00");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);

    const offDom = readPlanDom(mounted.host);
    expect(offDom.todayCells[0]?.num).toBe("21");
    expect(offDom.daysLeftText).toBe("12 天");
    expect(offDom.dayTitle).toBe("今天");
    expect(offDom.alertText).toContain("12 月 21 日");
    // 绝不把昨天的已完成口语任务或昨日草稿按钮当作今天展示
    expect(offDom.tasks.length).toBe(0);

    // 离线期间仍可点击昨天（12 月 20 日）做历史复盘
    const d1Cell = findCalCell(mounted.host, "12 月 20 日");
    d1Cell!.click();
    await flush();
    const offHist = readPlanDom(mounted.host);
    expect(offHist.dayTitle).toBe("12 月 20 日");
    expect(offHist.tasks.find((t) => t.kindSpeak)?.status).toBe("done");

    // 点「回到今天」回到 12 月 21 日待同步态，然后恢复联网触发 online
    offHist.backToTodayBtn!.click();
    await flush();
    fx.setOffline(false);
    window.dispatchEvent(new Event("online"));
    await flush(12);

    const onDom = readPlanDom(mounted.host);
    expect(onDom.alertText).toBe("");
    expect(onDom.dayTitle).toBe("今天");
    expect(onDom.dayMeta).toContain("12 月 21 日");
    const d2SpkRow = onDom.tasks.find((t) => t.kindSpeak);
    expect(d2SpkRow).toBeTruthy();
    expect(d2SpkRow?.status).toBe("todo");
    expect(d2SpkRow?.gptDone).toBe(false);
    expect(d2SpkRow?.hasBackBtn).toBe(false);

    // 点击进入的是第 2 天新题，非第 1 天
    harness.routerPush.mockClear();
    (mounted.host.querySelector(".day-panel .task.k-speak") as HTMLElement).click();
    await flush();
    const dest = harness.routerPush.mock.calls[0][0] as any;
    expect(String(dest.path || "")).not.toContain("/speaking/review");
    expect(String(dest.path || "")).not.toContain(encodeURIComponent(d1TopicId));
  });

  it("P5: 慢旧响应（第 1 天）晚于第 2 天响应返回时，绝不覆写第 2 天任务与高亮", async () => {
    const fx = createPlanFixture({ initialDay: "2026-12-20", initialHour: "23", initialMin: "50" });
    cleanups.push(fx.cleanup);

    const d1Spk = fx.service.today().tasks.find((t: any) => t.kind === "speaking");
    fx.completeSpeakingViaFeedback("2026-12-20", d1Spk, "23", "56");

    const mounted = mountView(CoachPlan);
    cleanups.push(mounted.unmount);
    await flush();

    let releaseSlowDay1!: () => void;
    let interceptOnce = true;
    fx.setTodayHook(async (orig) => {
      if (interceptOnce) {
        interceptOnce = false;
        const stalePayload = await orig(); // 第 1 天已完成负载
        await new Promise<void>((r) => { releaseSlowDay1 = r; });
        return stalePayload;
      }
      return orig();
    });

    // 第 1 天发起一次慢刷新
    window.dispatchEvent(new Event("focus"));
    await flush(4);

    // 跨到第 2 天并快速拿到第 2 天新数据
    fx.setNow("2026-12-21", "09", "00", "00");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);

    const d2Before = readPlanDom(mounted.host);
    expect(d2Before.todayCells[0]?.num).toBe("21");
    expect(d2Before.tasks.find((t) => t.kindSpeak)?.status).toBe("todo");
    const d2Title = d2Before.tasks.find((t) => t.kindSpeak)?.title;

    // 释放迟到的第 1 天响应
    expect(releaseSlowDay1).toBeTypeOf("function");
    releaseSlowDay1();
    await flush(10);

    const d2After = readPlanDom(mounted.host);
    expect(d2After.todayCells[0]?.num).toBe("21");
    expect(d2After.dayTitle).toBe("今天");
    expect(d2After.tasks.find((t) => t.kindSpeak)?.status).toBe("todo");
    expect(d2After.tasks.find((t) => t.kindSpeak)?.title).toBe(d2Title);
  });

  it("P6: 反复同时唤醒（visibilitychange+pageshow+focus+online）不触发并发重复请求；离页卸载后无残留计时器或监听", async () => {
    const fx = createPlanFixture({ initialDay: "2026-12-20", initialHour: "23", initialMin: "50" });
    cleanups.push(fx.cleanup);

    const mounted = mountView(CoachPlan);
    cleanups.push(mounted.unmount);
    await flush();

    // 挂起第 2 天首次 today() 以便观测并发唤醒去重
    let releaseD2!: () => void;
    let holdD2 = true;
    fx.setTodayHook(async (orig) => {
      if (holdD2) {
        holdD2 = false;
        const data = await orig();
        await new Promise<void>((r) => { releaseD2 = r; });
        return data;
      }
      return orig();
    });

    const beforeTodayCalls = fx.counts.today;
    fx.setNow("2026-12-21", "00", "05", "00");
    // 手机唤醒常同时触发 visibilitychange + pageshow + focus + online
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    await flush(6);

    expect(fx.counts.today - beforeTodayCalls).toBe(1);
    releaseD2();
    await flush(10);

    // 路由切离（卸载 CoachPlan）
    mounted.unmount();
    const afterUnmountToday = fx.counts.today;
    const afterUnmountPlan = fx.counts.plan;

    // 推进 48 小时并派发各类事件：卸载后不得有任何残留计时器或监听触发请求
    await vi.advanceTimersByTimeAsync(48 * 3600 * 1000);
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    await flush(10);

    expect(fx.counts.today).toBe(afterUnmountToday);
    expect(fx.counts.plan).toBe(afterUnmountPlan);

    // 重新进入 /plan（模拟路由切回）：直接按最新本地日期（12 月 23 日）挂载
    const remounted = mountView(CoachPlan);
    cleanups.push(remounted.unmount);
    await flush(10);
    const reDom = readPlanDom(remounted.host);
    expect(reDom.todayCells[0]?.num).toBe("23");
    expect(reDom.dayTitle).toBe("今天");
    expect(reDom.dayMeta).toContain("12 月 23 日");
  });

  it("P7: 跨日后 /plan 与 /today 的倒计时、阶段、今日口语任务内容/状态/点击去向完全一致", async () => {
    const fx = createPlanFixture({ initialDay: "2026-12-20", initialHour: "23", initialMin: "55" });
    cleanups.push(fx.cleanup);

    const d1Spk = fx.service.today().tasks.find((t: any) => t.kind === "speaking");
    fx.completeSpeakingViaFeedback("2026-12-20", d1Spk, "23", "56");

    const planView = mountView(CoachPlan);
    cleanups.push(planView.unmount);
    await flush();

    // 跨午夜到第 2 天
    fx.setNow("2026-12-21", "00", "05", "00");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);

    const planDom = readPlanDom(planView.host);
    const planSpk = planDom.tasks.find((t) => t.kindSpeak);

    // 同状态下挂载 /today 对照
    harness.setRouteName("today");
    const todayView = mountView(CoachToday);
    cleanups.push(todayView.unmount);
    await flush(12);

    const todaySub = todayView.host.querySelector(".td-hero .sub")?.textContent?.trim() || "";
    const todaySpkEl = todayView.host.querySelector(".tasks-card .task.k-speak") as HTMLElement;
    const todaySpkTitle = todaySpkEl?.querySelector(".t-title")?.textContent?.trim() || "";
    const todaySpkAction = todaySpkEl?.querySelector(".t-go")?.textContent?.trim() || "";
    const todaySpkStatus = todaySpkEl?.classList.contains("done") ? "done" : todaySpkEl?.classList.contains("partial") ? "partial" : "todo";

    expect(todaySub).toContain(`距计划结束还有 ${planDom.daysLeftText.replace(/\s+/g, " ")}`);
    expect(todaySub).toContain(planDom.curPhases[0].replace(/进行中$/, "").trim());
    expect(planSpk?.title).toBe(todaySpkTitle);
    expect(planSpk?.status).toBe(todaySpkStatus);
    expect(planSpk?.action).toBe(todaySpkAction);

    // 核对点击去向一致（除 from=plan vs from=today）
    harness.routerPush.mockClear();
    (planView.host.querySelector(".day-panel .task.k-speak") as HTMLElement).click();
    await flush();
    const planDest = harness.routerPush.mock.calls[0][0] as any;

    harness.routerPush.mockClear();
    todaySpkEl.click();
    await flush();
    const todayDest = harness.routerPush.mock.calls[0][0] as any;

    expect(planDest.path).toBe(todayDest.path);
    expect(planDest.query?.set).toBe(todayDest.query?.set);
    expect(planDest.query?.from).toBe("plan");
    expect(todayDest.query?.from).toBe("today");
  });

  it("P8 (只读对照): 记录合成服务端与浏览器不同时区、日期刚好不同时 /plan 与 /today 的现状影响（不改时区决策）", async () => {
    const evidenceFile = process.env.PLAN_ROLLOVER_TZ_EVIDENCE_FILE;
    const observations: Record<string, any> = {};

    // 对照 A：浏览器比服务端早一天（例：浏览器 2026-12-21 01:00，服务端仍 2026-12-20 17:00，差 -8h）
    {
      resetCoachStore();
      const fx = createPlanFixture({ initialDay: "2026-12-21", initialHour: "01", initialMin: "00", serverClockOffsetMs: -8 * 3600 * 1000 });
      cleanups.push(fx.cleanup);
      const serverToday = fx.service.today();
      const planM = mountView(CoachPlan);
      await flush(10);
      const planInit = readPlanDom(planM.host);
      // 触发一次 visibilitychange 观察生命周期刷新后的状态
      document.dispatchEvent(new Event("visibilitychange"));
      await flush(10);
      const planAfterVis = readPlanDom(planM.host);
      planM.unmount();

      resetCoachStore();
      harness.setRouteName("today");
      const todayM = mountView(CoachToday);
      await flush(10);
      const todayInit = {
        dateBadge: todayM.host.querySelector(".date")?.textContent?.trim() || "",
        tasks: [...todayM.host.querySelectorAll(".tasks-card .task")].map((e) => e.querySelector(".t-title")?.textContent?.trim() || ""),
        alertText: todayM.host.querySelector('[role="alert"]')?.textContent?.trim() || ""
      };
      document.dispatchEvent(new Event("visibilitychange"));
      await flush(10);
      const todayAfterVis = {
        dateBadge: todayM.host.querySelector(".date")?.textContent?.trim() || "",
        tasks: [...todayM.host.querySelectorAll(".tasks-card .task")].map((e) => e.querySelector(".t-title")?.textContent?.trim() || ""),
        alertText: todayM.host.querySelector('[role="alert"]')?.textContent?.trim() || ""
      };
      todayM.unmount();

      observations.browserAheadOfServer = {
        browserDate: "2026-12-21",
        serverTodayDate: serverToday.date,
        planInit: { todayCell: planInit.todayCells[0]?.num, dayTitle: planInit.dayTitle, dayMeta: planInit.dayMeta, alertText: planInit.alertText, tasks: planInit.tasks },
        planAfterVis: { todayCell: planAfterVis.todayCells[0]?.num, dayTitle: planAfterVis.dayTitle, dayMeta: planAfterVis.dayMeta, alertText: planAfterVis.alertText, tasks: planAfterVis.tasks },
        todayInit,
        todayAfterVis
      };
      expect(serverToday.date).toBe("2026-12-20");
    }

    // 对照 B：服务端比浏览器早一天（例：浏览器 2026-12-20 20:00，服务端已 2026-12-21 12:00，差 +16h）
    {
      resetCoachStore();
      harness.setRouteName("plan");
      const fx = createPlanFixture({ initialDay: "2026-12-20", initialHour: "20", initialMin: "00", serverClockOffsetMs: 16 * 3600 * 1000 });
      cleanups.push(fx.cleanup);
      const serverToday = fx.service.today();
      const planM = mountView(CoachPlan);
      await flush(10);
      const planInit = readPlanDom(planM.host);
      // 选中服务端所在的 12 月 21 日（浏览器视为未来）
      const srvCell = findCalCell(planM.host, "12 月 21 日");
      srvCell?.click();
      await flush(6);
      const planSelectServerDay = readPlanDom(planM.host);
      planM.unmount();

      resetCoachStore();
      harness.setRouteName("today");
      const todayM = mountView(CoachToday);
      await flush(10);
      const todayInit = {
        dateBadge: todayM.host.querySelector(".date")?.textContent?.trim() || "",
        tasks: [...todayM.host.querySelectorAll(".tasks-card .task")].map((e) => e.querySelector(".t-title")?.textContent?.trim() || "")
      };
      todayM.unmount();

      observations.serverAheadOfBrowser = {
        browserDate: "2026-12-20",
        serverTodayDate: serverToday.date,
        planInit: { todayCell: planInit.todayCells[0]?.num, dayTitle: planInit.dayTitle, dayMeta: planInit.dayMeta, tasks: planInit.tasks },
        planSelectServerDay: { dayTitle: planSelectServerDay.dayTitle, futureNote: planSelectServerDay.futureNote, tasks: planSelectServerDay.tasks },
        todayInit
      };
      expect(serverToday.date).toBe("2026-12-21");
    }

    if (evidenceFile) {
      fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
      fs.writeFileSync(evidenceFile, JSON.stringify(observations, null, 2) + "\n", "utf8");
    }
    expect(observations.browserAheadOfServer.serverTodayDate).toBe("2026-12-20");
    expect(observations.serverAheadOfBrowser.serverTodayDate).toBe("2026-12-21");
  });
});
