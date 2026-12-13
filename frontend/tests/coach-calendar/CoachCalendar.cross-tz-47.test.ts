// @vitest-environment jsdom
/**
 * 47-coach-calendar：真实 Vue（CoachToday.vue + CoachPlan.vue + TaskRow.vue + ScoreTrend.vue + lib/coach/index.ts）
 * 与独立 OS TZ 子进程运行真实 webapi/learning.mjs + CoachService（同一绝对 UTC 时刻，两个真实不同时区，不改全局 TZ）。
 *
 * 覆盖：
 * - V1 浏览器落后服务端 1 天（宿主 America/Los_Angeles vs 子进程 Asia/Tokyo）：两页日期/星期/剩余天数/任务与点击 ID 一致，保留本机问候与手动选日
 * - V2 浏览器领先服务端 1 天（宿主 America/Los_Angeles vs 子进程 Pacific/Pago_Pago UTC-11）：不称昨天为今天、不卡待同步、唤醒不清空、前台跨服务午夜自动切换
 * - V3 断网跨计划午夜 + 注入陈旧快照（nextDayAt <= now 绝不可信）+ 复网自动恢复
 * - V4 跨时区交错返回（慢的旧日响应晚于新日到达绝不覆写新日）
 * - V5 旧服务端无 calendar 兼容（跨时区在线可用 + 断网不误显旧日）与原生桌面（!web）同区本地日历语义
 * - V6 跨月跨年与夏令时（America/New_York 23h 春跳 + 25h 秋回）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fork, type ChildProcess } from "node:child_process";
import { createApp, defineComponent, h, nextTick, reactive, type Component } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSyntheticSpeakingPacks } from "../speaking-pack/generate-synthetic-packs.mjs";

const harness = vi.hoisted(() => {
  if (typeof window !== "undefined") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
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
  let routeName = "today";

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
    getSpeakingRecords: () => (impl?.getSpeakingRecords ? impl.getSpeakingRecords() : Promise.resolve({ history: [], practiced: {} }))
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

import { cs, usingMock } from "@/lib/coach";
import { lib } from "@/lib/library";
import { spk } from "@/lib/speaking";
import CoachPlan from "@/views/CoachPlan.vue";
import CoachToday from "@/views/CoachToday.vue";

const WORKER_SCRIPT = path.resolve(__dirname, "coach-rpc-worker.mjs");

async function spawnCoachRpcFixture(opts: {
  serverTz: string;
  initialIso: string;
  prepWeeks?: number;
  stripCalendar?: boolean;
  isWeb?: boolean;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jfxz-47-rpc-"));
  const initialEpochMs = Date.parse(opts.initialIso);
  const child: ChildProcess = fork(WORKER_SCRIPT, [], {
    env: {
      ...process.env,
      TZ: opts.serverTz,
      COACH_RPC_CFG: JSON.stringify({ tmpDir, initialEpochMs, prepWeeks: opts.prepWeeks ?? 2 })
    },
    stdio: ["ignore", "pipe", "pipe", "ipc"]
  });
  let stderr = "";
  child.stderr?.on("data", (d) => { stderr += String(d); });

  await new Promise<void>((resolve, reject) => {
    const onMsg = (m: any) => {
      if (m?.type === "ready") {
        child.off("message", onMsg);
        resolve();
      }
    };
    child.on("message", onMsg);
    child.once("exit", (code) => reject(new Error(`rpc worker(${opts.serverTz}) exited ${code}: ${stderr}`)));
  });

  let seq = 0;
  const inflight = new Set<Promise<unknown>>();
  const callRpc = <T = any>(op: string, args: any = {}): Promise<T> => {
    const p = new Promise<T>((resolve, reject) => {
      const id = ++seq;
      const onMsg = (m: any) => {
        if (m?.id !== id) return;
        child.off("message", onMsg);
        if (m.ok) resolve(m.data);
        else reject(new Error(m.error || "RPC error"));
      };
      child.on("message", onMsg);
      child.send({ id, op, args });
    });
    inflight.add(p);
    p.finally(() => inflight.delete(p));
    return p;
  };
  const waitRpcIdle = async () => {
    for (let i = 0; i < 20; i++) {
      if (inflight.size > 0) await Promise.allSettled([...inflight]);
      await Promise.resolve();
      await nextTick();
      if (inflight.size === 0) break;
    }
  };

  const syn = buildSyntheticSpeakingPacks();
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
    part2: { topic: "Describe a small park near your home", topicZh: "描述你家附近的小公园", bullets: ["You should say:", "where it is", "how often you go there"], followUp: "Do you prefer visiting parks in the morning?" },
    part3: [{ theme: "Green spaces", themeZh: "城市绿地", questions: ["Why are neighbourhood parks valuable?"] }]
  } as any];

  (window as any).trainer.web = opts.isWeb ?? true;
  let offline = false;
  let stripCalendar = opts.stripCalendar ?? false;
  let todayHook: ((orig: () => Promise<any>) => Promise<any>) | null = null;

  const setInstant = async (iso: string) => {
    const ms = Date.parse(iso);
    vi.setSystemTime(new Date(ms));
    await callRpc("setEpochMs", { epochMs: ms });
  };
  await setInstant(opts.initialIso);

  const route = async (method: string, endpoint: string, body?: any) => {
    if (offline) throw new Error("连不上服务器");
    const data = await callRpc("route", { method, endpoint, body });
    if (endpoint === "today" && stripCalendar && data && typeof data === "object") {
      const copy = { ...data };
      delete copy.calendar;
      return copy;
    }
    return data;
  };

  harness.setImpl({
    getProfile: () => route("GET", "profile"),
    saveProfile: (p: any) => route("PUT", "profile", p),
    generatePlan: (o: any) => route("POST", "generate-plan", o),
    getPlan: () => route("GET", "plan"),
    today: () => {
      const run = () => route("GET", "today");
      return todayHook ? todayHook(run) : run();
    },
    dailyMessage: (o: any) => route("POST", "daily-message", o),
    adjustPlan: (o: any) => route("POST", "adjust-plan", o),
    refillMaterials: () => route("POST", "refill-materials", {}),
    setTaskStatus: (o: any) => route("PUT", "task-status", o),
    profileAnalysis: async () => ({ weaknesses: [], strengths: [], questions: 0, update: { due: false, setsSince: 0 } }),
    getSpeakingRecords: () => callRpc("speakingRecords")
  });

  activeWaitIdle = waitRpcIdle;
  return {
    setInstant,
    setOffline: (v: boolean) => { offline = v; harness.setOnline(!v); },
    setStripCalendar: (v: boolean) => { stripCalendar = v; },
    setTodayHook: (fn: typeof todayHook) => { todayHook = fn; },
    waitIdle: waitRpcIdle,
    fetchServerToday: () => callRpc("route", { method: "GET", endpoint: "today" }),
    completeSpeaking: (task: any, atIso: string) => callRpc("completeSpeaking", { task, atIso }),
    cleanup: async () => {
      if (activeWaitIdle === waitRpcIdle) activeWaitIdle = null;
      try { await callRpc("close"); } catch { try { child.kill("SIGTERM"); } catch {} }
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
  if ("todaySyncedAt" in cs) (cs as any).todaySyncedAt = 0;
  if ("todaySyncedLocalDay" in cs) (cs as any).todaySyncedLocalDay = "";
}

let activeWaitIdle: (() => Promise<void>) | null = null;
async function flush(rounds = 12) {
  if (activeWaitIdle) await activeWaitIdle();
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setImmediate(r));
    await Promise.resolve();
    await nextTick();
  }
  if (activeWaitIdle) await activeWaitIdle();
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

function readTodayDom(host: HTMLElement) {
  return {
    dateBadge: host.querySelector(".date")?.textContent?.trim() || "",
    heroTitle: host.querySelector(".td-hero h2")?.textContent?.trim() || "",
    heroSub: host.querySelector(".td-hero .sub")?.textContent?.trim() || "",
    cardHeading: host.querySelector(".tasks-card .card-head h3")?.textContent?.trim() || "",
    cardMeta: host.querySelector(".tasks-card .card-head .meta")?.textContent?.trim() || "",
    alertText: host.querySelector('[role="alert"]')?.textContent?.trim() || "",
    statusText: host.querySelector('[role="status"]')?.textContent?.trim() || "",
    tasks: [...host.querySelectorAll(".tasks-card .task")].map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      kindSpeak: el.classList.contains("k-speak"),
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo",
      readonly: el.classList.contains("ro"),
      action: el.querySelector(".t-go")?.textContent?.trim() || ""
    }))
  };
}

function readPlanDom(host: HTMLElement) {
  return {
    daysLeftText: host.querySelector(".pl-tiles .pl-tile .num")?.textContent?.trim() || "",
    calLabel: host.querySelector(".pl-cal-label")?.textContent?.trim() || "",
    todayCell: host.querySelector(".cal-d.co-today .num")?.textContent?.trim() || "",
    selCell: host.querySelector(".cal-d.cal-sel .num")?.textContent?.trim() || "",
    dayTitle: host.querySelector(".pl-day-head h3")?.textContent?.trim() || "",
    dayMeta: host.querySelector(".pl-day-head .meta")?.textContent?.trim() || "",
    futureNote: host.querySelector(".pl-day-note")?.textContent?.trim() || "",
    alertText: host.querySelector('[role="alert"]')?.textContent?.trim() || "",
    statusText: host.querySelector('[role="status"]')?.textContent?.trim() || "",
    tasks: [...host.querySelectorAll(".day-panel .task")].map((el) => ({
      title: el.querySelector(".t-title")?.textContent?.trim() || "",
      kindSpeak: el.classList.contains("k-speak"),
      status: el.classList.contains("done") ? "done" : el.classList.contains("partial") ? "partial" : "todo",
      readonly: el.classList.contains("ro"),
      action: el.querySelector(".t-go")?.textContent?.trim() || ""
    })),
    backBtn: host.querySelector("button.pl-today-btn") as HTMLButtonElement | null
  };
}

function findCalCell(host: HTMLElement, mdPrefix: string): HTMLButtonElement | null {
  return ([...host.querySelectorAll("button.cal-d")] as HTMLButtonElement[]).find((b) =>
    (b.getAttribute("title") || "").startsWith(mdPrefix)
  ) || null;
}

describe("47-coach-calendar · 真实双时区同绝对时刻 /today 与 /plan 一致性", () => {
  const cleanups: (() => void | Promise<void>)[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    harness.routerPush.mockClear();
    harness.routerReplace.mockClear();
    harness.toast.mockClear();
    harness.setVisibility("visible");
    harness.setOnline(true);
    harness.setRouteName("today");
    resetCoachStore();
  });

  afterEach(async () => {
    while (cleanups.length) {
      const fn = cleanups.pop();
      try { await fn?.(); } catch {}
    }
    vi.useRealTimers();
  });

  it("V1: 浏览器落后服务端 1 天（同绝对时刻 2026-12-25T04:00Z：本机 LA 12/24 20:00 vs 服务端 Tokyo 12/25 13:00）两页日期/星期/剩余天数/任务/可点与点击 ID 完全一致", async () => {
    expect(usingMock).toBe(false);
    // 计划在 2026-12-25T01:00Z（Tokyo 12/25 10:00，LA 12/24 17:00）生成，因此 plan.startDate = 2026-12-25
    const fx = await spawnCoachRpcFixture({ serverTz: "Asia/Tokyo", initialIso: "2026-12-25T04:00:00.000Z" });
    cleanups.push(fx.cleanup);

    const srvToday = await fx.fetchServerToday();
    expect(srvToday.date).toBe("2026-12-25");
    expect(srvToday.calendar?.timeZone).toBe("Asia/Tokyo");
    const srvSpk = srvToday.tasks.find((t: any) => t.kind === "speaking");
    const srvTargetId = srvSpk.target.speakingSetId ?? srvSpk.target.speakingTopicId;

    harness.setRouteName("plan");
    const planM = mountView(CoachPlan);
    cleanups.push(planM.unmount);
    await flush(16);

    const planDom = readPlanDom(planM.host);
    expect(planDom.todayCell).toBe("25");
    expect(planDom.selCell).toBe("25");
    expect(planDom.daysLeftText).toBe("13 天");
    expect(planDom.dayTitle).toContain("12 月 25 日");
    expect(planDom.dayTitle).not.toBe("今天");
    expect(planDom.dayMeta).toContain("周五");
    expect(planDom.futureNote).toBe("");
    expect(planDom.alertText).toBe("");
    expect(planDom.statusText).toContain("12 月 25 日");
    expect(planDom.tasks.length).toBe(1);
    expect(planDom.tasks[0].readonly).toBe(false);
    expect(planDom.tasks[0].action).toContain("开始");

    harness.routerPush.mockClear();
    (planM.host.querySelector(".day-panel .task.k-speak") as HTMLElement).click();
    await flush();
    const planDest = harness.routerPush.mock.calls[0]?.[0] as any;
    expect(planDest).toBeTruthy();

    // 挂载 /today 对照
    harness.setRouteName("today");
    const todayM = mountView(CoachToday);
    cleanups.push(todayM.unmount);
    await flush(16);

    const todayDom = readTodayDom(todayM.host);
    // 保持本机问候（LA 20:00 = 晚上好，12 月 24 日）
    expect(todayDom.heroTitle).toMatch(/晚上好.*12 月 24 日/);
    expect(todayDom.cardHeading).toContain("12 月 25 日");
    expect(todayDom.cardHeading).not.toContain("今天");
    expect(todayDom.cardMeta).toContain("12 月 25 日 周五");
    expect(todayDom.heroSub).toContain("距计划结束还有 13 天");
    expect(todayDom.heroSub).toContain("计划第 1 天");
    expect(todayDom.alertText).toBe("");
    expect(todayDom.statusText).toContain("12 月 25 日");
    expect(todayDom.tasks[0]?.title).toBe(planDom.tasks[0]?.title);

    harness.routerPush.mockClear();
    (todayM.host.querySelector(".tasks-card .task.k-speak") as HTMLElement).click();
    await flush();
    const todayDest = harness.routerPush.mock.calls[0]?.[0] as any;
    expect(todayDest.path).toBe(planDest.path);
    expect(todayDest.query?.set).toBe(planDest.query?.set);
    expect(
      String(todayDest.path || "").includes(encodeURIComponent(srvTargetId)) ||
      String(todayDest.query?.set || "") === String(srvTargetId)
    ).toBe(true);

    // 在 /plan 手动选未来日 12/27 -> 跨到 Tokyo 次日 12/26 时绝不抢回；点返回按钮回到当前计划日 12/26
    const futCell = findCalCell(planM.host, "12 月 27 日");
    expect(futCell).toBeTruthy();
    futCell!.click();
    await flush();
    expect(readPlanDom(planM.host).selCell).toBe("27");
    expect(readPlanDom(planM.host).futureNote).toContain("还没到这一天");

    await fx.setInstant("2026-12-25T15:05:00.000Z"); // Tokyo: 2026-12-26 00:05; LA: 2026-12-25 07:05
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(16);

    const afterRoll = readPlanDom(planM.host);
    expect(afterRoll.todayCell).toBe("26");
    expect(afterRoll.selCell).toBe("27"); // 未抢回！
    expect(afterRoll.backBtn).toBeTruthy();
    afterRoll.backBtn!.click();
    await flush();
    expect(readPlanDom(planM.host).selCell).toBe("26");
  });

  it("V2: 浏览器领先服务端 1 天（同绝对时刻 2026-12-25T09:00Z：本机 LA 12/25 01:00 vs 服务端 Pago_Pago 12/24 22:00）唤醒不卡待同步，前台跨服务午夜自动切 12/25", async () => {
    const fx = await spawnCoachRpcFixture({ serverTz: "Pacific/Pago_Pago", initialIso: "2026-12-20T22:00:00.000Z" });
    cleanups.push(fx.cleanup);

    // 2026-12-25T09:00Z: LA = 2026-12-25 01:00 (UTC-8), Pago_Pago = 2026-12-24 22:00 (UTC-11)
    await fx.setInstant("2026-12-25T09:00:00.000Z");
    const srvD24 = await fx.fetchServerToday();
    expect(srvD24.date).toBe("2026-12-24");

    harness.setRouteName("today");
    const todayM = mountView(CoachToday);
    cleanups.push(todayM.unmount);
    await flush(16);

    harness.setRouteName("plan");
    const planM = mountView(CoachPlan);
    cleanups.push(planM.unmount);
    await flush(16);

    const tDom = readTodayDom(todayM.host);
    const pDom = readPlanDom(planM.host);
    expect(tDom.heroTitle).toMatch(/夜深了.*12 月 25 日/);
    expect(tDom.cardHeading).toContain("12 月 24 日");
    expect(tDom.cardHeading).not.toContain("今天");
    expect(tDom.alertText).toBe("");
    expect(tDom.tasks.length).toBe(1);
    expect(pDom.todayCell).toBe("24");
    expect(pDom.selCell).toBe("24");
    expect(pDom.dayTitle).toContain("12 月 24 日");
    expect(pDom.dayTitle).not.toBe("今天");
    expect(pDom.tasks[0]?.title).toBe(tDom.tasks[0]?.title);

    // 唤醒不进入待同步空列表
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(16);
    expect(readTodayDom(todayM.host).tasks.length).toBe(1);
    expect(readPlanDom(planM.host).tasks.length).toBe(1);

    // 前台自然跨过 Pago_Pago 午夜（2026-12-25T10:59:56Z -> 2026-12-25T11:00:02Z，LA 为 02:59:56 -> 03:00:02）
    await fx.setInstant("2026-12-25T10:59:56.000Z");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(12);
    expect(readPlanDom(planM.host).todayCell).toBe("24");

    // 同步服务端时钟至 11:00:02Z 并推进前台定时器 6 秒
    await fx.setInstant("2026-12-25T10:59:56.000Z");
    await fx.setInstant("2026-12-25T11:00:02.000Z");
    vi.setSystemTime(new Date("2026-12-25T10:59:56.000Z"));
    // 推进 6 秒让前台午夜定时器触发（此时服务端已处于 11:00:02Z）
    await vi.advanceTimersByTimeAsync(6_000);
    await flush(20);

    expect(cs.today?.date).toBe("2026-12-25");
    expect(readTodayDom(todayM.host).cardHeading).toBe("今天的任务");
    expect(readTodayDom(todayM.host).statusText).toBe("");
    expect(readPlanDom(planM.host).todayCell).toBe("25");
    expect(readPlanDom(planM.host).dayTitle).toBe("今天");
    expect(readPlanDom(planM.host).statusText).toBe("");
  });

  it("V3: 断网跨计划午夜 + 注入陈旧快照（nextDayAt <= now 绝不可信）+ 复网自动恢复", async () => {
    const fx = await spawnCoachRpcFixture({ serverTz: "UTC", initialIso: "2026-12-20T12:00:00.000Z" });
    cleanups.push(fx.cleanup);

    // 2026-12-24T23:50Z（LA 12/24 15:50，UTC 12/24 23:50）完成 12/24 口语
    await fx.setInstant("2026-12-24T23:50:00.000Z");
    const d24 = await fx.fetchServerToday();
    const d24Spk = d24.tasks.find((t: any) => t.kind === "speaking");
    await fx.completeSpeaking(d24Spk, "2026-12-24T23:45:00.000Z");
    const staleSnapshot = await fx.fetchServerToday();
    expect(staleSnapshot.date).toBe("2026-12-24");
    expect(staleSnapshot.tasks.find((t: any) => t.kind === "speaking")?.status).toBe("done");

    const todayM = mountView(CoachToday);
    cleanups.push(todayM.unmount);
    await flush(16);
    expect(readTodayDom(todayM.host).tasks[0]?.status).toBe("done");

    // 断网跨过 UTC 午夜到 2026-12-25T00:10Z（LA 仍 12/24 16:10！）
    fx.setOffline(true);
    await fx.setInstant("2026-12-25T00:10:00.000Z");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(16);

    const offDom = readTodayDom(todayM.host);
    expect(offDom.tasks.length).toBe(0);
    expect(offDom.alertText).toContain("12 月 25 日");

    // 注入陈旧快照（模拟 SW/prefetch 误返 12/24 已完成负载）：nextDayAt (00:00Z) <= now (00:10Z)，绝不能当作当前展示！
    fx.setOffline(false);
    fx.setTodayHook(async () => JSON.parse(JSON.stringify(staleSnapshot)));
    window.dispatchEvent(new Event("online"));
    await flush(16);

    const staleDom = readTodayDom(todayM.host);
    expect(staleDom.tasks.length).toBe(0);
    expect(staleDom.alertText.length).toBeGreaterThan(0);

    // 恢复真实响应：自动切到 12/25 新题
    fx.setTodayHook(null);
    window.dispatchEvent(new Event("online"));
    await flush(16);

    const recDom = readTodayDom(todayM.host);
    expect(recDom.alertText).toBe("");
    expect(recDom.cardHeading).toContain("12 月 25 日");
    expect(recDom.tasks.length).toBe(1);
    expect(recDom.tasks[0].status).toBe("todo");
  });

  it("V4: 跨时区交错返回（慢的 12/25 响应晚于 12/26 到达）绝不覆写 12/26 状态", async () => {
    const fx = await spawnCoachRpcFixture({ serverTz: "Asia/Tokyo", initialIso: "2026-12-25T14:55:00.000Z" });
    cleanups.push(fx.cleanup);

    harness.setRouteName("plan");
    const planM = mountView(CoachPlan);
    cleanups.push(planM.unmount);
    await flush(16);
    expect(readPlanDom(planM.host).todayCell).toBe("25");

    let releaseSlow!: () => void;
    let holdOnce = true;
    fx.setTodayHook(async (orig) => {
      if (holdOnce) {
        holdOnce = false;
        const old = await orig();
        await new Promise<void>((r) => { releaseSlow = r; });
        return old;
      }
      return orig();
    });

    window.dispatchEvent(new Event("focus"));
    await flush(4);
    expect(releaseSlow).toBeTypeOf("function");

    // 跨过 Tokyo 午夜至 2026-12-25T15:05Z（LA 仍 12/25 07:05，Tokyo 已 12/26 00:05）
    await fx.setInstant("2026-12-25T15:05:00.000Z");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(16);
    expect(readPlanDom(planM.host).todayCell).toBe("26");
    const d26Title = readPlanDom(planM.host).tasks[0]?.title;

    releaseSlow();
    await flush(12);
    expect(readPlanDom(planM.host).todayCell).toBe("26");
    expect(readPlanDom(planM.host).tasks[0]?.title).toBe(d26Title);
  });

  it("V5: 兼容无 calendar 旧服务端（在线跨区一致 + 断网不信任旧数据）与原生桌面本地日历语义", async () => {
    // 5a: 旧服务端（剥离 calendar），浏览器 LA 12/25 01:00 vs 服务端 Pago_Pago 12/24 22:00
    const fxLegacy = await spawnCoachRpcFixture({
      serverTz: "Pacific/Pago_Pago",
      initialIso: "2026-12-20T22:00:00.000Z",
      stripCalendar: true,
      isWeb: true
    });
    cleanups.push(fxLegacy.cleanup);
    await fxLegacy.setInstant("2026-12-25T09:00:00.000Z");

    const legacyToday = mountView(CoachToday);
    cleanups.push(legacyToday.unmount);
    await flush(16);
    expect(readTodayDom(legacyToday.host).cardHeading).toContain("12 月 24 日");
    expect(readTodayDom(legacyToday.host).tasks.length).toBe(1);
    expect(readTodayDom(legacyToday.host).alertText).toBe("");

    // 无 calendar 断网刷新失败时，不得信任早于本机日期的旧数据
    fxLegacy.setOffline(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(16);
    expect(readTodayDom(legacyToday.host).tasks.length).toBe(0);
    expect(readTodayDom(legacyToday.host).alertText.length).toBeGreaterThan(0);
    legacyToday.unmount();

    // 5b: 原生桌面（isWeb=false，与宿主同区 America/Los_Angeles，无 calendar）：完全保留本地日历语义
    resetCoachStore();
    const fxDesk = await spawnCoachRpcFixture({
      serverTz: "America/Los_Angeles",
      initialIso: "2026-12-24T18:00:00.000Z",
      stripCalendar: true,
      isWeb: false
    });
    cleanups.push(fxDesk.cleanup);
    const deskToday = mountView(CoachToday);
    cleanups.push(deskToday.unmount);
    await flush(16);
    expect(readTodayDom(deskToday.host).cardHeading).toBe("今天的任务");
    expect(readTodayDom(deskToday.host).statusText).toBe("");
    expect(readTodayDom(deskToday.host).dateBadge).toBe("12 月 24 日");
  });

  it("V6: 跨月跨年（UTC 12/31 -> 01/01）与夏令时春跳 23h（NY 2026-03-08）及秋回 25h（NY 2026-11-01）精确切换", async () => {
    // 6a: 夏令时春跳（NY 2026-03-08 23h 日，2026-03-09T03:55Z -> NY 3/8 23:55 EDT，LA 3/8 20:55 PDT；04:05Z -> NY 3/9 00:05 EDT，LA 仍 3/8 21:05 PDT！）
    const fxSpring = await spawnCoachRpcFixture({ serverTz: "America/New_York", initialIso: "2026-03-08T12:00:00.000Z" });
    cleanups.push(fxSpring.cleanup);
    await fxSpring.setInstant("2026-03-09T03:55:00.000Z");

    harness.setRouteName("plan");
    const spM = mountView(CoachPlan);
    cleanups.push(spM.unmount);
    await flush(16);
    expect(readPlanDom(spM.host).todayCell).toBe("8");
    expect(readPlanDom(spM.host).dayTitle).toBe("今天");

    // 推进 10 分钟到 04:05Z：LA 仍是 3/8 21:05，但 NY 已因 23h 春跳跨入 3/9！
    await fxSpring.setInstant("2026-03-09T04:05:00.000Z");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(16);
    expect(readPlanDom(spM.host).todayCell).toBe("9");
    expect(readPlanDom(spM.host).dayTitle).toContain("3 月 9 日");
    expect(readPlanDom(spM.host).statusText).toContain("3 月 9 日");
    spM.unmount();

    // 6b: 夏令时秋回（NY 2026-11-01 25h 日，2026-11-02T04:30Z -> NY 11/1 23:30 EST，LA 11/1 20:30 PST；05:05Z -> NY 11/2 00:05 EST，LA 仍 11/1 21:05 PST！）
    resetCoachStore();
    const fxFall = await spawnCoachRpcFixture({ serverTz: "America/New_York", initialIso: "2026-11-01T12:00:00.000Z" });
    cleanups.push(fxFall.cleanup);
    await fxFall.setInstant("2026-11-02T04:30:00.000Z");

    const flM = mountView(CoachPlan);
    cleanups.push(flM.unmount);
    await flush(16);
    expect(readPlanDom(flM.host).todayCell).toBe("1");
    expect(readPlanDom(flM.host).dayTitle).toBe("今天");

    await fxFall.setInstant("2026-11-02T05:05:00.000Z");
    document.dispatchEvent(new Event("visibilitychange"));
    await flush(16);
    expect(readPlanDom(flM.host).todayCell).toBe("2");
    expect(readPlanDom(flM.host).dayTitle).toContain("11 月 2 日");
    expect(readPlanDom(flM.host).statusText).toContain("11 月 2 日");
  });
});
