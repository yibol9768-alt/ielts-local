// 分数走势（计划页底部「分数走势」卡）：按周回溯四科估分和总分。
// 优先用主进程按周估分接口 coach.scoreHistory（reports/score-trend-api.md，loadTrend）；旧主进程没有时退回前端按本机记录计算：
//   听力/阅读：做题记录 /practice/v1/me/practice-history/records 的 accuracy（百分比）→ 同 diagnosis.ts 的 raw40 换算表
//   写作：writing-history 里每篇的 AI 估分 band
//   口语：speaking-history 里每题的 AI 评分 band
// 每周取「截至该周最后一天（本周截至今天）」往回一个窗口内的样本：听读 14 天、写作口语 28 天（写作口语练得少，窗口放宽）。
// 窗口里没有样本就不出点（断开），不插值、不外推；样本少的点单独标出来。
import { bandOf } from "./diagnosis";
import { addDays, dayKey, parseDay } from "./dates";
import type { Skill } from "./types";

export const TREND_SKILLS: Skill[] = ["listening", "reading", "writing", "speaking"];
export const WINDOW_DAYS: Record<Skill, number> = { listening: 14, reading: 14, writing: 28, speaking: 28 };
/** 窗口内样本数低于这个值就标「样本少」：听读按套/篇数（记录里没有题量），写作按篇，口语按题 */
export const MIN_SAMPLES: Record<Skill, number> = { listening: 2, reading: 2, writing: 2, speaking: 3 };

export interface TrendRecord { channel: string; accuracy: number | null; completedAt: string; reviewTarget?: { type?: string } | null }
export interface BandRecord { at: string; band?: number | null }
export interface TrendInput { records: TrendRecord[]; writing: BandRecord[]; speaking: BandRecord[] }
export interface SkillPoint { band: number; n: number; low: boolean }
export interface WeekRow {
  i: number; from: string; to: string; asOf: string;
  /** future：这一周还没开始；没有点 */
  future: boolean;
  s: Record<Skill, SkillPoint | null>;
  /** 四科都有分时才有总分；low = 任一科样本少 */
  total: { band: number; low: boolean } | null;
}
export interface Trend {
  weeks: WeekRow[];
  /** 每科在整个范围里出现过的点数（0 = 没有数据，不画线） */
  count: Record<Skill | "total", number>;
  /** 最近一个总分相对第一个总分的变化（都按 0.5 取整后的分数算） */
  totalChange: { from: number; to: number; fromWeek: number; toWeek: number } | null;
}

/** 雅思总分取整：四科平均，.25 进到 .5，.75 进到下一个整数，其余就近（x.125 → x.0，x.375 → x.5） */
export function ieltsRound(x: number) { return Math.round(x * 2 + 1e-9) / 2; }
export function overallBand(bands: number[]) { return bands.length === 4 ? ieltsRound(bands.reduce((a, b) => a + b, 0) / 4) : null; }

const dayOf = (s: string) => { const d = new Date(String(s || "").replace(" ", "T")); return Number.isNaN(d.getTime()) ? "" : dayKey(d); };
const usable = (b: unknown): b is number => typeof b === "number" && Number.isFinite(b) && b >= 0 && b <= 9;
const monday = (k: string) => addDays(k, -((parseDay(k).getDay() + 6) % 7));

/** 把原始记录整理成 {skill, day, value}；value 对听读是正确率（0–1），对写作口语是分数 */
export function samplesOf(input: TrendInput) {
  const out: { skill: Skill; day: string; v: number }[] = [];
  for (const r of input.records || []) {
    if (r.channel !== "listening" && r.channel !== "reading") continue;
    if (r.reviewTarget?.type === "spelling_recall_attempt") continue; // 听写拼写练习也记在 listening 下，不是听力题
    if (r.accuracy == null || !Number.isFinite(Number(r.accuracy))) continue; // 没判分
    const acc = Number(r.accuracy) / 100;
    if (acc <= 0) continue; // 0% 基本是空着交卷（主进程估分同样剔除空卷）
    const day = dayOf(r.completedAt); if (day) out.push({ skill: r.channel, day, v: Math.min(1, acc) });
  }
  for (const [skill, list] of [["writing", input.writing], ["speaking", input.speaking]] as const)
    for (const r of list || []) { const day = dayOf(r.at); if (day && usable(r.band) && r.band > 0) out.push({ skill, day, v: r.band }); }
  return out;
}

/** 某科截至 asOf 的估分（窗口内没有样本返回 null） */
export function estimateAt(samples: { skill: Skill; day: string; v: number }[], skill: Skill, asOf: string): SkillPoint | null {
  const from = addDays(asOf, -(WINDOW_DAYS[skill] - 1));
  const vs = samples.filter((x) => x.skill === skill && x.day >= from && x.day <= asOf).map((x) => x.v);
  if (!vs.length) return null;
  const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
  const band = skill === "listening" || skill === "reading" ? bandOf(skill, mean) : ieltsRound(mean);
  return { band, n: vs.length, low: vs.length < MIN_SAMPLES[skill] };
}

/**
 * 按周回溯：从 start 所在周的周一，到 max(today, end) 所在的周。
 * start：计划开始日；end：考试日（没有就用计划结束日），只用来把横轴延伸到考试那周。
 */
export function weeklyTrend(input: TrendInput, o: { start: string; today: string; end?: string | null }): Trend {
  const samples = samplesOf(input);
  const last = o.end && o.end > o.today ? o.end : o.today;
  const weeks: WeekRow[] = [];
  for (let w = monday(o.start < o.today ? o.start : o.today), i = 1; w <= last && i <= 80; w = addDays(w, 7), i++) {
    const to = addDays(w, 6); const future = w > o.today; const asOf = to < o.today ? to : o.today;
    const s = Object.fromEntries(TREND_SKILLS.map((k) => [k, future ? null : estimateAt(samples, k, asOf)])) as WeekRow["s"];
    const all = TREND_SKILLS.map((k) => s[k]);
    const total = all.every(Boolean) ? { band: overallBand(all.map((p) => p!.band))!, low: all.some((p) => p!.low) } : null;
    weeks.push({ i, from: w, to, asOf, future, s, total });
  }
  return summarize(weeks);
}

function summarize(weeks: WeekRow[]): Trend {
  const count = { listening: 0, reading: 0, writing: 0, speaking: 0, total: 0 } as Trend["count"];
  for (const w of weeks) { for (const k of TREND_SKILLS) if (w.s[k]) count[k]++; if (w.total) count.total++; }
  const tw = weeks.filter((w) => w.total);
  const totalChange = tw.length >= 2 ? { from: tw[0].total!.band, to: tw[tw.length - 1].total!.band, fromWeek: tw[0].i, toWeek: tw[tw.length - 1].i } : null;
  return { weeks, count, totalChange };
}

/** 这一周相对该科上一个有分的周的变化（第一个点返回 null） */
export function deltaOf(weeks: WeekRow[], idx: number, key: Skill | "total"): number | null {
  const cur = key === "total" ? weeks[idx]?.total?.band : weeks[idx]?.s[key]?.band;
  if (cur == null) return null;
  for (let j = idx - 1; j >= 0; j--) { const p = key === "total" ? weeks[j].total?.band : weeks[j].s[key]?.band; if (p != null) return cur - p; }
  return null;
}
export function fmtDelta(d: number | null) { return d == null ? "" : d === 0 ? "持平" : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)}`; }

/**
 * 单调三次插值（Fritsch–Carlson）：曲线平滑但不会在两点之间冲过数据（不会画出比实际更高的峰）。
 * pts 按 x 递增；返回 SVG path 的 d。
 */
export function smoothPath(pts: { x: number; y: number }[]): string {
  const n = pts.length;
  if (!n) return "";
  if (n === 1) return `M${f(pts[0].x)},${f(pts[0].y)}`;
  const dx: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) { dx.push(pts[i + 1].x - pts[i].x); m.push((pts[i + 1].y - pts[i].y) / (dx[i] || 1)); }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t.push(m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]));
  t.push(m[n - 2]);
  let d = `M${f(pts[0].x)},${f(pts[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${f(pts[i].x + h)},${f(pts[i].y + t[i] * h)} ${f(pts[i + 1].x - h)},${f(pts[i + 1].y - t[i + 1] * h)} ${f(pts[i + 1].x)},${f(pts[i + 1].y)}`;
  }
  return d;
}
const f = (x: number) => (Math.round(x * 10) / 10).toString();

/** 纵轴范围：包住所有点和目标分，上下各留 0.5，步长 0.5，限制在 4.0–9.0，至少 2 分宽 */
export function yDomain(values: number[], target: number | null): [number, number] {
  const vs = [...values, ...(target != null ? [target] : [])].filter(Number.isFinite);
  if (!vs.length) return [4, 9];
  let lo = Math.max(4, Math.floor((Math.min(...vs) - 0.5) * 2) / 2), hi = Math.min(9, Math.ceil((Math.max(...vs) + 0.5) * 2) / 2);
  while (hi - lo < 2) { if (hi < 9) hi += 0.5; if (hi - lo < 2 && lo > 4) lo -= 0.5; if (lo <= 4 && hi >= 9) break; }
  return [lo, hi];
}

// ---------------------------------------------------------------- 主进程按周估分接口（reports/score-trend-api.md）
export interface ExamPoint { band: number; low: number; high: number; questions: number; attempts: number; lowSample: boolean }
export interface AiPoint { band: number; n: number; lowSample: boolean }
export interface ScoreHistoryWeek { from: string; to: string; asOf: string; listening: ExamPoint | null; reading: ExamPoint | null; writing: AiPoint | null; speaking: AiPoint | null; overall: number | null }
export interface ScoreHistory { weeks: ScoreHistoryWeek[] }
export type ScoreHistoryFn = (q: { from: string; to: string; bucket: "week" }) => Promise<unknown>;

const okBand = (b: unknown): b is number => typeof b === "number" && Number.isFinite(b);
function pointOf(skill: Skill, p: any): SkillPoint | null {
  if (!p || typeof p !== "object" || !okBand(p.band)) return null;
  const n = skill === "listening" || skill === "reading" ? Number(p.attempts) : Number(p.n);
  return { band: p.band, n: Number.isFinite(n) ? n : 0, low: !!p.lowSample };
}
/** 接口结果 → 图表用的 Trend（形状与 weeklyTrend 相同）；形状不对返回 null */
export function trendFromHistory(h: unknown, today: string): Trend | null {
  const list = (h as ScoreHistory | null)?.weeks;
  if (!Array.isArray(list)) return null;
  const weeks: WeekRow[] = list.map((w, k) => {
    const future = String(w.from) > today;
    const s = Object.fromEntries(TREND_SKILLS.map((sk) => [sk, future ? null : pointOf(sk, (w as any)[sk])])) as WeekRow["s"];
    const total = !future && okBand(w.overall) ? { band: w.overall, low: TREND_SKILLS.some((sk) => s[sk]?.low) } : null;
    return { i: k + 1, from: String(w.from), to: String(w.to), asOf: String(w.asOf || w.to), future, s, total };
  });
  return summarize(weeks);
}

/**
 * 取数：主进程有 coach.scoreHistory 时用它（按周估分，听读按题量算，与诊断页一致）；
 * 没有该接口、调用失败或返回错误时，退回前端按本机记录回溯（weeklyTrend）。
 */
export async function loadTrend(
  o: { start: string; today: string; end?: string | null },
  deps: { scoreHistory?: ScoreHistoryFn | null; local: () => Promise<TrendInput> }
): Promise<{ trend: Trend; source: "main" | "local" }> {
  if (typeof deps.scoreHistory === "function") {
    const from = monday(o.start < o.today ? o.start : o.today);
    const to = o.end && o.end > o.today ? o.end : o.today;
    try {
      const r: any = await deps.scoreHistory({ from, to, bucket: "week" });
      if (!(r && r.ok === false)) { const t = trendFromHistory(r, o.today); if (t) return { trend: t, source: "main" }; }
    } catch { /* 退回前端计算 */ }
  }
  return { trend: weeklyTrend(await deps.local(), o), source: "local" };
}
