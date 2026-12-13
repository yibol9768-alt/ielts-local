// @vitest-environment jsdom
/**
 * 40-speaking-rollover：真实 Vue 今日页（CoachToday.vue + TaskRow.vue + lib/coach/index.ts）
 * + 真实 CoachService 后端 + 38 合成多日口语题库 + 可控时钟，实证回访「口语不更新，做完了还是第一天的，没法做新的」。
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
  saveSpeakingAnswer,
  speakingState
} from "../../../localapp/app/dist-electron/main/speakingStore.js";
import { initVocabDb } from "../../../localapp/app/dist-electron/main/vocabStore.js";
import { CoachService } from "../../../localapp/app/dist-electron/main/coach/service.js";
import { addDays } from "../../../localapp/app/dist-electron/main/coach/strategy.js";
import { buildSyntheticSpeakingPacks } from "../speaking-pack/generate-synthetic-packs.mjs";

const harness = vi.hoisted(() => {
  if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: () => ({
        matches: false,
        media: "",
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false
      })
    });
  }

  let impl: any = null;
  let visibility: DocumentVisibilityState = "visible";
  let onlineFlag = true;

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
    getSpeakingRecords: () => (impl?.getSpeakingRecords ? impl.getSpeakingRecords() : { history: [], practiced: {} })
  };
});

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {}, name: "today" }),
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

import { cs, loadCoach, refreshToday, usingMock } from "@/lib/coach";
import { lib } from "@/lib/library";
import { spk } from "@/lib/speaking";
import CoachToday from "@/views/CoachToday.vue";

const at = (day: string, hour = "10", min = "00", sec = "00") => new Date(`${day}T${hour}:${min}:${sec}`).toISOString();
const uuid = (n: number) => `40404040-1111-4222-8333-${String(n).padStart(12, "0")}`;

function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function makeStarterPack(packsDir: string, includeReading = true) {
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
  if (includeReading) {
    writeJson(path.join(dir, "content/catalog/album-units/r.json"), {
      albumId: "r",
      units: [1, 2, 3, 4].map((i) => ({
        id: `r-${i}`,
        title: `Synthetic Reading ${i}`,
        channel: "reading",
        mixedSlot: `P${Math.min(i, 3)}`,
        partId: `rp-${i}`,
        mixedSelectable: true
      }))
    });
    for (const id of ["r-1", "r-2", "r-3", "r-4"]) {
      writeJson(path.join(dir, `content/units/${id}.json`), { id, channel: "reading", parts: [] });
    }
  }
}

function createCoachFixture(opts: {
  initialDay: string;
  initialHour?: string;
  initialMin?: string;
  initialSec?: string;
  withTopics?: boolean;
  includeReading?: boolean;
  downloadPacks?: any[] | null;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jfxz-40-vue-"));
  const packsDir = path.join(tmpDir, "packs");
  makeStarterPack(packsDir, opts.includeReading ?? true);
  const reg: any[] = [{ packId: "starter-mock-1", name: "合成入门模考 · 第 1 套", version: "1", enabled: true }];
  const syn = buildSyntheticSpeakingPacks();

  if (opts.withTopics ?? true) {
    const p1Dir = path.join(packsDir, "speaking-part1");
    writeJson(path.join(p1Dir, "manifest.json"), { packId: "speaking-part1", name: "合成口语 · Part 1", version: "1" });
    writeJson(path.join(p1Dir, "content/speaking/topics.json"), { topics: syn.part1Topics });

    const p2Dir = path.join(packsDir, "speaking-part2-3");
    writeJson(path.join(p2Dir, "manifest.json"), { packId: "speaking-part2-3", name: "合成口语 · Part 2-3", version: "1" });
    writeJson(path.join(p2Dir, "content/speaking/topics.json"), { topics: syn.part23Topics });

    reg.push(
      { packId: "speaking-part1", name: "合成口语 · Part 1", version: "1", enabled: true },
      { packId: "speaking-part2-3", name: "合成口语 · Part 2-3", version: "1", enabled: true }
    );
  }
  writeJson(path.join(packsDir, "registry.json"), { version: 1, packs: reg });

  const backend: any = new LearningCore("test-40-vue");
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

  // Synchronize fake system clock with CoachService clock
  const setNow = (day: string, hour = "09", min = "00", sec = "00") => {
    vi.setSystemTime(new Date(`${day}T${hour}:${min}:${sec}`));
  };
  setNow(opts.initialDay, opts.initialHour ?? "09", opts.initialMin ?? "00", opts.initialSec ?? "00");

  const service = new CoachService(backend, {
    clock: () => new Date(),
    getDownloadPacks: opts.downloadPacks ? async () => opts.downloadPacks : undefined
  });
  service.saveProfile({
    targetBand: { overall: 7 },
    currentBand: { overall: 6 },
    prepWeeks: 2,
    dailyMinutes: 60,
    studyDays: [0, 1, 2, 3, 4, 5, 6]
  });

  // Populate frontend spk & lib caches to match installed synthetic packs
  spk.loaded = true;
  spk.topics = (opts.withTopics ?? true) ? ([...syn.part1Topics, ...syn.part23Topics] as any) : [];
  spk.sets = [{
    setId: "starter-mock-1:set-1",
    packId: "starter-mock-1",
    packName: "合成入门模考 · 第 1 套",
    part1: [{ topic: "Daily commute", topicZh: "日常通勤", questions: ["How do you usually commute?", "Do you enjoy your daily journey?"] }],
    part2: { topic: "Describe a small park near your home", topicZh: "描述你家附近的小公园", bullets: ["You should say:", "where it is", "how often you go there"], followUp: "Do you prefer visiting parks in the morning or evening?" },
    part3: [{ theme: "Green spaces", themeZh: "城市绿地", questions: ["Why are neighbourhood parks valuable?"] }]
  }] as any;
  lib.loaded = true;
  lib.error = "";
  lib.packs = reg.map((p) => ({ ...p, dirExists: true })) as any;

  let offline = false;
  let todayHook: ((defaultFn: () => Promise<any>) => Promise<any>) | null = null;
  let planHook: ((defaultFn: () => Promise<any>) => Promise<any>) | null = null;

  const failOffline = () => {
    const e: any = new Error("连不上服务器");
    e.code = "NETWORK";
    throw e;
  };

  harness.setImpl({
    getProfile: async () => { if (offline) failOffline(); return service.getProfile(); },
    saveProfile: async (p: any) => { if (offline) failOffline(); return service.saveProfile(p); },
    generatePlan: async (o: any) => { if (offline) failOffline(); return service.generatePlan(o); },
    getPlan: async () => {
      const def = async () => { if (offline) failOffline(); return service.getPlan(); };
      return planHook ? planHook(def) : def();
    },
    today: async () => {
      const def = async () => { if (offline) failOffline(); return service.refreshToday(); };
      return todayHook ? todayHook(def) : def();
    },
    dailyMessage: async (o: any) => { if (offline) failOffline(); return service.dailyMessage(o); },
    adjustPlan: async (o: any) => { if (offline) failOffline(); return service.adjustPlan(o); },
    refillMaterials: async () => { if (offline) failOffline(); return service.refillMaterials(); },
    setTaskStatus: async (o: any) => { if (offline) failOffline(); return service.setTaskStatus(o); },
    profileAnalysis: async () => { if (offline) failOffline(); return service.diagnostic.profileAnalysis(); },
    getSpeakingRecords: () => speakingState(backend, service.getPlan())
  });

  function installTopicPacks() {
    const p1Dir = path.join(packsDir, "speaking-part1");
    writeJson(path.join(p1Dir, "manifest.json"), { packId: "speaking-part1", name: "合成口语 · Part 1", version: "1" });
    writeJson(path.join(p1Dir, "content/speaking/topics.json"), { topics: syn.part1Topics });
    const p2Dir = path.join(packsDir, "speaking-part2-3");
    writeJson(path.join(p2Dir, "manifest.json"), { packId: "speaking-part2-3", name: "合成口语 · Part 2-3", version: "1" });
    writeJson(path.join(p2Dir, "content/speaking/topics.json"), { topics: syn.part23Topics });
    const cur = backend.packs.readRegistry();
    cur.packs.push(
      { packId: "speaking-part1", name: "合成口语 · Part 1", version: "1", enabled: true },
      { packId: "speaking-part2-3", name: "合成口语 · Part 2-3", version: "1", enabled: true }
    );
    backend.packs.writeRegistry(cur);
    backend.packs.load();
    spk.topics = [...syn.part1Topics, ...syn.part23Topics] as any;
    lib.packs = cur.packs.map((p: any) => ({ ...p, dirExists: true })) as any;
  }

  return {
    backend,
    service,
    setNow,
    setOffline: (v: boolean) => { offline = v; harness.setOnline(!v); },
    setTodayHook: (fn: typeof todayHook) => { todayHook = fn; },
    setPlanHook: (fn: typeof planHook) => { planHook = fn; },
    installTopicPacks,
    cleanup: () => {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

const mounts: Array<{ unmount: () => void; host: HTMLElement }> = [];
const cleanups: Array<() => void> = [];

function mountToday(): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const app = createApp(defineComponent({
    setup() {
      return () => h(CoachToday as Component);
    }
  }));
  app.component("RouterLink", defineComponent({
    props: { to: { type: [String, Object], required: true } },
    setup(p, { slots, attrs }) {
      const href = typeof p.to === "string" ? `#${p.to}` : "#/";
      return () => h("a", { ...attrs, href }, slots.default?.());
    }
  }));
  app.mount(host);
  mounts.push({ unmount: () => { app.unmount(); host.remove(); }, host });
  return host;
}

async function flushMicrotasks(n = 16) {
  for (let i = 0; i < n; i++) {
    await Promise.resolve();
    await nextTick();
  }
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

function speakingRows(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(".task.k-speak")];
}

function completeSpeakingInApp(backend: any, task: any, day: string, hour = "15", idOffset = 1) {
  task.target.speakingQuestions.forEach((q: any, idx: number) => {
    const saved = saveSpeakingAnswer(backend, {
      id: uuid(idOffset + idx),
      questionId: q.key,
      question: q.text,
      part: q.part || 1,
      topicId: task.target.speakingSetId ? undefined : task.target.speakingTopicId,
      setId: task.target.speakingSetId,
      transcript: `Synthetic spoken answer ${idx + 1} for ${task.id}.`
    }, new Date(at(day, hour)));
    expect(saved).toBeTruthy();
  });
}

function completeSpeakingPasteBack(backend: any, task: any, day: string, hour = "16") {
  const keys = task.target.speakingQuestions.map((q: any) => q.key);
  const saved = appendSpeakingFeedback(backend, {
    at: at(day, hour),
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
}

describe("40-speaking-rollover: 真实 CoachToday 今日页跨日口语更新全场景", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    harness.routerPush.mockReset();
    harness.routerReplace.mockReset();
    harness.toast.mockReset();
    harness.setVisibility("visible");
    harness.setOnline(true);
    (window as any).trainer.web = true;
    resetCoachStore();
  });

  afterEach(() => {
    while (mounts.length) mounts.pop()!.unmount();
    while (cleanups.length) cleanups.pop()!();
    vi.useRealTimers();
  });

  it("前提校验：走真实 CoachService 桥而非前端 mockCoach", () => {
    expect(usingMock).toBe(false);
  });

  it("S1a: 第 1 天应用内作答完成后，手机切后台过午夜仅触发 visibilitychange 唤醒（无 focus），页面自动切到第 2 天新口语且点击去向一致", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "22" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const host = mountToday();
    await flushMicrotasks();

    const day1Backend = fx.service.today();
    const day1Spk = day1Backend.tasks.find((x: any) => x.kind === "speaking");
    expect(day1Spk).toBeTruthy();
    const day1Id = day1Spk.target.speakingSetId ?? day1Spk.target.speakingTopicId;

    // 完成第 1 天口语（应用内作答）并同日刷新
    completeSpeakingInApp(fx.backend, day1Spk, DAY1, "22", 10);
    await refreshToday();
    await flushMicrotasks();

    expect(host.querySelector(".date")?.textContent).toContain("12 月 7 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 1 天");
    const d1Rows = speakingRows(host);
    expect(d1Rows.length).toBe(1);
    expect(d1Rows[0].classList.contains("done")).toBe(true);
    expect(d1Rows[0].querySelector(".t-go")?.textContent).toContain("复盘");

    // 点击第 1 天已完成口语 -> 复盘页（旧题重看）
    d1Rows[0].click();
    await flushMicrotasks();
    expect(harness.routerPush).toHaveBeenLastCalledWith(expect.objectContaining({
      path: "/speaking/review",
      query: expect.objectContaining({ task: day1Spk.id, day: DAY1, from: "today" })
    }));

    // 手机切后台，时钟跨午夜至第 2 天，仅触发 visibilitychange=visible（无 focus 事件）
    harness.setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    fx.setNow(DAY2, "09", "05");
    harness.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks(24);

    const day2Backend = fx.service.today();
    const day2Spk = day2Backend.tasks.find((x: any) => x.kind === "speaking" && !x.target?.reviewRecordId);
    expect(day2Spk).toBeTruthy();
    const day2Id = day2Spk.target.speakingSetId ?? day2Spk.target.speakingTopicId;
    expect(day2Id).not.toBe(day1Id);

    // 核对页面日期 / 计划第几天 / 进度 / 口语任务 / 督学消息 / 点击去向与后端完全一致
    expect(host.querySelector(".date")?.textContent).toContain("12 月 8 日");
    expect(host.querySelector(".td-hero h2")?.textContent).toContain("12 月 8 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 2 天");
    expect(host.querySelector(".tasks-card .meta")?.textContent).toContain(`0/${day2Backend.tasks.length} 项完成`);
    expect(host.querySelector(".msg-body")?.textContent || "").not.toContain("今天是计划第 1 天");

    const day2SpeakingTasks = day2Backend.tasks.filter((x: any) => x.kind === "speaking" && !x.target?.reviewRecordId);
    const d2Rows = speakingRows(host);
    expect(d2Rows.length).toBe(day2SpeakingTasks.length);
    expect(d2Rows.length).toBeGreaterThanOrEqual(1);
    expect(d2Rows.every((r) => r.classList.contains("todo"))).toBe(true);
    expect(d2Rows[0].querySelector(".t-go")?.textContent).toContain("开始");

    // 点击第 2 天新口语任务 -> 新练习入口（与第 1 天复盘彻底分开）
    harness.routerPush.mockClear();
    d2Rows[0].click();
    await flushMicrotasks();
    const expectedDest = day2Spk.target.speakingSetId
      ? expect.objectContaining({ path: "/speaking/practice", query: expect.objectContaining({ set: day2Spk.target.speakingSetId, from: "today" }) })
      : expect.objectContaining({ path: `/speaking/t/${encodeURIComponent(day2Spk.target.speakingTopicId)}`, query: { from: "today" } });
    expect(harness.routerPush).toHaveBeenCalledWith(expectedDest);

    // 核对第 1 天作答记录未丢失、未重复计数，且 cs.plan 同步更新（第 1 天仍为 done）
    const pDay1 = cs.plan?.days.find((d) => d.date === DAY1)?.tasks.find((x) => x.id === day1Spk.id);
    expect(pDay1?.status).toBe("done");
    expect(speakingState(fx.backend, fx.service.getPlan()).history.length).toBe(day1Spk.target.speakingQuestions.length);
  });

  it("S1b: 第 1 天贴回 ChatGPT 反馈完成后，手机 pageshow（bfcache 恢复，无 focus）过午夜唤醒自动切换第 2 天新口语", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "21" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const host = mountToday();
    await flushMicrotasks();

    const day1Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking");
    completeSpeakingPasteBack(fx.backend, day1Spk, DAY1, "21");
    await refreshToday();
    await flushMicrotasks();

    expect(speakingRows(host)[0].classList.contains("done")).toBe(true);

    fx.setNow(DAY2, "08", "30");
    const ev = new Event("pageshow") as any;
    ev.persisted = true;
    window.dispatchEvent(ev);
    await flushMicrotasks(24);

    const day2Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking" && !x.target?.reviewRecordId);
    expect(host.querySelector(".date")?.textContent).toContain("12 月 8 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 2 天");
    expect(speakingRows(host)[0].classList.contains("todo")).toBe(true);
    expect(speakingRows(host)[0].querySelector(".t-go")?.textContent).toContain("开始");
    expect(cs.today?.date).toBe(DAY2);
    expect(cs.today?.tasks.find((x) => x.kind === "speaking")?.id).toBe(day2Spk.id);
    expect(speakingState(fx.backend, fx.service.getPlan()).history.length).toBe(1);
  });

  it("S2: 标签页一直保持前台跨过午夜（无 focus / 无 visibilitychange），日期、计划第几天、进度、督学消息与口语任务自动切到第 2 天", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "23", initialMin: "58", initialSec: "30" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const host = mountToday();
    await flushMicrotasks();

    const day1Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking");
    day1Spk.target.speakingQuestions.forEach((q: any, idx: number) => {
      saveSpeakingAnswer(fx.backend, {
        id: uuid(100 + idx),
        questionId: q.key,
        question: q.text,
        part: q.part || 1,
        topicId: day1Spk.target.speakingSetId ? undefined : day1Spk.target.speakingTopicId,
        setId: day1Spk.target.speakingSetId,
        transcript: `Synthetic foreground answer ${idx + 1}.`
      }, new Date(at(DAY1, "23", "58", "30")));
    });
    await refreshToday();
    await flushMicrotasks();

    expect(host.querySelector(".date")?.textContent).toContain("12 月 7 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 1 天");
    expect(speakingRows(host)[0].classList.contains("done")).toBe(true);

    // 保持前台不动，时间走过午夜 2 分钟（至 2026-12-08 00:00:30）
    await vi.advanceTimersByTimeAsync(120_000);
    await flushMicrotasks(24);

    const day2Backend = fx.service.today();
    expect(day2Backend.date).toBe(DAY2);
    expect(cs.today?.date).toBe(DAY2);
    expect(host.querySelector(".date")?.textContent).toContain("12 月 8 日");
    expect(host.querySelector(".td-hero h2")?.textContent).toContain("12 月 8 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 2 天");
    expect(host.querySelector(".tasks-card .meta")?.textContent).toContain(`0/${day2Backend.tasks.length} 项完成`);
    expect(speakingRows(host)[0].classList.contains("todo")).toBe(true);
    expect(speakingRows(host)[0].querySelector(".t-go")?.textContent).toContain("开始");
    expect(host.querySelector(".msg-body")?.textContent || "").not.toContain("今天是计划第 1 天");
  });

  it("S3: 第 1 天完成后关闭页面，次日重新打开直接显示第 2 天新口语，旧题保留在计划历史中", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "20" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const h1 = mountToday();
    await flushMicrotasks();
    const day1Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking");
    completeSpeakingInApp(fx.backend, day1Spk, DAY1, "20", 200);
    await refreshToday();
    await flushMicrotasks();
    expect(speakingRows(h1)[0].classList.contains("done")).toBe(true);

    // 模拟关闭页面（卸载组件），次日重新打开
    mounts.pop()!.unmount();
    fx.setNow(DAY2, "09", "00");
    const h2 = mountToday();
    await flushMicrotasks(24);

    expect(cs.today?.date).toBe(DAY2);
    expect(h2.querySelector(".date")?.textContent).toContain("12 月 8 日");
    expect(h2.querySelector(".td-hero .sub")?.textContent).toContain("计划第 2 天");
    expect(speakingRows(h2)[0].classList.contains("todo")).toBe(true);
    expect(speakingRows(h2)[0].querySelector(".t-go")?.textContent).toContain("开始");
  });

  it("S4: 次日断网唤醒时不误把第 1 天已完成任务当成第 2 天任务，显示离线告警；联网恢复后自动拉取第 2 天新口语", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "22", includeReading: false });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const host = mountToday();
    await flushMicrotasks();
    const day1Tasks = fx.service.today().tasks.filter((x: any) => x.kind === "speaking");
    day1Tasks.forEach((tsk: any, tIdx: number) => {
      completeSpeakingInApp(fx.backend, tsk, DAY1, "22", 300 + tIdx * 20);
    });
    await refreshToday();
    await flushMicrotasks();
    expect(host.querySelector(".all-done")).not.toBeNull();

    // 切后台 -> 次日断网 -> 唤醒
    harness.setVisibility("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    fx.setNow(DAY2, "09", "10");
    fx.setOffline(true);
    harness.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks(24);

    // 断网期间：必须显示第 2 天日期与离线告警，绝不继续渲染第 1 天“全部完成”和第 1 天已完成口语行
    expect(host.querySelector(".date")?.textContent).toContain("12 月 8 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 2 天");
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.querySelector(".all-done")).toBeNull();
    expect(speakingRows(host).length).toBe(0);

    // 网络恢复：触发 online 事件自动恢复，展示第 2 天新口语任务
    fx.setOffline(false);
    window.dispatchEvent(new Event("online"));
    await flushMicrotasks(24);

    expect(cs.today?.date).toBe(DAY2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    const rowsAfter = speakingRows(host);
    expect(rowsAfter.length).toBeGreaterThanOrEqual(1);
    expect(rowsAfter.every((r) => r.classList.contains("todo"))).toBe(true);
    expect(rowsAfter[0].querySelector(".t-go")?.textContent).toContain("开始");
  });

  it("S5: 慢的旧日响应晚于新日响应返回时，绝不把第 2 天新口语覆盖回第 1 天已完成状态", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "23", initialMin: "59", initialSec: "50" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const host = mountToday();
    await flushMicrotasks();
    const day1Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking");
    completeSpeakingInApp(fx.backend, day1Spk, DAY1, "23", 400);
    await refreshToday();
    await flushMicrotasks();

    // 拦截一次发于第 1 天的慢 today() 请求（把第 1 天结果挂起，晚于第 2 天再释放）
    let releaseSlowDay1!: () => void;
    const day1Payload = fx.service.today();
    let holdNext = true;
    fx.setTodayHook(async (def) => {
      if (holdNext) {
        holdNext = false;
        return new Promise((resolve) => {
          releaseSlowDay1 = () => resolve(day1Payload);
        });
      }
      return def();
    });

    const slowReq = refreshToday();
    await flushMicrotasks(4);

    // 跨过午夜到第 2 天，触发新日刷新并快速完成
    fx.setNow(DAY2, "00", "00", "05");
    harness.setVisibility("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks(24);

    expect(cs.today?.date).toBe(DAY2);
    expect(speakingRows(host)[0].classList.contains("todo")).toBe(true);
    const day2TaskId = cs.today?.tasks.find((x) => x.kind === "speaking")?.id;

    // 此时迟到的第 1 天响应才返回
    releaseSlowDay1();
    await slowReq;
    await flushMicrotasks(12);

    // 必须依然停在第 2 天新口语，不被旧响应覆写回第 1 天！
    expect(cs.today?.date).toBe(DAY2);
    expect(cs.today?.tasks.find((x) => x.kind === "speaking")?.id).toBe(day2TaskId);
    expect(host.querySelector(".date")?.textContent).toContain("12 月 8 日");
    expect(speakingRows(host)[0].classList.contains("todo")).toBe(true);
    expect(speakingRows(host)[0].querySelector(".t-go")?.textContent).toContain("开始");
  });

  it("S5b: 慢的旧日 loadCoach(true) 仍在途时跨日调用 loadCoach(true)，不会被旧 inflight 吞掉且新日胜出", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "23", initialMin: "59", initialSec: "50" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });
    const day1Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking");
    completeSpeakingInApp(fx.backend, day1Spk, DAY1, "23", 450);

    let releaseSlowPlan!: () => void;
    const day1Plan = fx.service.getPlan();
    let holdFirstPlan = true;
    fx.setPlanHook(async (def) => {
      if (holdFirstPlan) {
        holdFirstPlan = false;
        return new Promise((resolve) => { releaseSlowPlan = () => resolve(day1Plan); });
      }
      return def();
    });

    const slowLoad = loadCoach(true);
    await flushMicrotasks(4);

    try {
      // 跨日后强制 loadCoach(true)
      fx.setNow(DAY2, "00", "00", "10");
      let fastDone = false;
      const fastLoad = loadCoach(true).then(() => { fastDone = true; });
      await flushMicrotasks(24);
      expect(fastDone).toBe(true);
      await fastLoad;
      expect(cs.today?.date).toBe(DAY2);
      const day2Spk = cs.today?.tasks.find((x) => x.kind === "speaking");
      expect(day2Spk?.status).toBe("todo");

      // 释放旧日慢 loadCoach（验证其被序号丢弃，既不覆盖 cs.plan 也不覆盖 cs.today）
      const planRevDay2 = (cs.plan as any)?.revision;
      releaseSlowPlan();
      await slowLoad;
      expect(cs.today?.date).toBe(DAY2);
      expect((cs.plan as any)?.revision).toBe(planRevDay2);
      expect(cs.today?.tasks.find((x) => x.kind === "speaking")?.id).toBe(day2Spk?.id);
    } finally {
      releaseSlowPlan?.();
      await slowLoad.catch(() => null);
    }
  });

  it("S6: 跨月跨年（2026-12-31 -> 2027-01-01）日期、计划第 2 天、进度与新口语点击去向完全一致", async () => {
    const DEC31 = "2026-12-31";
    const JAN01 = "2027-01-01";
    const fx = createCoachFixture({ initialDay: DEC31, initialHour: "23", initialMin: "58", initialSec: "00" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const host = mountToday();
    await flushMicrotasks();
    const d1Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking");
    completeSpeakingPasteBack(fx.backend, d1Spk, DEC31, "23");
    await refreshToday();
    await flushMicrotasks();

    expect(host.querySelector(".date")?.textContent).toContain("12 月 31 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 1 天");

    await vi.advanceTimersByTimeAsync(180_000); // -> 2027-01-01 00:01:00
    await flushMicrotasks(24);

    const d2Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking" && !x.target?.reviewRecordId);
    expect(cs.today?.date).toBe(JAN01);
    expect(host.querySelector(".date")?.textContent).toContain("1 月 1 日");
    expect(host.querySelector(".td-hero h2")?.textContent).toContain("1 月 1 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 2 天");
    expect(speakingRows(host)[0].classList.contains("todo")).toBe(true);
    expect(speakingRows(host)[0].querySelector(".t-go")?.textContent).toContain("开始");

    harness.routerPush.mockClear();
    speakingRows(host)[0].click();
    await flushMicrotasks();
    const expectedDest = d2Spk.target.speakingSetId
      ? expect.objectContaining({ path: "/speaking/practice", query: expect.objectContaining({ set: d2Spk.target.speakingSetId, from: "today" }) })
      : expect.objectContaining({ path: `/speaking/t/${encodeURIComponent(d2Spk.target.speakingTopicId)}`, query: { from: "today" } });
    expect(harness.routerPush).toHaveBeenCalledWith(expectedDest);
  });

  it("S7: 同日重复进入不强制推进到第 2 天，保持当日已完成与旧题复盘入口", async () => {
    const DAY1 = "2026-12-07";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "10" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const host = mountToday();
    await flushMicrotasks();
    const d1Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking");
    completeSpeakingInApp(fx.backend, d1Spk, DAY1, "11", 500);
    await refreshToday();
    await flushMicrotasks();

    // 同日下午切回前台
    fx.setNow(DAY1, "18", "30");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await flushMicrotasks(16);

    expect(cs.today?.date).toBe(DAY1);
    expect(host.querySelector(".date")?.textContent).toContain("12 月 7 日");
    expect(host.querySelector(".td-hero .sub")?.textContent).toContain("计划第 1 天");
    expect(speakingRows(host)[0].classList.contains("done")).toBe(true);
    expect(speakingRows(host)[0].querySelector(".t-go")?.textContent).toContain("复盘");
    expect(speakingState(fx.backend, fx.service.getPlan()).history.length).toBe(d1Spk.target.speakingQuestions.length);
  });

  it("S8: 第 1 天口语未完成（部分作答 partial）跨日后不丢作答，第 2 天独立展示新口语任务", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const fx = createCoachFixture({ initialDay: DAY1, initialHour: "15" });
    cleanups.push(fx.cleanup);
    await fx.service.generatePlan({ useAi: false });

    const host = mountToday();
    await flushMicrotasks();
    const d1Spk = fx.service.today().tasks.find((x: any) => x.kind === "speaking");
    const q0 = d1Spk.target.speakingQuestions[0];
    saveSpeakingAnswer(fx.backend, {
      id: uuid(600),
      questionId: q0.key,
      question: q0.text,
      part: q0.part || 1,
      topicId: d1Spk.target.speakingSetId ? undefined : d1Spk.target.speakingTopicId,
      setId: d1Spk.target.speakingSetId,
      transcript: "Partial answer on day 1."
    }, new Date(at(DAY1, "15")));
    await refreshToday();
    await flushMicrotasks();

    expect(speakingRows(host)[0].classList.contains("partial")).toBe(true);
    expect(speakingRows(host)[0].querySelector(".t-go")?.textContent).toContain("继续");

    fx.setNow(DAY2, "09", "00");
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks(24);

    expect(cs.today?.date).toBe(DAY2);
    expect(speakingRows(host)[0].classList.contains("todo")).toBe(true);
    expect(speakingRows(host)[0].querySelector(".t-go")?.textContent).toContain("开始");
    const pDay1 = cs.plan?.days.find((d) => d.date === DAY1)?.tasks.find((x) => x.id === d1Spk.id);
    expect(pDay1?.status).toBe("partial");
    expect(pDay1?.progress?.done).toBe(1);
  });

  it("S9: 仅剩一套口语题时，第 1 天完成后次日不重复当新题；旧题复盘明确标「复盘」且提示暂无新口语题，补题包后自动出新练习", async () => {
    const DAY1 = "2026-12-07";
    const DAY2 = "2026-12-08";
    const downloadPacks = [
      { id: "speaking-part1", category: "口语", unitCount: 9, sha256: "a".repeat(64) },
      { id: "speaking-part2-3", category: "口语", unitCount: 7, sha256: "b".repeat(64) }
    ];
    (window as any).trainer.web = false;
    const fx = createCoachFixture({
      initialDay: DAY1,
      initialHour: "19",
      withTopics: false,
      includeReading: false,
      downloadPacks
    });
    cleanups.push(fx.cleanup);

    // 模拟旧计划第 1/2 天都排了唯一套题 starter-mock-1:set-1，第 1 天做完
    const setId = "starter-mock-1:set-1";
    const qs = [
      { key: `${setId}:How do you usually commute?`, text: "How do you usually commute?", part: 1 },
      { key: `${setId}:Describe a small park near your home`, text: "Describe a small park near your home", part: 2 }
    ];
    const day1DoneAt = at(DAY1, "19");
    fx.backend.kvSet("coach:plan", {
      id: "only-one-set-plan",
      createdAt: at(DAY1, "08"),
      startDate: DAY1,
      endDate: addDays(DAY1, 3),
      revision: "r0",
      strategy: {
        summaryZh: "基础阶段。",
        phases: [{
          id: "p1", name: "基础", from: DAY1, to: addDays(DAY1, 3), goalZh: "打基础",
          focus: { listening: 0, reading: 0, writing: 0, speaking: 1, vocab: 0 }
        }],
        milestones: []
      },
      days: [
        { date: DAY1, budgetMinutes: 60, tasks: [{ id: "d1-spk", kind: "speaking", titleZh: "合成入门模考 · 第 1 套 · 口语整套练习", minutes: 18, status: "done", plannedAt: at(DAY1, "08"), doneAt: day1DoneAt, target: { speakingTopicId: setId, speakingSetId: setId, speakingQuestions: qs } }] },
        { date: DAY2, budgetMinutes: 60, tasks: [{ id: "d2-spk-dup", kind: "speaking", titleZh: "合成入门模考 · 第 1 套 · 口语整套练习", minutes: 18, status: "done", plannedAt: at(DAY1, "08"), doneAt: day1DoneAt, target: { speakingTopicId: setId, speakingSetId: setId, speakingQuestions: qs } }] }
      ]
    });
    qs.forEach((q, idx) => {
      saveSpeakingAnswer(fx.backend, {
        id: uuid(700 + idx),
        questionId: q.key,
        question: q.text,
        part: q.part,
        setId,
        transcript: "Single set answer."
      }, new Date(day1DoneAt));
    });

    const host = mountToday();
    await flushMicrotasks();

    fx.setNow(DAY2, "09", "30");
    document.dispatchEvent(new Event("visibilitychange"));
    await flushMicrotasks(24);

    // 若有旧题复盘行，必须是「复盘」而不是「开始」，点击进 /speaking/review；同时顶部提示有 16 篇口语新题可装
    const rows = speakingRows(host);
    for (const row of rows) {
      expect(row.querySelector(".t-go")?.textContent).toContain("复盘");
      expect(row.querySelector(".t-go")?.textContent).not.toContain("开始");
    }
    expect(host.textContent).toContain("16 篇");

    // 装入合成口语话题包后刷新：立即出现新的口语练习（「开始」，且与第 1 天不同）
    fx.installTopicPacks();
    await refreshToday();
    await flushMicrotasks(24);

    const newPracticeTasks = (cs.today?.tasks || []).filter((x) => x.kind === "speaking" && !x.target?.reviewRecordId);
    expect(newPracticeTasks.length).toBeGreaterThanOrEqual(1);
    expect(newPracticeTasks.every((x) => x.status === "todo")).toBe(true);
    expect(newPracticeTasks.every((x) => x.target.speakingSetId !== setId && x.target.speakingTopicId !== setId)).toBe(true);
    const startRows = speakingRows(host).filter((r) => r.querySelector(".t-go")?.textContent?.includes("开始"));
    expect(startRows.length).toBe(newPracticeTasks.length);
  });
});
