// 强弱项诊断（briefs/coach.md「12-07 追加」）：能力画像、AI 诊断解读、入门诊断、按题型专项练习。
// 主进程有 coach.profileAnalysis 等接口时由 index.ts 切到真实实现；没有时用这里——按本机真实的做题/写作/口语记录计算，无需 AI。
import { api } from "../api";
import { kvGet } from "../kv";
import type { ReviewData, UnitRow } from "../types";
import { dayKey } from "./dates";
import type { Skill, TaskTarget } from "./types";

// ------------------------------------------------------------ 类型
export interface BandEst { skill: Skill; band: number | null; low: number | null; high: number | null; n: number; basisZh: string; blankAttempts?: number }
export interface TypeStat { key: string; channel: "reading" | "listening"; labelZh: string; n: number; correct: number; acc: number; lowSample: boolean; wrongRefs?: QRef[] }
export interface QRef { resultId: string; qNumber: string; title?: string; titleZh: string; questionId?: string; href?: string; unitId?: string }
export interface PartStat { channel: "reading" | "listening"; part: string; n: number; acc: number }
export interface CauseStat { key: string; labelZh: string; n: number; pct: number; hintZh?: string }
export interface TimingStat { channel: "reading" | "listening"; secPerQ: number | null; overtime: number; attempts: number }
export interface TrendStat { channel: "reading" | "listening"; recentAcc: number | null; prevAcc: number | null; points: { date: string; acc: number }[] }
export interface CritStat { skill: "writing" | "speaking"; key: string; labelZh: string; avg: number; n: number }
export interface Finding { key: string; labelZh: string; channel?: string; questionType?: string; acc?: number; n?: number; evidenceZh: string; refs?: QRef[]; practicable?: boolean }
export interface Analysis {
  generatedAt: string; attempts: number; questions: number;
  bands: BandEst[]; overall: { band: number | null; low: number | null; high: number | null; partial: boolean };
  types: TypeStat[]; parts: PartStat[]; causes: CauseStat[]; timing: TimingStat[]; trends: TrendStat[]; criteria: CritStat[];
  strengths: Finding[]; weaknesses: Finding[];
  /** 新主进程：不足 5 题的阅读/听力题型（不进 weaknesses）；旧主进程和本机分析没有 */
  thinTypes?: Finding[];
  update: { lastAt: string | null; setsSince: number; due: boolean };
  source?: "backend" | "local";
}
export interface Report { text: string; generatedAt: string; source: "ai" | "rule" }
export interface DiagStep { key: string; kind: "listening" | "reading" | "writing" | "speaking"; titleZh: string; minutes: number; optional: boolean; target: TaskTarget; done?: boolean; blankAt?: string }
export interface DiagMissing { channel: "listening" | "reading" | string; parts: number[] }
export interface DiagPlan { id?: string; steps: DiagStep[]; missing?: DiagMissing[]; startedAt: string; completedAt?: string | null; status?: "todo" | "done" | "needs_materials" | string }
export type DiagSkillAvailability = "ready" | "partial" | "absent";
export interface DiagSkillStatus { channel: "listening" | "reading"; state: DiagSkillAvailability; missingParts: number[] }
export interface DiagAvailability {
  listening: DiagSkillStatus;
  reading: DiagSkillStatus;
  readySkills: ("listening" | "reading")[];
  partialSkills: ("listening" | "reading")[];
  absentSkills: ("listening" | "reading")[];
  missingSkills: ("listening" | "reading")[];
  hasOptionalSteps: boolean;
  canRunAnyCore: boolean;
  canRunFull: boolean;
  bothAbsent: boolean;
}
export interface PracticeItem { unitId: string; albumId?: string; partId?: string; channel: string; titleZh: string; questionCount?: number; done?: boolean; myAccuracy?: number | null; qNumber?: string; questionId?: string; questionIds?: string[] }
export interface DiagApi {
  profileAnalysis(): Promise<Analysis>;
  diagnosisReport(o?: { force?: boolean }, onChunk?: (t: string) => void): Promise<Report>;
  /** readOnly:true 只读当前会话（没有时返回 null），不新开、不改写 */
  startDiagnostic(o: { writing?: boolean; speaking?: boolean; restart?: boolean; readOnly: true }): Promise<DiagPlan | null>;
  startDiagnostic(o?: { writing?: boolean; speaking?: boolean; restart?: boolean; readOnly?: false }): Promise<DiagPlan>;
  practiceByType(o: { questionType: string; channel?: string; count?: number }): Promise<{ items: PracticeItem[]; labelZh?: string }>;
}

// ------------------------------------------------------------ 题型（比 format.typeLabel 更细，填空按载体区分）
const SUB: Record<string, string> = {
  judgment_true_false_not_given: "判断题 TFNG", judgment_yes_no_not_given: "判断题 YNNG", reading_heading: "段落标题配对", reading_person_match: "人名/观点配对",
  contain: "段落信息配对", flowchart_fill: "流程图填空", diagram_fill: "图示填空", table_fill: "表格填空", note_fill: "笔记填空", summary_fill: "摘要填空",
  sentence_fill: "句子填空", form_fill: "表单填空", short_answer: "简答题", regular_single_choice: "单选题", sentence_ending: "句尾配对"
};
const TYPE: Record<string, string> = { "fill-in-the-blank": "填空题", "single-choice": "单选题", "multiple-choice": "多选题", matching: "配对题", map: "地图/平面图", contain: "段落信息配对" };
export function qType(g: { type: string; questionSubtype?: string | null }, channel: string): { key: string; labelZh: string } {
  const sub = g.questionSubtype || "";
  if (sub && SUB[sub]) return { key: sub, labelZh: SUB[sub] };
  if (/fill/.test(sub)) return { key: sub, labelZh: "填空题" };
  if (g.type === "map" && channel === "reading") return { key: "contain", labelZh: "段落信息配对" };
  return { key: g.type, labelZh: TYPE[g.type] || g.type };
}
const CH_ZH: Record<string, string> = { reading: "阅读", listening: "听力", writing: "写作", speaking: "口语" };

// ------------------------------------------------------------ 分数换算（按比例折到 40 题）
const L_TAB: [number, number][] = [[39, 9], [37, 8.5], [35, 8], [32, 7.5], [30, 7], [26, 6.5], [23, 6], [18, 5.5], [16, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3]];
const R_TAB: [number, number][] = [[39, 9], [37, 8.5], [35, 8], [33, 7.5], [30, 7], [27, 6.5], [23, 6], [19, 5.5], [15, 5], [13, 4.5], [10, 4], [8, 3.5], [6, 3]];
export function bandOf(channel: string, acc: number) { const raw = Math.max(0, Math.min(1, acc)) * 40; return (channel === "listening" ? L_TAB : R_TAB).find(([r]) => raw >= r)?.[1] ?? 2.5; }
const half = (x: number) => Math.round(x * 2) / 2;

// ------------------------------------------------------------ 数据
interface Rec { recordId: string; channel: string; titleEn?: string; titleZh?: string; accuracy: number | null; completedAt: string; reviewTarget?: { attemptId: string } }
let cache: { at: number; a: Analysis } | null = null;
const DIAG_KEY = "trainer.diag.v1";
// awaiting：已出诊断结果、还没按它排计划（"start" 入门诊断 / "first" 计划首日的诊断 / "update" 更新诊断）。离开页面再回来时直接回到结果页
// planMode：plan（进行中的诊断会话）是从哪种入口开的；今天页的首日诊断（first）不让报告页进「更新诊断」
// firstSkipped：四科都不确定、首日诊断被用户点了「先不诊断」，今天页不再把它放在最上面（「强弱项」页仍可随时诊断）
interface DiagState { lastAt: string | null; plan: DiagPlan | null; report: (Report & { sig: string }) | null; awaiting?: "start" | "first" | "update" | null; firstSkipped?: boolean; planMode?: "start" | "first" | "update" }
export function diagState(): DiagState { try { return { lastAt: null, plan: null, report: null, awaiting: null, ...JSON.parse(localStorage.getItem(DIAG_KEY) || "{}") }; } catch { return { lastAt: null, plan: null, report: null, awaiting: null }; } }
export function saveDiagState(p: Partial<DiagState>) { try { localStorage.setItem(DIAG_KEY, JSON.stringify({ ...diagState(), ...p })); } catch { /* */ } cache = null; }
/** 向导里四科都选「不确定」（没有任何自评分）且还没做过诊断：计划第一天先做整套听力、阅读诊断（向导 TimeStep 的承诺）。
 *  诊断出了结果但还没按它重排计划（awaiting "first"）时仍算待办，回到今天页直接接着排。 */
export function firstDiagPending(profile: { currentBand?: Partial<Record<string, number | null>> | null } | null | undefined, ds: Pick<DiagState, "lastAt" | "awaiting" | "firstSkipped"> = diagState()): boolean {
  if (!profile) return false;
  if (ds.awaiting === "first") return true;
  if (ds.firstSkipped || ds.lastAt) return false;
  const b = profile.currentBand;
  return !b || ["listening", "reading", "writing", "speaking"].every((k) => b[k] == null);
}

const DIAG_SLOTS: Record<"listening" | "reading", number> = { listening: 4, reading: 3 };
/** 按后端诊断会话（steps / missing）和已加载题库判断听/读诊断真实可用性：
 *  ready = 可开始整套诊断；partial = 有部分题目但暂缺部分 Part；absent = 该科暂无题目。 */
export function diagnosticAvailability(
  plan: Pick<DiagPlan, "steps" | "missing"> | null | undefined,
  fallbackUnits?: readonly Pick<UnitRow, "channel">[]
): DiagAvailability {
  const steps = plan?.steps || [];
  const missingList = Array.isArray(plan?.missing) ? plan!.missing! : [];
  const check = (channel: "listening" | "reading"): DiagSkillStatus => {
    if (steps.some((st) => st.kind === channel && !st.optional)) {
      return { channel, state: "ready", missingParts: [] };
    }
    const total = DIAG_SLOTS[channel];
    const miss = missingList.find((m) => m.channel === channel);
    const rawParts = Array.isArray(miss?.parts)
      ? [...new Set(miss!.parts.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= total))].sort((a, b) => a - b)
      : [];
    const hasUnits = !!fallbackUnits?.some((u) => u.channel === channel);
    if (rawParts.length > 0 && rawParts.length < total) {
      return { channel, state: "partial", missingParts: rawParts };
    }
    if (hasUnits) {
      return { channel, state: "partial", missingParts: rawParts };
    }
    return {
      channel,
      state: "absent",
      missingParts: rawParts.length ? rawParts : Array.from({ length: total }, (_, i) => i + 1)
    };
  };
  const listening = check("listening");
  const reading = check("reading");
  const both = [listening, reading];
  const readySkills = both.filter((x) => x.state === "ready").map((x) => x.channel);
  const partialSkills = both.filter((x) => x.state === "partial").map((x) => x.channel);
  const absentSkills = both.filter((x) => x.state === "absent").map((x) => x.channel);
  const missingSkills = both.filter((x) => x.state !== "ready").map((x) => x.channel);
  return {
    listening,
    reading,
    readySkills,
    partialSkills,
    absentSkills,
    missingSkills,
    hasOptionalSteps: steps.some((st) => st.optional),
    canRunAnyCore: readySkills.length > 0,
    canRunFull: readySkills.length === 2,
    bothAbsent: absentSkills.length === 2
  };
}

function lev(a: string, b: string) { const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; }
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const CAUSES: Record<string, { zh: string; hint: string }> = {
  blank: { zh: "空着没答", hint: "时间分配或定位太慢，先保证每题都写" },
  spell: { zh: "拼写差一点", hint: "听力填空的高频词要练拼写" },
  form: { zh: "单复数/冠词", hint: "写完核对名词单复数和题目空格前后的语法" },
  words: { zh: "超字数", hint: "注意 NO MORE THAN 的字数限制" },
  multi: { zh: "多选只对一半", hint: "多选题逐个选项核对原文" },
  tfng: { zh: "判断题混淆", hint: "分清 FALSE（相反）和 NOT GIVEN（没提到）" },
  paraphrase: { zh: "同义替换没认出", hint: "填了原文附近的别的词：多积累同义改写" },
  understand: { zh: "理解或定位错", hint: "回到原文找定位句，看题干改写了哪里" }
};
function cause(g: { type: string; questionSubtype?: string | null }, ua: string, ra: string): keyof typeof CAUSES {
  const u = norm(ua), rights = String(ra || "").split("|").map(norm).filter(Boolean);
  if (!u) return "blank";
  const sub = g.questionSubtype || "";
  if (g.type === "fill-in-the-blank" || /fill/.test(sub)) {
    if (rights.some((t) => t.replace(/s$/, "") === u.replace(/s$/, "") || t.replace(/^(the|a|an) /, "") === u.replace(/^(the|a|an) /, ""))) return "form";
    if (rights.some((t) => t.length > 3 && lev(t, u) <= 2)) return "spell";
    if (rights.some((t) => u.split(" ").length > t.split(" ").length + 1 && u.includes(t))) return "words";
    return "paraphrase";
  }
  if (g.type === "multiple-choice") { const us = new Set(u.split(/[,\s]+/)), rs = rights.flatMap((x) => x.split(/[,\s]+/)); if (rs.some((x) => us.has(x))) return "multi"; }
  if (/judgment/.test(sub)) return "tfng";
  return "understand";
}

async function gather() {
  const [{ loadLibrary }, { history: writingHistory, getGrade }] = await Promise.all([
    import("../library"),
    import("../writing")
  ]);
  await loadLibrary().catch(() => null);
  let recs: Rec[] = [];
  try { const r = await api.get<{ records?: Rec[]; list?: Rec[] }>("/practice/v1/me/practice-history/records", { pageNo: 1, pageSize: 300 }); recs = (r.records || r.list || []).filter((x) => x.channel === "reading" || x.channel === "listening"); } catch { /* 没有记录 */ }
  const recent = recs.slice(0, 20);
  const reviews: { rec: Rec; d: ReviewData }[] = [];
  let cursor = 0;
  const workerCount = Math.min(4, recent.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (cursor < recent.length) {
      const rec = recent[cursor++];
      try {
        const d = await api.get<ReviewData>(`/practice/v1/results/${rec.reviewTarget?.attemptId || rec.recordId}/review`);
        reviews.push({ rec, d });
      } catch { /* 单条失败跳过 */ }
    }
  }));
  const whist = await writingHistory().catch(() => []);
  const grades = (await Promise.all(whist.filter((w) => w.band).slice(0, 6).map((w) => getGrade(w.attemptId).catch(() => null)))).filter(Boolean);
  const shist = await kvGet<{ at: string; band?: number | null; grade?: { scores?: Record<string, number | null> } }[]>("speaking-history", []);
  return { recs, reviews, whist, grades, shist };
}

async function analyse(): Promise<Analysis> {
  const demo = readDemo(); if (demo) return demo;
  if (cache && Date.now() - cache.at < 30000) return cache.a;
  const { recs, reviews, whist, grades, shist } = await gather();
  type Q = { ch: "reading" | "listening"; day: string; at: string; t: { key: string; labelZh: string }; ok: boolean; graded: boolean; part: string; cause?: string; ref: QRef };
  const qs: Q[] = [];
  const timing: Record<string, { sec: number; q: number; over: number; n: number }> = {};
  for (const { rec, d } of reviews) {
    const ch = rec.channel as "reading" | "listening";
    const at = String(rec.completedAt || d.attempt?.submittedAt || "").replace(" ", "T");
    d.parts.forEach((p, pi) => {
      const part = `Part ${String(p.partNum || p.label || pi + 1).replace(/\D/g, "") || pi + 1}`;
      for (const g of p.groups) for (const q of g.questions) {
        const graded = q.state != null && q.rightAnswer != null;
        const ok = q.state === "1";
        qs.push({ ch, day: dayKey(new Date(at)), at, t: qType(g, ch), ok, graded, part, cause: graded && !ok ? cause(g, String(q.userAnswer || ""), String(q.rightAnswer || "")) : undefined, ref: { resultId: d.attempt?.id || rec.reviewTarget?.attemptId || rec.recordId, qNumber: q.qNumber, titleZh: rec.titleZh || rec.titleEn || d.unit?.titleZh || d.unit?.title || "" } });
      }
    });
    const sec = Number(d.attempt?.elapsedSeconds) || 0, n = Number(d.attempt?.totalCount) || 0;
    if (sec && n) { const t = (timing[ch] ||= { sec: 0, q: 0, over: 0, n: 0 }); t.sec += sec; t.q += n; t.n++; if (ch === "reading" && sec > d.parts.length * 20 * 60 + 60) t.over++; }
  }
  const g = qs.filter((x) => x.graded);
  const acc = (l: Q[]) => (l.length ? l.filter((x) => x.ok).length / l.length : 0);

  // 各科估分
  const bands: BandEst[] = [];
  for (const ch of ["listening", "reading"] as const) {
    const l = g.filter((x) => x.ch === ch).slice(0, 160); // 最近约 4 套
    if (!l.length) { bands.push({ skill: ch, band: null, low: null, high: null, n: 0, basisZh: "还没有做题记录" }); continue; }
    const p = acc(l), m = 1.64 * Math.sqrt((p * (1 - p)) / l.length);
    bands.push({ skill: ch, band: bandOf(ch, p), low: bandOf(ch, p - m), high: bandOf(ch, p + m), n: l.length, basisZh: `最近 ${l.length} 题，正确率 ${Math.round(p * 100)}%（折合 40 题 ${Math.round(p * 40)} 题）` });
  }
  const wb = whist.filter((w) => w.band).slice(0, 3).map((w) => Number(w.band));
  bands.push(wb.length ? { skill: "writing", band: half(wb.reduce((a, b) => a + b, 0) / wb.length), low: Math.min(...wb), high: Math.max(...wb), n: wb.length, basisZh: `最近 ${wb.length} 篇 AI 改卷` } : { skill: "writing", band: null, low: null, high: null, n: 0, basisZh: whist.length ? "写过作文，还没 AI 改卷" : "还没有写作记录" });
  const sb = shist.filter((x) => x.band).slice(0, 5).map((x) => Number(x.band));
  bands.push(sb.length ? { skill: "speaking", band: half(sb.reduce((a, b) => a + b, 0) / sb.length), low: Math.min(...sb), high: Math.max(...sb), n: sb.length, basisZh: `最近 ${sb.length} 题 AI 评分（发音仅凭转写）` } : { skill: "speaking", band: null, low: null, high: null, n: 0, basisZh: "还没有口语评分" });
  const have = bands.filter((b) => b.band != null);
  const overall = have.length ? { band: half(have.reduce((a, b) => a + b.band!, 0) / have.length), low: half(have.reduce((a, b) => a + (b.low ?? b.band!), 0) / have.length), high: half(have.reduce((a, b) => a + (b.high ?? b.band!), 0) / have.length), partial: have.length < 4 } : { band: null, low: null, high: null, partial: true };

  // 题型
  const tm = new Map<string, TypeStat>();
  for (const x of g) {
    const k = `${x.ch}:${x.t.key}`;
    const e = tm.get(k) || { key: x.t.key, channel: x.ch, labelZh: x.t.labelZh, n: 0, correct: 0, acc: 0, lowSample: false, wrongRefs: [] };
    e.n++; if (x.ok) e.correct++; else if (e.wrongRefs!.length < 3) e.wrongRefs!.push(x.ref);
    tm.set(k, e);
  }
  const types = [...tm.values()].map((t) => ({ ...t, acc: t.correct / t.n, lowSample: t.n < 8 })).sort((a, b) => (a.channel === b.channel ? b.n - a.n : a.channel === "listening" ? -1 : 1));
  // Part
  const pm = new Map<string, Q[]>(); for (const x of g) { const k = `${x.ch}|${x.part}`; pm.set(k, [...(pm.get(k) || []), x]); }
  const parts: PartStat[] = [...pm.entries()].map(([k, l]) => ({ channel: k.split("|")[0] as "reading" | "listening", part: k.split("|")[1], n: l.length, acc: acc(l) })).sort((a, b) => a.channel.localeCompare(b.channel) || a.part.localeCompare(b.part));
  // 错因
  const wrong = g.filter((x) => !x.ok && x.cause);
  const cm = new Map<string, number>(); for (const x of wrong) cm.set(x.cause!, (cm.get(x.cause!) || 0) + 1);
  const causes: CauseStat[] = [...cm.entries()].map(([k, n]) => ({ key: k, labelZh: CAUSES[k].zh, hintZh: CAUSES[k].hint, n, pct: n / (wrong.length || 1) })).sort((a, b) => b.n - a.n);
  // 用时
  const tim: TimingStat[] = (["listening", "reading"] as const).filter((c) => timing[c]).map((c) => ({ channel: c, secPerQ: timing[c].q ? Math.round(timing[c].sec / timing[c].q) : null, overtime: timing[c].over, attempts: timing[c].n }));
  // 趋势：按时间排序，最近一半 vs 之前
  const trends: TrendStat[] = (["listening", "reading"] as const).map((ch) => {
    const l = g.filter((x) => x.ch === ch).sort((a, b) => a.at.localeCompare(b.at));
    const days = [...new Set(l.map((x) => x.day))].slice(-10);
    const points = days.map((d) => ({ date: d, acc: acc(l.filter((x) => x.day === d)) }));
    const mid = Math.floor(l.length / 2);
    return { channel: ch, recentAcc: l.length >= 10 ? acc(l.slice(mid)) : null, prevAcc: l.length >= 10 ? acc(l.slice(0, mid)) : null, points };
  });
  // 写作/口语分项
  const criteria: CritStat[] = [];
  const W_ZH: Record<string, string> = { taskAchievement: "任务完成", taskResponse: "任务回应", coherenceAndCohesion: "连贯与衔接", lexicalResource: "词汇", grammaticalRangeAndAccuracy: "语法" };
  const S_ZH: Record<string, string> = { fluencyAndCoherence: "流利与连贯", lexicalResource: "词汇", grammaticalRangeAndAccuracy: "语法", pronunciation: "发音" };
  const addCrit = (skill: "writing" | "speaking", list: (Record<string, number | null> | undefined)[], zh: Record<string, string>) => {
    const m = new Map<string, number[]>();
    for (const sc of list) for (const [k, v] of Object.entries(sc || {})) if (v != null && zh[k]) m.set(k, [...(m.get(k) || []), Number(v)]);
    for (const [k, v] of m) criteria.push({ skill, key: k, labelZh: zh[k], avg: v.reduce((a, b) => a + b, 0) / v.length, n: v.length });
  };
  addCrit("writing", grades.map((x: any) => x?.scores), W_ZH);
  addCrit("speaking", shist.slice(0, 8).map((x) => x.grade?.scores), S_ZH);

  // 强弱项
  const solid = types.filter((t) => t.n >= 6);
  const pool = solid.length >= 2 ? solid : types.filter((t) => t.n >= 3);
  const f = (t: TypeStat, weak: boolean): Finding => ({ key: `${t.channel}:${t.key}`, labelZh: `${CH_ZH[t.channel]} · ${t.labelZh}`, channel: t.channel, questionType: t.key, acc: t.acc, n: t.n, practicable: true, evidenceZh: `${t.n} 题，正确率 ${Math.round(t.acc * 100)}%${t.lowSample ? "（样本少）" : ""}${weak && causes[0] ? `；主要错因：${(() => { const m = new Map<string, number>(); for (const x of wrong.filter((y) => y.ch === t.channel && y.t.key === t.key)) m.set(x.cause!, (m.get(x.cause!) || 0) + 1); const top = [...m.entries()].sort((a, b) => b[1] - a[1])[0]; return top ? CAUSES[top[0]].zh : "—"; })()}` : ""}`, refs: weak ? t.wrongRefs : undefined });
  const sorted = [...pool].sort((a, b) => a.acc - b.acc);
  const weaknesses: Finding[] = sorted.filter((t) => t.acc < 0.75).slice(0, 3).map((t) => f(t, true));
  const strengths: Finding[] = [...sorted].reverse().filter((t) => t.acc >= 0.7 && !weaknesses.some((w) => w.key === `${t.channel}:${t.key}`)).slice(0, 3).map((t) => f(t, false));
  for (const skill of ["writing", "speaking"] as const) {
    const c = criteria.filter((x) => x.skill === skill).sort((a, b) => a.avg - b.avg);
    if (c.length >= 2 && weaknesses.length < 3 && c[0].avg <= c[c.length - 1].avg - 0.5) weaknesses.push({ key: `${skill}:${c[0].key}`, labelZh: `${CH_ZH[skill]} · ${c[0].labelZh}`, channel: skill, evidenceZh: `${c[0].n} 次 AI 评分平均 ${c[0].avg.toFixed(1)}，比最好的一项低 ${(c[c.length - 1].avg - c[0].avg).toFixed(1)}`, practicable: true });
  }
  const ds = diagState();
  const since = ds.lastAt ? recs.filter((r) => String(r.completedAt).replace(" ", "T") > ds.lastAt!).length : recs.length;
  const a: Analysis = {
    generatedAt: new Date().toISOString(), attempts: recs.length, questions: g.length, bands, overall, types, parts, causes, timing: tim, trends, criteria, strengths, weaknesses,
    update: { lastAt: ds.lastAt, setsSince: since, due: !!ds.lastAt && since >= 3 }, source: "local"
  };
  cache = { at: Date.now(), a };
  return a;
}
const sig = (a: Analysis) => `${a.attempts}|${a.questions}|${a.bands.map((b) => b.band).join(",")}|${a.weaknesses.map((w) => w.key).join(",")}`;

function ruleReport(a: Analysis): string {
  if (!a.questions && !a.bands.some((b) => b.band != null)) return "还没有足够的练习记录。先做一套听力和一套阅读的整套诊断，做完我会告诉你哪里强、哪里弱。";
  const b = (s: string) => a.bands.find((x) => x.skill === s);
  const lines: string[] = [];
  lines.push("**总体判断**");
  lines.push(`${a.overall.band != null ? `按现有记录，总分大约 ${a.overall.band.toFixed(1)}${a.overall.partial ? "（缺" + a.bands.filter((x) => x.band == null).map((x) => CH_ZH[x.skill]).join("、") + "的数据，仅供参考）" : ""}。` : ""}${["listening", "reading"].map((s) => (b(s)?.band != null ? `${CH_ZH[s]}约 ${b(s)!.band!.toFixed(1)}` : "")).filter(Boolean).join("，")}。`);
  if (a.strengths.length) { lines.push("", "**强项**"); for (const s of a.strengths) lines.push(`- ${s.labelZh}：${s.evidenceZh}`); }
  if (a.weaknesses.length) {
    lines.push("", "**弱项与练法**");
    for (const w of a.weaknesses) {
      const c = a.causes[0];
      lines.push(`- **${w.labelZh}**：${w.evidenceZh}。建议每天专项练 1 组这类题，做完对照解析找定位句${c ? `，重点改「${c.labelZh}」：${c.hintZh}` : ""}。`);
    }
  }
  if (a.causes.length) { lines.push("", "**错因分布**"); lines.push(a.causes.slice(0, 4).map((c) => `${c.labelZh} ${Math.round(c.pct * 100)}%`).join("，") + "。"); }
  const t = a.trends.filter((x) => x.recentAcc != null && x.prevAcc != null);
  if (t.length) { lines.push("", "**趋势**"); lines.push(t.map((x) => `${CH_ZH[x.channel]}最近 ${Math.round(x.recentAcc! * 100)}%，之前 ${Math.round(x.prevAcc! * 100)}%`).join("；") + "。"); }
  return lines.join("\n");
}

// ------------------------------------------------------------ 接口实现
export const localDiag: DiagApi = {
  profileAnalysis: analyse,
  async diagnosisReport(o = {}, onChunk) {
    const a = await analyse(); const st = diagState(); const s = sig(a);
    if (st.report && st.report.sig === s && !o.force) return st.report;
    const { aiState, refreshAi, stream } = await import("../ai");
    if (!aiState.checked) await refreshAi();
    let text = "";
    if (aiState.configured && (a.questions || a.bands.some((b) => b.band != null))) {
      const data = { 估分: a.bands.map((b) => ({ 科目: CH_ZH[b.skill], 分数: b.band, 区间: [b.low, b.high], 依据: b.basisZh })), 题型: a.types.map((t) => ({ 科目: CH_ZH[t.channel], 题型: t.labelZh, 题量: t.n, 正确率: Math.round(t.acc * 100) + "%" })), 错因: a.causes.map((c) => ({ 错因: c.labelZh, 次数: c.n })), 分Part: a.parts.map((p) => ({ 科目: CH_ZH[p.channel], part: p.part, 正确率: Math.round(p.acc * 100) + "%", 题量: p.n })), 用时: a.timing, 趋势: a.trends.map((t) => ({ 科目: CH_ZH[t.channel], 最近: t.recentAcc, 之前: t.prevAcc })), 写作口语分项: a.criteria.map((c) => ({ 科目: CH_ZH[c.skill], 项: c.labelZh, 平均: c.avg.toFixed(1) })), 强项: a.strengths.map((x) => x.labelZh), 弱项: a.weaknesses.map((x) => x.labelZh) };
      try {
        await stream("/chat", { scope: `coach-diagnosis:${Date.now()}`, system: "你是雅思备考诊断老师。只根据给出的数据说话，不编造数字；样本少的要说明不确定。用中文 Markdown，分 4 节：**总体判断**、**强项**、**弱项原因分析与练法**（每个弱项给具体练法，可引用题型名称）、**预计提分空间**。每节 2–5 句，不写开场白。", messages: [{ role: "user", content: `学员能力画像数据（JSON）：\n${JSON.stringify(data)}` }] }, { onDelta: (t) => { text += t; onChunk?.(t); } });
      } catch { text = ""; }
    }
    const r: Report = text.trim() ? { text: text.trim(), generatedAt: new Date().toISOString(), source: "ai" } : { text: ruleReport(a), generatedAt: new Date().toISOString(), source: "rule" };
    if (r.source === "rule") onChunk?.(r.text);
    saveDiagState({ report: { ...r, sig: s } }); cache = { at: Date.now(), a };
    return r;
  },
  async startDiagnostic(o: { writing?: boolean; speaking?: boolean; restart?: boolean; readOnly?: boolean } = {}): Promise<any> {
    if (o.readOnly) return diagState().plan;
    const { allUnits, lib, loadLibrary } = await import("../library");
    await loadLibrary().catch(() => null);
    // 题库加载失败/离线时不吞错，交由界面显示错误与重试，避免误报空题库
    if (!lib.loaded && lib.error) throw new Error(lib.error);
    const steps: DiagStep[] = [];
    const missing: DiagMissing[] = [];
    const pick = (ch: string, n: number) => {
      const bySlot = new Map<string, UnitRow>();
      for (const u of allUnits().filter((x) => x.channel === ch).sort((a, b) => Number(!!a.resultId) - Number(!!b.resultId) || (b.sevenDayReportTotal || 0) - (a.sevenDayReportTotal || 0))) {
        const slot = String((u as any).mixedSlot || u.partNo || "").toUpperCase().replace(/[^0-9P]/g, "") || "P?";
        if (!bySlot.has(slot)) bySlot.set(slot, u);
      }
      return [...bySlot.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, n).map(([slot, u]) => ({ unitId: u.id, albumId: u.albumId || "", partId: u.partId || "", slot }));
    };
    const L = pick("listening", 4), R = pick("reading", 3);
    if (allUnits().some((u) => u.channel === "listening")) {
      steps.push({ key: "listening", kind: "listening", titleZh: L.length >= 4 ? "听力整套（Part 1–4）" : "听力诊断", minutes: 35, optional: false, target: { compose: { channel: "listening", parts: L.map((x) => x.partId), selections: L } as any } });
    } else {
      missing.push({ channel: "listening", parts: [1, 2, 3, 4] });
    }
    if (allUnits().some((u) => u.channel === "reading")) {
      steps.push({ key: "reading", kind: "reading", titleZh: R.length >= 3 ? "阅读整套（Part 1–3）" : "阅读诊断", minutes: 60, optional: false, target: { compose: { channel: "reading", parts: R.map((x) => x.partId), selections: R } as any } });
    } else {
      missing.push({ channel: "reading", parts: [1, 2, 3] });
    }
    if (o.writing !== false) {
      try { const { albums, albumUnits } = await import("../writing"); const al = await albums(); for (const a of al) { const u = (await albumUnits(a.id)).list.find((x) => !/task1/i.test(String(x.writingTaskType || ""))); if (u) { steps.push({ key: "writing", kind: "writing", titleZh: `写作 Task 2 · ${u.titleZh || u.title}`, minutes: 40, optional: true, target: { writingUnitId: u.id } }); break; } } } catch { /* 没有写作包 */ }
    }
    if (o.speaking !== false) {
      try {
        const { spk, loadSpeaking } = await import("../speaking");
        await loadSpeaking().catch(() => null);
        if (spk.topics.length || spk.sets.length) steps.push({ key: "speaking", kind: "speaking", titleZh: "口语 Part 1–3 一组", minutes: 15, optional: true, target: { speakingMock: true } });
      } catch { /* 没有口语包 */ }
    }
    const plan: DiagPlan = { steps, missing, status: missing.length ? "needs_materials" : "todo", startedAt: new Date().toISOString() };
    if (steps.length) saveDiagState({ plan });
    return plan;
  },
  async practiceByType({ questionType, channel, count = 5 }) {
    const { allUnits, loadLibrary } = await import("../library");
    await loadLibrary().catch(() => null);
    const items = allUnits().filter((u) => (!channel || u.channel === channel) && (u.parts || []).some((p) => (p.questionTypes || []).some((t) => qType({ type: t.type, questionSubtype: t.subtype }, u.channel).key === questionType)))
      .sort((a, b) => Number(!!a.resultId) - Number(!!b.resultId) || (a.myAccuracy ?? 101) - (b.myAccuracy ?? 101))
      .slice(0, count)
      .map((u) => ({ unitId: u.id, albumId: u.albumId, partId: u.partId, channel: u.channel, titleZh: u.titleZh || u.title, done: !!u.resultId, myAccuracy: u.myAccuracy ?? null, questionCount: (u.parts || []).flatMap((p) => p.questionTypes || []).length || undefined }));
    return { items };
  }
};

/** 后端返回的画像字段名与本地一致；缺字段补默认，避免页面报错 */
export function normAnalysis(a: any): Analysis {
  const base: Analysis = { generatedAt: new Date().toISOString(), attempts: 0, questions: 0, bands: [], overall: { band: null, low: null, high: null, partial: true }, types: [], parts: [], causes: [], timing: [], trends: [], criteria: [], strengths: [], weaknesses: [], update: { lastAt: null, setsSince: 0, due: false } };
  return { ...base, ...a, source: "backend", types: (a?.types || []).map((t: any) => ({ ...t, acc: t.acc > 1 ? t.acc / 100 : t.acc })) };
}

/** 诊断进度：某一步是否已经做完（按诊断开始后的练习记录判断） */
export async function diagProgress(plan: DiagPlan): Promise<DiagStep[]> {
  const since = plan.startedAt;
  const [{ findUnit, loadLibrary }, { history: writingHistory }] = await Promise.all([
    import("../library"),
    import("../writing")
  ]);
  let recs: Rec[] = [];
  try { const r = await api.get<{ records?: Rec[]; list?: Rec[] }>("/practice/v1/me/practice-history/records", { pageNo: 1, pageSize: 100 }); recs = r.records || r.list || []; } catch { /* */ }
  await loadLibrary(true).catch(() => null);
  const after = (s?: string | null) => !!s && String(s).replace(" ", "T") >= since.slice(0, 19);
  const wh = await writingHistory().catch(() => []);
  const sp = await kvGet<Record<string, { at: string }>>("speaking-practiced", {});
  return plan.steps.map((st) => {
    let done = false;
    if (st.kind === "listening" || st.kind === "reading") {
      const sel = ((st.target.compose as any)?.selections || []) as { unitId: string }[];
      const units = sel.map((x) => findUnit(x.unitId)).filter(Boolean);
      done = (units.length > 0 && units.every((u) => after(u!.lastAttemptAt))) || recs.some((r) => r.channel === st.kind && after(r.completedAt) && /组卷|整套|mixed|composition/i.test(`${r.titleZh || ""}${r.titleEn || ""}`));
    } else if (st.kind === "writing") done = wh.some((w) => w.unitId === st.target.writingUnitId && w.at >= since);
    else done = Object.values(sp).filter((x) => x.at >= since).length >= 3;
    return { ...st, done };
  });
}
export function findingWeakAreas(a: Analysis) { return a.weaknesses.map((w) => w.labelZh.replace(" · ", "")); }
export const CH_LABEL = CH_ZH;

// ------------------------------------------------------------ 演示数据（只在显式开启时用：截图/开发）
// window.__diagMock.on() 开启，.off() 关闭。数据是虚构的典型画像，不进任何记录。
const DEMO_KEY = "trainer.diag.demo";
function readDemo(): Analysis | null {
  if (!import.meta.env.DEV) return null;
  try { return localStorage.getItem(DEMO_KEY) === "1" ? demoAnalysis() : null; } catch { return null; }
}
function demoAnalysis(): Analysis {
  const now = Date.now(); const day = (n: number) => dayKey(new Date(now - n * 86400000));
  const T = (channel: "reading" | "listening", key: string, labelZh: string, n: number, correct: number): TypeStat => ({ key, channel, labelZh, n, correct, acc: correct / n, lowSample: n < 8, wrongRefs: [{ resultId: "demo", qNumber: String(10 + (n % 20)), titleZh: channel === "reading" ? "The History of Glass" : "Section 2 · Museum tour" }] });
  const types = [
    T("listening", "form_fill", "表单填空", 30, 26), T("listening", "note_fill", "笔记填空", 24, 17), T("listening", "single-choice", "单选题", 20, 13), T("listening", "multiple-choice", "多选题", 10, 5), T("listening", "map", "地图/平面图", 9, 4), T("listening", "matching", "配对题", 6, 4),
    T("reading", "judgment_true_false_not_given", "判断题 TFNG", 28, 15), T("reading", "reading_heading", "段落标题配对", 21, 11), T("reading", "summary_fill", "摘要填空", 18, 14), T("reading", "single-choice", "单选题", 16, 12), T("reading", "contain", "段落信息配对", 12, 6), T("reading", "sentence_fill", "句子填空", 9, 8), T("reading", "short_answer", "简答题", 5, 4)
  ];
  const find = (k: string, ch: string) => types.find((t) => t.key === k && t.channel === ch)!;
  const F = (t: TypeStat, ev: string): Finding => ({ key: `${t.channel}:${t.key}`, labelZh: `${CH_ZH[t.channel]} · ${t.labelZh}`, channel: t.channel, questionType: t.key, acc: t.acc, n: t.n, practicable: true, evidenceZh: `${t.n} 题，正确率 ${Math.round(t.acc * 100)}%${ev}`, refs: t.wrongRefs });
  return {
    generatedAt: new Date().toISOString(), attempts: 9, questions: 228,
    bands: [
      { skill: "listening", band: 6.5, low: 6, high: 7, n: 99, basisZh: "最近 99 题，正确率 70%（折合 40 题 28 题）" },
      { skill: "reading", band: 6, low: 5.5, high: 6.5, n: 109, basisZh: "最近 109 题，正确率 64%（折合 40 题 26 题）" },
      { skill: "writing", band: 5.5, low: 5.5, high: 6, n: 2, basisZh: "最近 2 篇 AI 改卷" },
      { skill: "speaking", band: 6, low: 5.5, high: 6.5, n: 5, basisZh: "最近 5 题 AI 评分（发音仅凭转写）" }
    ],
    overall: { band: 6, low: 5.5, high: 6.5, partial: false },
    types, parts: [
      { channel: "listening", part: "Part 1", n: 30, acc: 0.87 }, { channel: "listening", part: "Part 2", n: 30, acc: 0.6 }, { channel: "listening", part: "Part 3", n: 20, acc: 0.6 }, { channel: "listening", part: "Part 4", n: 19, acc: 0.68 },
      { channel: "reading", part: "Part 1", n: 39, acc: 0.74 }, { channel: "reading", part: "Part 2", n: 36, acc: 0.61 }, { channel: "reading", part: "Part 3", n: 34, acc: 0.56 }
    ],
    causes: [
      { key: "tfng", labelZh: CAUSES.tfng.zh, hintZh: CAUSES.tfng.hint, n: 13, pct: 0.24 }, { key: "understand", labelZh: CAUSES.understand.zh, hintZh: CAUSES.understand.hint, n: 12, pct: 0.22 },
      { key: "paraphrase", labelZh: CAUSES.paraphrase.zh, hintZh: CAUSES.paraphrase.hint, n: 10, pct: 0.19 }, { key: "spell", labelZh: CAUSES.spell.zh, hintZh: CAUSES.spell.hint, n: 7, pct: 0.13 },
      { key: "multi", labelZh: CAUSES.multi.zh, hintZh: CAUSES.multi.hint, n: 5, pct: 0.09 }, { key: "form", labelZh: CAUSES.form.zh, hintZh: CAUSES.form.hint, n: 4, pct: 0.07 }, { key: "blank", labelZh: CAUSES.blank.zh, hintZh: CAUSES.blank.hint, n: 3, pct: 0.06 }
    ],
    timing: [{ channel: "listening", secPerQ: 52.6, overtime: 0, attempts: 4 }, { channel: "reading", secPerQ: 176.4, overtime: 2, attempts: 5 }], // 与主进程一样保留一位小数（analysis.js oneDecimal），界面须经 fmtDuration
    trends: [
      { channel: "listening", recentAcc: 0.74, prevAcc: 0.66, points: [12, 10, 8, 6, 5, 3, 1].map((d, i) => ({ date: day(d), acc: [0.62, 0.68, 0.65, 0.7, 0.72, 0.75, 0.78][i] })) },
      { channel: "reading", recentAcc: 0.63, prevAcc: 0.65, points: [11, 9, 7, 6, 4, 2, 0].map((d, i) => ({ date: day(d), acc: [0.6, 0.7, 0.62, 0.66, 0.58, 0.68, 0.61][i] })) }
    ],
    criteria: [
      { skill: "writing", key: "taskResponse", labelZh: "任务回应", avg: 6, n: 2 }, { skill: "writing", key: "coherenceAndCohesion", labelZh: "连贯与衔接", avg: 6, n: 2 }, { skill: "writing", key: "lexicalResource", labelZh: "词汇", avg: 5.5, n: 2 }, { skill: "writing", key: "grammaticalRangeAndAccuracy", labelZh: "语法", avg: 5, n: 2 },
      { skill: "speaking", key: "fluencyAndCoherence", labelZh: "流利与连贯", avg: 6, n: 5 }, { skill: "speaking", key: "lexicalResource", labelZh: "词汇", avg: 6, n: 5 }, { skill: "speaking", key: "grammaticalRangeAndAccuracy", labelZh: "语法", avg: 5.5, n: 5 }
    ],
    strengths: [F(find("form_fill", "listening"), ""), F(find("summary_fill", "reading"), ""), F(find("single-choice", "reading"), "")],
    weaknesses: [F(find("map", "listening"), "（样本少）；主要错因：理解或定位错"), F(find("judgment_true_false_not_given", "reading"), "；主要错因：判断题混淆"), F(find("reading_heading", "reading"), "；主要错因：理解或定位错")],
    update: { lastAt: new Date(now - 9 * 86400000).toISOString(), setsSince: 4, due: true }, source: "local"
  };
}
if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as any).__diagMock = { on: () => { localStorage.setItem(DEMO_KEY, "1"); cache = null; return true; }, off: () => { localStorage.removeItem(DEMO_KEY); cache = null; return true; } };
}
