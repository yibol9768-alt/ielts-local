// 学习计划与督学：选择后端（window.trainer.coach 存在时用真实主进程实现；仅开发环境支持本地模拟），并统一返回形状与错误。
// 开发调试：DEV 环境下 localStorage["trainer.coach.mock"]="1" 强制用模拟实现；生产构建 100% 剔除 mock。
import { reactive } from "vue";
import { localDiag, normAnalysis, type DiagApi } from "./diagnosis";
export * from "./diagnosis";
import { CoachError, type ChatMsg, type ChatReply, type CoachApi, type Message, type Plan, type Profile, type Proposal, type Task, type Today } from "./types";
export * from "./types";
import { dayKey } from "./dates";
export * from "./dates";
import { expectedPlanDayAt, isRegressiveToday, isTodayCalendarExpired, validTodayCalendar } from "./calendar";
export * from "./calendar";

const forceMock = import.meta.env.DEV && (() => { try { return localStorage.getItem("trainer.coach.mock") === "1"; } catch { return false; } })();
const raw = (window.trainer as any)?.coach;
export const usingMock = Boolean(forceMock || !raw || typeof raw.getPlan !== "function");

let devMockPromise: Promise<CoachApi> | null = null;
function loadDevMock(): Promise<CoachApi> | null {
  if (!import.meta.env.DEV) return null;
  if (!devMockPromise) devMockPromise = import("./mock").then((m) => m.mockCoach);
  return devMockPromise;
}

const unavailableCoach: CoachApi = {
  getProfile: async () => null,
  saveProfile: async (p) => p,
  generatePlan: async () => { throw new CoachError("当前环境暂不支持生成学习计划", "COACH_UNAVAILABLE"); },
  onPlanProgress: () => () => {},
  getPlan: async () => null,
  today: async () => { throw new CoachError("当前环境暂不支持读取今日任务", "COACH_UNAVAILABLE"); },
  dailyMessage: async () => ({ text: "", generatedAt: new Date().toISOString() }),
  adjustPlan: async () => { throw new CoachError("当前环境暂不支持调整学习计划", "COACH_UNAVAILABLE"); },
  chat: {
    history: async () => [],
    send: async () => { throw new CoachError("当前环境暂不支持教练对话", "COACH_UNAVAILABLE"); },
    clear: async () => {}
  }
};

function makeDevMockProxy(): CoachApi {
  if (!import.meta.env.DEV) return unavailableCoach;
  const withMock = async <T>(fn: (m: CoachApi) => Promise<T>): Promise<T> => {
    const p = loadDevMock();
    return fn(p ? await p : unavailableCoach);
  };
  return {
    getProfile: () => withMock((m) => m.getProfile()),
    saveProfile: (p) => withMock((m) => m.saveProfile(p)),
    generatePlan: (o) => withMock((m) => m.generatePlan(o)),
    onPlanProgress: (cb) => {
      let off: (() => void) | null = null;
      let cancelled = false;
      void loadDevMock()?.then((m) => { if (!cancelled) off = m.onPlanProgress(cb); });
      return () => { cancelled = true; off?.(); };
    },
    getPlan: () => withMock((m) => m.getPlan()),
    today: () => withMock((m) => m.today()),
    dailyMessage: (o, onChunk) => withMock((m) => m.dailyMessage(o, onChunk)),
    previewAdjust: (o) => withMock((m) => (m.previewAdjust ? m.previewAdjust(o) : m.adjustPlan(o))),
    adjustPlan: (o) => withMock((m) => m.adjustPlan(o)),
    chat: {
      history: () => withMock((m) => m.chat.history()),
      send: (text, onChunk) => withMock((m) => m.chat.send(text, onChunk)),
      clear: () => withMock((m) => m.chat.clear())
    }
  };
}

/** 主进程 invoke 抛出的 Error 形如 “Error invoking remote method 'x': Error: AI_NOT_CONFIGURED: …”，或返回 {ok:false,code,error} */
function toErr(e: any): CoachError {
  if (e instanceof CoachError) return e;
  if (e?.code && /^AI_|ACCESS_CODE/.test(String(e.code))) { const c = new CoachError(String(e.message || e.msg || e.error || ""), String(e.code)); (c as any).data = e.data || (e.retryAfter ? { retryAfter: e.retryAfter } : undefined); return c; }
  const msg = String(e?.message || e?.error || e?.msg || e || "出错了").replace(/^Error invoking remote method '[^']+':\s*(\w*Error:\s*)?/, "");
  const code = e?.code || /\b(AI_[A-Z_]+|COACH_[A-Z_]+|[A-Z]{3,}_[A-Z_]{3,})\b/.exec(msg)?.[1] || "COACH_ERROR";
  return new CoachError(msg.replace(/^[A-Z_]{6,}:\s*/, ""), code);
}
function check<T>(v: any): T { if (v && typeof v === "object" && v.ok === false) throw toErr(v); return v as T; }
async function call<T>(f: () => Promise<any>): Promise<T> { try { return check<T>(await f()); } catch (e) { throw toErr(e); } }
const chunkText = (c: any) => (typeof c === "string" ? c : String(c?.text ?? c?.delta ?? c?.chunk ?? ""));
function subscribe(names: (string | undefined)[], cb: (t: string) => void): () => void {
  for (const n of names) {
    if (!n) continue;
    const [a, b] = n.split(".");
    const f = b ? raw?.[a]?.[b] : raw?.[a];
    if (typeof f === "function") { const off = f((c: any) => cb(chunkText(c))); return typeof off === "function" ? off : () => {}; }
  }
  return () => {};
}
function normProposal(p: any): Proposal | null { return p && (p.reasonZh || p.summaryZh) ? { reasonZh: String(p.reasonZh || p.summaryZh), summaryZh: String(p.summaryZh || p.reasonZh) } : null; }
function normReply(r: any): ChatReply {
  const text = typeof r === "string" ? r : String(r?.text ?? r?.reply ?? r?.content ?? r?.message?.content ?? r?.message?.text ?? "");
  return { text, proposal: normProposal(r?.proposal ?? r?.message?.proposal) };
}

/** 后端字段对齐：focus 0–1 → 百分比；strategySource → strategy.source；deltaDays 统一为绝对值 */
function normPlan(p: any): Plan | null {
  if (!p || !Array.isArray(p.days)) return p ?? null;
  const st = p.strategy || {};
  const phases = (st.phases || []).map((ph: any) => {
    const f = ph.focus || {}; const sum = Object.values(f).reduce((a: number, b: any) => a + (Number(b) || 0), 0);
    const focus = sum > 0 && sum <= 1.5 ? Object.fromEntries(Object.entries(f).map(([k, v]) => [k, Math.round(Number(v) * 100)])) : f;
    return { ...ph, focus };
  });
  return { ...p, strategy: { ...st, phases, milestones: st.milestones || [], source: st.source || (p.strategySource === "ai" || p.strategySource === "llm" ? "ai" : p.strategySource ? "rule" : undefined) } };
}
function normToday(t: any): Today {
  const pace = t?.pace || { expectedPct: 0, actualPct: 0, status: "on_track", deltaDays: 0 };
  const pct = (x: number) => (x <= 1 && x > 0 && pace.expectedPct <= 1 ? x * 100 : x);
  const rawCal = t?.calendar && typeof t.calendar === "object" ? t.calendar : null;
  const calendar = rawCal && typeof rawCal.date === "string"
    ? {
        date: String(rawCal.date),
        ...(typeof rawCal.now === "string" ? { now: rawCal.now } : {}),
        ...(typeof rawCal.nextDayAt === "string" ? { nextDayAt: rawCal.nextDayAt } : {}),
        ...(typeof rawCal.utcOffsetMinutes === "number" && Number.isFinite(rawCal.utcOffsetMinutes) ? { utcOffsetMinutes: rawCal.utcOffsetMinutes } : {}),
        ...(typeof rawCal.timeZone === "string" && rawCal.timeZone ? { timeZone: rawCal.timeZone } : {})
      }
    : undefined;
  return { ...t, tasks: t?.tasks || [], pace: { ...pace, expectedPct: pct(Number(pace.expectedPct) || 0), actualPct: pct(Number(pace.actualPct) || 0), deltaDays: Math.abs(Number(pace.deltaDays) || 0) }, streak: Number(t?.streak) || 0, message: t?.message ?? null, stale: !!t?.stale, ...(calendar ? { calendar } : {}) };
}

let profileInflight: Promise<Profile | null> | null = null;
let profileCache: { at: number; value: Profile | null } | null = null;
const PROFILE_TTL_MS = 5_000;

export function invalidateCoachProfileCache() {
  profileCache = null;
  profileInflight = null;
}

const real: CoachApi = {
  getProfile: () => {
    if (profileCache && Date.now() - profileCache.at < PROFILE_TTL_MS) {
      return Promise.resolve(profileCache.value);
    }
    if (profileInflight) return profileInflight;
    const req = call<Profile | null>(async () => {
      const v = await raw.getProfile();
      return v?.profile !== undefined ? v.profile : v ?? null;
    }).then((val) => {
      profileCache = { at: Date.now(), value: val };
      return val;
    }).finally(() => {
      if (profileInflight === req) profileInflight = null;
    });
    profileInflight = req;
    return req;
  },
  saveProfile: (p) => call(async () => {
    const v = await raw.saveProfile(JSON.parse(JSON.stringify(p)));
    const next = v?.profile ?? v ?? p;
    profileCache = { at: Date.now(), value: next };
    return next;
  }),
  generatePlan: (o) => call(async () => { const v = await raw.generatePlan(o); return normPlan(v?.plan ?? v); }),
  onPlanProgress: (cb) => subscribe(["onPlanProgress"], cb),
  getPlan: () => call(async () => { const v = await raw.getPlan(); return normPlan(v?.plan !== undefined ? v.plan : v ?? null); }),
  today: () => call(async () => normToday(await raw.today())),
  dailyMessage: async (o, onChunk) => {
    const off = onChunk ? subscribe(["onMessageChunk", "onDailyChunk"], onChunk) : () => {};
    try { return await call<Message>(async () => { const v = await raw.dailyMessage(o || {}); return v?.message?.text ? v.message : v; }); } finally { off(); }
  },
  adjustPlan: (o) => call(async () => { const v = await raw.adjustPlan(o); return normPlan(v?.plan ?? v); }),
  previewAdjust: typeof raw?.previewAdjust === "function" ? (o) => call(async () => { const v = await raw.previewAdjust(o); return normPlan(v?.plan ?? v); }) : undefined,
  refillMaterials: typeof raw?.refillMaterials === "function" ? () => call(async () => { const v = await raw.refillMaterials(); return normPlan(v?.plan ?? v) as Plan; }) : undefined,
  setTaskStatus: typeof raw?.setTaskStatus === "function" ? (o) => call(() => raw.setTaskStatus(o)) : undefined,
  chat: {
    history: () => call(async () => { const v = await raw.chat.history(); const list = Array.isArray(v) ? v : v?.messages || v?.history || []; return list.filter((m: any) => m && (m.role === "user" || m.role === "assistant")).map((m: any) => ({ role: m.role, content: String(m.content ?? m.text ?? ""), at: m.at || m.createdAt, proposal: normProposal(m.proposal), applied: !!m.applied })); }),
    send: async (text, onChunk) => {
      const off = onChunk ? subscribe(["chat.onChunk", "onChatChunk", "onMessageChunk"], onChunk) : () => {};
      try { return normReply(await call(() => raw.chat.send(text))); } finally { off(); }
    },
    clear: () => call(() => raw.chat.clear())
  }
};

const base: CoachApi = usingMock ? (import.meta.env.DEV ? makeDevMockProxy() : unavailableCoach) : real;
const has = (n: string) => !usingMock && typeof raw?.[n] === "function";
/** 强弱项诊断：主进程有对应接口就用，没有时用前端按真实练习记录算的版本（lib/coach/diagnosis.ts） */
export const diagnosisFromBackend = has("profileAnalysis");
export const coach: CoachApi & DiagApi = {
  ...base,
  profileAnalysis: has("profileAnalysis") ? () => call(async () => normAnalysis(await raw.profileAnalysis())) : localDiag.profileAnalysis,
  diagnosisReport: has("diagnosisReport") ? async (o, onChunk) => { const off = onChunk ? subscribe(["onDiagnosisChunk", "onReportChunk"], onChunk) : () => {}; try { return await call(() => raw.diagnosisReport(o || {})); } finally { off(); } } : localDiag.diagnosisReport,
  startDiagnostic: (has("startDiagnostic") ? (o?: any) => call(() => raw.startDiagnostic(o || {})) : localDiag.startDiagnostic) as DiagApi["startDiagnostic"],
  practiceByType: has("practiceByType") ? (o) => call(async () => { const v = await raw.practiceByType(o); return Array.isArray(v) ? { items: v } : v; }) : localDiag.practiceByType
};

// ------------------------------------------------------------ 页面共用状态
export const cs = reactive({
  loaded: false, loading: false, error: "",
  profile: null as Profile | null,
  plan: null as Plan | null,
  today: null as Today | null,
  todaySyncedAt: 0,
  todaySyncedLocalDay: "",
  stamp: 0
});
let loadSeq = 0;
let planSeq = 0;
let todaySeq = 0;
let inflight: Promise<void> | null = null;
let inflightKey = "";

function commitToday(nextToday: Today | null, now = new Date()): boolean {
  if (isRegressiveToday(nextToday, cs.today, now)) return false;
  cs.today = nextToday;
  cs.todaySyncedAt = nextToday ? now.getTime() : 0;
  cs.todaySyncedLocalDay = nextToday ? dayKey(now) : "";
  return true;
}

function isCurrentTodayFresh(now = new Date()): boolean {
  if (!cs.today?.date) return true;
  if (validTodayCalendar(cs.today)) return !isTodayCalendarExpired(cs.today, now);
  return cs.today.date === dayKey(now);
}

export function loadCoach(force = false): Promise<void> {
  const startedNow = new Date();
  const startedKey = `${dayKey(startedNow)}|${expectedPlanDayAt(cs.today, startedNow, { syncedLocalDay: cs.todaySyncedLocalDay, hasSyncError: Boolean(cs.error) })}`;
  if (inflight && !force && inflightKey === startedKey) return inflight;
  if (cs.loaded && !cs.error && !force && isCurrentTodayFresh(startedNow)) return Promise.resolve();
  if (force) invalidateCoachProfileCache();
  const myLoad = ++loadSeq;
  const myPlan = ++planSeq;
  const myToday = ++todaySeq;
  inflightKey = startedKey;
  const run = (async () => {
    cs.loading = true; cs.error = "";
    try {
      const [p, plan] = await Promise.all([coach.getProfile().catch(() => null), coach.getPlan()]);
      if (myLoad !== loadSeq) return;
      const nextToday = plan ? await coach.today() : null;
      if (myLoad !== loadSeq) return;
      if (myPlan === planSeq) { cs.profile = p; cs.plan = plan; }
      if (myToday === todaySeq) commitToday(nextToday, new Date());
      cs.error = "";
      cs.loaded = true; cs.stamp++;
    } catch (e: any) {
      if (myLoad !== loadSeq) return;
      cs.error = e?.message || "读取学习计划失败";
      cs.loaded = true;
    } finally {
      if (myLoad === loadSeq) { cs.loading = false; inflight = null; inflightKey = ""; }
    }
  })();
  inflight = run;
  return run;
}

export async function refreshToday(opts?: { throwOnError?: boolean; syncPlanOnRollover?: boolean }) {
  if (!cs.plan) return;
  const prevDate = cs.today?.date || "";
  const myToday = ++todaySeq;
  try {
    const nextToday = await coach.today();
    if (myToday !== todaySeq) return;
    if (!commitToday(nextToday, new Date())) return;
    cs.error = "";
    cs.stamp++;
    if (opts?.syncPlanOnRollover !== false && prevDate && nextToday.date && nextToday.date !== prevDate) {
      const myPlan = ++planSeq;
      try {
        const nextPlan = await coach.getPlan();
        if (myPlan === planSeq && nextPlan) { cs.plan = nextPlan; cs.stamp++; }
      } catch { /* plan 刷新失败不抹掉已拿到的新日任务 */ }
    }
  } catch (e: any) {
    if (myToday !== todaySeq) return;
    if (opts?.throwOnError) throw e;
    /* 保留上次 */
  }
}

/** 复盘标记 / 撤销或跨日切换后：今天和计划都要重读（复盘待办会收起或恢复，跨日后旧日进度与自愈日程同步更新） */
export async function refreshPlanAndToday(opts?: { throwOnError?: boolean }) {
  if (!cs.plan) return;
  const myToday = ++todaySeq;
  const myPlan = ++planSeq;
  try {
    const nextToday = await coach.today();
    if (myToday !== todaySeq) return;
    if (commitToday(nextToday, new Date())) {
      cs.error = "";
      cs.stamp++;
    }
    try {
      const nextPlan = await coach.getPlan();
      if (myPlan === planSeq && nextPlan) { cs.plan = nextPlan; cs.stamp++; }
    } catch { /* plan 刷新失败不抹掉已更新的今日任务 */ }
  } catch (e: any) {
    if (myToday !== todaySeq) return;
    if (opts?.throwOnError) throw e;
    /* 保留上次 */
  }
}

export function setPlan(p: Plan) { planSeq++; cs.plan = p; cs.stamp++; return refreshToday(); }
/** 题包装好后：后端有 refillMaterials 就只补缺题的任务（不重做策略），否则只刷新今天。返回是否补过题 */
export async function refillAfterInstall(): Promise<boolean> {
  if (!cs.plan) return false;
  if (coach.refillMaterials) { try { const p = await coach.refillMaterials(); if (p) { await setPlan(p); return true; } } catch { /* 补题失败就只刷新 */ } }
  await refreshToday();
  return false;
}
/** 阅读/听力/写作/口语任务没有具体题目（题包还没装） */
export function needsMaterial(t: Task) {
  const g = t.target || {};
  if (t.kind === "reading" || t.kind === "listening") return !g.unitId && !g.unitIds?.length;
  if (t.kind === "writing") return !g.writingUnitId;
  if (t.kind === "speaking") return !g.speakingTopicId && !g.speakingSetId && !g.speakingMock;
  return false;
}

// ------------------------------------------------------------ 展示用
export const KIND: Record<string, { zh: string; icon: string; cls: string }> = {
  reading: { zh: "阅读", icon: "book", cls: "k-read" },
  listening: { zh: "听力", icon: "head", cls: "k-listen" },
  writing: { zh: "写作", icon: "pen", cls: "k-write" },
  speaking: { zh: "口语", icon: "mic", cls: "k-speak" },
  vocab: { zh: "单词", icon: "words", cls: "k-vocab" },
  review: { zh: "复盘", icon: "repeat", cls: "k-review" },
  mock: { zh: "模考", icon: "clock", cls: "k-mock" }
};
export const SKILLS: { key: "listening" | "reading" | "writing" | "speaking"; zh: string }[] = [
  { key: "listening", zh: "听力" }, { key: "reading", zh: "阅读" }, { key: "writing", zh: "写作" }, { key: "speaking", zh: "口语" }
];
export const FOCUS_KEYS = ["listening", "reading", "writing", "speaking", "vocab"] as const;
export const FOCUS_ZH: Record<string, string> = { listening: "听力", reading: "阅读", writing: "写作", speaking: "口语", vocab: "单词" };
export const WEAK_AREAS = [
  "听力填空拼写", "听力地图题", "听力多选", "阅读判断题", "阅读段落标题", "阅读匹配题", "阅读速度",
  "写作 Task 1 图表", "写作 Task 2 议论文", "口语流利度", "口语词汇", "语法准确性", "词汇量"
];

export function examDay(p?: Profile | null, plan?: Plan | null) { return p?.examDate || plan?.endDate || null; }
export function taskWeight(t: Task) { return t.status === "done" ? 1 : t.status === "partial" ? 0.5 : 0; }
export function dayStatus(tasks: Task[]): "done" | "partial" | "todo" | "rest" {
  if (!tasks.length) return "rest";
  const w = tasks.reduce((a, t) => a + taskWeight(t) * t.minutes, 0), tot = tasks.reduce((a, t) => a + t.minutes, 0) || 1;
  return w / tot >= 0.999 ? "done" : w > 0 ? "partial" : "todo";
}
/** 快慢直接用后端结果（截至昨天的计划为基准，今天还没做不算落后） */
export function paceText(p?: Today["pace"] | null) {
  if (!p) return "";
  const n = Math.abs(Math.round(p.deltaDays));
  return p.status === "ahead" ? `超前 ${n || 1} 天` : p.status === "behind" ? `落后 ${n || 1} 天` : "进度正常";
}
const AI_GATE_CODES = ["AI_NOT_CONFIGURED", "AI_NEEDS_ACCESS_CODE", "ACCESS_CODE_INVALID", "AI_RATE_LIMITED", "AI_UNAVAILABLE"];
export function isAiMissing(e: unknown) { return AI_GATE_CODES.includes(String((e as CoachError)?.code || "")); }
export type { ChatMsg };
